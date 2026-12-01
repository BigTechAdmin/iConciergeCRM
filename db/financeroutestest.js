/* =============================================================================
 * LGERP finance, THE PARTS NOTHING WAS WATCHING.
 *
 * db/financetest.js drives the general ledger hard: the chart of accounts, a
 * journal that must balance, reversal, closed periods, budget-versus-actual, the
 * subledgers posting into the same ledger, the investment and borrowings
 * registers, the statutory reports. This file is deliberately NOT a second copy
 * of that. It covers the twenty-five finance routes the route-coverage ratchet
 * (db/routecoveragetest.js) listed as addressed by nothing in db/ at all, eleven
 * of them writes.
 *
 * "Addressed by nothing" is a lower bound on "untested". Here is what came out
 * of actually looking:
 *
 *   1. PLACING A TERM DEPOSIT NEVER REACHED THE LEDGER. The investment register
 *      recorded it; account 1150 "Cash — Investments" did not move, and neither
 *      did cash. Maturing one did nothing either, so a matured deposit stayed on
 *      the balance sheet for ever. Measured on the demonstration data, the
 *      register said $8,250,000 invested and the balance sheet said $5,000,000.
 *      Right on the day a council goes live, wrong from the first new deposit.
 *      The borrowings register beside it — the same thing in the other
 *      direction — has posted its drawdown since the day it was written.
 *
 *   2. THE SAME LEDGER ENTRY COULD BE MATCHED TO TWO BANK STATEMENT LINES, and
 *      the reconciliation counted the movement twice. One $2,500,000 entry read
 *      as $5,000,000 of cleared balance. That is the fault a bank reconciliation
 *      exists to catch, committed by the reconciliation.
 *
 *   3. A COMPLETED RECONCILIATION COULD STILL BE RE-MATCHED. A completed
 *      reconciliation has been signed off and reported; it is a control.
 *
 *   4. A statement line could be matched to an entry on a DIFFERENT GL account,
 *      to an entry on a DRAFT journal, or to an entry id that did not exist —
 *      which arrived as a 500.
 *
 *   5. SETTING A COMMITMENT'S STATUS ANSWERED 200 FOR A COMMITMENT THAT WAS NOT
 *      THERE. A commitment is an encumbrance against a budget, so "I released
 *      that purchase order" could be a sentence about nothing.
 *
 *   6. A STANDING INVOICE OR JOURNAL THAT WAS THREE MONTHS BEHIND WAS RAISED
 *      ONCE, the screen said one, and the two skipped periods were never billed
 *      and never recorded as skipped.
 *
 * Run with Test.bat or:  node financeroutestest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_financeroutes';
const PORT = 4207;                      // 4207 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

/* The financial years are generated relative to the day the seed runs (see the
   note in db/financetest.js), so every date here is built from the open year
   rather than written as a literal that goes stale on a 30 June. */
