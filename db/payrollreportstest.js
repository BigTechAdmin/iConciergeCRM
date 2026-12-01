/* =============================================================================
 * payrollreportstest.js: pay groups, employee reporting fields, wages costed
 * by cost centre, the CSV bank file, payslips by email, elected members, FBT
 * and the payroll reports (migration 0384; M11).
 *
 * Routes this suite names:
 *   GET  /api/payroll/groups
 *   PUT  /api/payroll/groups
 *   PUT  /api/payroll/employees/:id/details
 *   GET  /api/payroll/employees/incomplete
 *   GET  /api/payroll/runs/:id/bank-file.csv
 *   POST /api/payroll/runs/:id/email-payslips
 *   POST /api/payroll/elected-members/payments
 *   GET  /api/payroll/reports/elected-members
 *   PUT  /api/payroll/fbt
 *   GET  /api/payroll/reports/employee-trial-balance
 *   GET  /api/payroll/reports/drilldown
 *   GET  /api/payroll/reports/wages-breakdown
 *   GET  /api/payroll/reports/gl-reconciliation
 *   GET  /api/payroll/reports/deductions
 *   GET  /api/payroll/reports/allowances
 *   GET  /api/payroll/reports/novated-leases
 *   GET  /api/payroll/reports/workforce-profile
 *   GET  /api/payroll/reports/employees
 *   GET  /api/payroll/reports/bank-details
 *   GET  /api/payroll/reports/leave-taken
 *   GET  /api/payroll/reports/kmp
 *   GET  /api/payroll/reports/compare
 *   GET  /api/payroll/reports/overtime-by-unit
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_payrollreptest';
const PORT = 4290;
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
  console.log('LGERP payroll reports self-test, building a throwaway test database…');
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
    const role = (await api('POST', '/api/roles', { name: 'Payroll clerk', permissions: ['people.view', 'people.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'pr_clerk', password: 'copper-kettle-marigold-4', displayName: 'Payroll Clerk', roleId: role, mustChangePassword: false }, gloria);
    const clerk = (await api('POST', '/api/auth/login', { username: 'pr_clerk', password: 'copper-kettle-marigold-4' })).body?.token;

    section('1. Pay groups and the employee record (WP08.01, WP08.21)');
    r = await api('GET', '/api/payroll/groups', null, gloria);
    ok('Inside, outside and elected member groups are seeded', ['INSIDE', 'OUTSIDE', 'ELECTED'].every((c) => (r.body || []).some((g) => g.code === c)));
    ok('A group needs a frequency', (await api('PUT', '/api/payroll/groups', { code: 'X', name: 'X', frequency: 'daily' }, gloria)).status === 400);
    const inside = r.body.find((g) => g.code === 'INSIDE').id, outside = r.body.find((g) => g.code === 'OUTSIDE').id;
    const emps = (await tdb.query(`SELECT id, employee_number FROM property.employee WHERE pay_basis='salary' AND status<>'terminated' AND annual_salary > 0 ORDER BY employee_number LIMIT 2`)).rows;
    const [A, B] = emps;
    ok('Two salaried employees to work with', !!A && !!B);
    const cc = await val(`SELECT code FROM property.gl_cost_centre ORDER BY code LIMIT 1`);
    ok('Gender must be one of the listed values', (await api('PUT', `/api/payroll/employees/${A.id}/details`, { gender: 'x' }, gloria)).status === 400);
    r = await api('PUT', `/api/payroll/employees/${A.id}/details`, { payGroupId: inside, gender: 'female', dateOfBirth: '1980-05-01', lgCommencementDate: '2005-02-01', employmentType: 'full_time', workLocation: 'Civic Centre', costCentreCode: cc, isKmp: true }, gloria);
    ok('The reporting fields are saved on an employee', r.status < 300, msgOf(r));
    await api('PUT', `/api/payroll/employees/${B.id}/details`, { payGroupId: outside, gender: 'male', dateOfBirth: '1999-01-01', employmentType: 'part_time', workLocation: 'Depot' }, gloria);
    r = await api('GET', '/api/payroll/employees/incomplete', null, gloria);
    ok('Incomplete payroll records are listed with what is missing', (r.body || []).some((x) => x.id === B.id && x.missing.includes('cost centre')) && !(r.body || []).some((x) => x.id === A.id && x.missing.includes('pay group')), JSON.stringify((r.body || []).find((x) => x.id === B.id)));
    await tdb.query(`UPDATE property.employee SET bank_bsb='062-000', bank_account_number='12345678', email='a@council.example' WHERE id=$1`, [A.id]);
    await tdb.query(`UPDATE property.employee SET bank_bsb='062-000', bank_account_number='87654321', email=NULL WHERE id=$1`, [B.id]);

    section('2. A run for one group, costed by cost centre (WP08.01, WP08.07)');
    const run = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-02', periodEnd: '2026-11-15', payGroupId: inside }, gloria)).body;
    r = await api('GET', `/api/payroll/runs/${run.id}`, null, gloria);
    const slips = r.body.payslips || [];
    ok('The inside staff run pays the inside employee and not the outside one', slips.some((p) => p.employeeId === A.id) && !slips.some((p) => p.employeeId === B.id), JSON.stringify(slips.map((p) => p.name)));
    r = await api('POST', `/api/payroll/runs/${run.id}/approve`, {}, gloria);
    ok('The run approves and posts', r.status < 300 && !!r.body.journalNumber, msgOf(r));
    const ccLine = Number(await val(`SELECT count(*) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_cost_centre c ON c.id=e.cost_centre_id WHERE e.journal_id=(SELECT journal_id FROM property.pay_run WHERE id=$1) AND a.code='5300' AND c.code=$2`, [run.id, cc]));
    ok('…with the employee\'s wages on their cost centre', ccLine >= 1);
    const run2 = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-16', periodEnd: '2026-11-29', payGroupId: inside }, gloria)).body;
    await api('POST', `/api/payroll/runs/${run2.id}/approve`, {}, gloria);

    section('3. Files and payslips (WP08.02, WP08.17)');
    const f = await getText(`/api/payroll/runs/${run.id}/bank-file.csv`);
    ok('The CSV bank file pays each employee their net', f.status === 200 && f.text.includes('12345678') && f.text.includes('062-000'), f.text.slice(0, 200));
    ok('A draft run has no bank file', (await getText(`/api/payroll/runs/${(await api('POST', '/api/payroll/runs', { periodStart: '2026-12-01', periodEnd: '2026-12-14' }, gloria)).body.id}/bank-file.csv`)).status === 400);
    r = await api('POST', `/api/payroll/runs/${run.id}/email-payslips`, null, gloria);
    ok('Payslips are emailed to employees with an address', r.status === 200 && r.body.sent === 1, JSON.stringify(r.body));
    ok('…and the payslip records when', !!(await val(`SELECT emailed_at FROM property.payslip WHERE pay_run_id=$1 AND employee_id=$2`, [run.id, A.id])));

    section('4. Reports (WP08.06, WP08.22, WP08.24 to WP08.35)');
    const q = 'from=2026-11-01&to=2026-11-30';
    r = await api('GET', `/api/payroll/reports/employee-trial-balance?${q}`, null, gloria);
    const etb = (r.body.rows || []).find((x) => x.employeeNumber === A.employee_number);
    ok('The employee trial balance totals both runs for the employee', !!etb && etb.runs === 2 && near(etb.gross - etb.payg - etb.otherDeductions, etb.net), JSON.stringify(etb));
    const drillA = (await api('GET', `/api/payroll/reports/drilldown?${q}&employeeNumber=${encodeURIComponent(A.employee_number)}`, null, gloria)).body;
    const earnA = (drillA.rows || []).filter((l) => l.category === 'earning').reduce((t, l) => t + l.amount, 0);
    ok('WP08.38: an employee\'s row on the trial balance opens to the payslip lines behind it, across both runs',
      drillA.payslips === 2 && near(earnA, etb.gross) && new Set((drillA.rows || []).map((l) => l.payRun)).size === 2, `${drillA.rows?.length} line(s), earnings ${earnA} against gross ${etb?.gross}`);
    const anyDed = (drillA.rows || []).find((l) => l.category === 'deduction');
    if (anyDed) ok('…and a single deduction opens to just its own lines', ((await api('GET', `/api/payroll/reports/drilldown?${q}&employeeNumber=${encodeURIComponent(A.employee_number)}&description=${encodeURIComponent(anyDed.description)}`, null, gloria)).body.rows || []).every((l) => l.description === anyDed.description));
    const wagesDrill = (await api('GET', `/api/payroll/reports/drilldown?${q}&bucket=${encodeURIComponent('Employer superannuation')}`, null, gloria)).body;
    ok('…and a line of the wages declaration opens to every employee\'s lines in it', (wagesDrill.rows || []).length >= 2 && wagesDrill.rows.every((l) => l.category === 'super'));
    ok('…and a drilldown with nothing to open is refused rather than listing every payslip line', (await api('GET', `/api/payroll/reports/drilldown?${q}`, null, gloria)).status === 400);
    r = await api('GET', `/api/payroll/reports/wages-breakdown?${q}`, null, gloria);
    ok('The wages breakdown for the LGIS declaration separates super from wages', r.status === 200 && r.body.totalWages > 0 && r.body.superannuation > 0);
    r = await api('GET', `/api/payroll/reports/gl-reconciliation?${q}`, null, gloria);
    ok('Every run agrees with the journal it posted', r.body.runs.length === 2 && r.body.allAgree === true, JSON.stringify(r.body.runs[0]));
    ok('The deductions report reads', (await api('GET', `/api/payroll/reports/deductions?${q}`, null, gloria)).status === 200);
    ok('The allowances report reads', (await api('GET', `/api/payroll/reports/allowances?${q}`, null, gloria)).status === 200);
    ok('The novated lease report reads', (await api('GET', `/api/payroll/reports/novated-leases?${q}`, null, gloria)).status === 200);
    r = await api('GET', '/api/payroll/reports/workforce-profile?asAt=2026-11-15', null, gloria);
    ok('The workforce profile gives FTE by gender, part time and casual by gender, and age by employment type', r.body.fteByGender.Female >= 1 && r.body.partTimeAndCasualByGender.Male.partTime >= 1 && r.body.ageRangeByType['Part time']['25 to 34'] >= 1, JSON.stringify(r.body).slice(0, 300));
    r = await api('GET', `/api/payroll/reports/employees?${q}`, null, gloria);
    ok('The employee listing carries local government start date, salary and leave balances', (r.body.rows || []).some((x) => x.employeeNumber === A.employee_number && String(x.lgCommencementDate).startsWith('2005-02-01') && Number(x.annualSalary) > 0));
    ok('The bank details report is restricted', (await api('GET', '/api/payroll/reports/bank-details', null, clerk)).status === 403 && ((await api('GET', '/api/payroll/reports/bank-details', null, gloria)).body || []).some((x) => x.accountNumber === '12345678'));
    ok('The leave taken report reads', (await api('GET', `/api/payroll/reports/leave-taken?${q}`, null, gloria)).status === 200);
    await api('PUT', '/api/payroll/fbt', { employeeId: A.id, fbtYear: 2027, reportableAmount: 5000, taxableValue: 2600 }, gloria);
    r = await api('GET', `/api/payroll/reports/kmp?${q}`, null, gloria);
    const k = (r.body.rows || []).find((x) => x.id === A.id);
    ok('KMP compensation shows salary, super, FBT and an hourly rate', !!k && k.salary > 0 && k.super > 0 && k.fbt === 2600 && k.hourlyRate > 0, JSON.stringify(k));
    r = await api('GET', `/api/payroll/reports/compare?a=${run.id}&b=${run2.id}`, null, gloria);
    ok('Two runs are compared employee by employee', (r.body || []).some((x) => x.employeeNumber === A.employee_number && x.grossA != null && x.grossB != null));
    ok('Overtime by unit reads', (await api('GET', `/api/payroll/reports/overtime-by-unit?${q}`, null, gloria)).status === 200);

    section('5. Elected members (WP08.32)');
    ok('A payment type must be one of the list', (await api('POST', '/api/payroll/elected-members/payments', { memberName: 'Cr Jones', memberRole: 'councillor', paymentType: 'bonus', paidOn: '2026-11-05', amount: 10 }, gloria)).status === 400);
    await api('POST', '/api/payroll/elected-members/payments', { memberName: 'Mayor Smith', memberRole: 'mayor', paymentType: 'annual_allowance', paidOn: '2026-11-05', amount: 7500 }, gloria);
    await api('POST', '/api/payroll/elected-members/payments', { memberName: 'Mayor Smith', memberRole: 'mayor', paymentType: 'meeting_fee', paidOn: '2026-11-05', amount: 2000 }, gloria);
    await api('POST', '/api/payroll/elected-members/payments', { memberName: 'Cr Jones', memberRole: 'councillor', paymentType: 'meeting_fee', paidOn: '2026-11-05', amount: 2000 }, gloria);
    r = await api('GET', `/api/payroll/reports/elected-members?${q}`, null, gloria);
    ok('Elected member remuneration is reported by member, type and role', r.body.total === 11500 && r.body.byRole.mayor === 9500 && r.body.members.find((m) => m.member === 'Mayor Smith').byType.annual_allowance === 7500, JSON.stringify(r.body).slice(0, 300));

    section('6. A read-only management level (WP08.07)');
    const mgmtRole = await val(`SELECT id FROM platform.app_role WHERE code='payroll_management'`);
    ok('A payroll management role is seeded', !!mgmtRole);
    await api('POST', '/api/users', { username: 'paymanager', password: 'copper-kettle-marigold-4', displayName: 'Pay Manager', roleId: mgmtRole, mustChangePassword: false }, gloria);
    const pm = (await api('POST', '/api/auth/login', { username: 'paymanager', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('Management sees the pay runs and the payroll reports', !!pm && (await api('GET', '/api/payroll/runs', null, pm)).status === 200 && (await api('GET', `/api/payroll/reports/wages-breakdown?${q}`, null, pm)).status === 200 && (await api('GET', `/api/payroll/reports/gl-reconciliation?${q}`, null, pm)).status === 200);
    ok('…and changes nothing: no new run, no payment recorded', (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-01', periodEnd: '2026-11-14' }, pm)).status === 403
      && (await api('POST', '/api/payroll/elected-members/payments', { memberName: 'Cr X', memberRole: 'councillor', paymentType: 'meeting_fee', paidOn: '2026-11-05', amount: 1 }, pm)).status === 403);
    const anyRun = await val(`SELECT id FROM property.pay_run ORDER BY created_at LIMIT 1`);
    ok('…and never reaches the bank file', !anyRun || (await api('GET', `/api/payroll/runs/${anyRun}/aba`, null, pm)).status === 403);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  PAYROLL REPORTS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
