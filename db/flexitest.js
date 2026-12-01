/* =============================================================================
 * flexitest.js: flexi-time (migration 0392; M12 WF-B6): schemes with
 * bandwidth and core hours, the balance, flexi days within the allowance,
 * settlement with carry-over and forfeiture, and the balance shown to staff;
 * and timesheets by pay period in My Workspace (WF-C1).
 *
 * Routes this suite names:
 *   GET  /api/payroll/flexi/schemes
 *   POST /api/payroll/flexi/schemes
 *   PUT  /api/payroll/flexi/employees/:id
 *   GET  /api/payroll/flexi/employees/:id/balance
 *   GET  /api/payroll/flexi/employees/:id/settlements
 *   POST /api/payroll/flexi/settle
 *   GET  /api/me/flexi
 *   GET  /api/me/pay-period
 *   POST /api/me/pay-period/start
 *   POST /api/me/pay-period/submit
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_flexitest';
const PORT = 4298;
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
  console.log('LGERP flexi-time self-test, building a throwaway test database…');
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
    const mk = async (username, name, perms) => { const role = (await api('POST', '/api/roles', { name, permissions: perms }, gloria)).body?.id; await api('POST', '/api/users', { username, password: 'copper-kettle-marigold-4', displayName: name, roleId: role, mustChangePassword: false }, gloria); return (await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token; };
    const clerk = await mk('fx_clerk', 'HR officer', ['people.view', 'people.edit']);
    const staff = await mk('fx_staff', 'Flexi staff', ['people.view']);
    const gEmp = await val(`SELECT id FROM property.employee WHERE app_user_id=(SELECT id FROM platform.app_user WHERE username='gloria')`);
    const [A, B] = (await tdb.query(`SELECT id, employee_number FROM property.employee WHERE status<>'terminated' AND employee_number IS NOT NULL AND id IS DISTINCT FROM $1 AND app_user_id IS NULL ORDER BY employee_number LIMIT 2`, [gEmp])).rows;
    await tdb.query(`UPDATE property.employee SET app_user_id=(SELECT id FROM platform.app_user WHERE username='fx_staff') WHERE id=$1`, [A.id]);
    const sheet = async (emp, lines) => { const id = (await tdb.query(`INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,'2026-11-08','approved') RETURNING id`, [emp.id])).rows[0].id;
      for (const l of lines) await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min) VALUES ($1,$2,$3,$4,$5)`, [id, l[0], l[1], l[2], l[3]]); };
    await sheet(A, [['2026-11-02', 420, 1020, 30], ['2026-11-03', 420, 1020, 30], ['2026-11-04', 420, 1020, 30], ['2026-11-05', 660, 1170, 30], ['2026-11-06', 360, 900, 30]]);
    await sheet(B, ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'].map((d) => [d, 420, 1140, 30]));
    const annual = await val(`SELECT id FROM property.leave_type WHERE code='ANNUAL'`), flexi = await val(`SELECT id FROM property.leave_type WHERE code='FLEXI'`);
    await tdb.query(`INSERT INTO property.leave_request (employee_id, leave_type_id, start_date, end_date, hours, status) VALUES ($1,$2,'2026-11-09','2026-11-27',114,'approved')`, [B.id, annual]);

    section('1. The scheme (WF-B6)');
    const S1 = { name: 'Office flexi', bandwidthStart: 420, bandwidthEnd: 1140, coreStart: 600, coreEnd: 900, standardDailyHours: 7.6, settlementWeeks: 4, anchorDate: '2026-11-02', carryOverMax: 10, debitMax: 10, flexiDaysPerPeriod: 1 };
    ok('Only an approver sets up a scheme', (await api('POST', '/api/payroll/flexi/schemes', S1, clerk)).status === 403);
    ok('Core hours must sit inside the bandwidth', (await api('POST', '/api/payroll/flexi/schemes', { ...S1, coreStart: 360 }, gloria)).status === 400);
    ok('A period starts on a Monday', (await api('POST', '/api/payroll/flexi/schemes', { ...S1, anchorDate: '2026-11-03' }, gloria)).status === 400);
    r = await api('POST', '/api/payroll/flexi/schemes', S1, gloria);
    ok('The scheme is saved', r.status === 200, msgOf(r));
    const sid = r.body.id;
    for (const e of [A, B]) await api('PUT', `/api/payroll/flexi/employees/${e.id}`, { schemeId: sid }, gloria);
    ok('Staff are put on it', ((await api('GET', '/api/payroll/flexi/schemes', null, gloria)).body || []).find((x) => x.id === sid)?.employees === 2);

    section('2. The balance');
    r = await api('GET', `/api/payroll/flexi/employees/${A.id}/balance?asAt=2026-11-08`, null, gloria);
    ok('Hours inside the bandwidth count against the standard day', r.body.worked === 43.5 && r.body.expected === 38 && r.body.balance === 5.5, JSON.stringify(r.body));
    ok('…hours outside it do not', r.body.outsideBandwidthHours === 1.5);
    ok('A day that missed core hours is listed', JSON.stringify(r.body.coreMissed) === '["2026-11-05"]');
    ok('The period runs four weeks from the scheme\'s Monday', r.body.period.start === '2026-11-02' && r.body.period.end === '2026-11-29');
    r = await api('GET', '/api/me/flexi', null, staff);
    ok('Staff see their own flexi balance', r.body.onScheme === true && typeof r.body.balance === 'number', JSON.stringify(r.body).slice(0, 200));

    section('3. Flexi days');
    r = await api('POST', '/api/people/leave/requests', { employeeId: A.id, leaveTypeId: flexi, startDate: '2026-11-16', endDate: '2026-11-16', hours: 7.6 }, gloria);
    ok('A flexi day is requested', r.status < 300, msgOf(r));
    ok('…and approved, without a leave balance of its own', (await api('POST', `/api/people/leave/requests/${r.body.id}/decide`, { approve: true }, gloria)).status < 300);
    ok('A second flexi day in the same period is refused', (await api('POST', '/api/people/leave/requests', { employeeId: A.id, leaveTypeId: flexi, startDate: '2026-11-20', endDate: '2026-11-20', hours: 7.6 }, gloria)).status === 400);
    r = await api('GET', `/api/payroll/flexi/employees/${A.id}/balance?asAt=2026-11-20`, null, gloria);
    ok('The flexi day comes from the balance: expected, not worked', r.body.flexiDaysTaken === 1 && r.body.expected === 114, JSON.stringify(r.body));

    section('4. Settlement');
    ok('Settling needs the last day of a period', (await api('POST', '/api/payroll/flexi/settle', { schemeId: sid, periodEnd: '2026-11-15' }, gloria)).status === 400);
    r = await api('POST', '/api/payroll/flexi/settle', { schemeId: sid, periodEnd: '2026-11-29' }, gloria);
    const sA = (r.body.settled || []).find((x) => x.employeeId === A.id), sB = (r.body.settled || []).find((x) => x.employeeId === B.id);
    ok('Credit above the carry-over limit is forfeited', sB && sB.closing === 19.5 && sB.carried === 10 && sB.forfeited === 9.5, JSON.stringify(sB));
    ok('Debit beyond the limit is carried at the limit and reported', sA && sA.carried === -10 && sA.overDebit > 0, JSON.stringify(sA));
    ok('A period is settled once', (await api('POST', '/api/payroll/flexi/settle', { schemeId: sid, periodEnd: '2026-11-29' }, gloria)).status === 400);
    ok('Settlements are kept', ((await api('GET', `/api/payroll/flexi/employees/${B.id}/settlements`, null, gloria)).body || []).length === 1);
    r = await api('GET', `/api/payroll/flexi/employees/${B.id}/balance?asAt=2026-11-30`, null, gloria);
    ok('The next period opens with what was carried', r.body.opening === 10 && r.body.period.start === '2026-11-30');

    section('5. Timesheets by pay period (WF-C1)');
    await api('PUT', '/api/payroll/groups', { code: 'XFX', name: 'Flexi test group', frequency: 'fortnightly' }, gloria);
    const grp = (await api('GET', '/api/payroll/groups', null, gloria)).body.find((g) => g.code === 'XFX').id;
    await tdb.query(`UPDATE property.employee SET pay_group_id=$1 WHERE id=$2`, [grp, A.id]);
    await api('POST', '/api/payroll/calendar/generate', { payGroupId: grp, firstStart: '2026-11-02', periods: 2 }, gloria);
    r = await api('GET', '/api/me/pay-period?date=2026-11-04', null, staff);
    ok('Staff see their timesheets for the pay period on the council\'s calendar', r.body.fromCalendar === true && r.body.from === '2026-11-02' && r.body.to === '2026-11-15' && r.body.weeks.length === 2 && r.body.weeks[0].status === 'approved' && r.body.weeks[1].status === 'not started', JSON.stringify(r.body));
    r = await api('POST', '/api/me/pay-period/start', { date: '2026-11-04' }, staff);
    ok('Starting the period opens a timesheet for each week', r.body.weeks.every((w) => w.timesheetId) && r.body.weeks[1].status === 'draft');
    r = await api('POST', '/api/me/pay-period/submit', { date: '2026-11-04' }, staff);
    ok('Submitting the period submits each draft week and reports each', r.body.results.length === 2 && r.body.results[0].result === 'approved' && ['submitted', 'not submitted'].includes(r.body.results[1].result), JSON.stringify(r.body));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  FLEXI RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
