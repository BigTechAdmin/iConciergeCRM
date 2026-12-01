/* =============================================================================
 * LGERP finance self-test — verifies the General Ledger.
 *
 * Builds a throwaway database, starts the server, then proves the double-entry
 * ledger holds: the chart of accounts + opening balances load and balance; a
 * journal must balance to post (an unbalanced one is refused); a posted journal
 * shows in the account enquiry with a running balance; the income statement and
 * balance sheet reconcile; a journal can be reversed and nets back to zero; a
 * closed period refuses new postings; budget-vs-actual computes variances; and
 * the rates subledger posts into this same ledger.
 *
 * Run it with Test.bat (recommended) or:  node financetest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_financetest';
const PORT = 4107;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

/* ---- The years these tests post into --------------------------------------
 * Every date below used to be a literal in 2025/26 — '2025-09-15', '2026-07-01'
 * — because that was the current financial year when this suite was written.
 * db/seed/0013 now generates the seven financial years RELATIVE to the day the
 * seed runs (a demo that goes stale sitting on a shelf was the bug being
 * fixed), so a hard-coded 2025 becomes a date in a CLOSED year the moment the
 * calendar rolls past a 30 June, and every posting in this file is refused.
 *
 * Y is the year the current NSW financial year starts in (1 July – 30 June), so
 * `${Y}-09-15` is mid-first-quarter of the OPEN year wherever the calendar is.
 * Y1 and Y2 are the two years after it, deliberately outside the seeded range —
 * which is what the investment and borrowings sections need, because they run
 * after section 12 has closed the current year.
 *
 * Only the YEAR moves; months and days are kept exactly as they were, because
 * several checks depend on the boundary between them (an accrual on 31 August
 * reversing on 30 September has to land in the next period).
 */
