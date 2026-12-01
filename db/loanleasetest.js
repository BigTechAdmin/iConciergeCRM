/* =============================================================================
 * loanleasetest.js: loan repayments through AP, the period report for loans
 * and AASB 16 lease liabilities, proposed loans and interest allocation, and
 * investment maturity alerts (migration 0372; M07 WP02.11, .12, .21, .22, .23).
 *
 * Routes this suite names:
 *   POST /api/borrowings
 *   POST /api/borrowings/raise-bills
 *   GET  /api/borrowings/period-report
 *   GET  /api/borrowings/interest-allocation
 *   GET  /api/borrowings/debt-service-model
 *   POST /api/borrowings/:id/drawdown
 *   PUT  /api/borrowings/:id/allocations
 *   GET  /api/borrowings/leases
 *   GET  /api/borrowings/leases/:id
 *   POST /api/borrowings/leases
 *   POST /api/borrowings/leases/payments/:pid/pay
 *   GET  /api/investments/maturing
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_loanleasetest';
const PORT = 4281;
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
  console.log('LGERP loans and leases self-test, building a throwaway test database…');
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
    const addM = (d, m) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + m); return x.toISOString().slice(0, 10); };
    const lender = (await api('POST', '/api/ap/creditors', { name: 'WA Treasury Corporation', abn: '13008421761', bankBsb: '036000', bankAccount: '99887766', bankAccountName: 'WATC' }, gloria)).body.id;
    const glBal = async (code) => Number(await val(`SELECT COALESCE(sum(e.credit - e.debit),0) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' WHERE a.code=$1`, [code]));

    section('1. A loan repaid through accounts payable');
    const draw = '2026-07-01';
    r = await api('POST', '/api/borrowings', { lender: 'WA Treasury Corporation', principal: 400000, interestRate: 5, drawdownDate: draw, termMonths: 120, repaymentFrequency: 'quarterly', creditorId: lender,
      allocations: [{ businessUnit: 'Aquatic centre', percent: 70 }, { businessUnit: 'Library', percent: 20 }] }, gloria);
    ok('Interest shares that do not add to 100 are refused', r.status === 400 && /add to 90/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/borrowings', { lender: 'WA Treasury Corporation', principal: 400000, interestRate: 5, drawdownDate: draw, termMonths: 120, repaymentFrequency: 'quarterly', creditorId: lender,
      allocations: [{ businessUnit: 'Aquatic centre', percent: 70 }, { businessUnit: 'Library', percent: 30 }] }, gloria);
    ok('A $400,000 loan with its lender as a creditor is set up', r.status < 300 && !!r.body.id, msgOf(r));
    const L = r.body.id;
    const first = (await tdb.query(`SELECT id, principal, interest, total FROM property.borrowing_repayment WHERE borrowing_id=$1 AND seq=1`, [L])).rows[0];
    r = await api('POST', '/api/borrowings/raise-bills', { asAt: addM(draw, 4) }, gloria);
    ok('The first repayment due is raised as an AP bill to the lender', r.status === 200 && r.body.loanBills === 1, JSON.stringify(r.body));
    const bill = (await tdb.query(`SELECT id, total, gst FROM property.ap_invoice WHERE bill_number=$1`, [r.body.bills[0]])).rows[0];
    ok('…for the principal and interest, with no GST', near(bill.total, first.total) && near(bill.gst, 0));
    r = await api('POST', '/api/borrowings/raise-bills', { asAt: addM(draw, 4) }, gloria);
    ok('Raising again does not bill it twice', r.body.loanBills === 0);
    r = await api('POST', `/api/borrowings/repayments/${first.id}/pay`, {}, gloria);
    ok('A billed repayment cannot also be paid by hand', r.status === 400 && /AP bill/.test(msgOf(r)));
    r = await api('POST', '/api/ap/payments', { creditorId: lender, amount: Number(bill.total), allocations: [{ invoiceId: bill.id, amount: Number(bill.total) }], date: addM(draw, 3) }, gloria);
    ok('The bill is paid in accounts payable', r.status < 300, msgOf(r));
    ok('…and the repayment is recorded as paid by itself', (await val(`SELECT is_paid FROM property.borrowing_repayment WHERE id=$1`, [first.id])) === true);

    section('2. The period report');
    await tdb.query(`UPDATE property.borrowing_repayment SET paid_date=$2 WHERE id=$1`, [first.id, addM(draw, 3)]);
    r = await api('GET', `/api/borrowings/period-report?from=${draw}&to=${addM(draw, 6)}`, null, gloria);
    const row = r.body.loans.find((x) => x.party === 'WA Treasury Corporation');
    ok('Drawn in the period: opening nil, $400,000 drawn, the first repayment paid, closing what is left', row && near(row.opening, 0) && near(row.drawn, 400000) && near(row.principalPaid, first.principal) && near(row.interestPaid, first.interest) && near(row.closing, 400000 - Number(first.principal)), JSON.stringify(row));
    r = await api('GET', `/api/borrowings/period-report?from=${addM(draw, 6)}&to=${addM(draw, 9)}`, null, gloria);
    const row2 = r.body.loans.find((x) => x.party === 'WA Treasury Corporation');
    ok('The next period opens where the last one closed', near(row2.opening, 400000 - Number(first.principal)) && near(row2.drawn, 0));

    section('3. Proposed loans and interest allocation');
    r = await api('POST', '/api/borrowings', { lender: 'WA Treasury Corporation', principal: 1000000, interestRate: 4.5, drawdownDate: '2027-07-01', termMonths: 240, repaymentFrequency: 'annual', proposed: true }, gloria);
    const P = r.body.id;
    ok('A proposed loan posts nothing', r.status < 300 && r.body.drawdownJournalId === null && (await val(`SELECT status FROM property.borrowing WHERE id=$1`, [P])) === 'proposed');
    r = await api('GET', '/api/borrowings/debt-service-model?years=5', null, gloria);
    ok('The debt service model shows the existing loan and the proposed one apart, by financial year', r.status === 200 && r.body.length === 5 && r.body.some((y) => y.existingPrincipal > 0) && r.body.some((y) => y.proposedInterest > 0), JSON.stringify(r.body.slice(0, 3)));
    r = await api('POST', `/api/borrowings/${P}/drawdown`, {}, gloria);
    ok('Drawn down, it becomes active with its journal', r.status === 200 && r.body.status === 'active' && !!r.body.journalId);
    r = await api('GET', `/api/borrowings/interest-allocation?from=${draw}&to=${addM(draw, 12)}`, null, gloria);
    const aq = r.body.byUnit.find((x) => x.businessUnit === 'Aquatic centre'), lib = r.body.byUnit.find((x) => x.businessUnit === 'Library');
    ok('The loan\'s interest is shared 70 and 30', aq && lib && near(aq.interest / (aq.interest + lib.interest), 0.7), JSON.stringify(r.body.byUnit));
    r = await api('PUT', `/api/borrowings/${L}/allocations`, { allocations: [{ businessUnit: 'Aquatic centre', percent: 100 }] }, gloria);
    ok('The shares can be changed', r.status < 300);

    section('4. An AASB 16 lease liability');
    const lessor = (await api('POST', '/api/ap/creditors', { name: 'Fleet Leasing Pty Ltd', abn: '13008421761', bankBsb: '062000', bankAccount: '11223344', bankAccountName: 'Fleet' }, gloria)).body.id;
    const rou0 = -(await glBal('1700')), ll0 = await glBal('2650');
    r = await api('POST', '/api/borrowings/leases', { lessor: 'Fleet Leasing Pty Ltd', description: 'Grader lease', commencementDate: '2026-07-01', termMonths: 36, paymentAmount: 3000, paymentFrequency: 'monthly', discountRate: 6, creditorId: lessor }, gloria);
    const i = 0.06 / 12, pv = Math.round(3000 * (1 - Math.pow(1 + i, -36)) / i * 100) / 100;
    ok('The liability is the present value of the payments', r.status === 200 && near(r.body.initialLiability, pv) && r.body.payments === 36, `${r.body.initialLiability} vs ${pv}`);
    const LS = r.body.id;
    ok('…recognised: right-of-use asset debited and lease liability credited', near(-(await glBal('1700')) - rou0, pv) && near((await glBal('2650')) - ll0, pv));
    r = await api('GET', `/api/borrowings/leases/${LS}`, null, gloria);
    const s1 = r.body.schedule[0];
    ok('Each payment is the lease payment, split into principal and interest', near(s1.total, 3000) && near(s1.interest, Math.round(pv * i * 100) / 100));
    ok('…and the schedule clears the liability', near(r.body.schedule[35].closingBalance, 0));
    r = await api('POST', `/api/borrowings/leases/payments/${s1.id}/pay`, { date: '2026-08-01' }, gloria);
    ok('A payment made directly posts principal, interest and the bank', r.status === 200 && near((await glBal('2650')) - ll0, pv - Number(s1.principal)));
    r = await api('POST', '/api/borrowings/raise-bills', { asAt: '2026-09-02' }, gloria);
    ok('The next lease payment due is raised as a bill to the lessor', r.status === 200 && r.body.leaseBills === 1, JSON.stringify(r.body));
    r = await api('GET', '/api/borrowings/leases', null, gloria);
    ok('The lease register shows what is outstanding', r.body.some((x) => x.id === LS && near(x.outstanding, pv - Number(s1.principal))));
    r = await api('GET', `/api/borrowings/period-report?from=2026-07-01&to=2026-12-31`, null, gloria);
    const lr = r.body.leases.find((x) => x.party === 'Fleet Leasing Pty Ltd');
    ok('The period report has the lease: recognised, principal and interest paid, closing balance', lr && near(lr.drawn, pv) && near(lr.principalPaid, s1.principal) && near(lr.interestPaid, s1.interest) && near(lr.closing, pv - Number(s1.principal)), JSON.stringify(lr));

    section('5. Investment maturity');
    const soon = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    await tdb.query(`INSERT INTO property.investment (reference, institution, principal, interest_rate, purchase_date, maturity_date) VALUES ('TD-SOON','Bank of Perth',500000,4.8,current_date - 180,$1)`, [soon]);
    r = await api('GET', '/api/investments/maturing?days=10', null, gloria);
    ok('An investment due for redemption in five days is listed', r.status === 200 && r.body.due.some((x) => x.reference === 'TD-SOON'));
    r = await api('GET', '/api/reminders', null, gloria);
    ok('…and finance staff are reminded of it by the daily reminders', r.status === 200 && JSON.stringify(r.body).includes('investment.maturing'));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  LOANS AND LEASES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
