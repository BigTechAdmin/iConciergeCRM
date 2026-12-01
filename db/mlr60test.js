#!/usr/bin/env node
/* =============================================================================
 * Build 60: Changes for Claude version 20.
 *
 *   Administration  System Health, Backups and Restore are one folder, System Health
 *                   and Maintenance; the backup folder is found from the server's own
 *                   mounts when BACKUP_DIR was never set, so the Backups and Restore
 *                   warnings clear without a change on the server
 *   Council         Council Details is part of Council Identity (Location defaults), its
 *                   State box gone because the Jurisdiction already says it; the screen
 *                   offers Guided steps or List, like the other long forms
 *
 * A throwaway database and the API started on it.
 * ============================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr60';
const PORT = 5591;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr60-keyring-${process.pid}.json`);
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

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  if (!process.env.MLR60_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

/* ---- 1. The source -------------------------------------------------------------- */
section('1. The source');
{
  const app = read('apps/web/src/App.tsx');
  const fold = app.split("sub: 'System Health and Maintenance', items: [")[1]?.split('],')[0] || '';
  ok('System Health, Backups and Restore are one Administration folder, System Health and Maintenance',
    /key: 'systemhealth'/.test(fold) && /key: 'backups'/.test(fold) && /key: 'restore'/.test(fold));
  ok('…and nowhere else on the menu', (app.match(/key: 'backups', label: 'Backups'/g) || []).length === 1 && (app.match(/key: 'restore', label: 'Restore'/g) || []).length === 1 && (app.match(/key: 'systemhealth', label: 'System Health'/g) || []).length === 1);
  ok('…each with the permission it had', /can\('admin\.health'\) \? \[\{ key: 'systemhealth'/.test(fold) && /can\('admin\.health'\) \? \[\{ key: 'backups'/.test(fold) && /can\('admin\.config'\) \? \[\{ key: 'restore'/.test(fold));
  ok('Council Details has no menu entry and no screen of its own; an old link opens Council Identity',
    !/label: 'Council Details'/.test(app) && !fs.existsSync(path.join(ROOT, 'apps/web/src/CouncilDetails.tsx')) && /\(nav === 'council' \|\| nav === 'councilidentity'\) && <CouncilIdentityScreen/.test(app));
  const ci = read('apps/web/src/CouncilIdentity.tsx');
  ok('Council Identity holds the location defaults, without a second State box', /Location defaults for a new property/.test(ci) && /api\.setPropertyDefaults\(defs\)/.test(ci) && !/code: 'state'/.test(ci) && /Its State is the Jurisdiction above/.test(ci));
  ok('…and offers Guided steps or List, with the steps named and a check before saving', /\['guided', 'Guided steps'\], \['list', 'List'\]/.test(ci) && /<WizardStepper /.test(ci) && /const STEPS = \['The council', 'Contact details', 'How ratepayers pay', 'Location defaults', 'Check and save'\]/.test(ci));
  ok('…and Next stops at a missing council name', /Council name is required before you can go on\./.test(ci));
  const bk = read('apps/api/src/ops/backup-now.service.ts');
  ok('The backup folder is found rather than only configured', /backupFolder\(root\)\.dir/.test(bk) && /folderNote: backupFolderNote/.test(bk) && /folderUnsafe\(\)/.test(bk));
  ok('…and both screens say where the backups are kept', (read('apps/web/src/Backups.tsx').match(/s\.folderNote && <p className="lg-hint">/g) || []).length === 2);
  ok('The build is stamped 60 or later', /crm-2026-11-(6[0-9]|[7-9][0-9])/.test(read('apps/api/src/version.ts')));
}

/* ---- 2. Where a backup goes ----------------------------------------------------- */
section('2. Where a backup goes, inside a container');
{
  const bf = require(path.join(ROOT, 'apps/api/dist/ops/backup-folder.js'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-mlr60-'));
  const saved = { BACKUP_DIR: process.env.BACKUP_DIR, ATTACHMENT_DIR: process.env.ATTACHMENT_DIR };
  delete process.env.BACKUP_DIR;
  const info = [
    '22 1 0:21 / / rw,relatime - overlay overlay rw',
    '23 22 0:22 / /proc rw - proc proc rw',
    '24 22 0:23 / /dev rw - tmpfs tmpfs rw',
    '30 22 8:1 /var/lib/docker/volumes/att/_data /var/lib/lgerp/attachments rw - ext4 /dev/sda1 rw',
    '31 22 8:1 /etc/hosts /etc/hosts rw - ext4 /dev/sda1 rw',
    '32 22 8:1 /mnt/x /mnt/lgerp\\040backups rw - ext4 /dev/sda1 rw',
  ].join('\n');
  const m = bf.serverMounts(info);
  ok('The server\'s own folders are read from the mount table: not the image, /proc, /dev or a single file', m.length === 2 && m.includes('/var/lib/lgerp/attachments') && m.includes('/mnt/lgerp backups'), JSON.stringify(m));
  const named = path.join(tmp, 'srv-backups'); fs.mkdirSync(named);
  let f = bf.backupFolder(tmp, { mounts: [named], inContainer: true });
  ok('A folder from the server named for backups is used, and is kept', f.dir === named && f.how === 'named' && f.kept === true, JSON.stringify(f));
  const att = path.join(tmp, 'attvol'); fs.mkdirSync(path.join(att, 'files'), { recursive: true });
  process.env.ATTACHMENT_DIR = path.join(att, 'files');
  f = bf.backupFolder(tmp, { mounts: [att], inContainer: true });
  ok('Otherwise the attachments folder\'s own server folder, in a folder of its own beside the councils\' files', f.dir === path.join(att, '_lgerp-backups') && f.how === 'attachments' && f.kept && fs.existsSync(f.dir), JSON.stringify(f));
  ok('…which the attachment listing never walks (it only walks a council\'s own folder)', /const prefix = `\$\{council\.toLowerCase\(\)\}\/`;/.test(read('apps/api/src/storage/attachment-storage.service.ts')));
  f = bf.backupFolder(tmp, { mounts: [], inContainer: true });
  ok('With nothing from the server the backups would be lost, so the warning stays', f.how === 'unsafe' && f.kept === false);
  process.env.BACKUP_DIR = path.join(tmp, 'set');
  f = bf.backupFolder(tmp, { mounts: [named], inContainer: true });
  ok('BACKUP_DIR still comes first when it is set', f.dir === path.join(tmp, 'set') && f.how === 'env');
  delete process.env.BACKUP_DIR;
  f = bf.backupFolder(tmp, { mounts: [], inContainer: false });
  ok('…and outside a container the install\'s own backups folder, as before', f.dir === path.join(tmp, 'backups') && f.kept);
  ok('The screens say where the backups are kept', /attachments/.test(bf.backupFolderNote({ dir: '/x', how: 'attachments', kept: true }) || '') && bf.backupFolderNote({ dir: '/x', how: 'unsafe', kept: false }) === null);
  for (const [k, v] of Object.entries(saved)) { if (v == null) delete process.env[k]; else process.env[k] = v; }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

/* ---- 3. On the API -------------------------------------------------------------- */
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    execSync('node run.js migrate', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(TEST_DB) }, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(TEST_DB) }, stdio: 'ignore' });
  } catch (e) { console.error('Could not prepare the test database:', e.message); await cleanup(admin); process.exit(2); }
  const tdb = quietPool({ connectionString: urlFor(TEST_DB) });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...process.env, DATABASE_URL: urlFor(TEST_DB), PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: urlFor(TEST_DB) }]),
        MAINTENANCE: 'false', JOB_WORKER: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE, LGERP_ENVIRONMENT: 'test' },
      stdio: process.env.MLR60_LOG ? ['ignore', fs.openSync(process.env.MLR60_LOG, 'w'), fs.openSync(process.env.MLR60_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await tdb.end().catch(() => {}); await cleanup(admin); process.exit(2); }
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('Staff sign in', !!gloria);

    section('3. Council Identity and the location defaults');
    let r = await api('GET', '/api/config/council-identity', null, gloria);
    const jur = r.body?.identity?.jurisdiction;
    ok('The council has a jurisdiction', r.status === 200 && !!jur, JSON.stringify(r.body?.identity).slice(0, 120));
    r = await api('PATCH', '/api/config/property-defaults', { state: 'VIC', country: 'Australia', lga: 'Demo Valley', county: 'Cook', ward: '' }, gloria);
    ok('Location defaults are saved from Council Identity, and a State sent with them is not kept as a second answer', r.status < 300 && r.body?.propertyDefaults?.lga === 'Demo Valley' && !('state' in (r.body?.propertyDefaults || {})), JSON.stringify(r.body));
    r = await api('GET', '/api/config', null, gloria);
    ok('A new property starts with the council\'s jurisdiction as its State, and the other defaults', r.body?.propertyDefaults?.state === jur && r.body?.propertyDefaults?.county === 'Cook', JSON.stringify(r.body?.propertyDefaults));
    r = await api('PATCH', '/api/config/council-identity', { jurisdiction: 'WA' }, gloria);
    ok('Changing the jurisdiction on Council Identity', r.status < 300, String(r.body?.message || '').slice(0, 200));
    r = await api('GET', '/api/config', null, gloria);
    ok('…changes the State a new property starts with, with nothing else to keep in step', r.body?.propertyDefaults?.state === 'WA', JSON.stringify(r.body?.propertyDefaults));
    await api('PATCH', '/api/config/council-identity', { jurisdiction: jur }, gloria);

    section('4. Backups and Restore');
    r = await api('GET', '/api/ops/backups', null, gloria);
    ok('Backups reports where a backup goes, and warns only when nothing would keep it', r.status === 200 && 'folderNote' in r.body && (r.body.folderWarning == null || /BACKUP_DIR/.test(r.body.folderWarning)), JSON.stringify({ n: r.body?.folderNote, w: r.body?.folderWarning }).slice(0, 200));
    r = await api('GET', '/api/ops/backups/restore', null, gloria);
    ok('…and so does Restore', r.status === 200 && 'folderNote' in r.body, String(r.status));

    const health = (await api('GET', '/health')).body;
    ok('The build is stamped', /crm-2026-11-(6[0-9]|[7-9][0-9])/.test(JSON.stringify(health)), JSON.stringify(health).slice(0, 120));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  try { await tdb.end(); } catch {}
  console.log(`\nBuild 60: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
