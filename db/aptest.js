/* =============================================================================
 * LGERP accounts-payable self-test — verifies the creditors (AP) module.
 *
 * Builds a throwaway database, starts the server, then proves the AP ledger is
 * correct and that it stays reconciled to the general ledger at every step:
 *   • a bill computes GST correctly (only on taxable lines) and posts a
 *     balanced journal (expense + GST-paid Dr, creditors control Cr);
 *   • a payment allocates to open bills oldest-first and reduces the balance;
 *   • a batch payment run pays every bill due and produces an ABA bank file;
 *   • the Creditors Control account always equals the sum of creditor balances;
 *   • aging buckets, remittance advice and bill cancellation work.
 *
 * Run it with Test.bat (recommended) or:  node aptest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_aptest';
const PORT = 4109;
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
  console.log('LGERP accounts-payable self-test — building a throwaway test database…');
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
  const controlBal = async () => n((await G('/api/ap/reconcile')).body?.controlBalance);

  try {
    section('1. Creditors & categories');
    const cats = (await G('/api/ap/categories')).body || [];
    ok('Creditor categories are seeded with expense accounts', cats.length >= 3 && cats.every((c) => c.expenseAccountCode));
    let creditors = (await G('/api/ap/creditors')).body || [];
    ok('Demo creditors are present', creditors.length >= 3);
    let r = await P('/api/ap/creditors', { name: 'Test Plumbing Co', email: 't@plumb.example', abn: '53 004 085 616', categoryCode: 'CONTRACTOR', termsDays: 30, paymentMethod: 'eft', bankBsb: '062-000', bankAccount: '12345678' });
    const creditorId = r.body?.id;
    ok('Create a creditor (auto number)', !!creditorId && !!r.body?.creditorNumber, r.body?.creditorNumber);

    section('2. Bill with GST posts a balanced journal');
    r = await P('/api/ap/bills', { creditorId, supplierRef: 'INV-9001', invoiceDate: `${Y0}-09-01`, description: 'Depot repairs', lines: [
      { description: 'Labour', amount: 400, taxable: true },
      { description: 'Council-exempt levy', amount: 80, taxable: false },
    ] });
    const billId = r.body?.id;
    ok('Bill created', !!billId, r.body?.billNumber);
    ok('Subtotal = $480, GST = $40 (only the taxable line), total = $520', near(r.body?.subtotal, 480) && near(r.body?.gst, 40) && near(r.body?.total, 520), `sub ${r.body?.subtotal} gst ${r.body?.gst}`);
    let tb = (await G('/api/finance/trial-balance')).body;
    ok('GL still balances after the bill', tb.balanced === true);
    ok('Creditors control = $520 (posted to the ledger)', near(await controlBal(), 520));
    let recon = (await G('/api/ap/reconcile')).body;
    ok('AP reconciles: control = sum of creditor balances', recon.matched === true && near(recon.controlBalance, recon.creditorBalances));

    section('3. GST paid is recorded as an input credit');
    const tbFull = (await G('/api/finance/trial-balance')).body;
    const gstPaid = (tbFull.rows || tbFull.accounts || []).find((a) => a.code === '1300');
    ok('GST Paid (1300) carries a $40 debit input credit', !!gstPaid && near(n(gstPaid.debit) - n(gstPaid.credit), 40), gstPaid ? `${gstPaid.debit}/${gstPaid.credit}` : 'missing');

    section('4. Payment allocates to the bill (open-item)');
    r = await P('/api/ap/payments', { creditorId, amount: 300, method: 'eft', reference: 'PART1' });
    const payId = r.body?.id;
    ok('Payment allocates $300 to the open bill', near(r.body?.allocated, 300) && near(r.body?.unallocated, 0));
    let cv = (await G(`/api/ap/creditors/${creditorId}`)).body;
    ok('Bill is now part-paid with $220 outstanding', cv.invoices[0].status === 'part_paid' && near(cv.invoices[0].balance, 220));
    ok('Creditor balance is $220', near(cv.balance, 220));
    ok('Creditors control follows to $220', near(await controlBal(), 220));

    section('5. Remittance advice renders');
    const rem = await fetch(BASE + `/api/ap/payments/${payId}/remittance`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
    ok('Remittance advice renders as HTML', rem.status === 200 && (await rem.text()).includes('Remittance Advice'));

    section('6. Aging & bill printing');
    const aged = (await G('/api/ap/aged')).body;
    ok('Aged-creditors totals equal the control balance', near(aged.totals.total, 220), `aged ${aged.totals.total}`);
    ok('The 2025 bill ages into the 90+ bucket', near(aged.totals.d90plus, 220));
    const billHtml = await fetch(BASE + `/api/ap/bills/${billId}/print`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
    ok('Bill prints as HTML', billHtml.status === 200 && (await billHtml.text()).includes('Supplier Bill'));

    section('7. Batch payment run + ABA file');
    // add a second bill on another creditor with bank details, then run
    r = await P('/api/ap/bills', { creditorId, supplierRef: 'INV-9002', invoiceDate: `${Y}-09-10`, description: 'More work', lines: [{ description: 'Extra labour', amount: 100, taxable: true }] });
    ok('Second bill created (total $110)', near(r.body?.total, 110));
    const preview = (await G('/api/ap/payment-run/preview?asAt=2026-01-01')).body;
    ok('Payment run preview lists creditors due', preview.count >= 1 && n(preview.total) > 0, `due ${preview.total}`);
    const owedBefore = await controlBal();
    r = await P('/api/ap/payment-run', { asAt: `${Y1}-01-01` });
    ok('Payment run posts payments', r.status < 300 && n(r.paid || r.body?.paid) >= 1, `paid ${r.body?.paid}`);
    const runId = r.body?.runId;
    ok('Payment run clears the outstanding balance', near(await controlBal(), 0), `ctrl ${await controlBal()}`);
    ok('GL still balances after the run', (await G('/api/finance/trial-balance')).body.balanced === true);
    const aba = await fetch(BASE + `/api/ap/payment-run/${runId}/aba?bsb=062-001&account=99990000&name=DEMO COUNCIL`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
    const abaText = await aba.text();
    ok('ABA bank file generates', aba.status === 200 && abaText.length > 100 && abaText.startsWith('0'));
    ok('ABA file has a type-7 total record', /\r\n7/.test(abaText));

    section('8. Cancel an unpaid bill reverses its journal');
    r = await P('/api/ap/bills', { creditorId, supplierRef: 'INV-9003', invoiceDate: `${Y}-09-20`, description: 'To be cancelled', lines: [{ description: 'Oops', amount: 200, taxable: true }] });
    const cancelId = r.body?.id;
    ok('Creditors control rose to $220 with the new bill', near(await controlBal(), 220));
    r = await P(`/api/ap/bills/${cancelId}/cancel`, {});
    ok('Bill cancelled', r.status < 300 && r.body?.ok === true);
    ok('Creditors control back to $0 after cancellation', near(await controlBal(), 0));
    ok('Still reconciled after cancellation', (await G('/api/ap/reconcile')).body.matched === true);

    section('8b. Full BAS (GST + PAYG) + TPAR / no-ABN withholding');
    // a contractor that quoted NO ABN, billed and paid this period
    const naId = (await P('/api/ap/creditors', { name: 'No-ABN Cleaning', categoryCode: 'CONTRACTOR', termsDays: 14 })).body?.id;
    ok('Create a contractor that quoted no ABN', !!naId);
    await P('/api/ap/bills', { creditorId: naId, supplierRef: 'NA-1', description: 'Cleaning services', lines: [{ description: 'Cleaning', amount: 1000, taxable: true }] });
    const napay = await P('/api/ap/payments', { creditorId: naId, amount: 1100, method: 'eft', reference: 'PAY-NA' });
    ok('Pay the no-ABN contractor $1,100', napay.status < 300);
    ok('The payment withholds 47% and pays the supplier the net', near(napay.body?.withheld, 517, 0.5) && near(napay.body?.netPaid, 583, 0.5), `withheld ${napay.body?.withheld} net ${napay.body?.netPaid}`);
    ok('The withheld amount is posted to PAYG Withholding Payable (2210)', near((await G('/api/finance/withholding/balance')).body?.balance, 517, 0.5));
    ok('The supplier bill is settled in full even though only the net was paid', near((await G(`/api/ap/creditors/${naId}`)).body?.balance, 0, 0.01));
    ok('AP still reconciles after withholding (control = sum of creditor balances)', (await G('/api/ap/reconcile')).body?.matched === true);
    ok('The GL still balances with the three-legged withholding journal', (await G('/api/finance/trial-balance')).body?.balanced === true);
    const winFrom = new Date(Date.now() - 200 * 86400000).toISOString().slice(0, 10);
    const winTo = new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10);
    const bas = (await G(`/api/finance/bas?from=${winFrom}&to=${winTo}`)).body;
    ok('The BAS worksheet returns the full GST labels (G1/G10/G11/1A/1B)', bas && 'g1TotalSales' in bas && 'g10CapitalPurchases' in bas && 'g11NonCapitalPurchases' in bas && 'gstOnSales' in bas && 'gstOnPurchases' in bas);
    ok('The BAS worksheet returns the PAYG labels (W1/W2/W4)', 'w1Wages' in bas && 'w2Withheld' in bas && 'w4NoAbnWithheld' in bas);
    ok('W4 (no-ABN withholding) is computed on the no-ABN payment', n(bas.w4NoAbnWithheld) > 0);
    // no-ABN withholding detail
    const wh = (await G(`/api/finance/withholding?from=${winFrom}&to=${winTo}`)).body;
    ok('The no-ABN supplier appears in the withholding report at 47%', wh.suppliers.some((s) => s.id === naId) && near(wh.totalWithheld, wh.totalGross * 0.47, 1));
    // record PAYG W1/W2 for the period, then the net-to-ATO reconciles
    await P('/api/finance/bas/period', { from: winFrom, to: winTo, w1Wages: 500000, w2Withheld: 120000 });
    const bas2 = (await G(`/api/finance/bas?from=${winFrom}&to=${winTo}`)).body;
    ok('Recorded PAYG (W1/W2) flows into the BAS', near(bas2.w1Wages, 500000) && near(bas2.w2Withheld, 120000));
    ok('Net to the ATO = 1A + W2 + W4 − 1B', near(bas2.netToAto, bas2.gstOnSales + bas2.w2Withheld + bas2.w4NoAbnWithheld - bas2.gstOnPurchases, 0.02));
    // TPAR for the FY that contains the payment (today)
    const nowd = new Date(); const sy = nowd.getUTCMonth() >= 6 ? nowd.getUTCFullYear() : nowd.getUTCFullYear() - 1;
    const curFy = `${sy}/${String((sy + 1) % 100).padStart(2, '0')}`;
    const tpar = (await G(`/api/finance/tpar?year=${curFy}`)).body;
    ok('TPAR lists the contractor with the gross amount paid', (tpar.suppliers || []).some((s) => s.id === naId && n(s.grossPaid) >= 1100));
    ok('The no-ABN contractor has 47% tax withheld in the TPAR', n((tpar.suppliers || []).find((s) => s.id === naId)?.taxWithheld) > 0);
    const tparHtml = await fetch(BASE + `/api/finance/reports/tpar?year=${curFy}`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
    ok('The TPAR renders as a printable report', tparHtml.status === 200 && /Taxable Payments Annual Report/.test(await tparHtml.text()));
    // remit the withholding to the ATO — clears the liability (Dr 2210, Cr cash)
    const remit = await P('/api/finance/withholding/remit', {});
    ok('Remitting PAYG withholding to the ATO posts a journal for the held amount', remit.status < 300 && near(remit.body?.remitted, 517, 0.5));
    ok('The PAYG Withholding Payable liability is cleared after remittance', near((await G('/api/finance/withholding/balance')).body?.balance, 0, 0.01));
    ok('The GL still balances after the remittance', (await G('/api/finance/trial-balance')).body?.balanced === true);
    ok('There is nothing left to remit', (await P('/api/finance/withholding/remit', {})).status >= 400);

    section('9. Access control');
    ok('Unauthenticated bill is refused', (await api('POST', '/api/ap/bills', { creditorId, lines: [] })).status === 401);
    ok('BAS/TPAR require finance permission', (await api('GET', '/api/finance/tpar')).status === 401);
  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  ACCOUNTS-PAYABLE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Accounts Payable is working and reconciles to the ledger.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('AP self-test could not run:', e.message); process.exit(2); });
