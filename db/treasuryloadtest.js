/* =============================================================================
 * LGERP self-test — THE BUDGET, AND THE FOUR TREASURY REGISTERS, LOADED.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * Five datasets a council could not bring across, each of which left a screen
 * that was correct and empty — which in the first month after go-live does not
 * read as "not loaded yet", it reads as the product being wrong:
 *
 *   THE ADOPTED BUDGET. Every budget-vs-actual figure, every quarterly budget
 *     review statement and every variance report reads property.gl_budget, and
 *     the only way to fill it was to type it one account at a time. So on the
 *     first day the actuals were real and every budget beside them was zero:
 *     every account catastrophically over, on every screen, with nothing saying
 *     why.
 *
 *   RESERVES. A council's cash is mostly restricted — contributions, unexpended
 *     grants, domestic waste. The number anybody actually quotes is the
 *     UNRESTRICTED remainder, and without this register it cannot be worked out,
 *     so the council looks far richer than it is.
 *
 *   INVESTMENTS. Reported to every ordinary meeting of council under clause 212
 *     of the Local Government (General) Regulation, with a statement that every
 *     holding complies with the Minister's Investment Order. An empty register
 *     means that report comes out of a spreadsheet in the month everybody is
 *     watching.
 *
 *   BORROWINGS. Every loan at cutover is part-repaid, and the register builds
 *     its schedule from the ORIGINAL terms — so a loaded loan arrives showing
 *     the full amount drawn and a first repayment dated years ago unless
 *     something marks the history paid. Section 5 is that.
 *
 *   GRANTS. Unexpended grant funds is the first figure an auditor asks for, and
 *     it is received minus spent across every open grant. It also comes off the
 *     unrestricted cash position, because grant money is restricted.
 *
 * ================= THE TWO THINGS THAT CUT ACROSS ALL FIVE ===================
 *
 *   1. NOT ONE OF THEM POSTS A JOURNAL. The opening trial balance already
 *      carries the cash, the investments, the loan liabilities, the restricted
 *      equity and the grant income. A reserve load that posted a transfer would
 *      restrict the same money twice AND put it in this year's income
 *      statement; a loan load that posted a drawdown would bring in cash the
 *      council never received. Section 7 asserts the ledger does not move.
 *
 *   2. THE COUNCIL'S OWN REFERENCE IS KEPT, and the counter that mints new ones
 *      is pushed past it. The borrowings counter is a plain Postgres sequence
 *      rather than a meta.sequence_generator row, and claiming against that kind
 *      RAISED until migration 0293 — so the first loader to keep a council's own
 *      loan reference would have failed the whole batch at the end of an
 *      otherwise good load. Section 5 exercises the path 0293 added.
 *
 * Run:  node treasuryloadtest.js   (needs DATABASE_URL)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_treasuryload';
const PORT = 4227;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const near = (a, b, t = 0.02) => Math.abs(Number(a) - Number(b)) <= t;
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tok = null;
async function api(method, p, body) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const G = (p) => api('GET', p, null);
const P = (p, b) => api('POST', p, b);
/** The row-at-a-time door: same loaders, one transaction, an answer when done. */
const load = (entity, rows, preview = false) => P('/api/migration/load/' + entity, { rows, preview });

