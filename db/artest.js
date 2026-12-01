/* =============================================================================
 * LGERP accounts-receivable self-test — verifies the debtors (AR) module.
 *
 * Builds a throwaway database, starts the server, then proves the AR ledger is
 * correct and that it stays reconciled to the general ledger at every step:
 *   • an invoice computes GST correctly (only on taxable lines) and posts a
 *     balanced journal (debtors control Dr, revenue + GST Cr);
 *   • a receipt allocates to open invoices oldest-first and reduces the balance;
 *   • a credit note reverses revenue + GST and reduces the balance;
 *   • the Sundry Debtors Control account always equals the sum of debtor balances;
 *   • aging buckets, statements, standing invoices, interest and write-offs work.
 *
 * Run it with Test.bat (recommended) or:  node artest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
/* A date this suite can hand the API, in local components rather than through
   toISOString(), which moves the day backwards on any machine running ahead of
   UTC and would put an invoice one day out of the bucket it is being asserted
   into. */
const ymdLocal = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const { spawn, execSync } = require('child_process');
const path = require('path');
/* Read, in section 8d: the per-debtor dunning trail is a feature that existed in
   this API for a long time with no screen anywhere that rendered it, and a suite
   that only ever speaks HTTP cannot see the difference between a working endpoint
   and an unreachable one. So that section checks the endpoint AND the source of
   the screen that reaches it. */
const fs = require('fs');

const TEST_DB = 'lgerp_artest';
const PORT = 4108;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

/* ---- The years these tests post into --------------------------------------
 * These dates used to be literals in 2025/26, the current financial year when
 * this suite was written. db/seed/0013 now generates the seven financial years
 * RELATIVE to the day the seed runs — a demo that goes stale sitting on a shelf
 * was the bug being fixed — so a hard-coded 2025 falls into a CLOSED year the
 * first time the calendar passes a 30 June, and every posting here is refused.
 * Y is the year the current NSW financial year starts in (1 July – 30 June);
 * Y1 is the one it ends in. Only the year moves — months and days are unchanged,
 * because the order and the period boundaries between them are load-bearing. */
const FY_NOW = new Date();
const Y = FY_NOW.getMonth() >= 6 ? FY_NOW.getFullYear() : FY_NOW.getFullYear() - 1;
const Y1 = Y + 1, Y0 = Y - 1;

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

