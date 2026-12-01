/* =============================================================================
 * LGERP Permits & Approvals self-test.
 *
 * Builds a throwaway database, starts the server, then proves the permits module
 * works end to end: the configurable permit-type catalogue across every category,
 * the lifecycle (lodge → review → approve → issue → renew, plus cancel/refuse),
 * term-based expiry, fees that receipt through the unified Payments register and
 * keep the GL balanced, conditions, inspections, custom fields, and access control.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_DB = 'lgerp_permittest';
const PORT = 4119;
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
  return { status: r.status, body: j };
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
  console.log('LGERP permits self-test — building a throwaway test database…');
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
  const tbBalanced = async () => (await G('/api/finance/trial-balance')).body?.balanced === true;
  const tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    section('1. Permit-type catalogue (every category)');
    const types = (await G('/api/permits/types')).body || [];
    ok('A broad permit-type catalogue is seeded', types.length >= 30, `${types.length} types`);
    const cats = [...new Set(types.map((t) => t.category))];
    ok('Types span every council category', ['roads', 'health', 'environment', 'animals', 'parking', 'events', 'building', 'signage', 'water', 'cemetery', 'trade'].every((c) => cats.includes(c)), cats.join(','));
    ok('Types carry a default fee, term and statutory reference', types.some((t) => n(t.defaultFee) > 0 && t.termMonths != null && t.statutoryReference));

    section('2. Configure a new permit type');
    let r = await P('/api/permits/types', { name: 'Test Drone Filming', category: 'events', defaultFee: 130, termMonths: 1, statutoryReference: 'Test Act', requiresInspection: false });
    ok('Create a permit type', !!r.body?.id);
    const newType = (await G('/api/permits/types')).body.find((t) => t.name === 'Test Drone Filming');
    ok('The new type appears in the catalogue', !!newType && n(newType.defaultFee) === 130);

    section('3. Lodge a permit (auto number, default fee seeded)');
    const foodType = types.find((t) => t.code === 'FOOD_BUSINESS');
    r = await P('/api/permits', { permitTypeId: foodType.id, applicantName: 'Test Eatery', location: '99 Test St', description: 'Cafe' });
    const permitId = r.body?.id;
    ok('Lodge a permit returns a permit number', !!permitId && !!r.body?.permitNumber, r.body?.permitNumber);
    let p = (await G(`/api/permits/${permitId}`)).body;
    ok('The permit starts lodged with the type default fee seeded', p.status === 'lodged' && (p.fees || []).length === 1 && near(p.feeTotal, foodType.defaultFee));

    section('4. Lifecycle: review → approve → issue (term-based expiry)');
    ok('Start review', (await P(`/api/permits/${permitId}/review`, {})).status < 300);
    ok('Approve', (await P(`/api/permits/${permitId}/approve`, {})).status < 300);
    ok('Issue the permit', (await P(`/api/permits/${permitId}/issue`, {})).status < 300);
    p = (await G(`/api/permits/${permitId}`)).body;
    ok('An issued permit is active with an expiry set from its term', p.status === 'active' && !!p.expiryDate && !!p.issuedDate);
    ok('An active permit cannot be approved again', (await P(`/api/permits/${permitId}/approve`, {})).status >= 400);

    section('5. Permit fees receipt through the unified Payments register');
    const feeId = p.fees[0].id;
    const tbBefore = await tbBalanced();
    r = await P(`/api/permits/fees/${feeId}/pay`, {});
    ok('Receipt the permit fee', r.status < 300 && r.body?.paid === true);
    p = (await G(`/api/permits/${permitId}`)).body;
    const paidFee = p.fees.find((f) => f.id === feeId);
    ok('The fee shows receipted with a payment receipt number', paidFee.isPaid === true && !!paidFee.paymentReceipt);
    const reg = (await G(`/api/payments/transactions?q=${encodeURIComponent(paidFee.paymentReceipt)}`)).body || [];
    ok('The permit receipt appears in the Payments register (module linkage)', reg.some((t) => t.councilReceipt === paidFee.paymentReceipt && near(t.amount, foodType.defaultFee)));
    const feeIncome = n((await tdb.query(`SELECT COALESCE(sum(e.credit-e.debit),0) v FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE a.code='4400' AND e.journal_id IN (SELECT id FROM property.gl_journal WHERE source='payment')`)).rows[0].v);
    ok('Income posts to User Charges & Fees (4400) via the payment source', feeIncome >= n(foodType.defaultFee) - 0.01);
    ok('The GL still balances after the permit receipt', (await tbBalanced()) && tbBefore);
    ok('A receipted fee cannot be removed', (await P(`/api/permits/fees/${feeId}/remove`, {})).status >= 400);

    section('6. Add fee, condition & inspection');
    r = await P(`/api/permits/${permitId}/fees`, { description: 'Late inspection fee', amount: 75 });
    ok('Add an extra fee', r.status < 300);
    p = (await G(`/api/permits/${permitId}`)).body;
    ok('The fee total re-computes', near(p.feeTotal, n(foodType.defaultFee) + 75));
    r = await P(`/api/permits/${permitId}/conditions`, { text: 'Display the registration certificate.' });
    ok('Add a condition (auto-numbered)', r.status < 300);
    r = await P(`/api/permits/${permitId}/inspections`, { inspectionType: 'compliance', scheduledDate: '2026-09-01', outcome: 'pass', officerName: 'EHO' });
    const inspId = r.body?.id;
    ok('Add an inspection', !!inspId);
    p = (await G(`/api/permits/${permitId}`)).body;
    ok('Condition + inspection appear on the permit', (p.conditions || []).length === 1 && (p.inspections || []).length === 1);
    ok('Remove the inspection', (await P(`/api/permits/inspections/${inspId}/remove`, {})).status < 300);

    /* ---- 6b. TAKING A CARD FOR A PERMIT FEE --------------------------------
     *
     * The counter path, and the same two routes the resident's Pay screen goes
     * through. Section 5 above receipts a fee without a card (cash at the
     * counter, or a payment taken elsewhere and recorded); this is the card.
     *
     * The $75 late-inspection fee added in section 6 is still outstanding, which
     * is what makes this measurable: the amount comes from the unpaid fees and
     * not from the headline total, the surcharge is quoted before the card is
     * taken, the money reaches the Payments register and the GL stays balanced,
     * and the fee comes back marked paid. A part payment is refused, because a
     * permit fee is paid in full: half of one leaves a permit still not issued
     * and a resident chasing the rest. */
    section('6b. Taking a card for an outstanding permit fee');
    const finBefore = await G(`/api/permits/${permitId}/finance`);
    ok('The officer is told what is outstanding on the permit, and that a card can be taken',
      finBefore.status < 300 && near(finBefore.body?.outstanding, 75) && finBefore.body?.canPay === true, JSON.stringify(finBefore.body));
    ok('…with the surcharge quoted before the card is taken, not added at the receipt',
      finBefore.body?.totalToCharge != null
      && near(finBefore.body.totalToCharge, n(finBefore.body.outstanding) + n(finBefore.body.surcharge)), JSON.stringify(finBefore.body));
    const halfPay = await P(`/api/permits/${permitId}/pay`, { amount: 40, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' });
    ok('A part payment of a permit fee is refused — a permit fee is paid in full', halfPay.status === 400, JSON.stringify(halfPay.body));
    ok('A card number too short to be a card is refused before the gateway is called',
      (await P(`/api/permits/${permitId}/pay`, { cardNumber: '4111', cvn: '123', expiryMonth: '12', expiryYear: '34' })).status === 400);
    const cardPay = await P(`/api/permits/${permitId}/pay`, { amount: 75, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34', cardHolder: 'A Resident' });
    ok('The officer takes a card for the outstanding fee and gets a receipt',
      cardPay.status < 300 && !!cardPay.body?.councilReceipt && near(cardPay.body.amount, 75), JSON.stringify(cardPay.body));
    ok('…and the receipt keeps the card type and last four digits, never the card number',
      cardPay.body?.cardLast4 === '1111' && !/4111111111111111/.test(JSON.stringify(cardPay.body)), JSON.stringify(cardPay.body));
    ok('The card receipt appears in the Payments register against this permit',
      ((await G(`/api/payments/transactions?q=${encodeURIComponent(cardPay.body?.councilReceipt)}`)).body || [])
        .some((t) => t.councilReceipt === cardPay.body?.councilReceipt && near(t.amount, 75)));
    ok('The GL still balances after the card receipt', await tbBalanced());
    p = (await G(`/api/permits/${permitId}`)).body;
    ok('Every fee on the permit is now receipted', (p.fees || []).length > 0 && (p.fees || []).every((f) => f.isPaid === true),
      JSON.stringify((p.fees || []).map((f) => f.isPaid)));
    const finAfter = await G(`/api/permits/${permitId}/finance`);
    ok('…so the permit owes nothing and no card form is offered',
      near(finAfter.body?.outstanding, 0) && finAfter.body?.canPay === false, JSON.stringify(finAfter.body));
    ok('Taking a card on a permit that owes nothing is refused',
      (await P(`/api/permits/${permitId}/pay`, { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' })).status === 400);
    /* A working route with no door to it is a feature nobody can use, and this
       product has shipped one before. Asserted against the source of the staff
       app, because that is the only place the question can be answered: the
       permit screen must call both routes and must render a card form. */
    const webApi = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'api.ts'), 'utf8');
    const webPermits = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'PermitsWorkspace.tsx'), 'utf8');
    ok('The staff app has a client for both card routes, so they are not an API nobody can reach',
      /permits\/\$\{id\}\/finance/.test(webApi) && /permits\/\$\{id\}\/pay/.test(webApi));
    ok('…and the permit screen itself offers the card form and the Take a card control',
      /CardFields/.test(webPermits) && /permitTakeCard/.test(webPermits) && /Take a card/.test(webPermits));

    /* ---- 6c. THE PERMIT'S OWN HISTORY -------------------------------------
     * Permits were the one register in this product with no activity trail, and
     * that stopped being survivable when an applicant could start correcting
     * their own lodged application: the officer assessing it has to be able to
     * see that the words in front of them changed after they first read them.
     * The portal suite proves a resident's edit is written to it; this proves an
     * officer can read it, and that the staff app actually reaches the route. */
    section('6c. The permit keeps a history an officer can read');
    const histEmpty = await G(`/api/permits/${permitId}/history`);
    ok('A permit with nothing done to it has an empty history rather than an error',
      histEmpty.status < 300 && Array.isArray(histEmpty.body), JSON.stringify(histEmpty.body));
    await tdb.query(
      `INSERT INTO property.permit_event (permit_id, event_type, detail, actor_name)
       VALUES ($1,'Edited by the applicant','Changed: location, description','A Resident')`, [permitId]);
    const histOne = await G(`/api/permits/${permitId}/history`);
    ok('…and an applicant’s edit reads back with what changed and who changed it',
      (histOne.body || []).some((h) => h.eventType === 'Edited by the applicant' && /location/.test(h.detail || '') && h.actor === 'A Resident'),
      JSON.stringify(histOne.body));
    ok('…and the staff app reaches the history route, so it is not an API nobody can open',
      /permits\/\$\{id\}\/history/.test(webApi) && /permitHistory/.test(webPermits));

    /* ---- 6d. GIVING A PERMIT PAYMENT BACK ---------------------------------
     * A resident can withdraw their own application now, including one they have
     * already paid for, so there has to be a way for an officer to return the
     * money. There was none: a permit payment could be taken and never refunded,
     * which is the half of a money path that only becomes visible when somebody
     * asks for their money back.
     *
     * The rule worth asserting in both directions is what a refund means for the
     * FEE. A refund of the whole payment reopens the fees it settled, so the
     * permit owes again and can be paid again. A PART refund does not, and that
     * is deliberate: a permit fee is paid in full, so a part refund is the
     * council returning some of a settled fee rather than the fee becoming half
     * unpaid, and marking it unpaid would make the permit demand the whole fee a
     * second time. */
    section('6d. Refunding a permit payment');
    /* ITS OWN PERMIT, not the one the sections above have been working on. That
       permit has collected two payments and several fees by now, so an assertion
       about "the whole payment" or "nothing refundable yet" written against it
       would be an assertion about the accumulated state of a test rather than
       about the rule. A refund is money: the state it runs on has to be one
       somebody can read off the page. */
    const refPermit = (await P('/api/permits', { permitTypeId: foodType.id, applicantName: 'Refund Test', status: 'lodged' })).body;
    ok('A permit of its own is lodged for the refund checks', !!refPermit?.id, JSON.stringify(refPermit?.id || refPermit));
    const permitRef = refPermit.id;
    await tdb.query(`DELETE FROM property.permit_fee WHERE permit_id=$1`, [permitRef]);
    r = await P(`/api/permits/${permitRef}/fees`, { description: 'Refundable fee', amount: 120 });
    ok('A fee is added so there is something to pay and then give back', r.status < 300);
    const refFin0 = await G(`/api/permits/${permitRef}/finance`);
    ok('Nothing can be refunded before anything has been paid', refFin0.body?.canRefund === false && near(refFin0.body?.refundable, 0),
      JSON.stringify({ canRefund: refFin0.body?.canRefund, refundable: refFin0.body?.refundable }));
    ok('Refunding a permit nobody has paid is refused',
      (await P(`/api/permits/${permitRef}/refund`, {})).status === 400);
    const refPay = await P(`/api/permits/${permitRef}/pay`, { amount: 120, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' });
    ok('The officer takes the card', refPay.status < 300 && near(refPay.body?.amount, 120), JSON.stringify(refPay.body?.amount));
    const refFin1 = await G(`/api/permits/${permitRef}/finance`);
    ok('…and the whole payment is now refundable', refFin1.body?.canRefund === true && near(refFin1.body?.refundable, 120), JSON.stringify(refFin1.body?.refundable));

    // A PART refund: money back, fee still receipted.
    const partRef = await P(`/api/permits/${permitRef}/refund`, { amount: 20, reason: 'Goodwill, part of the works cancelled' });
    ok('A PART refund is given back', partRef.status < 300 && near(partRef.body?.refunded, 20), JSON.stringify(partRef.body?.refunded));
    ok('…and it says it was a part refund rather than the whole payment', partRef.body?.whole === false);
    p = (await G(`/api/permits/${permitRef}`)).body;
    ok('…the fee stays receipted, because a part refund is not a fee becoming half unpaid',
      (p.fees || []).every((f) => f.isPaid === true), JSON.stringify((p.fees || []).map((f) => f.isPaid)));
    ok('…and only the remainder is still refundable',
      near((await G(`/api/permits/${permitRef}/finance`)).body?.refundable, 100));
    ok('…refunding more than is left is refused',
      (await P(`/api/permits/${permitRef}/refund`, { amount: 500 })).status === 400);

    // The REST of it: the fee reopens and the permit owes again.
    const wholeRef = await P(`/api/permits/${permitRef}/refund`, { reason: 'Application withdrawn by the applicant' });
    ok('The rest of the payment is given back', wholeRef.status < 300 && near(wholeRef.body?.refunded, 100), JSON.stringify(wholeRef.body?.refunded));
    ok('…and THAT reopens the fee, so the permit owes again and can be paid again',
      wholeRef.body?.whole === true && near(wholeRef.body?.finance?.outstanding, 120) && wholeRef.body?.finance?.canPay === true,
      JSON.stringify({ whole: wholeRef.body?.whole, outstanding: wholeRef.body?.finance?.outstanding }));
    ok('…nothing is left to refund afterwards', (await G(`/api/permits/${permitRef}/finance`)).body?.canRefund === false);
    ok('…and the refunds are in the Payments register against this permit',
      ((await tdb.query(
        `SELECT count(*)::int n FROM property.payment_transaction
          WHERE module_code='permits' AND source_record_id=$1 AND action='refund'`, [permitRef])).rows[0].n) === 2);
    ok('The GL still balances after both refunds', await tbBalanced());
    ok('…and both refunds are on the permit’s history, with what they were for',
      (await G(`/api/permits/${permitRef}/history`)).body.filter((h) => h.eventType === 'Refund issued').length === 2,
      JSON.stringify(((await G(`/api/permits/${permitRef}/history`)).body || []).filter((h) => h.eventType === 'Refund issued').map((h) => h.detail)));
    ok('…and the staff app can reach the refund route, so it is not an API nobody can open',
      /permits\/\$\{id\}\/refund/.test(webApi) && /permitRefund/.test(webPermits) && /Refund a permit payment/.test(webPermits));

    section('7. Renewal extends the expiry');
    const expBefore = new Date((await G(`/api/permits/${permitId}`)).body.expiryDate).getTime();
    ok('Renew the permit', (await P(`/api/permits/${permitId}/renew`, {})).status < 300);
    const expAfter = new Date((await G(`/api/permits/${permitId}`)).body.expiryDate).getTime();
    ok('The expiry date moves out on renewal', expAfter > expBefore);

    section('8. Custom fields on a permit');
    const pf = (await G('/api/metadata/entities/permit/fields')).body?.fields || [];
    ok('The permit entity is registered for custom fields', pf.length >= 1 && pf.some((f) => f.isCustom));
    r = await P(`/api/permits/${permitId}/custom-fields`, { customData: { risk_rating: 'Medium', insurance_expiry: '2027-01-01' } });
    ok('Save custom-field values', r.status < 300);
    p = (await G(`/api/permits/${permitId}`)).body;
    ok('Custom-field values round-trip', p.customData && p.customData.risk_rating === 'Medium' && p.customData.insurance_expiry === '2027-01-01');

    section('9. Refuse / cancel & register filters');
    r = await P('/api/permits', { permitTypeId: foodType.id, applicantName: 'Refuse Me' });
    const refId = r.body?.id;
    ok('Refuse with a reason', (await P(`/api/permits/${refId}/refuse`, { reason: 'Incomplete application' })).status < 300);
    ok('A refused permit records the reason', (await G(`/api/permits/${refId}`)).body.refusedReason === 'Incomplete application');
    // parity with iConciergeCRM: refusing is a one-click action, a reason is optional
    r = await P('/api/permits', { permitTypeId: foodType.id, applicantName: 'Quick Refuse' });
    const refId2 = r.body?.id;
    ok('Refuse works without a reason (one-click parity)', (await P(`/api/permits/${refId2}/refuse`, {})).status < 300);
    ok('A reasonless refusal still records the refused status', (await G(`/api/permits/${refId2}`)).body.status === 'refused');
    const active = (await G('/api/permits/list?scope=active')).body || [];
    ok('The register filters to active permits', active.length >= 1 && active.every((x) => ['active', 'issued'].includes(x.status)));
    const health = (await G('/api/permits/list?category=health')).body || [];
    ok('The register filters by category', health.length >= 1 && health.every((x) => x.category === 'health'));
    const summary = (await G('/api/permits/summary')).body;
    ok('The dashboard summary reports totals by status + category', summary.total >= 1 && Array.isArray(summary.byCategory) && 'active' in summary);

    section('11. Fees-module linkage (amount + GL from the fee schedule)');
    const linkedTypes = (await G('/api/permits/types')).body.filter((t) => t.feeId);
    ok('Some permit types are linked to the Fees & Charges schedule', linkedTypes.length >= 3, `${linkedTypes.length} linked`);
    const treeType = (await G('/api/permits/types')).body.find((t) => t.code === 'TREE_WORKS');
    ok('A linked type takes its fee + GL account from the schedule', !!treeType.feeId && near(treeType.defaultFee, 120) && treeType.feeGlAccount === '4400');
    let lr = await P('/api/permits', { permitTypeId: treeType.id, applicantName: 'Green Thumb', location: '5 Elm St' });
    const treePermit = lr.body?.id;
    const tfee = (await G(`/api/permits/${treePermit}`)).body.fees[0];
    ok('Lodging a linked-type permit seeds the fee from the schedule', tfee && near(tfee.amount, 120));
    const feeGl = (await tdb.query(`SELECT gl_account_code FROM property.permit_fee WHERE id=$1`, [tfee.id])).rows[0].gl_account_code;
    ok('The permit fee records the GL revenue account from the linked fee', feeGl === '4400');
    ok('New parks/commercial permit types exist (personal training, group fitness…)',
      (await G('/api/permits/types')).body.some((t) => t.code === 'PT_PARK') && (await G('/api/permits/types')).body.some((t) => t.code === 'GROUP_FITNESS'));
    // add an ad-hoc fee by choosing one from the Fees & Charges schedule (not free text)
    const schedFees = (await G('/api/fees/fees?activeOnly=1')).body || [];
    const someFee = schedFees.find((x) => x.moduleCode === 'permits') || schedFees[0];
    lr = await P(`/api/permits/${treePermit}/fees`, { feeId: someFee.id, quantity: 2 });
    ok('Add a permit fee chosen from the Fees & Charges schedule', lr.status < 300);
    const addedFee = (await G(`/api/permits/${treePermit}`)).body.fees.find((x) => near(x.amount, n(someFee.amount) * 2));
    ok('The added fee takes its amount (× qty) from the schedule', !!addedFee);
    const addedGl = (await tdb.query(`SELECT gl_account_code FROM property.permit_fee WHERE id=$1`, [addedFee.id])).rows[0].gl_account_code;
    ok('The scheduled fee records its GL revenue account', addedGl === (someFee.glAccountCode || '4400'));

    section('12. Customer & property linkage on a permit');
    const cust = (await tdb.query(`SELECT id, full_name FROM property.customer ORDER BY created_at LIMIT 1`)).rows[0];
    const prop = (await tdb.query(`SELECT id, formatted_address FROM property.property ORDER BY created_at LIMIT 1`)).rows[0];
    ok('The test database has a customer and a property to link', !!cust && !!prop);
    lr = await P('/api/permits', { permitTypeId: foodType.id, applicantCustomerId: cust.id, propertyId: prop.id, description: 'Linked' });
    const linkedPermit = lr.body?.id;
    const lp = (await G(`/api/permits/${linkedPermit}`)).body;
    ok('The permit links to the customer (name resolves from the register)', lp.applicantCustomerId === cust.id && lp.customerName === cust.full_name);
    ok('The permit links to the property (address resolves)', lp.propertyId === prop.id && lp.propertyAddress === prop.formatted_address);

    section('12b. Clone a permit (same details, new draft)');
    const srcP = (await G(`/api/permits/${linkedPermit}`)).body;
    // give the source a condition so we can prove conditions copy across
    await P(`/api/permits/${linkedPermit}/conditions`, { text: 'Keep the site clean.' });
    const clp = await P(`/api/permits/${linkedPermit}/clone`, {});
    ok('Clone returns a new permit number', clp.status < 300 && !!clp.body?.id && clp.body.permitNumber !== srcP.permitNumber, `new ${clp.body?.permitNumber}`);
    const clonedP = (await G(`/api/permits/${clp.body.id}`)).body;
    ok('The clone copies the type, applicant, property & description', clonedP.permitTypeId === srcP.permitTypeId && clonedP.applicantCustomerId === srcP.applicantCustomerId && clonedP.propertyId === srcP.propertyId && clonedP.description === srcP.description);
    ok('The clone starts as a draft (fresh, not issued/active)', clonedP.status === 'draft');
    ok('The clone copies the conditions', (clonedP.conditions || []).length === 1 && (clonedP.conditions || [])[0].text === 'Keep the site clean.');
    ok('The source permit is unchanged by the clone', (await G(`/api/permits/${linkedPermit}`)).body.permitNumber === srcP.permitNumber);

    section('13. Staff action-menu parity (iConciergeCRM)');
    // one-click Approve = issue straight from a received/lodged permit (sets an
    // issued date + a 12-month expiry even when the type has no term)
    let ar = await P('/api/permits', { permitTypeId: newType.id, applicantName: 'One Click' });  // Test Drone Filming, term 1mo
    const apId = ar.body?.id;
    ok('A freshly lodged permit is "lodged"', (await G(`/api/permits/${apId}`)).body.status === 'lodged');
    ok('One-click Approve issues the permit in a single step', (await P(`/api/permits/${apId}/issue`, {})).status < 300);
    let apP = (await G(`/api/permits/${apId}`)).body;
    ok('Approve sets it active with an issued date + expiry', apP.status === 'active' && !!apP.issuedDate && !!apP.expiryDate);
    // a busking-style type with no term still gets a default 12-month expiry
    const noTermType = (await P('/api/permits/types', { name: 'Busking Parity', category: 'events', defaultFee: 20 })).body;
    ar = await P('/api/permits', { permitTypeId: noTermType.id, applicantName: 'Busker' });
    const buskId = ar.body?.id;
    await P(`/api/permits/${buskId}/issue`, {});
    const buskP = (await G(`/api/permits/${buskId}`)).body;
    const monthsOut = buskP.expiryDate ? Math.round((new Date(buskP.expiryDate) - new Date(buskP.issuedDate)) / (30 * 86400000)) : 0;
    ok('A termless type still issues with a ~12-month expiry', !!buskP.expiryDate && monthsOut >= 11 && monthsOut <= 13, `${monthsOut}mo`);

    // delete a permit (unreceipted) from the action menu
    let dr = await P('/api/permits', { permitTypeId: newType.id, applicantName: 'Delete Me' });
    const delId = dr.body?.id;
    ok('Delete an un-receipted permit', (await P(`/api/permits/${delId}/delete`, {})).status < 300);
    ok('The deleted permit is gone from the register', (await G(`/api/permits/${delId}`)).status >= 400);
    // a permit with a receipted fee cannot be deleted (protects the GL trail)
    ok('A permit with a receipted fee cannot be deleted', (await P(`/api/permits/${permitId}/delete`, {})).status >= 400);

    section('14. Permit-type delete parity');
    // an unused type deletes; a type in use is blocked (deactivate instead)
    const spareType = (await P('/api/permits/types', { name: 'Spare Type', category: 'events', defaultFee: 0 })).body;
    ok('Delete an unused permit type', (await P(`/api/permits/types/${spareType.id}/delete`, {})).status < 300);
    ok('The deleted type is gone from the catalogue', !((await G('/api/permits/types')).body || []).some((t) => t.id === spareType.id));
    ok('A permit type in use cannot be deleted', (await P(`/api/permits/types/${foodType.id}/delete`, {})).status >= 400);

    section('15. Per-permit-type custom fields');
    // the Busking type is seeded with a "Performance type" dropdown + more
    const busk = (await G('/api/permits/types')).body.find((t) => t.code === 'BUSKING');
    ok('The Busking type is seeded', !!busk);
    let bf = (await G(`/api/permits/types/${busk.id}/fields`)).body || [];
    ok('Busking collects seeded custom fields (Performance type dropdown)', bf.some((x) => x.code === 'performance_type' && x.fieldType === 'select' && (x.options || []).includes('Singing')), `${bf.length} fields`);
    // add a new field to a type
    r = await P('/api/permits/type-fields', { permitTypeId: newType.id, label: 'Drone model', fieldType: 'text', required: true });
    ok('Add a custom field to a permit type', r.status < 300 && !!r.body?.id, `code ${r.body?.code}`);
    const droneFieldId = r.body.id;
    ok('A dropdown field needs options', (await P('/api/permits/type-fields', { permitTypeId: newType.id, label: 'Bad Select', fieldType: 'select' })).status >= 400);
    r = await P('/api/permits/type-fields', { permitTypeId: newType.id, label: 'Colour', fieldType: 'select', options: ['Red', 'Blue'] });
    ok('Add a dropdown field with options', r.status < 300);
    bf = (await G(`/api/permits/types/${newType.id}/fields`)).body || [];
    ok('The new fields appear on the type', bf.some((x) => x.label === 'Drone model' && x.required) && bf.some((x) => x.label === 'Colour' && (x.options || []).length === 2));
    // lodge a permit of that type WITH custom-field values
    r = await P('/api/permits', { permitTypeId: newType.id, applicantName: 'Field Test', customData: { drone_model: 'DJI Mavic', colour: 'Blue' } });
    const fpId = r.body?.id;
    let fp = (await G(`/api/permits/${fpId}`)).body;
    ok('A lodged permit stores the type-field values in custom_data', fp.customData && fp.customData.drone_model === 'DJI Mavic' && fp.customData.colour === 'Blue');
    ok('The permit detail returns its type field definitions', Array.isArray(fp.typeFields) && fp.typeFields.some((x) => x.label === 'Drone model'));
    // edit the values via the custom-fields endpoint
    ok('Update type-field values on the permit', (await P(`/api/permits/${fpId}/custom-fields`, { customData: { colour: 'Red' } })).status < 300);
    ok('The updated value round-trips', (await G(`/api/permits/${fpId}`)).body.customData.colour === 'Red');
    // delete a field
    ok('Delete a type field', (await P(`/api/permits/type-fields/${droneFieldId}/delete`, {})).status < 300);
    ok('The deleted field is gone from the type', !((await G(`/api/permits/types/${newType.id}/fields`)).body || []).some((x) => x.id === droneFieldId));

    // =========================================================================
    section('10. EVERY permit type can actually be applied for from the app');
    // The sections above prove the register works when a STAFF member lodges a
    // permit with a complete payload. This proves the thing a resident was
    // actually doing: applying through ApplyPermitScreen, which sends only the
    // answers the type declares and the property it names.
    //
    // It also pins down two defects that made an application worthless. A type's
    // REQUIRED questions were dropped in silence when unanswered, so an
    // application reached an assessing officer without the very detail the
    // council said it could not be assessed without; and a dropdown answer was
    // taken as given, so any string at all was stored against a field with a
    // fixed list of choices.
    const permEmail = `permittest-resident-${Date.now()}@example.test`;
    const permReg = await api('POST', '/api/portal/register', { email: permEmail, password: 'quokka-lantern-31', firstName: 'Permit', lastName: 'Applicant' });
    const rTok = permReg.body?.token;
    ok('A resident can register to apply from the app', !!rTok);
    const R = (m, p, b) => api(m, p, b, rTok);
    const rProp = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
      [rProp.id, permReg.body?.account?.customerId]);

    // The value the form produces for each kind of question. `date` and
    // `checkbox` are here because the app used to render both as a plain text
    // box while the council had configured them as a date and a tick.
    const formAnswer = (f) => f.fieldType === 'select' ? (f.options || [])[0]
      : f.fieldType === 'date' ? '2026-11-02'
        : f.fieldType === 'checkbox' ? 'Yes'
          : f.fieldType === 'number' ? '25' : 'Applied through the app';
    const residentTypes = (await R('GET', '/api/portal/permit-types')).body || [];
    ok('The resident catalogue lists the permit types', residentTypes.length >= 10, `${residentTypes.length} types`);
    const rejected = []; const unrenderable = [];
    const RENDERED = ['text', 'textarea', 'number', 'date', 'select', 'checkbox'];
    for (const t of residentTypes) {
      for (const f of t.fields || []) if (!RENDERED.includes(f.fieldType)) unrenderable.push(`${t.name}/${f.code}:${f.fieldType}`);
      const customData = {};
      for (const f of t.fields || []) customData[f.code] = formAnswer(f);
      const res = await R('POST', '/api/portal/permits', {
        permitTypeId: t.id,
        propertyId: t.requiresProperty ? rProp.id : undefined,
        location: 'Corner of Test St and Sample Rd',
        description: 'Applied through the resident app',
        customData,
      });
      if (res.status >= 300) rejected.push(`${t.name}: ${res.body?.message || res.status}`);
    }
    ok('Every permit type applies cleanly with the answers the form collects', rejected.length === 0, rejected.slice(0, 4).join(' | '));
    ok('Every question the form is asked to draw is a type the form can draw', unrenderable.length === 0, unrenderable.join(' | '));

    const withRequired = residentTypes.find((t) => (t.fields || []).some((f) => f.required));
    if (withRequired) {
      const noAnswers = await R('POST', '/api/portal/permits', { permitTypeId: withRequired.id, description: 'Nothing filled in', customData: {} });
      ok('An application missing its required answers is refused, not quietly accepted', noAnswers.status === 400, `status ${noAnswers.status}`);
      ok('…and the refusal names the questions that are missing', /Please complete/i.test(String(noAnswers.body?.message || '')), String(noAnswers.body?.message || ''));
    }
    const withSelect = residentTypes.find((t) => (t.fields || []).some((f) => f.fieldType === 'select'));
    if (withSelect) {
      const cd = {};
      for (const f of withSelect.fields) cd[f.code] = f.fieldType === 'select' ? 'Not one of the choices' : formAnswer(f);
      ok('A dropdown answer outside the type’s option list is refused',
        (await R('POST', '/api/portal/permits', { permitTypeId: withSelect.id, description: 'Bad option', customData: cd })).status === 400);
    }

    // A resident applies, staff take it through the whole lifecycle, and the
    // resident can see the outcome — including WHY, when it is refused.
    const evType = withRequired || residentTypes[0];
    const evData = {}; for (const f of evType.fields || []) evData[f.code] = formAnswer(f);
    const applied = await R('POST', '/api/portal/permits', {
      permitTypeId: evType.id, propertyId: evType.requiresProperty ? rProp.id : undefined,
      location: 'Memorial Park', description: 'Community fun run', customData: evData });
    ok('A resident application reaches the register with a permit number', applied.status < 300 && !!applied.body?.permitNumber);
    for (const step of ['review', 'approve', 'issue']) {
      ok(`Staff can ${step} it`, (await P(`/api/permits/${applied.body.id}/${step}`, {})).status < 300);
    }
    const issued = (await R('GET', `/api/portal/permits/${applied.body.id}`)).body;
    ok('The resident sees the issued permit and its answers',
      ['issued', 'active'].includes(issued?.status) && Object.keys(issued?.customData || {}).length >= (evType.fields || []).length);
    ok('Staff can renew it', (await P(`/api/permits/${applied.body.id}/renew`, {})).status < 300);
    const toRefuse = await R('POST', '/api/portal/permits', {
      permitTypeId: evType.id, propertyId: evType.requiresProperty ? rProp.id : undefined,
      location: 'Memorial Park', description: 'Second event', customData: evData });
    ok('Staff can refuse an application with a reason', (await P(`/api/permits/${toRefuse.body.id}/refuse`, { reason: 'Clashes with a booked event' })).status < 300);
    const refused = (await R('GET', `/api/portal/permits/${toRefuse.body.id}`)).body;
    ok('…and the resident is told what that reason was', refused?.status === 'refused' && /Clashes/.test(String(refused?.refusedReason || '')));

    // =========================================================================
    section('11. The form asks what the permit type is about, not "the works"');
    /* THE DEFECT THIS PINS DOWN. Every permit application, for every type a
     * council issues, asked the same hard-coded questions: "Location /
     * description of works", "Where the permit applies (if not a property
     * above)" and "Briefly describe what you're applying for". A resident
     * registering a dog was asked to describe the works. The wording belongs to
     * the permit type now (migration 0281), and these checks are here so it
     * cannot quietly go back to belonging to the screen. */
    const rTypes = (await R('GET', '/api/portal/permit-types')).body || [];
    const byCode = async (code) => {
      const id = (await tdb.query(`SELECT id FROM property.permit_type WHERE code=$1`, [code])).rows[0]?.id;
      return rTypes.find((t) => t.id === id);
    };
    const animal = await byCode('ANIMAL_REG');
    const works = await byCode('WORKS_ZONE');
    const WORKS = /\bworks?\b/i;
    ok('A companion animal registration does not ask a resident where the works are',
      !!animal && animal.asksLocation === false, animal ? `asksLocation=${animal.asksLocation}` : 'no ANIMAL_REG');
    ok('…it asks about the animal instead',
      !!animal && /animal/i.test(String(animal.descriptionLabel)) && /animal/i.test(String(animal.detailsHeading)),
      animal ? `${animal.descriptionLabel} / ${animal.detailsHeading}` : '');
    ok('…and the word "works" appears nowhere on its form',
      !!animal && ![animal.locationLabel, animal.locationHint, animal.descriptionLabel, animal.descriptionHint, animal.detailsHeading]
        .some((s) => WORKS.test(String(s || ''))));
    ok('A works zone permit still asks where the works are, and about them',
      !!works && works.asksLocation === true && WORKS.test(String(works.locationLabel)) && WORKS.test(String(works.detailsHeading)),
      works ? `${works.locationLabel} / ${works.detailsHeading}` : 'no WORKS_ZONE');
    ok('Every permit type a resident can apply for carries its own wording, filled in',
      rTypes.length > 0 && rTypes.every((t) => typeof t.asksLocation === 'boolean' && t.descriptionLabel && t.descriptionHint && t.detailsHeading
        && (!t.asksLocation || (t.locationLabel && t.locationHint))),
      rTypes.filter((t) => !t.descriptionLabel).map((t) => t.name).slice(0, 3).join(' | '));
    ok('No animal permit asks a resident about works',
      !rTypes.filter((t) => t.category === 'animals')
        .some((t) => [t.locationLabel, t.locationHint, t.descriptionLabel, t.descriptionHint, t.detailsHeading].some((s) => WORKS.test(String(s || '')))));
    // A type a council invents has no wording of its own and no migration has
    // ever seen it. It must still not ask a dog owner about the works.
    const ownType = await P('/api/permits/types', { name: 'Beehive keeping approval', category: 'animals', defaultFee: 45 });
    const own = ((await R('GET', '/api/portal/permit-types')).body || []).find((t) => t.id === ownType.body?.id);
    ok('A permit type the COUNCIL invents is worded from its category, not left generic',
      !!own && own.asksLocation === false && /animal/i.test(String(own.descriptionLabel)) && !WORKS.test(String(own.descriptionLabel)),
      own ? `${own.asksLocation} / ${own.descriptionLabel}` : 'type not offered');
    // The council's own words beat the defaults, and are what the app is handed.
    await P('/api/permits/types', { id: ownType.body.id, name: 'Beehive keeping approval', category: 'animals', defaultFee: 45, descriptionLabel: 'Tell us about your hives', detailsHeading: 'Your hives' });
    const reworded = ((await R('GET', '/api/portal/permit-types')).body || []).find((t) => t.id === ownType.body.id);
    ok('A council that writes its own wording is the one the resident is asked',
      reworded?.descriptionLabel === 'Tell us about your hives' && reworded?.detailsHeading === 'Your hives');
    // A type that asks for no place records none, however the request is built.
    const dogApp = await R('POST', '/api/portal/permits', { permitTypeId: animal.id, location: 'Corner of Test St and Sample Rd', description: 'Kelpie, 3 years old' });
    ok('A permit type that asks for no place does not store one',
      dogApp.status < 300 && !(await tdb.query(`SELECT location FROM property.permit WHERE id=$1`, [dogApp.body?.id])).rows[0]?.location);
    const staffAnimal = ((await G('/api/permits/types')).body || []).find((t) => t.code === 'ANIMAL_REG');
    ok('The staff lodgement form is handed the same wording as the app',
      !!staffAnimal?.wording?.descriptionLabel && !!animal?.descriptionLabel
      && staffAnimal.wording.descriptionLabel === animal.descriptionLabel
      && staffAnimal.wording.asksLocation === animal.asksLocation,
      `counter "${staffAnimal?.wording?.descriptionLabel}" vs app "${animal?.descriptionLabel}"`);

    // =========================================================================
    section('12. A question the council keeps for its own officers');
    /* property.sr_type_field has carried show_public since migration 0077;
     * permit type fields had no such column, so a field a council wrote for its
     * inspector was put to the resident on the application form. */
    const sfType = (await P('/api/permits/types', { name: 'Test Marquee Permit', category: 'events', defaultFee: 60 })).body;
    await P('/api/permits/type-fields', { permitTypeId: sfType.id, label: 'Marquee size', fieldType: 'text', required: false });
    await P('/api/permits/type-fields', { permitTypeId: sfType.id, label: 'Inspector notes', fieldType: 'textarea', required: false, showPublic: false });
    await P('/api/permits/type-fields', { permitTypeId: sfType.id, label: 'Insurance policy number', fieldType: 'text', required: true, showPublic: false });
    const staffFields = (await G(`/api/permits/types/${sfType.id}/fields`)).body || [];
    ok('Staff see every field on the type, public or not', staffFields.length === 3 && staffFields.some((f) => f.showPublic === false));
    const sfResident = ((await R('GET', '/api/portal/permit-types')).body || []).find((t) => t.id === sfType.id);
    const rLabels = (sfResident?.fields || []).map((f) => f.label);
    ok('A field the council keeps to itself is not asked of a resident', !rLabels.includes('Inspector notes'), rLabels.join(' | '));
    ok('…while a REQUIRED one still is, or nobody could lodge the permit', rLabels.includes('Insurance policy number'));
    /* AND THE FIELD THAT SAID NOTHING ABOUT VISIBILITY IS ASKED. "Marquee size"
       is created above with no showPublic at all, which is how every field a
       council wrote before this tick box existed arrives, and CREATE deliberately
       reads unstated as public: an upgrade is not the moment to start hiding
       questions from applicants. Nothing asserted that, so the create default
       could have flipped to office-only with this section still green and every
       council's application form quietly emptying. */
    ok('A field created without a word about visibility IS asked of a resident, which is what CREATE means by unstated',
      rLabels.includes('Marquee size'), rLabels.join(' | '));
    const sfApp = await R('POST', '/api/portal/permits', {
      permitTypeId: sfType.id, description: 'Marquee', customData: { marquee_size: '6x3', inspector_notes: 'Written by the applicant', insurance_policy_number: 'POL-1' } });
    ok('An answer to a question a resident was never asked is not stored from the app',
      sfApp.status < 300 && (await tdb.query(`SELECT custom_data d FROM property.permit WHERE id=$1`, [sfApp.body?.id])).rows[0]?.d?.inspector_notes === undefined);
    const sfDetail = (await R('GET', `/api/portal/permits/${sfApp.body.id}`)).body;
    ok('…and it is not labelled back to them on their own permit either',
      !(sfDetail?.typeFields || []).some((f) => f.label === 'Inspector notes')
      && (sfDetail?.typeFields || []).some((f) => f.label === 'Insurance policy number'));

    /* ---- AN OFFICE-ONLY QUESTION STAYS OFFICE-ONLY ACROSS AN EDIT ----------
     *
     * CREATE and EDIT ask different questions and the source says so in full.
     * On CREATE, unstated means public. On EDIT, unstated means LEAVE IT ALONE,
     * because the council HAS answered: `show_public` was written unconditionally
     * from an absent key, so a field deliberately marked office-only was
     * re-published to the application form by any save that did not mention
     * visibility — an "Inspector notes" box written for a building surveyor
     * started being asked of applicants because somebody fixed a typo in its
     * label. The UPDATE is `show_public=COALESCE($8, show_public)` now.
     *
     * The field here is NOT required on purpose. A required field is asked of
     * residents whatever its visibility says (PortalService.residentPermitFields),
     * so an office-only REQUIRED field would appear on the form either way and
     * prove nothing about the flag. */
    const sfNotes = staffFields.find((f) => f.label === 'Inspector notes');
    const sfRename = await P('/api/permits/type-fields', { id: sfNotes.id, permitTypeId: sfType.id, label: 'Inspector notes (site visit)', fieldType: 'textarea' });
    ok('A council can rename its own office-only question without mentioning who may see it', sfRename.status < 300, `status ${sfRename.status}`);
    ok('…and the rename really landed, so the assertion below is about the save and not about nothing happening',
      (await tdb.query(`SELECT label FROM property.permit_type_field WHERE id=$1`, [sfNotes.id])).rows[0]?.label === 'Inspector notes (site visit)');
    ok('…while the field is STILL office-only in the database, because a save that says nothing about visibility '
      + 'is not a decision to publish',
      (await tdb.query(`SELECT show_public FROM property.permit_type_field WHERE id=$1`, [sfNotes.id])).rows[0]?.show_public === false);
    const sfReread = ((await R('GET', '/api/portal/permit-types')).body || []).find((t) => t.id === sfType.id);
    const sfReLabels = (sfReread?.fields || []).map((f) => f.label);
    ok('…so the renamed inspector question is still not asked of a resident, and the questions they WERE asked are '
      + 'unchanged',
      !sfReLabels.some((l) => /inspector notes/i.test(l)) && sfReLabels.includes('Marquee size')
      && sfReLabels.includes('Insurance policy number'), sfReLabels.join(' | '));

    /* =====================================================================
     * 13b. THE THREE WRITES NOTHING DROVE
     *
     * Found by reading the route-coverage ratchet's list of writes that no
     * suite names, rather than by reading the module. All three worked; none
     * was tested. The lifecycle above goes review → approve → issue, which
     * skips `lodge` entirely because a permit created through the API is
     * already lodged — so the route an officer's own screen calls to lodge a
     * DRAFT had nothing exercising it at all.
     * ===================================================================*/
    section('13b. Lodging a draft, cancelling an issued permit, and removing a condition');
    {
      /* LODGING A DRAFT. A counter officer starts an application while the
         applicant is standing there, saves it as a draft, and lodges it when
         the applicant has produced the last document. */
      const draft = await P('/api/permits', {
        permitTypeId: foodType.id, applicantName: 'Draft Diner', location: '101 Test St',
        description: 'Cafe, still collecting documents', status: 'draft',
      });
      const draftId = draft.body?.id;
      ok('An officer can start a permit as a DRAFT', !!draftId
        && (await G(`/api/permits/${draftId}`)).body?.status === 'draft',
        (await G(`/api/permits/${draftId}`)).body?.status);
      const lodged = await P(`/api/permits/${draftId}/lodge`, {});
      ok('…and LODGE it through the route the screen calls', lodged.status < 300, `status ${lodged.status}`);
      const lodgedRow = (await G(`/api/permits/${draftId}`)).body;
      ok('…which puts it in the queue with a lodged date, so the service clock starts',
        lodgedRow.status === 'lodged' && !!lodgedRow.lodgedDate,
        `${lodgedRow.status}, ${lodgedRow.lodgedDate}`);
      ok('…and it cannot be lodged twice, so two officers cannot both start the clock',
        (await P(`/api/permits/${draftId}/lodge`, {})).status >= 400);
      ok('Lodging needs a session', (await api('POST', `/api/permits/${draftId}/lodge`, {})).status === 401);

      /* REMOVING A CONDITION. Conditions are printed on the permit, so one
         added in error has to come off before it is issued, and the removal is
         a write that was reachable and untested. */
      const cond = await P(`/api/permits/${draftId}/conditions`, { text: 'Bins to be kept inside the rear gate' });
      const condId = cond.body?.id
        || ((await G(`/api/permits/${draftId}`)).body?.conditions || []).slice(-1)[0]?.id;
      ok('A condition can be put on a permit', !!condId);
      ok('Removing one needs a session',
        (await api('POST', `/api/permits/conditions/${condId}/remove`, {})).status === 401);
      const removed = await P(`/api/permits/conditions/${condId}/remove`, {});
      ok('…and an officer can take a condition off a permit before it is issued',
        removed.status < 300, `status ${removed.status}`);
      ok('…and it really is off the permit, which is what gets printed',
        !((await G(`/api/permits/${draftId}`)).body?.conditions || []).some((c) => c.id === condId));

      /* CANCELLING AN ISSUED PERMIT. The council's own act, with a reason the
         holder is shown, and the one that must not be confused with deleting:
         a cancelled permit stays in the register because it was issued and
         money changed hands. */
      await P(`/api/permits/${draftId}/review`, {});
      await P(`/api/permits/${draftId}/approve`, {});
      await P(`/api/permits/${draftId}/issue`, {});
      ok('The permit is issued and active, which is what makes the cancellation mean something',
        (await G(`/api/permits/${draftId}`)).body?.status === 'active');
      ok('Cancelling needs a session',
        (await api('POST', `/api/permits/${draftId}/cancel`, { reason: 'x' })).status === 401);
      const cancelled = await P(`/api/permits/${draftId}/cancel`, { reason: 'The business has closed' });
      ok('An officer cancels an issued permit, with a reason',
        cancelled.status < 300, `status ${cancelled.status}`);
      const cancelledRow = (await G(`/api/permits/${draftId}`)).body;
      ok('…and the permit is cancelled rather than deleted, because it was issued and money changed hands',
        cancelledRow.status === 'cancelled' && !!cancelledRow.permitNumber,
        `${cancelledRow.status}, ${cancelledRow.permitNumber}`);
      ok('…and the reason is on the record, so the holder can be told the same thing twice',
        /business has closed/i.test(JSON.stringify(cancelledRow)));
      ok('…and a cancelled permit cannot be issued again',
        (await P(`/api/permits/${draftId}/issue`, {})).status >= 400);
    }

    section('13. Access control');
    ok('Unauthenticated permit creation is refused', (await api('POST', '/api/permits', { permitTypeId: foodType.id })).status === 401);
    ok('Cloning requires permits permission', (await api('POST', `/api/permits/${linkedPermit}/clone`, {})).status === 401);
    ok('Deleting a permit requires authentication', (await api('POST', `/api/permits/${permitId}/delete`, {})).status === 401);

    // =========================================================================
    section('14. The wording reaches a council that is ALREADY RUNNING this');
    /* Every other check in this file starts from a fresh install, which is the
     * one council that was never going to have the problem. This one builds the
     * build BEFORE migration 0281 (migrate --upto 0280, seed --upto 0127),
     * lets a council edit its own permit types the way a council does, and then
     * upgrades onto the rest.
     *
     * Two things have to be true afterwards and neither is automatic: the
     * defaults have to ARRIVE (a seed already recorded as applied is never
     * re-read, so this can only come from the migration), and the council's own
     * work has to SURVIVE — including a re-run of both files, which is what
     * happens to an operator who restores a database and upgrades it again. */
    const UPG_DB = 'lgerp_permittest_upgrade';
    await admin.query(`DROP DATABASE IF EXISTS ${UPG_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${UPG_DB}`);
    const upgUrl = new URL(src); upgUrl.pathname = '/' + UPG_DB;
    const upg = quietPool({ connectionString: upgUrl.toString() });
    try {
      const at = (kind, upto) => execSync(`node run.js ${kind}${upto ? ` --upto ${upto}` : ''}`,
        { cwd: __dirname, env: { ...process.env, DATABASE_URL: upgUrl.toString() }, stdio: 'ignore' });
      at('migrate', '0280'); at('seed', '0127');
      const before = await upg.query(`SELECT count(*)::int n FROM property.permit_type`);
      ok('The build before this change has a permit catalogue and no wording on it',
        before.rows[0].n > 30 && !(await upg.query(
          `SELECT 1 FROM information_schema.columns WHERE table_schema='property' AND table_name='permit_type' AND column_name='description_label'`)).rowCount);
      // The council has been running this for a year: renamed a type, repriced
      // another, and added one of its own that no migration has ever heard of.
      await upg.query(`UPDATE property.permit_type SET name='Dog and cat registration', default_fee=88 WHERE code='ANIMAL_REG'`);
      await upg.query(`UPDATE property.permit_type SET default_fee=125 WHERE code='SKIP_BIN'`);
      await upg.query(`INSERT INTO property.permit_type (code,name,category,default_fee,sort_order) VALUES ('OUR_OWN_BEES','Beehive keeping approval','animals',45,900)`);
      at('migrate', null); at('seed', null);

      const upgRow = async (code) => (await upg.query(
        `SELECT name, default_fee, asks_location, location_label, description_label, details_heading
           FROM property.permit_type WHERE code=$1`, [code])).rows[0];
      const uAnimal = await upgRow('ANIMAL_REG');
      ok('The defaults reach an upgrading council, on the types it had already edited',
        uAnimal.asks_location === false && /animal/i.test(String(uAnimal.description_label)) && /animal/i.test(String(uAnimal.details_heading)),
        `${uAnimal.description_label} / ${uAnimal.details_heading}`);
      ok('…without touching what that council had changed',
        uAnimal.name === 'Dog and cat registration' && Number(uAnimal.default_fee) === 88 && Number((await upgRow('SKIP_BIN')).default_fee) === 125);
      const uOwn = await upgRow('OUR_OWN_BEES');
      ok('A type the council added itself is left unworded, for the API to resolve from its category',
        uOwn.description_label === null && uOwn.asks_location === null);
      ok('Every field on every permit type stays asked in the app across the upgrade',
        (await upg.query(`SELECT count(*)::int n FROM property.permit_type_field WHERE show_public=false`)).rows[0].n === 0);

      // Now the council does the thing this is all for: it writes its own
      // wording. Then the operator restores and upgrades again, and both files
      // are re-read from the top.
      await upg.query(`UPDATE property.permit_type SET description_label='Tell us about your dog', details_heading='Your dog', asks_location=true WHERE code='ANIMAL_REG'`);
      await upg.query(`DELETE FROM public.schema_migrations WHERE filename LIKE '%0281%' OR filename LIKE '%0128_permit_type_wording%'`);
      at('migrate', null); at('seed', null);
      const after = await upgRow('ANIMAL_REG');
      ok('A council’s OWN wording survives the migration and the seed being applied again',
        after.description_label === 'Tell us about your dog' && after.details_heading === 'Your dog' && after.asks_location === true,
        `${after.description_label} / ${after.details_heading}`);
      ok('…while a type it has not touched still holds the shipped wording',
        (await upgRow('SKIP_BIN')).location_label === 'Where the skip bin will stand');
    } finally {
      try { await upg.end(); } catch {}
      try { await admin.query(`DROP DATABASE IF EXISTS ${UPG_DB} WITH (FORCE)`); } catch {}
    }
  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  PERMITS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The permits module works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  try { await tdb.end(); } catch {}
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Permits self-test could not run:', e.message); process.exit(2); });
