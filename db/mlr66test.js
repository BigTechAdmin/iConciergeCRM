#!/usr/bin/env node
/* =============================================================================
 * Build 66: Administration, System Health and Maintenance, Refresh Test from Live.
 *
 * Gloria, 1 December 2026: "please add a new menu item to refresh the Test
 * database from the Live database. Maybe call it Refresh Test from Live."
 *
 * Proved here, on a running API configured as Test:
 *   - Live's backups are read from LIVE_BACKUP_DIR; a file another environment
 *     wrote is never offered, and nothing outside the folder can be named;
 *   - the refresh needs the contact choice, a reason and the phrase typed;
 *   - it restores Live's copy into Test, marks it Test, scrambles contact details
 *     when asked, records it, and leaves Live's database exactly as it was;
 *   - a database stamped production is refused, whatever the server says it is;
 *   - the masking SQL is the same as Refresh-Test.bat's, character for character;
 *   - release.sh lets a test copy's API read live's backups, read-only.
 * ============================================================================== */
const quietPool = require('./quietpool');
const { spawn, spawnSync, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr66_test';
const LIVE_DB = 'lgerp_mlr66_live';
const PORT = 5596;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr66-keyring-${process.pid}.json`);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-mlr66-'));
const BACKUPS = path.join(TMP, 'test-backups');
const LIVE_MANUAL = path.join(TMP, 'live', 'manual');
const LIVE_NIGHTLY = path.join(TMP, 'live', 'nightly');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const urlFor = (db) => { const u = new URL(src); u.pathname = '/' + db; return u.toString(); };
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);

/* ---- 1. The source -------------------------------------------------------------- */
section('1. The source');
const ps = read('refresh-test-windows.ps1');
const block = (v) => { const i = ps.indexOf(`  $${v} = @"\n`) + `  $${v} = @"\n`.length; return ps.slice(i, ps.indexOf('\n"@', i)); };
const ts = read('apps/api/src/ops/refresh-masking.ts');
const tsBlock = (name) => { const m = new RegExp(`export const ${name} = String\\.raw\`([\\s\\S]*?)\`;`).exec(ts); return m ? m[1] : null; };
ok('The screen scrambles with exactly the SQL Refresh-Test.bat uses (contacts)', tsBlock('CONTACT_SCRAMBLE_SQL') === block('sql') && block('sql').length > 1000);
ok('…and names, postal addresses and identity numbers', tsBlock('IDENTITY_MASK_SQL') === block('identitySql') && block('identitySql').length > 500);
const app = read('apps/web/src/App.tsx');
ok('Refresh Test from Live is in Administration, System Health and Maintenance, after Restore',
  /key: 'restore', label: 'Restore'[^\n]*\n[^\n]*key: 'refreshtest', label: 'Refresh Test from Live'/.test(app) && /<RefreshTestFromLive/.test(app));