const net = require('net');
/** Minimal in-process SMTP sink so we can prove dunning/statement emails send. */
function startSmtpSink() {
  const messages = [];
  const server = net.createServer((sock) => {
    let inData = false; let buf = '';
    sock.write('220 localhost ESMTP sink\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8'); let progress = true;
      while (progress) {
        progress = false;
        if (inData) { const i = buf.indexOf('\r\n.\r\n'); if (i !== -1) { messages.push(buf.slice(0, i)); buf = buf.slice(i + 5); inData = false; sock.write('250 OK queued\r\n'); progress = true; } }
        else { const nl = buf.indexOf('\r\n'); if (nl !== -1) { const line = buf.slice(0, nl); buf = buf.slice(nl + 2); const cmd = line.slice(0, 4).toUpperCase(); if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 localhost\r\n'); else if (cmd === 'DATA') { sock.write('354 End data\r\n'); inData = true; } else if (cmd === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); } else sock.write('250 OK\r\n'); progress = true; } }
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, messages, close: () => new Promise((r) => server.close(() => r())) })));
}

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
  console.log('LGERP accounts-receivable self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  /* An ageing report is only worth testing if something in it is genuinely OLD.
   * The 90+ bucket needs a document raised about a year ago, and raising one
   * posts a JOURNAL, which a closed period rightly refuses — and every prior
   * financial year is seeded closed. So the document below is dated into LAST
   * financial year and that year is reopened here, which is also the state a
   * council mid-cutover is actually in: last year not yet closed off.
   *
   * This was invisible until db/seed/0013 was made relative to the install date:
   * the seeded years used to stop BEFORE today, so a journal dated a year ago
   * fell outside the ledger's calendar altogether and no period refused it. */
  {
    const t = quietPool({ connectionString: testUrl.toString() });
    await t.query(`UPDATE property.financial_year SET status='open' WHERE start_date = make_date($1, 7, 1)`, [Y0]);
    await t.query(`UPDATE property.gl_period SET status='open'
                    WHERE financial_year_id IN (SELECT id FROM property.financial_year WHERE start_date = make_date($1, 7, 1))`, [Y0]);
    await t.end();
  }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  const controlBal = async () => n((await G('/api/ar/reconcile')).body?.controlBalance);
  // Straight to the database for the few checks the API cannot answer — what the
  // background job queue actually holds after a dunning run.
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    section('1. Debtors & categories');
    const cats = (await G('/api/ar/categories')).body || [];
    ok('Debtor categories are seeded with revenue accounts', cats.length >= 3 && cats.every((c) => c.revenueAccountCode));
    let debtors = (await G('/api/ar/debtors')).body || [];
    ok('Demo debtors are present', debtors.length >= 3);
    let r = await P('/api/ar/debtors', { name: 'Test Sporting Club', email: 't@club.example', categoryCode: 'HIRE', termsDays: 14 });
    const debtorId = r.body?.id;
    ok('Create a debtor (auto number)', !!debtorId && !!r.body?.debtorNumber, r.body?.debtorNumber);
    const r0DebtorNumber = r.body?.debtorNumber;

    /* ---- A BASELINE, BECAUSE THIS SUITE'S SUMS ARE ITS OWN ----------------
     *
     * Every figure in sections 2 to 5 used to be absolute: the debtors control
     * is $410, then $160, then $100. That was true only while the demonstration
     * data shipped NO sundry debtors, and it stopped being true the moment the
     * collections module shipped six of them so that a council could see an
     * arrangement, a query, a hold and a debt below the floor on one screen.
     *
     * The assertions were never about the ledger's absolute position: they are
     * about the invoice, the receipt and the credit note this section raises
     * moving the control account by exactly the right amount. So they measure
     * the MOVEMENT from here, which is what they always meant. */
    const ctrlBase = await controlBal();

    section('2. Invoice with GST posts a balanced journal');
    r = await P('/api/ar/invoices', { debtorId, invoiceDate: `${Y0}-09-01`, description: 'Facility hire', lines: [
      { description: 'Hall hire', quantity: 2, unitPrice: 150, taxable: true },
      { description: 'Cleaning (GST-free)', quantity: 1, unitPrice: 80, taxable: false },
    ] });
    const invId = r.body?.id;
    ok('Invoice created', !!invId, r.body?.invoiceNumber);
    ok('Subtotal = $380, GST = $30 (only the taxable line), total = $410', near(r.body?.subtotal, 380) && near(r.body?.gst, 30) && near(r.body?.total, 410), `sub ${r.body?.subtotal} gst ${r.body?.gst}`);
    let tb = (await G('/api/finance/trial-balance')).body;
    ok('GL still balances after the invoice', tb.balanced === true);
    ok('Debtors control moves by $410 (posted to the ledger)', near(await controlBal() - ctrlBase, 410));
    let recon = (await G('/api/ar/reconcile')).body;
    ok('AR reconciles: control = sum of debtor balances', recon.matched === true && near(recon.controlBalance, recon.debtorBalances));

    section('3. Receipt allocates to the invoice (open-item)');
    r = await P('/api/ar/receipts', { debtorId, amount: 250, method: 'eftpos' });
    ok('Receipt allocates $250 to the open invoice', near(r.body?.allocated, 250) && near(r.body?.unallocated, 0));
    let dv = (await G(`/api/ar/debtors/${debtorId}`)).body;
    ok('Invoice is now part-paid with $160 outstanding', dv.invoices[0].status === 'part_paid' && near(dv.invoices[0].balance, 160));
    ok('Debtor balance is $160', near(dv.balance, 160));
    ok('Debtors control follows the receipt, down to $160 of this invoice', near(await controlBal() - ctrlBase, 160));

    section('4. Credit note reverses revenue + GST');
    r = await P('/api/ar/credit-notes', { debtorId, invoiceId: invId, amount: 60, taxable: true, reason: 'Goodwill' });
    ok('Credit note splits GST out of a $60 inclusive amount', near(r.body?.gst, 5.45) && near(r.body?.net, 54.55), `gst ${r.body?.gst}`);
    ok('Debtor balance drops to $100', near(await controlBal() - ctrlBase, 100));
    recon = (await G('/api/ar/reconcile')).body;
    ok('Still reconciled after the credit note', recon.matched === true);
    tb = (await G('/api/finance/trial-balance')).body;
    ok('GL still balances after the credit note', tb.balanced === true);

    section('5. Aging & statement');
    const aged = (await G('/api/ar/aged')).body;
    /* THIS DEBTOR'S ROW RATHER THAN THE AREA'S TOTAL, which is what the two
       assertions below always meant: an aged report whose grand total happens to
       equal one invoice is an aged report over a ledger with one invoice in it. */
    const agedRow = (aged.debtors || []).find((x) => x.debtorNumber === r0DebtorNumber);
    ok('The aged report carries this debtor, and their row equals what they owe',
      !!agedRow && near(agedRow.total, 100), `row ${agedRow && agedRow.total}`);
    ok('…and the invoice from the previous financial year ages into the 90+ bucket',
      !!agedRow && near(agedRow.d90plus, 100));
    ok('…and the report’s own totals are the sum of its rows, so nothing is counted twice',
      near(aged.totals.total, (aged.debtors || []).reduce((t, x) => t + Number(x.total || 0), 0)),
      `${aged.totals.total} over ${(aged.debtors || []).length} debtor(s)`);
    const stmt = await fetch(BASE + `/api/ar/debtors/${debtorId}/statement`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
    ok('Debtor statement renders as HTML', stmt.status === 200 && (await stmt.text()).includes('Statement of Account'));

    section('6. Write-off a bad debt');
    r = await P(`/api/ar/invoices/${invId}/writeoff`, { amount: 100 });
    ok('Write off the remaining $100', r.status < 300 && near(r.body?.writtenOff, 100));
    ok('Debtor balance now zero; the control follows this section’s invoice back to nothing',
      near(await controlBal() - ctrlBase, 0));
    ok('GL still balances after the write-off', (await G('/api/finance/trial-balance')).body.balanced === true);

    section('7. Standing invoices');
    r = await P('/api/ar/standing', { debtorId, description: 'Monthly rent', frequency: 'monthly', nextRunDate: `${Y}-08-01`, lines: [{ description: 'Ground rent', quantity: 1, unitPrice: 500, taxable: true }] });
    ok('Create a standing invoice', !!r.body?.id);
    r = await P(`/api/ar/standing/${r.body.id}/post`, { date: `${Y}-08-01` });
    ok('Post a standing invoice raises a real invoice ($550 incl GST)', r.status < 300 && near(r.body?.total, 550), `total ${r.body?.total}`);
    ok('Standing invoice reconciles into the ledger', (await G('/api/ar/reconcile')).body.matched === true);

    section('8. Interest on overdue accounts');
    r = await P('/api/ar/interest-run', { ratePercent: 10, preview: true });
    ok('Interest preview computes a charge on overdue invoices', r.status < 300 && n(r.body?.totalInterest) > 0, `interest ${r.body?.totalInterest}`);
    r = await P('/api/ar/interest-run', { ratePercent: 10 });
    ok('Interest run raises interest invoices', r.status < 300 && n(r.body?.charged) >= 1);
    ok('Still reconciled after interest', (await G('/api/ar/reconcile')).body.matched === true);

    section('8b. Over-allocation is capped to the receipt (subledger ties to control)');
    let r2 = await P('/api/ar/debtors', { name: 'Cap Test Debtor', categoryCode: 'HIRE', termsDays: 14 });
    const capDebtor = r2.body?.id;
    const mkInv = async () => (await P('/api/ar/invoices', { debtorId: capDebtor, invoiceDate: `${Y0}-09-01`, description: 'Item', lines: [{ description: 'x', quantity: 1, unitPrice: 60, taxable: false }] })).body;
    const invA = await mkInv(), invB = await mkInv();   // two $60 invoices = $120 owing
    const ctrlBefore = await controlBal();
    // tender only $100 but ask to allocate $60 to each ($120) — must cap at $100
    r2 = await P('/api/ar/receipts', { debtorId: capDebtor, amount: 100, method: 'eftpos', allocations: [{ invoiceId: invA.id, amount: 60 }, { invoiceId: invB.id, amount: 60 }] });
    ok('A $100 receipt never allocates more than $100 even if asked for $120', near(r2.body?.allocated, 100) && n(r2.body?.allocated) <= 100.001, `allocated ${r2.body?.allocated}`);
    const capDv = (await G(`/api/ar/debtors/${capDebtor}`)).body;
    ok('Debtor balance = $120 − $100 = $20 (subledger ties to control)', near(capDv.balance, 20) && near(await controlBal(), ctrlBefore - 100), `bal ${capDv.balance}`);
    // a receipt cannot pay down a DIFFERENT debtor's invoice
    r2 = await P('/api/ar/receipts', { debtorId, amount: 30, method: 'eftpos', allocations: [{ invoiceId: invA.id, amount: 30 }] });
    ok('A receipt cannot be allocated to another debtor’s invoice', near(r2.body?.allocated, 0) && near(r2.body?.unallocated, 30));

    section('8c. Dunning (collections) — register, run, and email delivery');
    /* ---- THE LADDER AND THE WORDS ARE THE COUNCIL'S NOW ------------------
     *
     * This section used to assert that a deeply overdue debtor was staged as a
     * 'final_notice', which was one of four stage names written into the
     * product, and it ran the ladder expecting notices to go out. Neither holds
     * any more, and both changes are the point of the collections module: the
     * steps are rows a council keeps, and SENDING IS OFF until the council has
     * written what each step says, because the product used to compose the
     * demand itself.
     *
     * So the setup now does what a council does on its first afternoon: write
     * the words, then switch sending on. The assertions that follow are about
     * the run, which is what this section is for; the ladder and the wording
     * rule have a suite of their own in collectionstest.js. */
    const ladder = (await G('/api/collections/stages')).body || [];
    for (const st of ladder.filter((x) => !x.isReferral)) {
      await P('/api/collections/stages', { id: st.id,
        wording: `Your account is overdue. This council's wording for ${st.name}.` });
    }
    await api('PUT', '/api/collections/settings', { maySend: true }, tok);
    /* And the floor out of the way: this debtor owes twenty dollars, which a
       council would not chase and which the collections module is right to
       leave alone. The run is what is being tested here, not the floor. */
    await api('PUT', '/api/collections/settings', { minChaseAmount: 0, graceDays: 0 }, tok);
    let dun = (await G('/api/ar/dunning')).body;
    ok('The dunning register lists overdue debtors with a stage + overdue balance',
      Array.isArray(dun.debtors) && dun.debtors.some((x) => x.id === capDebtor) && n(dun.totalOverdue) > 0);
    const capRow = dun.debtors.find((x) => x.id === capDebtor);
    /* THE STEP IS READ OFF THE COUNCIL'S OWN LADDER rather than compared with a
       word this file used to know. What is asserted is that a debt more than a
       year overdue lands on the LAST step of whatever ladder the council has,
       which is true of every ladder and is what the assertion always meant. */
    const lastStep = [...ladder].sort((a, b) => Number(b.fromDays) - Number(a.fromDays))[0];
    ok('A long-overdue account lands on the last step of the council’s own ladder',
      capRow && capRow.oldestDays > 60 && capRow.stage === lastStep.code,
      `stage ${capRow?.stage} at ${capRow?.oldestDays} days, last step ${lastStep?.code}@${lastStep?.fromDays}d`);
    /* AND THE LAST STEP SENDS NOTHING, which is why the queue assertions below
       use a different debtor. Handing a debt to an agent or to the court is an
       act somebody carries out; the register records it against the debtor and
       the run passes them over, saying so. */
    ok('…and a debtor at the end of the ladder is passed over rather than written to, because a referral is an act and not a letter',
      capRow && capRow.willChase === false && /end of the ladder/i.test(String(capRow.skipReason)),
      String(capRow?.skipReason || '').slice(0, 120));

    /* A DEBTOR ON A SENDING STEP, for the queue, the dedupe key and the notice.
       Thirty days overdue with an email address, which is the ordinary case the
       run exists for. */
    const sendDebtor = (await P('/api/ar/debtors', {
      name: 'Sending Step Debtor', categoryCode: 'HIRE', termsDays: 14, email: 'sendstep@example.com',
    })).body?.id;
    await P('/api/ar/invoices', {
      debtorId: sendDebtor, invoiceDate: ymdLocal(Date.now() - 45 * 86400000),
      dueDate: ymdLocal(Date.now() - 30 * 86400000), description: 'Hall hire',
      lines: [{ description: 'Hall hire', quantity: 1, unitPrice: 300, taxable: false }],
    });
    const sendRow = ((await G('/api/ar/dunning')).body?.debtors || []).find((x) => x.id === sendDebtor);
    ok('…while a debtor thirty days overdue sits on a step that does send, and will be written to',
      !!sendRow && sendRow.willChase === true && !sendRow.stageIsReferral,
      `${sendRow && sendRow.stageName}: ${sendRow && sendRow.overdue}`);
    // preview does not write anything
    const prev = await P('/api/ar/dunning/run', { minStage: 'reminder', preview: true });
    ok('A dunning preview returns candidates without recording anything', prev.body?.preview === true && prev.body.count >= 1);
    ok('No dunning history exists before a real run', ((await G(`/api/ar/debtors/${capDebtor}/dunning-history`)).body || []).length === 0);
    // give the debtor an email + configure SMTP against a sink, then run with email
    await P('/api/ar/debtors', { id: capDebtor, name: 'Cap Test Debtor', categoryCode: 'HIRE', termsDays: 14, email: 'capdebtor@example.com' });
    const sink = await startSmtpSink();
    await api('PATCH', '/api/email/settings', { enabled: true, host: '127.0.0.1', port: sink.port, secure: false, fromEmail: 'rates@demo.nsw.gov.au', fromName: 'DEMO Council' }, tok);
    const runRes = await P('/api/ar/dunning/run', { minStage: 'reminder', email: true });
    ok('Running dunning records an action per overdue debtor', runRes.status < 300 && runRes.body.count >= 1 && !!runRes.body.runId);
    ok('At least one debtor is emailed their statement', n(runRes.body.emailed) >= 1, `emailed ${runRes.body.emailed}`);
    await sleep(150);
    const hist = (await G(`/api/ar/debtors/${sendDebtor}/dunning-history`)).body || [];
    // A dunning run now QUEUES its notices instead of sending them inline: a run
    // across hundreds of overdue debtors used to serialise that many SMTP round
    // trips into a single HTTP request, hold a database connection throughout,
    // and in practice time out in the officer's browser with no record of which
    // notices had gone. The action is recorded as 'queued' because that is what
    // has happened at the moment of the run — delivery follows on the background
    // worker, which the next assertion proves for real.
    ok('The debtor now has a dunning action recorded (queued for email)', hist.length >= 1 && hist[0].method === 'email' && hist[0].status === 'queued');
    let delivered = false;
    for (let i = 0; i < 40 && !delivered; i++) { await sleep(500); delivered = sink.messages.length >= 1; }
    ok('The queued dunning notice is really delivered by the background worker', delivered, `sink received ${sink.messages.length}`);
    ok('The dunning run appears in the run history', ((await G('/api/ar/dunning/runs')).body || []).some((x) => x.id === runRes.body.runId));

    /* THE QUEUE AND THE REGISTER HAVE TO AGREE.
     *
     * `sendQueued` writes its job through the pool, on a different connection
     * from the caller's transaction — so a notice enqueued from INSIDE the run's
     * transaction is committed the instant it is written, whatever becomes of the
     * transaction around it. When the run then failed (and it could: rendering
     * each notice acquires a second pooled connection while holding the
     * transaction's own, and once the pool is busy that wait outlives
     * PG_IDLE_TX_MS, at which point Postgres terminates the session and the
     * ROLLBACK throws a 500 at the officer) the run and every action rolled back
     * while the jobs for the first N FINAL NOTICES stayed committed. Ratepayers
     * were told their account may be referred for debt recovery, with nothing in
     * the register to show it had been sent.
     *
     * The notices are now rendered before the transaction opens and queued after
     * it commits. These two checks are what that buys: nothing is queued that the
     * register cannot account for, and the key that stops a second notice is one
     * a rolled-back run cannot take with it. */
    const queuedJobs = (await tdb.query(
      `SELECT dedupe_key FROM platform.job WHERE queue='email' AND dedupe_key LIKE 'dunning:%'`)).rows;
    const queuedActions = n((await tdb.query(
      `SELECT count(*)::int AS c FROM property.ar_dunning_action WHERE run_id=$1 AND status='queued'`, [runRes.body.runId])).rows[0].c);
    ok('Every queued dunning notice has an action in the register to account for it',
      queuedJobs.length === queuedActions && queuedActions >= 1, `${queuedJobs.length} job(s), ${queuedActions} action(s)`);
    // Keyed on the run DATE, not the run id: a run that rolled back took its id
    // with it, so an id-keyed notice minted a brand-new key on the officer's
    // retry and sent every debtor a SECOND final notice.
    const expectKey = (await tdb.query(
      `SELECT 'dunning:' || to_char(run_date,'YYYY-MM-DD') || ':' || $1::text AS k FROM property.ar_dunning_run WHERE id=$2`,
      [sendDebtor, runRes.body.runId])).rows[0].k;
    ok('A queued notice is deduplicated on the debtor and the run date, never on the run id',
      queuedJobs.some((j) => j.dedupe_key === expectKey) && queuedJobs.every((j) => !j.dedupe_key.includes(runRes.body.runId)),
      queuedJobs.map((j) => j.dedupe_key).join(' | '));
    // Re-running the same day derives the SAME key, so the retry after a failed
    // run cannot become a second notice.
    const rerun = await P('/api/ar/dunning/run', { minStage: 'reminder', email: true });
    ok('A re-run the same day is recorded in the register, and writes to NOBODY because the council allows days between letters',
      rerun.status < 300 && rerun.body.runId !== runRes.body.runId && n(rerun.body.count) === 0,
      `${rerun.body.count} written to, ${rerun.body.skipped} passed over`);
    const rerunKey = (await tdb.query(
      `SELECT 'dunning:' || to_char(run_date,'YYYY-MM-DD') || ':' || $1::text AS k FROM property.ar_dunning_run WHERE id=$2`,
      [sendDebtor, rerun.body.runId])).rows[0].k;
    ok('The re-run derives the same dedupe key as the first run', rerunKey === expectKey, `${rerunKey} vs ${expectKey}`);
    // statement email as an ad-hoc action + the dunning notice renders with a demand banner
    const es = await P(`/api/ar/debtors/${capDebtor}/email-statement`, {});
    ok('A statement can be emailed to a debtor on demand', es.status < 300 && es.body?.sent === true);
    const notice = await fetch(BASE + `/api/ar/dunning/${sendDebtor}/notice`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
    ok('The dunning notice renders as HTML with THE COUNCIL’S OWN WORDS above the statement',
      notice.status === 200 && /overdue/i.test(await notice.text()));
    await sink.close();
    await api('PATCH', '/api/email/settings', { enabled: false }, tok);

    /* =======================================================================
     * 8d. THE PER-DEBTOR DUNNING TRAIL IS REACHABLE, AND IT IS ONE DEBTOR'S.
     *
     * WHY THIS SECTION EXISTS AT ALL. `ar.dunningHistory` and its client method
     * `api.arDunningHistory` both existed for a long time with NO SCREEN in
     * apps/web rendering either. Every check above this line passed throughout,
     * because an endpoint that answers correctly over HTTP looks identical to a
     * working feature from a test suite's side of the wire. An unreachable
     * feature is precisely the defect a suite cannot see, so this section looks
     * at the screen as well as at the endpoint, and the check that would have
     * caught it is the source one.
     *
     * WHAT THE TRAIL IS, AND WHY BEING SCOPED MATTERS MORE HERE THAN USUAL. It
     * is every reminder and demand the council has sent ONE debtor, with the
     * overdue balance each demand was made for and the address it went to. It is
     * what an officer reads out when somebody rings to ask what they have been
     * sent, and it is the evidence a council relies on if a debt is referred for
     * recovery. A trail that leaked one debtor's demands into another debtor's
     * record would be a disclosure of somebody else's debt to the person on the
     * telephone, so the scoping is checked against the database rather than
     * inferred from the row count.
     * ==================================================================== */
    section('8d. The dunning trail is reachable from the debtor, and holds only that debtor');
    // A second deeply-overdue debtor, so that "only this debtor's" is a claim with
    // something to exclude rather than a vacuous pass on a one-debtor database.
    const otherDebtor = (await P('/api/ar/debtors', { name: 'Other Overdue Debtor', categoryCode: 'HIRE', termsDays: 14 })).body?.id;
    await P('/api/ar/invoices', { debtorId: otherDebtor, invoiceDate: `${Y0}-09-01`, description: 'Item', lines: [{ description: 'x', quantity: 1, unitPrice: 45, taxable: false }] });
    // Recorded, not emailed: email is switched off again above, and what this
    // section is about is the trail, not delivery (proved further up).
    /* THE SAME DEBTOR IS NOT WRITTEN TO TWICE INSIDE THE COUNCIL'S OWN GAP, and
       a run earlier in this suite already wrote to one of these two. That rule
       is what the collections module added and it is asserted in its own suite;
       here it is simply in the way, so the earlier actions are AGED past the gap
       rather than the rule being turned off. A suite that disabled the rule to
       get its fixture would be testing a product nobody runs. */
    await tdb.query(
      `UPDATE property.ar_dunning_action SET action_date = current_date - 90 WHERE action_date = current_date`);
    const trailRun = await P('/api/ar/dunning/run', { minStage: 'reminder' });
    ok('A run with both debtors overdue records an action for each', trailRun.status < 300 && n(trailRun.body?.count) >= 2, `count ${trailRun.body?.count}`);

    const allActions = (await tdb.query(`SELECT id, debtor_id FROM property.ar_dunning_action`)).rows;
    const mineIds = allActions.filter((a) => a.debtor_id === capDebtor).map((a) => a.id).sort();
    const otherIds = allActions.filter((a) => a.debtor_id === otherDebtor).map((a) => a.id);
    const trail = (await G(`/api/ar/debtors/${capDebtor}/dunning-history`)).body || [];
    const trailIds = trail.map((a) => a.id).sort();
    ok('One debtor’s trail is every action recorded against them and no fewer',
      mineIds.length >= 2 && trailIds.length === mineIds.length && trailIds.every((id, i) => id === mineIds[i]),
      `${trailIds.length} row(s) via the API, ${mineIds.length} in the register`);
    ok('Another debtor’s demands are never in it',
      otherIds.length >= 1 && !trailIds.some((id) => otherIds.includes(id)),
      `${otherIds.length} action(s) belong to the other debtor`);
    ok('Every row carries what a demand has to be able to prove — stage, the overdue balance it was made for, and how it went',
      trail.length >= 1 && trail.every((a) => !!a.stage && a.balance != null && !!a.method && !!a.status),
      trail[0] ? `${trail[0].stage} / ${trail[0].balance} / ${trail[0].method}` : '');
    ok('The other debtor’s own trail is their own, and is not empty',
      ((await G(`/api/ar/debtors/${otherDebtor}/dunning-history`)).body || []).every((a) => otherIds.includes(a.id)) && otherIds.length >= 1);

    /* ---- and it is REACHED. The three checks above would all have passed on the
       day this endpoint had no screen at all. -------------------------------- */
    const WEB_SRC = path.join(__dirname, '..', 'apps', 'web', 'src');
    /* Comments out, through the ONE shared lexer (db/stripcomments.js), before
       any of the three source checks below. All three are positive `.test`s over
       one screen, and the sentence a check looks for is exactly the sort of
       sentence a screen's own comments quote while explaining why it is there —
       "a refused read says so instead of reading as a debtor who was never
       chased" most of all. A rule met by a comment describing the rule is the
       defect the stripper exists to prevent. */
    const { code: stripComments } = require('./stripcomments.js');
    const arScreen = stripComments(fs.readFileSync(path.join(WEB_SRC, 'ArWorkspace.tsx'), 'utf8'));
    ok('…and the screen this was read from is really the screen',
      arScreen.length > 2000 && /ArWorkspace|export function/.test(arScreen), `${arScreen.length} bytes of code`);
    ok('A staff screen renders the trail, from the debtor’s own record',
      /api\.arDunningHistory\(\s*debtor\.id\s*\)/.test(arScreen) && /Reminders and demands sent/.test(arScreen));
    /* A register that says "nothing was ever sent" when the read was REFUSED is
       the defect DataGrid's required `error` prop exists to prevent, and on this
       screen it is the sentence a council would least like to have relied on. The
       drawer draws a plain table inside a dialog rather than a DataGrid, so the
       rule is kept by hand and checked here by the sentence it produces. */
    ok('A refused read says so instead of reading as a debtor who was never chased',
      /That is not the same as a debtor who has never been chased/.test(arScreen));
    /* A dunning trail is a record of money demands made to a person. It belongs
       behind the finance module on the staff app and nowhere else, so nothing in
       the resident app may reach it — checked rather than assumed, because the
       endpoint is now wired up and the next person to want a "my account" screen
       will be looking for exactly this sort of history. */
    const mobileRoots = [path.join(__dirname, '..', 'apps', 'mobile', 'src'), path.join(__dirname, '..', 'apps', 'mobile', 'App.tsx')];
    const mobileFiles = [];
    const walkMobile = (p) => {
      if (!fs.existsSync(p)) return;
      const st = fs.statSync(p);
      if (st.isDirectory()) { for (const e of fs.readdirSync(p)) if (e !== 'node_modules' && e !== 'dist') walkMobile(path.join(p, e)); return; }
      if (/\.(ts|tsx|js|jsx)$/.test(p)) mobileFiles.push(p);
    };
    mobileRoots.forEach(walkMobile);
    /* Comments out here too, and this one is the OTHER direction: it is a
       negative check, so a resident-app file that merely EXPLAINS that it must
       never reach a dunning trail — which is the sentence somebody would write
       the day they were tempted to — fails a resident app that is correct. A
       check that goes red over prose about the rule gets deleted by the next
       person, and then nothing is watching. */
    const mobileHits = mobileFiles.filter((f) => /dunning/i.test(stripComments(fs.readFileSync(f, 'utf8'))));
    ok('Nothing in the resident app reaches a dunning trail or notice',
      mobileFiles.length > 0 && mobileHits.length === 0,
      mobileHits.length ? mobileHits.map((f) => path.basename(f)).join(', ') : `${mobileFiles.length} resident-app file(s) checked`);

    section('9. Access control');
    ok('Unauthenticated invoice is refused', (await api('POST', '/api/ar/invoices', { debtorId, lines: [] })).status === 401);
    ok('Dunning register requires finance permission', (await api('GET', '/api/ar/dunning')).status === 401);
    /* The trail is a list of money demands made to a named person, so it is
       checked here beside the register rather than left to the controller's
       @PermModule('finance') being read correctly by whoever looks next. */
    ok('The per-debtor dunning trail requires finance permission', (await api('GET', `/api/ar/debtors/${capDebtor}/dunning-history`)).status === 401);
  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  ACCOUNTS-RECEIVABLE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Accounts Receivable is working and reconciles to the ledger.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('AR self-test could not run:', e.message); process.exit(2); });
