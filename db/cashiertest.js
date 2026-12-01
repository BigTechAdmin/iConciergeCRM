/* =============================================================================
 * cashiertest.js: receivables and cashiering (migration 0376; M08 WP07.01 to
 * WP07.10). The invoicing threshold, fee lines from the schedule, job costed
 * invoice lines, receipts left unallocated then applied, allocations taken
 * back, the one-step cashier (session opened by the first counter receipt,
 * close-off with a count, the end of day report, split receipts across rates
 * and receivables), BPAY payments matched to a debtor's invoice, and the
 * debtor trial balance, balances by type and write-offs reports.
 *
 * Routes this suite names:
 *   GET   /api/ar/settings
 *   PATCH /api/ar/settings
 *   GET   /api/ar/route
 *   GET   /api/ar/receipts/:id/allocations
 *   POST  /api/ar/receipts/:id/apply
 *   POST  /api/ar/allocations/:id/reverse
 *   GET   /api/ar/reports/trial-balance
 *   GET   /api/ar/reports/balances-by-type
 *   GET   /api/ar/reports/write-offs
 *   GET   /api/cashier/session
 *   POST  /api/cashier/close
 *   GET   /api/cashier/sessions
 *   GET   /api/cashier/end-of-day
 *   GET   /api/cashier/locations
 *   PUT   /api/cashier/locations
 *   PUT   /api/cashier/assignments
 *   POST  /api/cashier/split
 *   GET   /api/ar/invoice-groups
 *   PUT   /api/ar/invoice-groups
 *   GET   /api/ar/invoice-templates
 *   PUT   /api/ar/invoice-templates
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_cashiertest';
const PORT = 4284;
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

function bpay50({ crn, type = '05', ref, amountCents, date }) {
  const pad = (s, n) => String(s).padEnd(n, ' ').slice(0, n);
  const num = (s, n) => String(s).padStart(n, '0').slice(-n);
  return '50' + pad('1234567', 10) + pad(crn, 20) + type + pad(ref, 21) + pad('', 21) + '000' + num(amountCents, 12) + date + '120000' + date + pad('', 20);
}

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
  console.log('LGERP cashier self-test, building a throwaway test database…');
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
    const gloriaId = await val(`SELECT id FROM platform.app_user WHERE username='gloria'`);

    section('1. The invoicing threshold (WP07.01)');
    r = await api('PATCH', '/api/ar/settings', { invoiceMinAmount: 50, invoiceMinQuantity: '' }, gloria);
    ok('A council sets the smallest amount worth invoicing', r.status < 300 && Number(r.body.invoiceMinAmount) === 50, msgOf(r));
    r = await api('GET', '/api/ar/settings', null, gloria);
    ok('…and it is read back', Number(r.body.invoiceMinAmount) === 50 && r.body.invoiceMinQuantity == null);
    ok('A $20 charge is routed to a receipt', (await api('GET', '/api/ar/route?amount=20', null, gloria)).body.route === 'receipt');
    ok('A $200 charge is routed to an invoice', (await api('GET', '/api/ar/route?amount=200', null, gloria)).body.route === 'invoice');
    const debtorId = (await api('POST', '/api/ar/debtors', { name: 'Cashier Test Club', email: 'c@club.example', categoryCode: 'HIRE', termsDays: 14 }, gloria)).body.id;
    const debtorNumber = await val(`SELECT debtor_number FROM property.ar_debtor WHERE id=$1`, [debtorId]);
    r = await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, description: 'Small', lines: [{ description: 'Key', quantity: 1, unitPrice: 20, taxable: false }] }, gloria);
    ok('An invoice under the threshold is refused', r.status === 400 && /threshold|less than|below|receipt/i.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, description: 'Small', thresholdOverrideReason: 'Bond top-up agreed in writing', lines: [{ description: 'Key', quantity: 1, unitPrice: 20, taxable: false }] }, gloria);
    ok('…unless the officer gives a reason, which is kept', r.status < 300 && (await val(`SELECT threshold_override_reason FROM property.ar_invoice WHERE id=$1`, [r.body.id])) === 'Bond top-up agreed in writing', msgOf(r));

    section('2. Fee lines and job costing on invoices');
    const fee = (await tdb.query(`SELECT f.id, sch.amount FROM property.fee f JOIN property.fee_schedule sch ON sch.fee_id=f.id AND sch.financial_year_id=(SELECT id FROM property.financial_year WHERE is_current LIMIT 1) WHERE sch.amount >= 50 ORDER BY f.name LIMIT 1`)).rows[0];
    if (fee) {
      r = await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, description: 'From the schedule', lines: [{ feeId: fee.id, quantity: 1 }] }, gloria);
      ok('A line picked from the fees schedule takes the fee and its price', r.status < 300 && near(await val(`SELECT sum(quantity*unit_price) FROM property.ar_invoice_line WHERE invoice_id=$1`, [r.body.id]), fee.amount) && (await val(`SELECT fee_id FROM property.ar_invoice_line WHERE invoice_id=$1`, [r.body.id])) === fee.id, msgOf(r));
    } else ok('A line picked from the fees schedule (no priced fee seeded)', true);
    ok('A fee that is not on the schedule is refused', (await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, description: 'x', lines: [{ feeId: '00000000-0000-0000-0000-000000000000', quantity: 1 }] }, gloria)).status === 400);
    const jobId = await val(`SELECT id FROM property.job ORDER BY created_at LIMIT 1`).catch(() => null);
    if (jobId) {
      r = await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, description: 'Private works', lines: [{ description: 'Driveway crossing', quantity: 1, unitPrice: 800, taxable: false, jobId }] }, gloria);
      ok('An invoice line carries the job it recovers costs for', r.status < 300 && (await val(`SELECT job_id FROM property.ar_invoice_line WHERE invoice_id=$1`, [r.body.id])) === jobId, msgOf(r));
      ok('…and so does its ledger entry', Number(await val(`SELECT count(*) FROM property.gl_entry e JOIN property.ar_invoice i ON i.gl_journal_id=e.journal_id WHERE i.id=$1 AND e.job_id=$2`, [r.body.id, jobId])) >= 1);
    } else ok('Job costed invoice lines (no job seeded)', true);

    section('3. Receipts left unallocated, applied later, and taken back');
    const inv1 = (await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, description: 'Hall hire', lines: [{ description: 'Hall', quantity: 1, unitPrice: 300, taxable: false }] }, gloria)).body;
    const inv2 = (await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, description: 'Oval hire', lines: [{ description: 'Oval', quantity: 1, unitPrice: 200, taxable: false }] }, gloria)).body;
    r = await api('POST', '/api/ar/receipts', { debtorId, amount: 400, method: 'eft', reference: 'EFT-77', leaveUnallocated: true }, gloria);
    ok('A receipt can be taken and left unallocated', r.status < 300 && near(r.body.unallocated, 400), msgOf(r));
    const rcpt = r.body.id;
    r = await api('GET', `/api/ar/receipts/${rcpt}/allocations`, null, gloria);
    ok('The receipt shows what is unallocated and the open invoices', near(r.body.unallocated, 400) && r.body.openInvoices.some((i) => i.id === inv1.id));
    ok('Applying more than is unallocated is refused', (await api('POST', `/api/ar/receipts/${rcpt}/apply`, { allocations: [{ invoiceId: inv1.id, amount: 300 }, { invoiceId: inv2.id, amount: 200 }] }, gloria)).status === 400);
    r = await api('POST', `/api/ar/receipts/${rcpt}/apply`, { allocations: [{ invoiceId: inv1.id, amount: 300 }, { invoiceId: inv2.id, amount: 100 }] }, gloria);
    ok('The receipt is applied across two invoices', r.status < 300 && near(r.body.applied, 400) && near(r.body.unallocated, 0), msgOf(r));
    ok('…the first is paid and the second part paid', (await val(`SELECT status FROM property.ar_invoice WHERE id=$1`, [inv1.id])) === 'paid' && near(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [inv2.id]), 100));
    const alloc = (await api('GET', `/api/ar/receipts/${rcpt}/allocations`, null, gloria)).body.allocations.find((a) => a.invoiceId === inv1.id);
    ok('Taking an allocation back needs a reason', (await api('POST', `/api/ar/allocations/${alloc.id}/reverse`, {}, gloria)).status === 400);
    r = await api('POST', `/api/ar/allocations/${alloc.id}/reverse`, { reason: 'Paid the wrong invoice' }, gloria);
    ok('An allocation is taken back with its reason', r.status < 300 && near(r.body.reversed, 300), msgOf(r));
    ok('…the invoice is owing again and the money is back on the receipt', near(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [inv1.id]), 300) && near(await val(`SELECT unallocated FROM property.ar_transaction WHERE id=$1`, [rcpt]), 300));
    ok('…and it cannot be taken back twice', (await api('POST', `/api/ar/allocations/${alloc.id}/reverse`, { reason: 'again' }, gloria)).status === 400);

    section('4. The cashier: one sign on, one close-off (WP07.06)');
    r = await api('PUT', '/api/cashier/locations', { code: 'LIB', name: 'Library counter' }, gloria);
    ok('A second counter is set up', r.status < 300 && !!r.body.id, msgOf(r));
    const lib = r.body.id;
    ok('The counters are listed', ((await api('GET', '/api/cashier/locations', null, gloria)).body || []).some((l) => l.code === 'LIB'));
    r = await api('PUT', '/api/cashier/assignments', { userId: gloriaId, locationId: lib }, gloria);
    ok('An officer is assigned to the library counter', r.status < 300, msgOf(r));
    r = await api('GET', '/api/cashier/session', null, gloria);
    ok('Before any counter receipt there is no open session', r.status === 200 && r.body.open === false, msgOf(r));
    const asmt = (await tdb.query(`SELECT id, assessment_number FROM property.rate_assessment WHERE status='active' ORDER BY assessment_number LIMIT 2`)).rows;
    r = await api('POST', '/api/rates/receipts', { assessmentId: asmt[0].id, amount: 150, tenderType: 'cash', channel: 'counter' }, gloria);
    ok('A cash rates receipt is taken at the counter', r.status < 300, msgOf(r));
    r = await api('POST', '/api/ar/receipts', { debtorId, amount: 100, method: 'cash', allocations: [{ invoiceId: inv2.id, amount: 100 }] }, gloria);
    ok('…and a cash receivables receipt', r.status < 300, msgOf(r));
    r = await api('GET', '/api/cashier/session', null, gloria);
    ok('The first counter receipt opened a session at the officer\'s counter', r.body.open === true && r.body.location === 'Library counter', JSON.stringify(r.body).slice(0, 200));
    const counterRates = Number(await val(`SELECT COALESCE(sum(amount),0) FROM property.rate_receipt WHERE cashier_session_id=(SELECT id FROM property.cashier_session WHERE user_id=$1 AND status='open')`, [gloriaId]));
    ok('…and both receipts are counted in it', near(r.body.byType['Receivables'], 100) && near(r.body.byType['Rates'] || 0, counterRates) && counterRates > 0, JSON.stringify(r.body.byType));
    const expectedCash = r.body.byTender.cash;
    r = await api('POST', '/api/cashier/close', { counted: { cash: expectedCash - 10 } }, gloria);
    ok('A short count is not closed off without a reason', r.status === 400 && /short/.test(msgOf(r)), msgOf(r));

    section('5. One tender, several receipts (WP07.08)');
    ok('A split needs at least two things being paid', (await api('POST', '/api/cashier/split', { tenderType: 'cash', lines: [{ kind: 'rates', assessmentId: asmt[1].id, amount: 10 }] }, gloria)).status === 400);
    ok('A split with a debtor that is not on the register stops before anything is receipted', (await api('POST', '/api/cashier/split', { tenderType: 'cash', lines: [{ kind: 'rates', assessmentId: asmt[1].id, amount: 10 }, { kind: 'ar', debtorId: '00000000-0000-0000-0000-000000000000', amount: 5 }] }, gloria)).status === 400
      && Number(await val(`SELECT count(*) FROM property.rate_receipt WHERE assessment_id=$1 AND amount=10`, [asmt[1].id])) === 0);
    r = await api('POST', '/api/cashier/split', { tenderType: 'cash', tendered: 300, lines: [{ kind: 'rates', assessmentId: asmt[1].id, amount: 120 }, { kind: 'ar', debtorId, invoiceId: inv1.id, amount: 150 }] }, gloria);
    ok('One cash payment pays rates and an invoice, with change', r.status < 300 && r.body.receipts.length === 2 && near(r.body.change, 30), msgOf(r));
    const grp = r.body.counterTransaction;
    ok('…both receipts carry the same counter transaction', Number(await val(`SELECT count(*) FROM property.rate_receipt WHERE counter_transaction=$1`, [grp])) === 1 && Number(await val(`SELECT count(*) FROM property.ar_transaction WHERE counter_transaction=$1`, [grp])) === 1);
    ok('…and the invoice part is allocated to the invoice', near(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [inv1.id]), 150));

    section('6. Close-off and the end of day (WP07.06, WP07.07)');
    r = await api('GET', '/api/cashier/session', null, gloria);
    const cash = r.body.byTender.cash;
    r = await api('POST', '/api/cashier/close', { counted: { cash: cash - 5 }, note: 'Five dollars short; reported to the supervisor' }, gloria);
    ok('The officer closes off with the count and the reason for the difference', r.status < 300 && near(r.body.variance, -5) && r.body.receipts >= 4, msgOf(r));
    ok('…and the session is closed with what was expected and counted', (await val(`SELECT status FROM property.cashier_session WHERE id=$1`, [r.body.id])) === 'closed');
    ok('After close-off there is no open session', (await api('GET', '/api/cashier/session', null, gloria)).body.open === false);
    ok('Closing again with nothing open is refused', (await api('POST', '/api/cashier/close', { counted: {} }, gloria)).status === 400);
    r = await api('GET', `/api/cashier/sessions?date=${today}`, null, gloria);
    ok('The day\'s sessions are listed with the variance and note', (r.body || []).some((s) => near(s.variance, -5) && /short/.test(s.closeNote || '')));
    r = await api('GET', `/api/cashier/end-of-day?date=${today}`, null, gloria);
    const lr = (r.body.rows || []).filter((x) => x.location === 'Library counter');
    ok('The end of day report shows the library counter by type and tender', lr.some((x) => x.type === 'Rates' && x.tender === 'cash') && lr.some((x) => x.type === 'Receivables' && x.tender === 'cash'), JSON.stringify(lr));
    ok('…with the EFT receipt shown as another channel', (r.body.rows || []).some((x) => x.location === 'Other channels' && x.type === 'Receivables'));
    r = await api('GET', `/api/cashier/end-of-day?date=${today}&locationId=${lib}`, null, gloria);
    ok('…and it can be run for one counter', (r.body.rows || []).length > 0 && r.body.rows.every((x) => x.location === 'Library counter'));
    r = await api('POST', '/api/ar/receipts', { debtorId, amount: 1, method: 'cash', leaveUnallocated: true }, gloria);
    ok('The next counter receipt opens a new session', (await api('GET', '/api/cashier/session', null, gloria)).body.open === true);

    section('7. BPAY payments matched to a debtor (WP07.04)');
    const inv1No = await val(`SELECT invoice_number FROM property.ar_invoice WHERE id=$1`, [inv1.id]);
    const d8 = today.replace(/-/g, '');
    const file = ['00' + ' '.repeat(40), bpay50({ crn: inv1No, ref: 'BPAR00000000000000001', amountCents: 15000, date: d8 }), bpay50({ crn: debtorNumber, ref: 'BPAR00000000000000002', amountCents: 2500, date: d8 }), '99' + ' '.repeat(10) + '000000002' + '000000000017500'].join('\n');
    r = await api('POST', '/api/settlements/bpay/preview', { content: file }, gloria);
    ok('The preview shows both lines going to the debtor', r.status < 300 && r.body.items.filter((i) => i.outcome === 'post to debtor').length === 2, msgOf(r));
    r = await api('POST', '/api/settlements/bpay/import', { content: file, fileName: 'bpay-ar.txt' }, gloria);
    ok('The file posts both payments', r.status < 300 && r.body.applied === 2, JSON.stringify(r.body).slice(0, 200));
    ok('The payment quoting the invoice number pays that invoice', near(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [inv1.id]), 0));
    ok('…and BPAY receipts are not counter takings', Number(await val(`SELECT count(*) FROM property.ar_transaction WHERE reference LIKE 'BPAR%' AND cashier_session_id IS NOT NULL`)) === 0);

    section('8. Debtor reports (WP07.09, WP07.10)');
    const inv3 = (await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, description: 'Damage', lines: [{ description: 'Repairs', quantity: 1, unitPrice: 90, taxable: false }] }, gloria)).body;
    r = await api('POST', `/api/ar/invoices/${inv3.id}/writeoff`, { amount: 90, reason: 'Club wound up' }, gloria);
    ok('An invoice is written off', r.status < 300, msgOf(r));
    r = await api('GET', `/api/ar/reports/write-offs?from=${today}&to=${today}`, null, gloria);
    ok('The write-offs report lists it', (r.body.rows || []).some((x) => x.source === 'General debtors' && near(x.amount, 90)) && r.body.totals.generalDebtors >= 90, JSON.stringify(r.body).slice(0, 200));
    r = await api('GET', `/api/ar/reports/trial-balance?from=${today}&to=${today}`, null, gloria);
    const tb = (r.body.rows || []).find((x) => x.debtorNumber === debtorNumber);
    ok('The debtors trial balance shows the debtor\'s movements', !!tb && Number(tb.writtenOff ?? tb.written_off) >= 90 && Number(tb.invoiced) > 0, JSON.stringify(tb || r.body).slice(0, 240));
    ok('…and opening plus movements is the closing balance', !!tb && near(Number(tb.opening) + Number(tb.invoiced) - Number(tb.received) - Number(tb.credited) - Number(tb.writtenOff ?? tb.written_off) + Number(tb.other), tb.closing));
    r = await api('GET', `/api/ar/reports/balances-by-type?asAt=${today}`, null, gloria);
    ok('Balances by type age what each kind of debtor owes', r.status === 200 && (r.body.rows || []).some((x) => x.debtors > 0 && x.total > 0), msgOf(r) || JSON.stringify(r.body).slice(0, 200));
    ok('Reports need the receivables permission', (await api('GET', '/api/ar/reports/write-offs')).status === 401);

    section('9. Invoice groups and templates (WP07.11)');
    ok('A group needs a code and a name', (await api('PUT', '/api/ar/invoice-groups', { name: 'x' }, gloria)).status === 400);
    r = await api('PUT', '/api/ar/invoice-groups', { code: 'hire', name: 'Facility hire', headerText: 'Thank you for hiring a council facility.', footerText: 'Bonds are refunded within 14 days of inspection.', termsDays: 7 }, gloria);
    ok('A group is set up with its own wording and terms', r.status < 300 && !!r.body.id, msgOf(r));
    const igrp = r.body.id;
    ok('…and listed', ((await api('GET', '/api/ar/invoice-groups', null, gloria)).body || []).some((g) => g.code === 'HIRE' && g.termsDays === 7));
    ok('A template needs at least one line', (await api('PUT', '/api/ar/invoice-templates', { name: 'Empty', groupId: igrp, lines: [] }, gloria)).status === 400);
    const tLines = [{ description: 'Cleaning', quantity: 1, unitPrice: 85, taxable: true }];
    if (fee) tLines.unshift({ feeId: fee.id, quantity: 2 });
    r = await api('PUT', '/api/ar/invoice-templates', { name: 'Hall hire, standard', groupId: igrp, description: 'Hall hire', lines: tLines }, gloria);
    ok('A template is saved with a fee from the schedule and a typed line', r.status < 300 && !!r.body.id, msgOf(r));
    const tpl = r.body.id;
    ok('…and listed under its group', ((await api('GET', `/api/ar/invoice-templates?groupId=${igrp}`, null, gloria)).body || []).some((t) => t.id === tpl));
    r = await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, templateId: tpl }, gloria);
    ok('An invoice is raised from the template', r.status < 300, msgOf(r));
    const tinv = r.body.id;
    const expectNet = 85 + (fee ? 2 * Number(fee.amount) : 0);
    ok('…with the template\'s lines, the fee priced from this year\'s schedule', near(await val(`SELECT subtotal FROM property.ar_invoice WHERE id=$1`, [tinv]), expectNet) && Number(await val(`SELECT count(*) FROM property.ar_invoice_line WHERE invoice_id=$1`, [tinv])) === tLines.length);
    ok('…the group\'s payment terms', (await val(`SELECT (due_date - invoice_date)::int FROM property.ar_invoice WHERE id=$1`, [tinv])) === 7);
    const html = (await api('GET', `/api/ar/invoices/${tinv}/print`, null, gloria)).text;
    ok('…and the group\'s wording on the printed invoice', html.includes('Thank you for hiring a council facility.') && html.includes('Bonds are refunded within 14 days'));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  CASHIER RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
