/* =============================================================================
 * LGERP — the scale SCENARIOS.
 *
 * `db/loadtest.js` answers one question: how much ordinary staff-and-resident
 * traffic does one API node carry, and how does latency behave as concurrency
 * rises. That is the right first question and it is deliberately the only one it
 * asks.
 *
 * This file asks the others — the ones a steady mixed load never reaches, and
 * that a council reaches on a specific bad morning:
 *
 *   brand      Does the per-council brand cache actually hold under concurrency,
 *              or is it a query on every server-rendered page and every branded
 *              email? And when it is invalidated, do N simultaneous readers
 *              produce one loader call or N?
 *   queue      How fast does the job queue actually drain, and does every job
 *              run exactly once when several API instances compete for it?
 *   cutover    What does a 20,000-row migration load do to the people trying to
 *              work while it runs — and does the connection pool starve?
 *   register   What does an unauthenticated flood of the public governance
 *              register do to the council's own staff, the morning after a
 *              contentious meeting?
 *   soak       What only shows up after half an hour: memory growth, leaked
 *              connections, unbounded caches, a queue that never drains.
 *
 * NONE OF THIS IS IN THE RELEASE GATE, and it should not be. Every scenario here
 * needs a council-sized database and minutes of wall clock, and its answer is a
 * set of numbers to read rather than a pass or a fail on a code change. What DID
 * go in the gate is the small, deterministic part — see hardeningtest.js §18 and
 * §18b, which prove the two BEHAVIOURS this file found (a poisoned housekeeping
 * transaction, and a daily job enqueued every tick) without needing volume or
 * timing.
 *
 * ---- BUILDING THE DATABASE ---------------------------------------------------
 *   createdb lgerp_scaleload
 *   export DATABASE_URL=postgres://postgres:postgres@localhost:5432/lgerp_scaleload
 *   node db/run.js migrate && node db/run.js seed
 *   node db/genroll.js 100000                 # rating roll + properties
 *   node db/genresidents.js 100000 250000     # customers, portal accounts, requests
 *
 * genroll.js is NOT re-runnable against a database it has already filled (the
 * property numbers collide). Build the volume you want in one go, or drop the
 * database and start again.
 *
 * ---- RUNNING -----------------------------------------------------------------
 *   # a production start, not the dev server, against THAT database:
 *   cd apps/api && DATABASE_URL=… PORT=3100 NODE_ENV=production node dist/main.js
 *
 *   BASE=http://127.0.0.1:3100 node db/scaleload.js brand
 *   BASE=http://127.0.0.1:3100 node db/scaleload.js queue 1500
 *   BASE=http://127.0.0.1:3100 node db/scaleload.js cutover 20000
 *   BASE=http://127.0.0.1:3100 node db/scaleload.js register 60 35
 *   BASE=http://127.0.0.1:3100 node db/scaleload.js soak 30
 *
 * Several scenarios are only meaningful WHILE ordinary traffic is running, so
 * start db/loadtest.js in another shell first — each one says so when it starts.
 * `register` and `queue` also read the database directly, so DATABASE_URL must
 * point at the same database the API is serving.
 *
 * ---- READING THE RESULTS -----------------------------------------------------
 * See SCALING.md, "What was measured" — it carries the numbers these scenarios
 * produced on a two-core container running the API and PostgreSQL together, and,
 * more usefully, what each number MEANS and which of them are container-bound
 * rather than product-bound.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const COUNCIL = process.env.LGERP_COUNCIL || 'DEMO';
const H = { 'Content-Type': 'application/json', 'X-Council-Code': COUNCIL };
const METRICS = `/metrics.json${process.env.METRICS_TOKEN ? `?token=${process.env.METRICS_TOKEN}` : ''}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pc = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);

async function get(path, tok) {
  const t0 = Date.now();
  try {
    const r = await fetch(BASE + path, { headers: { ...H, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) } });
    await r.arrayBuffer();
    return { ms: Date.now() - t0, status: r.status };
  } catch { return { ms: Date.now() - t0, status: 0 }; }
}
const metrics = () => fetch(BASE + METRICS, { headers: H }).then((r) => r.json()).catch(() => null);
async function staffToken() {
  const r = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: H,
    body: JSON.stringify({ username: process.env.STAFF_USER || 'gloria', password: process.env.STAFF_PASS || 'lgerp' }),
  }).then((x) => x.json()).catch(() => null);
  if (!r?.token) { console.error('Could not sign in — set STAFF_USER / STAFF_PASS.'); process.exit(2); }
  return r.token;
}
function db() {
  if (!process.env.DATABASE_URL) { console.error('This scenario needs DATABASE_URL, pointing at the database the API is serving.'); process.exit(2); }
  return quietPool({ connectionString: process.env.DATABASE_URL, max: 3 });
}

/**
 * Sample the pool once a second for `secs`, and say what its WORST moment was.
 *
 * The end-of-run snapshot every load test used to print is taken after the load
 * has stopped, which is exactly when the pool is idle again — so it reported a
 * healthy pool on runs that had spent 85% of their time with requests queueing.
 * The interesting number is the peak, during.
 */
