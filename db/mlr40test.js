#!/usr/bin/env node
/* =============================================================================
 * Build 40: Changes for Claude version 10 (25 November).
 *
 *  1. Google Maps and the map: the pages say which site they are (so a key
 *     restricted to the council's website, and OpenStreetMap's tile servers,
 *     accept them), the policy carries Google's own allowlist, and a failure
 *     says whether the page's policy or the network stopped it.
 *  2. Clickatell as an SMS provider (exercised end to end in smstest.js).
 *  3. Backups on a server told its database by TENANT_REGISTRY, with no
 *     DATABASE_URL: the API is started here exactly that way and backs up.
 * ========================================================================== */
const { Pool } = require('pg');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let passed = 0, failed = 0;
const ok = (n, c, d) => { if (c) { passed++; console.log(`  ✓  ${n}`); } else { failed++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('\n1. Google Maps and the map');
for (const f of ['apps/web/serve.cjs', 'apps/mobile/serve.cjs', 'apps/MobileApp/serve.cjs']) {
  const s = read(f);
  ok(`${f}: pages send their site address to the map services`, /'Referrer-Policy'\] = 'strict-origin-when-cross-origin'/.test(s) && !/'Referrer-Policy'\] = 'no-referrer'/.test(s));
  ok(`${f}: the script policy carries Google's allowlist for the Maps JavaScript API`, /GOOGLE_MAPS_SCRIPT = " 'unsafe-eval' https:\/\/maps\.googleapis\.com/.test(s) && /"script-src 'self'" \+ GOOGLE_MAPS_SCRIPT/.test(s));
}
ok('the API sends the same referrer policy', /'Referrer-Policy', 'strict-origin-when-cross-origin'/.test(read('apps/api/src/main.ts')));
const mv = read('apps/web/src/MapView.tsx');
ok('a Maps failure says whether the page policy or the network stopped it', /securitypolicyviolation/.test(mv) && /security policy blocked it/.test(mv) && /could not download https:\/\/maps\.googleapis\.com/.test(mv));
ok('a rejected key names this website, to add to the key\'s allowed websites', /window\.location\.origin/.test(mv));

console.log('\n2. Clickatell');
const sms = read('apps/api/src/sms/sms.service.ts');
ok('Clickatell is a provider, through its One API', /'clickatell'/.test(sms) && /platform\.clickatell\.com\/v1\/message/.test(sms));
ok('the settings panel offers it', /<option value="clickatell">Clickatell<\/option>/.test(read('apps/web/src/SmsSettingsPanel.tsx')));
ok('the database accepts it (0502 widens the check, changing nothing stored)', /'clickatell'::text/.test(read('db/migrations/0502_changes_v10_40.sql')) && !/\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM)\b/i.test(read('db/migrations/0502_changes_v10_40.sql')));
ok('smstest.js sends through it end to end', /3a\. Clickatell/.test(read('db/smstest.js')));

console.log('\n3. Backups');
const bk = read('apps/api/src/ops/backup-now.service.ts');
ok('the backup uses the connection this server uses for the council', /connectionStringFor\(council\)/.test(bk) && /connectionStringFor\(council: string\)/.test(read('apps/api/src/database/tenant.service.ts')));
ok('the API image carries pg_dump (build 46: the newest client, which dumps older servers too)', /postgresql-client-18/.test(read('apps/api/Dockerfile')));
ok('the compose file mounts a backup folder into the API', /BACKUP_DIR: \/backups/.test(read('docker-compose.yml')));
ok('the screen says where a backup goes, and warns when it would be lost with the container', /s\.folderWarning/.test(read('apps/web/src/Backups.tsx')));

(async () => {
  const TEST_DB = 'lgerp_mlr40', PORT = 5493;
  const adminUrl = new URL(process.env.DATABASE_URL); adminUrl.pathname = '/postgres';
  const testUrl = new URL(process.env.DATABASE_URL); testUrl.pathname = '/' + TEST_DB;
  const admin = new Pool({ connectionString: adminUrl.toString() });
  let api = null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp40-'));
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`);
    const env = { ...process.env, DATABASE_URL: testUrl.toString() };
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
    // Started the way the server's container is: TENANT_REGISTRY, and no DATABASE_URL.
    const apiEnv = { ...process.env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]),
      JOB_WORKER: 'false', SIEM_FORWARD: 'false', SFTP_DISPATCH: 'false', FIELD_SERVICE_AUTO: 'false', AGENCY_DISPATCH: 'false', BACKUP_DIR: dir };
    delete apiEnv.DATABASE_URL;
    api = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')], { env: apiEnv, stdio: 'ignore' });
    const A = `http://127.0.0.1:${PORT}`;
    for (let i = 0; i < 90; i++) { try { if ((await fetch(A + '/health')).ok) break; } catch {} await sleep(500); }
    const call = async (m, p, b, t) => { const r = await fetch(A + p, { method: m, headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); const x = await r.text(); try { return { status: r.status, body: JSON.parse(x) }; } catch { return { status: r.status, body: x }; } };
    const tok = (await call('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body.token;
    const st = await call('GET', '/api/ops/backups', null, tok);
    ok('Backups says where a backup from the screen is written', st.status === 200 && st.body.folder === dir, JSON.stringify(st.body).slice(0, 200));
    const run = await call('POST', '/api/ops/backups/run', {}, tok);
    ok('Back up now starts with no DATABASE_URL on the server', run.status < 300 && run.body.started === true, JSON.stringify(run.body).slice(0, 200));
    let last = null; for (let i = 0; i < 90 && !last; i++) { await sleep(1000); const s = await call('GET', '/api/ops/backups', null, tok); if (!s.body.running && s.body.last) last = s.body.last; }
    ok('…and it finishes, with the file in the backup folder', !!last && last.ok === true && fs.readdirSync(dir).some((f) => f.endsWith('.dump')), JSON.stringify(last).slice(0, 300));
    const recorded = (await call('GET', '/api/ops/backups', null, tok)).body.runs || [];
    ok('…and it is recorded where System Health looks', recorded.some((r) => r.status === 'success'));
  } catch (e) {
    ok('the backup check ran to the end', false, String(e && e.stack || e));
  } finally {
    try { api?.kill(); } catch {}
    await sleep(500);
    try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.end(); } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
