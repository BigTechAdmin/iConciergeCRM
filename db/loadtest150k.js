/* =============================================================================
 * LGERP: the load test at council size (the Market Leadership Requirements,
 * ML-40; build 13e).
 *
 * loadtest.js measures; this builds what it measures against and judges the
 * result. In one command it:
 *   1. builds a THROWAWAY database (lgerp_load150k by default), migrates and
 *      seeds it, then generates SCALE rate assessments with their properties
 *      (genroll.js) and a resident population with service requests
 *      (genresidents.js);
 *   2. times the levy run over every assessment;
 *   3. starts the API as production does (no dev server, no job worker) and
 *      runs loadtest.js with the staff and resident streams below;
 *   4. compares each endpoint's 95th percentile with its target and writes the
 *      result, with the machine it ran on, to LOADTEST-RESULTS.md and a JSON
 *      file beside it.
 *
 * Usage (from the db folder, with DATABASE_URL pointing at any database on
 * the server so it can create the throwaway one):
 *   node loadtest150k.js                       150,000 assessments, 40 staff and
 *                                              120 resident streams for 60 seconds
 *   SCALE=2000 SECONDS=10 node loadtest150k.js a quick check that the harness works
 *
 * It never touches a database it did not create, and drops it afterwards
 * unless KEEP=true. It is NOT part of the release gate at full size: it takes
 * a long time and its answer is a set of numbers. The gate runs it at a small
 * scale (loadharnesstest.js) only to prove the harness itself still works.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { generateRoll } = require('./genroll');
const { generateResidents } = require('./genresidents');

const SCALE = Number(process.env.SCALE || 150000);
const STAFF = Number(process.env.STAFF || 40);
const RESIDENTS = Number(process.env.RESIDENTS || 120);
const SECONDS = Number(process.env.SECONDS || 60);
const DB = process.env.LOAD_DB || 'lgerp_load150k';
const PORT = Number(process.env.LOAD_PORT || 4395);
const OUT = process.env.OUT_DIR || path.join(__dirname, 'loadtest-results');
const KEYRING = path.join(os.tmpdir(), `lgerp-load-keyring-${process.pid}.json`);
const ROOT = path.join(__dirname, '..');

/* The targets: the 95th percentile a council's officers and residents should
   see at this size and load. Grids and lists may take longer than a single
   record; nothing interactive should take longer than two seconds. */
