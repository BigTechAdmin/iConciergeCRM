/* =============================================================================
 * awardenginetest.js: the award engine extensions (migration 0390; M12
 * WF-B1 to WF-B11, WF-C2): approved rule sets, daily overtime, afternoon and
 * night penalties, broken shifts, call-out and standby, the rest break, time
 * in lieu, RDO accrual, excess time, higher duties, allowances, bank caps,
 * expiry and payout, and line-level detail on the timesheet.
 *
 * Routes this suite names:
 *   GET  /api/payroll/engine/rule-sets
 *   GET  /api/payroll/engine/rule-sets/:date
 *   POST /api/payroll/engine/rule-sets
 *   PUT  /api/payroll/engine/rule-sets/:date/rules
 *   POST /api/payroll/engine/rule-sets/:date/submit
 *   POST /api/payroll/engine/rule-sets/:date/decide
 *   GET  /api/payroll/engine/allowances
 *   POST /api/payroll/engine/allowances
 *   GET  /api/payroll/engine/employees/:id/allowances
 *   POST /api/payroll/engine/employee-allowances
 *   GET  /api/payroll/engine/timesheets/:id/claims
 *   POST /api/payroll/engine/claims
 *   PUT  /api/payroll/engine/timesheets/:id/toil
 *   GET  /api/payroll/engine/higher-duties
 *   POST /api/payroll/engine/higher-duties
 *   POST /api/payroll/engine/higher-duties/:id/decide
 *   PUT  /api/payroll/engine/employees/:id/work-pattern
 *   POST /api/payroll/engine/banks/expire
 *   POST /api/payroll/engine/banks/payout
 *   GET  /api/payroll/engine/scenarios
 *   POST /api/payroll/engine/scenarios
 *   POST /api/payroll/engine/scenarios/run-all
 *   GET  /api/payroll/engine/scenarios/report
 *   POST /api/payroll/engine/scenarios/:id/run
 *   GET  /api/payroll/engine/custom-rules
 *   POST /api/payroll/engine/custom-rules
 *   POST /api/payroll/engine/custom-rules/:id/decide
 *   GET  /api/payroll/engine/pay-rate-schedules
 *   GET  /api/payroll/engine/pay-rate-schedules/:date
 *   POST /api/payroll/engine/pay-rate-schedules
 *   POST /api/payroll/engine/pay-rate-schedules/:date/approve
 *   GET  /api/payroll/engine/instruments
 *   GET  /api/payroll/engine/employees/:id/instruments
 *   POST /api/payroll/engine/employee-instruments
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_awardenginetest';
const PORT = 4296;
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
  console.log('LGERP award engine self-test, building a throwaway test database…');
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
    const clerk = await mk('ae_clerk', 'Timekeeper', ['people.view', 'people.edit']);
    const second = await mk('ae_second', 'Second payroll approver', ['people.view', 'people.edit', 'payroll.approve']);
    const gEmp = await val(`SELECT id FROM property.employee WHERE app_user_id=(SELECT id FROM platform.app_user WHERE username='gloria')`);
    const emps = (await tdb.query(`SELECT id, employee_number FROM property.employee WHERE status<>'terminated' AND employee_number IS NOT NULL AND id IS DISTINCT FROM $1 ORDER BY employee_number LIMIT 3`, [gEmp])).rows;
    const [A, B, C] = emps;
    await api('PUT', '/api/payroll/groups', { code: 'XAE', name: 'Engine test group', frequency: 'fortnightly' }, gloria);
    const grp = (await api('GET', '/api/payroll/groups', null, gloria)).body.find((g) => g.code === 'XAE').id;
    await tdb.query(`UPDATE property.employee SET pay_group_id=$1, pay_basis='timesheet', ordinary_days='mon-fri', is_first_aider=false WHERE id = ANY($2::uuid[])`, [grp, emps.map((e) => e.id)]);
    await tdb.query(`UPDATE property.award_rule SET value=10 WHERE code='daily_ot_hours'`);
    await tdb.query(`UPDATE property.employee SET shift_worker=true WHERE id=$1`, [A.id]);
    const sheet = async (emp, status, lines) => { const id = (await tdb.query(`INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,'2026-11-08',$2) RETURNING id`, [emp.id, status])).rows[0].id;
      for (const l of lines) await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min, kind) VALUES ($1,$2,$3,$4,$5,$6)`, [id, l[0], l[1], l[2], l[3] || 0, l[4] || 'work']); return id; };
    await sheet(A, 'approved', [['2026-11-02', 480, 1260, 30], ['2026-11-03', 300, 780, 30], ['2026-11-04', 420, 660], ['2026-11-04', 780, 1020], ['2026-11-05', 1320, 1380, 0, 'callout'], ['2026-11-06', null, null, 0, 'standby']]);
    const tsB = await sheet(B, 'draft', ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'].map((d) => [d, 420, 1020, 30]));
    await sheet(C, 'approved', [...['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'].map((d) => [d, 480, 1020, 30]), ['2026-11-05', 1320, 1440, 0, 'callout']]);
    const slipOf = async (runId, emp) => ((await api('GET', `/api/payroll/runs/${runId}`, null, gloria)).body.payslips || []).find((p) => p.employeeId === emp.id);
    const line = (slip, name) => (slip?.lines || []).find((l) => l.description.startsWith(name));

    section('1. Line detail, call-out and standby on the timesheet (WF-C2, WF-B9)');
    ok('A line is work, a call-out or standby', (await api('POST', `/api/time/timesheets/${tsB}/entries`, { workDate: '2026-11-07', startMin: 480, endMin: 600, kind: 'overtime' }, gloria)).status === 400);
    r = await api('POST', `/api/time/timesheets/${tsB}/entries`, { workDate: '2026-11-07', startMin: 480, endMin: 540, kind: 'work', workType: 'Road patching', location: 'Poplar Avenue', costCentreCode: 'CC100', higherDuties: true }, gloria);
    ok('Work type, location, cost centre and higher duties are kept on the line', r.status < 300 && ((await api('GET', `/api/time/timesheets/${tsB}`, null, gloria)).body.entries || []).some((e) => e.workType === 'Road patching' && e.location === 'Poplar Avenue' && e.costCentreCode === 'CC100' && e.higherDuties === true), msgOf(r));
    await tdb.query(`DELETE FROM property.timesheet_entry WHERE timesheet_id=$1 AND work_date='2026-11-07'`, [tsB]);

    section('2. Allowances (WF-B11)');
    r = await api('GET', '/api/payroll/engine/allowances', null, gloria);
    const at = (code) => (r.body || []).find((x) => x.code === code);
    ok('A catalogue of allowances is kept', ['TOOL', 'WET', 'HEIGHT', 'DIRTY', 'VEHICLE', 'LICENCE'].every((c) => !!at(c)));
    ok('Only an approver changes the catalogue', (await api('POST', '/api/payroll/engine/allowances', { code: 'SITE', name: 'Site', unit: 'per_day', rate: 5 }, clerk)).status === 403);
    ok('A council adds its own', (await api('POST', '/api/payroll/engine/allowances', { code: 'SITE', name: 'Site allowance', unit: 'per_day', rate: 5 }, gloria)).status === 200);
    ok('A claim that needs evidence is refused without it', (await api('POST', '/api/payroll/engine/claims', { timesheetId: tsB, allowanceTypeId: at('VEHICLE').id, workDate: '2026-11-03', quantity: 40 }, clerk)).status === 400);
    ok('A claim outside the week is refused', (await api('POST', '/api/payroll/engine/claims', { timesheetId: tsB, allowanceTypeId: at('WET').id, workDate: '2026-11-20', quantity: 1 }, clerk)).status === 400);
    ok('A wet weather allowance is claimed on a line', (await api('POST', '/api/payroll/engine/claims', { timesheetId: tsB, allowanceTypeId: at('WET').id, workDate: '2026-11-03', quantity: 2 }, clerk)).status === 200);
    ok('…and listed on the timesheet', ((await api('GET', `/api/payroll/engine/timesheets/${tsB}/claims`, null, gloria)).body || []).some((c) => c.code === 'WET' && Number(c.amount) === 12.8));
    ok('A tool allowance is held standing by an employee', (await api('POST', '/api/payroll/engine/employee-allowances', { employeeId: B.id, allowanceTypeId: at('TOOL').id, startDate: '2026-01-01' }, gloria)).status === 200 && ((await api('GET', `/api/payroll/engine/employees/${B.id}/allowances`, null, gloria)).body || []).length === 1);

    section('3. Time in lieu, RDO, excess time and higher duties (WF-B4, WF-B5, WF-B7, WF-B8)');
    ok('Only an approver sets the work pattern', (await api('PUT', `/api/payroll/engine/employees/${B.id}/work-pattern`, { rdoPattern: '19_day_month' }, clerk)).status === 403);
    ok('B is on a 19 day month', (await api('PUT', `/api/payroll/engine/employees/${B.id}/work-pattern`, { rdoPattern: '19_day_month' }, gloria)).status < 300);
    ok('C is not paid overtime; excess time is paid at the ordinary rate', (await api('PUT', `/api/payroll/engine/employees/${C.id}/work-pattern`, { overtimeEligible: false, excessTimeTreatment: 'pay' }, gloria)).status < 300);
    ok('B takes the week\'s overtime as time in lieu', (await api('PUT', `/api/payroll/engine/timesheets/${tsB}/toil`, { overtimeAsToil: true }, clerk)).status < 300);
    await tdb.query(`UPDATE property.timesheet SET status='approved' WHERE id=$1`, [tsB]);
    ok('The choice is only made on a draft', (await api('PUT', `/api/payroll/engine/timesheets/${tsB}/toil`, { overtimeAsToil: false }, clerk)).status === 400);
    ok('Higher duties need a reason', (await api('POST', '/api/payroll/engine/higher-duties', { employeeId: B.id, fromDate: '2026-11-01', toDate: '2026-11-30', hourlyRate: 99 }, gloria)).status === 400);
    r = await api('POST', '/api/payroll/engine/higher-duties', { employeeId: B.id, fromDate: '2026-11-01', toDate: '2026-11-30', hourlyRate: 99, reason: 'Acting leading hand' }, gloria);
    const hdB = r.body.id;
    await api('POST', '/api/payroll/engine/higher-duties', { employeeId: C.id, fromDate: '2026-11-01', toDate: '2026-11-08', hourlyRate: 80, reason: 'Operating the grader' }, gloria);
    ok('The officer who asked cannot approve higher duties', (await api('POST', `/api/payroll/engine/higher-duties/${hdB}/decide`, { approve: true }, gloria)).status === 403);
    ok('A second approver approves them', (await api('POST', `/api/payroll/engine/higher-duties/${hdB}/decide`, { approve: true }, second)).status === 200);

    section('4. The pay run (WF-B4 to WF-B11)');
    const run = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-02', periodEnd: '2026-11-08', payGroupId: grp }, gloria)).body;
    const sA = await slipOf(run.id, A), sB = await slipOf(run.id, B), sC = await slipOf(run.id, C);
    ok('All three are in the run', !!sA && !!sB && !!sC);
    const baseA = Number(sA.baseRate), baseB = Number(sB.baseRate), baseC = Number(sC.baseRate);
    ok('Hours past ten in a day are overtime even in a short week', sA.hours.ordinary === 25.5 && sA.hours.overtime === 2.5, JSON.stringify(sA.hours));
    ok('An afternoon penalty on the shift finishing after 6.30pm', near(line(sA, 'Afternoon shift penalty')?.amount, 12.5 * baseA * 0.125), JSON.stringify(line(sA, 'Afternoon')));
    ok('A night penalty on the shift starting before 6am', near(line(sA, 'Night shift penalty')?.amount, 7.5 * baseA * 0.15));
    ok('A broken shift allowance', near(line(sA, 'Broken shift allowance')?.amount, 17.5));
    ok('A one hour call-out is paid the three hour minimum at double time', near(line(sA, 'Call-out')?.amount, 3 * baseA * 2));
    ok('A day on standby is paid the allowance', near(line(sA, 'Standby allowance')?.amount, 45));
    ok('Overtime taken as time in lieu is not paid', !line(sB, 'Overtime') && sB.banks.TOIL === 18, JSON.stringify(sB.banks));
    ok('RDO accrues 0.4 hours for each day worked', sB.banks.RDO === 2);
    ok('Higher duties pay the difference on the hours', near(line(sB, 'Higher duties')?.amount, (99 - baseB) * 38), JSON.stringify(line(sB, 'Higher duties')));
    ok('Claimed and standing allowances are paid', near(line(sB, 'Wet weather allowance')?.amount, 12.8) && near(line(sB, 'Tool allowance')?.amount, 18.2));
    ok('Excess time for staff not paid overtime is paid at the ordinary rate, not as overtime', near(line(sC, 'Excess time')?.amount, 4.5 * baseC) && !line(sC, 'Overtime'), JSON.stringify(sC.lines.map((l) => l.description)));
    ok('Unapproved higher duties are not paid', !line(sC, 'Higher duties'));
    r = await api('POST', `/api/payroll/runs/${run.id}/approve`, {}, gloria);
    ok('The run approves', r.status < 300, msgOf(r));
    const balOf = async (emp, code) => Number(await val(`SELECT balance_hours FROM property.leave_balance b JOIN property.leave_type t ON t.id=b.leave_type_id WHERE b.employee_id=$1 AND t.code=$2`, [emp.id, code]));
    ok('…and banks the time in lieu and RDO', (await balOf(B, 'TOIL')) === 18 && (await balOf(B, 'RDO')) === 2);
    const run2 = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-02', periodEnd: '2026-11-08', payGroupId: grp, reference: 'PR-AE-2' }, gloria)).body;
    await api('POST', `/api/payroll/runs/${run2.id}/approve`, {}, gloria);
    ok('A timesheet already banked is not banked twice', (await balOf(B, 'TOIL')) === 18);

    section('5. Exceptions before export (WF-F2, WF-B9)');
    r = await api('GET', `/api/payroll/close/exceptions?payGroupId=${grp}&from=2026-11-02&to=2026-11-08`, null, gloria);
    ok('A short rest break after a call-out is listed', r.body.byKind?.rest_break_short === 1, JSON.stringify(r.body.byKind));
    ok('…and unapproved higher duties', r.body.byKind?.higher_duties_not_approved === 1);

    section('6. The banks (WF-B4, WF-B5)');
    ok('A payout cannot exceed the balance', (await api('POST', '/api/payroll/engine/banks/payout', { employeeId: B.id, leaveCode: 'TOIL', hours: 50 }, gloria)).status === 400);
    r = await api('POST', '/api/payroll/engine/banks/payout', { employeeId: B.id, leaveCode: 'TOIL', hours: 8, hourlyRate: 40 }, gloria);
    ok('Time in lieu is paid out at the ordinary rate in the next run', r.status === 200 && r.body.amount === 320 && (await balOf(B, 'TOIL')) === 10, msgOf(r));
    ok('…held as an adjustment for the next run', ((await api('GET', '/api/payroll/adjustments?status=pending', null, gloria)).body || []).some((a) => a.employeeId === B.id && Number(a.amount) === 320));
    await tdb.query(`UPDATE property.leave_accrual SET effective_date='2026-01-01' WHERE employee_id=$1 AND leave_type_id=(SELECT id FROM property.leave_type WHERE code='TOIL') AND movement='accrual'`, [B.id]);
    r = await api('POST', '/api/payroll/engine/banks/expire', { asAt: '2026-11-30' }, gloria);
    ok('Time in lieu older than its expiry is forfeited', (r.body.forfeited || []).some((f) => f.employeeId === B.id && f.leaveType === 'TOIL' && f.forfeited === 10) && (await balOf(B, 'TOIL')) === 0, JSON.stringify(r.body));

    section('7. Approved rule sets (WF-B1, WF-B3)');
    r = await api('GET', '/api/payroll/engine/rule-sets', null, gloria);
    ok('The rules in force are an approved set', (r.body || []).length >= 1 && r.body.every((x) => x.status === 'approved'));
    const cur = r.body[0].effectiveFrom;
    ok('The new engine rules are in it', ((await api('GET', `/api/payroll/engine/rule-sets/${cur}`, null, gloria)).body || []).some((x) => x.code === 'afternoon_penalty'));
    ok('An approved set is not edited in place', (await api('PUT', `/api/payroll/engine/rule-sets/${cur}/rules`, { code: 'afternoon_penalty', value: 0.2 }, gloria)).status === 400);
    r = await api('POST', '/api/payroll/engine/rule-sets', { effectiveFrom: '2026-11-09', title: 'Local Government (State) Award 2026 (proposal)', changes: [{ code: 'afternoon_penalty', value: 0.15 }] }, gloria);
    ok('A new dated set is made as a draft, copied from the set in force', r.status === 200 && r.body.status === 'draft', msgOf(r));
    ok('A draft can be changed', (await api('PUT', '/api/payroll/engine/rule-sets/2026-11-09/rules', { code: 'afternoon_penalty', value: 0.2 }, gloria)).status < 300);
    const run3 = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-02', periodEnd: '2026-11-15', payGroupId: grp, reference: 'PR-AE-3' }, gloria)).body;
    ok('A draft set does not apply', near(line(await slipOf(run3.id, A), 'Afternoon shift penalty')?.amount, 12.5 * baseA * 0.125));
    ok('Submitting needs the test evidence', (await api('POST', '/api/payroll/engine/rule-sets/2026-11-09/submit', {}, gloria)).status === 400);
    ok('Submitted with evidence', (await api('POST', '/api/payroll/engine/rule-sets/2026-11-09/submit', { testEvidence: 'Afternoon shift scenario for a 12.5 hour Monday run and checked by hand.' }, gloria)).status === 200);
    ok('The officer who submitted cannot approve', (await api('POST', '/api/payroll/engine/rule-sets/2026-11-09/decide', { approve: true }, gloria)).status === 403);
    ok('A second approver approves', (await api('POST', '/api/payroll/engine/rule-sets/2026-11-09/decide', { approve: true }, second)).status === 200);
    ok('Once approved, the new set applies', near(line(await slipOf(run3.id, A), 'Afternoon shift penalty')?.amount, 12.5 * baseA * 0.2));

    section('8. The export carries the new buckets');
    await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 65070, externalPayroll: true }, gloria);
    r = await api('GET', `/api/payroll/close/totals?payGroupId=${grp}&from=2026-11-02&to=2026-11-08`, null, gloria);
    const b = (k) => (r.body.rows || []).find((x) => x.bucket === k);
    ok('Afternoon, night, call-out, standby, broken shift, banks and allowances have pay codes', b('AFT')?.hours === 12.5 && b('NIGHT')?.payCode === '265' && b('CALLOUT')?.hours === 6 && b('STANDBY')?.hours === 1 && b('BROKEN')?.hours === 1 && b('TOIL_BANK')?.hours === 18 && b('AL_WET')?.hours === 2, JSON.stringify((r.body.rows || []).map((x) => [x.bucket, x.hours])));

    section('9. More than one instrument (WP08.04)');
    r = await api('POST', '/api/payroll/engine/rule-sets', { effectiveFrom: '2026-10-27', award: 'Outdoor Staff EA 2026', title: 'Outdoor Staff Enterprise Agreement 2026', changes: [{ code: 'weekday_ot_1', value: 1.75 }] }, gloria);
    ok('An enterprise agreement gets its own rule set, under its own name', r.status === 200, msgOf(r));
    await api('POST', '/api/payroll/engine/rule-sets/2026-10-27/submit', { testEvidence: 'Overtime at 1.75 for the first two hours checked against clause 14 of the agreement.' }, gloria);
    ok('…approved by a second approver', (await api('POST', '/api/payroll/engine/rule-sets/2026-10-27/decide', { approve: true }, second)).status === 200);
    ok('The instruments with rule sets are listed to choose from', ((await api('GET', '/api/payroll/engine/instruments', null, gloria)).body || []).some((x) => x.name === 'Outdoor Staff EA 2026'));
    r = await api('POST', '/api/payroll/engine/employee-instruments', { employeeId: C.id, instrument: 'Outdoor Staff EA 2026', roleTitle: 'Weekend parks crew', isPrimary: false, fromDate: '2026-11-01', hourlyRate: 50 }, clerk);
    ok('Adding an instrument to an employee needs payroll.approve', r.status === 403);
    r = await api('POST', '/api/payroll/engine/employee-instruments', { employeeId: C.id, instrument: 'Outdoor Staff EA 2026', roleTitle: 'Weekend parks crew', isPrimary: false, fromDate: '2026-11-01', toDate: '2026-10-01' }, gloria);
    ok('An instrument cannot end before it starts', r.status === 400);
    r = await api('POST', '/api/payroll/engine/employee-instruments', { employeeId: C.id, instrument: 'Outdoor Staff EA 2026', roleTitle: 'Weekend parks crew', isPrimary: false, fromDate: '2026-11-01', hourlyRate: 50 }, gloria);
    const eaId = r.body?.id;
    ok('An employee is covered by a second instrument, at its own rate', r.status === 200 && r.body.hasRules === true, msgOf(r));
    r = await api('POST', '/api/payroll/engine/employee-instruments', { employeeId: C.id, instrument: 'Local Government (State) Award', isPrimary: true, fromDate: '2026-01-01' }, gloria);
    ok('…alongside their primary instrument, with a warning where the primary has no rule set under that name', r.status === 200 && !!r.body.warning, JSON.stringify(r.body));
    const ins = (await api('GET', `/api/payroll/engine/employees/${C.id}/instruments`, null, gloria)).body || [];
    ok('The employee\'s instruments are listed, one primary', ins.length === 2 && ins.filter((i) => i.isPrimary).length === 1);
    ok('A line on another employee\'s timesheet cannot name this employee\'s instrument', (await api('POST', `/api/time/timesheets/${tsB}/entries`, { workDate: '2026-11-03', startMin: 480, endMin: 540, instrumentId: eaId }, gloria)).status === 400);
    await tdb.query(`UPDATE property.employee SET overtime_eligible=true WHERE id=$1`, [C.id]);
    const tsC = (await tdb.query(`INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,'2026-11-22','approved') RETURNING id`, [C.id])).rows[0].id;
    await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min, kind) VALUES ($1,'2026-11-16',480,1020,30,'work')`, [tsC]);
    await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min, kind, instrument_id) VALUES ($1,'2026-11-17',360,1080,30,'work',$2)`, [tsC, eaId]);
    const tsCget = await api('GET', `/api/time/timesheets/${tsC}`, null, gloria);
    ok('The line says which instrument it was worked under', (tsCget.body?.entries || []).some((e) => e.instrumentId === eaId), JSON.stringify(tsCget.body?.entries || Object.keys(tsCget.body || {})).slice(0, 400));
    await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 65070, externalPayroll: false }, gloria);
    const run4r = await api('POST', '/api/payroll/runs', { periodStart: '2026-11-16', periodEnd: '2026-11-22', payGroupId: grp, reference: 'PR-AE-4' }, gloria);
    const run4 = run4r.body || {};
    if (run4r.status >= 300) console.log('     run: ' + msgOf(run4r));
    const slipC = await slipOf(run4.id, C);
    const eaOrd = (slipC?.lines || []).find((l) => l.description === 'Ordinary hours (Outdoor Staff EA 2026)');
    const eaOt = (slipC?.lines || []).find((l) => l.description === 'Overtime (Outdoor Staff EA 2026)');
    ok('Hours under the agreement are paid as their own lines, at its rate', near(eaOrd?.amount, 10 * 50), JSON.stringify((slipC?.lines || []).map((l) => [l.description, l.amount])));
    ok('…with its overtime rule, not the award\'s', near(eaOt?.amount, 1.5 * 50 * 1.75), JSON.stringify(eaOt || {}));
    ok('…and the other day stays under the primary instrument', near(line(slipC, 'Ordinary hours')?.hours, 8.5) || (slipC?.lines || []).some((l) => l.description === 'Ordinary hours' && near(l.hours, 8.5)), JSON.stringify((slipC?.lines || []).filter((l) => l.description === 'Ordinary hours')));

    section('10. Dated pay rates (WF-B1)');
    const pr0 = (await tdb.query(`SELECT grade, step, hourly_rate FROM property.pay_rate ORDER BY grade, step LIMIT 1`)).rows[0];
    const posC = await val(`SELECT position_id FROM property.employee WHERE id=$1`, [C.id]);
    if (posC) await tdb.query(`UPDATE property.position SET grade=$2, step=$3 WHERE id=$1`, [posC, pr0.grade, pr0.step]);
    await tdb.query(`DELETE FROM property.employee_instrument WHERE employee_id=$1`, [C.id]);
    /* The schedule date is a year ahead so that it is still in the future whenever the suite runs (it was a fixed 2026-11-23, which arrived). */
    r = await api('POST', '/api/payroll/engine/pay-rate-schedules', { effectiveFrom: '2027-11-22' }, gloria);
    ok('A schedule needs a percentage or the figures', r.status === 400);
    r = await api('POST', '/api/payroll/engine/pay-rate-schedules', { effectiveFrom: '2027-11-22', title: 'Award increase (test)', percent: 10 }, gloria);
    ok('New rates are loaded ahead of time as a percentage on the rates in force, from a date', r.status === 200 && r.body.status === 'draft' && r.body.rates > 0, msgOf(r));
    const sch = (await api('GET', '/api/payroll/engine/pay-rate-schedules', null, gloria)).body || [];
    ok('…and the rates before it are kept as the first schedule', sch.some((x) => x.effectiveFrom === '2000-01-01' && x.status === 'applied') && sch.some((x) => x.effectiveFrom === '2027-11-22'));
    const sr = (await api('GET', '/api/payroll/engine/pay-rate-schedules/2027-11-22', null, gloria)).body || [];
    const row0 = sr.find((x) => x.grade === pr0.grade && Number(x.step) === Number(pr0.step));
    ok('Each grade and step shows the new rate beside the current one', !!row0 && near(row0.hourlyRate, Math.round(Number(pr0.hourly_rate) * 1.1 * 100) / 100) && near(row0.currentRate, pr0.hourly_rate), JSON.stringify(row0 || {}));
    ok('The officer who loaded the rates cannot approve them', (await api('POST', '/api/payroll/engine/pay-rate-schedules/2027-11-22/approve', {}, gloria)).status === 403);
    r = await api('POST', '/api/payroll/engine/pay-rate-schedules/2027-11-22/approve', {}, second);
    ok('A second officer approves; the rates in force today are unchanged until the date', r.status === 200 && r.body.status === 'approved' && near(await val(`SELECT hourly_rate FROM property.pay_rate WHERE grade=$1 AND step=$2`, [pr0.grade, pr0.step]), pr0.hourly_rate), msgOf(r));
    const tsC2 = (await tdb.query(`INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,'2027-11-28','approved') RETURNING id`, [C.id])).rows[0].id;
    await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min, kind) VALUES ($1,'2027-11-22',480,960,0,'work')`, [tsC2]);
    const run5 = (await api('POST', '/api/payroll/runs', { periodStart: '2027-11-22', periodEnd: '2027-11-28', payGroupId: grp, reference: 'PR-AE-5' }, gloria)).body || {};
    const run6 = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-16', periodEnd: '2026-11-22', payGroupId: grp, reference: 'PR-AE-6' }, gloria)).body || {};
    const s5 = await slipOf(run5.id, C), s6 = await slipOf(run6.id, C);
    ok('A period from the date is paid at the new rate', near(s5?.baseRate, Math.round(Number(pr0.hourly_rate) * 1.1 * 100) / 100), `${s5?.baseRate} vs ${pr0.hourly_rate}`);
    ok('…and a period before it at the old rate, even when run afterwards', near(s6?.baseRate, pr0.hourly_rate), `${s6?.baseRate}`);

    section('11. Rules the council defines, with conditions (WF-B2)');
    r = await api('POST', '/api/payroll/engine/custom-rules', { code: 'ANY_LINE', name: 'Everything', outcome: 'per_line', amount: 5 }, gloria);
    ok('A rule needs at least one condition', r.status === 400, msgOf(r));
    r = await api('POST', '/api/payroll/engine/custom-rules', { code: 'TIP_SITE', name: 'Tip site allowance', outcome: 'per_hour', amount: 2.5, clause: 'Local agreement cl. 7', conditions: { locationContains: 'tip', kind: 'work' }, effectiveFrom: '2026-11-01' }, gloria);
    const tip = r.body;
    ok('A council writes its own rule: an amount per hour for work at the tip', r.status === 200 && tip.status === 'draft', msgOf(r));
    r = await api('POST', '/api/payroll/engine/custom-rules', { code: 'EARLY_START', name: 'Early start loading', outcome: 'loading', amount: 10, conditions: { startBefore: 420, days: [1, 2, 3, 4, 5] }, effectiveFrom: '2026-11-01' }, gloria);
    const early = r.body;
    ok('…and a loading on the base rate for weekday hours starting before 7am', r.status === 200, msgOf(r));
    await api('POST', '/api/payroll/engine/custom-rules', { code: 'DRAFT_ONLY', name: 'Not yet approved', outcome: 'per_line', amount: 99, conditions: { kind: 'work' }, effectiveFrom: '2026-11-01' }, gloria);
    ok('The officer who wrote a rule cannot approve it', (await api('POST', `/api/payroll/engine/custom-rules/${tip.id}/decide`, { action: 'approve' }, gloria)).status === 403);
    ok('A second officer approves them', (await api('POST', `/api/payroll/engine/custom-rules/${tip.id}/decide`, { action: 'approve' }, second)).status === 200 && (await api('POST', `/api/payroll/engine/custom-rules/${early.id}/decide`, { action: 'approve' }, second)).status === 200);
    ok('An approved rule is not changed in place', (await api('POST', '/api/payroll/engine/custom-rules', { code: 'TIP_SITE', name: 'Tip site allowance', outcome: 'per_hour', amount: 9, conditions: { locationContains: 'tip' } }, gloria)).status === 400);
    const tsC3 = (await tdb.query(`INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,'2026-12-06','approved') RETURNING id`, [C.id])).rows[0].id;
    await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min, kind, location) VALUES ($1,'2026-11-30',360,900,30,'work','Waste tip, Long Rd'),($1,'2026-12-01',480,960,30,'work','Depot')`, [tsC3]);
    const run7 = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-30', periodEnd: '2026-12-06', payGroupId: grp, reference: 'PR-AE-7' }, gloria)).body || {};
    const s7 = await slipOf(run7.id, C);
    const lines7 = (s7?.lines || []).map((l) => [l.description, l.amount]);
    ok('The tip allowance is paid for the hours at the tip only', near(line(s7, 'Tip site allowance')?.amount, 8.5 * 2.5), JSON.stringify(lines7));
    ok('…the early start loading on the hours that started before 7am', near(line(s7, 'Early start loading')?.amount, 8.5 * Number(s7?.baseRate) * 0.10), JSON.stringify(line(s7, 'Early start loading') || {}));
    ok('…and a rule not yet approved pays nothing', !line(s7, 'Not yet approved'));
    ok('A rule is retired', (await api('POST', `/api/payroll/engine/custom-rules/${early.id}/decide`, { action: 'retire' }, gloria)).status === 200
      && ((await api('GET', '/api/payroll/engine/custom-rules', null, gloria)).body || []).find((x) => x.code === 'EARLY_START')?.status === 'retired');

    section('12. The scenario library (WF-B14)');
    const scLines = [{ workDate: '2026-10-19', startMin: 420, endMin: 1110, breakMin: 30, kind: 'work' }];
    r = await api('POST', '/api/payroll/engine/scenarios', { name: 'Eleven hour Monday', asAt: '2026-10-20', baseRate: 40, lines: scLines }, gloria);
    ok('A scenario says what it expects', r.status === 400, msgOf(r));
    r = await api('POST', '/api/payroll/engine/scenarios', { name: 'Eleven hour Monday', ruleCode: 'daily_ot_hours', description: 'Daily overtime past 10 hours at time and a half', asAt: '2026-10-20', baseRate: 40, lines: scLines,
      expected: { hours: { ordinary: 10, overtime: 1 }, lines: [{ description: 'Ordinary hours', amount: 400 }, { description: 'Overtime', amount: 60 }], total: 460 } }, gloria);
    const sc1 = r.body?.id;
    ok('A scenario is kept with its lines, its rules date, its rate and what it expects', r.status === 200 && !!sc1, msgOf(r));
    r = await api('POST', '/api/payroll/engine/scenarios', { name: 'Deliberately wrong', asAt: '2026-10-20', baseRate: 40, lines: scLines, expected: { lines: [{ description: 'Ordinary hours', amount: 999 }] } }, gloria);
    ok('A second scenario is kept', r.status === 200);
    r = await api('POST', `/api/payroll/engine/scenarios/${sc1}/run`, {}, clerk);
    ok('A scenario is run on demand through the pay engine, and passes', r.status === 200 && r.body.passed === true && r.body.checks.length === 5, JSON.stringify(r.body).slice(0, 400));
    r = await api('POST', '/api/payroll/engine/scenarios/run-all', {}, gloria);
    ok('All of them are run, and the one that does not match is reported', r.status === 200 && r.body.ran === 2 && r.body.passed === 1 && r.body.failed === 1, JSON.stringify(r.body).slice(0, 200));
    r = await api('GET', '/api/payroll/engine/scenarios/report', null, gloria);
    ok('The results print for sign-off', r.status === 200 && /Award engine scenario results/.test(r.text || '') && /Eleven hour Monday/.test(r.text || '') && /FAILED/.test(r.text || '') && /Approved by/.test(r.text || ''));
    ok('Each scenario remembers its last result', ((await api('GET', '/api/payroll/engine/scenarios', null, gloria)).body || []).some((x) => x.name === 'Eleven hour Monday' && x.lastPassed === true));
    ok('Keeping a scenario needs payroll.approve', (await api('POST', '/api/payroll/engine/scenarios', { name: 'x', asAt: '2026-10-20', baseRate: 40, lines: scLines, expected: { total: 1 } }, clerk)).status === 403);

    section('13. Keeping the award current (WF-B1): the award register and the signed award pack');
    {
      const fs = require('fs'), path = require('path');
      const packFile = path.join(__dirname, '..', 'apps', 'api', 'award-packs', 'lg-state-award.json');
      const shipped = JSON.parse(fs.readFileSync(packFile, 'utf8'));
      let st = (await api('GET', '/api/payroll/award-currency', null, clerk)).body || {};
      ok('Anyone in People can see whether the award is current, and is told the pack from this release is not loaded yet', Array.isArray(st.issues) && st.issues.some((i) => i.code === 'pack_not_loaded'), JSON.stringify(st.issues || st).slice(0, 300));
      ok('The pack shipped with this release is signed by BTC', (st.shipped || []).some((p) => p.family === 'Local Government (State) Award' && p.signatureOk));
      ok('Loading a pack needs payroll.approve', (await api('POST', '/api/payroll/award-currency/load-shipped', {}, clerk)).status === 403);
      const tampered = JSON.parse(JSON.stringify(shipped)); tampered.awards[1].increases[0].percent = 0.5;
      r = await api('POST', '/api/payroll/award-currency/load', { pack: tampered }, gloria);
      ok('A pack changed after BTC signed it (an increase cut from 4% to 0.5%) is refused', r.status === 400 && /not signed by BTC|changed since/.test(r.body?.message || ''), msgOf(r));
      const unsigned = JSON.parse(JSON.stringify(shipped)); delete unsigned.signature;
      ok('…and so is a pack with no signature', (await api('POST', '/api/payroll/award-currency/load', { pack: unsigned }, gloria)).status === 400);
      r = await api('POST', '/api/payroll/award-currency/preview', { pack: shipped }, gloria);
      ok('A pack can be previewed before it is loaded', r.status === 200 && r.body.signatureOk === true && r.body.awards.some((a) => a.award === 'Local Government (State) Award 2026' && a.increases === 3), msgOf(r));
      const schedBefore = await val(`SELECT count(*)::int FROM property.pay_rate_schedule`);
      r = await api('POST', '/api/payroll/award-currency/load-shipped', {}, gloria);
      const ld = r.body?.loaded?.[0] || {};
      ok('The pack from this release loads: the 2023 award and the 2026 award that replaced it', r.status === 200 && ld.awards?.includes('Local Government (State) Award 2026') && ld.awards?.includes('Local Government (State) Award 2023'), msgOf(r));
      const reg = (await tdb.query(`SELECT award, operative_from::text AS o, nominal_expiry::text AS x, made_on::text AS m, superseded_by AS s FROM property.award_register ORDER BY operative_from`)).rows;
      const a26 = reg.find((x) => x.award === 'Local Government (State) Award 2026');
      ok('The 2026 award is on the register: made 16 June 2026, from 1 July 2026, nominal expiry 30 June 2029', a26 && a26.m === '2026-06-16' && a26.o === '2026-07-01' && a26.x === '2029-06-30', JSON.stringify(reg));
      ok('…with its serial C10167 and the Gazette reprint reference', await val(`SELECT serial FROM property.award_register WHERE award='Local Government (State) Award 2026'`) === 'C10167' && /AR C10180/.test(await val(`SELECT gazette_ref FROM property.award_register WHERE award='Local Government (State) Award 2026'`)));
      ok('…and the 2023 award says the 2026 award replaced it', reg.some((x) => x.award === 'Local Government (State) Award 2023' && x.s === 'Local Government (State) Award 2026'));
      const incs = (await tdb.query(`SELECT applies_from::text AS d, percent FROM property.award_increase WHERE award='Local Government (State) Award 2026' ORDER BY applies_from`)).rows;
      ok('Its three 4% increases are recorded, from 1 July 2026, 2027 and 2028', incs.length === 3 && incs.every((i) => near(i.percent, 4)) && incs.map((i) => i.d).join() === '2026-07-01,2027-07-01,2028-07-01', JSON.stringify(incs));
      ok('An increase that has already fallen due is NOT drafted on its own (it may already be in the rates, and drafting it again would pay it twice): payroll is asked', ld.next?.decide === true && ld.next.appliesFrom === '2026-07-01' && await val(`SELECT count(*)::int FROM property.pay_rate_schedule`) === schedBefore, JSON.stringify(ld.next));
      st = (await api('GET', '/api/payroll/award-currency', null, gloria)).body || {};
      ok('The status says the award is NOT current: the 2026 increase has fallen due with no rates, and back pay is owed', st.isCurrent === false && st.issues.some((i) => i.level === 'error' && i.code === 'increase_overdue' && /Back pay is owed/.test(i.text)), JSON.stringify(st.issues).slice(0, 400));
      const t1 = (st.minimums || []).filter((m) => m.award === 'Local Government (State) Award 2026');
      ok('Table 1 is loaded from the Gazette for all three years: Operational Band 1 Level 1 T5 is $985.60 a week from July 2026, $1,025.00 from 2027, $1,066.00 from 2028', t1.length === 72
        && ['2026-07-01:985.6', '2027-07-01:1025', '2028-07-01:1066'].every((k) => t1.some((m) => m.band === 'Operational Band 1' && m.level === 'Level 1 T5' && `${m.appliesFrom}:${m.weeklyRate}` === k)), JSON.stringify(t1.slice(0, 3)));
      ok('…and Executive Band 4 Level 4 is $4,167.70 a week from July 2026', t1.some((m) => m.band === 'Executive Band 4' && m.level === 'Level 4' && m.appliesFrom === '2026-07-01' && near(m.weeklyRate, 4167.70)));
      const t2 = (st.allowances || []).filter((a) => a.award === 'Local Government (State) Award 2026');
      ok('Table 2 is loaded: first aid $18.80 a week from July 2026, and the meal allowance from 2027 shown as pending in the award, not guessed', t2.some((a) => a.clause === '17(xiii)(a)' && a.appliesFrom === '2026-07-01' && near(a.amount, 18.80)) && t2.some((a) => a.clause === '17(xiv)' && a.appliesFrom === '2027-07-01' && a.pending === true && a.amount == null), JSON.stringify(t2.filter((a) => a.clause === '17(xiv)')));
      ok('The award engine\'s placeholder figures from 1 July 2026 are set from the award and marked verified: first aid $18.80, meal $19.93, casual loading 25%', near(await val(`SELECT value FROM property.award_rule WHERE effective_from='2026-07-01' AND code='first_aid_allowance'`), 18.80) && near(await val(`SELECT value FROM property.award_rule WHERE effective_from='2026-07-01' AND code='meal_allowance'`), 19.93) && near(await val(`SELECT value FROM property.award_rule WHERE effective_from='2026-07-01' AND code='casual_loading'`), 0.25) && await val(`SELECT count(*)::int FROM property.award_rule WHERE effective_from='2026-07-01' AND (NOT verified OR note ILIKE '%verify%')`) === 0);
      ok('…and the officer is told what changed, to check pay runs since', (ld.ruleCorrected || []).some((x) => x.code === 'first_aid_allowance' && near(x.now, 18.80)));
      ok('…so nothing is listed as still to be checked', !st.issues.some((i) => i.code === 'rule_unverified' || i.code === 'figures_pending'));
      ok('…the 2026 award is shown in force', (st.current || []).includes('Local Government (State) Award 2026'));
      ok('…and the award is not flagged as expiring, with its expiry years away', !st.issues.some((i) => i.code === 'award_expiring' || i.code === 'award_expired'));
      ok('…and nothing says the pack is unloaded any more', !st.issues.some((i) => i.code === 'pack_not_loaded' || i.code === 'pack_newer'));
      const i26 = await val(`SELECT id FROM property.award_increase WHERE award='Local Government (State) Award 2026' AND applies_from='2026-07-01'`);
      ok('Saying an increase is already in the rates needs a reason', (await api('POST', `/api/payroll/award-currency/increases/${i26}/decide`, { action: 'included', reason: 'yes' }, gloria)).status === 400);
      ok('…and payroll.approve', (await api('POST', `/api/payroll/award-currency/increases/${i26}/decide`, { action: 'included', reason: 'Loaded by hand in July' }, clerk)).status === 403);
      r = await api('POST', `/api/payroll/award-currency/increases/${i26}/decide`, { action: 'included', reason: 'Loaded by hand in the July 2026 schedule of rates' }, gloria);
      const runStart = await val(`SELECT period_start::text FROM property.pay_run WHERE period_end >= period_start ORDER BY period_start DESC LIMIT 1`);
      const runLen = await val(`SELECT (period_end - period_start + 1)::int FROM property.pay_run WHERE period_end >= period_start ORDER BY period_start DESC LIMIT 1`);
      const sd27 = r.body?.next?.scheduleDate;
      const dow = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
      ok('Recorded as already in the rates; the NEXT increase (2027, still to come) is drafted straight away', r.status === 200 && r.body.included === true && r.body.next?.drafted === true && r.body.next.appliesFrom === '2027-07-01' && near(r.body.next.percent, 4), msgOf(r));
      ok('…dated the start of the first full pay period on or after 1 July 2027, not 1 July itself', !!sd27 && sd27 >= '2027-07-01' && sd27 < '2027-07-' + String(1 + (runLen || 7)).padStart(2, '0') && (runLen < 7 || runLen > 16 || dow(sd27) === dow(runStart)), `${sd27} (pay runs start ${runStart}, ${runLen} days)`);
      ok('…as a draft for a second officer, like any schedule of rates', await val(`SELECT status FROM property.pay_rate_schedule WHERE effective_from=$1`, [sd27]) === 'draft');
      ok('The 2028 increase is NOT drafted yet: a percentage schedule is built on the approved rates before it', !(await val(`SELECT schedule_date::text FROM property.award_increase WHERE award='Local Government (State) Award 2026' AND applies_from='2028-07-01'`)));
      st = (await api('GET', '/api/payroll/award-currency', null, gloria)).body || {};
      ok('With the overdue increase answered, the award is current again', st.isCurrent === true && !st.issues.some((i) => i.code === 'increase_overdue'), JSON.stringify(st.issues).slice(0, 300));
      ok('The 2027 schedule cannot be approved by the officer who loaded the pack', (await api('POST', `/api/payroll/engine/pay-rate-schedules/${sd27}/approve`, {}, gloria)).status === 403);
      ok('…a second officer approves it', (await api('POST', `/api/payroll/engine/pay-rate-schedules/${sd27}/approve`, {}, second)).status === 200);
      r = await api('POST', '/api/payroll/award-currency/load-shipped', {}, gloria);
      const nx = r.body?.loaded?.[0]?.next || {};
      ok('Loading the same pack again changes nothing it has already done, and drafts the 2028 increase now that 2027 is approved', r.status === 200 && nx.drafted === true && nx.appliesFrom === '2028-07-01' && await val(`SELECT count(*)::int FROM property.award_register`) === reg.length && await val(`SELECT count(*)::int FROM property.award_increase`) === 3, JSON.stringify(nx));
      ok('Every pack loaded is recorded, with its version and that its signature checked', await val(`SELECT count(*)::int FROM property.award_pack_load WHERE signature_ok AND pack_version=$1`, [shipped.packVersion]) === 2);
      const { WATCHES } = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'reminders', 'due-reminders.service.js'));
      ok('Payroll can be emailed before an award increase falls due and before the award expires', WATCHES.some((w) => w.key === 'award_increase.due' && w.audience === 'staff') && WATCHES.some((w) => w.key === 'award.expiring' && w.audience === 'staff'));
      const { execFileSync } = require('child_process');
      let verifyOut = ''; try { verifyOut = execFileSync(process.execPath, [path.join(__dirname, 'award-pack.js'), 'verify', packFile]).toString(); } catch (e) { verifyOut = String(e.stdout || e); }
      ok('The award pack tool checks the shipped pack against BTC\'s public key', /^OK:/.test(verifyOut), verifyOut);
      ok('No private signing key ships in the package', !fs.readdirSync(path.join(__dirname, '..', 'apps', 'api', 'award-packs')).some((f) => /key|pem/i.test(f)) && !/PRIVATE KEY/.test(fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'payroll', 'award-pack.keys.ts'), 'utf8')));
    }
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  AWARD ENGINE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