async function watchPool(secs, label = 'pool') {
  const samples = [];
  const until = Date.now() + secs * 1000;
  while (Date.now() < until) {
    const m = await metrics();
    for (const p of m?.pools || []) samples.push(p);
    await sleep(1000);
  }
  if (!samples.length) return console.log(`  ${label}: no samples (the API never answered /metrics.json)`);
  const waited = samples.filter((p) => p.waiting > 0).length;
  console.log(`  ${label}: peak ${Math.max(...samples.map((p) => p.total))} connections, `
    + `lowest idle ${Math.min(...samples.map((p) => p.idle))}, peak ${Math.max(...samples.map((p) => p.waiting))} waiting `
    + `(queueing in ${waited}/${samples.length} samples = ${((waited / samples.length) * 100).toFixed(0)}%)`);
  return samples;
}

// ===========================================================================
//  brand — the cache every printed document and every branded email reads
// ===========================================================================
/**
 * BrandService caches `platform.council` in CacheService's COUNCIL namespace.
 * Two things have to be true for that to be worth anything at council scale, and
 * neither is obvious from reading the code:
 *
 *   1. A warm cache serves concurrent readers with NO query at all. (If the read
 *      were per-request it would be one extra SELECT on every rate notice, every
 *      certificate and every automated email.)
 *   2. A COLD cache — the moment after somebody changes the council's colour, or
 *      after the cross-instance signal clears it — collapses N simultaneous
 *      readers into ONE loader call rather than N. That is what `inflight` in
 *      CacheService is for, and a stampede is exactly what a cache invalidation
 *      under load produces if it is not.
 *
 * The count comes from the cache's own entry count plus the request timings; for
 * a statement-level count, set `log_statement='all'` in PostgreSQL and read the
 * log around the burst (that is how the numbers in SCALING.md were taken).
 */