const TODAY = new Date();
const Y = TODAY.getMonth() >= 6 ? TODAY.getFullYear() : TODAY.getFullYear() - 1;
const Y1 = Y + 1, Y2 = Y + 2;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.01) => Math.abs(n(a) - n(b)) <= eps;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let apiProc = null;
let tdb = null;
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
  console.log('LGERP finance self-test — building a throwaway test database…');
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
  tdb = quietPool({ connectionString: testUrl.toString() });
  const lr = await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' });
  const tok = lr.body?.token;

  try {
    const G = (p) => api('GET', p, null, tok);
    const P = (p, b) => api('POST', p, b, tok);

    section('1. Chart of accounts & opening balances');
    const accts = (await G('/api/finance/accounts')).body || [];
    ok('Chart of accounts loads', accts.length >= 20, `${accts.length} accounts`);
    ok('Control accounts exist (debtors / creditors)', accts.some((a) => a.code === '1200') && accts.some((a) => a.code === '2100'));
    let tb = (await G('/api/finance/trial-balance')).body;
    ok('Trial balance balances at opening', tb.balanced === true && near(tb.totalDebit, tb.totalCredit), `dr ${tb.totalDebit} cr ${tb.totalCredit}`);
    let bs = (await G('/api/finance/balance-sheet')).body;
    ok('Balance sheet balances (A = L + E)', bs.balanced === true, `A ${bs.totalAssets} = L ${bs.totalLiabilities} + E ${bs.totalEquity}`);

    section('2. Manual journal must balance');
    let r = await P('/api/finance/journals', { narration: 'unbalanced', lines: [{ accountCode: '5400', debit: 100 }, { accountCode: '1100', credit: 90 }] });
    ok('An unbalanced journal is refused (400)', r.status === 400, r.body?.message || '');
    r = await P('/api/finance/journals', { narration: 'Buy materials', date: `${Y}-09-15`, lines: [{ accountCode: '5400', debit: 5000, narration: 'Road base' }, { accountCode: '1100', credit: 5000 }] });
    const jid = r.body?.id;
    ok('A balanced journal posts', r.status < 300 && !!r.body?.journalNumber, r.body?.journalNumber);
    tb = (await G('/api/finance/trial-balance')).body;
    ok('Trial balance still balances after posting', tb.balanced === true);

    section('3. Account enquiry with running balance');
    const bank = accts.find((a) => a.code === '1100');
    const enq = (await G(`/api/finance/accounts/${bank.id}/transactions`)).body;
    ok('Bank enquiry lists postings with a running balance', (enq.transactions || []).length >= 2 && 'balance' in enq.transactions[0]);
    ok('Materials payment reduced the bank balance by $5,000', near(enq.closingBalance, 2500000 - 5000), `closing ${enq.closingBalance}`);

    section('4. Income statement & balance sheet reconcile');
    await P('/api/finance/journals', { narration: 'User fees banked', date: `${Y}-09-20`, lines: [{ accountCode: '1100', debit: 8000 }, { accountCode: '4400', credit: 8000 }] });
    const is = (await G('/api/finance/income-statement')).body;
    ok('Income statement: income − expenses = net result', near(is.netResult, n(is.totalIncome) - n(is.totalExpenses)) && near(is.totalIncome, 8000) && near(is.totalExpenses, 5000), `inc ${is.totalIncome} exp ${is.totalExpenses} net ${is.netResult}`);
    bs = (await G('/api/finance/balance-sheet')).body;
    ok('Balance sheet still balances after activity', bs.balanced === true);
    ok('Balance sheet net result matches the income statement', near(bs.netResult, is.netResult));

    section('5. Journal reversal');
    r = await P(`/api/finance/journals/${jid}/reverse`, {});
    ok('A posted journal can be reversed', r.status < 300 && !!r.body?.journalNumber, `${r.body?.journalNumber} reverses ${r.body?.reverses}`);
    const enq2 = (await G(`/api/finance/accounts/${bank.id}/transactions`)).body;
    ok('Reversal restores the bank balance', near(enq2.closingBalance, 2500000 + 8000), `closing ${enq2.closingBalance}`);
    r = await P(`/api/finance/journals/${jid}/reverse`, {});
    ok('A journal cannot be reversed twice', r.status === 400);
    tb = (await G('/api/finance/trial-balance')).body;
    ok('Trial balance still balances after reversal', tb.balanced === true);

    section('6. Closed periods refuse new postings');
    const periods = (await G('/api/finance/periods')).body || [];
    const target = `${Y}-09-25`;
    const sep = periods.find((p) => String(p.startDate).slice(0, 10) <= target && target <= String(p.endDate).slice(0, 10));
    await api('PATCH', `/api/finance/periods/${sep.id}/status`, { status: 'closed' }, tok);
    r = await P('/api/finance/journals', { narration: 'into closed period', date: `${Y}-09-25`, lines: [{ accountCode: '5400', debit: 10 }, { accountCode: '1100', credit: 10 }] });
    ok('Posting into a closed period is refused', r.status === 400, r.body?.message || '');
    await api('PATCH', `/api/finance/periods/${sep.id}/status`, { status: 'open' }, tok);
    r = await P('/api/finance/journals', { narration: 'after reopen', date: `${Y}-09-25`, lines: [{ accountCode: '5400', debit: 10 }, { accountCode: '1100', credit: 10 }] });
    ok('Posting works again once the period is reopened', r.status < 300);

    section('7. Budget vs actual');
    const cur = ((await G('/api/rates/years')).body || []).find((y) => y.isCurrent);
    const bva = (await G(`/api/finance/budget?yearId=${cur.id}`)).body || [];
    ok('Budget-vs-actual returns lines with variances', bva.length >= 1 && bva.every((x) => 'variance' in x));
    const anyRow = bva.find((x) => x.budget > 0);
    ok('Variance = actual − budget', !anyRow || near(anyRow.variance, n(anyRow.actual) - n(anyRow.budget)));

    section('8. The rates subledger posts into the same ledger');
    await P('/api/rates/levy-run', { financialYearId: cur.id });
    const glPost = await P('/api/rates/gl/post', { financialYearId: cur.id, preview: false });
    ok('Rates GL post succeeds', glPost.status < 300);
    const journals = (await G('/api/finance/journals')).body || [];
    ok('A rates journal appears in the finance ledger', journals.some((j) => j.source === 'rates'));
    tb = (await G('/api/finance/trial-balance')).body;
    ok('Trial balance still balances after the rates posting', tb.balanced === true, `dr ${tb.totalDebit} cr ${tb.totalCredit}`);

    section('9. Standing (recurring) journals');
    r = await P('/api/finance/standing', { name: 'Monthly depreciation', frequency: 'monthly', nextRunDate: `${Y}-08-31`, lines: [{ accountCode: '5500', debit: 216667 }, { accountCode: '1400', credit: 216667 }] });
    const sid = r.body?.id;
    ok('Create a standing journal (must balance)', !!sid);
    ok('An unbalanced standing journal is refused', (await P('/api/finance/standing', { name: 'bad', lines: [{ accountCode: '5500', debit: 100 }, { accountCode: '1400', credit: 90 }] })).status === 400);
    r = await P(`/api/finance/standing/${sid}/post`, { date: `${Y}-08-31` });
    ok('Post a standing journal creates a real journal', r.status < 300 && !!r.body?.journalNumber);
    ok('The depreciation hit the ledger', (await G('/api/finance/journals')).body.some((j) => j.source === 'standing'));

    section('10. Batch journal import');
    const batchRows = [
      { reference: 'B1', date: `${Y}-09-01`, accountCode: '5400', debit: 300, narration: 'Materials' },
      { reference: 'B1', accountCode: '1100', credit: 300 },
      { reference: 'B2', date: `${Y}-09-01`, accountCode: '5400', debit: 100 },
      { reference: 'B2', accountCode: '1100', credit: 90 },  // deliberately unbalanced
    ];
    r = await P('/api/finance/journals/batch', { preview: true, rows: batchRows });
    ok('Batch preview shows an edit list with per-journal balance', r.body?.editList?.length === 2 && r.body?.allBalanced === false);
    ok('An unbalanced batch is refused on commit', (await P('/api/finance/journals/batch', { preview: false, rows: batchRows })).status === 400);
    r = await P('/api/finance/journals/batch', { preview: false, rows: batchRows.slice(0, 2) });
    ok('A balanced batch posts', r.status < 300 && r.body?.posted === 1);

    section('11. Commitments reduce available budget');
    const cur2 = ((await G('/api/rates/years')).body || []).find((y) => y.isCurrent);
    await P('/api/finance/commitments', { accountCode: '5400', description: 'Grader hire', amount: 40000 });
    const bva2 = (await G(`/api/finance/budget?yearId=${cur2.id}`)).body || [];
    const mat = bva2.find((x) => x.code === '5400');
    ok('A commitment appears against the account', near(mat?.committed, 40000), `committed ${mat?.committed}`);
    ok('Available = budget − actual − committed', near(mat?.available, n(mat.budget) - n(mat.actual) - n(mat.committed)));

    section('11b. Cost centres & income-by-function');
    const centres = (await G('/api/finance/cost-centres')).body || [];
    ok('NSW functions are seeded', centres.length >= 10 && centres.some((x) => x.code === '5120'));
    const bfBefore = (await G('/api/finance/by-function')).body;
    const transBefore = n(bfBefore.functions.find((f) => f.code === '5120')?.expenses);
    r = await P('/api/finance/journals', { date: `${Y}-09-15`, narration: 'Road works', post: true, lines: [
      { accountCode: '5400', debit: 5000, credit: 0, costCentreCode: '5120' },
      { accountCode: '1100', debit: 0, credit: 5000 },
    ] });
    ok('A cost-centre-tagged journal posts', r.status < 300 && !!r.body?.journalNumber);
    const bfAfter = (await G('/api/finance/by-function')).body;
    const transAfter = n(bfAfter.functions.find((f) => f.code === '5120')?.expenses);
    ok('The expense lands under the Transport function', near(transAfter, transBefore + 5000), `${transBefore} → ${transAfter}`);
    ok('The by-function report renders as HTML', (await fetch(BASE + '/api/finance/reports/by-function', { headers: { ...H, Authorization: 'Bearer ' + tok } })).status === 200);
    r = await P('/api/finance/cost-centres', { code: '9901', name: 'Test Centre', kind: 'cost_centre' });
    ok('A cost centre can be created', !!r.body?.id);
    ok('An unused cost centre can be deleted', (await api('DELETE', `/api/finance/cost-centres/${r.body.id}`, null, tok)).status < 300);

    section('11c. BAS / GST worksheet');
    const gst = (await G('/api/finance/gst?from=2020-01-01&to=2035-12-31')).body;
    ok('GST worksheet reports GST collected and paid', gst && n(gst.gstOnSales) >= 0 && n(gst.gstOnPurchases) >= 0, `1A ${gst?.gstOnSales} 1B ${gst?.gstOnPurchases}`);
    ok('Net GST = GST on sales − GST on purchases', near(gst.netGst, n(gst.gstOnSales) - n(gst.gstOnPurchases)));
    ok('The BAS worksheet renders as HTML', (await fetch(BASE + '/api/finance/reports/gst', { headers: { ...H, Authorization: 'Bearer ' + tok } })).status === 200);

    section('11d. Bank reconciliation');
    // dedicated bank account so the reconciliation starts from a clean zero balance
    await P('/api/finance/accounts', { code: '1105', name: 'Trust Bank Account', accountType: 'asset', normalSide: 'debit' });
    await P('/api/finance/journals', { date: `${Y}-09-20`, narration: 'Deposit A', post: true, lines: [{ accountCode: '1105', debit: 300, credit: 0 }, { accountCode: '4400', debit: 0, credit: 300 }] });
    await P('/api/finance/journals', { date: `${Y}-09-21`, narration: 'Deposit B', post: true, lines: [{ accountCode: '1105', debit: 200, credit: 0 }, { accountCode: '4400', debit: 0, credit: 200 }] });
    const banks = (await G('/api/finance/bank-accounts')).body || [];
    ok('Bank accounts are listed', banks.some((a) => a.code === '1105'));
    // reconcile only the $300 deposit; statement balance = 300 (cleared), leaving $200 outstanding
    r = await P('/api/finance/bank-rec', { accountCode: '1105', statementDate: `${Y}-09-20`, statementBalance: 300 });
    const recId = r.body?.id;
    ok('A reconciliation can be started', !!recId);
    await P(`/api/finance/bank-rec/${recId}/import`, { rows: [{ txnDate: `${Y}-09-20`, description: 'Deposit A', amount: 300 }] });
    r = await P(`/api/finance/bank-rec/${recId}/auto-match`, {});
    ok('Auto-match matches the $300 deposit', r.body?.matched === 1);
    let rec = (await G(`/api/finance/bank-rec/${recId}`)).body;
    ok('The reconciliation balances (statement = cleared)', rec.balanced === true, `diff ${rec.difference}`);
    ok('The $200 deposit shows as unpresented (outstanding)', near(rec.outstanding, 200), `outstanding ${rec.outstanding}`);
    r = await P(`/api/finance/bank-rec/${recId}/complete`, {});
    ok('The reconciliation can be completed', r.status < 300 && r.body?.ok === true);

    section('11e. GL completeness — cost-code format, control lock, reverse accrual, integrity, budget');
    // configurable GL cost-code format
    let cf = (await G('/api/finance/code-format')).body;
    ok('A GL cost-code format is configurable', cf.code === 'GL_COST_CODE' && Array.isArray(cf.segments));
    r = await P('/api/finance/code-format', { code: 'GL_COST_CODE', separator: '-', enforce: true, segments: [{ name: 'Fund', width: 1, kind: 'numeric' }, { name: 'Function', width: 3, kind: 'numeric' }, { name: 'Account', width: 4, kind: 'numeric' }] });
    ok('The format saves with a worked example', r.status < 300 && r.body.example === '1-001-0001');
    ok('A new account NOT matching the format is rejected', (await P('/api/finance/accounts', { code: 'ZZZ', name: 'Bad code', accountType: 'expense' })).status >= 400);
    ok('A new account matching the format is accepted', (await P('/api/finance/accounts', { code: '1-260-4455', name: 'Hall hire income', accountType: 'income' })).status < 300);
    await P('/api/finance/code-format', { code: 'GL_COST_CODE', separator: '-', enforce: false, segments: cf.segments });  // turn enforcement back off

    // control-account posting lock
    ok('A manual journal to a control account is blocked', (await P('/api/finance/journals', { narration: 'bad', date: `${Y}-09-15`, lines: [{ accountCode: '2100', debit: 50 }, { accountCode: '1100', credit: 50 }] })).status >= 400);

    // reverse accrual (post + auto-reversal next period)
    r = await P('/api/finance/journals', { narration: 'Accrue electricity', date: `${Y}-08-31`, reverseAccrualDate: `${Y}-09-30`, lines: [{ accountCode: '5400', debit: 400 }, { accountCode: '2400', credit: 400 }] });
    ok('A reverse accrual posts the accrual + a dated reversal', r.status < 300 && !!r.body.reversalJournalNumber);
    ok('The accrual reversal is in the ledger', (await G('/api/finance/journals')).body.some((j) => j.source === 'accrual-reversal'));

    // ledger integrity checks
    const integ = (await G('/api/finance/integrity')).body;
    ok('Ledger integrity check runs and is healthy', integ.healthy === true && integ.checks.length >= 5);
    ok('Integrity includes the ledger-balanced + control-account checks', integ.checks.some((c) => c.key === 'ledger_balanced' && c.ok) && integ.checks.some((c) => c.key === 'control_accounts' && c.ok));

    // budget entry + variance report
    const curY = ((await G('/api/rates/years')).body || []).find((y) => y.isCurrent);
    r = await P('/api/finance/budget/bulk', { financialYearId: curY.id, items: [{ accountCode: '5400', amount: 4000 }, { accountCode: '4400', amount: 12000 }] });
    ok('Budgets can be entered in bulk', r.status < 300 && r.body.saved >= 2);
    const be = (await G(`/api/finance/budget/entry?yearId=${curY.id}`)).body || [];
    ok('Budget entry lists the saved figures', be.find((x) => x.code === '5400') && near(be.find((x) => x.code === '5400').amount, 4000));
    const varr = (await G(`/api/finance/budget/variance?yearId=${curY.id}&amount=1000`)).body || [];
    ok('Variance report returns only accounts over the threshold', Array.isArray(varr) && varr.every((v) => Math.abs(v.variance) >= 1000));

    // Saving one account's ANNUAL budget twice must update it, not add a row.
    //
    // The annual budget is the row with period_no = NULL, and a plain UNIQUE
    // index treats two NULLs as distinct — so setBudget's ON CONFLICT arbiter
    // never matched an annual row, DO UPDATE never fired, and every save simply
    // inserted another one. No concurrency is needed to reproduce it; the two
    // sequential calls below were enough. Once there were two rows,
    // assertWithinBudget read the budget as a scalar subquery and raised 21000,
    // so NO purchase order touching that account could be approved again until
    // somebody deleted a row by hand, and budget-vs-actual counted the account's
    // actuals twice in the report that goes to the council. 0242 rebuilt the
    // index NULLS NOT DISTINCT.
    await P('/api/finance/budget', { accountCode: '5400', financialYearId: curY.id, amount: 7000 });
    r = await P('/api/finance/budget', { accountCode: '5400', financialYearId: curY.id, amount: 9000 });
    ok('A second save of the same annual budget is accepted', r.status < 300);
    const be2 = ((await G(`/api/finance/budget/entry?yearId=${curY.id}`)).body || []).filter((x) => x.code === '5400');
    ok('Saving an annual budget twice updates the one row (it does not insert a second)', be2.length === 1 && near(be2[0].amount, 9000), `${be2.length} row(s), amount ${be2[0]?.amount}`);
    const bva5400 = ((await G(`/api/finance/budget?yearId=${curY.id}`)).body || []).filter((x) => x.code === '5400');
    ok('Budget-vs-actual still shows the account once, so its actuals are not double-counted', bva5400.length === 1, `${bva5400.length} row(s)`);
    // Put 5400 back to the figure the rest of this suite was written against.
    await P('/api/finance/budget/bulk', { financialYearId: curY.id, items: [{ accountCode: '5400', amount: 4000 }] });

    section('12. Year-end close & P&L appropriation');
    // grants income so there is a surplus to close
    await P('/api/finance/journals', { narration: 'Grant', date: `${Y}-09-10`, lines: [{ accountCode: '1100', debit: 500000 }, { accountCode: '4500', credit: 500000 }] });
    const isBefore = (await G('/api/finance/income-statement')).body;
    const surplusBefore = n((await G('/api/finance/trial-balance')).body.accounts.find((a) => a.code === '3100')?.credit);
    r = await P('/api/finance/close-year', { financialYearId: cur2.id, appropriations: [{ accountCode: '3200', amount: 100000 }] });
    ok('Year closes with a close journal + appropriation', r.status < 300 && !!r.body?.closeJournal && !!r.body?.appropriationJournal, `net ${r.body?.netResult}`);
    const isAfter = (await G(`/api/finance/income-statement?yearId=${cur2.id}`)).body;
    ok('Income statement still shows the year’s activity (close excluded)', near(isAfter.totalIncome, isBefore.totalIncome) && near(isAfter.netResult, isBefore.netResult), `after inc ${isAfter.totalIncome} net ${isAfter.netResult}`);
    const tbAfter = (await G('/api/finance/trial-balance')).body;
    ok('Trial balance still balances after close', tbAfter.balanced === true);
    const surplusAfter = n(tbAfter.accounts.find((a) => a.code === '3100')?.credit);
    ok('Result rolled into accumulated surplus (net of appropriation)', near(surplusAfter, surplusBefore + n(isBefore.netResult) - 100000), `${surplusAfter} vs ${surplusBefore + n(isBefore.netResult) - 100000}`);
    ok('Reserve received the appropriation', near(n(tbAfter.accounts.find((a) => a.code === '3200')?.credit), 100000));
    ok('A closed year cannot be closed again', (await P('/api/finance/close-year', { financialYearId: cur2.id })).status === 400);

    /* §12 exists to prove the year-end close works, and the year it closes is
     * the one TODAY falls in. Everything after it — the fund journals, the grant
     * receipt — posts UNDATED, which means today, and a closed period rightly
     * refuses those.
     *
     * That collision was always there and was hidden by a stale seed: the
     * financial years used to stop at 2025/26, so "today" fell outside every one
     * of them and those later journals were quietly being written with no year
     * and no period at all — the very thing the readiness item now warns about.
     * Passing because a posting escaped the ledger's calendar is not passing.
     *
     * So the year is reopened here, deliberately and in the open, rather than
     * the later sections being left to depend on a gap in the seed. */
    await tdb.query(`UPDATE property.financial_year SET status='open' WHERE is_current`);
    await tdb.query(`UPDATE property.gl_period SET status='open'
                      WHERE financial_year_id IN (SELECT id FROM property.financial_year WHERE is_current)`);

    section('13. Printable reports');
    for (const [pth, label] of [['/api/finance/reports/chart-of-accounts', 'chart of accounts'], ['/api/finance/reports/trial-balance', 'trial balance'], ['/api/finance/reports/general-ledger', 'general ledger']]) {
      const rr = await fetch(BASE + pth, { headers: { ...H, Authorization: 'Bearer ' + tok } });
      const html = await rr.text();
      ok(`The ${label} report renders as HTML`, rr.status === 200 && html.includes('<table'));
    }

    section('13b. Cash & Investment register (s625 / Ministerial Investment Order)');
    let iv = await G('/api/investments');
    const seededInv = (iv.body || []).length;
    ok('The investment register is seeded', seededInv >= 4, `${seededInv} investments`);
    iv = await api('POST', '/api/investments', { institution: 'AMP Bank', instrumentType: 'term_deposit', spRating: 'A-2', principal: 500000, interestRate: 5.1, purchaseDate: `${Y1}-07-01`, maturityDate: `${Y2}-01-01` }, tok);
    const invId = iv.body?.id;
    ok('Record a new term deposit', iv.status < 300 && !!invId);
    const invReport = (await G('/api/investments/report')).body || {};
    ok('The monthly investment report totals the portfolio', n(invReport.totalPrincipal) > 0 && invReport.count === seededInv + 1);
    ok('The report computes a weighted-average yield', n(invReport.weightedAverageRate) > 0);
    ok('The report reports MIO compliance & a maturity profile', 'mioCompliantPercent' in invReport && Array.isArray(invReport.maturityProfile) && invReport.maturityProfile.length === 4);
    ok('The report groups by institution and rating', invReport.byInstitution.length >= 1 && invReport.byRating.length >= 1);
    // Interest received posts to the GL (Dr Cash / Cr Interest income) and keeps it balanced.
    const tbBeforeInt = (await G('/api/finance/trial-balance')).body;
    const intr = await api('POST', `/api/investments/${invId}/interest`, { amount: 6375, date: `${Y2}-01-01` }, tok);
    ok('Interest received is receipted to the GL', intr.status < 300 && !!intr.body?.journalId);
    const tbAfterInt = (await G('/api/finance/trial-balance')).body;
    ok('Trial balance still balances after interest is posted', tbAfterInt.balanced === true && near(tbAfterInt.totalDebit, tbAfterInt.totalCredit));
    ok('Interest posting increased income (Interest & Investment Income)', n(tbAfterInt.accounts.find((a) => a.code === '4600')?.credit) > n(tbBeforeInt.accounts.find((a) => a.code === '4600')?.credit));

    section('13c. Loans / borrowings register + amortising schedule');
    let bw = await G('/api/borrowings');
    ok('The borrowings register is seeded with a loan', (bw.body || []).length >= 1);
    const gl2600Before = n((await G('/api/finance/trial-balance')).body.accounts.find((a) => a.code === '2600')?.credit);
    bw = await api('POST', '/api/borrowings', { lender: 'Test Bank', purpose: 'Depot upgrade', principal: 1200000, interestRate: 5.0, drawdownDate: `${Y1}-07-01`, termMonths: 60, repaymentFrequency: 'quarterly' }, tok);
    const loanId = bw.body?.id;
    ok('Raise a loan (generates a repayment schedule)', bw.status < 300 && n(bw.body?.repayments) === 20);
    ok('Raising a loan recognises the drawdown in the GL (Cr Borrowings 2600)', !!bw.body?.drawdownJournalId && near(n((await G('/api/finance/trial-balance')).body.accounts.find((a) => a.code === '2600')?.credit) - gl2600Before, 1200000));
    const loan = (await G(`/api/borrowings/${loanId}`)).body;
    const schedPrincipal = (loan.schedule || []).reduce((s, r) => s + n(r.principal), 0);
    ok('The schedule principal repays exactly the amount borrowed', near(schedPrincipal, 1200000));
    ok('The final repayment clears the balance to zero', near(n(loan.schedule[loan.schedule.length - 1].closingBalance), 0));
    ok('Every repayment splits into principal + interest = total', (loan.schedule || []).every((r) => near(n(r.principal) + n(r.interest), n(r.total))));
    // Record the first repayment → posts Dr Borrowings / Dr Borrowing Costs / Cr Cash, and reduces outstanding.
    const outBefore = n(loan.outstanding);
    const firstRepay = loan.schedule[0];
    const tbBeforeRepay = (await G('/api/finance/trial-balance')).body;
    const pay = await api('POST', `/api/borrowings/repayments/${firstRepay.id}/pay`, { date: firstRepay.dueDate }, tok);
    ok('Record a loan repayment (posts to the GL)', pay.status < 300 && !!pay.body?.journalId);
    const loanAfter = (await G(`/api/borrowings/${loanId}`)).body;
    ok('The outstanding balance reduces by the principal paid', near(n(loanAfter.outstanding), outBefore - n(firstRepay.principal)));
    const tbAfterRepay = (await G('/api/finance/trial-balance')).body;
    ok('Trial balance still balances after the repayment', tbAfterRepay.balanced === true && near(tbAfterRepay.totalDebit, tbAfterRepay.totalCredit));
    const bwSummary = (await G('/api/borrowings/summary')).body || {};
    ok('The borrowings summary reports total outstanding & annual debt service', n(bwSummary.totalOutstanding) > 0 && n(bwSummary.annualDebtService) > 0);
    // The GL-recognised loans (raised in the system) reconcile to the GL borrowings account.
    ok('GL-recognised borrowings reconcile to the borrowings account (2600)', bwSummary.reconciliation && bwSummary.reconciliation.reconciled === true, `gl=${bwSummary.reconciliation?.glBorrowings} recognised=${bwSummary.reconciliation?.recognisedOutstanding}`);
    ok('The pre-seeded loan (no drawdown journal) is flagged as not yet in the GL', n(bwSummary.reconciliation?.notYetInGl) > 0);

    section('13d. Original vs revised budget + Quarterly Budget Review (QBRS)');
    const fy = (await G('/api/finance/periods')).body?.years?.find?.((y) => y.isCurrent)?.id
      || (await G('/api/rates/years')).body?.find?.((y) => y.isCurrent)?.id;
    // Adopt an original budget on two accounts.
    await api('POST', '/api/finance/budget/bulk', { financialYearId: fy, items: [{ accountCode: '4100', amount: 1000000 }, { accountCode: '5400', amount: 400000 }] }, tok);
    let qb = (await G(`/api/finance/qbrs?yearId=${fy}&quarter=2`)).body;
    ok('QBRS lists income & expense lines with an original budget', Array.isArray(qb.income) && Array.isArray(qb.expenses) && n(qb.totals.originalIncome) >= 1000000);
    ok('Revised = original before any adjustments', near(qb.totals.revisedIncome, qb.totals.originalIncome));
    // Approve a Q2 budget adjustment (revote): +$120k income, +$50k expense.
    const adj = await api('POST', '/api/finance/budget/adjust', { financialYearId: fy, quarter: 2, adjustments: [{ accountCode: '4100', amount: 120000, reason: 'Extra grant' }, { accountCode: '5400', amount: 50000, reason: 'Storm damage' }] }, tok);
    ok('Approve budget adjustments (revotes) for the quarter', adj.status < 300 && adj.body?.applied === 2);
    qb = (await G(`/api/finance/qbrs?yearId=${fy}&quarter=2`)).body;
    ok('Revised budget = original + approved adjustments', near(qb.totals.revisedIncome, qb.totals.originalIncome + 120000) && near(qb.totals.revisedExpense, qb.totals.originalExpense + 50000));
    ok('The adjustment shows against the quarter', qb.income.find((l) => l.code === '4100')?.adjThisQuarter === 120000);
    ok('QBRS reports actual year-to-date and a projected result', 'actualIncome' in qb.totals && 'revisedResult' in qb.totals);
    // Record the responsible accounting officer's statement.
    const rev = await api('POST', '/api/finance/budget/review', { financialYearId: fy, quarter: 2, position: 'satisfactory', commentary: 'Position remains satisfactory.', responsibleOfficer: 'R. Officer' }, tok);
    ok('Record the responsible accounting officer statement', rev.status < 300);
    qb = (await G(`/api/finance/qbrs?yearId=${fy}&quarter=2`)).body;
    ok('The QBRS carries the RAO satisfactory/unsatisfactory statement', qb.review?.position === 'satisfactory' && !!qb.review?.responsibleOfficer);

    section('13e. Fund accounting (General / Water / Sewer / DWM — no cross-subsidy)');
    let funds = (await G('/api/finance/funds')).body;
    ok('The funds summary reports every fund balancing independently', funds.allBalanced === true && funds.funds.length >= 1);
    // Post a Water-fund journal; it must appear only in the Water trial balance.
    const genTbBefore = (await G('/api/finance/trial-balance?fund=general')).body;
    const waterJ = await api('POST', '/api/finance/journals', { fund: 'water', narration: 'Water fund test', lines: [{ accountCode: '1100', debit: 1000, credit: 0 }, { accountCode: '4400', debit: 0, credit: 1000 }] }, tok);
    ok('Post a journal to the Water fund', waterJ.status < 300);
    const waterTb = (await G('/api/finance/trial-balance?fund=water')).body;
    ok('The Water-fund trial balance balances and includes the entry', waterTb.balanced === true && n(waterTb.totalDebit) >= 1000);
    const genTbAfter = (await G('/api/finance/trial-balance?fund=general')).body;
    ok('The General fund is unaffected by the Water-fund posting (no cross-subsidy)', near(n(genTbAfter.totalDebit), n(genTbBefore.totalDebit)));
    funds = (await G('/api/finance/funds')).body;
    ok('Water now appears as its own fund, still balanced', funds.funds.some((f) => f.fund === 'water' && f.balanced) && funds.allBalanced === true);
    const wholeTb = (await G('/api/finance/trial-balance')).body;
    ok('The consolidated trial balance still balances across all funds', wholeTb.balanced === true);

    section('13f. Grants register (operating & capital; unspent = restricted)');
    let gr = (await G('/api/grants')).body;
    ok('The grants register is seeded (operating + capital)', (gr || []).length >= 2 && gr.some((x) => x.grantType === 'capital') && gr.some((x) => x.grantType === 'operating'));
    gr = await api('POST', '/api/grants', { title: 'Test Community Grant', funder: 'NSW Govt', grantType: 'capital', amount: 400000, purpose: 'Playground' }, tok);
    const grantId = gr.body?.id;
    ok('Create a grant', gr.status < 300 && !!grantId);
    const tbBeforeGr = (await G('/api/finance/trial-balance')).body;
    const rc = await api('POST', `/api/grants/${grantId}/receive`, { amount: 250000 }, tok);
    ok('Receiving grant funds posts to the GL (Dr Cash / Cr Grants income 4500)', rc.status < 300 && !!rc.body?.journalId);
    const tbAfterGr = (await G('/api/finance/trial-balance')).body;
    ok('Grant income increases (4500) and the trial balance still balances', tbAfterGr.balanced === true && n(tbAfterGr.accounts.find((a) => a.code === '4500')?.credit) > n(tbBeforeGr.accounts.find((a) => a.code === '4500')?.credit));
    await api('POST', `/api/grants/${grantId}/expenditure`, { amount: 90000, description: 'Stage 1' }, tok);
    const gd = (await G(`/api/grants/${grantId}`)).body;
    ok('Unspent = received − spent is tracked (restricted)', near(gd.received, 250000) && near(gd.spent, 90000) && near(gd.unspent, 160000));
    const gdash = (await G('/api/grants/dashboard')).body;
    ok('The grants dashboard totals awarded/received/spent/unspent-restricted', 'unspentRestricted' in gdash && n(gdash.totalReceived) >= 250000);

    /* THE GRANT'S OWN STATE, which nothing was driving. A grant moves from
       active to completed when the work is finished and to ACQUITTED when the
       funder has accepted the final report, and that last one is the state an
       auditor asks about: an unspent balance on an acquitted grant is money
       the council may have to give back. */
    const gStatus = await api('PATCH', `/api/grants/${grantId}/status`, { status: 'completed' }, tok);
    ok('A grant can be moved to completed', gStatus.status < 300, `status ${gStatus.status}`);
    ok('…and the register says so', (await G(`/api/grants/${grantId}`)).body?.status === 'completed');
    ok('…and on to ACQUITTED, which is the state that says the funder has accepted the final report',
      (await api('PATCH', `/api/grants/${grantId}/status`, { status: 'acquitted' }, tok)).status < 300
      && (await G(`/api/grants/${grantId}`)).body?.status === 'acquitted');
    ok('…and the unspent balance is still reported on an acquitted grant, because it may have to go back',
      near((await G(`/api/grants/${grantId}`)).body?.unspent, 160000));
    ok('A state the register does not have is refused, rather than written as free text',
      (await api('PATCH', `/api/grants/${grantId}/status`, { status: 'nearly_done' }, tok)).status === 400);
    ok('…and the grant is untouched by the refusal',
      (await G(`/api/grants/${grantId}`)).body?.status === 'acquitted');
    ok('Changing a grant\'s state needs the finance permission',
      (await api('PATCH', `/api/grants/${grantId}/status`, { status: 'active' })).status === 401);
    /* Put it back, so the register and the reserves section below read as they
       did before this block ran. */
    await api('PATCH', `/api/grants/${grantId}/status`, { status: 'active' }, tok);

    /* ---- TWO READS NOTHING WAS DRIVING ---------------------------------
     *
     * The years the statements can be produced for, which every statement
     * screen fills its dropdown from, and the cost allocation position, which
     * is what says whether the overhead pools have been cleared. */
    const stmtYears = await G('/api/statements/years');
    ok('The years the annual statements can be produced for read back',
      stmtYears.status === 200 && Array.isArray(stmtYears.body) && stmtYears.body.length > 0,
      `${(stmtYears.body || []).length} year(s)`);
    ok('…in most-recent-first order, with the current one marked',
      (stmtYears.body || []).some((y) => y.isCurrent === true)
      && (stmtYears.body || []).every((y, i, all) => i === 0 || all[i - 1].startDate >= y.startDate),
      JSON.stringify((stmtYears.body || []).map((y) => y.code)));
    const caSummary = await G('/api/cost-allocation/summary');
    ok('The cost allocation position reads back: the pools, the runs and what is still unallocated',
      caSummary.status === 200 && Array.isArray(caSummary.body?.pools)
      && typeof caSummary.body?.runs === 'number' && typeof caSummary.body?.outstandingPool === 'number',
      JSON.stringify(caSummary.body).slice(0, 140));
    ok('…and the outstanding figure is the sum of what is left in the pools, which is the number that must reach nil',
      Math.abs(Number(caSummary.body?.outstandingPool)
        - (caSummary.body?.pools || []).reduce((t, pl) => t + Math.max(0, Number(pl.poolBalance)), 0)) < 0.02,
      `${caSummary.body?.outstandingPool} outstanding`);
    ok('Neither answers a caller with no session',
      (await api('GET', '/api/statements/years')).status === 401
      && (await api('GET', '/api/cost-allocation/summary')).status === 401,
      'both refused');

    section('13g. Restricted reserves register (reconciles to 3200 / 3300)');
    let rv = (await G('/api/reserves')).body;
    ok('The reserves register is seeded with external & internal reserves', (rv || []).length >= 4 && rv.some((x) => x.reserveType === 'external') && rv.some((x) => x.reserveType === 'internal'));
    const aReserve = rv.find((x) => x.reserveType === 'external');
    ok('Each reserve reports opening / transfers / closing', 'opening' in aReserve && 'transfersTo' in aReserve && 'closing' in aReserve && near(aReserve.closing, aReserve.opening + aReserve.transfersTo - aReserve.transfersFrom));
    const openBefore = aReserve.closing;
    await api('POST', `/api/reserves/${aReserve.id}/transfer`, { movementType: 'transfer_to', amount: 50000, reason: 'Surplus transfer' }, tok);
    rv = (await G('/api/reserves')).body;
    const after = rv.find((x) => x.id === aReserve.id);
    ok('A transfer to the reserve increases its closing balance', near(after.closing, openBefore + 50000));
    const rrecon = (await G('/api/reserves/reconciliation')).body;
    ok('The reserves register reconciliation reports register vs GL control (3200/3300)', 'external' in rrecon && 'internal' in rrecon && 'totalRestricted' in rrecon && n(rrecon.totalRestricted) > 0);

    section('13h. Report exports (in-app preview HTML + Excel/CSV)');
    {
      const rget = (pth) => fetch(BASE + pth, { headers: { ...H, Authorization: 'Bearer ' + tok } });
      const coaCsv = await rget('/api/finance/reports/chart-of-accounts.csv'); const coaTxt = await coaCsv.text();
      ok('Chart of Accounts exports as CSV (Excel) with a header row + data', coaCsv.status === 200 && /Code,Name,Type/.test(coaTxt) && /\b1000\b/.test(coaTxt));
      ok('CSV is served as a downloadable text/csv attachment', /text\/csv/.test(coaCsv.headers.get('content-type') || '') && /attachment/.test(coaCsv.headers.get('content-disposition') || ''));
      const tbCsv = await rget('/api/finance/reports/trial-balance.csv'); const tbTxt = await tbCsv.text();
      ok('Trial Balance exports as CSV with Debit/Credit + a Total row', tbCsv.status === 200 && /Debit,Credit/.test(tbTxt) && /Total/.test(tbTxt));
      const glCsv = await rget('/api/finance/reports/general-ledger.csv');
      ok('General Ledger exports as CSV with a running balance column', glCsv.status === 200 && /Running balance/.test(await glCsv.text()));
      const bfCsv = await rget('/api/finance/reports/by-function.csv');
      ok('By-function exports as CSV with a Net result column', bfCsv.status === 200 && /Net result/.test(await bfCsv.text()));
      const coaHtml = await rget('/api/finance/reports/chart-of-accounts');
      ok('The HTML report preview still renders (for the in-app viewer)', coaHtml.status === 200 && /Chart of Accounts/.test(await coaHtml.text()));
      ok('Report CSV export requires finance permission (401 without auth)', (await fetch(BASE + '/api/finance/reports/chart-of-accounts.csv', { headers: H })).status === 401);
    }

    section('14. Access control');
    ok('Unauthenticated posting is refused', (await api('POST', '/api/finance/journals', { lines: [] })).status === 401);
    ok('Grants register requires finance permission', (await api('GET', '/api/grants')).status === 401);
    ok('Reserves register requires finance permission', (await api('GET', '/api/reserves')).status === 401);
    ok('Investment register requires finance permission', (await api('POST', '/api/investments', { institution: 'x', principal: 1, purchaseDate: `${Y1}-07-01` })).status === 401);
    ok('Borrowings register requires finance permission', (await api('GET', '/api/borrowings')).status === 401);
  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  FINANCE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The general ledger is working.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Finance self-test could not run:', e.message); process.exit(2); });
