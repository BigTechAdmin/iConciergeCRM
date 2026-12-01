/* =============================================================================
 * LGERP People & Payroll self-test — HR Forms (self-service).
 * Builds a THROWAWAY database, starts the server against it, then exercises the
 * HR form catalogue and submissions: listing form types, submitting a leave
 * request, confirming it appears in the submitter's list, and verifying the
 * companion approval_request was raised and linked back on the submission.
 * Tears everything down and prints a PASS/FAIL summary.
 *
 * Run:  node hrformstest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_hrftest';
const PORT = 4133;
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
    section('1. Form catalogue');
    let r = await api('GET', '/api/hrforms/types');
    ok('Types returns ok', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    ok('8 active form types', r.body?.length === 8, `got ${r.body?.length}`);
    const leave = (r.body || []).find((t) => t.code === 'leave');
    ok('Leave request present', !!leave && leave.name === 'Leave request', leave?.name);
    ok('Leave routes to manager', leave?.routesTo === 'manager', leave?.routesTo);

    // ---------------------------------------------------------------------
    section('2. Submit a leave request');
    const beforeAp = Number((await tdb.query(`SELECT count(*)::int n FROM property.approval_request`)).rows[0].n);
    r = await api('POST', '/api/hrforms/submissions', { formTypeId: leave.id, data: { from: '2026-09-01', to: '2026-09-05', reason: 'Family holiday' } });
    ok('Submit ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    ok('Returns a reference', typeof r.body?.reference === 'string' && r.body.reference.length > 0, r.body?.reference);
    const subId = r.body?.id;
    const subRef = r.body?.reference;

    // ---------------------------------------------------------------------
    section('3. Appears in my submissions');
    r = await api('GET', '/api/hrforms/submissions?scope=mine');
    ok('My submissions ok', r.status === 200 && Array.isArray(r.body));
    const mine = (r.body || []).find((s) => s.id === subId);
    ok('New submission is listed', !!mine, `ref ${subRef}`);
    ok('Joined form name is Leave request', mine?.formName === 'Leave request', mine?.formName);
    ok('Status is submitted', mine?.status === 'submitted', mine?.status);

    // ---------------------------------------------------------------------
    section('4. Companion approval routed + linked');
    const afterAp = Number((await tdb.query(`SELECT count(*)::int n FROM property.approval_request`)).rows[0].n);
    ok('An approval_request was created', afterAp === beforeAp + 1, `before ${beforeAp}, after ${afterAp}`);
    const sub = (await tdb.query(`SELECT approval_id, employee_id FROM property.hr_form_submission WHERE id=$1`, [subId])).rows[0];
    ok('Submission stores an approval_id', !!sub?.approval_id);
    const ap = (await tdb.query(`SELECT id, kind, title, approver_position_id FROM property.approval_request WHERE id=$1`, [sub.approval_id])).rows[0];
    ok('Approval id matches submission.approval_id', !!ap && ap.id === sub.approval_id, `${ap?.id} vs ${sub?.approval_id}`);
    ok('Approval kind is other', ap?.kind === 'other', ap?.kind);
    ok('Approval title is the form name', ap?.title === 'Leave request', ap?.title);
    // routed to the submitter's manager (their position's reports-to)
    const mgr = (await tdb.query(
      `SELECT pos.reports_to_id FROM property.employee e JOIN property.position pos ON pos.id=e.position_id WHERE e.id=$1`,
      [sub.employee_id])).rows[0];
    ok('Approval routed to submitter\'s manager', ap?.approver_position_id === mgr?.reports_to_id, `${ap?.approver_position_id} vs ${mgr?.reports_to_id}`);

    // ---------------------------------------------------------------------
    section('5. Fetch one submission');
    r = await api('GET', `/api/hrforms/submissions/${subId}`);
    ok('Get submission ok', r.status === 200 && r.body?.id === subId, `status ${r.status}`);
    ok('Carries the reference', r.body?.reference === subRef, r.body?.reference);
    ok('Carries the approval reference', !!r.body?.approvalReference);

    // ---------------------------------------------------------------------
    section('5b. Forms are editable — add/remove fields');
    // every seeded form now carries a field definition
    r = await api('GET', '/api/hrforms/types');
    ok('Form types expose a fields list', Array.isArray(r.body?.[0]?.fields), typeof r.body?.[0]?.fields);
    const leaveForm = (r.body || []).find((f) => f.code === 'leave');
    ok('Leave form has seeded fields', (leaveForm?.fields || []).length >= 3, `got ${leaveForm?.fields?.length}`);
    // create a brand-new form with custom fields
    r = await api('POST', '/api/hrforms/types', { name: 'Working from home request', routesTo: 'manager', fields: [
      { label: 'Days per week', type: 'number', required: true },
      { label: 'Home address', type: 'text', required: true },
      { label: 'Reason', type: 'textarea', required: false },
    ] });
    ok('Create a new form ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const newForm = r.body.id;
    r = await api('GET', '/api/hrforms/types');
    const wfh = (r.body || []).find((f) => f.id === newForm);
    ok('New form has 3 fields with generated keys', (wfh?.fields || []).length === 3 && wfh.fields[0].key === 'days_per_week', JSON.stringify(wfh?.fields?.[0]));
    // edit it — remove a field
    r = await api('POST', '/api/hrforms/types', { id: newForm, name: 'Working from home request', routesTo: 'manager', fields: [
      { label: 'Days per week', type: 'number', required: true },
    ] });
    ok('Edit form (remove a field) ok', r.status === 200 || r.status === 201, `status ${r.status}`);
    r = await api('GET', '/api/hrforms/types');
    ok('Form now has 1 field', ((r.body || []).find((f) => f.id === newForm)?.fields || []).length === 1);
    // submit against the new form
    r = await api('POST', '/api/hrforms/submissions', { formTypeId: newForm, data: { days_per_week: 2 } });
    ok('Submit against a custom form ok', (r.status === 200 || r.status === 201) && r.body?.reference, `status ${r.status}`);
    // deleting a form with a submission retires it (kept for the record)
    r = await api('DELETE', `/api/hrforms/types/${newForm}`);
    ok('Delete-with-submissions retires the form', r.status < 300 && r.body?.retired === true, JSON.stringify(r.body));
    ok('Retired form drops out of the catalogue', !((await api('GET', '/api/hrforms/types')).body || []).some((f) => f.id === newForm));

    // ---------------------------------------------------------------------
    section('6. Permission gating');
    const noAuth = await fetch(BASE + '/api/hrforms/types', { headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' } });
    ok('HR forms require authentication', noAuth.status === 401, `status ${noAuth.status}`);

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  HR FORMS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  HR forms works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