async function scenarioBrand(concurrency = 200) {
  console.log(`brand cache — ${concurrency} simultaneous readers of /api/brand\n`);
  const entries = async () => ((await metrics())?.caches || []).filter((c) => c.namespace === 'council')
    .reduce((s, c) => s + c.entries, 0);

  await get('/api/brand');                                   // warm
  await sleep(300);
  console.log(`  cache entries, warm: ${await entries()}`);
  let t0 = Date.now();
  let rs = await Promise.all(Array.from({ length: concurrency }, () => get('/api/brand')));
  const warmMs = Date.now() - t0;
  const warmTimes = rs.map((r) => r.ms).sort((a, b) => a - b);
  console.log(`  WARM: ${concurrency} requests in ${warmMs}ms — p50 ${pc(warmTimes, 50)}ms, p95 ${pc(warmTimes, 95)}ms, `
    + `statuses ${JSON.stringify(rs.reduce((a, r) => (a[r.status] = (a[r.status] || 0) + 1, a), {}))}`);

  // Invalidate the way another instance does — through platform.cache_signal —
  // and wait for this instance's signal poll to notice.
  const pool = db();
  await pool.query(`INSERT INTO platform.cache_signal (namespace, generation, bumped_at) VALUES ('council',1,now())
                    ON CONFLICT (namespace) DO UPDATE SET generation = platform.cache_signal.generation + 1, bumped_at = now()`);
  for (let i = 0; i < 30 && (await entries()) !== 0; i++) await sleep(1000);
  console.log(`  cache entries after a cross-instance invalidation: ${await entries()}`
    + ' (0 means the signal poll saw the bump — this is the cross-instance path, not a local one)');

  t0 = Date.now();
  rs = await Promise.all(Array.from({ length: concurrency }, () => get('/api/brand')));
  const coldMs = Date.now() - t0;
  const coldTimes = rs.map((r) => r.ms).sort((a, b) => a - b);
  console.log(`  COLD: ${concurrency} requests in ${coldMs}ms — p50 ${pc(coldTimes, 50)}ms, p95 ${pc(coldTimes, 95)}ms, `
    + `statuses ${JSON.stringify(rs.reduce((a, r) => (a[r.status] = (a[r.status] || 0) + 1, a), {}))}`);
  console.log(`  cache entries afterwards: ${await entries()}`);
  console.log('\n  A cold burst that costs about the same as a warm one is single-flight working:');
  console.log('  one loader call served every reader. A cold burst that costs N× the warm one is a stampede.');
  console.log(`  Some 429s in either burst are the route's own rate limit (BRAND_RATE_LIMIT, default 240/min per IP),`);
  console.log('  not a failure — lower the concurrency or raise the limit for the test.');
  await pool.end();
}

// ===========================================================================
//  queue — how fast the job worker actually drains, and exactly-once claiming
// ===========================================================================
/**
 * The ceiling is arithmetic and it is easy to miss: a worker claims at most
 * JOB_BATCH jobs, runs them, and then WAITS JOB_POLL_MS before looking again. So
 * one instance drains at most JOB_BATCH / JOB_POLL_MS jobs per second — 2.5/s on
 * the defaults (5 per 2s) — no matter how fast the handler is.
 *
 * That is the number to compare against the bulk work a council actually does:
 * an AR dunning run is one job per debtor.
 *
 * The scenario also proves the competing-consumers claim. Run two or three API
 * instances against the same database first; every job must end with attempts=1,
 * which is only true if `FOR UPDATE SKIP LOCKED` never handed the same row to two
 * workers.
 */
async function scenarioQueue(n = 1500) {
  const pool = db();
  console.log(`job queue — draining ${n} jobs\n`);
  await pool.query(`DELETE FROM platform.job WHERE queue='scaleload.noop'`);
  // A queue with no registered handler: the worker claims it and dead-letters it
  // immediately. That exercises the claim/complete machinery at full rate with
  // no external dependency and no side effects. max_attempts 1 so each job is
  // touched exactly once and the queue drains monotonically.
  await pool.query(
    `INSERT INTO platform.job (queue, payload, run_at, max_attempts, priority)
     SELECT 'scaleload.noop', '{}'::jsonb, now(), 1, 100 FROM generate_series(1, $1)`, [n]);
  const t0 = Date.now();
  let last = n;
  for (;;) {
    await sleep(5000);
    const left = Number((await pool.query(`SELECT count(*)::int n FROM platform.job WHERE queue='scaleload.noop' AND status='queued'`)).rows[0].n);
    const el = (Date.now() - t0) / 1000;
    console.log(`  [${el.toFixed(0)}s] ${left} queued  (${((last - left) / 5).toFixed(1)} jobs/s over the last 5s)`);
    last = left;
    if (!left) break;
    if (el > 1800) { console.log('  giving up after 30 minutes'); break; }
  }
  const el = (Date.now() - t0) / 1000;
  const r = (await pool.query(
    `SELECT count(*)::int n, min(attempts)::int lo, max(attempts)::int hi, count(DISTINCT locked_by)::int workers
       FROM platform.job WHERE queue='scaleload.noop'`)).rows[0];
  console.log(`\n  drained ${r.n} jobs in ${el.toFixed(0)}s = ${(r.n / el).toFixed(1)} jobs/second`);
  console.log(`  attempts per job: min ${r.lo}, max ${r.hi}  ${r.hi === 1 ? '— every job was claimed exactly once' : '— a job was claimed more than once, or retried'}`);
  console.log(`  ceiling for one instance = JOB_BATCH / JOB_POLL_MS (default 5 / 2s = 2.5 jobs/s); divide the`);
  console.log('  measured rate by that to see how many workers were really taking part.');
  await pool.query(`DELETE FROM platform.job WHERE queue='scaleload.noop'`);
  await pool.end();
}