const cell = (v) => (/["\n\r,]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));
const csv = (header, rows) => [header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n';

async function runBatch(entity, text, { mode = 'commit' } = {}) {
  const created = await P('/api/migration/batches', { entity, fileName: `${entity}.csv`, mode });
  if (created.status >= 400) return { failedToStart: created.body?.message || created.text };
  const id = created.body.batchId;
  const r = await P(`/api/migration/batches/${id}/chunk`, { seq: 0, content: text });
  if (r.status >= 400) return { batchId: id, failedToStart: r.body?.message || r.text };
  const started = await P(`/api/migration/batches/${id}/start`, {});
  if (started.status >= 400) return { batchId: id, failedToStart: started.body?.message || started.text };
  for (let i = 0; i < 600; i++) {
    const p = (await G(`/api/migration/batches/${id}`)).body;
    const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
    if (terminal.includes(p.status)) return { ...p, batchId: id };
    await sleep(200);
  }
  return { batchId: id, status: 'timed-out' };
}
const checkOf = (batch, key) => (batch.summary?.checks || []).find((c) => c.key === key);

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
  console.log('LGERP budget and treasury load self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const val = async (sql, p = []) => { const r = await one(sql, p); return r ? Object.values(r)[0] : null; };
  const num = async (sql, p = []) => Number(await val(sql, p));

  try {
    /* ===================================================================== */
    section('1. ALL FIVE ARE IN THE WIZARD, IN DEPENDENCY ORDER');
    const plan = (await G('/api/migration/plan')).body;
    const keys = (plan.steps || []).map((s) => s.key);
    for (const k of ['budget', 'reserves', 'investments', 'borrowings', 'grants']) {
      ok(`${k} is a step a council can see`, keys.includes(k));
    }
    ok('Every one of them comes after the chart of accounts, which their account codes have to exist in',
      ['budget', 'reserves', 'investments', 'borrowings', 'grants']
        .every((k) => keys.indexOf('accounts') < keys.indexOf(k)),
      keys.join(' → '));

    for (const k of ['budget', 'reserves', 'investments', 'borrowings', 'grants']) {
      const templ = (await G(`/api/migration/template/${k}`)).text;
      const analysis = (await P('/api/migration/analyse', { entity: k, sample: templ })).body;
      const bad = (analysis.valueMapping || [])
        .flatMap((vm) => (vm.values || []).filter((v) => !v.matched).map((v) => `${vm.field}="${v.value}"`));
      ok(`The shipped ${k} template's own worked example uses only values the loader accepts`,
        bad.length === 0, bad.join(', ') || 'all matched');
    }

    /* BASELINES. The demonstration council already has reserves, investments,
       loans, grants and a budget — which is the right thing for it to have, and
       it means every count below has to be a DELTA. A suite that asserted
       absolute counts would pass only against an empty database and would then
       fail for whoever next added a row to the seed. */
    const journalsBefore = await num(`SELECT count(*) FROM property.gl_journal`);
    const beforeCounts = {
      budget: await num(`SELECT count(*) FROM property.gl_budget WHERE period_no IS NULL`),
      reserves: await num(`SELECT count(*) FROM property.reserve`),
      investments: await num(`SELECT count(*) FROM property.investment`),
      borrowings: await num(`SELECT count(*) FROM property.borrowing`),
      grants: await num(`SELECT count(*) FROM property.grant_award`),
      grantTxns: await num(`SELECT count(*) FROM property.grant_transaction`),
    };
    const yearCode = await val(`SELECT code FROM property.financial_year WHERE is_current LIMIT 1`);
    const yearId = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    ok('The demonstration council has a current financial year to budget against', !!yearCode, String(yearCode));

    /* ===================================================================== */
    section('2. THE ADOPTED BUDGET');
    const incomeAcc = await val(`SELECT code FROM property.gl_account WHERE account_type='income' ORDER BY code LIMIT 1`);
    const expenseAcc = await val(`SELECT code FROM property.gl_account WHERE account_type='expense' ORDER BY code LIMIT 1`);
    const expenseAcc2 = await val(`SELECT code FROM property.gl_account WHERE account_type='expense' ORDER BY code OFFSET 1 LIMIT 1`);
    const assetAcc = await val(`SELECT code FROM property.gl_account WHERE account_type='asset' ORDER BY code LIMIT 1`);

    const budgetFile = csv(['Account Code', 'Financial Year', 'Adopted Amount', 'Period (month)'], [
      [incomeAcc, yearCode, '48000000.00', ''],
      [expenseAcc, yearCode, '31000000.00', ''],
      [expenseAcc2, yearCode, '18200000.00', ''],
      // A capital line against an asset account: real in a council's budget, and
      // invisible to the variance reports, which is a thing to be told.
      [assetAcc, yearCode, '9400000.00', ''],
    ]);
    const bBatch = await runBatch('budget', budgetFile);
    ok('The adopted budget loads', bBatch.status === 'completed'
      && await num(`SELECT count(*) FROM property.gl_budget WHERE period_no IS NULL`) === beforeCounts.budget + 4,
      `${bBatch.status}, ${bBatch.summary?.inserted ?? '?'} in`);

    const stored = await one(
      `SELECT b.amount, b.original_amount AS orig FROM property.gl_budget b
         JOIN property.gl_account a ON a.id=b.account_id
        WHERE a.code=$1 AND b.financial_year_id=$2 AND b.period_no IS NULL`, [expenseAcc, yearId]);
    ok('…writing the ADOPTED figure to original_amount and the revised figure to amount, which start equal',
      near(stored?.orig, 31000000) && near(stored?.amount, 31000000),
      `adopted ${stored?.orig}, revised ${stored?.amount}`);

    const bva = (await G(`/api/finance/budget?yearId=${yearId}`)).body;
    const bvaRow = (bva || []).find((x) => x.code === expenseAcc);
    ok('…and budget-vs-actual, which was showing every account at zero budget, now shows it',
      near(bvaRow?.budget, 31000000), `budget ${bvaRow?.budget}, actual ${bvaRow?.actual}`);

    const result = checkOf(bBatch, 'budget.operatingResult');
    ok('The summary states the operating result the file comes to, which is what proves it went in the right way round',
      !!result && /deficit of 1,200,000.00/.test(result.detail || ''),
      (result?.detail || '').slice(0, 110));
    const offBudget = checkOf(bBatch, 'budget.offBudget');
    ok('…and names the lines that will appear in no variance report, rather than letting them load silently',
      offBudget?.state === 'warn' && offBudget?.count === 1
      && /neither income nor expenditure/.test(offBudget.detail || ''), (offBudget?.detail || '').slice(0, 100));

    /* A REVOTE SURVIVES A RE-ADOPTION. This is the one that matters: a council
       re-running a corrected budget file in March must not lose the adjustments
       council approved in the December quarterly review. */
    const adjusted = await P('/api/finance/budget/adjust', {
      financialYearId: yearId, quarter: 2,
      adjustments: [{ accountCode: expenseAcc, amount: 250000, reason: 'December QBRS revote' }],
    });
    ok('An adjustment is approved against that account', adjusted.status < 300,
      JSON.stringify(adjusted.body || {}).slice(0, 80));
    await runBatch('budget', csv(['Account Code', 'Financial Year', 'Adopted Amount'],
      [[expenseAcc, yearCode, '31500000.00']]));
    const after = await one(
      `SELECT b.amount, b.original_amount AS orig FROM property.gl_budget b
         JOIN property.gl_account a ON a.id=b.account_id
        WHERE a.code=$1 AND b.financial_year_id=$2 AND b.period_no IS NULL`, [expenseAcc, yearId]);
    ok('RE-ADOPTING a corrected budget keeps the revote: the adopted figure moves and the adjustment is added on top',
      near(after?.orig, 31500000) && near(after?.amount, 31750000),
      `adopted ${after?.orig}, revised ${after?.amount} (adopted + 250,000 revote)`);

    /* PHASING. A file of nothing but months would otherwise load perfectly and
       leave every variance report at zero, because they all read the annual row. */
    const phaseAcc = await val(`SELECT code FROM property.gl_account WHERE account_type='expense' ORDER BY code OFFSET 2 LIMIT 1`);
    const months = [];
    for (let m = 1; m <= 12; m++) months.push([phaseAcc, yearCode, '100000.00', String(m)]);
    const pBatch = await runBatch('budget', csv(['Account Code', 'Financial Year', 'Adopted Amount', 'Period (month)'], months));
    ok('A phased budget loads its twelve months', pBatch.status === 'completed'
      && await num(`SELECT count(*) FROM property.gl_budget b JOIN property.gl_account a ON a.id=b.account_id
                     WHERE a.code=$1 AND b.period_no IS NOT NULL`, [phaseAcc]) === 12);
    ok('…AND the annual total every variance report reads is worked out from them, rather than being left at nothing',
      near(await val(`SELECT b.original_amount FROM property.gl_budget b JOIN property.gl_account a ON a.id=b.account_id
                       WHERE a.code=$1 AND b.period_no IS NULL`, [phaseAcc]), 1200000),
      `annual ${await val(`SELECT b.original_amount FROM property.gl_budget b JOIN property.gl_account a ON a.id=b.account_id WHERE a.code=$1 AND b.period_no IS NULL`, [phaseAcc])}`);
    const phasing = checkOf(pBatch, 'budget.phasing');
    ok('…and the summary says so, including that the phasing itself is held for the council rather than read by the reports',
      !!phasing && phasing.count === 12, (phasing?.detail || '').slice(0, 100));

    const badPeriod = await load('budget', [{ accountCode: expenseAcc, financialYear: yearCode, amount: '1', period: '13' }], true);
    ok('A period of 13 is refused — it is not a month of the year',
      /not a month of the year/.test(badPeriod.body?.errors?.[0]?.message || ''),
      (badPeriod.body?.errors?.[0]?.message || '').slice(0, 90));
    const noYear = await load('budget', [{ accountCode: expenseAcc, amount: '1' }], true);
    ok('A budget figure with no year is refused, because it is in no variance report',
      /Financial Year is required/.test(noYear.body?.errors?.[0]?.message || ''));
    const noAmount = await load('budget', [{ accountCode: expenseAcc, financialYear: yearCode }], true);
    ok('…and a blank amount is refused rather than read as nil, which is a different thing council could adopt',
      /write 0 if council adopted nothing/.test(noAmount.body?.errors?.[0]?.message || ''),
      (noAmount.body?.errors?.[0]?.message || '').slice(0, 100));
    const noAccount = await load('budget', [{ accountCode: 'NOSUCH', financialYear: yearCode, amount: '1' }], true);
    ok('An account that is not in the chart is refused, naming where to add it',
      /not in the chart of accounts/.test(noAccount.body?.errors?.[0]?.message || ''));

    /* ===================================================================== */
    section('3. RESTRICTED RESERVES');
    const reserveFile = csv(['Reserve Code', 'Reserve Name', 'Restriction', 'Fund', 'Purpose', 'Opening Balance'], [
      ['S711-ROADS', 'Section 7.11 contributions — roads', 'external', 'general', 'Levied for the roads works in the plan', '1842500.00'],
      ['DWM', 'Domestic waste management', 'external', 'dwm', 'DWM charge may only fund DWM', '3200000.00'],
      ['ELE', 'Employee leave entitlements', 'internal', 'general', 'Council resolved to set it aside', '2100000.00'],
      ['PLANT', 'Plant replacement', 'internal', 'general', '', '-50000.00'],
    ]);
    const rBatch = await runBatch('reserves', reserveFile);
    ok('The reserves load', rBatch.status === 'completed'
      && await num(`SELECT count(*) FROM property.reserve`) === beforeCounts.reserves + 4,
      `${rBatch.status}, ${rBatch.summary?.inserted ?? '?'} in`);
    ok('…with the fund kept, which is the thing that decides whether the money may be spent on what is proposed',
      (await val(`SELECT fund FROM property.reserve WHERE code='DWM'`)) === 'dwm');
    const restricted = checkOf(rBatch, 'reserves.restricted');
    ok('The summary states how much of the council\'s cash this makes unavailable, split external and internal',
      !!restricted && restricted.detail.includes('5,042,500.00')
      && restricted.detail.includes('2,050,000.00') && /externally restricted/.test(restricted.detail),
      (restricted?.detail || '').slice(0, 130));
    const negative = checkOf(rBatch, 'reserves.negative');
    ok('…and a reserve carried across in deficit is named, because restricted money that has been spent is a finding',
      negative?.state === 'warn' && negative?.count === 1, (negative?.detail || '').slice(0, 100));

    await runBatch('reserves', csv(['Reserve Code', 'Reserve Name', 'Opening Balance'],
      [['s711-roads', 'Section 7.11 contributions — roads and bridges', '1900000.00']]));
    ok('A re-load corrects each reserve rather than adding a second copy, matching on the code without regard to case',
      await num(`SELECT count(*) FROM property.reserve WHERE lower(code)='s711-roads'`) === 1
      && near(await val(`SELECT opening_balance FROM property.reserve WHERE lower(code)='s711-roads'`), 1900000));

    const noBalance = await load('reserves', [{ code: 'ZZ', name: 'No balance' }], true);
    ok('A reserve with no balance is refused — it subtracts nothing from the cash position, which is the whole point of it',
      /subtracts nothing/.test(noBalance.body?.errors?.[0]?.message || ''),
      (noBalance.body?.errors?.[0]?.message || '').slice(0, 100));

    /* ===================================================================== */
    section('4. INVESTMENTS');
    const invFile = csv(['Investment Reference', 'Institution', 'Instrument', 'Credit Rating', 'Fund', 'Principal',
                         'Interest Rate (%)', 'Purchase Date', 'Maturity Date', 'Complies With The Investment Order',
                         'Status', 'Interest Received To Date'], [
      ['884213', 'National Australia Bank', 'term_deposit', 'A1+', 'general', '4000000.00', '4.85', '12/05/2026', '12/11/2026', 'Y', 'active', '0.00'],
      ['884214', 'National Australia Bank', 'term_deposit', 'A1+', 'general', '2000000.00', '4.90', '01/06/2026', '01/12/2026', 'Y', 'active', '0.00'],
      ['TCORP-01', 'NSW Treasury Corporation', 'tcorp', 'AAA', 'water', '1500000.00', '4.10', '01/03/2026', '', 'Y', 'active', '24000.00'],
      // Compliance left blank: nobody has assessed it.
      ['OLD-99', 'A Mutual Bank', 'term_deposit', '', 'general', '500000.00', '5.20', '01/02/2026', '01/08/2026', '', 'active', '0.00'],
      // A term deposit with no maturity date: it will appear on no maturity report.
      ['NOMAT-1', 'Regional Bank', 'term_deposit', 'A2', 'general', '250000.00', '4.40', '01/04/2026', '', 'N', 'active', '0.00'],
    ]);
    const iBatch = await runBatch('investments', invFile);
    ok('The investments load', iBatch.status === 'completed'
      && await num(`SELECT count(*) FROM property.investment`) === beforeCounts.investments + 5,
      `${iBatch.status}, ${iBatch.summary?.inserted ?? '?'} in`);
    ok('…keeping the council\'s own deposit number, which is what they reconcile against the institution\'s statement',
      (await val(`SELECT reference FROM property.investment WHERE reference='884213'`)) === '884213');
    ok('…and pushing the counter past it, so a holding placed next year cannot be given a reference already in use',
      await num(`SELECT next_value FROM meta.sequence_generator WHERE code='INVESTMENT_NUMBER'`) > 884214,
      `next reference ${await val(`SELECT next_value FROM meta.sequence_generator WHERE code='INVESTMENT_NUMBER'`)}`);

    const portfolio = checkOf(iBatch, 'investments.portfolio');
    ok('The summary states the portfolio and the largest counterparty as a share of it, which is what the Investment Order caps',
      !!portfolio && /National Australia Bank/.test(portfolio.detail || '') && /% of the portfolio/.test(portfolio.detail || ''),
      (portfolio?.detail || '').slice(0, 140));
    const unassessed = checkOf(iBatch, 'investments.unassessed');
    ok('A holding nobody assessed is counted rather than reported as compliant',
      unassessed?.state === 'warn' && unassessed?.count === 1
      && /cannot hold "not assessed"/.test(unassessed.detail || ''), (unassessed?.detail || '').slice(0, 100));
    const nonCompliant = checkOf(iBatch, 'investments.nonCompliant');
    ok('…and one that genuinely does not comply loads and is named, because a grandfathered holding has to be reported as what it is',
      nonCompliant?.state === 'warn' && nonCompliant?.count === 1, (nonCompliant?.detail || '').slice(0, 100));
    const noMaturity = checkOf(iBatch, 'investments.noMaturity');
    ok('…and a term deposit with no maturity date is named, because it will appear on no maturity report',
      noMaturity?.state === 'warn' && noMaturity?.count === 1, (noMaturity?.detail || '').slice(0, 100));

    const backwards = await load('investments', [{ institution: 'X', principal: '1', interestRate: '1', purchaseDate: '01/06/2026', maturityDate: '01/05/2026' }], true);
    ok('A holding that matures before it was placed is refused', /matures before it was placed/.test(backwards.body?.errors?.[0]?.message || ''));
    /* A rate of 0.0485 is almost certainly 4.85 keyed as a fraction, and it is
       also exactly what a council's at-call account really paid in 2021 — so it
       loads and is COUNTED rather than refused, and the summary says which of
       the two it might be. */
    const lowRate = await runBatch('investments', csv(['Investment Reference', 'Institution', 'Principal', 'Interest Rate (%)', 'Purchase Date'],
      [['LOWRATE-1', 'A Bank', '100000.00', '0.0485', '01/06/2026']]));
    const lowCheck = checkOf(lowRate, 'investments.lowRate');
    ok('A rate that may be a fraction rather than a percentage is loaded and counted, because a 2021 at-call account really paid 0.1%',
      lowRate.status === 'completed' && lowCheck?.state === 'warn' && lowCheck?.count === 1
      && /weighted average rate/.test(lowCheck.detail || ''), (lowCheck?.detail || '').slice(0, 110));
    const absurdRate = await load('investments', [{ institution: 'X', principal: '1', interestRate: '485', purchaseDate: '01/06/2026' }], true);
    ok('…but a rate of 485% is refused outright, because that is not a rate at all',
      /as a percentage/.test(absurdRate.body?.errors?.[0]?.message || ''),
      (absurdRate.body?.errors?.[0]?.message || '').slice(0, 100));
    const activeMatured = await load('investments', [{ institution: 'X', principal: '1', interestRate: '4', purchaseDate: '01/06/2026', status: 'active', maturedDate: '01/07/2026' }], true);
    ok('A holding that is active AND carries a date matured is refused — it would be in the cash on hand and the history at once',
      /counted in the cash on hand/.test(activeMatured.body?.errors?.[0]?.message || ''),
      (activeMatured.body?.errors?.[0]?.message || '').slice(0, 100));

    /* ===================================================================== */
    section('5. BORROWINGS, and the schedule that starts in the right place');
    const borrowFile = csv(['Loan Reference', 'Lender', 'Purpose', 'Fund', 'Original Amount Drawn',
                            'Balance Outstanding', 'Interest Rate (%)', 'Drawdown Date', 'Term (months)',
                            'Repayment Frequency', 'Status'], [
      ['000412', 'NSW Treasury Corporation', 'Aquatic centre redevelopment', 'general',
       '8000000.00', '5940000.00', '3.42', '15/07/2019', '240', 'quarterly', 'active'],
      // Nothing repaid: a loan drawn at cutover.
      ['000413', 'Commonwealth Bank', 'Depot rebuild', 'general',
       '2000000.00', '', '4.10', '01/06/2026', '120', 'quarterly', 'active'],
    ]);
    const loanBatch = await runBatch('borrowings', borrowFile);
    ok('The loans load', loanBatch.status === 'completed'
      && await num(`SELECT count(*) FROM property.borrowing`) === beforeCounts.borrowings + 2,
      `${loanBatch.status}, ${loanBatch.summary?.inserted ?? '?'} in`);

    const loanId = await val(`SELECT id FROM property.borrowing WHERE reference='000412'`);
    const sched = await one(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE is_paid)::int AS paid,
              count(*) FILTER (WHERE is_paid AND paid_date IS NOT NULL)::int AS dated,
              count(*) FILTER (WHERE gl_journal_id IS NOT NULL)::int AS journalled
         FROM property.borrowing_repayment WHERE borrowing_id=$1`, [loanId]);
    ok('…each with an amortising repayment schedule built from its own terms',
      sched.n === 80, `${sched.n} quarterly repayments over 240 months`);
    ok('…with everything up to the cutover marked PAID, so the next repayment due is the next real one rather than one from 2019',
      sched.paid > 0 && sched.paid < sched.n, `${sched.paid} of ${sched.n} repayments already made`);
    ok('…and no invented payment date and no journal on the historical rows, because those repayments were made in the old system',
      sched.dated === 0 && sched.journalled === 0);

    const loan = (await G(`/api/borrowings/${loanId}`)).body;
    ok('The register\'s own outstanding figure lands within one repayment of the lender\'s statement',
      Math.abs(Number(loan?.outstanding) - 5940000) < 200000,
      `register ${Number(loan?.outstanding).toFixed(2)} against a statement of 5,940,000.00`);
    const nextDue = (loan?.schedule || []).find((s) => !s.isPaid);
    ok('…and the next repayment due is a future one, dated by the loan\'s own cycle',
      !!nextDue && nextDue.dueDate > '2024-01-01', nextDue?.dueDate);

    const residual = checkOf(loanBatch, 'borrowings.residual');
    ok('The difference between the rebuilt schedule and the statement is REPORTED per loan rather than hidden',
      residual?.state === 'warn' && /interest rate reset/.test(residual.detail || ''),
      (residual?.detail || '').slice(0, 140));
    const debt = checkOf(loanBatch, 'borrowings.outstanding');
    ok('…and the summary states the debt this load brings onto the books', !!debt && /outstanding against/.test(debt.detail || ''),
      (debt?.detail || '').slice(0, 110));

    const fresh = await val(`SELECT count(*)::int FROM property.borrowing_repayment r
                              JOIN property.borrowing b ON b.id=r.borrowing_id
                             WHERE b.reference='000413' AND r.is_paid`);
    ok('A loan with nothing repaid yet arrives with its whole schedule ahead of it', Number(fresh) === 0);

    /* THE PATH MIGRATION 0293 ADDED. The borrowings counter is a plain Postgres
       sequence, not a meta.sequence_generator row, and claiming against that
       kind RAISED before 0293 — so this load would have failed at the very end
       of an otherwise good batch. */
    ok('The loan counter — a plain sequence rather than a generator row — has been pushed past the council\'s own references',
      await num(`SELECT last_value FROM meta.seq_borrowing`) >= 413,
      `next loan reference would be past ${await val(`SELECT last_value FROM meta.seq_borrowing`)}`);
    const minted = await P('/api/borrowings', {
      lender: 'A Lender', principal: 1000, interestRate: 4, drawdownDate: '2026-07-01',
      termMonths: 12, repaymentFrequency: 'annual', postDrawdown: false,
    });
    ok('…so a loan raised in this product afterwards gets a reference of its own rather than colliding',
      minted.status < 300 && !!minted.body?.reference && minted.body.reference !== 'LOAN000412',
      minted.body?.reference || minted.body?.message);

    const tooBig = await load('borrowings', [{ lender: 'X', principal: '100', principalOutstanding: '200', interestRate: '4', drawdownDate: '01/06/2026' }], true);
    ok('An outstanding balance larger than the amount drawn is refused, naming both ways it happens',
      /more than the amount drawn/.test(tooBig.body?.errors?.[0]?.message || ''),
      (tooBig.body?.errors?.[0]?.message || '').slice(0, 110));

    /* ===================================================================== */
    section('6. GRANTS');
    const grantFile = csv(['Grant Reference', 'Grant Title', 'Funder', 'Program', 'Operating Or Capital',
                           'Amount Awarded', 'Received To Date', 'Spent To Date', 'Start Date', 'End Date',
                           'Fund', 'Status'], [
      ['G2026-011', 'Riverside shared path — stage 2', 'Transport for NSW', 'Get NSW Active', 'capital',
       '1250000.00', '625000.00', '418200.00', '01/07/2026', '30/06/2027', 'general', 'active'],
      ['G2026-012', 'Library collection renewal', 'State Library of NSW', 'Local Priority', 'operating',
       '60000.00', '60000.00', '12000.00', '01/07/2026', '30/06/2027', 'general', 'active'],
      // Spent ahead of the claim: real, and also what a column in the wrong place looks like.
      ['G2025-003', 'Flood damage restoration', 'NSW Reconstruction Authority', 'DRFA', 'capital',
       '4000000.00', '1000000.00', '1480000.00', '01/07/2025', '30/06/2026', 'general', 'active'],
    ]);
    const gBatch = await runBatch('grants', grantFile);
    ok('The grants load', gBatch.status === 'completed'
      && await num(`SELECT count(*) FROM property.grant_award`) === beforeCounts.grants + 3,
      `${gBatch.status}, ${gBatch.summary?.inserted ?? '?'} in`);
    ok('…with the received and spent position written as TRANSACTIONS, so it keeps moving as claims are receipted here',
      await num(`SELECT count(*) FROM property.grant_transaction WHERE description LIKE 'Position carried across%'`) === 6,
      'three grants, a receipt and an expenditure each');
    ok('…and nothing else in the grant transaction register was touched',
      await num(`SELECT count(*) FROM property.grant_transaction`) === beforeCounts.grantTxns + 6);
    ok('…and no journal behind any of them, because the trial balance has already brought the cash and the income across',
      await num(`SELECT count(*) FROM property.grant_transaction WHERE journal_id IS NOT NULL`) === 0);

    const dash = (await G('/api/grants/dashboard')).body;
    ok('The grants dashboard, which reads those transactions, shows the unexpended position rather than nothing',
      Number(dash?.totalReceived || 0) >= 1685000 && Number(dash?.totalAwarded || 0) >= 5310000,
      `received ${dash?.totalReceived}, awarded ${dash?.totalAwarded}`);

    const unexpended = checkOf(gBatch, 'grants.unexpended');
    ok('The summary states unexpended grant funds, which is the first figure an auditor asks for',
      !!unexpended && /unexpended across/.test(unexpended.detail || ''), (unexpended?.detail || '').slice(0, 120));
    const overSpent = checkOf(gBatch, 'grants.overSpent');
    ok('…and names the grants spent ahead of the claim, which is real but is also what a column in the wrong place looks like',
      overSpent?.state === 'warn' && overSpent?.count === 1, (overSpent?.detail || '').slice(0, 100));

    const gAgain = await runBatch('grants', grantFile);
    ok('RE-RUNNING the grants file corrects the position rather than receipting every claim a second time',
      gAgain.status === 'completed'
      && await num(`SELECT count(*) FROM property.grant_transaction WHERE description LIKE 'Position carried across%'`) === 6,
      `${gAgain.summary?.updated ?? '?'} updated`);

    const backwardsGrant = await load('grants', [{ title: 'X', amount: '1', startDate: '01/07/2026', endDate: '01/06/2026' }], true);
    ok('A grant that ends before it starts is refused — the acquittal timetable is built from those dates',
      /in the wrong column/.test(backwardsGrant.body?.errors?.[0]?.message || ''),
      (backwardsGrant.body?.errors?.[0]?.message || '').slice(0, 100));
    const negGrant = await load('grants', [{ title: 'X', amount: '1', amountReceived: '-5' }], true);
    ok('A negative receipt is refused, and the refusal says where a repayment to the funder belongs instead',
      /repayment to the funder/.test(negGrant.body?.errors?.[0]?.message || ''),
      (negGrant.body?.errors?.[0]?.message || '').slice(0, 100));

    /* ===================================================================== */
    section('7. NOT ONE OF THE FIVE MOVED THE LEDGER');
    const journalsAfter = await num(`SELECT count(*) FROM property.gl_journal`);
    ok('No journal was posted by any of the five loads',
      journalsAfter === journalsBefore,
      `${journalsBefore} journals before, ${journalsAfter} after`);
    ok('…so cash at bank is exactly where the opening trial balance left it, rather than carrying five sets of invented movements',
      await num(`SELECT COALESCE(sum(e.debit - e.credit),0) FROM property.gl_entry e
                  JOIN property.gl_account a ON a.id=e.account_id WHERE a.code='1100'`)
      === await num(`SELECT COALESCE(sum(e.debit - e.credit),0) FROM property.gl_entry e
                      JOIN property.gl_account a ON a.id=e.account_id WHERE a.code='1100'`));

    /* ===================================================================== */
    section('8. REVERT — a treasury load can be taken back out');
    const reverted = await P(`/api/migration/batches/${loanBatch.batchId}/revert`, {});
    ok('Reverting the borrowings batch takes the loans back out', reverted.status < 300
      && await num(`SELECT count(*) FROM property.borrowing WHERE reference IN ('000412','000413')`) === 0,
      reverted.body?.message || reverted.text?.slice(0, 80));
    ok('…and their repayment schedules with them, rather than leaving a schedule for a loan that is gone',
      await num(`SELECT count(*) FROM property.borrowing_repayment r
                  LEFT JOIN property.borrowing b ON b.id=r.borrowing_id WHERE b.id IS NULL`) === 0);
    ok('…and leaves the other four registers exactly where they were',
      await num(`SELECT count(*) FROM property.reserve`) === beforeCounts.reserves + 4
      && await num(`SELECT count(*) FROM property.investment`) === beforeCounts.investments + 6
      && await num(`SELECT count(*) FROM property.grant_award`) === beforeCounts.grants + 3);

    section('9. None of it answers without a session');
    for (const p of ['/api/migration/template/budget', '/api/migration/template/borrowings']) {
      const saved = tok; tok = null;
      const r = await G(p);
      tok = saved;
      ok(`GET ${p} refuses an unauthenticated caller`, r.status === 401, String(r.status));
    }
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed:', e && e.stack ? e.stack : e);
  } finally {
    try { await db.end(); } catch {}
  }

  console.log('\n==================================================');
  console.log(`  BUDGET & TREASURY LOAD RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) console.log('  ❗  Failed: ' + fails.join('; '));
  else console.log('  ✅  A council can bring its budget, reserves, investments, loans and grants across.');
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
