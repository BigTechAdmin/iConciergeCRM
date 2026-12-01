/* =============================================================================
 * apcontroltest.js: supplier and bill controls in accounts payable (migration
 * 0381; M09 WP05.01 to WP05.11, WP05.15, WP05.16, WP05.20, WP05.21, WP05.23,
 * WP05.24, WP05.31).
 *
 * Routes this suite names:
 *   GET  /api/ap/settings
 *   PUT  /api/ap/settings
 *   GET  /api/ap/supplier-flags
 *   PUT  /api/ap/supplier-flags
 *   GET  /api/ap/bills/awaiting-approval
 *   POST /api/ap/bills/capture
 *   POST /api/ap/bills/import
 *   POST /api/ap/bills/:id/decide
 *   GET  /api/ap/bills/:id/approvals
 *   POST /api/ap/payments/:id/cancel
 *   POST /api/ap/remittances/email
 *   GET  /api/ap/payment-run/:runId/bank-file.csv
 *   GET  /api/ap/reports/trial-balance
 *   GET  /api/ap/reports/open-items
 *   GET  /api/ap/reports/active-creditors
 *   GET  /api/ap/reports/bank-details
 *   GET  /api/ap/reports/spend-by-flag
 *   GET  /api/ap/reports/contractor-super
 *   GET  /api/ap/reports/contractor-super.csv
 *   GET  /api/ap/reports/reimbursements
 *   GET  /api/ap/payment-runs
 *   GET  /api/ap/creditors/:id/payments
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_apcontroltest';
const PORT = 4287;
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
  console.log('LGERP AP controls self-test, building a throwaway test database…');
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
    const today = new Date().toISOString().slice(0, 10);
    const getText = async (p) => { const res = await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + gloria } }); return { status: res.status, text: await res.text() }; };
    const role = (await api('POST', '/api/roles', { name: 'AP clerk', permissions: ['finance.view', 'finance.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'ap_clerk', password: 'copper-kettle-marigold-4', displayName: 'AP Clerk', roleId: role, mustChangePassword: false }, gloria);
    const clerk = (await api('POST', '/api/auth/login', { username: 'ap_clerk', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('An AP clerk signs in', !!clerk);

    section('1. Suppliers checked at the point of entry (WP05.07, WP05.02, WP05.08)');
    r = await api('POST', '/api/ap/creditors', { name: 'Bad ABN Pty Ltd', abn: '12345678901', paymentMethod: 'eft', bankBsb: '062-000', bankAccount: '12345678' }, gloria);
    ok('An ABN that fails the check digit test is refused', r.status === 400 && /check digit/i.test(msgOf(r)), msgOf(r));
    ok('A BSB that is not six digits is refused', (await api('POST', '/api/ap/creditors', { name: 'Bad BSB', abn: '51824753556', bankBsb: '06200', bankAccount: '12345678' }, gloria)).status === 400);
    ok('An account number of three digits is refused', (await api('POST', '/api/ap/creditors', { name: 'Bad Acct', abn: '51824753556', bankBsb: '062000', bankAccount: '123' }, gloria)).status === 400);
    ok('BPAY needs the biller code and reference', (await api('POST', '/api/ap/creditors', { name: 'Telco', abn: '51824753556', paymentMethod: 'bpay', bpayBiller: 'X' }, gloria)).status === 400);
    await api('PUT', '/api/ap/supplier-flags', { code: 'social_enterprise', name: 'Social enterprise' }, gloria);
    r = await api('POST', '/api/ap/creditors', { name: 'Yarn Civil Pty Ltd', abn: '53 004 085 616', paymentMethod: 'eft', bankBsb: '062-000', bankAccount: '11112222', email: 'accounts@yarn.example', postalPostcode: '2350', termsDays: 0,
      isIndigenous: true, contractorSuper: true, superFundName: 'Industry Super', superFundAbn: '13008421761', superFundUsi: 'IND0001AU', superMemberNumber: 'M12345', flags: ['social_enterprise'] }, gloria);
    ok('A local Aboriginal-owned contractor with a super fund is saved', r.status < 300, msgOf(r));
    const yarn = r.body.id;
    r = await api('GET', `/api/ap/creditors/${yarn}`, null, gloria);
    ok('…with its flags and fund held', r.body.isIndigenous === true && r.body.contractorSuper === true && r.body.superFundUsi === 'IND0001AU' && r.body.flags.includes('social_enterprise'));
    const telco = (await api('POST', '/api/ap/creditors', { name: 'Big Telco', abn: '51824753556', paymentMethod: 'bpay', bpayBiller: '23796', bpayCrn: '4455667788', postalPostcode: '3000', termsDays: 0 }, gloria)).body.id;
    ok('A BPAY supplier is saved', !!telco);
    const staff = (await api('POST', '/api/ap/creditors', { name: 'Pat Officer', creditorType: 'staff', paymentMethod: 'eft', bankBsb: '082-057', bankAccount: '44556677', termsDays: 0 }, gloria)).body.id;
    ok('A staff member is set up as a payee for reimbursements (WP05.06)', !!staff && (await val(`SELECT creditor_type FROM property.ap_creditor WHERE id=$1`, [staff])) === 'staff');
    ok('Making a supplier inactive needs a reason', (await api('POST', '/api/ap/creditors', { id: telco, name: 'Big Telco', status: 'inactive' }, gloria)).status === 400);

    section('2. Settings');
    r = await api('PUT', '/api/ap/settings', { localPostcodes: '2350 2351', requireBillApproval: true, contractorSuperRate: 12 }, gloria);
    ok('Local postcodes, bill approval and the super rate are set', r.status < 300 && r.body.requireBillApproval === true && r.body.localPostcodes.includes('2350'), msgOf(r));

    section('3. Bills: approval, duplicates, GST and the invoice issued to council (WP05.01, WP05.09, WP05.24)');
    r = await api('POST', '/api/ap/bills', { creditorId: yarn, supplierRef: 'YC-100', invoiceDate: today, dueDate: today, issuedToCouncil: true, description: 'Kerb works', gst: 500, lines: [{ description: 'Kerb and gutter', amount: 5000, taxable: true, labourAmount: 3000, expenseAccountCode: '5400' }] }, clerk);
    ok('A bill entered by the clerk waits for approval', r.status < 300 && r.body.status === 'awaiting_approval', msgOf(r));
    const b1 = r.body.id;
    ok('…and records that it was issued to the council', (await val(`SELECT issued_to_council FROM property.ap_invoice WHERE id=$1`, [b1])) === true);
    ok('…and the labour on the line', Number(await val(`SELECT labour_amount FROM property.ap_invoice_line WHERE invoice_id=$1`, [b1])) === 3000);
    r = await api('POST', '/api/ap/bills', { creditorId: yarn, supplierRef: 'yc 100', invoiceDate: today, lines: [{ description: 'x', amount: 10 }] }, clerk);
    ok('The same supplier invoice number again is caught', r.status === 400 && /already been entered/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/ap/bills', { creditorId: yarn, supplierRef: 'YC-101', invoiceDate: today, gst: 50, lines: [{ description: 'Materials', amount: 100, taxable: true }] }, clerk);
    ok('GST on the invoice that does not match the lines is caught', r.status === 400 && /GST/.test(msgOf(r)), msgOf(r));
    ok('GST on a GST-free line is caught', (await api('POST', '/api/ap/bills', { creditorId: yarn, supplierRef: 'YC-102', invoiceDate: today, lines: [{ description: 'Fee', amount: 100, taxable: false, gstAmount: 10 }] }, clerk)).status === 400);
    ok('A bill waiting for approval is not in the payment run', !((await api('GET', `/api/ap/payment-run/preview?asAt=2030-01-01`, null, gloria)).body.creditors || []).some((x) => x.creditorId === yarn));
    ok('The waiting list shows it', ((await api('GET', '/api/ap/bills/awaiting-approval', null, gloria)).body || []).some((x) => x.id === b1));
    r = await api('POST', `/api/ap/bills/${b1}/decide`, { decision: 'approve' }, clerk);
    ok('The clerk who entered it cannot approve it', r.status === 403 || (r.status === 400 && /somebody other/.test(msgOf(r))), msgOf(r));
    r = await api('POST', `/api/ap/bills/${b1}/decide`, { decision: 'approve', note: 'Checked against the work order' }, gloria);
    ok('Somebody else approves it', r.status === 200 && r.body.status === 'approved', msgOf(r));
    r = await api('GET', `/api/ap/bills/${b1}/approvals`, null, gloria);
    ok('…and the approval trail shows both steps with who and when', (r.body || []).length === 2 && r.body[1].decision === 'approved' && !!r.body[1].decidedBy);
    const b2 = (await api('POST', '/api/ap/bills', { creditorId: yarn, supplierRef: 'YC-103', invoiceDate: today, lines: [{ description: 'Wrong job', amount: 200 }] }, clerk)).body.id;
    ok('Declining needs a reason', (await api('POST', `/api/ap/bills/${b2}/decide`, { decision: 'decline' }, gloria)).status === 400);
    r = await api('POST', `/api/ap/bills/${b2}/decide`, { decision: 'decline', note: 'Not our job' }, gloria);
    ok('A declined bill is cancelled off the creditor', r.status === 200 && (await val(`SELECT status FROM property.ap_invoice WHERE id=$1`, [b2])) === 'declined' && Number(await val(`SELECT balance FROM property.ap_invoice WHERE id=$1`, [b2])) === 0);
    await api('PUT', '/api/ap/settings', { localPostcodes: '2350 2351', requireBillApproval: false, contractorSuperRate: 12 }, gloria);
    const tb = (await api('POST', '/api/ap/bills', { creditorId: telco, supplierRef: 'TEL-55', invoiceDate: today, dueDate: today, lines: [{ description: 'Phones', amount: 300, taxable: true }] }, gloria)).body.id;
    const sb = (await api('POST', '/api/ap/bills', { creditorId: staff, supplierRef: 'CLAIM-1', invoiceDate: today, dueDate: today, description: 'Conference parking', lines: [{ description: 'Parking', amount: 40, taxable: false }] }, gloria)).body.id;
    ok('With approval off, bills are approved on entry', (await val(`SELECT status FROM property.ap_invoice WHERE id=$1`, [tb])) === 'approved' && !!sb);

    section('4. Payment methods, the bank file, cancelling a failed payment (WP05.10, WP05.11)');
    r = await api('POST', '/api/ap/payment-run', { asAt: today, creditorIds: [yarn, telco, staff] }, gloria);
    ok('A payment run pays the contractor by EFT, the telco by BPAY and the staff member', r.status < 300 && r.body.paid === 3, JSON.stringify(r.body).slice(0, 300));
    const runId = r.body.runId;
    const f = await getText(`/api/ap/payment-run/${runId}/bank-file.csv`);
    const rows = f.text.trim().split('\r\n');
    ok('The CSV bank file has the EFT and BPAY payments', f.status === 200 && rows.length === 4 && rows.some((x) => x.startsWith('BPAY') && x.includes('23796') && x.includes('4455667788')) && rows.some((x) => x.startsWith('EFT') && x.includes('062-000') && x.includes('11112222')), f.text.slice(0, 300));
    ok('The payment run is listed with its payments', ((await api('GET', '/api/ap/payment-runs', null, gloria)).body || []).some((x) => x.runId === runId && x.payments === 3));
    r = await api('POST', '/api/ap/remittances/email', { runId }, gloria);
    ok('Remittances are emailed to suppliers with an address, and the others listed', r.status === 200 && r.body.sent === 1 && r.body.noEmail.includes('Big Telco'), JSON.stringify(r.body));
    const telPay = await val(`SELECT id FROM property.ap_payment WHERE creditor_id=$1 AND run_id=$2`, [telco, runId]);
    ok('Cancelling a payment needs the reason', (await api('POST', `/api/ap/payments/${telPay}/cancel`, {}, gloria)).status === 400);
    r = await api('POST', `/api/ap/payments/${telPay}/cancel`, { reason: 'BPAY rejected: wrong reference' }, gloria);
    ok('A failed payment is cancelled', r.status === 200 && r.body.billsReopened === 1, msgOf(r));
    ok('…the bill is unpaid again', Number(await val(`SELECT balance FROM property.ap_invoice WHERE id=$1`, [tb])) === 330 && (await val(`SELECT status FROM property.ap_invoice WHERE id=$1`, [tb])) === 'approved');
    ok('…the creditor owes it again', Number(await val(`SELECT balance FROM property.ap_creditor WHERE id=$1`, [telco])) === 330);
    ok('The creditor\'s payments show the cancellation and its reason', ((await api('GET', `/api/ap/creditors/${telco}/payments`, null, gloria)).body || []).some((x) => x.status === 'cancelled' && /rejected/.test(x.cancelReason)));
    ok('…and it cannot be cancelled twice', (await api('POST', `/api/ap/payments/${telPay}/cancel`, { reason: 'again' }, gloria)).status === 400);
    r = await api('POST', '/api/ap/creditors', { id: telco, name: 'Big Telco', abn: '51824753556', paymentMethod: 'bpay', bpayBiller: '23796', bpayCrn: '4455667788', status: 'closed', statusReason: 'Contract ended' }, gloria);
    ok('A supplier is closed with a reason', r.status < 300, msgOf(r));
    ok('A closed supplier takes no new bill', (await api('POST', '/api/ap/bills', { creditorId: telco, supplierRef: 'TEL-56', invoiceDate: today, lines: [{ description: 'x', amount: 10 }] }, gloria)).status === 400);
    ok('…and no payment', (await api('POST', '/api/ap/payments', { creditorId: telco, amount: 10 }, gloria)).status === 400);
    ok('…and is out of the creditor list', !((await api('GET', '/api/ap/creditors', null, gloria)).body || []).some((x) => x.id === telco));

    section('5. Reports (WP05.02, WP05.03, WP05.15, WP05.16, WP05.21, WP05.31)');
    r = await api('GET', `/api/ap/reports/trial-balance?from=${today}&to=${today}`, null, gloria);
    const yrow = (r.body.rows || []).find((x) => x.name === 'Yarn Civil Pty Ltd');
    ok('The creditor trial balance shows billed and paid for the period', !!yrow && Number(yrow.billed) >= 5500 && Number(yrow.paid) >= 5500, JSON.stringify(yrow));
    ok('…and opening plus movements is the closing balance for every creditor', (r.body.rows || []).every((x) => near(x.opening + x.billed - x.paid + x.adjusted, x.closing)));
    r = await api('GET', `/api/ap/reports/open-items?asAt=${today}`, null, gloria);
    ok('The open item listing shows the reopened telco bill', (r.body.items || []).some((x) => x.creditor === 'Big Telco' && near(x.owing, 330)));
    r = await api('GET', '/api/ap/reports/active-creditors', null, gloria);
    ok('Active creditors show the date each was last used', (r.body || []).some((x) => x.name === 'Yarn Civil Pty Ltd' && String(x.lastUsed).slice(0, 10) === today));
    r = await api('GET', '/api/ap/reports/bank-details', null, gloria);
    ok('The bank details report lists BSB and account for the administrator', (r.body || []).some((x) => x.name === 'Yarn Civil Pty Ltd' && x.accountNumber === '11112222'));
    ok('…and the AP clerk cannot open it', (await api('GET', '/api/ap/reports/bank-details', null, clerk)).status === 403);
    r = await api('GET', `/api/ap/reports/spend-by-flag?from=${today}&to=${today}`, null, gloria);
    const fl = (n) => (r.body.byFlag || []).find((x) => x.flag === n);
    ok('Spend by flag counts the Aboriginal-owned and local contractor', near(fl('Aboriginal and Torres Strait Islander business')?.spend, 5000) && near(fl('Local')?.spend, 5000), JSON.stringify(r.body.byFlag));
    ok('…the Melbourne telco as out of region', (fl('Out of region')?.spend || 0) >= 300);
    ok('…the council\'s own flag', near(fl('Social enterprise')?.spend, 5000));
    ok('…and staff reimbursements are not supplier spend', !(r.body.suppliers || []).some((x) => x.name === 'Pat Officer'));
    r = await api('GET', `/api/ap/reports/contractor-super?from=${today}&to=${today}`, null, gloria);
    ok('Contractor super is 12% of the labour on bills paid in the period', (r.body.lines || []).length === 1 && near(r.body.lines[0].labour, 3000) && near(r.body.total, 360), JSON.stringify(r.body).slice(0, 300));
    const sf = await getText(`/api/ap/reports/contractor-super.csv?from=${today}&to=${today}`);
    ok('…and the clearing house file carries the fund, member and amount', sf.status === 200 && sf.text.includes('IND0001AU') && sf.text.includes('M12345') && sf.text.includes('360.00'), sf.text.slice(0, 200));
    r = await api('GET', `/api/ap/reports/reimbursements?from=${today}&to=${today}`, null, gloria);
    ok('Staff reimbursements for the period are listed', (r.body.rows || []).some((x) => x.payee === 'Pat Officer' && near(x.amount, 40)));

    section('6. Importing recurring bills and capturing an invoice (WP05.23, WP05.01)');
    const cnum = await val(`SELECT creditor_number FROM property.ap_creditor WHERE id=$1`, [yarn]);
    const csv = `Creditor,Invoice number,Invoice date,Description,Amount,GST,Account\n${cnum},FUEL-1,${today},Fuel October,1000,100,5400\n${cnum},FUEL-2,${today},Fuel November,800,80,5400\nNOPE,X-1,${today},Nobody,10,1,5400\n${cnum},FUEL-1,${today},Fuel again,1000,100,5400\n`;
    r = await api('POST', '/api/ap/bills/import', { content: csv, preview: true }, gloria);
    ok('A preview of the import reads every row', r.status === 200 && r.body.results.length === 4 && r.body.loaded === 3, JSON.stringify(r.body).slice(0, 300));
    r = await api('POST', '/api/ap/bills/import', { content: csv }, gloria);
    ok('The import loads the good rows and rejects the unknown creditor and the duplicate, one row at a time', r.body.loaded === 2 && r.body.rejected === 2 && r.body.results.some((x) => !x.ok && /already been entered/.test(x.reason)), JSON.stringify(r.body).slice(0, 400));
    const text = `TAX INVOICE\nYarn Civil Pty Ltd ABN 53 004 085 616\nBill to: Demo Council\nInvoice No: YC-200\nInvoice Date: 15/10/2026\nPurchase Order: PO-99999\nSubtotal $1,000.00\nGST $100.00\nTotal Amount Due $1,100.00`;
    r = await api('POST', '/api/ap/bills/capture', { text }, gloria);
    const fl2 = r.body.fields || {};
    ok('An emailed invoice is read: supplier by ABN, invoice number, date, total and GST', r.status === 200 && fl2.creditor?.id === yarn && fl2.invoiceNumber === 'YC-200' && fl2.invoiceDate === '2026-10-15' && near(fl2.total, 1100) && near(fl2.gst, 100), JSON.stringify(r.body));
    ok('…and the PO number', fl2.poNumber === 'PO-99999');
    const pdf = (() => { const zlib = require('zlib'); const content = zlib.deflateSync(Buffer.from('BT /F1 12 Tf 72 720 Td (TAX INVOICE) Tj T* (ABN 53 004 085 616) Tj T* (Invoice Number: YC-300) Tj T* (Total $2,200.00) Tj T* (GST $200.00) Tj ET'));
      return Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj << /Length ' + content.length + ' /Filter /FlateDecode >>\nstream\n'), content, Buffer.from('\nendstream\nendobj\n%%EOF')]).toString('base64'); })();
    r = await api('POST', '/api/ap/bills/capture', { fileBase64: pdf }, gloria);
    ok('A PDF invoice with a text layer is read the same way', r.status === 200 && r.body.source === 'pdf' && r.body.fields.invoiceNumber === 'YC-300' && near(r.body.fields.total, 2200) && r.body.fields.creditor?.id === yarn, JSON.stringify(r.body).slice(0, 300));

    // A SCAN: no text layer at all, read by OCR on the council's own server.
    const fx = (n) => require('fs').readFileSync(require('path').join(__dirname, 'fixtures', n)).toString('base64');
    r = await api('POST', '/api/ap/bills/capture', { fileBase64: fx('scanned-invoice.png') }, gloria);
    const so = r.body.fields || {};
    ok('A scanned invoice image is read by OCR: invoice number, date, PO number, total and GST', r.status === 200 && r.body.source === 'ocr' && so.invoiceNumber === 'HC-20418' && so.invoiceDate === '2026-10-14' && so.poNumber === 'PO-000123' && near(so.total, 4950) && near(so.gst, 450) && near(so.net, 4500), JSON.stringify(r.body).slice(0, 500));
    ok('…and the supplier ABN, checked digit by digit', so.supplierAbn === '51824753556');
    ok('…and the officer is told it came from a scan, with how sure the engine was', r.body.ocr && r.body.ocr.confidence >= 70 && /read from a scan/.test(r.body.note || ''), JSON.stringify(r.body.ocr));
    r = await api('POST', '/api/ap/bills/capture', { fileBase64: fx('scanned-invoice.pdf') }, gloria);
    ok('A scanned PDF (a page image, no text layer) is read the same way, not mistaken for text', r.status === 200 && r.body.source === 'ocr' && r.body.fields.invoiceNumber === 'HC-20418' && near(r.body.fields.total, 4950), JSON.stringify(r.body).slice(0, 400));
    r = await api('POST', '/api/ap/bills/capture', { fileBase64: Buffer.from('MZ\x90\x00 not an image at all, an executable perhaps').toString('base64') }, gloria);
    ok('A file that is not an image or a PDF is refused by its contents, not its name', r.status === 400 && /PNG, JPEG/.test(r.body.message || ''), JSON.stringify(r.body));
    {
      const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'apps', 'api', 'src', 'common', 'ocr.service.ts'), 'utf8');
      const { OcrService } = require(require('path').join(__dirname, '..', 'apps', 'api', 'dist', 'common', 'ocr.service.js'));
      const lp = OcrService.langPath();
      ok('The OCR language model is read from the shipped package, never fetched from the internet', !/^https?:/i.test(lp) && require('fs').existsSync(require('path').join(lp, 'eng.traineddata.gz')) && /cacheMethod: 'none'/.test(src) && !/https?:\/\//.test(src.replace(/^\s*(\*|\/\/).*$/gm, '')), lp);
    }
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  AP CONTROLS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