// ===========================================================================
//  cutover — a migration load while the council is trying to work
// ===========================================================================
/**
 * The migration module chunks its work (MIGRATION_CHUNK, default 1,000 rows) and
 * runs it as a JOB, so it is not one enormous transaction — but each chunk still
 * holds a pool connection for a real transaction and sets
 * `session_replication_role = replica` inside it.
 *
 * Run db/loadtest.js in another shell at the same time. The number that matters
 * is not how long the load takes; it is what happens to everybody else's p95
 * while it runs, and whether the pool starves.
 */
async function scenarioCutover(rows = 20000) {
  const tok = await staffToken();
  const streetRow = process.env.CUTOVER_STREET || '';
  const pool = db();
  let street = streetRow, suburb = process.env.CUTOVER_SUBURB || '';
  if (!street || !suburb) {
    const r = (await pool.query(
      `SELECT s.name AS street, sub.name AS suburb FROM property.street s
         JOIN property.suburb sub ON sub.id = s.suburb_id ORDER BY s.name LIMIT 1`)).rows[0];
    if (!r) { console.error('No streets in the register — a property load needs one. Seed the database first.'); process.exit(2); }
    street = r.street; suburb = r.suburb;
  }
  await pool.end();

  console.log(`cutover — ${rows.toLocaleString()} property rows into "${street}, ${suburb}"`);
  console.log('  (run db/loadtest.js in another shell to see what this does to everybody else)\n');
  const stamp = Date.now().toString(36).toUpperCase();
  const lines = ['Property Number,Address,House Number,Street Name,Suburb,Land Classification'];
  for (let i = 1; i <= rows; i++) {
    lines.push(`CUT${stamp}${String(i).padStart(7, '0')},"${i} ${street} Street, ${suburb}",${i},${street},${suburb},RES`);
  }
  const csv = lines.join('\n') + '\n';

  const post = (p, b) => fetch(BASE + p, { method: 'POST', headers: { ...H, Authorization: 'Bearer ' + tok }, body: JSON.stringify(b) })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const t0 = Date.now();
  const created = await post('/api/migration/batches', { entity: 'property', fileName: 'cutover.csv', mode: 'commit' });
  if (created.status >= 400) { console.error('could not create the batch:', created.body); process.exit(2); }
  const id = created.body.batchId;
  const CH = 3 * 1024 * 1024;
  for (let i = 0, seq = 0; i < csv.length; i += CH, seq++) {
    const r = await post(`/api/migration/batches/${id}/chunk`, { seq, content: csv.slice(i, i + CH) });
    if (r.status >= 400) { console.error('chunk refused:', r.body); process.exit(2); }
  }
  const started = await post(`/api/migration/batches/${id}/start`, {});
  if (started.status >= 400) { console.error('start refused:', started.body); process.exit(2); }
  console.log(`  uploaded ${(csv.length / 1048576).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(1)}s; batch ${id}`);

  const poolWatch = watchPool(3600, 'pool during the load');   // ended by process exit
  let last = '';
  for (let i = 0; i < 7200; i++) {
    const p = (await fetch(BASE + `/api/migration/batches/${id}`, { headers: { ...H, Authorization: 'Bearer ' + tok } })
      .then((r) => r.json()).catch(() => ({})));
    const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
    const now = `${p.status}/${p.stage}`;
    if (now !== last) { console.log(`  [${((Date.now() - t0) / 1000).toFixed(0)}s] ${now}`); last = now; }
    if (terminal.includes(p.status)) {
      console.log(`\n  finished in ${((Date.now() - t0) / 1000).toFixed(1)}s — ${p.status}, `
        + `${p.appliedCount ?? p.applied_count ?? '?'} applied, ${p.errorCount ?? p.error_count ?? 0} errors`);
      break;
    }
    await sleep(500);
  }
  void poolWatch;
  await watchPool(10, 'pool just after the load');
  console.log('\n  Compare the load-test p95s from the same window against a run without this scenario.');
  console.log('  A pool that shows requests waiting is NOT automatically the bottleneck — check whether');
  console.log('  PostgreSQL was actually busy:  select count(*) filter (where state=\'active\') from pg_stat_activity;');
}