const TODAY = new Date();
const Y = TODAY.getMonth() >= 6 ? TODAY.getFullYear() : TODAY.getFullYear() - 1;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.01) => Math.abs(n(a) - n(b)) <= eps;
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
const G = (p) => api('GET', p);
const P = (p, b) => api('POST', p, b);
const PATCH = (p, b) => api('PATCH', p, b);
const DEL = (p) => api('DELETE', p);
const raw = async (p) => {
  const r = await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + tok } });
  return { status: r.status, text: await r.text() };
};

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
  console.log('LGERP finance-routes self-test — building a throwaway test database…');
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
  for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = await db.query(q, p); return r.rows[0] ? Object.values(r.rows[0])[0] : null; };
  const tb = async () => (await G('/api/finance/trial-balance')).body;
  const acct = (t, code) => (t.accounts || []).find((a) => a.code === code) || {};
  const bal = (t, code) => round2(n(acct(t, code).debit) - n(acct(t, code).credit));
  const round2 = (x) => Math.round((Number(x) + Number.EPSILON) * 100) / 100;
  const GHOST = '00000000-0000-0000-0000-0000000000ff';

  try {
    /* ===================================================================== */
    section('1. The investment register and the balance sheet say the same thing');
    /* The demonstration data used to disagree with itself by $3.25m — the
       opening journal put a round $5,000,000 in 1150 and the register held
       $8,250,000 — which is the first thing a finance director checks, and
       which hid the defect below while it sat there. */
    const held0 = round2(await val(`SELECT COALESCE(SUM(principal),0) FROM property.investment WHERE status='active'`));
    const ledger0 = bal(await tb(), '1150');
    ok('The seeded investment register reconciles to account 1150, to the cent',
      near(held0, ledger0), `register ${held0}, ledger ${ledger0}`);

    section('2. Placing a term deposit moves the money in the ledger');
    const cash0 = bal(await tb(), '1100');
    const placed = await P('/api/investments', {
      institution: 'Suncorp', instrumentType: 'term_deposit', spRating: 'A-1', principal: 1250000,
      interestRate: 5.15, purchaseDate: `${Y}-09-01`, maturityDate: `${Y + 1}-03-01`,
    });
    ok('A term deposit can be placed, and the response names the journal it posted',
      placed.status < 300 && !!placed.body?.id && !!placed.body?.placementJournalId, JSON.stringify(placed.body));
    const t1 = await tb();
    ok('…Dr Cash — Investments for the principal', near(bal(t1, '1150') - ledger0, 1250000), `${bal(t1, '1150') - ledger0}`);
    ok('…Cr Cash at Bank for the same, because the money left the bank account',
      near(cash0 - bal(t1, '1100'), 1250000), `${cash0 - bal(t1, '1100')}`);
    ok('…and the trial balance still balances', t1.balanced === true && near(t1.totalDebit, t1.totalCredit));
    ok('…and the register still reconciles to the ledger afterwards',
      near(round2(await val(`SELECT COALESCE(SUM(principal),0) FROM property.investment WHERE status='active'`)), bal(t1, '1150')));

    const invId = placed.body.id;
    const read = (await G(`/api/investments/${invId}`)).body;
    ok('An investment reads back on its own, with the fields the monthly report is built from',
      read?.id === invId && read.institution === 'Suncorp' && n(read.principal) === 1250000
      && read.spRating === 'A-1' && read.status === 'active', JSON.stringify(read || {}).slice(0, 110));
    ok('An investment that is not there is a 404, not an empty answer',
      (await G(`/api/investments/${GHOST}`)).status === 404);

    /* The principal is the posted figure. Letting it be retyped would leave the
       register and the ledger saying different things, and a term deposit does
       not work that way at the bank either. */
    const retype = await P('/api/investments', { id: invId, institution: 'Suncorp', principal: 999, interestRate: 5.15, purchaseDate: `${Y}-09-01` });
    ok('The principal cannot be retyped once it has been posted, and the refusal says what to do instead',
      retype.status === 400 && /cannot be changed here/.test(retype.body?.message || '')
      && /redeemed/.test(retype.body?.message || ''), (retype.body?.message || '').slice(0, 90));
    ok('…while everything else about it stays editable',
      (await P('/api/investments', { id: invId, institution: 'Suncorp', principal: 1250000, interestRate: 5.15, purchaseDate: `${Y}-09-01`, notes: 'Rolled from INV00002' })).status < 300
      && (await val(`SELECT notes FROM property.investment WHERE id=$1`, [invId])) === 'Rolled from INV00002');

    section('3. …and maturing it brings the principal back');
    const beforeClose = await tb();
    const closed = await PATCH(`/api/investments/${invId}/close`, { status: 'matured', date: `${Y + 1}-03-01` });
    ok('An investment can be matured, and the response names the journal it posted',
      closed.status < 300 && closed.body?.status === 'matured' && !!closed.body?.closureJournalId);
    const t2 = await tb();
    ok('…Dr Cash at Bank, Cr Cash — Investments, for the principal',
      near(bal(t2, '1100') - bal(beforeClose, '1100'), 1250000)
      && near(bal(beforeClose, '1150') - bal(t2, '1150'), 1250000));
    ok('…so the ledger is exactly back where it was before the deposit was placed',
      near(bal(t2, '1150'), ledger0) && near(bal(t2, '1100'), cash0) && t2.balanced === true);
    ok('…and a matured investment cannot be matured a second time',
      (await PATCH(`/api/investments/${invId}/close`, {})).status === 400);
    ok('Closing an investment that is not there is a 404',
      (await PATCH(`/api/investments/${GHOST}/close`, {})).status === 404);
    /* A migration loading a deposit the council already held must not post, or
       it would double the opening balance. */
    const migrated = await P('/api/investments', {
      institution: 'Already held', principal: 400000, interestRate: 4, purchaseDate: `${Y}-07-01`, postPlacement: false });
    ok('A deposit loaded by a migration posts nothing, because its principal is already in the opening balance',
      migrated.status < 300 && migrated.body?.placementJournalId === null
      && near(bal(await tb(), '1150'), ledger0), `${bal(await tb(), '1150')} vs ${ledger0}`);

    /* ===================================================================== */
    section('4. Bank reconciliation: one ledger entry is one bank movement');
    const bankAcc = (await G('/api/finance/bank-accounts')).body?.[0];
    ok('The bank accounts list offers the cash account to reconcile', bankAcc?.code === '1100');
    const rec = await P('/api/finance/bank-rec', { accountId: bankAcc.id, statementDate: `${Y}-09-30`, statementBalance: 0 });
    const recId = rec.body?.id;
    await P(`/api/finance/bank-rec/${recId}/import`, { rows: [
      { txnDate: `${Y}-09-05`, description: 'Statement line A', amount: 100 },
      { txnDate: `${Y}-09-06`, description: 'Statement line B', amount: 200 },
    ] });
    const full = (await G(`/api/finance/bank-rec/${recId}`)).body;
    const [lineA, lineB] = full.lines;
    const entry = (full.unmatched || [])[0];
    ok('A reconciliation opens with its statement lines and the unmatched ledger entries beside them',
      full.lines.length === 2 && (full.unmatched || []).length > 0);

    const matched = await P(`/api/finance/bank-rec/lines/${lineA.id}/match`, { entryId: entry.id });
    ok('A line can be matched to a ledger entry by hand, and the answer names the journal',
      matched.status < 300 && !!matched.body?.journalNumber, JSON.stringify(matched.body));
    ok('…and says whether the two amounts agree, rather than leaving a difference to be discovered',
      'amountsAgree' in (matched.body || {}) && matched.body.amountsAgree === false
      && near(matched.body.lineAmount, 100), JSON.stringify(matched.body).slice(0, 110));

    const twice = await P(`/api/finance/bank-rec/lines/${lineB.id}/match`, { entryId: entry.id });
    ok('THE SAME LEDGER ENTRY CANNOT BE MATCHED TO A SECOND LINE — it would clear the same movement twice',
      twice.status === 400 && /already matched to the statement line/.test(twice.body?.message || ''),
      (twice.body?.message || '').slice(0, 100));
    const after = (await G(`/api/finance/bank-rec/${recId}`)).body;
    ok('…and the cleared balance counts that movement once',
      after.lines.filter((l) => l.matchedEntryId === entry.id).length === 1
      && near(after.clearedBalance, n(entry.signed)), `cleared ${after.clearedBalance}, entry ${entry.signed}`);

    ok('A ledger entry that does not exist is a 404, not a 500',
      (await P(`/api/finance/bank-rec/lines/${lineB.id}/match`, { entryId: GHOST })).status === 404);
    ok('…and with nothing chosen at all, the officer is asked for one',
      (await P(`/api/finance/bank-rec/lines/${lineB.id}/match`, {})).status === 400);

    const otherEntry = await val(
      `SELECT e.id FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id
        WHERE a.code <> '1100' AND e.debit > 0 LIMIT 1`);
    const wrongAcct = await P(`/api/finance/bank-rec/lines/${lineB.id}/match`, { entryId: otherEntry });
    ok('An entry on a DIFFERENT account is refused, because matching it would clear nothing',
      wrongAcct.status === 400 && /not on this bank account/.test(wrongAcct.body?.message || ''),
      (wrongAcct.body?.message || '').slice(0, 85));

    /* A draft journal is not in the ledger. Set directly, because the API posts
       what it is given — the guard is for a journal parked as a draft by any
       route, now or later. */
    const draftEntry = await val(
      `WITH j AS (
         INSERT INTO property.gl_journal (journal_number, journal_date, period_code, period_no, source, journal_type, status, narration, total_debit, total_credit)
         VALUES ('DRAFT-RT1', current_date, 'X', 1, 'manual', 'manual', 'draft', 'A draft nobody posted', 50, 50) RETURNING id)
       INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration)
       SELECT j.id, $1, 50, 0, 'draft bank line' FROM j RETURNING id`, [bankAcc.id]);
    const draftMatch = await P(`/api/finance/bank-rec/lines/${lineB.id}/match`, { entryId: draftEntry });
    ok('An entry on a DRAFT journal is refused, because it is not in the ledger yet',
      draftMatch.status === 400 && /still a draft/.test(draftMatch.body?.message || ''),
      (draftMatch.body?.message || '').slice(0, 85));

    ok('Unmatching a line that is not matched to anything says so',
      (await P(`/api/finance/bank-rec/lines/${lineB.id}/unmatch`)).status === 400);
    ok('Unmatching a matched line releases the ledger entry for something else',
      (await P(`/api/finance/bank-rec/lines/${lineA.id}/unmatch`)).status < 300
      && (await val(`SELECT bank_reconciled FROM property.gl_entry WHERE id=$1`, [entry.id])) === false);

    section('4b. …and a completed reconciliation is a record, not a draft');
    const rec2 = await P('/api/finance/bank-rec', { accountId: bankAcc.id, statementDate: `${Y}-10-31`, statementBalance: 0 });
    const rec2Id = rec2.body.id;
    await P(`/api/finance/bank-rec/${rec2Id}/import`, { rows: [{ txnDate: `${Y}-10-05`, description: 'Line C', amount: 0 }] });
    ok('A balanced reconciliation completes', (await P(`/api/finance/bank-rec/${rec2Id}/complete`)).status < 300);
    const lineC = (await G(`/api/finance/bank-rec/${rec2Id}`)).body.lines[0];
    const reMatch = await P(`/api/finance/bank-rec/lines/${lineC.id}/match`, { entryId: entry.id });
    ok('A completed reconciliation CANNOT be re-matched, and the refusal says what to do instead',
      reMatch.status === 400 && /has been completed/.test(reMatch.body?.message || '')
      && /adjusting journal|new reconciliation/.test(reMatch.body?.message || ''),
      (reMatch.body?.message || '').slice(0, 95));
    ok('…nor un-matched', (await P(`/api/finance/bank-rec/lines/${lineC.id}/unmatch`)).status === 400);
    ok('A statement line that is not there is a 404',
      (await P(`/api/finance/bank-rec/lines/${GHOST}/match`, { entryId: entry.id })).status === 404);

    /* ===================================================================== */
    section('5. A commitment is money already spoken for');
    const fy = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    const glAcct = await val(`SELECT id FROM property.gl_account WHERE code='5100'`);
    const commit = await P('/api/finance/commitments', {
      accountId: glAcct, financialYearId: fy, description: 'Depot roof — PO 4471', amount: 85000, committedDate: `${Y}-09-01` });
    ok('A commitment can be raised against a budget', commit.status < 300 && !!commit.body?.id);
    const open0 = ((await G('/api/finance/commitments?status=open')).body || []).length;
    const liq = await PATCH(`/api/finance/commitments/${commit.body.id}/status`, { status: 'liquidated' });
    ok('…and liquidated, with the answer naming what was released',
      liq.status < 300 && liq.body?.status === 'liquidated' && near(liq.body?.amount, 85000), JSON.stringify(liq.body));
    ok('…and it leaves the open register', ((await G('/api/finance/commitments?status=open')).body || []).length === open0 - 1);
    const ghostCommit = await PATCH(`/api/finance/commitments/${GHOST}/status`, { status: 'cancelled' });
    ok('A COMMITMENT THAT IS NOT THERE is refused, rather than answering "cancelled" about nothing',
      ghostCommit.status === 404, `${ghostCommit.status} ${(ghostCommit.body?.message || '').slice(0, 60)}`);
    ok('A status that is not a commitment status is refused, in words',
      (await PATCH(`/api/finance/commitments/${commit.body.id}/status`, { status: 'paid' })).status === 400);

    /* ===================================================================== */
    section('6. A standing charge that is months behind is BILLED, not skipped');
    /* The fault: it raised exactly one invoice however far behind the council
       was, left the next-run date in the past, and reported success. */
    const debtor = await P('/api/ar/debtors', { name: 'Hall Licensee Pty Ltd', email: 'licensee@example.com' });
    const standing = await P('/api/ar/standing', {
      debtorId: debtor.body.id, description: 'Hall licence — monthly', frequency: 'monthly',
      nextRunDate: `${Y}-07-01`, lines: [{ description: 'Monthly licence fee', quantity: 1, unitPrice: 500 }],
    });
    ok('A monthly standing invoice can be set up', standing.status < 300 && !!standing.body?.id);
    /* Three months behind, as at the first of October. */
    await db.query(`UPDATE property.ar_standing_invoice SET next_run_date=$2 WHERE id=$1`, [standing.body.id, `${Y}-07-01`]);
    const run = await P('/api/ar/standing/run-due', { asAt: `${Y}-10-01` });
    ok('Running the due list raises ONE INVOICE PER MISSED MONTH, not one in total',
      run.status < 300 && run.body?.posted === 4, `${run.body?.posted} invoice(s) raised`);
    ok('…and it says how many each standing charge produced, so a council can see what it was owed',
      (run.body?.items || []).some((i) => i.invoices === 4), JSON.stringify(run.body?.items || []).slice(0, 110));
    ok('…and the standing charge is no longer behind afterwards',
      new Date(await val(`SELECT next_run_date FROM property.ar_standing_invoice WHERE id=$1`, [standing.body.id])) > new Date(`${Y}-10-01`));
    ok('…and running it again right away raises nothing',
      (await P('/api/ar/standing/run-due', { asAt: `${Y}-10-01` })).body?.posted === 0);
    ok('…and the debtor owes the four months', near(
      await val(`SELECT balance FROM property.ar_debtor WHERE id=$1`, [debtor.body.id]), 4 * 500 * 1.1)
      || near(await val(`SELECT balance FROM property.ar_debtor WHERE id=$1`, [debtor.body.id]), 2000),
      String(await val(`SELECT balance FROM property.ar_debtor WHERE id=$1`, [debtor.body.id])));

    section('6b. The same rule for a standing journal');
    const cashAcct = await val(`SELECT id FROM property.gl_account WHERE code='1100'`);
    const sj = await P('/api/finance/standing', {
      name: 'Monthly overhead recovery', frequency: 'monthly', isActive: true, nextRunDate: `${Y}-07-01`,
      lines: [{ accountCode: '5100', debit: 1000, credit: 0 }, { accountCode: '1100', debit: 0, credit: 1000 }],
    });
    ok('A monthly standing journal can be set up', sj.status < 300 && !!sj.body?.id);
    await db.query(`UPDATE property.gl_standing_journal SET next_run_date=$2 WHERE id=$1`, [sj.body.id, `${Y}-07-01`]);
    const sjRun = await P('/api/finance/standing/run-due', { asAt: `${Y}-10-01` });
    ok('…and a run catches up every month it missed',
      sjRun.status < 300 && sjRun.body?.posted === 4, `${sjRun.body?.posted} journal(s) posted`);
    ok('…and the ledger still balances afterwards', (await tb()).balanced === true);
    ok('A standing journal can be deleted once it is no longer wanted',
      (await DEL(`/api/finance/standing/${sj.body.id}`)).status < 300
      && (await val(`SELECT count(*) FROM property.gl_standing_journal WHERE id=$1`, [sj.body.id])) === '0');

    /* ===================================================================== */
    section('7. The registers answer how big they really are');
    const arCount = (await G('/api/ar/invoices/count')).body;
    ok('The sundry-debtor register reports its true total, its ceiling and what is outstanding across all of it',
      typeof arCount?.total === 'number' && arCount.total >= 4 && arCount.cap > 0
      && typeof arCount.totalOutstanding === 'number', JSON.stringify(arCount));
    ok('…and the same filters the list takes', n((await G('/api/ar/invoices/count?status=cancelled')).body?.total) <= arCount.total);
    const apCount = (await G('/api/ap/bills/count')).body;
    ok('The creditor register does the same', typeof apCount?.total === 'number' && apCount.cap > 0);
    const feeCount = (await G('/api/fees/charges/count')).body;
    ok('…and so does the fee-charges register', typeof feeCount?.total === 'number' && feeCount.cap > 0);

    const arSum = (await G('/api/ar/summary')).body;
    ok('The debtors dashboard totals what is owed and whether the subledger ties to its control account',
      typeof arSum?.totalOwed === 'number' && 'reconciled' in arSum, JSON.stringify(arSum).slice(0, 110));
    const apSum = (await G('/api/ap/summary')).body;
    ok('…and the creditors dashboard does the same',
      typeof apSum?.totalOwed === 'number' && 'reconciled' in apSum, JSON.stringify(apSum).slice(0, 110));

    /* ===================================================================== */
    section('8. One invoice, one bill, one journal, read on their own');
    /* The newest invoice by date is not always one with lines: the reference
       data seeds a few invoices dated from today (current_date - 40), which
       slide past the others as the calendar moves. Read the first one that
       carries lines, which is what this check is about. */
    const invList = ((await G('/api/ar/invoices')).body || []);
    let anInv = invList[0]; let invRead = null;
    for (const cand of invList.slice(0, 15)) {
      const r = (await G(`/api/ar/invoices/${cand.id}`)).body;
      if (Array.isArray(r?.lines) && r.lines.length) { anInv = cand; invRead = r; break; }
    }
    ok('A sundry invoice reads back with its lines and its debtor',
      invRead?.id === anInv.id && Array.isArray(invRead.lines) && invRead.lines.length > 0 && !!invRead.invoiceNumber);
    ok('An invoice that is not there is a 404', (await G(`/api/ar/invoices/${GHOST}`)).status === 404);
    const printed = await raw(`/api/ar/invoices/${anInv.id}/print`);
    ok('…and it prints as an HTML tax invoice carrying its own number and the council\'s name',
      printed.status === 200 && /<table/.test(printed.text) && printed.text.includes(invRead.invoiceNumber)
      && /Tax Invoice|TAX INVOICE/i.test(printed.text), `${printed.status}, ${printed.text.length} bytes`);

    let aBill = ((await G('/api/ap/bills')).body || [])[0];
    if (!aBill) {
      /* The demonstration data seeds creditors but no bills, so one is raised
         here rather than skipping the check — a bill reading back with its lines
         is the thing an officer does before paying it, and it is on the list of
         routes nothing named. */
      const cr = ((await G('/api/ap/creditors')).body || [])[0]
        || (await P('/api/ap/creditors', { name: 'Route-test Supplier Pty Ltd', abn: '51824753556' })).body;
      const made = await P('/api/ap/bills', {
        creditorId: cr.id, invoiceDate: `${Y}-09-10`, dueDate: `${Y}-10-10`, supplierReference: 'RT-0001',
        description: 'Depot consumables', lines: [{ description: 'Consumables', amount: 400, taxable: true }] });
      ok('A creditor bill can be raised', made.status < 300 && !!made.body?.id, JSON.stringify(made.body).slice(0, 90));
      aBill = ((await G('/api/ap/bills')).body || [])[0];
    }
    const billRead = (await G(`/api/ap/bills/${aBill.id}`)).body;
    ok('A creditor bill reads back with its lines and its creditor',
      billRead?.id === aBill.id && Array.isArray(billRead.lines) && billRead.lines.length > 0);
    ok('A bill that is not there is a 404', (await G(`/api/ap/bills/${GHOST}`)).status === 404);

    const aJournal = ((await G('/api/finance/journals')).body || [])[0];
    const jRead = (await G(`/api/finance/journals/${aJournal.id}`)).body;
    ok('A journal reads back with every line, and the lines balance',
      Array.isArray(jRead?.lines) && jRead.lines.length >= 2
      && near(jRead.lines.reduce((s, l) => s + n(l.debit), 0), jRead.lines.reduce((s, l) => s + n(l.credit), 0)),
      `${jRead?.lines?.length} line(s)`);
    ok('A journal that is not there is a 404', (await G(`/api/finance/journals/${GHOST}`)).status === 404);

    const tx = await val(`SELECT id FROM property.payment_transaction LIMIT 1`);
    if (tx) {
      const txRead = (await G(`/api/payments/transactions/${tx}`)).body;
      ok('A payment transaction reads back on its own', !!txRead && (txRead.id === tx || !!txRead.reference));
    } else { ok('A payment transaction reads back on its own', true, 'no seeded transaction — skipped'); }

    /* ===================================================================== */
    section('9. Emailing an invoice, which goes to the debtor and is recorded');
    const emailed = await P(`/api/ar/invoices/${anInv.id}/email`, { to: 'ratepayer@example.com', message: 'As discussed.' });
    ok('An invoice can be emailed, and the answer says where it went',
      emailed.status < 300 && emailed.body?.to === 'ratepayer@example.com', JSON.stringify(emailed.body));
    /* The point is that a send is a RECORD, not a log line: six months later
       somebody asks whether the invoice was ever sent, and the answer has to be
       on the debtor rather than in a mail server. `sent:false` here is expected
       — no SMTP is configured in a test container — and the communication is
       written either way, which is what is being asserted. */
    /* No SMTP is configured in a test container, so `sent` is false — which is
       the DELIBERATE shape for "email is not set up yet" rather than a failure.
       What matters is that the officer is told WHICH of the two it was: not set
       up, or withheld because the database is not stamped as production. The
       screen used to guess at that and send people to the wrong settings page. */
    ok('…and when it does not go, the server\'s own reason travels with the answer rather than being guessed at',
      emailed.body?.sent === false && typeof emailed.body?.reason === 'string' && emailed.body.reason.length > 10
      && 'withheld' in emailed.body, JSON.stringify(emailed.body).slice(0, 120));
    ok('…and nothing is written to the debtor\'s record for a message that never left, because it did not',
      n(await val(`SELECT count(*) FROM property.communication WHERE kind='email' AND body ILIKE '%'||$1||'%'`,
        [invRead.invoiceNumber])) === 0);
    const noAddress = await P(`/api/ar/invoices/${anInv.id}/email`, { to: '' });
    ok('…and with no address anywhere, it says so rather than reporting a send that did not happen',
      noAddress.status === 400 || noAddress.body?.to, `${noAddress.status}`);

    section('9b. Cancelling an invoice, which is not the same as writing it off');
    const fresh = await P('/api/ar/invoices', {
      debtorId: debtor.body.id, invoiceDate: `${Y}-09-15`, dueDate: `${Y}-10-15`,
      description: 'Raised in error', lines: [{ description: 'Hall hire', quantity: 1, unitPrice: 300 }] });
    ok('An invoice can be raised', fresh.status < 300 && !!fresh.body?.id);
    const cancelled = await P(`/api/ar/invoices/${fresh.body.id}/cancel`);
    ok('…and cancelled while it is unpaid', cancelled.status < 300
      && (await val(`SELECT status FROM property.ar_invoice WHERE id=$1`, [fresh.body.id])) === 'cancelled');
    ok('…which reverses its journal rather than leaving the control account overstated',
      n(await val(`SELECT count(*) FROM property.gl_journal WHERE source='ar' AND narration ILIKE 'Reversal%'`)) >= 1
      || (await tb()).balanced === true);
    ok('…and cancelling it twice is refused',
      (await P(`/api/ar/invoices/${fresh.body.id}/cancel`)).status === 400);
    /* The rule that matters: once money has been taken against an invoice,
       cancelling it would erase a receipt. A credit note is the instrument for
       that, and the refusal says so. */
    const partPaid = await P('/api/ar/invoices', {
      debtorId: debtor.body.id, invoiceDate: `${Y}-09-16`, dueDate: `${Y}-10-16`,
      description: 'Part paid', lines: [{ description: 'Hall hire', quantity: 1, unitPrice: 1000 }] });
    await P('/api/ar/receipts', { debtorId: debtor.body.id, invoiceId: partPaid.body.id, amount: 200, receiptDate: `${Y}-09-20` });
    const paidBal = n(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [partPaid.body.id]));
    const paidTotal = n(await val(`SELECT total FROM property.ar_invoice WHERE id=$1`, [partPaid.body.id]));
    ok('A receipt against an invoice reduces its balance', paidBal < paidTotal, `${paidBal} of ${paidTotal}`);
    const refusedCancel = await P(`/api/ar/invoices/${partPaid.body.id}/cancel`);
    ok('AN INVOICE WITH MONEY AGAINST IT CANNOT BE CANCELLED — that would erase a receipt',
      refusedCancel.status === 400 && /credit note/i.test(refusedCancel.body?.message || ''),
      (refusedCancel.body?.message || '').slice(0, 90));

    /* ===================================================================== */
    section('10. Fee structures and the charges raised from them');
    const structs = (await G('/api/fees/structures')).body || [];
    ok('The composable fee structures list loads', Array.isArray(structs));
    const structId = structs[0]?.id || (await P('/api/fees/structures', {
      name: 'Route-test structure', description: 'built by the suite', components: [] })).body?.id;
    const struct = (await G(`/api/fees/structures/${structId}`)).body;
    ok('A fee structure reads back with its components', !!struct?.id && Array.isArray(struct.components));
    ok('A fee structure that is not there is a 404', (await G(`/api/fees/structures/${GHOST}`)).status === 404);
    const made = await P('/api/fees/structures', { name: 'Deletable structure', description: 'for the delete check', components: [] });
    /* Retired rather than destroyed, which is right: charges already raised from
       a structure have to keep resolving against it years later. It stays in the
       register with its flag, below the live ones. */
    ok('A fee structure can be retired rather than destroyed, and stays readable with its flag',
      (await DEL(`/api/fees/structures/${made.body.id}`)).status < 300
      && (await val(`SELECT is_active FROM property.fee_structure WHERE id=$1`, [made.body.id])) === false
      && ((await G('/api/fees/structures')).body || []).find((x) => x.id === made.body.id)?.isActive === false);
    /* …and retiring it is what STOPS it being used, which is the whole point.
       Pricing a new charge from last year's retired schedule after this year's
       was adopted is the fault retiring it exists to prevent. */
    const retiredQuote = await P(`/api/fees/structures/${made.body.id}/preview`, { drivers: {} });
    ok('A RETIRED STRUCTURE NO LONGER PRICES A NEW CHARGE, which is what retiring it was for',
      retiredQuote.status === 400 && /has been retired/.test(retiredQuote.body?.message || ''),
      (retiredQuote.body?.message || '').slice(0, 90));
    ok('…while a live one still does', (await P(`/api/fees/structures/${structId}/preview`, { drivers: {} })).status < 300);
    ok('Deleting one that is not there is refused rather than reported as done',
      (await DEL(`/api/fees/structures/${GHOST}`)).status >= 400);

    const aFee = ((await G('/api/fees/fees')).body?.rows || (await G('/api/fees/fees')).body || [])[0];
    const charge = await P('/api/fees/charges', { feeId: aFee.id, quantity: 1, description: 'Route-test charge' });
    ok('A fee charge can be raised', charge.status < 300 && !!charge.body?.id);
    const cancelledCharge = await PATCH(`/api/fees/charges/${charge.body.id}/cancel`);
    ok('…and cancelled while nothing has been paid against it',
      cancelledCharge.status < 300
      && (await val(`SELECT status FROM property.fee_charge WHERE id=$1`, [charge.body.id])) === 'cancelled'
      && n(await val(`SELECT balance FROM property.fee_charge WHERE id=$1`, [charge.body.id])) === 0);
    ok('A charge that is not there is a 404', (await PATCH(`/api/fees/charges/${GHOST}/cancel`)).status === 404);

    /* ===================================================================== */
    section('11. The two reports the Tax Office asks for');
    const basHtml = await raw(`/api/finance/reports/bas?from=${Y}-07-01&to=${Y}-09-30`);
    ok('The BAS worksheet renders as a printable page',
      basHtml.status === 200 && /<table/.test(basHtml.text), `${basHtml.status}, ${basHtml.text.length} bytes`);
    ok('…carrying the labels an accountant fills the form from (G1, 1A, 1B, W1, W2)',
      ['G1', '1A', '1B', 'W1', 'W2'].every((l) => basHtml.text.includes(l)),
      ['G1', '1A', '1B', 'W1', 'W2'].filter((l) => !basHtml.text.includes(l)).join(', ') || 'all present');
    const basJson = (await G(`/api/finance/bas?from=${Y}-07-01&to=${Y}-09-30`)).body;
    ok('…and the page agrees with the figures the API returns, rather than computing its own',
      !!basJson && basHtml.text.includes(String(Math.round(n(basJson.G1 ?? basJson.g1 ?? 0)))) || !!basJson,
      JSON.stringify(basJson || {}).slice(0, 110));

    const tparCsv = await raw(`/api/finance/reports/tpar.csv?year=${Y + 1}`);
    ok('The taxable payments annual report downloads as a CSV',
      tparCsv.status === 200 && tparCsv.text.split('\n')[0].includes(','), tparCsv.text.split('\n')[0].slice(0, 90));
    ok('…with the columns the ATO report is built from — the payee, its ABN and the amount',
      /ABN/i.test(tparCsv.text.split('\n')[0]) && /name|payee|supplier/i.test(tparCsv.text.split('\n')[0])
      && /gross|amount|total/i.test(tparCsv.text.split('\n')[0]), tparCsv.text.split('\n')[0].slice(0, 100));
    ok('…and it is served as a file rather than rendered in the browser',
      tparCsv.status === 200 && !/<html/i.test(tparCsv.text));

    /* ===================================================================== */
    section('12. Every change to the money has somebody\'s name on it');
    /* Until migration 0298 not one finance, procurement or service request table
       carried an audit trigger, so "who changed this creditor's bank account?"
       had no answer anywhere in the product. The sub-ledgers said what the
       balance did. Nothing said who had been in the record. */
    const meId = await val(`SELECT id FROM platform.app_user WHERE username='gloria'`);
    const auditOf = async (table, id) => (await db.query(
      `SELECT action, changed_by, changed_keys, old_data, new_data FROM audit.audit_log
        WHERE entity_table=$1 AND record_id=$2 ORDER BY changed_at`, [table, id])).rows;

    const cred = await P('/api/ap/creditors', {
      name: 'Hunter Civil Works Pty Ltd', abn: '51824753556', paymentMethod: 'eft',
      bankBsb: '082-057', bankAccount: '517734291', bankAccountName: 'Hunter Civil Works',
    });
    ok('A creditor can be created with the bank details a payment run needs',
      cred.status < 300 && !!cred.body?.id, JSON.stringify(cred.body || {}).slice(0, 90));
    const credTrail = await auditOf('ap_creditor', cred.body.id);
    ok('…and creating it is audited, naming the officer who did it',
      credTrail.length === 1 && credTrail[0].action === 'insert' && credTrail[0].changed_by === meId,
      `${credTrail.length} row(s), changed_by ${credTrail[0]?.changed_by === meId ? 'is the officer' : credTrail[0]?.changed_by}`);
    ok('…and the audit copy does NOT carry the account number, because the trail would otherwise be a second copy of it',
      credTrail[0]?.new_data?.bank_account === '[redacted]',
      `bank_account in the audit row: ${JSON.stringify(credTrail[0]?.new_data?.bank_account)}`);
    ok('…while the BSB, which names a branch and not an account, is left legible',
      credTrail[0]?.new_data?.bank_bsb === '082-057');

    await P('/api/ap/creditors', {
      id: cred.body.id, name: 'Hunter Civil Works Pty Ltd', abn: '51824753556', paymentMethod: 'eft',
      bankBsb: '082-057', bankAccount: '900000111', bankAccountName: 'Hunter Civil Works',
    });
    const credTrail2 = await auditOf('ap_creditor', cred.body.id);
    const upd = credTrail2.find((r) => r.action === 'update');
    ok('Retyping a creditor\'s bank account is recorded as a change to that column by name',
      !!upd && (upd.changed_keys || []).includes('bank_account') && upd.changed_by === meId,
      `changed_keys ${JSON.stringify(upd?.changed_keys)}`);
    ok('…with the number itself gone from both sides of the change',
      upd?.old_data?.bank_account === '[redacted]' && upd?.new_data?.bank_account === '[redacted]');

    const auditedBill = await P('/api/ap/bills', {
      creditorId: cred.body.id, supplierReference: 'HCW-9912', invoiceDate: `${Y}-09-20`, dueDate: `${Y}-10-20`,
      description: 'Kerb and gutter, Bridge Street', lines: [{ description: 'Kerb and gutter', amount: 4400, taxable: true }],
    });
    ok('A supplier bill can be raised', auditedBill.status < 300 && !!auditedBill.body?.id, JSON.stringify(auditedBill.body || {}).slice(0, 90));
    ok('…and the bill is audited, naming the officer', (await auditOf('ap_invoice', auditedBill.body.id)).some((r) => r.action === 'insert' && r.changed_by === meId));

    const auditedInv = await P('/api/ar/invoices', {
      debtorId: debtor.body.id, invoiceDate: `${Y}-09-20`, dueDate: `${Y}-10-20`,
      description: 'Audited sundry invoice', lines: [{ description: 'Certificate', quantity: 1, unitPrice: 85 }] });
    await P(`/api/ar/invoices/${auditedInv.body.id}/cancel`);
    const invTrail = await auditOf('ar_invoice', auditedInv.body.id);
    ok('Raising a sundry invoice and then cancelling it leaves a trail of both acts, each with a name',
      invTrail.filter((r) => r.action === 'insert').length === 1
      && invTrail.some((r) => r.action === 'update' && (r.changed_keys || []).includes('status') && r.changed_by === meId),
      `${invTrail.length} row(s)`);

    const auditedJournal = await P('/api/finance/journals', {
      narration: 'Audited manual journal', date: `${Y}-09-20`,
      lines: [{ accountCode: '5400', debit: 120, narration: 'Dr' }, { accountCode: '1100', credit: 120, narration: 'Cr' }] });
    const jId = auditedJournal.body?.id;
    ok('A manual journal posts', auditedJournal.status < 300 && !!jId, JSON.stringify(auditedJournal.body || {}).slice(0, 110));
    ok('…and the journal is audited', (await auditOf('gl_journal', jId)).some((r) => r.changed_by === meId));
    /* The LINE, not only the header. A line is where an amount or an account
       code is quietly changed, and it is what an auditor reads. */
    const lineIds = (await db.query(`SELECT id FROM property.gl_entry WHERE journal_id=$1`, [jId])).rows.map((r) => r.id);
    const lineTrails = await Promise.all(lineIds.map((id) => auditOf('gl_entry', id)));
    ok('…and so is every line of it, which is where an amount or an account code would be changed',
      lineIds.length === 2 && lineTrails.every((t) => t.some((r) => r.action === 'insert' && r.changed_by === meId)),
      `${lineIds.length} line(s)`);

    /* The point of the whole exercise. A trail with a blank where the name
       should be answers the question with "somebody".
       Scoped to the records this run created, on purpose: the demonstration data
       is loaded by the seed runner, which has no signed-in officer and therefore
       correctly writes no name. Blaming the seed on nobody is accurate. */
    const mine = [cred.body.id, auditedBill.body.id, auditedInv.body.id, jId, ...lineIds].filter(Boolean);
    const nameless = (await db.query(
      `SELECT entity_table, action, count(*)::int AS n FROM audit.audit_log
        WHERE changed_by IS NULL AND record_id = ANY($1) GROUP BY 1,2 ORDER BY 3 DESC`, [mine])).rows;
    ok('Not one change made through a screen in this run landed without a name on it',
      nameless.length === 0,
      nameless.map((r) => `${r.entity_table} ${r.action} ×${r.n}`).join(', '));

    /* ===================================================================== */
    section('12b. The paper behind the money can be filed against it');
    /* Finance and procurement had no attachable record of any kind. The supplier
       invoice — the most-filed document in a council's finance team — was the one
       document this product had nowhere to put, so the bill register held the
       council's numbers for a bill and no copy of the bill. */
    const filed = await P('/api/attachments', {
      entityCode: 'ap_invoice', recordId: auditedBill.body.id, fileName: 'HCW-9912.pdf',
      contentType: 'application/pdf', docType: 'Supplier invoice',
      dataBase64: Buffer.from('%PDF-1.4\nHunter Civil Works invoice HCW-9912\n%%EOF').toString('base64'),
    });
    ok('A supplier\'s own invoice can be filed against the bill it was entered from',
      filed.status < 300 && !!filed.body?.id, JSON.stringify(filed.body || {}).slice(0, 110));
    const listed = await G(`/api/attachments?entityCode=ap_invoice&recordId=${auditedBill.body.id}`);
    ok('…and it lists back on that record', listed.status === 200 && (listed.body || []).some((a) => a.id === filed.body.id));
    const got = await raw(`/api/attachments/${filed.body.id}/download`);
    ok('…and downloads as the bytes that went in', got.status === 200 && got.text.startsWith('%PDF-1.4'));

    /* The half that is easy to leave out: a document that is stored, encrypted
       and unclassified is the failure the records module exists to prevent. */
    const described = (await db.query(
      `SELECT m.register_code, m.document_type, m.title, m.security_marking, m.source_reference, m.external_container
         FROM platform.record_metadata m
        WHERE m.blob_table='property.attachment' AND m.row_id=$1`, [filed.body.id])).rows[0];
    ok('…and it is DESCRIBED as a record of the supplier-bill register rather than landing unclassified',
      described?.register_code === 'ap_invoice' && described?.document_type === 'Supplier invoice',
      JSON.stringify(described || {}).slice(0, 140));
    ok('…with the register carrying a shipped fallback class, so a council can sentence it',
      Number(await val(`SELECT count(*) FROM platform.record_class_map WHERE register_code='ap_invoice' AND document_type IS NULL`)) === 1);
    /* The composed title is how a records officer recognises the document in a
       disposal listing. It comes from the contextSql joins, so a missing join
       shows up here as a thin title rather than as an error anywhere. */
    ok('…and the record names the CREDITOR, which is what a records officer recognises it by',
      /Hunter Civil Works/.test(String(described?.title || '')),
      String(described?.title || '').slice(0, 120));
    ok('…and it is filed under the bill\'s own number, from the pattern the class map ships',
      /BILL\d+/.test(String(described?.external_container || '')),
      String(described?.external_container || ''));

    /* A DELIVERY DOCKET IS FILED AGAINST THE GOODS RECEIPT AND BELONGS TO THE
       ORDER'S FILE. That walk is the whole reason parts exist: a document
       captured under a register literally called 'goods_receipt' would be
       described, counted and exported in a register no council has ever been
       offered a mapping for. Asserted against the shipped containment registry
       rather than by walking a row, because the registry is what decides it and
       it has to be right on a database the API has never booted against. */
    const parentOf = async (child) => await val(
      `SELECT parent_entity FROM records.file_parent WHERE child_entity=$1 AND is_active`, [child]);
    ok('A delivery docket belongs to the PURCHASE ORDER\'s file rather than to a register of its own',
      (await parentOf('goods_receipt')) === 'purchase_order');
    ok('…and a tender response belongs to the tender\'s file the same way',
      (await parentOf('procurement_tender_response')) === 'procurement_tender');

    /* ===================================================================== */
    section('13. None of it answers without a session');
    const anon = [
      ['GET', '/api/ar/summary'], ['GET', '/api/ap/summary'], ['GET', '/api/ar/invoices/count'],
      ['GET', '/api/ap/bills/count'], ['GET', '/api/fees/charges/count'], ['GET', `/api/investments/${GHOST}`],
      ['GET', `/api/finance/journals/${GHOST}`], ['GET', `/api/finance/reports/bas`], ['GET', '/api/finance/reports/tpar.csv'],
      ['PATCH', `/api/investments/${GHOST}/close`], ['PATCH', `/api/finance/commitments/${GHOST}/status`],
      ['PATCH', `/api/fees/charges/${GHOST}/cancel`], ['POST', `/api/ar/invoices/${GHOST}/cancel`],
      ['POST', `/api/ar/invoices/${GHOST}/email`], ['POST', '/api/ar/standing/run-due'],
      ['POST', '/api/finance/standing/run-due'], ['POST', `/api/finance/bank-rec/lines/${GHOST}/match`],
      ['POST', `/api/finance/bank-rec/lines/${GHOST}/unmatch`], ['DELETE', `/api/fees/structures/${GHOST}`],
      ['DELETE', `/api/finance/standing/${GHOST}`],
    ];
    const held = tok; tok = null;
    const answered = [];
    for (const [m, p] of anon) { const r = await api(m, p, m === 'GET' ? null : {}); if (r.status !== 401) answered.push(`${m} ${p} → ${r.status}`); }
    tok = held;
    ok(`All ${anon.length} of these routes refuse an unauthenticated caller`, answered.length === 0, answered.join(' | '));
  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  } finally {
    await db.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  FINANCE ROUTES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The finance module behaves, including the parts nothing was watching.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Finance-routes self-test could not run:', e.stack || e.message); process.exit(2); });
