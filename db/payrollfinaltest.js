/* =============================================================================
 * payrollfinaltest.js: employment history, the new leave types, super fund
 * details, the maximum contribution base, the SuperStream file, deduction
 * remittances and the final pay calculation (migration 0385; M11).
 *
 * Routes this suite names:
 *   GET  /api/payroll/employees/:id/history
 *   PUT  /api/payroll/employees/:id/super
 *   GET  /api/payroll/settings
 *   PUT  /api/payroll/settings
 *   GET  /api/payroll/runs/:id/superstream.csv
 *   GET  /api/payroll/runs/:id/remittance/:code.csv
 *   POST /api/payroll/employees/:id/final-pay
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_payrollfinaltest';
const PORT = 4291;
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
  console.log('LGERP payroll history, super and final pay self-test, building a throwaway test database…');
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
    await api('POST', '/api/users', { username: 'pf_clerk', password: 'copper-kettle-marigold-4', displayName: 'Payroll Clerk', roleId: role, mustChangePassword: false }, gloria);
    const clerk = (await api('POST', '/api/auth/login', { username: 'pf_clerk', password: 'copper-kettle-marigold-4' })).body?.token;
    const emps = (await tdb.query(`SELECT id, employee_number, annual_salary FROM property.employee WHERE pay_basis='salary' AND status<>'terminated' AND annual_salary > 0 ORDER BY employee_number LIMIT 2`)).rows;
    const [A, B] = emps;
    ok('Two salaried employees to work with', !!A && !!B);

    section('1. Employment history and leave types (WP08.08, WP08.10)');
    const inside = (await api('GET', '/api/payroll/groups', null, gloria)).body.find((g) => g.code === 'INSIDE').id;
    await api('PUT', `/api/payroll/employees/${A.id}/details`, { payGroupId: inside, employmentType: 'full_time', gender: 'female', dateOfBirth: '1980-01-01' }, gloria);
    await api('PUT', `/api/payroll/employees/${B.id}/details`, { payGroupId: inside, employmentType: 'full_time', gender: 'male', dateOfBirth: '1985-01-01' }, gloria);
    await tdb.query(`UPDATE property.employee SET annual_salary = annual_salary + 1000 WHERE id=$1`, [A.id]);
    r = await api('GET', `/api/payroll/employees/${A.id}/history`, null, gloria);
    ok('A change of salary is kept with the old and new figures', (r.body || []).some((h) => h.field === 'annual_salary' && Number(h.toValue) === Number(A.annual_salary) + 1000), JSON.stringify(r.body).slice(0, 300));
    ok('…and so is a change of employment type', (r.body || []).some((h) => h.field === 'employment_type' && h.toValue === 'full_time'));
    const codes = (await tdb.query(`SELECT code FROM property.leave_type`)).rows.map((x) => x.code);
    ok('Jury duty, family and domestic violence, TOIL and RDO leave types exist', ['JURY', 'FDV', 'TOIL', 'RDO'].every((c) => codes.includes(c)));
    ok('Family and domestic violence leave is ten days a year', Number(await val(`SELECT annual_hours FROM property.leave_type WHERE code='FDV'`)) === 76);

    section('2. Settings and super fund details (WP08.13, WP08.15)');
    r = await api('GET', '/api/payroll/settings', null, gloria);
    ok('The quarterly maximum contribution base defaults to the 2025-26 figure', r.body.superMaxBaseQuarter === 65070, JSON.stringify(r.body));
    ok('Only an approver can change payroll settings', (await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 1 }, clerk)).status === 403);
    ok('The base must be an amount', (await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 'x' }, gloria)).status === 400);
    ok('A fund ABN must be eleven digits', (await api('PUT', `/api/payroll/employees/${A.id}/super`, { superFundAbn: '123' }, gloria)).status === 400);
    ok('An extra employer contribution over 20 per cent is refused', (await api('PUT', `/api/payroll/employees/${A.id}/super`, { employerSuperExtraPct: 30 }, gloria)).status === 400);
    r = await api('PUT', `/api/payroll/employees/${A.id}/super`, { superFundName: 'Active Super', superFundAbn: '50 127 151 345', superFundUsi: 'LGS0001AU', superMemberNumber: 'M1001', employerSuperExtraPct: 3 }, gloria);
    ok('Super fund details and an extra employer contribution are saved', r.status < 300, msgOf(r));

    section('3. The extra contribution and the maximum base in a run (WP08.13)');
    const run = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-02', periodEnd: '2026-11-15', payGroupId: inside }, gloria)).body;
    r = await api('GET', `/api/payroll/runs/${run.id}`, null, gloria);
    const sa = (r.body.payslips || []).find((p) => p.employeeId === A.id), sb = (r.body.payslips || []).find((p) => p.employeeId === B.id);
    ok('Both employees are in the run', !!sa && !!sb, msgOf(r));
    const ratioA = Number(sa.superAmount) / Number(sa.gross), ratioB = Number(sb.superAmount) / Number(sb.gross);
    ok('The employee with an extra 3 per cent gets it on top of the guarantee', Math.abs(ratioA - ratioB - 0.03) < 0.002, `A ${ratioA.toFixed(4)} B ${ratioB.toFixed(4)}`);
    await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 1000, superMaxBaseYear: '2025-26' }, gloria);
    const run2 = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-02', periodEnd: '2026-11-15', payGroupId: inside }, gloria)).body;
    r = await api('GET', `/api/payroll/runs/${run2.id}`, null, gloria);
    const cb = (r.body.payslips || []).find((p) => p.employeeId === B.id);
    ok('Super stops at the maximum contribution base', !!cb && Number(cb.superAmount) < Number(sb.superAmount) && Number(cb.superAmount) <= 1000 * 0.12 + 0.01, `${cb && cb.superAmount} vs ${sb.superAmount}`);
    await api('DELETE', `/api/payroll/runs/${run2.id}`, null, gloria);
    await tdb.query(`DELETE FROM property.pay_run WHERE id=$1 AND status='draft'`, [run2.id]).catch(() => {});
    await api('PUT', '/api/payroll/settings', { superMaxBaseQuarter: 65070, superMaxBaseYear: '2025-26' }, gloria);

    section('4. The SuperStream file and remittances (WP08.15)');
    ok('A draft run has no SuperStream file', (await getText(`/api/payroll/runs/${run.id}/superstream.csv`)).status === 400);
    const unionId = await val(`SELECT id FROM property.payroll_deduction_type WHERE code='UNION'`);
    await tdb.query(`INSERT INTO property.employee_deduction (employee_id, deduction_type_id, amount_per_pay, start_date, reference) VALUES ($1,$2,25,'2026-01-01','USU-778')`, [A.id, unionId]);
    await tdb.query(`DELETE FROM property.pay_run WHERE id=$1`, [run.id]).catch(() => {});
    const run3 = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-02', periodEnd: '2026-11-15', payGroupId: inside }, gloria)).body;
    r = await api('POST', `/api/payroll/runs/${run3.id}/approve`, {}, gloria);
    ok('The run approves', r.status < 300, msgOf(r));
    let f = await getText(`/api/payroll/runs/${run3.id}/superstream.csv`);
    ok('An employee with no fund USI holds the file back, by name', f.status === 400 && /USI/.test(f.text), f.text.slice(0, 200));
    await api('PUT', `/api/payroll/employees/${B.id}/super`, { superFundName: 'Active Super', superFundUsi: 'LGS0001AU', superMemberNumber: 'M1002' }, gloria);
    f = await getText(`/api/payroll/runs/${run3.id}/superstream.csv`);
    ok('The SuperStream file lists each member with fund USI and member number', f.status === 200 && f.text.includes('LGS0001AU') && f.text.includes('M1001') && f.text.includes('M1002'), f.text.slice(0, 300));
    ok('…and the fund ABN without spaces', f.text.includes('50127151345'));
    ok('Only an approver downloads it', (await api('GET', `/api/payroll/runs/${run3.id}/superstream.csv`, null, clerk)).status === 403);
    f = await getText(`/api/payroll/runs/${run3.id}/remittance/UNION.csv`);
    ok('The union remittance lists the member, reference and amount', f.status === 200 && f.text.includes('USU-778') && f.text.includes('25.00'), f.text.slice(0, 300));
    ok('An unknown deduction type has no remittance', (await getText(`/api/payroll/runs/${run3.id}/remittance/NOPE.csv`)).status === 404);

    section('5. Final pay (WP08.14)');
    const al = await val(`SELECT id FROM property.leave_type WHERE code='ANNUAL'`), lsl = await val(`SELECT id FROM property.leave_type WHERE code='LSL'`);
    await tdb.query(`INSERT INTO property.leave_balance (employee_id, leave_type_id, balance_hours) VALUES ($1,$2,76),($1,$3,100) ON CONFLICT (employee_id, leave_type_id) DO UPDATE SET balance_hours=EXCLUDED.balance_hours`, [B.id, al, lsl]);
    await tdb.query(`UPDATE property.employee SET start_date='2014-07-01', lg_commencement_date='2014-07-01' WHERE id=$1`, [B.id]);
    ok('A reason is needed', (await api('POST', `/api/payroll/employees/${B.id}/final-pay`, { terminationDate: '2026-11-30' }, gloria)).status === 400);
    ok('Only an approver calculates final pay', (await api('POST', `/api/payroll/employees/${B.id}/final-pay`, { reason: 'resignation', terminationDate: '2026-11-30' }, clerk)).status === 403);
    r = await api('POST', `/api/payroll/employees/${B.id}/final-pay`, { reason: 'resignation', terminationDate: '2026-11-30', hourlyRate: 50 }, gloria);
    const item = (b, n) => (b.items || []).find((i) => i.item.startsWith(n));
    ok('A resignation pays annual leave with 17.5 per cent loading', r.status === 200 && item(r.body, 'Annual leave').amount === 3800 && item(r.body, 'Annual leave loading').amount === 665, JSON.stringify(r.body.items));
    ok('…and long service leave after ten years', r.body.lslEligible === true && item(r.body, 'Long service leave').amount === 5000);
    ok('…with no redundancy', !item(r.body, 'Redundancy'));
    r = await api('POST', `/api/payroll/employees/${B.id}/final-pay`, { reason: 'redundancy', terminationDate: '2026-11-30', hourlyRate: 50, noticeInLieuWeeks: 4 }, gloria);
    ok('Twelve years of service gives twelve weeks redundancy under the NES scale', r.body.redundancyWeeks === 12, String(r.body.redundancyWeeks));
    const red = (item(r.body, 'Redundancy, tax-free')?.amount || 0) + (item(r.body, 'Redundancy above')?.amount || 0);
    ok('The redundancy is twelve weeks of ordinary pay, split at the tax-free limit', near(red, 12 * 38 * 50) && near(item(r.body, 'Redundancy, tax-free').amount, Math.min(red, r.body.taxFreeLimit)), JSON.stringify(r.body.items));
    ok('Pay in lieu of notice is part of the employment termination payment', item(r.body, 'Pay in lieu').amount === 7600 && r.body.etp >= 7600);
    ok('Unused leave on redundancy is taxed as lump sum A', /lump sum A/.test(item(r.body, 'Annual leave').tax));
    ok('The calculation is kept', Number(await val(`SELECT count(*) FROM property.final_pay WHERE employee_id=$1`, [B.id])) === 2);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  PAYROLL FINAL PAY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
