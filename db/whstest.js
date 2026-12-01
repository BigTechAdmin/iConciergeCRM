/* =============================================================================
 * LGERP People & Payroll self-test — WHS (injury & incident reporting).
 * Builds a THROWAWAY database, starts the server against it, then exercises the
 * WHS register, incident detail with corrective actions, incident creation with
 * auto-numbering + notifiability, status changes, and document upload/download.
 * Tears everything down and prints a PASS/FAIL summary.
 *
 * Run:  node whstest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_whstest';
const PORT = 4136;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const dbDir = __dirname;
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };

  console.log('LGERP People & Payroll self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }

  try {
    execSync('node run.js migrate', { cwd: dbDir, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: dbDir, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const mainJs = path.join(dbDir, '..', 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  apiProc.on('error', (e) => console.error('Could not start the server:', e.message));

  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  try {
    const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
    const lb = await lr.json();
    if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token;
    else { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }
  } catch (e) { console.error('Sign-in failed:', e.message); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    // ---------------------------------------------------------------------
    section('1. WHS register');
    let r = await api('GET', '/api/whs/incidents');
    ok('Register ok', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    const seeded = (r.body || []).find((i) => i.reference === 'WHS-0001');
    ok('Seeded incident WHS-0001 present', !!seeded);
    ok('WHS-0001 is an injury', seeded?.kind === 'injury', seeded?.kind);
    ok('WHS-0001 severity is medical', seeded?.severity === 'medical', seeded?.severity);
    ok('WHS-0001 status is investigating', seeded?.status === 'investigating', seeded?.status);
    ok('WHS-0001 has 2 actions', Number(seeded?.actionCount) === 2, `got ${seeded?.actionCount}`);
    ok('WHS-0001 has 1 open action', Number(seeded?.openActionCount) === 1, `got ${seeded?.openActionCount}`);

    // ---------------------------------------------------------------------
    section('2. Incident detail + actions');
    r = await api('GET', `/api/whs/incidents/${seeded.id}`);
    ok('Detail ok', r.status === 200, `status ${r.status}`);
    const det = r.body || {};
    ok('Detail returns 2 actions', (det.actions || []).length === 2, `got ${det.actions?.length}`);
    ok('Detail carries the description', /hydraulic oil/i.test(det.description || ''));
    ok('Detail resolves the injured person', !!det.injuredName, det.injuredName);

    // ---------------------------------------------------------------------
    section('3. Create a serious (notifiable) incident');
    r = await api('POST', '/api/whs/incidents', { kind: 'injury', severity: 'serious', location: 'Library — main stairwell', description: 'Fell down the stairs and broke a wrist.', bodyPart: 'Left wrist', treatment: 'Ambulance to hospital' });
    ok('Create ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    ok('Serious incident is notifiable', r.body?.notifiable === true, JSON.stringify(r.body));
    ok('Returns a WHS-#### reference', /^WHS-\d{4}$/.test(r.body?.reference || ''), r.body?.reference);
    const newId = r.body?.id;
    r = await api('GET', `/api/whs/incidents/${newId}`);
    ok('New incident starts as reported', r.body?.status === 'reported', r.body?.status);
    ok('New incident stored notifiable=true', r.body?.notifiable === true);

    // ---------------------------------------------------------------------
    section('4. Add a corrective action');
    let before = (await api('GET', `/api/whs/incidents/${seeded.id}`)).body.actions.length;
    r = await api('POST', `/api/whs/incidents/${seeded.id}/actions`, { title: 'Toolbox talk on spill response', assignedTo: 'WHS Coordinator', dueOn: '2026-09-01' });
    ok('Add action ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    r = await api('GET', `/api/whs/incidents/${seeded.id}`);
    ok('Action count increased', r.body.actions.length === before + 1, `got ${r.body.actions.length}`);

    // ---------------------------------------------------------------------
    section('5. Change status to closed');
    r = await api('POST', `/api/whs/incidents/${newId}/status`, { status: 'closed' });
    ok('Set status ok', (r.status === 200 || r.status === 201), `status ${r.status}`);
    const persisted = (await tdb.query(`SELECT status FROM property.whs_incident WHERE id=$1`, [newId])).rows[0];
    ok('Status persisted as closed', persisted.status === 'closed', persisted.status);

    // ---------------------------------------------------------------------
    section('6. Upload a document + download it back');
    const b64 = Buffer.from('%PDF-1.4 whs medical certificate').toString('base64');
    r = await api('POST', `/api/whs/incidents/${seeded.id}/documents`, { filename: 'medical-cert.pdf', contentType: 'application/pdf', dataBase64: b64, docType: 'medical' });
    ok('Upload document ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const docId = r.body?.id;
    r = await api('GET', `/api/whs/incidents/${seeded.id}`);
    ok('Incident now shows 1 document', (r.body.documents || []).length === 1, `got ${r.body.documents?.length}`);
    ok('Document reports a stored file', r.body.documents?.[0]?.hasFile === true);
    const dl = await fetch(BASE + `/api/org/documents/${docId}`, { headers: H });
    const dlText = await dl.text();
    ok('Download returns the bytes', dl.status === 200 && dlText.includes('whs medical certificate'), `status ${dl.status}`);
    r = await api('POST', `/api/whs/incidents/${seeded.id}/documents`, { filename: 'bad.exe', contentType: 'application/x-msdownload', dataBase64: b64 });
    ok('Disallowed file type is rejected', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('7. Permission gating');
    const noAuth = await fetch(BASE + '/api/whs/incidents', { headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' } });
    ok('WHS register requires authentication', noAuth.status === 401, `status ${noAuth.status}`);

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  WHS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  WHS incident reporting works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