const bk = read('apps/api/src/ops/backup-now.service.ts');
ok('A production server refuses, and so does a database stamped production', /if \(env\.isProduction\) throw new ForbiddenException/.test(bk) && /=== 'production'\s*\n?\s*\? 'The database this server uses is stamped as PRODUCTION/.test(bk));
ok('It never connects to Live: it reads Live\'s backups from a folder', /LIVE_BACKUP_DIR/.test(bk) && !/LIVE_DATABASE_URL/.test(bk));
ok('Restore and the refresh share one restore path', (bk.match(/this\.restoreInto\(/g) || []).length === 2);
const rel = read('deploy/release.sh');
ok('release.sh reports release_script 66 or later, and the deploy installs it', /"release_script": (6[6-9]|[7-9][0-9])/.test(rel) && /if \(\$scriptVer -lt (6[6-9]|[7-9][0-9])\)/.test(read('deploy/Deploy-LGERP.ps1')));
ok('…and only a copy that is not live is given live\'s backups, read-only', /if \[ -n "\$COPY" \]; then\n\s+for d in \$LIVE_BACKUP_HOST_DIRS/.test(rel) && /:\/live-backups\/\$name:ro/.test(rel));

/* The release script, with a stand-in docker: the override a test copy gets. */
{
  const copy = path.join(TMP, 'srv', 'lgerp-test'); const bin = path.join(TMP, 'bin');
  for (const d of [path.join(copy, 'ops'), path.join(copy, 'lgerp', 'apps'), path.join(copy, 'releases'), bin, LIVE_MANUAL, LIVE_NIGHTLY]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'deploy/release.sh'), path.join(copy, 'ops', 'release.sh'));
  fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/bash\n[ "$*" = "compose config" ] && { echo "services:"; exit 0; }\nexit 0\n', { mode: 0o755 });
  const liveDb = path.join(TMP, 'live', 'db'); fs.mkdirSync(liveDb, { recursive: true });
  const r = spawnSync('bash', [path.join(copy, 'ops', 'release.sh'), '--backup-folder'], { env: { PATH: `${path.join(TMP, 'bin')}:${process.env.PATH}`, LGERP_BACKUP_HOST_DIR: path.join(TMP, 'test-manual'), LGERP_LIVE_BACKUP_DIRS: `${LIVE_MANUAL} ${liveDb} ${path.join(TMP, 'not-there')}` }, encoding: 'utf8' });
  const ov = fs.existsSync(path.join(copy, 'docker-compose.override.yml')) ? fs.readFileSync(path.join(copy, 'docker-compose.override.yml'), 'utf8') : '';
  ok('A test copy\'s API can read live\'s backup folders, read-only', ov.includes(`- ${LIVE_MANUAL}:/live-backups/manual:ro`) && ov.includes(`- ${liveDb}:/live-backups/nightly:ro`) && /LIVE_BACKUP_DIR: \/live-backups\/manual,\/live-backups\/nightly/.test(ov), r.stdout + r.stderr + ov);
  ok('…a folder that is not there is not mounted', !ov.includes('not-there'));
  ok('…and its own backups still go to its own folder', ov.includes(`- ${path.join(TMP, 'test-manual')}:/backups`));
}

/* ---- 2. On the API -------------------------------------------------------------- */
let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  for (const db of [TEST_DB, LIVE_DB]) { try { await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
}
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  try {
    for (const db of [TEST_DB, LIVE_DB]) {
      await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${db}`);
      execSync('node run.js migrate', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(db) }, stdio: 'ignore' });
      execSync('node run.js seed', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(db) }, stdio: 'ignore' });
    }
  } catch (e) { console.error('Could not prepare the databases:', e.message); await cleanup(admin); process.exit(2); }
  const ldb = quietPool({ connectionString: urlFor(LIVE_DB) });
  const tdb = quietPool({ connectionString: urlFor(TEST_DB) });
  const val = async (pool, q, p = []) => { const r = (await pool.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  let martaId = null;
  const stampDb = async (pool, env) => { await pool.query(`UPDATE platform.environment_stamp SET superseded_at = now() WHERE superseded_at IS NULL`); await pool.query(`INSERT INTO platform.environment_stamp (environment, stamped_by, note) VALUES ($1, 'mlr66', 'test set-up')`, [env]); };
  try {
    /* "Live": stamped production, with a resident only Live has. */
    await stampDb(ldb, 'production');
    await stampDb(tdb, 'test');
    await ldb.query(`UPDATE property.customer SET email = 'marta.live@real-council.example' WHERE id = (SELECT id FROM property.customer ORDER BY id LIMIT 1)`);
    martaId = await val(ldb, `SELECT id FROM property.customer WHERE email = 'marta.live@real-council.example'`);
    await ldb.query(`INSERT INTO property.receipt_type (code, description) VALUES ('ONLY-ON-LIVE-66', 'Made on Live')`);
    const pgDump = process.env.PG_DUMP_PATH || 'pg_dump';
    execSync(`${pgDump} -Fc --no-owner -f "${path.join(LIVE_MANUAL, 'lgerp-production-2026-12-01-02-00-00.dump')}" "${urlFor(LIVE_DB)}"`, { stdio: 'ignore' });
    /* A backup Test itself took, put in Live's folder by mistake: never offered. */
    execSync(`${pgDump} -Fc --no-owner -f "${path.join(LIVE_NIGHTLY, 'lgerp-test-2026-12-01-03-00-00.dump')}" "${urlFor(TEST_DB)}"`, { stdio: 'ignore' });
  } catch (e) { console.error('Could not prepare Live\'s backup:', e.message); await cleanup(admin); process.exit(2); }

  fs.mkdirSync(BACKUPS, { recursive: true });
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...process.env, DATABASE_URL: urlFor(TEST_DB), PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: urlFor(TEST_DB) }]),
        MAINTENANCE: 'false', JOB_WORKER: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE, LGERP_ENVIRONMENT: 'test', BACKUP_DIR: BACKUPS,
        LIVE_BACKUP_DIR: `${LIVE_MANUAL},${LIVE_NIGHTLY}` },
      stdio: process.env.MLR66_LOG ? ['ignore', fs.openSync(process.env.MLR66_LOG, 'w'), fs.openSync(process.env.MLR66_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('Staff sign in', !!gloria);

    section('2. What the Test system offers');
    let r = await api('GET', '/api/ops/backups/refresh', null, gloria);
    const files = r.body?.files || [];
    const live = files.find((f) => f.name === 'lgerp-production-2026-12-01-02-00-00.dump');
    ok('The screen lists Live\'s backup', r.status === 200 && !!live && r.body.allowed === true && r.body.liveFolderConfigured === true, `${r.status} ${JSON.stringify(files.map((f) => f.name))} ${msg(r)}`);
    ok('…never one another environment wrote', !files.some((f) => /lgerp-test-/.test(f.name)));
    ok('…names the database it will replace, without its password', /lgerp_mlr66_test on /.test(r.body?.target || '') && !/postgres:\/\//.test(JSON.stringify(r.body)), r.body?.target);
    ok('…and the phrase to type is REFRESH TEST', r.body?.confirmPhrase === 'REFRESH TEST');
    ok('Nothing outside Live\'s folder can be named', (await api('POST', '/api/ops/backups/refresh/check', { id: '0:../../etc/passwd' }, gloria)).status === 400);
    r = await api('POST', '/api/ops/backups/refresh/check', { id: live?.id }, gloria);
    ok('The backup is checked: it opens, and it is on the same database version as Test', r.status < 300 && r.body?.ok === true && r.body?.behind === false && !!r.body?.backupNewestChange, `${r.status} ${JSON.stringify(r.body)}`);

    section('3. Asking before anything changes');
    const good = { id: live?.id, confirm: 'REFRESH TEST', reason: 'Test this month\'s changes against real data', contacts: 'scramble' };
    ok('The contact choice is required, with no default', (await api('POST', '/api/ops/backups/refresh', { ...good, contacts: '' }, gloria)).status === 400);
    ok('…so is the phrase', (await api('POST', '/api/ops/backups/refresh', { ...good, confirm: 'yes' }, gloria)).status === 400);
    ok('…and a reason', (await api('POST', '/api/ops/backups/refresh', { ...good, reason: '' }, gloria)).status === 400);

    section('4. The refresh');
    r = await api('POST', '/api/ops/backups/refresh', good, gloria);
    ok('It starts, with a safety backup of Test first', r.status < 300 && /before-restore\.dump$/.test(r.body?.safetyBackup || '') && r.body?.contacts === 'scrambled', `${r.status} ${msg(r)}`);
    let st = null;
    /* The refresh replaces Test's sign-ins with Live's, so sign in again when asked (the seeded Live has the same staff). */
    let tok = gloria;
    for (let i = 0; i < 900; i++) { let x = await api('GET', '/api/ops/backups/refresh', null, tok).catch(() => null);
      if (x?.status === 401) { tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' }).catch(() => null))?.body?.token || tok; x = null; } st = x?.status === 200 ? x.body : null; if (st && Array.isArray(st.files) && !st.running && st.last) break; await sleep(500); }
    ok('The refresh succeeds', st?.last?.ok === true, JSON.stringify(st?.last?.log?.slice(-5)));
    ok('Test now holds Live\'s data', await val(tdb, `SELECT count(*)::int FROM property.receipt_type WHERE code = 'ONLY-ON-LIVE-66'`) === 1);
    ok('…marked as Test, by the refresh', await val(tdb, `SELECT environment FROM platform.environment_stamp WHERE superseded_at IS NULL`) === 'test'
      && /Refreshed from Live backup lgerp-production-2026-12-01-02-00-00\.dump, contact details scrambled/.test(await val(tdb, `SELECT note FROM platform.environment_stamp WHERE superseded_at IS NULL`) || ''));
    const emailNow = await val(tdb, `SELECT email FROM property.customer WHERE id = $1`, [martaId]);
    ok('…with the resident\'s real email address scrambled', !!emailNow && emailNow !== 'marta.live@real-council.example' && /@example\.com$/.test(emailNow), emailNow);
    ok('…and the refresh recorded, with what happened to contact details', st?.history?.some((h) => h.outcome === 'ok' && h.contacts === 'scrambled' && h.file === 'lgerp-production-2026-12-01-02-00-00.dump'), JSON.stringify(st?.history?.[0]));
    ok('…and in the restore record, with who did it and why', await val(tdb, `SELECT count(*)::int FROM platform.backup_restore_run WHERE file_name = 'Live: lgerp-production-2026-12-01-02-00-00.dump' AND status = 'success' AND reason LIKE 'Refresh Test from Live:%'`) === 1);
    ok('Live\'s database is exactly as it was: still production, still the real address', await val(ldb, `SELECT environment FROM platform.environment_stamp WHERE superseded_at IS NULL`) === 'production'
      && await val(ldb, `SELECT email FROM property.customer WHERE id = $1`, [martaId]) === 'marta.live@real-council.example');
    ok('The safety backup of Test is in Test\'s own folder', fs.readdirSync(BACKUPS).some((f) => /^lgerp-test-.*-before-restore\.dump$/.test(f)));

    section('5. Never over a database stamped production');
    await stampDb(tdb, 'production');
    await sleep(200);
    r = await api('GET', '/api/ops/backups/refresh', null, tok);
    ok('A database stamped production is not offered for refreshing', r.body?.allowed === false && /stamped as PRODUCTION/.test(r.body?.refusal || ''), JSON.stringify({ a: r.body?.allowed, r: r.body?.refusal }));
    r = await api('POST', '/api/ops/backups/refresh', { ...good, contacts: 'keep' }, tok);
    ok('…and a refresh is refused', r.status === 403, `${r.status} ${msg(r)}`);
  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  } finally {
    try { await tdb.end(); } catch {}
    try { await ldb.end(); } catch {}
  }
  ok('The build is stamped 66 or later', /crm-2026-1[12]-(6[6-9]|[7-9][0-9])/.test(read('apps/api/src/version.ts')));
  console.log(`\nBuild 66: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Build 66 test could not run:', e.message); process.exit(2); });