const TARGETS = [
  [/^staff: .*register/, 1500], [/^staff: assessment by number/, 1000], [/^staff: service request list/, 1500],
  [/typeahead/, 800], [/^staff: /, 1500], [/^resident: /, 1000],
];
const LEVY_TARGET_SECONDS_PER_10K = 60;
const targetFor = (label) => (TARGETS.find(([rx]) => rx.test(label)) || [null, 2000])[1];

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
if (!/^[a-z0-9_]*(test|load)[a-z0-9_]*$/.test(DB)) { console.error(`LOAD_DB must be a throwaway name containing "test" or "load" (got ${DB}).`); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const loadUrl = new URL(src); loadUrl.pathname = '/' + DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const started = Date.now();
  const result = { scale: SCALE, staff: STAFF, residents: RESIDENTS, seconds: SECONDS, startedAt: new Date().toISOString(),
    machine: { cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model || '', memoryGb: Math.round(os.totalmem() / 1e9), platform: `${os.type()} ${os.release()}` } };
  let api = null, pool = null;
  try {
    console.log(`Building ${DB} with ${SCALE.toLocaleString()} assessments…`);
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${DB}`);
    const env = { ...process.env, DATABASE_URL: loadUrl.toString() };
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
    pool = quietPool({ connectionString: loadUrl.toString(), max: 4 });
    let t = Date.now();
    await generateRoll(pool, SCALE);
    result.generateRollSeconds = Math.round((Date.now() - t) / 100) / 10;
    t = Date.now();
    await generateResidents(pool, { customers: Math.max(1000, Math.round(SCALE * 0.7)), requests: Math.max(2000, Math.round(SCALE * 1.5)) });
    result.generateResidentsSeconds = Math.round((Date.now() - t) / 100) / 10;
    await pool.query('ANALYZE');
    result.assessments = Number((await pool.query(`SELECT count(*) AS n FROM property.rate_assessment`)).rows[0].n);
    result.customers = Number((await pool.query(`SELECT count(*) AS n FROM property.customer`)).rows[0].n);
    result.requests = Number((await pool.query(`SELECT count(*) AS n FROM property.service_request`)).rows[0].n);
    console.log(`  ${result.assessments.toLocaleString()} assessments, ${result.customers.toLocaleString()} customers, ${result.requests.toLocaleString()} service requests`);

    const registry = JSON.stringify([{ code: 'DEMO', connectionString: loadUrl.toString() }]);
    api = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: { ...env, TZ: 'UTC', NODE_ENV: 'production', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO',
      TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false', LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false',
      LGERP_ENVIRONMENT: 'test', RATE_LIMIT_DISABLED: 'true' }, stdio: process.env.LOAD_DEBUG ? 'inherit' : 'ignore' });
    const BASE = `http://127.0.0.1:${PORT}`;
    let up = false;
    for (let i = 0; i < 120 && !up; i++) { try { up = (await fetch(BASE + '/health')).ok; } catch {} if (!up) await sleep(500); }
    if (!up) throw new Error('The API did not start against the loaded database.');
    const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
    const tok = (await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) })).json()).token;

    // The levy run over every assessment.
    const fy = (await pool.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
    t = Date.now();
    const lv = await fetch(BASE + '/api/rates/levy-run', { method: 'POST', headers: { ...H, Authorization: 'Bearer ' + tok }, body: JSON.stringify({ financialYearId: fy?.id }) });
    const lvBody = await lv.json().catch(() => null);
    result.levy = { status: lv.status, seconds: Math.round((Date.now() - t) / 100) / 10, message: lv.ok ? null : String(lvBody?.message || '').slice(0, 300) };
    result.levy.targetSeconds = Math.round(LEVY_TARGET_SECONDS_PER_10K * Math.max(1, result.assessments / 10000));
    result.levy.met = lv.ok && result.levy.seconds <= result.levy.targetSeconds;
    console.log(`  levy run: ${result.levy.seconds}s (target ${result.levy.targetSeconds}s) ${lv.ok ? '' : `answered ${lv.status}: ${result.levy.message}`}`);

    // The mixed load.
    const json = path.join(os.tmpdir(), `lgerp-load-${process.pid}.json`);
    try {
      execSync(`node ${JSON.stringify(path.join(__dirname, 'loadtest.js'))}`, { cwd: __dirname, stdio: 'inherit',
        env: { ...process.env, BASE, STAFF: String(STAFF), RESIDENTS: String(RESIDENTS), SECONDS: String(SECONDS), WARMUP_SECONDS: '5', JSON_OUT: json } });
    } catch { /* a run with errors still wrote its numbers; they are judged below */ }
    const lt = JSON.parse(fs.readFileSync(json, 'utf8')); fs.unlinkSync(json);
    result.build = lt.build;
    result.endpoints = lt.rows.map((r) => ({ ...r, rps: Math.round(r.rps * 10) / 10, target: targetFor(r.label), met: r.p95 <= targetFor(r.label) && r.errors === 0 }));
    result.totalRequests = lt.totalN; result.totalErrors = lt.totalErr; result.requestsPerSecond = Math.round((lt.totalN / lt.elapsed) * 10) / 10;
    result.met = result.levy.met && result.endpoints.every((e) => e.met) && lt.totalErr === 0;
  } finally {
    try { if (api) api.kill(); } catch {}
    try { fs.unlinkSync(KEYRING); } catch {}
    try { if (pool) await pool.end(); } catch {}
    await sleep(800);
    if (process.env.KEEP !== 'true') { try { await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); } catch {} }
    try { await admin.end(); } catch {}
  }
  result.minutes = Math.round((Date.now() - started) / 6000) / 10;
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `loadtest-${SCALE}.json`), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(OUT, `LOADTEST-RESULTS-${SCALE}.md`), report(result));
  console.log(`\n${result.met ? 'Every target met.' : 'Not every target was met: see the report.'} Written to ${path.join(OUT, `LOADTEST-RESULTS-${SCALE}.md`)}`);
  return result;
}

function report(r) {
  const rows = (r.endpoints || []).map((e) => `| ${e.label} | ${e.n} | ${e.p50} | ${e.p95} | ${e.target} | ${e.errors} | ${e.met ? 'Met' : 'Not met'} |`).join('\n');
  return `# Load test at ${r.scale.toLocaleString()} assessments (ML-40)

Build ${r.build || 'unknown'}, run ${r.startedAt.slice(0, 16).replace('T', ' ')} UTC, ${r.minutes} minutes in all.
Machine: ${r.machine.cpus} cores (${r.machine.cpuModel}), ${r.machine.memoryGb} GB memory, ${r.machine.platform}. API and database on the same machine.

Database: ${(r.assessments || 0).toLocaleString()} assessments, ${(r.customers || 0).toLocaleString()} customers, ${(r.requests || 0).toLocaleString()} service requests.
Load: ${r.staff} staff and ${r.residents} resident request streams for ${r.seconds} seconds (each stream sends its next request as soon as the last returns, so this is far heavier than the same number of people).

## Levy run

${r.levy ? `${r.levy.seconds} seconds over every assessment, against a target of ${r.levy.targetSeconds} seconds: ${r.levy.met ? 'met' : 'not met'}.${r.levy.message ? ` The server answered: ${r.levy.message}` : ''}` : 'Not run.'}

## Response times (milliseconds)

| Endpoint | Requests | Median | 95th percentile | Target (95th) | Errors | Result |
|---|---|---|---|---|---|---|
${rows}

${r.totalRequests || 0} requests at ${r.requestsPerSecond || 0} a second, ${r.totalErrors || 0} errors.

**${r.met ? 'Every target was met.' : 'Not every target was met.'}**

Production will differ: a separate database server, the council's own network and its real data. Run this again on the production servers before go live (see SCALING.md).
`;
}

if (require.main === module) run().then((r) => process.exit(r.met ? 0 : 1)).catch((e) => { console.error('The load test could not run:', e.message); process.exit(2); });
module.exports = { run, targetFor };
