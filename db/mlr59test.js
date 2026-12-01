#!/usr/bin/env node
/* =============================================================================
 * Build 59: Changes for Claude version 19.
 *
 *   Receipting    Receipting Codes (was Receipt Types), loaded in the base data so a
 *                 server that only runs migrations has them; the Receipting Codes
 *                 query views, adds, edits and deletes any or all codes in bulk;
 *                 the payer is always a customer record (found, or added there and
 *                 then); a credit card is taken live through the payment gateway and
 *                 a decline writes nothing; EFTPOS through the counter's PIN pad, or
 *                 recorded as a separate terminal; the debtor screen shows each
 *                 invoice's reference and what it was for and pays the invoices the
 *                 cashier chooses; each cashier's reconciliation and every payment
 *                 taken on a day
 *   Procurement   labels left aligned everywhere; documents attached to a new
 *                 requisition, existing documents linked from the system or Content
 *                 Manager, and shown at the approval step; requisitions and orders
 *                 edited after submission (back to draft); a rejected requisition
 *                 goes back to the requisitioner as a draft, with the reason, emailed
 *   Menu          350px wide; Collapse all closes every folder; a heading opens with
 *                 its folders closed; Cost Allocation under Financials, Service
 *                 Request Statistics under Service Requests, Streets and Suburbs
 *                 under Properties
 *
 * A throwaway database and the API started on it.
 * ============================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr59';
const PORT = 5590;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr59-keyring-${process.pid}.json`);
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const urlFor = (db) => { const u = new URL(src); u.pathname = '/' + db; return u.toString(); };
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  if (!process.env.MLR59_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

/* ---- 1. The source -------------------------------------------------------------- */
section('1. The source');
{
  const migRaw = read('db/migrations/0518_receipting_codes_card_eftpos_requisition_documents_59.sql');
  const mig = migRaw.replace(/--[^\n]*/g, '');
  ok('The migration drops, truncates and deletes nothing', !/\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(mig));
  ok('…loads the receipting codes into the base data, never over a council\'s own', /INSERT INTO property\.receipt_type/.test(mig) && /ON CONFLICT[^;]*DO NOTHING/.test(mig));
  ok('…and names no council in a code\'s description', !/woollahra|randwick|waverley/i.test(migRaw));
  const plan = read('apps/api/src/privacy/erasure.plan.ts');
  ok('The new table is in the personal data register', /'property\.document_link': \{ label:/.test(plan));

  const ar = read('apps/web/src/ArWorkspace.tsx');
  ok('Receipting Codes is the tab\'s name', /key: 'receipttypes', label: 'Receipting Codes'/.test(ar) && !/'Receipt Types'/.test(ar));
  ok('The debtor screen shows each invoice\'s reference and description', /<th className="lg-th--last">Reference<\/th><th className="lg-th--last">Description<\/th>/.test(ar) && /i\.whatFor/.test(ar));
  ok('…pays the invoices the cashier ticks, not the oldest first', /allocations: toSend/.test(ar) && /aria-label=\{`Pay invoice \$\{i\.invoiceNumber\}`\}/.test(ar));
  ok('…and warns of the difference when the payment and the chosen invoices do not agree', /The payment is less than the invoices chosen/.test(ar) && /The payment is more than the invoices chosen/.test(ar) && /Difference \{diff > 0 \? 'over' : 'short'\}/.test(ar));
  const cr = read('apps/web/src/CounterReceipting.tsx');
  ok('Over the counter: the name is mandatory, found in the customers or added as a new customer', /function PayerLookup/.test(cr) && /api\.searchCustomers\(/.test(cr) && /\+ Add a new customer/.test(cr) && /api\.createCustomer\(/.test(cr) && /customerId: customer!\.id/.test(cr));
  ok('…the card is taken live through the gateway with its confirmation', /<CardFields /.test(cr) && /cardPayDto\(card\)/.test(cr) && /Approved, auth/.test(cr));
  ok('…EFTPOS goes to the PIN pad', /chargeOnPinPad\(pinPad/.test(cr) && /eftposTransactionId: t\.eftposTransactionId/.test(cr));
  ok('…there is no "Printer" label over the printer choice, and the amounts are headed on the left', !/lg-cr__format">Printer</.test(cr) && /aria-label="Printer"/.test(cr) && /<th>Details<\/th><th>Amount<\/th>/.test(cr) && /<th>Paid by<\/th><th>Amount<\/th>/.test(cr));
  ok('The Receipting Codes query: view, edit, delete one, and choose many to change, mark or delete together', /Delete the chosen/.test(cr) && /Change the chosen/.test(cr) && /Mark not in use/.test(cr) && /label: canConfig \? 'View or edit' : 'View'/.test(cr) && /function BulkChange/.test(cr) && /selection=\{canConfig \?/.test(cr));
  ok('Reconciliation for each cashier, and every payment taken on a day', /<option value="">Every cashier<\/option>/.test(cr) && /function printPaymentsTaken/.test(cr) && /Print every payment taken/.test(cr));
  const base = read('apps/web/src/styles/base.css');
  ok('Labels and table headings are left aligned across the application', /\nth \{ text-align: left; \}/.test(base) && /label, \.lg-label, legend \{ text-align: left; \}/.test(base));

  const pw = read('apps/web/src/ProcurementWorkspace.tsx');
  ok('The line headings are left aligned and the account heading no longer overlaps', /<div>Description<\/div><div>Qty<\/div><div>Unit price<\/div>/.test(pw) && /lg-lines__acct-head/.test(pw) && /\.lg-lines__acct-head \{/.test(read('apps/web/src/styles/screens/account-code4.css')));
  ok('A new requisition takes its quotes and contracts before it is saved', /<Attachments entityCode="purchase_requisition" staged=\{staged\}/.test(pw) && /flushStagedDocs\('purchase_requisition', r\.id, staged\)/.test(pw));
  ok('…existing documents are linked on a requisition and an order', /<LinkedDocuments entityCode="purchase_requisition"/.test(pw) && /<LinkedDocuments entityCode="purchase_order"/.test(pw));
  ok('…and shown to the approver', /<ApprovalDocuments approvalId=\{papers\.id\} \/>/.test(read('apps/web/src/ApprovalsWorkspace.tsx')));
  ok('Requisitions and purchase orders can be edited, and say they go back to draft', /label: 'Edit', onClick: \(r\) => setEdit\(\{ \.\.\.r, editing: true \}\)/.test(pw) && /Save and return it to draft/.test(pw) && /<PoForm id=\{po\.id\}/.test(pw));
  ok('A rejected requisition shows why, back with the requisitioner', /Rejected\{f\.rejectedAt/.test(pw) && /returned to the requisitioner as a draft to amend/.test(pw));

  const app = read('apps/web/src/App.tsx');
  const z = read('apps/web/src/styles/screens/z-inline.css');
  ok('The menu is 350px wide', /\.lg-app__nav-i29 \{ width: 350px;/.test(z) && /left: 350px;/.test(read('apps/web/src/styles/components.css'))
    && /\{ left: 350px; background/.test(read('apps/web/src/styles/screens/guided-form.css')) && !/left: 300px;/.test(read('apps/web/src/styles/screens/batch1.css')));
  ok('Collapse all closes every heading and every folder', /const collapseAll = \(\) => setOpen\(\(\) => \(\{\}\)\);/.test(app));
  ok('A heading opens with its folders closed, and every folder starts closed', /key\.startsWith\(`\$\{k\}:`\) \? false/.test(app) && (app.match(/const gOpen = searching \|\| open\[gk\] === true;/g) || []).length === 2);
  ok('Cost Allocation is a folder of Financials', /inMenu\('costalloc'\) \? \[\{ sub: menu\('costalloc'\) \|\| 'Cost Allocation'/.test(app) && /!inMenu\('finance'\) && inMenu\('costalloc'\)/.test(app));
  ok('Service Request Statistics is a folder of Service Requests', /inMenu\('srstats'\) \? \[\{ sub: menu\('srstats'\)/.test(app) && /!inMenu\('servicerequests'\) && inMenu\('srstats'\)/.test(app));
  ok('Streets and Suburbs are folders of Properties', /inMenu\('streets'\) \? \[\{ sub: menu\('streets'\) \|\| 'Streets', items: streetItems \}\]/.test(app) && /inMenu\('suburbs'\) \? \[\{ sub: menu\('suburbs'\) \|\| 'Suburbs', items: suburbItems \}\]/.test(app) && /!inMenu\('property'\) && inMenu\('streets'\)/.test(app));
  ok('The build is stamped 59 or later', /crm-2026-11-(59|[6-9][0-9])/.test(read('apps/api/src/version.ts')));
}

/* ---- 2. On the API -------------------------------------------------------------- */
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    execSync('node run.js migrate', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(TEST_DB) }, stdio: 'ignore' });
  } catch (e) { console.error('Could not prepare the test database:', e.message); await cleanup(admin); process.exit(2); }
  const tdb = quietPool({ connectionString: urlFor(TEST_DB) });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };

  section('2. The receipting codes are in the base data');
  {
    /* Migrations only, as a council server is deployed: before any demo seed. */
    const n = Number(await val(`SELECT count(*) FROM property.receipt_type`));
    ok('A database that has only run its migrations has the receipting codes', n >= 290, String(n));
    ok('…with their destinations, accounts, amounts and GST codes', await val(`SELECT description FROM property.receipt_type WHERE code='601'`) === 'Domestic Waste Bin 55L'
      && Number(await val(`SELECT count(*) FROM property.receipt_destination`)) >= 3);
    ok('…those described as not to be used are not in use', Number(await val(`SELECT count(*) FROM property.receipt_type WHERE description ILIKE '%DO NOT USE%' AND is_active`)) === 0);
    ok('…and no description names a council', Number(await val(`SELECT count(*) FROM property.receipt_type WHERE description ~* 'woollahra|randwick|waverley'`)) === 0);
  }
  try {
    execSync('node run.js seed', { cwd: __dirname, env: { ...process.env, DATABASE_URL: urlFor(TEST_DB) }, stdio: 'ignore' });
  } catch (e) { console.error('Could not seed the test database:', e.message); await tdb.end().catch(() => {}); await cleanup(admin); process.exit(2); }
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...process.env, DATABASE_URL: urlFor(TEST_DB), PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: JSON.stringify([{ code: 'DEMO', connectionString: urlFor(TEST_DB) }]),
        MAINTENANCE: 'false', JOB_WORKER: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE, LGERP_ENVIRONMENT: 'test' },
      stdio: process.env.MLR59_LOG ? ['ignore', fs.openSync(process.env.MLR59_LOG, 'w'), fs.openSync(process.env.MLR59_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await tdb.end().catch(() => {}); await cleanup(admin); process.exit(2); }
  try {
    const login = async (u) => (await api('POST', '/api/auth/login', { username: u, password: 'lgerp' })).body?.token;
    /* As build 46 does: Nadia raises requisitions and Helen approves them and takes receipts. */
    const PERMS = '{procurement.view,procurement.edit,procurement.approve,finance.view,receivables.view,receivables.edit,customers.view,customers.edit,approvals.view,approvals.edit}';
    for (const u of ['nadia', 'helen']) await tdb.query(`UPDATE platform.app_role SET permissions = (SELECT array_agg(DISTINCT x) FROM unnest(permissions || $2::text[]) x) WHERE id=(SELECT role_id FROM platform.app_user WHERE username=$1)`, [u, PERMS]);
    for (const u of ['nadia', 'helen']) await tdb.query(`UPDATE platform.app_role SET permissions = array_remove(permissions, '*') WHERE id=(SELECT role_id FROM platform.app_user WHERE username=$1)`, [u]);
    const gloria = await login('gloria'), nadia = await login('nadia'), helen = await login('helen');
    ok('Staff sign in', !!gloria && !!nadia && !!helen);
    const today = new Date().toISOString().slice(0, 10);

    section('3. The Receipting Codes query, in bulk');
    const mk = async (code) => (await api('POST', '/api/receipting/types', { code, description: `Bulk test ${code}`, destinationCode: 'GL', glAccount: '4400', defaultAmount: 10, gstCode: '21' }, gloria)).body?.id;
    const b1 = await mk('B591'), b2 = await mk('B592'), b3 = await mk('B593');
    ok('Codes are added one at a time', !!b1 && !!b2 && !!b3);
    let r = await api('POST', '/api/receipting/types/bulk', { ids: [b1, b2, b3], action: 'set', set: { gstCode: null, defaultAmount: 25 } }, gloria);
    ok('Several codes are changed together: only what is filled in changes', r.status < 300 && r.body?.changed === 3
      && Number(await val(`SELECT count(*) FROM property.receipt_type WHERE id = ANY($1::uuid[]) AND gst_code IS NULL AND default_amount=25 AND gl_account='4400'`, [[b1, b2, b3]])) === 3, msg(r));
    ok('…a destination that does not exist is refused', (await api('POST', '/api/receipting/types/bulk', { ids: [b1], action: 'set', set: { destinationCode: 'NOPE' } }, gloria)).status === 400);
    ok('…and nothing to change is refused', (await api('POST', '/api/receipting/types/bulk', { ids: [b1], action: 'set', set: {} }, gloria)).status === 400);
    r = await api('POST', '/api/receipting/types/bulk', { ids: [b1, b2], action: 'deactivate' }, gloria);
    ok('…marked not in use together', r.status < 300 && r.body?.changed === 2 && Number(await val(`SELECT count(*) FROM property.receipt_type WHERE id = ANY($1::uuid[]) AND NOT is_active`, [[b1, b2]])) === 2);
    await api('POST', '/api/receipting/types/bulk', { ids: [b1, b2], action: 'activate' }, gloria);
    ok('…and back in use', Number(await val(`SELECT count(*) FROM property.receipt_type WHERE id = ANY($1::uuid[]) AND is_active`, [[b1, b2]])) === 2);
    ok('Only an officer who can configure finance changes codes in bulk', (await api('POST', '/api/receipting/types/bulk', { ids: [b1], action: 'delete' }, nadia)).status === 403);

    section('4. Who is paying is a customer');
    const sam = (await api('POST', '/api/customers', { kind: 'person', first_name: 'Sam', last_name: 'Fiftynine', email: 'sam59@example.com', consentGiven: true }, gloria)).body?.id;
    ok('A new customer is added at the counter', !!sam);
    r = await api('POST', '/api/customers', { kind: 'person', first_name: 'Name', last_name: 'Only59', consentGiven: true }, gloria);
    ok('…and a field the council requires of every customer is said plainly when it is missing', (r.status < 300 && !!r.body?.id) || (r.status === 400 && (r.body?.errors || []).some((e) => /Email Address is required/.test(e))), `${r.status} ${r.text.slice(0, 300)}`);
    r = await api('POST', '/api/receipting/receipts', { payerName: 'Someone', lines: [{ receiptTypeId: b1, amount: 25 }], tenders: [{ tender: 'cash', amount: 25 }] }, gloria);
    ok('A counter receipt without a customer is refused', r.status === 400 && /customer record/.test(msg(r)), msg(r));
    r = await api('POST', '/api/receipting/receipts', { customerId: sam, lines: [{ receiptTypeId: b1, amount: 25 }], tenders: [{ tender: 'cash', amount: 25 }] }, gloria);
    const used = r.body;
    ok('With the customer it is taken, in their name, against their record', r.status < 300 && used?.payerName === 'Sam Fiftynine' && used?.customerId === sam, `${r.status} ${msg(r)}`);
    r = await api('POST', '/api/receipting/types/bulk', { ids: [b1, b3], action: 'delete' }, gloria);
    ok('Deleting codes: one never used is deleted, one already on a receipt is kept and marked not in use', r.status < 300 && r.body?.deleted === 1 && (r.body?.keptNotInUse || []).includes('B591')
      && Number(await val(`SELECT count(*) FROM property.receipt_type WHERE id=$1`, [b3])) === 0 && (await val(`SELECT is_active FROM property.receipt_type WHERE id=$1`, [b1])) === false, JSON.stringify(r.body));
    r = await api('DELETE', `/api/receipting/types/${b2}`, null, gloria);
    ok('…and a single code is deleted from its row', r.status < 300 && r.body?.deleted === 1, msg(r));

    section('5. A credit card, live through the gateway');
    const fee = (await api('GET', '/api/receipting/types', null, gloria)).body.find((t) => t.code === '601');
    const before = Number(await val(`SELECT count(*) FROM property.counter_receipt`));
    r = await api('POST', '/api/receipting/receipts', { customerId: sam, lines: [{ receiptTypeId: fee.id, amount: 22.62 }],
      tenders: [{ tender: 'card', amount: 22.62, cardNumber: '4111111111110008', expiryMonth: '12', expiryYear: '30', cvn: '123' }] }, gloria);
    ok('A declined card is said plainly and nothing is receipted', r.status === 400 && /declined/i.test(msg(r)) && Number(await val(`SELECT count(*) FROM property.counter_receipt`)) === before, msg(r));
    r = await api('POST', '/api/receipting/receipts', { customerId: sam, lines: [{ receiptTypeId: fee.id, amount: 22.62 }],
      tenders: [{ tender: 'card', amount: 22.62, cardNumber: '4111111111111111', expiryMonth: '12', expiryYear: '30', cvn: '123' }] }, gloria);
    const cardRc = r.body;
    const ct = cardRc?.tenders?.[0];
    ok('An approved card is receipted with the bank\'s confirmation on it', r.status < 300 && ct?.tender === 'card' && !!ct?.authCode && /gateway/.test(ct?.how || ''), `${r.status} ${msg(r)} ${JSON.stringify(ct)}`);
    ok('…and only the last four digits are kept', ct?.cardLast4 === '1111' && Number(await val(`SELECT count(*) FROM property.counter_receipt_tender WHERE card_last4 ~ '^[0-9]{5,}$'`)) === 0);
    ok('Card details are needed before the gateway is asked', (await api('POST', '/api/receipting/receipts', { customerId: sam, lines: [{ receiptTypeId: fee.id, amount: 5 }], tenders: [{ tender: 'card', amount: 5 }] }, gloria)).status === 400);
    ok('…and one card per receipt', (await api('POST', '/api/receipting/receipts', { customerId: sam, lines: [{ receiptTypeId: fee.id, amount: 10 }],
      tenders: [{ tender: 'card', amount: 5, cardNumber: '4111111111111111', expiryMonth: '12', expiryYear: '30', cvn: '123' }, { tender: 'card', amount: 5, cardNumber: '4111111111111111', expiryMonth: '12', expiryYear: '30', cvn: '123' }] }, gloria)).status === 400);

    section('6. EFTPOS');
    r = await api('POST', '/api/receipting/receipts', { customerId: sam, lines: [{ receiptTypeId: fee.id, amount: 22.62 }], tenders: [{ tender: 'eftpos', amount: 22.62, cardLast4: '4417' }] }, gloria);
    ok('EFTPOS taken without the PIN pad is recorded as a separate terminal', r.status < 300 && r.body?.tenders?.[0]?.how === 'separate terminal', `${msg(r)} ${JSON.stringify(r.body?.tenders)}`);
    r = await api('POST', '/api/receipting/receipts', { customerId: sam, lines: [{ receiptTypeId: fee.id, amount: 22.62 }], tenders: [{ tender: 'eftpos', amount: 22.62, eftposTransactionId: '00000000-0000-4000-8000-000000000059' }] }, gloria);
    ok('…and a PIN pad payment that was never approved cannot be claimed', r.status >= 400, msg(r));

    section('7. The cashiers and every payment taken');
    const helenSam = (await api('POST', '/api/customers', { kind: 'organisation', business_name: 'Fiftynine Pty Ltd', consentGiven: true }, helen)).body?.id;
    r = await api('POST', '/api/receipting/receipts', { customerId: helenSam || sam, lines: [{ receiptTypeId: fee.id, amount: 22.62 }], tenders: [{ tender: 'cash', amount: 30 }] }, helen);
    ok('A second cashier takes a receipt', r.status < 300, msg(r));
    r = await api('GET', `/api/receipting/payments-taken?date=${today}`, null, gloria);
    const pt = r.body;
    ok('Every payment taken that day, by cashier and by tender', r.status === 200 && pt.byCashier.length >= 2 && pt.byTender.some((t) => t.tender === 'card') && Number(pt.total) > 0 && pt.receipts === pt.rows.length, JSON.stringify(pt?.byCashier));
    const helenName = pt.byCashier.find((c) => /helen/i.test(c.cashier))?.cashier;
    r = await api('GET', `/api/receipting/payments-taken?date=${today}&cashier=${encodeURIComponent(helenName || '')}`, null, gloria);
    ok('…and one cashier\'s only', r.status === 200 && r.body.rows.length >= 1 && r.body.rows.every((x) => x.cashier === helenName) && r.body.byCashier.length === 1, JSON.stringify(r.body?.byCashier));
    const helenUser = await val(`SELECT id FROM platform.app_user WHERE username='helen'`);
    r = await api('GET', `/api/receipting/reconciliation?date=${today}&userId=${helenUser}`, null, gloria);
    ok('The banking reconciliation for one cashier lists only their sessions', r.status === 200 && r.body.sessions.length >= 1 && r.body.sessions.every((s) => s.userId === helenUser), JSON.stringify(r.body?.sessions?.map((s) => s.cashier)));
    r = await api('GET', `/api/receipting/reconciliation?date=${today}`, null, gloria);
    ok('…and for every cashier, all of them', r.status === 200 && new Set(r.body.sessions.map((s) => s.userId)).size >= 2);

    section('8. A debtor\'s chosen invoices');
    const debtorId = await val(`SELECT id FROM property.ar_debtor WHERE is_active ORDER BY debtor_number LIMIT 1`);
    const inv1 = (await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, description: 'Older hire', lines: [{ description: 'Hall hire', quantity: 1, unitPrice: 100, taxable: false }] }, gloria)).body;
    const inv2 = (await api('POST', '/api/ar/invoices', { debtorId, invoiceDate: today, reference: 'VH0143', description: 'Community hall booking for the Spring Fair', lines: [{ description: 'Hall hire', quantity: 1, unitPrice: 200, taxable: false }] }, gloria)).body;
    ok('Two invoices are raised', !!inv1?.id && !!inv2?.id, JSON.stringify(inv1).slice(0, 200));
    r = await api('GET', `/api/ar/debtors/${debtorId}`, null, gloria);
    const shown2 = (r.body?.invoices || []).find((i) => i.id === inv2.id);
    ok('The debtor\'s open invoices show the reference and what each was for', shown2?.reference === 'VH0143' && /Spring Fair/.test(shown2?.whatFor || ''), JSON.stringify(shown2));
    const bal1 = Number(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [inv1.id]));
    r = await api('POST', '/api/ar/receipts', { debtorId, amount: 200, method: 'eftpos', allocations: [{ invoiceId: inv2.id, amount: 200 }] }, gloria);
    ok('A payment against the chosen invoice pays that invoice, not the oldest', r.status < 300 && Number(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [inv2.id])) === 0
      && Number(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [inv1.id])) === bal1, msg(r));

    section('9. Requisitions: rejected back to the requisitioner, edited, and their documents');
    const accounts = (await api('GET', '/api/procurement/accounts', null, gloria)).body || [];
    const acc = (accounts.find((a) => a.code === '5810') || accounts[0])?.id;
    await tdb.query(`UPDATE property.procurement_settings SET requisition_approval=false WHERE id=1`);
    let rq = (await api('POST', '/api/procurement/requisitions', { title: 'Chairs 59', lines: [{ description: 'Chairs', quantity: 2, unitPrice: 150, accountId: acc }] }, nadia)).body?.id;
    r = await api('POST', `/api/procurement/requisitions/${rq}/submit`, {}, nadia);
    ok('A requisition is raised and submitted', !!rq && r.status < 300, msg(r));
    ok('A rejection needs a reason', (await api('POST', `/api/procurement/requisitions/${rq}/reject`, {}, gloria)).status === 400);
    r = await api('POST', `/api/procurement/requisitions/${rq}/reject`, { reason: 'Get a second quote' }, gloria);
    const rej = (await tdb.query(`SELECT status, rejected_reason, rejected_at, times_rejected FROM property.purchase_requisition WHERE id=$1`, [rq])).rows[0];
    ok('A rejected requisition goes back to the requisitioner as a draft, with the reason', r.status < 300 && rej.status === 'draft' && rej.rejected_reason === 'Get a second quote' && !!rej.rejected_at && rej.times_rejected === 1, JSON.stringify(rej));
    ok('…and says the requisitioner is emailed', r.body?.status === 'returned to the requisitioner' && typeof r.body?.emailed === 'boolean', JSON.stringify(r.body));
    r = await api('GET', `/api/procurement/requisitions/${rq}`, null, nadia);
    ok('…who sees why on the requisition', r.body?.rejectedReason === 'Get a second quote' && r.body?.timesRejected === 1);
    r = await api('POST', '/api/procurement/requisitions', { id: rq, title: 'Chairs 59 (two quotes)', lines: [{ description: 'Chairs', quantity: 2, unitPrice: 140, accountId: acc }] }, nadia);
    ok('…amends it', r.status < 300 && await val(`SELECT title FROM property.purchase_requisition WHERE id=$1`, [rq]) === 'Chairs 59 (two quotes)', msg(r));
    await api('POST', `/api/procurement/requisitions/${rq}/submit`, {}, nadia);
    await api('POST', `/api/procurement/requisitions/${rq}/approve`, {}, gloria);
    const st = await val(`SELECT status FROM property.purchase_requisition WHERE id=$1`, [rq]);
    r = await api('POST', '/api/procurement/requisitions', { id: rq, title: 'Chairs 59 (three)', lines: [{ description: 'Chairs', quantity: 3, unitPrice: 140, accountId: acc }] }, nadia);
    ok('An approved requisition can be edited, and goes back to draft to be approved again', ['approved', 'submitted'].includes(st) && r.status < 300
      && (await val(`SELECT status FROM property.purchase_requisition WHERE id=$1`, [rq])) === 'draft' && (await val(`SELECT approved_by FROM property.purchase_requisition WHERE id=$1`, [rq])) == null, `${st} ${msg(r)}`);

    await tdb.query(`UPDATE property.procurement_settings SET requisition_approval=true WHERE id=1`);
    rq = (await api('POST', '/api/procurement/requisitions', { title: 'Desks 59', lines: [{ description: 'Desk', quantity: 1, unitPrice: 900, accountId: acc }] }, nadia)).body?.id;
    await api('POST', `/api/procurement/requisitions/${rq}/submit`, {}, nadia);
    const apr = await val(`SELECT approval_id FROM property.purchase_requisition WHERE id=$1`, [rq]);
    ok('With approvals on, a submitted requisition is in Approvals', !!apr);

    r = await api('POST', '/api/procurement/documents/link', { entityCode: 'purchase_requisition', recordId: rq, url: 'https://example.com/quote-59.pdf', title: 'Supplier quote 59' }, nadia);
    const link1 = r.body?.id;
    ok('An existing document is linked to the requisition by its address', r.status < 300 && !!link1, msg(r));
    r = await api('POST', '/api/procurement/documents/link', { entityCode: 'purchase_requisition', recordId: rq, edrmsNumber: 'D26/059', title: 'Contract 59' }, nadia);
    ok('…or by its Content Manager record number', r.status < 300 && !!r.body?.id, msg(r));
    ok('…a link must be a web address', (await api('POST', '/api/procurement/documents/link', { entityCode: 'purchase_requisition', recordId: rq, url: 'javascript:alert(1)' }, nadia)).status === 400);
    ok('…and must point at something', (await api('POST', '/api/procurement/documents/link', { entityCode: 'purchase_requisition', recordId: rq, title: 'Nothing' }, nadia)).status === 400);
    ok('…only on a requisition or an order', (await api('POST', '/api/procurement/documents/link', { entityCode: 'customer', recordId: rq, url: 'https://example.com/x' }, nadia)).status === 400);
    const att = (await api('POST', '/api/attachments', { entityCode: 'purchase_requisition', recordId: rq, fileName: 'quote-b.pdf', contentType: 'application/pdf', dataBase64: Buffer.from('%PDF-1.4 build 59').toString('base64') }, nadia)).body?.id;
    r = await api('GET', `/api/procurement/documents?entityCode=purchase_requisition&recordId=${rq}`, null, nadia);
    ok('The requisition lists what is attached and what is linked', r.status === 200 && r.body.links.length === 2 && r.body.attachments.some((a) => a.id === att) && r.body.edrmsEnabled === false, JSON.stringify(r.body).slice(0, 300));
    r = await api('GET', '/api/procurement/documents/search?q=quote-b', null, nadia);
    ok('An attached procurement document can be found to link elsewhere', r.status === 200 && r.body.documents.some((d) => d.id === att), JSON.stringify(r.body).slice(0, 200));
    r = await api('GET', `/api/procurement/approval-documents/${apr}`, null, helen);
    ok('The approver sees every document, attached and linked, with what opens it', r.status === 200 && r.body.owner?.entityCode === 'purchase_requisition' && r.body.links.some((l) => l.url === 'https://example.com/quote-59.pdf') && r.body.attachments.some((a) => a.id === att), JSON.stringify(r.body).slice(0, 300));
    r = await api('GET', '/api/approvals/inbox?scope=all', null, gloria);
    const inInbox = Array.isArray(r.body) ? r.body.find((x) => x.id === apr) : null;
    ok('…and the Approvals list counts them', r.status === 200 && Array.isArray(r.body) && !!inInbox && Number(inInbox.docCount) >= 3, `${r.status} ${String(JSON.stringify(inInbox || r.body || null)).slice(0, 200)}`);
    r = await api('DELETE', `/api/procurement/documents/link/${link1}`, null, nadia);
    ok('A link is removed, and the record of it is kept', r.status < 300 && !!(await val(`SELECT removed_at FROM property.document_link WHERE id=$1`, [link1])));

    r = await api('POST', `/api/approvals/${apr}/decline`, { note: 'Not in this year\'s budget' }, helen);
    const dec = (await tdb.query(`SELECT status, rejected_at, times_rejected FROM property.purchase_requisition WHERE id=$1`, [rq])).rows[0];
    ok('Declined in Approvals, the requisition is back with the requisitioner as a draft too', r.status < 300 && dec.status === 'draft' && !!dec.rejected_at && dec.times_rejected === 1, `${msg(r)} ${JSON.stringify(dec)}`);
    await api('POST', `/api/procurement/requisitions/${rq}/submit`, {}, nadia);
    const apr2 = await val(`SELECT approval_id FROM property.purchase_requisition WHERE id=$1`, [rq]);
    r = await api('POST', `/api/procurement/requisitions/${rq}/reject`, { reason: 'Wrong cost centre' }, helen);
    ok('Rejected from Procurement while it waits in Approvals, the waiting approval is declined as well', r.status < 300 && (await val(`SELECT status FROM property.approval_request WHERE id=$1`, [apr2])) === 'declined', msg(r));
    await api('POST', `/api/procurement/requisitions/${rq}/submit`, {}, nadia);
    const apr3 = await val(`SELECT approval_id FROM property.purchase_requisition WHERE id=$1`, [rq]);
    r = await api('POST', '/api/procurement/requisitions', { id: rq, title: 'Desks 59 (amended)', lines: [{ description: 'Desk', quantity: 1, unitPrice: 850, accountId: acc }] }, nadia);
    ok('Editing a requisition waiting in Approvals takes it back out of Approvals', r.status < 300 && (await val(`SELECT status FROM property.purchase_requisition WHERE id=$1`, [rq])) === 'draft'
      && (await val(`SELECT status FROM property.approval_request WHERE id=$1`, [apr3])) === 'withdrawn', msg(r));
    await tdb.query(`UPDATE property.procurement_settings SET requisition_approval=false WHERE id=1`);

    section('10. Purchase orders can be amended');
    const creditorId = (await api('GET', '/api/procurement/creditors', null, gloria)).body?.[0]?.id;
    r = await api('POST', '/api/procurement/orders', { creditorId, lines: [{ description: 'Gravel', quantity: 5, unitPrice: 80, accountId: acc }] }, gloria);
    const po = r.body?.id;
    ok('A draft order is raised', r.status < 300 && !!po, msg(r));
    await tdb.query(`UPDATE property.purchase_order SET status='approved' WHERE id=$1`, [po]);
    r = await api('POST', '/api/procurement/orders', { id: po, creditorId, lines: [{ description: 'Gravel', quantity: 6, unitPrice: 80, accountId: acc }] }, gloria);
    const am = (await tdb.query(`SELECT status, times_amended, amended_at FROM property.purchase_order WHERE id=$1`, [po])).rows[0];
    ok('An approved order is amended, back to draft to be approved again, and the amendment is counted', r.status < 300 && am.status === 'draft' && am.times_amended === 1 && !!am.amended_at, `${msg(r)} ${JSON.stringify(am)}`);
    await tdb.query(`UPDATE property.purchase_order SET status='part_received' WHERE id=$1`, [po]);
    await tdb.query(`UPDATE property.purchase_order_line SET quantity_received=1 WHERE purchase_order_id=$1`, [po]).catch(() => tdb.query(`UPDATE property.purchase_order_line SET quantity_received=1 WHERE po_id=$1`, [po]));
    r = await api('POST', '/api/procurement/orders', { id: po, creditorId, lines: [{ description: 'Gravel', quantity: 9, unitPrice: 80, accountId: acc }] }, gloria);
    ok('…but not once goods have been received against it', r.status === 400, msg(r));

    const health = (await api('GET', '/health')).body;
    ok('The build is stamped', /crm-2026-11-(59|[6-9][0-9])/.test(JSON.stringify(health)), JSON.stringify(health).slice(0, 120));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  try { await tdb.end(); } catch {}
  console.log(`\nBuild 59: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
