/* =============================================================================
 * LGERP general-purpose financial statements (GPFS) self-test.
 *
 * Builds a throwaway database, posts a known set of in-year transactions, then
 * proves the statutory annual statements are correct and reconcile to the GL:
 *   • Income Statement — income − expenses = the net result we posted;
 *   • Statement of Financial Position — assets = liabilities + equity;
 *   • Statement of Cash Flows (direct method) — operating + investing + financing
 *     equals the movement in cash & cash equivalents, and each activity lands in
 *     the right classification;
 *   • Statement of Changes in Equity — opening + result + revaluation + transfers
 *     = closing, and closing equity ties to the balance sheet;
 *   • Special Schedules 2 (by function) & 7 (asset condition) render;
 *   • Notes render; the whole package prints; comparatives are present; access
 *     is controlled.
 *
 * Run it with Test.bat (recommended) or:  node gpfstest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_gpfstest';
const PORT = 4112;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.02) => Math.abs(n(a) - n(b)) <= eps;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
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
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP GPFS self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  /* The last day of the CURRENT financial year — where a set of annual
   * statements is drawn up, and a date that has to be WORKED OUT rather than
   * typed. This was the literal '2026-06-30' back when 2025/26 was the current
   * year. db/seed/0013 now generates the seven financial years relative to the
   * day the seed runs (a demo going stale on a shelf was the bug it fixes), so a
   * fixed date lands in a CLOSED year the first time the calendar passes a
   * 30 June and every journal below is refused. NSW financial years run
   * 1 July – 30 June, so the year ENDS in this calendar year from January and in
   * the next one from July. */
  const GPFS_NOW = new Date();
  const D = `${GPFS_NOW.getMonth() >= 6 ? GPFS_NOW.getFullYear() + 1 : GPFS_NOW.getFullYear()}-06-30`;
  // allowControl: this synthetic scenario posts directly to control accounts
  // (debtors/creditors) to build a known trial balance, which the new
  // control-account lock otherwise (correctly) blocks for ordinary journals.
  const J = (narration, lines) => P('/api/finance/journals', { date: D, narration, lines, allowControl: true });

  try {
    section('1. Post a known set of in-year transactions');
    // income & receivables
    let r = await J('Rates levy', [{ accountCode: '1200', debit: 100000 }, { accountCode: '4100', credit: 100000 }]);
    ok('Rates levy posts (income raised)', r.status < 300, r.body?.journalNumber || r.text?.slice(0, 80));
    await J('Rates received', [{ accountCode: '1100', debit: 80000 }, { accountCode: '1200', credit: 80000 }]);
    await J('User fees received', [{ accountCode: '1100', debit: 20000 }, { accountCode: '4400', credit: 20000 }]);
    // expenses & payments
    await J('Employee costs paid', [{ accountCode: '5300', debit: 30000 }, { accountCode: '1100', credit: 30000 }]);
    await J('Materials on credit', [{ accountCode: '5400', debit: 15000 }, { accountCode: '2100', credit: 15000 }]);
    await J('Pay creditor', [{ accountCode: '2100', debit: 15000 }, { accountCode: '1100', credit: 15000 }]);
    // investing & non-cash
    await J('Buy plant', [{ accountCode: '1400', debit: 50000 }, { accountCode: '1100', credit: 50000 }]);
    await J('Depreciation', [{ accountCode: '5500', debit: 8000 }, { accountCode: '1490', credit: 8000 }]);
    r = await J('Asset revaluation', [{ accountCode: '1400', debit: 12000 }, { accountCode: '3400', credit: 12000 }]);
    ok('All nine journals posted and the ledger still balances', r.status < 300 && (await G('/api/finance/trial-balance')).body?.balanced === true);

    section('2. Income Statement');
    const is = (await G('/api/statements/income-statement')).body;
    ok('Income statement returns current + comparative + year', !!is.current && ('comparative' in is) && !!is.year);
    ok('Total income = rates 100k + fees 20k', near(is.current.totalIncome, 120000), `${is.current.totalIncome}`);
    ok('Total expenses = employee 30k + materials 15k + dep 8k', near(is.current.totalExpenses, 53000), `${is.current.totalExpenses}`);
    ok('Net operating result = 67,000', near(is.current.netResult, 67000), `${is.current.netResult}`);
    ok('Prior-year comparative is present (inaugural year → nil)', is.comparative !== undefined);

    section('3. Statement of Financial Position');
    const sofp = (await G('/api/statements/financial-position')).body;
    ok('Balance sheet balances (A = L + E)', sofp.current.balanced === true, `A ${sofp.current.totalAssets} = L ${sofp.current.totalLiabilities} + E ${sofp.current.totalEquity}`);
    ok('Carries the net result into equity', near(sofp.current.netResult, 67000));
    ok('Prior-year comparative present', 'comparative' in sofp);

    section('4. Statement of Cash Flows (direct method)');
    const cf = (await G('/api/statements/cash-flows')).body;
    const c = cf.current;
    ok('Cash flow reconciles to the movement in cash', c.reconciles === true, `net ${c.netCashFlow} vs Δcash ${c.movementInCash}`);
    ok('Operating + investing + financing = net cash flow', near(c.operating.total + c.investing.total + c.financing.total, c.netCashFlow));
    const rates = c.operating.receipts.find((l) => /rates/i.test(l.label));
    ok('Rates receipts classified as operating (80k)', !!rates && near(rates.amount, 80000), `${rates?.amount}`);
    const emp = c.operating.payments.find((l) => /employee/i.test(l.label));
    ok('Employee costs classified as operating payment (−30k)', !!emp && near(emp.amount, -30000), `${emp?.amount}`);
    ok('Plant purchase classified as investing (−50k)', near(c.investing.total, -50000), `${c.investing.total}`);
    /* Read from the opening journal rather than written as a literal. It WAS
       7,500,000, and seed 0048 now corrects the opening investment balance to
       what the investment register actually holds (migration 0286 — placing a
       deposit did not reach the ledger at all, and a seed that disagreed with
       its own register by $3.25m hid it). A figure typed here breaks the next
       time the demonstration data is made more honest, which is the wrong way
       round for a check about classification. */
    const opening = Number((await G('/api/finance/journals')).body
      .find((j) => j.journalNumber === 'OPEN-0001')?.totalCredit || 0);
    ok('Opening equity injection classified as financing, at whatever the opening journal is',
      opening > 0 && near(c.financing.total, opening), `financing ${c.financing.total} vs opening journal ${opening}`);
    ok('Cash at end reconciles to opening + net flow', near(c.cashOpen + c.netCashFlow, c.cashClose));

    section('5. Statement of Changes in Equity');
    const eq = (await G('/api/statements/changes-in-equity')).body.current;
    ok('Closing equity ties to the balance sheet', eq.tiesToPosition === true, `closing ${eq.closing.total} vs SoFP ${eq.positionEquity}`);
    ok('Opening + result + revaluation + transfers = closing', near(eq.opening.total + eq.netResult.total + eq.revaluation.total + eq.transfers.total, eq.closing.total));
    ok('Net result flows to accumulated surplus', near(eq.netResult.accumulatedSurplus, 67000));
    ok('Revaluation increment (12k) sits in the revaluation reserve', near(eq.revaluation.revaluationReserve, 12000), `${eq.revaluation.revaluationReserve}`);

    section('6. Special Schedules & Notes');
    const ss2 = (await G('/api/statements/special-schedule-2')).body;
    ok('Special Schedule 2 (by function) returns totals', !!ss2.current && 'totals' in ss2.current);
    const ss7 = (await G('/api/statements/special-schedule-7')).body;
    ok('Special Schedule 7 groups assets by class', Array.isArray(ss7.classes) && ss7.classes.length >= 1 && n(ss7.totals.carrying) > 0);
    const ss1 = (await G('/api/statements/special-schedule-1')).body;
    ok('Special Schedule 1 computes permissible income from the prior year + rate peg', 'permissibleIncome' in ss1 && 'actualGeneralIncome' in ss1 && 'variance' in ss1 && near(ss1.permissibleIncome, ss1.notionalPrior * (1 + ss1.ratePegPercent / 100) + ss1.specialVariationAmount + ss1.valuationAdjustment + ss1.catchUp - ss1.expiringVariation, 0.5));
    const spfs = (await G('/api/statements/spfs')).body;
    ok('SPFS returns a special-purpose statement for each business fund (Water/Sewer/DWM)', Array.isArray(spfs.businesses) && spfs.businesses.length === 3 && spfs.businesses.every((b) => 'surplusBeforeTax' in b && 'notionalIncomeTax' in b));
    const notes = (await G('/api/statements/notes')).body.notes;
    ok('Notes include cash, receivables, payables, IPP&E and reserves', !!notes.cash && !!notes.receivables && !!notes.payables && !!notes.ippe && !!notes.reserves);
    ok('IPP&E note separates additions (50k), revaluation (12k) and depreciation (8k) from the opening balance',
      near(notes.ippe.additions, 50000) && near(notes.ippe.revaluation, 12000) && near(notes.ippe.depreciation, 8000),
      `add ${notes.ippe.additions}, reval ${notes.ippe.revaluation}, dep ${notes.ippe.depreciation}`);
    ok('IPP&E note closing carrying reconciles (open + additions + reval − disposals − dep)',
      near(notes.ippe.grossClose - notes.ippe.accumClose, notes.ippe.carryingClose)
      && near(notes.ippe.carryingClose, notes.ippe.carryingOpen + notes.ippe.additions + notes.ippe.revaluation - notes.ippe.depreciation),
      `carrying ${notes.ippe.carryingClose}`);
    ok('Receivables note total = rates debtors 20k (100k−80k) + GST etc.', n(notes.receivables.total) >= 20000);

    section('7. Statutory performance ratios');
    const pr = (await G('/api/statements/performance-ratios')).body;
    const R = (code) => pr.ratios.find((x) => x.code === code);
    ok('Returns the OLG ratio set', Array.isArray(pr.ratios) && pr.ratios.length >= 8);
    ok('Operating performance ratio = (120k−53k)/120k = 55.83%', near(R('operating_performance').value, 55.83, 0.05) && R('operating_performance').meets === true, `${R('operating_performance').value}`);
    ok('Own-source revenue ratio = 100% (no grants)', near(R('own_source_revenue').value, 100) && R('own_source_revenue').meets === true);
    ok('Rates outstanding % = 20k/100k = 20% (fails <10% benchmark)', near(R('rates_outstanding').value, 20) && R('rates_outstanding').meets === false, `${R('rates_outstanding').value}`);
    ok('Cash expense cover computed (months)', R('cash_expense_cover').value > 3 && R('cash_expense_cover').meets === true);
    ok('Asset renewals ratio = 50k/8k = 625% (proxy, meets ≥100%)', near(R('asset_renewals').value, 625) && R('asset_renewals').meets === true, `${R('asset_renewals').value}`);
    ok('Debt service cover is computed from the loans register (borrowings modelled)', R('debt_service_cover').requiresData === false && R('debt_service_cover').value != null && R('debt_service_cover').value > 0, `${R('debt_service_cover').value}`);
    ok('Infrastructure backlog & maintenance ratios flagged as requiring data', R('infrastructure_backlog').requiresData === true && R('asset_maintenance').requiresData === true);
    ok('Every ratio carries a benchmark', pr.ratios.every((x) => typeof x.benchmark === 'string' && x.benchmark.length > 0));

    section('8. Full package, print & access control');
    const annual = (await G('/api/statements/annual')).body;
    ok('Annual package returns every statement', !!annual.incomeStatement && !!annual.financialPosition && !!annual.cashFlow && !!annual.changesInEquity && !!annual.specialSchedule2 && !!annual.specialSchedule7 && !!annual.notes && !!annual.performanceRatios);
    ok('Note 17 (Borrowings) discloses outstanding, current & non-current from the register', !!annual.notes.borrowings && n(annual.notes.borrowings.outstanding) > 0 && near(n(annual.notes.borrowings.outstanding), n(annual.notes.borrowings.current) + n(annual.notes.borrowings.nonCurrent)));
    const html = await api('GET', '/api/statements/annual/print', null, tok);
    ok('The package prints to HTML (incl. ratios)', html.status < 300 && /General Purpose Financial Statements/.test(html.text) && /Statement of Cash Flows/.test(html.text) && /Performance Measurement Ratios/.test(html.text));
    ok('Unauthenticated access is refused', (await api('GET', '/api/statements/annual')).status === 401);
  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  GPFS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The annual financial statements are correct and reconcile to the ledger.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('GPFS self-test could not run:', e.message); process.exit(2); });