// ===========================================================================
//  register — an unauthenticated flood of the public governance register
// ===========================================================================
/**
 * The morning after a contentious meeting. These endpoints have no session in
 * front of them, they read through the three public views that re-derive
 * confidentiality, and they share one process and one pool with the staff who
 * are trying to do their jobs.
 *
 * The shipped limit is per IP (PORTAL_QUERY_RATE_LIMIT, default 240/min), so a
 * single machine running this scenario will be throttled long before a real
 * crowd would be. To model N residents on N connections rather than one, start
 * the API for the test with a high PORTAL_QUERY_RATE_LIMIT and read the
 * concurrency as "N separate addresses"; the aggregate request rate is what the
 * server actually feels either way.
 */
async function scenarioRegister(concurrency = 60, secs = 35) {
  console.log(`public register flood — ${concurrency} anonymous clients for ${secs}s`);
  console.log('  (run db/loadtest.js in another shell: the interesting number is what happens to THEM)\n');
  const paths = ['/api/portal/meetings', '/api/portal/decisions', '/api/portal/decisions?q=recommendation'];
  const times = []; const status = {};
  let stop = false;
  const watching = watchPool(secs, 'pool during the flood');
  setTimeout(() => { stop = true; }, secs * 1000);
  const t0 = Date.now();
  await Promise.all(Array.from({ length: concurrency }, async (_, i) => {
    let k = i;
    while (!stop) {
      const r = await get(paths[k % paths.length]);
      status[r.status] = (status[r.status] || 0) + 1;
      times.push(r.ms);
      k++;
    }
  }));
  const el = (Date.now() - t0) / 1000;
  times.sort((a, b) => a - b);
  console.log(`  ${times.length} requests = ${(times.length / el).toFixed(0)} req/s   `
    + `p50=${pc(times, 50)}ms p95=${pc(times, 95)}ms p99=${pc(times, 99)}ms max=${times[times.length - 1]}ms`);
  console.log(`  statuses: ${JSON.stringify(status)}   (429 = the per-IP rate limit doing its job)`);
  await watching;
}

// ===========================================================================
//  soak — what a burst test cannot see
// ===========================================================================
/**
 * Run this WITH db/loadtest.js looping in another shell. It samples the things
 * that only move over tens of minutes: resident memory, the number of PostgreSQL
 * backends (a connection leak), the size of the in-process caches (an unbounded
 * cache), and the queue depth (work that never drains).
 *
 * A flat line on every column is the pass. A slope on any of them is the finding.
 */
