/* =============================================================================
 * LGERP Payments & Transactions self-test.
 *
 * Builds a throwaway database, then proves the transaction register end to end:
 *   • take a payment against a fee charge — posts to the GL and marks the charge paid;
 *   • full payment-gateway capture (BPOINT receipt / trans no / auth / card);
 *   • partial refund then full refund — linked to the original, reversing the GL;
 *   • bond payment posts to the bond liability; a bond refund releases it;
 *   • a declined payment is recorded but not posted and doesn't pay the charge;
 *   • the register lists everything and reconciles to the GL bank movement.
 *
 * Run it with Test.bat (recommended) or:  node paymenttest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_paytest';
const PORT = 4115;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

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
  console.log('LGERP Payments self-test — building a throwaway test database…');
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
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => Object.values((await tdb.query(q, p)).rows[0] || {})[0];
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);

  try {
    const fees = (await G('/api/fees/fees')).body || [];
    const hall = fees.find((f) => f.feeCode === 'HALL_HIRE_HR');  // per_unit GST 27.50
    const bond = fees.find((f) => f.feeCode === 'HALL_BOND');     // bond 500
    const cert = fees.find((f) => f.feeCode === 'CERT_10_7_2');   // flat gst-free 67

    section('1. Gateways are configured');
    const gws = (await G('/api/payments/gateways')).body || [];
    ok('Payment gateways are seeded (BPOINT default)', gws.length >= 3 && gws.some((g) => g.code === 'BPOINT' && g.isDefault));

    section('2. Take a payment against a fee (full gateway capture + GL)');
    let r = await P('/api/payments/take', {
      feeId: hall.id, quantity: 4, cardHolder: 'Nabil Saleh', regarding: 'Booking Reference No: 661', moduleCode: 'bookings',
      method: 'card', gateway: 'BPOINT', bankReceipt: '55558319305', bankTransNo: '1673099305',
      cardType: 'Visa', cardLast4: '4242', authCode: 'A12345', crn: 'CRN-661',
    });
    const payId = r.body.id; const payReceipt = r.body.councilReceipt;
    ok('Payment recorded and approved', r.status < 300 && r.body.status === 'approved' && !!payReceipt, `receipt ${payReceipt}`);
    ok('Amount = 4 × 27.50 = 110.00 with 10.00 GST', near(r.body.amount, 110) && near(r.body.gstAmount, 10));
    ok('A GL journal was posted (bank debit)', !!(await val(`SELECT gl_journal_id FROM property.payment_transaction WHERE id=$1`, [payId])));
    ok('Bank (1100) was debited 110 for this payment', near(await val(
      `SELECT SUM(e.debit - e.credit) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id WHERE a.code='1100' AND j.source='payment'`), 110));
    const reg1 = (await G('/api/payments/transactions')).body || [];
    const row = reg1.find((x) => x.id === payId);
    ok('Register shows full gateway details', row && row.bankReceipt === '55558319305' && row.bankTransNo === '1673099305' && row.cardHolder === 'Nabil Saleh' && row.authCode === 'A12345');
    ok('The fee charge is marked paid', (await val(`SELECT status FROM property.fee_charge WHERE id=(SELECT fee_charge_id FROM property.payment_transaction WHERE id=$1)`, [payId])) === 'paid');

    section('3. Partial refund then full refund (linked + reversing GL)');
    r = await P(`/api/payments/transactions/${payId}/refund`, { amount: 40, reason: 'Part cancellation' });
    ok('Partial refund creates a linked refund transaction', r.status < 300 && r.body.action === 'refund' && near(r.body.refunded, 40) && r.body.fullyRefunded === false);
    ok('Original trans no is carried on the refund', (await val(`SELECT original_trans_no FROM property.payment_transaction WHERE id=$1`, [r.body.id])) === '1673099305');
    ok('Refund reverses bank by 40 (net bank now 70)', near(await val(
      `SELECT SUM(e.debit - e.credit) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id WHERE a.code='1100' AND j.source IN ('payment','payment-refund')`), 70));
    ok('Charge falls back to part-paid', (await val(`SELECT status FROM property.fee_charge WHERE id=(SELECT fee_charge_id FROM property.payment_transaction WHERE id=$1)`, [payId])) === 'part_paid');
    ok('Refund is capped at the remaining amount', (await P(`/api/payments/transactions/${payId}/refund`, { amount: 999 })).status >= 400);
    r = await P(`/api/payments/transactions/${payId}/refund`, {});   // refund the rest (70)
    ok('Full refund of the remainder succeeds', r.status < 300 && near(r.body.refunded, 70) && r.body.fullyRefunded === true);
    ok('A fully-refunded original can\'t be refunded again', (await P(`/api/payments/transactions/${payId}/refund`, { amount: 5 })).status >= 400);

    section('4. Bond payment + bond refund (held liability)');
    r = await P('/api/payments/take', { feeId: bond.id, cardHolder: 'Nabil Saleh', regarding: 'Booking 661 bond', moduleCode: 'bookings', method: 'card', gateway: 'BPOINT', bankReceipt: '55559999001', bankTransNo: '1673200001' });
    const bondPayId = r.body.id;
    ok('Bond payment is flagged as a bond, no GST', r.body.isBond === true && near(r.body.amount, 500) && near(r.body.gstAmount, 0));
    ok('Bond posts to Bonds Held (2500) not revenue', near(await val(
      `SELECT SUM(e.credit - e.debit) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id WHERE a.code='2500' AND j.source='payment'`), 500));
    r = await P(`/api/payments/transactions/${bondPayId}/refund`, { reason: 'Bond returned' });
    ok('Refunding a bond uses the bond_refund action', r.status < 300 && r.body.action === 'bond_refund' && near(r.body.refunded, 500));
    ok('Bond liability is released back to zero', near(await val(
      `SELECT COALESCE(SUM(e.credit - e.debit),0) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id WHERE a.code='2500' AND j.source IN ('payment','payment-refund')`), 0));

    section('5. A declined gateway result is recorded but not posted');
    r = await P('/api/payments/take', { feeId: cert.id, cardHolder: 'Test Decline', method: 'card', gateway: 'BPOINT', status: 'declined', responseCode: '05', responseText: 'Do Not Honour' });
    ok('Declined payment is stored with the response', r.body.status === 'declined');
    ok('Declined payment posts NO GL journal', !(await val(`SELECT gl_journal_id FROM property.payment_transaction WHERE id=$1`, [r.body.id])));

    section('6. A standalone approved payment + reconcile + export');
    await P('/api/payments/take', { feeId: cert.id, cardHolder: 'Gloria Jean', method: 'eftpos', gateway: 'COUNTER', bankReceipt: '55559143253', bankTransNo: '1673103253' });
    const recon = (await G('/api/payments/reconcile')).body;
    ok('The register reconciles to the GL bank movement', recon.reconciled === true, `register ${recon.registerNet} vs GL ${recon.glBankMovement}`);
    const sum = (await G('/api/payments/summary')).body;
    ok('Summary reports payments, refunds and bonds', n(sum.payments) >= 2 && n(sum.refunds) >= 3 && n(sum.bonds) >= 1);
    const csv = (await api('GET', '/api/payments/export.csv', null, tok)).text;
    ok('CSV export has a header + rows', csv.split('\n')[0].includes('Council Receipt') && csv.split('\n')[0].includes('Bank Trans No') && csv.split('\n').length > 3);
    ok('Unauthenticated access is refused', (await api('GET', '/api/payments/transactions')).status === 401);

  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  PAYMENTS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The transactions register works and reconciles to the ledger.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Payments self-test could not run:', e.message); process.exit(2); });
