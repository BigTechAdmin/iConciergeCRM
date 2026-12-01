/* =============================================================================
 * payclosetest.js: closing a pay period (migration 0388; M12 WF-C1, WF-C8,
 * WF-F1 to WF-F5, WF-G3): the pay calendar, the close workspace, exceptions,
 * totals against the previous period, the lock at export, corrections to an
 * approved timesheet flowing into the next export, parallel runs and the
 * integration outcome report.
 *
 * Routes this suite names:
 *   GET  /api/payroll/calendar
 *   POST /api/payroll/calendar/generate
 *   POST /api/payroll/calendar/lock
 *   POST /api/payroll/calendar/:id/unlock
 *   GET  /api/payroll/close/status
 *   GET  /api/payroll/close/exceptions
 *   GET  /api/payroll/close/totals
 *   POST /api/payroll/close/parallel
 *   GET  /api/payroll/close/parallel
 *   GET  /api/payroll/close/parallel/:id
 *   GET  /api/payroll/reports/integration-outcome
 *   POST /api/payroll/timesheet-corrections
 *   GET  /api/payroll/timesheet-corrections
 *   POST /api/payroll/timesheet-corrections/:id/decide
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_payclosetest';
const PORT = 4294;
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
  console.log('LGERP pay period close self-test, building a throwaway test database…');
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
    const getText = async (p) => { const res = await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + gloria } }); return { status: res.status, text: await res.text() }; };
    const role = (await api('POST', '/api/roles', { name: 'Timekeeper', permissions: ['people.view', 'people.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'pc_clerk', password: 'copper-kettle-marigold-4', displayName: 'Time Keeper', roleId: role, mustChangePassword: false }, gloria);
    const clerk = (await api('POST', '/api/auth/login', { username: 'pc_clerk', password: 'copper-kettle-marigold-4' })).body?.token;
    const emps = (await tdb.query(`SELECT id, employee_number FROM property.employee WHERE status<>'terminated' AND employee_number IS NOT NULL ORDER BY employee_number LIMIT 2`)).rows;
    const [A, B] = emps;
    await api('PUT', '/api/payroll/groups', { code: 'XPC', name: 'Close test group', frequency: 'fortnightly' }, gloria);
    const grp = (await api('GET', '/api/payroll/groups', null, gloria)).body.find((g) => g.code === 'XPC').id;
    await tdb.query(`UPDATE property.employee SET pay_group_id=$1, pay_basis='timesheet', ordinary_days='mon-fri' WHERE id = ANY($2::uuid[])`, [grp, [A.id, B.id]]);
    await tdb.query(`UPDATE property.employee SET external_base_rate=40 WHERE id=$1`, [A.id]);
    const ts = (await tdb.query(`INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,'2026-11-08','approved') RETURNING id`, [A.id])).rows[0].id;
    for (const d of ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06']) await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min) VALUES ($1,$2,480,1020,30)`, [ts, d]);
    const tsB = (await tdb.query(`INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,'2026-11-08','draft') RETURNING id`, [B.id])).rows[0].id;
    await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min) VALUES ($1,'2026-11-03',600,500,0)`, [tsB]);
    const al = await val(`SELECT id FROM property.leave_type WHERE code='ANNUAL'`), pers = await val(`SELECT id FROM property.leave_type WHERE code='PERSONAL'`);
    await tdb.query(`INSERT INTO property.leave_balance (employee_id, leave_type_id, balance_hours) VALUES ($1,$2,-5) ON CONFLICT (employee_id, leave_type_id) DO UPDATE SET balance_hours=-5`, [B.id, pers]);
    await tdb.query(`INSERT INTO property.leave_request (employee_id, leave_type_id, start_date, end_date, hours, status) VALUES ($1,$2,'2026-11-12','2026-11-12',7.6,'submitted')`, [A.id, al]);
    await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 65070, externalPayroll: true }, gloria);
    const P = { payGroupId: grp, from: '2026-11-02', to: '2026-11-15' };
    const q = new URLSearchParams(P).toString();

    section('1. The pay calendar (WF-C1)');
    ok('Only an approver sets up the calendar', (await api('POST', '/api/payroll/calendar/generate', { payGroupId: grp, firstStart: '2026-11-02', periods: 3 }, clerk)).status === 403);
    r = await api('POST', '/api/payroll/calendar/generate', { payGroupId: grp, firstStart: '2026-11-02', periods: 3 }, gloria);
    ok('Fortnightly periods are generated for the pay group', r.status === 200 && r.body.created === 3, msgOf(r));
    r = await api('GET', `/api/payroll/calendar?payGroupId=${grp}`, null, gloria);
    const first = (r.body || []).find((x) => x.periodStart === '2026-11-02');
    ok('Each period has its end and pay date', !!first && first.periodEnd === '2026-11-15' && first.payDate === '2026-11-19' && first.status === 'open', JSON.stringify(first));

    section('2. The close workspace (WF-F1)');
    r = await api('GET', `/api/payroll/close/status?${q}`, null, gloria);
    ok('Approved, draft and missing timesheets are counted for the pay group', r.body.counts.approved === 1 && r.body.counts.draft === 1 && r.body.counts.missing === 2, JSON.stringify(r.body.counts));
    ok('…with the missing weeks named per employee', (r.body.employees || []).find((e) => e.id === A.id)?.missingWeeks?.[0] === '2026-11-15');
    ok('…and leave waiting for approval, and the load on each approver', r.body.counts.leaveSubmitted === 1 && (r.body.byApprover || []).length >= 1);

    section('3. Exceptions (WF-F2)');
    r = await api('GET', `/api/payroll/close/exceptions?${q}&overtimeHours=3`, null, gloria);
    const k = r.body.byKind || {};
    ok('High overtime is listed', k.high_overtime === 1, JSON.stringify(k));
    ok('…and a negative leave balance', k.negative_balance >= 1);
    ok('…and a timesheet not submitted, and leave not approved', k.timesheet_not_submitted === 1 && k.leave_not_approved === 1);
    ok('…and an entry that finishes before it starts', k.invalid_entry === 1);

    section('4. Totals against the previous period (WF-F3)');
    r = await api('GET', `/api/payroll/close/totals?${q}`, null, gloria);
    const ordRow = (r.body.rows || []).find((x) => x.bucket === 'ORD');
    ok('Hours and value by pay code and cost centre', !!ordRow && ordRow.hours === 38 && ordRow.value === 1520 && ordRow.payCode === '100', JSON.stringify(ordRow));
    ok('…compared with the period before', ordRow.previousHours === 0 && ordRow.hoursChange === 38 && r.body.previous.to === '2026-11-01');

    section('5. A parallel run (WF-F5)');
    const csv = `Employee number,Pay code,Hours\r\n${A.employee_number},100,38\r\n${A.employee_number},210,1.95\r\n${A.employee_number},220,1\r\n${A.employee_number},999,4\r\n`;
    ok('Only an approver records a parallel run', (await api('POST', '/api/payroll/close/parallel', { ...P, csv }, clerk)).status === 403);
    r = await api('POST', '/api/payroll/close/parallel', { ...P, csv, toleranceHours: 0.1 }, gloria);
    const row = (c) => (r.body.rows || []).find((x) => x.payCode === c);
    ok('Lines within the tolerance match', row('100')?.outcome === 'match' && row('210')?.outcome === 'match', JSON.stringify(r.body.rows));
    ok('…a line outside it differs, with the difference', row('220')?.outcome === 'differs' && row('220').difference === 1.5);
    ok('…and a line only the payroll has is shown', row('999')?.outcome === 'only_in_payroll' && r.body.matched === 2 && r.body.differ === 2);
    const runs = (await api('GET', '/api/payroll/close/parallel', null, gloria)).body || [];
    ok('The run is kept for sign-off', runs.length === 1 && ((await api('GET', `/api/payroll/close/parallel/${runs[0].id}`, null, gloria)).body || []).length === 4);

    section('6. The lock at export (WF-F4)');
    const e1 = (await api('POST', '/api/payroll/external/exports', P, gloria)).body;
    ok('Sending the period locks it', e1?.locked === true, JSON.stringify(e1));
    r = await api('GET', `/api/payroll/calendar?payGroupId=${grp}`, null, gloria);
    ok('…shown on the calendar with the export', (r.body || []).some((x) => x.periodStart === '2026-11-02' && x.status === 'locked' && x.export === e1.reference));
    r = await api('POST', `/api/time/timesheets/${ts}/entries`, { workDate: '2026-11-07', startMin: 480, endMin: 600 }, gloria);
    ok('A timesheet in the locked period cannot be edited', r.status === 400 && /locked/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/time/timesheets', { employeeId: B.id, weekEnding: '2026-11-15' }, gloria);
    ok('…nor a new one started in it', r.status === 400);
    ok('Locking it again by hand is refused', (await api('POST', '/api/payroll/calendar/lock', P, gloria)).status === 400);

    section('7. Correcting an approved timesheet (WF-C8)');
    const corrected = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'].map((d) => ({ workDate: d, startMin: 480, endMin: 1020, breakMin: 30 })).concat([{ workDate: '2026-11-06', startMin: 480, endMin: 1080, breakMin: 30 }]);
    ok('A correction needs a reason', (await api('POST', '/api/payroll/timesheet-corrections', { timesheetId: ts, entries: corrected }, clerk)).status === 400);
    ok('…entries that do not overlap', (await api('POST', '/api/payroll/timesheet-corrections', { timesheetId: ts, entries: [{ workDate: '2026-11-02', startMin: 480, endMin: 700 }, { workDate: '2026-11-02', startMin: 600, endMin: 900 }], reason: 'x' }, clerk)).status === 400);
    ok('…and an approved timesheet', (await api('POST', '/api/payroll/timesheet-corrections', { timesheetId: tsB, entries: [], reason: 'x' }, clerk)).status === 400);
    r = await api('POST', '/api/payroll/timesheet-corrections', { timesheetId: ts, entries: corrected, reason: 'Stayed back on Friday for a burst main' }, clerk);
    ok('The correction is raised', r.status === 200, msgOf(r));
    const cid = r.body.id;
    ok('Only an approver decides it', (await api('POST', `/api/payroll/timesheet-corrections/${cid}/decide`, { approve: true }, clerk)).status === 403);
    r = await api('POST', `/api/payroll/timesheet-corrections/${cid}/decide`, { approve: true }, gloria);
    ok('Approved for a locked period, it is flagged for the next export', r.status === 200 && r.body.forNextExport === true, msgOf(r));
    r = await api('GET', '/api/payroll/timesheet-corrections', null, gloria);
    const c1 = (r.body || []).find((x) => x.id === cid);
    ok('The original entries are kept beside the correction', c1?.original?.length === 5 && c1.original.some((e) => e.workDate === '2026-11-06' && e.endMin === 1020) && c1.corrected.some((e) => e.endMin === 1080));
    ok('…and the timesheet now holds the corrected entries', Number(await val(`SELECT end_min FROM property.timesheet_entry WHERE timesheet_id=$1 AND work_date='2026-11-06'`, [ts])) === 1080);
    const e2 = (await api('POST', '/api/payroll/external/exports', { payGroupId: grp, from: '2026-11-16', to: '2026-11-29' }, gloria)).body;
    ok('The next period\'s export carries the adjustment', e2?.adjustments === 1, JSON.stringify(e2));
    const f = await getText(`/api/payroll/external/exports/${e2.id}/file.csv`);
    ok('…one more hour of double time, dated to the corrected week', f.text.includes(`${A.employee_number},220,2026-11-08,1.00`), f.text);
    ok('…and the correction records which export sent it', ((await api('GET', '/api/payroll/timesheet-corrections', null, gloria)).body || []).find((x) => x.id === cid)?.exportedIn === e2.reference);

    section('8. Opening a period again');
    const calId = ((await api('GET', `/api/payroll/calendar?payGroupId=${grp}`, null, gloria)).body || []).find((x) => x.periodStart === '2026-11-02').id;
    ok('Opening a locked period needs a reason', (await api('POST', `/api/payroll/calendar/${calId}/unlock`, {}, gloria)).status === 400);
    ok('…and with one it opens', (await api('POST', `/api/payroll/calendar/${calId}/unlock`, { reason: 'Late timesheet agreed with the payroll officer' }, gloria)).status === 200);
    ok('…so the timesheet can be started', (await api('POST', '/api/time/timesheets', { employeeId: B.id, weekEnding: '2026-11-15' }, gloria)).status < 300);

    section('9. The integration outcome report (WF-G3)');
    await api('POST', `/api/payroll/external/exports/${e1.id}/result`, { rejections: [{ line: 1, reason: 'Pay code closed' }] }, gloria);
    r = await api('GET', '/api/payroll/reports/integration-outcome', null, gloria);
    ok('Exports, accepted and rejected lines and rejection reasons are reported', r.body.totals.exports === 2 && r.body.totals.rejected === 1 && r.body.rejectionReasons[0]?.reason === 'Pay code closed' && r.body.parallelRuns.length === 1, JSON.stringify(r.body.totals));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  PAY PERIOD CLOSE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