async function scenarioSoak(minutes = 30) {
  const pool = db();
  console.log(`soak — sampling every 60s for ${minutes} minutes`);
  console.log('  (run db/loadtest.js in a loop in another shell — this measures, it does not generate load)\n');
  /* The API's resident memory, read from the operating system rather than from
   * the API — a process that is leaking is exactly the one whose own report you
   * would not want to trust, and /metrics.json does not publish memory anyway.
   * Best-effort: it works when the API is on this machine, and prints a dash
   * when it is not. */
  const apiRssMb = () => {
    try {
      const { execSync } = require('child_process');
      const pid = execSync(`pgrep -f 'node dist/main.js' | head -1`, { shell: '/bin/bash' }).toString().trim();
      if (!pid) return null;
      const kb = Number(require('fs').readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1]) * 4;  // pages → KB
      return Math.round(kb / 1024);
    } catch { return null; }
  };

  console.log('  elapsed   rss_mb   pg_backends   pool t/i/w   cache_entries   jobs_live/total');
  const start = Date.now();
  const first = {};
  while (Date.now() - start < minutes * 60_000) {
    const m = await metrics();
    const p = (m?.pools || [])[0] || {};
    const caches = (m?.caches || []).reduce((s, c) => s + c.entries, 0);
    const backends = Number((await pool.query(
      `SELECT count(*)::int n FROM pg_stat_activity WHERE datname = current_database()`)).rows[0].n);
    const jobs = (await pool.query(
      `SELECT count(*) FILTER (WHERE status IN ('queued','running'))::int live, count(*)::int total FROM platform.job`)).rows[0];
    const rssMb = apiRssMb();
    const el = Math.round((Date.now() - start) / 1000);
    if (first.caches === undefined) { first.caches = caches; first.backends = backends; first.rss = rssMb; }
    console.log(`  ${String(el + 's').padEnd(9)} ${String(rssMb ?? '—').padEnd(8)} ${String(backends).padEnd(13)} `
      + `${`${p.total}/${p.idle}/${p.waiting}`.padEnd(11)} ${String(caches).padEnd(15)} ${jobs.live}/${jobs.total}`);
    await sleep(60_000);
  }
  console.log(`\n  cache entries: ${first.caches} at the start, ${(await metrics())?.caches?.reduce((s, c) => s + c.entries, 0)} at the end`);
  console.log(`  PostgreSQL backends: ${first.backends} at the start, `
    + `${(await pool.query(`SELECT count(*)::int n FROM pg_stat_activity WHERE datname = current_database()`)).rows[0].n} at the end`);
  console.log(`  API resident memory: ${first.rss ?? '—'} MB at the start, ${apiRssMb() ?? '—'} MB at the end`);
  await pool.end();
}

// ===========================================================================
(async () => {
  const [, , what, a, b] = process.argv;
  const health = await fetch(BASE + '/health').then((r) => r.json()).catch(() => null);
  if (!health) { console.error(`No API at ${BASE}. Start one against a council-sized database first.`); process.exit(2); }
  console.log(`LGERP scale scenarios — ${BASE}, build ${health.build}\n`);
  switch ((what || '').toLowerCase()) {
    case 'brand': return scenarioBrand(Number(a || 200));
    case 'queue': return scenarioQueue(Number(a || 1500));
    case 'cutover': return scenarioCutover(Number(a || 20000));
    case 'register': return scenarioRegister(Number(a || 60), Number(b || 35));
    case 'soak': return scenarioSoak(Number(a || 30));
    default:
      console.log('Usage: node db/scaleload.js <brand|queue|cutover|register|soak> [args]');
      console.log('  brand    [concurrency=200]      cache hit rate and stampede behaviour');
      console.log('  queue    [jobs=1500]            job drain rate and exactly-once claiming');
      console.log('  cutover  [rows=20000]           a migration load, with the pool watched');
      console.log('  register [clients=60] [secs=35] an unauthenticated public-register flood');
      console.log('  soak     [minutes=30]           memory, connections, caches, queue depth');
      console.log('\nRead the header of this file for how to build the database these need.');
      process.exit(2);
  }
})().catch((e) => { console.error('Scenario could not run:', e.message); process.exit(2); });
