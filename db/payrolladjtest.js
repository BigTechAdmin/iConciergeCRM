/* =============================================================================
 * payrolladjtest.js: back pay, the costing correction journal, the month-end
 * wages accrual, costing by classification and blocking incomplete records
 * (migration 0387; M11 WP08.05, WP08.07, WP08.21, WP08.36, WP08.37), the
 * yearly ATO tables (WP08.09), elected member super (WP08.13) and leave
 * requested in My Workspace (WP08.18).
 *
 * Routes this suite names:
 *   POST /api/payroll/back-pay
 *   POST /api/payroll/back-pay/commit
 *   GET  /api/payroll/adjustments
 *   POST /api/payroll/adjustments/:id/cancel
 *   POST /api/payroll/corrections
 *   POST /api/payroll/corrections/post
 *   POST /api/payroll/accrual
 *   POST /api/payroll/accrual/post
 *   GET  /api/payroll/journals
 *   GET  /api/payroll/reports/costing-by-classification
 *   GET  /api/payroll/tax-tables
 *   POST /api/payroll/tax-tables
 *   GET  /api/me/leave
 *   POST /api/me/leave
 *   POST /api/me/leave/:id/withdraw
 *   GET  /api/me/leave/projection
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_payrolladjtest';
const PORT = 4293;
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
  console.log('LGERP payroll back pay, corrections and accruals self-test, building a throwaway test database…');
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
    const role = (await api('POST', '/api/roles', { name: 'Payroll clerk', permissions: ['people.view', 'people.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'pa_clerk', password: 'copper-kettle-marigold-4', displayName: 'Payroll Clerk', roleId: role, mustChangePassword: false }, gloria);
    const clerk = (await api('POST', '/api/auth/login', { username: 'pa_clerk', password: 'copper-kettle-marigold-4' })).body?.token;
    const emps = (await tdb.query(`SELECT id, employee_number FROM property.employee WHERE pay_basis='salary' AND status<>'terminated' AND annual_salary > 0 ORDER BY employee_number LIMIT 2`)).rows;
    const [A, B] = emps;
    const [cc1, cc2] = (await tdb.query(`SELECT code FROM property.gl_cost_centre ORDER BY code LIMIT 2`)).rows.map((x) => x.code);
    ok('Two salaried employees and two cost centres to work with', !!A && !!B && !!cc1 && !!cc2);
    const inside = (await api('GET', '/api/payroll/groups', null, gloria)).body.find((g) => g.code === 'INSIDE').id;
    for (const e of [A, B]) await api('PUT', `/api/payroll/employees/${e.id}/details`, { payGroupId: inside, employmentType: 'full_time', workLocation: 'Civic Centre', costCentreCode: cc1 }, gloria);
    await tdb.query(`UPDATE property.employee SET bank_bsb='062-000', bank_account_number='12345678', start_date=COALESCE(start_date,'2015-01-01') WHERE id = ANY($1::uuid[])`, [[A.id, B.id]]);
    const mkRun = async (ps, pe) => { const run = (await api('POST', '/api/payroll/runs', { periodStart: ps, periodEnd: pe, payGroupId: inside }, gloria)).body; const a = await api('POST', `/api/payroll/runs/${run.id}/approve`, {}, gloria); return { ...run, approve: a }; };
    const run1 = await mkRun('2026-11-02', '2026-11-15');
    const run2 = await mkRun('2026-11-16', '2026-11-29');
    ok('Two runs approve', run1.approve.status < 300 && run2.approve.status < 300, msgOf(run1.approve) + msgOf(run2.approve));
    ok('Each payslip records the cost centre its wages went to', (await val(`SELECT cost_centre_code FROM property.payslip WHERE pay_run_id=$1 AND employee_id=$2`, [run1.id, A.id])) === cc1);

    section('1. Back pay (WP08.05)');
    ok('An increase must be a percentage', (await api('POST', '/api/payroll/back-pay', { employeeIds: [A.id], effectiveFrom: '2026-11-16', increasePct: 0 }, gloria)).status === 400);
    ok('…and must say who it is for', (await api('POST', '/api/payroll/back-pay', { effectiveFrom: '2026-11-16', increasePct: 2 }, gloria)).status === 400);
    const salaryRun2 = Number(await val(`SELECT sum(pl.amount) FROM property.payslip_line pl JOIN property.payslip ps ON ps.id=pl.payslip_id WHERE ps.pay_run_id=$1 AND ps.employee_id=$2 AND pl.category='earning' AND pl.description NOT ILIKE '%allowance%'`, [run2.id, A.id]));
    r = await api('POST', '/api/payroll/back-pay', { employeeIds: [A.id], effectiveFrom: '2026-11-16', increasePct: 2 }, gloria);
    const bp = (r.body.employees || [])[0];
    ok('Back pay is worked out from the approved runs since the date', !!bp && bp.runs.length === 1 && near(bp.amount, salaryRun2 * 0.02), JSON.stringify(r.body).slice(0, 300));
    ok('Only an approver commits back pay', (await api('POST', '/api/payroll/back-pay/commit', { employeeIds: [A.id], effectiveFrom: '2026-11-16', increasePct: 2 }, clerk)).status === 403);
    r = await api('POST', '/api/payroll/back-pay/commit', { employeeIds: [A.id], effectiveFrom: '2026-11-16', increasePct: 2 }, gloria);
    ok('Back pay is held for the next run', r.status === 200 && r.body.committed === true, msgOf(r));
    ok('The same back pay cannot be held twice', (await api('POST', '/api/payroll/back-pay/commit', { employeeIds: [A.id], effectiveFrom: '2026-11-16', increasePct: 2 }, gloria)).status === 400);
    r = await api('GET', '/api/payroll/adjustments?status=pending', null, gloria);
    const adj = (r.body || []).find((x) => x.employeeId === A.id);
    ok('It is listed as waiting', !!adj && near(adj.amount, bp.amount));
    const run3 = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-30', periodEnd: '2026-12-13', payGroupId: inside }, gloria)).body;
    r = await api('GET', `/api/payroll/runs/${run3.id}`, null, gloria);
    const slip = (r.body.payslips || []).find((p) => p.employeeId === A.id);
    ok('The next run pays it as its own line', !!slip && slip.lines.some((l) => /^Back pay from 2026-11-16/.test(l.description) && near(l.amount, bp.amount)), JSON.stringify(slip?.lines?.map((l) => l.description)));
    await api('POST', `/api/payroll/runs/${run3.id}/approve`, {}, gloria);
    r = await api('GET', '/api/payroll/adjustments', null, gloria);
    ok('Once approved it is marked paid, in that run', (r.body || []).some((x) => x.id === adj.id && x.status === 'paid' && x.paidIn === run3.reference));
    ok('Paid back pay cannot be cancelled', (await api('POST', `/api/payroll/adjustments/${adj.id}/cancel`, null, gloria)).status === 400);

    section('2. A correcting journal (WP08.36)');
    r = await api('POST', '/api/payroll/corrections', { employeeId: A.id, from: '2026-11-01', to: '2026-11-30', costCentreCode: cc2 }, gloria);
    const gross12 = Number(await val(`SELECT sum(gross) FROM property.payslip WHERE employee_id=$1 AND pay_run_id = ANY($2::uuid[])`, [A.id, [run1.id, run2.id]]));
    ok('The runs costed elsewhere are found, with their gross', r.body.runs?.length === 2 && near(r.body.gross, gross12), JSON.stringify(r.body).slice(0, 200));
    ok('An unknown cost centre is refused', (await api('POST', '/api/payroll/corrections', { employeeId: A.id, from: '2026-11-01', to: '2026-11-30', costCentreCode: 'NOPE' }, gloria)).status === 400);
    ok('Posting needs a reason', (await api('POST', '/api/payroll/corrections/post', { employeeId: A.id, from: '2026-11-01', to: '2026-11-30', costCentreCode: cc2 }, gloria)).status === 400);
    ok('Only an approver posts it', (await api('POST', '/api/payroll/corrections/post', { employeeId: A.id, from: '2026-11-01', to: '2026-11-30', costCentreCode: cc2, reason: 'x' }, clerk)).status === 403);
    r = await api('POST', '/api/payroll/corrections/post', { employeeId: A.id, from: '2026-11-01', to: '2026-11-30', costCentreCode: cc2, reason: 'Transferred to the depot in October', postDate: '2026-11-30' }, gloria);
    ok('The correcting journal posts', r.status === 200 && !!r.body.journalNumber, msgOf(r));
    const moved = Number(await val(`SELECT COALESCE(sum(e.debit),0) FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_cost_centre c ON c.id=e.cost_centre_id WHERE j.journal_number=$1 AND a.code='5300' AND c.code=$2`, [r.body.journalNumber, cc2]));
    ok('…moving the gross onto the right cost centre', near(moved, gross12), `${moved} vs ${gross12}`);
    ok('…and the payslips now say where they are costed', (await val(`SELECT count(*) FROM property.payslip WHERE employee_id=$1 AND pay_run_id = ANY($2::uuid[]) AND cost_centre_code=$3`, [A.id, [run1.id, run2.id], cc2])) == 2);
    ok('Nothing is left to move a second time', (await api('POST', '/api/payroll/corrections/post', { employeeId: A.id, from: '2026-11-01', to: '2026-11-30', costCentreCode: cc2, reason: 'again' }, gloria)).status === 400);

    section('3. The month-end wages accrual (WP08.07)');
    r = await api('POST', '/api/payroll/accrual', { monthEnd: '2026-11-30' }, gloria);
    const g = (r.body.groups || []).find((x) => x.payGroup === 'Inside staff');
    const run2gross = Number(await val(`SELECT sum(gross) FROM property.payslip WHERE pay_run_id=$1`, [run2.id]));
    ok('One unpaid day after the last run is accrued at its daily gross', !!g && g.unpaidDays === 1 && near(g.gross, run2gross / 14), JSON.stringify(r.body).slice(0, 300));
    r = await api('POST', '/api/payroll/accrual/post', { monthEnd: '2026-11-30' }, gloria);
    ok('The accrual posts with its reversal on the first', r.status === 200 && !!r.body.journalNumber && !!r.body.reversalNumber && r.body.reversesOn === '2026-12-01', msgOf(r));
    const net2530 = Number(await val(`SELECT COALESCE(sum(e.credit - e.debit),0) FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id WHERE a.code='2530' AND j.journal_number = ANY($1::text[])`, [[r.body.journalNumber, r.body.reversalNumber]]));
    ok('…so accrued wages clears to nil after the reversal', near(net2530, 0));
    ok('The same month cannot be accrued twice', (await api('POST', '/api/payroll/accrual/post', { monthEnd: '2026-11-30' }, gloria)).status === 400);
    r = await api('GET', '/api/payroll/journals', null, gloria);
    ok('Corrections and accruals are listed', ['correction', 'accrual', 'accrual_reversal'].every((k) => (r.body || []).some((x) => x.kind === k)));

    section('4. Costing by classification (WP08.37)');
    r = await api('GET', '/api/payroll/reports/costing-by-classification?from=2026-11-01&to=2026-12-31', null, gloria);
    ok('Wages are costed by award and classification', (r.body.rows || []).length >= 1 && near(r.body.totals.cost, r.body.totals.gross + r.body.totals.super) && r.body.rows.every((x) => x.award), JSON.stringify(r.body.rows?.[0]));

    section('5. Incomplete records (WP08.21)');
    await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 65070, blockIncompleteRecords: true }, gloria);
    await tdb.query(`UPDATE property.employee SET work_location=NULL WHERE id=$1`, [B.id]);
    const run4 = (await api('POST', '/api/payroll/runs', { periodStart: '2026-12-14', periodEnd: '2026-12-27', payGroupId: inside }, gloria)).body;
    r = await api('POST', `/api/payroll/runs/${run4.id}/approve`, {}, gloria);
    const bName = await val(`SELECT first_name || ' ' || last_name FROM property.employee WHERE id=$1`, [B.id]);
    ok('With the setting on, a run with an incomplete record is not approved, naming who', r.status === 400 && msgOf(r).includes(bName), msgOf(r));
    await tdb.query(`UPDATE property.employee SET work_location='Depot' WHERE id=$1`, [B.id]);
    r = await api('POST', `/api/payroll/runs/${run4.id}/approve`, {}, gloria);
    ok('…and approves once it is complete', r.status < 300, msgOf(r));

    section('6. The yearly ATO update (WP08.09)');
    const ruleCount = Number(await val(`SELECT count(*) FROM property.award_rule WHERE effective_from=(SELECT max(effective_from) FROM property.award_rule)`));
    const csv = 'Scale,Bracket,Earnings less than,A,B\r\n2,1,361,0,0\r\n2,2,500,0.16,57.8462\r\n2,3,999999,0.3,127.8462\r\n';
    ok('Scale 2 must be in the file', (await api('POST', '/api/payroll/tax-tables', { effectiveFrom: '2027-07-01', csv: 'Scale,Bracket,Earnings less than,A,B\r\n1,1,100,0.1,0\r\n' }, gloria)).status === 400);
    ok('Brackets must rise', (await api('POST', '/api/payroll/tax-tables', { effectiveFrom: '2027-07-01', csv: 'Scale,Bracket,Earnings less than,A,B\r\n2,1,500,0,0\r\n2,2,400,0.1,0\r\n' }, gloria)).status === 400);
    ok('Only an approver loads tax tables', (await api('POST', '/api/payroll/tax-tables', { effectiveFrom: '2027-07-01', csv }, clerk)).status === 403);
    r = await api('POST', '/api/payroll/tax-tables', { effectiveFrom: '2027-07-01', csv, superGuarantee: 0.125 }, gloria);
    ok('The new year\'s coefficients and super rate load', r.status === 200 && r.body.brackets === 3, msgOf(r));
    ok('…listed by the date they apply from', ((await api('GET', '/api/payroll/tax-tables', null, gloria)).body || []).some((x) => x.effectiveFrom === '2027-07-01' && x.brackets === 3));
    ok('The award rules are carried forward as a whole set with the new rate', Number(await val(`SELECT count(*) FROM property.award_rule WHERE effective_from='2027-07-01'`)) >= ruleCount && Number(await val(`SELECT value FROM property.award_rule WHERE effective_from='2027-07-01' AND code='super_guarantee'`)) === 0.125);
    ok('Loading the same year again needs replace', (await api('POST', '/api/payroll/tax-tables', { effectiveFrom: '2027-07-01', csv }, gloria)).status === 400 && (await api('POST', '/api/payroll/tax-tables', { effectiveFrom: '2027-07-01', csv, replace: true }, gloria)).status === 200);

    section('7. Super on elected member payments (WP08.13)');
    await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 65070, electedMemberSuper: true, blockIncompleteRecords: true }, gloria);
    r = await api('POST', '/api/payroll/elected-members/payments', { memberName: 'Cr Lee', memberRole: 'councillor', paymentType: 'meeting_fee', paidOn: '2026-11-20', amount: 1000 }, gloria);
    ok('With the council\'s resolution recorded, super is paid on a meeting fee', r.status < 300 && r.body.superAmount === 120 && !!r.body.superId, JSON.stringify(r.body));
    r = await api('POST', '/api/payroll/elected-members/payments', { memberName: 'Cr Lee', memberRole: 'councillor', paymentType: 'travel', paidOn: '2026-11-20', amount: 80 }, gloria);
    ok('…but not on a travel reimbursement', r.body.superAmount === 0);

    section('8. Leave requested in My Workspace (WP08.18)');
    await api('POST', '/api/users', { username: 'pa_staff', password: 'copper-kettle-marigold-4', displayName: 'Staff Member', roleId: role, mustChangePassword: false }, gloria);
    const staffUser = await val(`SELECT id FROM platform.app_user WHERE username='pa_staff'`);
    await tdb.query(`UPDATE property.employee SET app_user_id=$2 WHERE id=$1`, [B.id, staffUser]);
    const staff = (await api('POST', '/api/auth/login', { username: 'pa_staff', password: 'copper-kettle-marigold-4' })).body?.token;
    r = await api('GET', '/api/me/leave', null, staff);
    ok('Staff see their own balances and leave types', r.body.employeeId === B.id && (r.body.balances || []).length > 0 && (r.body.types || []).some((t) => t.code === 'ANNUAL'));
    const annual = r.body.types.find((t) => t.code === 'ANNUAL').id;
    r = await api('POST', '/api/me/leave', { employeeId: A.id, leaveTypeId: annual, startDate: '2027-01-04', endDate: '2027-01-05', hours: 15.2, reason: 'Holiday', status: 'approved' }, staff);
    ok('A leave request is raised against a balance', r.status < 300 && !!r.body.id, msgOf(r));
    const lr = (await tdb.query(`SELECT employee_id, status FROM property.leave_request WHERE id=$1`, [r.body.id])).rows[0];
    ok('…always for the person signed in, and always as submitted', lr.employee_id === B.id && lr.status === 'submitted', JSON.stringify(lr));
    const other = (await tdb.query(`INSERT INTO property.leave_request (employee_id, leave_type_id, start_date, end_date, hours, status) VALUES ($1,$2,'2027-02-01','2027-02-01',7.6,'submitted') RETURNING id`, [A.id, annual])).rows[0].id;
    ok('Someone else\'s request cannot be withdrawn', (await api('POST', `/api/me/leave/${other}/withdraw`, null, staff)).status === 403);
    ok('Their own undecided request can be withdrawn', (await api('POST', `/api/me/leave/${r.body.id}/withdraw`, null, staff)).status < 300 && (await val(`SELECT status FROM property.leave_request WHERE id=$1`, [r.body.id])) === 'cancelled');
    ok('Hours are needed', (await api('POST', '/api/me/leave', { leaveTypeId: annual, startDate: '2027-01-04', endDate: '2027-01-05' }, staff)).status === 400);
    r = await api('GET', `/api/me/leave/projection?leaveTypeId=${annual}&date=2027-01-04`, null, staff);
    ok('Staff see their own balance projected to the date of the leave they are planning (WF-D6)', r.status === 200 && r.body.projected >= r.body.balanceNow && typeof r.body.projectedIfPendingApproved === 'number', JSON.stringify(r.body).slice(0, 200));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  PAYROLL ADJUSTMENTS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
