/* =============================================================================
 * drilltest.js: drill-down from a summary figure to the transactions behind
 * it, across modules and date ranges (WP18.01, WP18.06).
 *
 * The point of a drill-down is that the rows add up to the figure. So every
 * measure here is checked against the figure its own module reports (the
 * Financials, debtors, creditors, assets, procurement and job costing
 * summaries) or, where a module has no summary route, against the table.
 * Then the date range, paging, the CSV, permissions and module switches.
 *
 * Routes this suite names:
 *   GET /api/drill
 *   GET /api/drill/:measure
 *   GET /api/drill/:measure/csv
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_DB = 'lgerp_drilltest';
const PORT = 4186;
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
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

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
  console.log('LGERP drill-down self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' },
      stdio: process.env.DRILL_API_LOG ? ['ignore', fs.openSync(process.env.DRILL_API_LOG, 'w'), fs.openSync(process.env.DRILL_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const D = (m, q = {}, tok = gloria) => api('GET', `/api/drill/${m}?${new URLSearchParams(q).toString()}`, null, tok);

    /* ---- Data in every module, so no figure is trivially zero ---------- */
    section('0. Transactions in every module');
    const cr = await one(`INSERT INTO property.ap_creditor (creditor_number, name) VALUES ('DRL-C1','Drill Supplies Pty Ltd') RETURNING id`);
    await tdb.query(`INSERT INTO property.ap_invoice (bill_number, creditor_id, invoice_date, due_date, total, balance)
      VALUES ('DRL-B1',$1,current_date-40,current_date-10,1100,1100), ('DRL-B2',$1,current_date-5,current_date+25,550.50,550.50),
             ('DRL-B3',$1,current_date-60,current_date-30,300,0)`, [cr.id]);
    const dr = await one(`INSERT INTO property.ar_debtor (debtor_number, name) VALUES ('DRL-D1','=HYPERLINK("http://x")') RETURNING id`);
    await tdb.query(`INSERT INTO property.ar_invoice (invoice_number, debtor_id, invoice_date, due_date, total, balance)
      VALUES ('DRL-I1',$1,current_date-50,current_date-20,220,220), ('DRL-I2',$1,current_date-3,current_date+27,99.95,99.95)`, [dr.id]);
    const em = await one(`INSERT INTO property.employee (employee_number, first_name, last_name) VALUES ('DRL-E1','Pat','Drill') RETURNING id`);
    const run1 = await one(`INSERT INTO property.pay_run (reference, period_start, period_end, status, payment_date) VALUES ('DRL-PR1', current_date-20, current_date-7, 'paid', current_date-6) RETURNING id`);
    const run2 = await one(`INSERT INTO property.pay_run (reference, period_start, period_end, status) VALUES ('DRL-PR2', current_date-6, current_date+7, 'draft') RETURNING id`);
    await tdb.query(`INSERT INTO property.payslip (pay_run_id, employee_id, gross, deductions, super_amount, net) VALUES ($1,$3,3000,700,345,2300), ($2,$3,9999,0,0,9999)`, [run1.id, run2.id, em.id]);
    const ra = await one(`SELECT id FROM property.rate_assessment WHERE is_active ORDER BY assessment_number LIMIT 1`);
    if (ra) {
      await tdb.query(`INSERT INTO property.assessment_transaction (assessment_id, txn_type, amount, effective_date, reference)
        VALUES ($1,'payment',-450,current_date-15,'DRL-R1'), ($1,'interest',12.34,current_date-400,'DRL-R2')`, [ra.id]);
      await tdb.query(`UPDATE property.rate_assessment SET balance=1234.56 WHERE id=$1`, [ra.id]);
    }
    ok('Supplier bills, debtor invoices, a pay run and rates transactions are in place', !!cr && !!dr && !!run1 && !!ra);

    /* ---- Every figure reconciles to its own module --------------------- */
    section('1. The rows add up to the figure each module reports');
    const fin = (await api('GET', '/api/finance/summary', null, gloria)).body;
    let r = await D('finance.result');
    ok('Operating result drills to income and expense lines that add up to it', r.status === 200 && near(r.body.total, fin.netResult), `${r.body?.total} vs ${fin?.netResult} ${msgOf(r)}`);
    r = await D('finance.income');
    ok('Income for the year adds up', near(r.body?.total, fin.totalIncome), `${r.body?.total} vs ${fin.totalIncome}`);
    r = await D('finance.expenses');
    ok('Expenses for the year add up', near(r.body?.total, fin.totalExpenses), `${r.body?.total} vs ${fin.totalExpenses}`);
    r = await D('finance.balance', { type: 'asset' });
    ok('Total assets drills to ledger lines that add up to the balance sheet', near(r.body?.total, fin.totalAssets) && r.body?.label === 'Total assets', `${r.body?.total} vs ${fin.totalAssets}`);
    r = await D('finance.balance', { type: 'liability' });
    ok('Total liabilities adds up', near(r.body?.total, fin.totalLiabilities), `${r.body?.total} vs ${fin.totalLiabilities}`);
    r = await D('finance.journals');
    ok('The journal count is the number of posted journals', r.body?.total === fin.journals && r.body?.kind === 'count', `${r.body?.total} vs ${fin.journals}`);
    ok('Each ledger line carries its date, journal, account, debit and credit', r.status === 200 && (await D('finance.income')).body?.columns?.map((c) => c.key).join(',') === 'date,journal,account,source,narration,debit,credit');

    const ar = (await api('GET', '/api/ar/summary', null, gloria)).body;
    r = await D('ar.open', { overdue: '1' });
    ok('Overdue debtors drill to the overdue invoices', near(r.body?.total, ar.overdueAmount) && r.body?.count === ar.overdueInvoices && r.body?.label === 'Overdue debtor invoices', `${r.body?.total} vs ${ar.overdueAmount}`);
    r = await D('ar.open');
    ok('Total owed by debtors drills to every open invoice', near(r.body?.total, await val(`SELECT COALESCE(sum(balance),0) FROM property.ar_invoice WHERE balance>0.005 AND status<>'cancelled'`)));
    r = await D('gl.account', { code: '1210' });
    ok('The debtors control figure drills to its ledger lines', near(r.body?.total, ar.controlBalance), `${r.body?.total} vs ${ar.controlBalance}`);

    const ap = (await api('GET', '/api/ap/summary', null, gloria)).body;
    r = await D('ap.open', { due: '1' });
    ok('Supplier bills due now drill to the bills, and add up', near(r.body?.total, ap.dueAmount) && r.body?.count === ap.dueBills && near(ap.dueAmount, 1100), `${r.body?.total} vs ${ap.dueAmount}`);
    r = await D('ap.open');
    ok('Unpaid bills leave out the one already paid', near(r.body?.total, 1650.5) && r.body.rows.every((x) => x.bill !== 'DRL-B3'), `${r.body?.total}`);
    r = await D('gl.account', { code: '2100' });
    ok('The creditors control figure drills to its ledger lines (credit normal, so the opposite sign)', near(-r.body?.total, ap.controlBalance), `${r.body?.total} vs ${ap.controlBalance}`);

    const as = (await api('GET', '/api/assets/summary', null, gloria)).body;
    r = await D('assets.carrying');
    ok('Carrying amount drills to the assets that make it up', near(r.body?.total, as.carrying) && r.body?.count === as.assets, `${r.body?.total} vs ${as.carrying}`);
    r = await D('assets.carrying', { show: 'cost' });
    ok('Gross cost adds up', near(r.body?.total, as.grossCost) && r.body?.label === 'Assets at gross cost');
    r = await D('assets.carrying', { show: 'accumulated' });
    ok('Accumulated depreciation adds up', near(r.body?.total, as.accumulatedDepreciation));

    const pd = (await api('GET', '/api/procurement/dashboard', null, gloria)).body;
    r = await D('procurement.committed');
    ok('Total committed drills to the open commitments on purchase orders', near(r.body?.total, pd.totalCommitted), `${r.body?.total} vs ${pd.totalCommitted}`);
    r = await D('procurement.open');
    ok('Open purchase orders count the orders listed', r.body?.total === pd.openPurchaseOrders);

    const jd = (await api('GET', '/api/jobs/dashboard', null, gloria)).body;
    r = await D('jobs.cost', { year: 'current' });
    ok('Spent on jobs this year drills to the ledger lines charged to jobs', near(r.body?.total, jd.yearToDate), `${r.body?.total} vs ${jd.yearToDate}`);
    r = await D('jobs.committed');
    ok('Committed to jobs adds up', near(r.body?.total, jd.committed), `${r.body?.total} vs ${jd.committed}`);

    r = await D('payroll.gross');
    ok('Gross pay counts paid and approved runs only, never a draft', near(r.body?.total, 3000) && r.body?.count === 1, `${r.body?.total}`);
    ok('A payslip row shows the employee, gross, deductions, super and net', r.body?.rows?.[0]?.employee === 'DRL-E1 Pat Drill' && near(r.body.rows[0].net, 2300));

    r = await D('rates.arrears');
    ok('Rates arrears drill to the assessments in arrears', near(r.body?.total, await val(`SELECT COALESCE(sum(balance),0) FROM property.rate_assessment WHERE is_active AND balance>0.005`)) && r.body?.count >= 1);
    r = await D('rates.transactions', { type: 'payment' });
    ok('Rates transactions filter by type', r.body?.rows?.every((x) => x.type === 'payment') && r.body.rows.some((x) => x.reference === 'DRL-R1'));

    r = await D('requests.open');
    const openSr = Number(await val(`SELECT count(*) FROM property.service_request sr JOIN property.sr_status st ON st.id=sr.status_id WHERE NOT sr.is_draft AND sr.deleted_at IS NULL AND st.is_open`));
    ok('Open service requests count every open request', r.body?.total === openSr, `${r.body?.total} vs ${openSr}`);
    ok('A request row never carries the customer or what they wrote', r.body?.rows?.length > 0 && r.body.rows.every((x) => !('customer' in x) && !('description' in x) && !('customer_id' in x)));

    /* ---- Date ranges ----------------------------------------------------- */
    section('2. Any date range');
    const from = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), to = new Date().toISOString().slice(0, 10);
    r = await D('rates.transactions', { from, to });
    ok('A From and To keep only the rows in range', r.body?.rows?.some((x) => x.reference === 'DRL-R1') && !r.body.rows.some((x) => x.reference === 'DRL-R2') && r.body.from === from && r.body.to === to);
    r = await D('rates.transactions');
    ok('With no dates, every row is there', r.body?.rows?.some((x) => x.reference === 'DRL-R2'));
    r = await D('ar.open', { from, to });
    ok('Debtor invoices filter by their date', r.body?.rows?.length === 1 && r.body.rows[0].invoice === 'DRL-I2', JSON.stringify(r.body?.rows?.map((x) => x.invoice)));
    r = await D('finance.journals', { from: '2000-01-01', to: '2000-12-31' });
    ok('A range with nothing in it answers zero, not an error', r.status === 200 && r.body.total === 0 && r.body.rows.length === 0);
    r = await D('payroll.gross', { from: to, to });
    ok('Pay is dated by the day it was paid', r.body?.count === 0);
    r = await D('finance.journals', { from: '31/10/2026' });
    ok('A date not written YYYY-MM-DD is refused, with the format named', r.status === 400 && /YYYY-MM-DD/.test(msgOf(r)));

    /* ---- Paging ------------------------------------------------------------ */
    section('3. Paging');
    await tdb.query(`INSERT INTO property.ar_invoice (invoice_number, debtor_id, invoice_date, due_date, total, balance)
      SELECT 'DRL-P' || lpad(g::text, 4, '0'), $1, current_date-1, current_date+30, 1, 1 FROM generate_series(1, 520) g`, [dr.id]);
    r = await D('ar.open');
    ok('A figure behind more than 500 rows comes a page at a time, with the full total', r.body?.rows?.length === 500 && r.body.pages === 2 && r.body.count >= 522 && near(r.body.total, await val(`SELECT sum(balance) FROM property.ar_invoice WHERE balance>0.005 AND status<>'cancelled'`)));
    const p2 = await D('ar.open', { page: '1' });
    ok('The second page holds the rest', p2.body?.rows?.length === r.body.count - 500 && p2.body.page === 1);

    /* ---- CSV ------------------------------------------------------------- */
    section('4. Every row as CSV');
    const csvRes = await fetch(`${BASE}/api/drill/ar.open/csv?overdue=1`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    const csvBytes = Buffer.from(await csvRes.arrayBuffer());
    const csv = csvBytes.toString('utf8');
    const lines = csv.replace(/^﻿/, '').trim().split(/\r\n/);
    ok('The CSV downloads as a file named for the figure', csvRes.status === 200 && /text\/csv/.test(csvRes.headers.get('content-type') || '') && /ar-open\.csv/.test(csvRes.headers.get('content-disposition') || ''));
    ok('It holds a header row and one line per row behind the figure', lines[0] === 'Invoice,Debtor,Dated,Due,Total,Outstanding' && lines.length - 1 === ar.overdueInvoices, `${lines.length - 1} vs ${ar.overdueInvoices}`);
    ok('A name that starts like a formula cannot run in a spreadsheet', csv.includes(`"DRL-D1 =HYPERLINK(""http://x"")"`) && !/,=HYPERLINK/.test(csv));
    ok('It opens in Excel with its accents intact (a byte order mark)', csvBytes[0] === 0xEF && csvBytes[1] === 0xBB && csvBytes[2] === 0xBF);

    /* ---- Permissions and module switches -------------------------------- */
    section('5. Who may drill what');
    r = await api('GET', '/api/drill', null, gloria);
    ok('The catalogue lists every figure, with its module, for an administrator', r.status === 200 && r.body.length >= 20 && r.body.some((f) => f.key === 'finance.balance' && f.params.type === 'liability') && r.body.every((f) => f.key !== 'gl.account') && r.body.every((f) => typeof f.module === 'string'));
    const role = (await api('POST', '/api/roles', { name: 'Drill payroll officer', permissions: ['people.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'drl_pay', password: 'copper-kettle-marigold-4', displayName: 'Drill Pay', roleId: role, mustChangePassword: false }, gloria);
    const pay = (await api('POST', '/api/auth/login', { username: 'drl_pay', password: 'copper-kettle-marigold-4' })).body?.token;
    r = await api('GET', '/api/drill', null, pay);
    ok('An officer sees only the figures their role opens', r.status === 200 && r.body.length === 1 && r.body[0].key === 'payroll.gross', JSON.stringify(r.body?.map((x) => x.key)));
    r = await D('payroll.gross', {}, pay);
    ok('and can drill those', r.status === 200);
    r = await D('ar.open', {}, pay);
    ok('but not a debtors figure', r.status === 403);
    r = await fetch(`${BASE}/api/drill/finance.result/csv`, { headers: { ...H, Authorization: 'Bearer ' + pay } });
    ok('nor its CSV', r.status === 403);
    r = await D('finance.result', {}, null);
    ok('Nobody signed out can drill anything', r.status === 401);
    r = await D('nothing.here');
    ok('A figure that does not exist is not found', r.status === 404);
    r = await D('gl.account');
    ok('An account drill needs the account named', r.status === 400);
    r = await D('finance.balance', { type: 'income' });
    ok('A balance sheet drill needs asset, liability or equity', r.status === 400);
    r = await D('ar.open', { overdue: "1' OR 1=1 --" });
    ok('A parameter is a value, never SQL', r.status === 200 && r.body.label === 'Open debtor invoices');
    r = await D('rates.transactions', { type: "payment' OR '1'='1" });
    ok('A typed parameter cannot widen the rows', r.status === 200 && r.body.count === 0);
    r = await api('PATCH', '/api/config/modules', { staff: { procurement: false }, resident: {} }, gloria);
    ok('An administrator switches Procurement off', r.status < 300, msgOf(r));
    r = await D('procurement.open');
    ok('A figure in a module that is switched off cannot be drilled', r.status === 403 && /switched off/.test(msgOf(r)));
    r = await api('GET', '/api/drill', null, gloria);
    ok('and leaves the catalogue', r.body.every((f) => !f.key.startsWith('procurement.')));
    await api('PATCH', '/api/config/modules', { staff: {}, resident: {}, placement: {} }, gloria);
    r = await D('procurement.open');
    ok('Switched back on, it drills again', r.status === 200);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  DRILL-DOWN RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
