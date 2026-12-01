/* =============================================================================
 * leavemoretest.js: council leave types with eligibility, part-day leave,
 * evidence and the certificate rule, amending approved leave, the team leave
 * calendar and approved leave on the timesheet (migration 0389; M12 WF-B12,
 * WF-D1 to WF-D5).
 *
 * Routes this suite names:
 *   POST /api/people/leave/types
 *   POST /api/people/leave/requests/:id/amend
 *   GET  /api/people/leave/requests/:id/amendments
 *   GET  /api/people/leave/requests/:id/evidence
 *   POST /api/people/leave/requests/:id/evidence
 *   GET  /api/people/leave/calendar
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_leavemoretest';
const PORT = 4295;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.02;

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP leave part days, evidence and calendar self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });


  try {
    let r;
    const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const role = (await api('POST', '/api/roles', { name: 'HR officer', permissions: ['people.view', 'people.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'lm_clerk', password: 'copper-kettle-marigold-4', displayName: 'HR Officer', roleId: role, mustChangePassword: false }, gloria);
    const clerk = (await api('POST', '/api/auth/login', { username: 'lm_clerk', password: 'copper-kettle-marigold-4' })).body?.token;
    const gEmp = await val(`SELECT id FROM property.employee WHERE app_user_id=(SELECT id FROM platform.app_user WHERE username='gloria')`);
    const emps = (await tdb.query(`SELECT id, employee_number FROM property.employee WHERE status<>'terminated' AND id IS DISTINCT FROM $1 ORDER BY employee_number LIMIT 2`, [gEmp])).rows;
    const [A, B] = emps;
    await tdb.query(`UPDATE property.employee SET employment_type='full_time', start_date='2015-01-01', lg_commencement_date='2015-01-01' WHERE id=$1`, [A.id]);
    await tdb.query(`UPDATE property.employee SET employment_type='casual' WHERE id=$1`, [B.id]);
    const typeId = async (code) => val(`SELECT id FROM property.leave_type WHERE code=$1`, [code]);
    const pers = await typeId('PERSONAL'), annual = await typeId('ANNUAL');
    await tdb.query(`INSERT INTO property.leave_balance (employee_id, leave_type_id, balance_hours) VALUES ($1,$2,76) ON CONFLICT (employee_id, leave_type_id) DO UPDATE SET balance_hours=76`, [A.id, pers]);
    const bal = async (t) => Number(await val(`SELECT balance_hours FROM property.leave_balance WHERE employee_id=$1 AND leave_type_id=$2`, [A.id, t]));
    const req = (b, tok = gloria) => api('POST', '/api/people/leave/requests', b, tok);

    section('1. Council leave types and who may take them (WF-B12)');
    ok('Only an approver adds a leave type', (await api('POST', '/api/people/leave/types', { code: 'WELLBEING', name: 'Wellbeing day' }, clerk)).status === 403);
    ok('A statutory type is not changed here', (await api('POST', '/api/people/leave/types', { code: 'ANNUAL', name: 'Annual' }, gloria)).status === 400);
    r = await api('POST', '/api/people/leave/types', { code: 'WELLBEING', name: 'Wellbeing day', annualHours: 15.2, eligibleEmploymentTypes: ['full_time', 'part_time'], minServiceMonths: 12 }, gloria);
    ok('A council adds its own leave type with eligibility', r.status < 300, msgOf(r));
    const well = r.body.id;
    ok('…which accrues like any other', (await val(`SELECT accrues FROM property.leave_type WHERE id=$1`, [well])) === true);
    r = await req({ employeeId: B.id, leaveTypeId: well, startDate: '2026-12-01', endDate: '2026-12-01', hours: 7.6 });
    ok('A casual cannot take leave meant for full and part time staff', r.status === 400 && /full time/.test(msgOf(r)), msgOf(r));
    await tdb.query(`UPDATE property.employee SET start_date='2026-10-01', lg_commencement_date=NULL WHERE id=$1`, [A.id]);
    ok('…nor someone short of the minimum service', (await req({ employeeId: A.id, leaveTypeId: well, startDate: '2026-12-01', endDate: '2026-12-01', hours: 7.6 })).status === 400);
    await tdb.query(`UPDATE property.employee SET start_date='2015-01-01', lg_commencement_date='2015-01-01' WHERE id=$1`, [A.id]);
    ok('An eligible employee can request it', (await req({ employeeId: A.id, leaveTypeId: well, startDate: '2026-12-01', endDate: '2026-12-01', hours: 7.6 })).status < 300);

    section('2. Part-day leave (WF-D1)');
    ok('Times are for a single day', (await req({ employeeId: A.id, leaveTypeId: annual, startDate: '2026-11-17', endDate: '2026-11-18', hours: 3, startTime: 540, endTime: 720 })).status === 400);
    ok('The hours must fit between the times', (await req({ employeeId: A.id, leaveTypeId: annual, startDate: '2026-11-17', endDate: '2026-11-17', hours: 4, startTime: 540, endTime: 720 })).status === 400);
    r = await req({ employeeId: A.id, leaveTypeId: annual, startDate: '2026-11-17', endDate: '2026-11-17', hours: 3, startTime: 540, endTime: 720, reason: 'Dentist' });
    ok('Part of a day is requested with its start and finish', r.status < 300, msgOf(r));
    const partId = r.body.id;
    r = await api('GET', `/api/people/leave/requests?employeeId=${A.id}`, null, gloria);
    ok('…and shown with its times', (r.body || []).some((x) => x.id === partId && x.startTime === 540 && x.endTime === 720));
    await api('POST', `/api/people/leave/requests/${partId}/decide`, { approve: true }, gloria);

    section('3. Evidence and the certificate rule (WF-D2)');
    r = await req({ employeeId: A.id, leaveTypeId: pers, startDate: '2026-11-10', endDate: '2026-11-12', hours: 22.8, reason: 'Unwell' });
    const sickId = r.body.id;
    r = await api('POST', `/api/people/leave/requests/${sickId}/decide`, { approve: true }, gloria);
    ok('Three days of personal leave is not approved without a certificate', r.status === 400 && /certificate/.test(msgOf(r)), msgOf(r));
    const pdf = Buffer.from('%PDF-1.4 medical certificate').toString('base64');
    r = await api('POST', `/api/people/leave/requests/${sickId}/evidence`, { filename: 'certificate.pdf', contentType: 'application/pdf', dataBase64: pdf }, gloria);
    ok('A certificate is attached to the request', r.status < 300, msgOf(r));
    r = await api('GET', `/api/people/leave/requests/${sickId}/evidence`, null, gloria);
    ok('…filed on the employee\'s personnel file', (r.body || []).length === 1 && (await val(`SELECT entity_code FROM property.hr_document WHERE id=$1`, [r.body[0].id])) === 'employee');
    r = await api('POST', `/api/people/leave/requests/${sickId}/decide`, { approve: true }, gloria);
    ok('With it, the leave is approved and the balance moves', r.status < 300 && near(await bal(pers), 76 - 22.8), msgOf(r));

    section('4. Amending approved leave (WF-D3)');
    ok('An amendment needs a reason', (await api('POST', `/api/people/leave/requests/${sickId}/amend`, { startDate: '2026-11-10', endDate: '2026-11-11', hours: 15.2 }, gloria)).status === 400);
    r = await api('POST', `/api/people/leave/requests/${sickId}/amend`, { startDate: '2026-11-10', endDate: '2026-11-11', hours: 15.2, reason: 'Back at work on Thursday' }, gloria);
    ok('Amending approved leave puts the hours back and sends it for approval again', r.status < 300 && r.body.hoursReturned === 22.8 && r.body.status === 'submitted' && near(await bal(pers), 76), msgOf(r));
    r = await api('GET', `/api/people/leave/requests/${sickId}/amendments`, null, gloria);
    ok('What it was and why it changed are kept', (r.body || []).length === 1 && r.body[0].before.hours === 22.8 && r.body[0].after.hours === 15.2 && r.body[0].reason === 'Back at work on Thursday');
    r = await api('POST', `/api/people/leave/requests/${sickId}/decide`, { approve: true }, gloria);
    ok('Approved again, the new hours come off', r.status < 300 && near(await bal(pers), 76 - 15.2), msgOf(r));

    section('5. The team leave calendar (WF-D4)');
    r = await api('GET', '/api/people/leave/calendar?from=2026-11-01&to=2026-11-30', null, gloria);
    const me = (r.body.people || []).find((p) => p.employeeId === A.id);
    ok('Everyone\'s leave in the span is shown with its status', !!me && me.leave.some((l) => l.id === sickId && l.status === 'approved') && me.leave.some((l) => l.id === partId && l.startTime === 540), JSON.stringify(me).slice(0, 300));
    ok('…with how many are away each day', r.body.awayByDay['2026-11-10'] >= 1 && !r.body.awayByDay['2026-11-12']);
    ok('A span is needed', (await api('GET', '/api/people/leave/calendar', null, gloria)).status === 400);

    section('6. Approved leave on the timesheet (WF-D5)');
    r = await req({ employeeId: A.id, leaveTypeId: annual, startDate: '2026-11-16', endDate: '2026-11-16', hours: 7.6 });
    await api('POST', `/api/people/leave/requests/${r.body.id}/decide`, { approve: true }, gloria);
    const ts = (await api('POST', '/api/time/timesheets', { employeeId: A.id, weekEnding: '2026-11-22' }, gloria)).body.id;
    r = await api('GET', `/api/time/timesheets/${ts}`, null, gloria);
    ok('The timesheet shows the approved leave in its week', (r.body.leave || []).length === 2, JSON.stringify(r.body.leave));
    r = await api('POST', `/api/time/timesheets/${ts}/entries`, { workDate: '2026-11-16', startMin: 480, endMin: 960, breakMin: 30 }, gloria);
    ok('A day of approved leave cannot also be entered as work', r.status === 400 && /approved leave/.test(msgOf(r)), msgOf(r));
    ok('Hours overlapping part-day leave are refused', (await api('POST', `/api/time/timesheets/${ts}/entries`, { workDate: '2026-11-17', startMin: 480, endMin: 600 }, gloria)).status === 400);
    ok('…but the rest of that day can be worked', (await api('POST', `/api/time/timesheets/${ts}/entries`, { workDate: '2026-11-17', startMin: 720, endMin: 1000, breakMin: 30 }, gloria)).status < 300);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  LEAVE MORE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
