/* =============================================================================
 * LGERP build 21b: certificates and map extracts ordered in the resident app,
 * information access (GIPA) applications, and street numbering requests (from
 * the review of a council's forms), each in the module it belongs to.
 *
 *   1. Certificate orders: only the council's chosen certificates, only the
 *      resident's own property, paid on an invoice, a rates certificate issued
 *      by itself once paid and downloaded as a PDF; the others issued by staff.
 *   2. Map extracts: the fee confirmed first, prepared and recorded as sent.
 *   3. Information access: informal and formal, due dates in working days, an
 *      extension with its reason, a decision with its charge, an internal review
 *      decided by somebody else, and the disclosure log naming nobody.
 *   4. Street numbering: lodged for the resident's own property, allocated.
 *   5. The menu, permissions, erasure, security, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr21b-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr21btest';
const PORT = 4426;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const API = path.join(ROOT, 'apps', 'api', 'src');
const MOB = path.join(ROOT, 'apps', 'mobile', 'src');
const MOB2 = path.join(ROOT, 'apps', 'MobileApp', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
/** A calendar date, built from local components (never toISOString). */
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
const plusDaysFrom = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const asYmd = (v) => (v instanceof Date ? ymd(v) : String(v || '').slice(0, 10));
/** Source with comment furniture stripped, so a check never passes on a comment. */
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/[^\n]*/gm, '$1');

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 21b self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false' }, stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);



    const pr = (await tdb.query(`SELECT r.customer_id, r.property_id, p.formatted_address FROM property.property_role r JOIN property.property p ON p.id=r.property_id WHERE r.is_current AND r.customer_id IS NOT NULL ORDER BY r.created_at LIMIT 1`)).rows[0];
    const cA = pr.customer_id, propA = pr.property_id;
    const cB = (await one(`SELECT id FROM property.customer c WHERE is_active AND id <> $1 AND NOT EXISTS (SELECT 1 FROM property.resident_property_access a WHERE a.customer_id=c.id AND a.property_id=$2) ORDER BY created_at LIMIT 1`, [cA, propA])).id;
    const otherProp = (await one(`SELECT id FROM property.property p WHERE NOT EXISTS (SELECT 1 FROM property.resident_property_access a WHERE a.customer_id=$1 AND a.property_id=p.id) ORDER BY created_at LIMIT 1`, [cA])).id;
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'pi.a@example.test', crypt('PiA1!xxx', gen_salt('bf',10)), true, now()), ($2,'pi.b@example.test', crypt('PiB1!xxx', gen_salt('bf',10)), true, now())`, [cA, cB]);
    const tok = async (e, p) => (await api('POST', '/api/portal/login', { email: e, password: p })).body?.token;
    const tA = await tok('pi.a@example.test', 'PiA1!xxx'), tB = await tok('pi.b@example.test', 'PiB1!xxx');
    ok('Two residents sign in to the app', !!tA && !!tB);
    const RA = (m, p, b) => api(m, p, b, tA), RB = (m, p, b) => api(m, p, b, tB);
    const pay = (inv) => tdb.query(`UPDATE property.ar_invoice SET balance=0, status='paid' WHERE invoice_number=$1`, [inv]);

    /* ===================================================================== */
    section('1. Certificates ordered in the app');
    const types = (await G('/api/certificate-orders/types')).body;
    ok('The four certificates a resident may order are listed, none offered until the council says so', ['S603', 'S10_7_2', 'S735A', 'S121ZP'].every((c) => types.some((t) => t.typeCode === c)) && types.every((t) => !t.residentOrderable), types.map((t) => t.typeCode).join());
    const s603 = types.find((t) => t.typeCode === 'S603');
    ok('Each carries its fee from the fee schedule', s603.feeSet && s603.fee > 0, String(s603.fee));
    let mine = (await RA('GET', '/api/portal/property-info/certificates')).body;
    ok('The resident sees their own properties and nothing to order yet', mine.properties.some((p) => p.id === propA) && mine.types.length === 0 && mine.mapExtract === null, JSON.stringify(mine).slice(0, 200));
    ok('Only a rates certificate can issue by itself', (await PUT('/api/certificate-orders/types/S735A', { residentOrderable: true, autoIssue: true })).status === 400);
    ok('Configuring them needs configuration rights (staff route, admin)', (await PUT('/api/certificate-orders/types/S603', { residentOrderable: true, autoIssue: true })).status === 200 && (await PUT('/api/certificate-orders/types/S735A', { residentOrderable: true, autoIssue: false })).status === 200);
    mine = (await RA('GET', '/api/portal/property-info/certificates')).body;
    ok('Then the resident is offered them with their fees, and told which issue straight away', mine.types.length === 2 && mine.types.find((t) => t.typeCode === 'S603').issuedStraightAway === true && mine.types.find((t) => t.typeCode === 'S735A').issuedStraightAway === false);
    ok('A certificate the council does not offer in the app is refused', (await RA('POST', '/api/portal/property-info/certificates', { kind: 'certificate', propertyId: propA, typeCode: 'S10_7_2' })).status === 400);
    ok('A property not on the resident\'s account is refused', (await RA('POST', '/api/portal/property-info/certificates', { kind: 'certificate', propertyId: otherProp, typeCode: 'S603' })).status === 403);
    ok('…and so is the same property for somebody else', (await RB('POST', '/api/portal/property-info/certificates', { kind: 'certificate', propertyId: propA, typeCode: 'S603' })).status === 403);
    const o1 = await RA('POST', '/api/portal/property-info/certificates', { kind: 'certificate', propertyId: propA, typeCode: 'S603', purpose: 'Sale of the property' });
    ok('The resident orders a rates certificate and is invoiced the fee', o1.status < 300 && /^CO\d+$/.test(o1.body.orderNumber) && o1.body.status === 'awaiting_payment' && !!o1.body.invoiceNumber && o1.body.fee === s603.fee, msgOf(o1));
    const inv1 = await one(`SELECT i.total, l.taxable FROM property.ar_invoice i JOIN property.ar_invoice_line l ON l.invoice_id=i.id WHERE i.invoice_number=$1`, [o1.body.invoiceNumber]);
    ok('The invoice is the fee, GST free', Number(inv1.total) === s603.fee && inv1.taxable === false, JSON.stringify(inv1));
    ok('Nothing downloads before it is paid', (await api('GET', `/api/portal/property-info/certificates/${o1.body.id}/document`, null, tA)).status === 400);
    const certsBefore = Number((await one(`SELECT count(*) AS n FROM property.payment_transaction WHERE module_code='certificates'`)).n);
    await pay(o1.body.invoiceNumber);
    mine = (await RA('GET', '/api/portal/property-info/certificates')).body;
    const mo = mine.orders.find((o) => o.id === o1.body.id);
    ok('Once the invoice is paid the rates certificate issues by itself and can be downloaded', mo.status === 'issued' && !!mo.certificateNumber && mo.canDownload === true, JSON.stringify(mo).slice(0, 240));
    ok('…without a second counter receipt for a fee already paid', Number((await one(`SELECT count(*) AS n FROM property.payment_transaction WHERE module_code='certificates'`)).n) === certsBefore);
    ok('The resident\'s view carries no other person\'s details', !('customerId' in mo) && !('customerName' in mo));
    const doc = await fetch(`${BASE}/api/portal/property-info/certificates/${o1.body.id}/document`, { headers: { ...H, Authorization: 'Bearer ' + tA } });
    const buf = Buffer.from(await doc.arrayBuffer());
    ok('The certificate downloads as a PDF', doc.status === 200 && /pdf/.test(doc.headers.get('content-type') || '') && buf.slice(0, 4).toString() === '%PDF', `${doc.status} ${doc.headers.get('content-type')}`);
    ok('…and only for the resident who ordered it', (await api('GET', `/api/portal/property-info/certificates/${o1.body.id}/document`, null, tB)).status === 403);
    const reg = (await G('/api/certificates/register')).body;
    ok('The certificate is in the council\'s register with the order as its reference', reg.some((c) => c.certificateNumber === mo.certificateNumber && c.applicantReference === o1.body.orderNumber));
    const o2 = await RA('POST', '/api/portal/property-info/certificates', { kind: 'certificate', propertyId: propA, typeCode: 'S735A' });
    ok('An outstanding notices certificate is ordered', o2.status < 300 && o2.body.status === 'awaiting_payment', msgOf(o2));
    ok('Staff cannot issue it before it is paid', (await P(`/api/certificate-orders/${o2.body.id}/issue`, {})).status === 400);
    await pay(o2.body.invoiceNumber);
    const ready = (await G('/api/certificate-orders?status=ready')).body;
    ok('Once paid it waits for an officer rather than issuing itself', ready.some((o) => o.id === o2.body.id));
    const iss = await P(`/api/certificate-orders/${o2.body.id}/issue`, {});
    ok('An officer issues it from the order', iss.status < 300 && iss.body.status === 'issued' && !!iss.body.certificateNumber, msgOf(iss));
    ok('…once only', (await P(`/api/certificate-orders/${o2.body.id}/issue`, {})).status === 400);
    const o3 = await RA('POST', '/api/portal/property-info/certificates', { kind: 'certificate', propertyId: propA, typeCode: 'S603' });
    ok('Somebody else cannot cancel a resident\'s order', (await RB('POST', `/api/portal/property-info/certificates/${o3.body.id}/cancel`, {})).status === 403);
    ok('The resident cancels an order before paying it', (await RA('POST', `/api/portal/property-info/certificates/${o3.body.id}/cancel`, {})).body?.status === 'cancelled');
    ok('A resident cannot cancel a paid order in the app', (await RA('POST', `/api/portal/property-info/certificates/${o2.body.id}/cancel`, {})).status === 400);

    /* ===================================================================== */
    section('2. Map and aerial photo extracts');
    ok('Not offered until the council confirms the fee', (await RA('POST', '/api/portal/property-info/certificates', { kind: 'map_extract', propertyId: propA, extractDetail: 'Aerial photo of the lot, 2020, A4' })).status === 400);
    await PUT('/api/certificate-orders/rules/map_extract_fee', { amount: 45 }); await P('/api/certificate-orders/rules/map_extract_fee/confirm', {});
    ok('Changing a confirmed fee clears its confirmation', (await PUT('/api/certificate-orders/rules/map_extract_fee', { amount: 50 })).body.find((r) => r.code === 'map_extract_fee').confirmed === false);
    await PUT('/api/certificate-orders/rules/map_extract_fee', { amount: 45 }); await P('/api/certificate-orders/rules/map_extract_fee/confirm', {});
    ok('The resident is offered the extract with its fee', (await RA('GET', '/api/portal/property-info/certificates')).body.mapExtract?.fee === 45);
    ok('They say what it should show', (await RA('POST', '/api/portal/property-info/certificates', { kind: 'map_extract', propertyId: propA, extractDetail: 'map' })).status === 400);
    const m1 = await RA('POST', '/api/portal/property-info/certificates', { kind: 'map_extract', propertyId: propA, extractDetail: 'Aerial photo of the lot, 2020, A4' });
    ok('A map extract is ordered and invoiced', m1.status < 300 && m1.body.fee === 45 && !!m1.body.invoiceNumber, msgOf(m1));
    await pay(m1.body.invoiceNumber);
    await G('/api/certificate-orders');
    ok('A map extract is sent, not issued', (await P(`/api/certificate-orders/${m1.body.id}/issue`, {})).status === 400 && (await P(`/api/certificate-orders/${m1.body.id}/sent`, {})).status === 400);
    const sent = await P(`/api/certificate-orders/${m1.body.id}/sent`, { note: 'Emailed to the address on the account.' });
    ok('…and recorded as sent with how', sent.body?.status === 'sent');
    ok('The resident sees it was sent', (await RA('GET', '/api/portal/property-info/certificates')).body.orders.find((o) => o.id === m1.body.id).statusNote === 'Emailed to the address on the account.');

    /* ===================================================================== */
    section('3. Information access (GIPA)');
    let gi = (await RA('GET', '/api/portal/information-access')).body;
    ok('An informal request is always open; a formal one waits for the council\'s fee and period', gi.formalOpen === false && Array.isArray(gi.applications));
    ok('A formal application is refused until then', (await RA('POST', '/api/portal/information-access', { kind: 'formal', informationSought: 'All correspondence about the drainage easement at my property since 2020.' })).status === 400);
    ok('The request has to say what is sought', (await RA('POST', '/api/portal/information-access', { kind: 'informal', informationSought: 'Stuff' })).status === 400);
    const g1 = await RA('POST', '/api/portal/information-access', { kind: 'informal', informationSought: 'The approved plans for the fence on the common boundary of my property.', aboutSelf: false });
    ok('An informal request is lodged in the app with no statutory date and no fee', g1.status < 300 && /^GIPA\d+$/.test(g1.body.applicationNumber) && g1.body.dueBy === null && !g1.body.invoiceNumber, msgOf(g1));
    ok('A period is whole working days', (await PUT('/api/certificate-orders/rules/gipa_formal_days', { amount: 1.5 })).status === 400);
    for (const [k, a] of [['gipa_formal_fee', 30], ['gipa_formal_days', 20], ['gipa_review_fee', 40], ['gipa_review_days', 15], ['gipa_review_lodge_days', 20], ['gipa_hourly_charge', 30]]) { await PUT(`/api/certificate-orders/rules/${k}`, { amount: a }); await P(`/api/certificate-orders/rules/${k}/confirm`, {}); }
    gi = (await RA('GET', '/api/portal/information-access')).body;
    ok('Then a formal application is offered with its fee and period', gi.formalOpen === true && gi.formalFee === 30 && gi.formalDays === 20);
    const g2 = await RA('POST', '/api/portal/information-access', { kind: 'formal', informationSought: 'All correspondence about the drainage easement at my property since 2020.' });
    const expected = (await one(`SELECT property.add_business_days(current_date, 20, property.council_state_code())::text AS d`)).d;
    ok('A formal application is due 20 working days later on the council\'s holiday calendar, and invoiced', g2.status < 300 && g2.body.dueBy === expected && !!g2.body.invoiceNumber, `${g2.body?.dueBy} vs ${expected}`);
    ok('Nobody else can see, withdraw or review it', !(await RB('GET', '/api/portal/information-access')).body.applications.some((a) => a.id === g2.body.id) && (await RB('POST', `/api/portal/information-access/${g2.body.id}/withdraw`, {})).status === 403);
    const list = (await G('/api/gipa?status=open')).body;
    ok('Staff see open applications ordered by due date', list.some((a) => a.id === g2.body.id) && list.some((a) => a.id === g1.body.id));
    ok('An informal request has no due date to extend', (await P(`/api/gipa/${g1.body.id}/extend`, { extendedTo: plusDays(40), reason: 'Consulting' })).status === 400);
    ok('An extension needs a later date and a reason', (await P(`/api/gipa/${g2.body.id}/extend`, { extendedTo: plusDays(1), reason: 'x' })).status === 400 && (await P(`/api/gipa/${g2.body.id}/extend`, { extendedTo: plusDaysFrom(expected, 14) })).status === 400);
    const ext = await P(`/api/gipa/${g2.body.id}/extend`, { extendedTo: plusDaysFrom(expected, 14), reason: 'Third parties named in the correspondence are being consulted.' });
    ok('Staff extend it with the reason, and the new date is what is due', ext.body?.dueBy === plusDaysFrom(expected, 14) && ext.body?.dueOn === expected, JSON.stringify(ext.body || {}).slice(0, 200));
    ok('A decision carries reasons', (await P(`/api/gipa/${g2.body.id}/decide`, { decision: 'released_part' })).status === 400);
    const dec = await P(`/api/gipa/${g2.body.id}/decide`, { decision: 'released_part', decisionNote: 'Released in part; personal information of third parties removed.', processingHours: 3, disclosureLog: true });
    ok('Staff decide it, with the processing charge worked out from the hours', dec.body?.status === 'decided' && dec.body?.processingCharge === 90, msgOf(dec));
    const informal = await P(`/api/gipa/${g1.body.id}/decide`, { decision: 'released_full', decisionNote: 'The plans are attached to the email sent today.', disclosureLog: true });
    ok('An informal request is decided and never goes on the disclosure log', informal.body?.status === 'decided' && informal.body?.disclosureLog === false);
    const log = (await G('/api/gipa/disclosure-log')).body;
    ok('The disclosure log lists the formal decision and names nobody', log.length === 1 && log[0].applicationNumber === g2.body.applicationNumber && !JSON.stringify(log).includes(pr.customer_id) && !('applicantName' in log[0]));
    gi = (await RA('GET', '/api/portal/information-access')).body;
    const mine2 = gi.applications.find((a) => a.id === g2.body.id);
    ok('The resident sees the decision and is offered an internal review with the working days left', mine2.status === 'decided' && mine2.canReview === true && mine2.reviewDaysLeft === 20 && !('decidedBy' in mine2), JSON.stringify(mine2).slice(0, 240));
    ok('An informal request has no internal review', gi.applications.find((a) => a.id === g1.body.id).canReview === false);
    ok('Somebody else cannot ask for the review', (await RB('POST', `/api/portal/information-access/${g2.body.id}/review`, { grounds: 'Somebody else trying to review this decision for no reason.' })).status === 403);
    const rv = await RA('POST', `/api/portal/information-access/${g2.body.id}/review`, { grounds: 'The third party names could have been redacted and the rest released in full.' });
    ok('The resident asks for an internal review, due in the review period and invoiced', rv.status < 300 && !!rv.body.dueBy && !!rv.body.invoiceNumber, msgOf(rv));
    ok('…once', (await RA('POST', `/api/portal/information-access/${g2.body.id}/review`, { grounds: 'A second review of the same decision while one is open.' })).status === 400);
    const same = await P(`/api/gipa/${rv.body.id}/decide`, { decision: 'upheld', decisionNote: 'Upheld.' });
    ok('The officer who decided the application cannot decide its review', same.status === 403, msgOf(same));
    await tdb.query(`UPDATE property.gipa_application SET decided_by=NULL WHERE id=$1`, [g2.body.id]);
    ok('A review is upheld, varied or overturned', (await P(`/api/gipa/${rv.body.id}/decide`, { decision: 'released_full', decisionNote: 'x' })).status === 400);
    ok('Another officer decides the review', (await P(`/api/gipa/${rv.body.id}/decide`, { decision: 'varied', decisionNote: 'Varied: the remaining pages are released with names redacted.' })).body?.status === 'decided');
    const g3 = await RA('POST', '/api/portal/information-access', { kind: 'informal', informationSought: 'The tree management plan for the park near my street.' });
    ok('The resident withdraws an open request', (await RA('POST', `/api/portal/information-access/${g3.body.id}/withdraw`, {})).body?.status === 'withdrawn');
    const g4 = await P('/api/gipa', { kind: 'formal', applicantName: 'A person who wrote in', informationSought: 'Contracts for the pool refurbishment let in 2025.' });
    ok('Staff record an application that came in on paper or by email', g4.status < 300 && !!g4.body.dueBy && !g4.body.invoiceNumber, msgOf(g4));
    ok('…and record it as invalid with what to do', (await P(`/api/gipa/${g4.body.id}/invalid`, { note: 'Please pay the application fee so the application is valid.' })).body?.status === 'invalid');

    /* ===================================================================== */
    section('4. Street numbering');
    let nb = (await RA('GET', '/api/portal/property-info/numbering')).body;
    ok('Not offered until the council confirms the fee', nb.open === false && (await RA('POST', '/api/portal/property-info/numbering', { kind: 'change_number', propertyId: propA, reason: 'The house faces the side street now.' })).status === 400);
    await PUT('/api/certificate-orders/rules/numbering_fee', { amount: 0 }); await P('/api/certificate-orders/rules/numbering_fee/confirm', {});
    nb = (await RA('GET', '/api/portal/property-info/numbering')).body;
    ok('Then it is offered (here with no fee)', nb.open === true && nb.fee === 0 && nb.properties.some((p) => p.id === propA));
    ok('New dwellings need the consent number and how many', (await RA('POST', '/api/portal/property-info/numbering', { kind: 'new_dwellings', propertyId: propA, reason: 'Two townhouses at the rear.' })).status === 400);
    ok('Only for the resident\'s own property', (await RB('POST', '/api/portal/property-info/numbering', { kind: 'change_number', propertyId: propA, reason: 'Not my property at all.' })).status === 403);
    const n1 = await RA('POST', '/api/portal/property-info/numbering', { kind: 'new_dwellings', propertyId: propA, consentNumber: 'DA2026/0123', dwellings: 2, proposed: '1/12 and 2/12', reason: 'Two townhouses at the rear of the lot.' });
    ok('The resident asks for numbers for new dwellings', n1.status < 300 && /^AN\d+$/.test(n1.body.requestNumber) && !n1.body.invoiceNumber, msgOf(n1));
    ok('Somebody else cannot withdraw it', (await RB('POST', `/api/portal/property-info/numbering/${n1.body.id}/withdraw`, {})).status === 403);
    ok('An allocation is stated', (await P(`/api/address-requests/${n1.body.id}/allocate`, {})).status === 400);
    ok('Staff allocate the numbers', (await P(`/api/address-requests/${n1.body.id}/allocate`, { allocated: '1/12 and 2/12 Example Street', note: 'Display the numbers at the front.' })).body?.status === 'allocated');
    ok('The resident sees what was allocated', (await RA('GET', '/api/portal/property-info/numbering')).body.requests.find((r) => r.id === n1.body.id).allocated === '1/12 and 2/12 Example Street');
    const n2 = await RA('POST', '/api/portal/property-info/numbering', { kind: 'change_address', propertyId: propA, reason: 'The lot now fronts the new road.' });
    ok('A refusal carries reasons', (await P(`/api/address-requests/${n2.body.id}/refuse`, {})).status === 400 && (await P(`/api/address-requests/${n2.body.id}/refuse`, { note: 'The main entrance still faces the existing street.' })).body?.status === 'refused');
    ok('The resident was told each outcome in the app', Number((await one(`SELECT count(*) AS n FROM property.notification_message WHERE customer_id=$1 AND link_screen IN ('PropertyInfo','AddressRequests','InfoAccess')`, [cA])).n) >= 3);
    const dash = (await G('/api/certificate-orders/dashboard')).body;
    ok('The dashboard counts what is waiting', typeof dash.gipaOpen === 'number' && typeof dash.addressWaiting === 'number');

    /* ===================================================================== */
    section('4b. The staff side of each, end to end');
    ok('Staff read the fees and periods', (await G('/api/certificate-orders/rules')).body.length === 8);
    ok('Staff open an order', (await G(`/api/certificate-orders/${o2.body.id}`)).body?.orderNumber === o2.body.orderNumber);
    const so = await P('/api/certificate-orders', { kind: 'certificate', propertyId: otherProp, typeCode: 'S10_7_2', applicantName: 'A conveyancer at the counter' });
    ok('Staff place an order for somebody at the counter, ready straight away with no invoice', so.status < 300 && so.body.status === 'ready' && !so.body.invoiceNumber, msgOf(so));
    ok('Staff cancel an order only with a reason', (await P(`/api/certificate-orders/${so.body.id}/cancel`, {})).status === 400 && (await P(`/api/certificate-orders/${so.body.id}/cancel`, { note: 'Ordered in error.' })).body?.status === 'cancelled');
    ok('Staff open an access application', (await G(`/api/gipa/${g2.body.id}`)).body?.applicationNumber === g2.body.applicationNumber);
    const g5 = await P('/api/gipa', { kind: 'formal', applicantName: 'Another person', informationSought: 'The heritage assessment for the old school building.' });
    ok('Staff record consultation with third parties', (await P(`/api/gipa/${g5.body.id}/consult`, {})).body?.status === 'consulting');
    const d5 = await P(`/api/gipa/${g5.body.id}/decide`, { decision: 'refused', decisionNote: 'Refused: the assessment is subject to legal professional privilege.', processingHours: 1, waiveCharge: true });
    ok('A processing charge can be waived', d5.body?.status === 'decided' && d5.body?.processingCharge === 0, msgOf(d5));
    await tdb.query(`UPDATE property.gipa_application SET decided_by=NULL WHERE id=$1`, [g5.body.id]);
    const r5 = await P(`/api/gipa/${g5.body.id}/review`, { grounds: 'The privilege was waived when the assessment was quoted in a report to council.' });
    ok('Staff record an internal review asked for by letter', r5.status < 300 && r5.body.kind === 'internal_review' && r5.body.reviewOfNumber === g5.body.applicationNumber, msgOf(r5));
    ok('Staff withdraw an application at the applicant\'s request', (await P(`/api/gipa/${r5.body.id}/withdraw`, {})).body?.status === 'withdrawn');
    const sn = await P('/api/address-requests', { kind: 'change_number', propertyId: otherProp, applicantName: 'An owner who rang', reason: 'The number on the letterbox does not match the register.' });
    ok('Staff record a street numbering request', sn.status < 300 && /^AN\d+$/.test(sn.body.requestNumber), msgOf(sn));
    ok('Staff list and open street numbering requests', (await G('/api/address-requests')).body.some((r) => r.id === sn.body.id) && (await G(`/api/address-requests/${sn.body.id}`)).body?.applicantName === 'An owner who rang');
    ok('Staff withdraw one at the applicant\'s request', (await P(`/api/address-requests/${sn.body.id}/withdraw`, {})).body?.status === 'withdrawn');

    /* ===================================================================== */
    section('5. The menu, permissions, erasure, security, the stamp and the wording');
    const ctl = read(path.join(API, 'property-info', 'property-info.controller.ts'));
    ok('Each lives under its existing module: certificates and streets under property, information access under privacy', /@Controller\('api\/certificate-orders'\)\n@PermModule\('property'\)/.test(ctl) && /@Controller\('api\/address-requests'\)\n@PermModule\('property'\)/.test(ctl) && /@Controller\('api\/gipa'\)\n@PermModule\('privacy'\)/.test(ctl));
    ok('Deciding an access application needs privacy.assess; the fees and periods need configuration', /@RequirePermission\('privacy\.assess'\) @Post\(':id\/decide'\)/.test(ctl) && /@RequirePermission\('admin\.config'\) @Put\('rules\/:code'\)/.test(ctl));
    const cw = read(path.join(WEB, 'CertificatesWorkspace.tsx')), pw = read(path.join(WEB, 'PrivacyWorkspace.tsx')), appx = read(path.join(WEB, 'App.tsx'));
    ok('No new menu heading: Certificate Orders under Certificates, Street Numbering Requests under Streets, Information Access under Privacy', /label: 'Certificate Orders'/.test(cw) && /'gipa', 'Information Access \(GIPA\)'/.test(pw) && /key: 'addressing', label: 'Street Address Requests'/.test(appx));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['certificates:orders', 'addressing'].every((k) => menuRows.some((r) => r.key === k)));
    const cat = read(path.join(API, 'config', 'modules.catalogue.ts'));
    ok('No new resident module: certificates and numbering sit in My Properties, information access in My Account', !/key: 'property_info'/.test(cat) && /navigate\('PropertyInfo'\)/.test(read(path.join(MOB, 'screens', 'PropertiesScreen.tsx'))) && /navigate\('InfoAccess'\)/.test(read(path.join(MOB, 'screens', 'AccountScreen.tsx'))));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies the orders, applications and requests', ['certificate_order', 'gipa_application', 'address_request'].every((t2) => new RegExp(`entity: 'property\\.${t2}'`).test(erasure)));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident routes', /p: '\/api\/portal\/property-info\/certificates\/:id\/document', how: 'idor'/.test(sec) && /p: '\/api\/portal\/information-access\/:id\/review', how: 'idor'/.test(sec) && /p: '\/api\/portal\/property-info\/numbering\/:id\/withdraw', how: 'idor'/.test(sec));
    ok('The two resident app folders are identical for the new screens', ['PropertyInfoScreen.tsx', 'AddressRequestsScreen.tsx', 'InfoAccessScreen.tsx'].every((f) => read(path.join(MOB, 'screens', f)) === read(path.join(MOB2, 'screens', f))));
    const cov = read(path.join(ROOT, 'docs', 'lgerp-resident-forms-coverage.md'));
    ok('The forms coverage record marks the 21b items done', /s603[^\n]*Done \(21b\)/i.test(cov) && /GIPA[^\n]*Done \(21b\)/.test(cov) && /numbering[^\n]*Done \(21b\)/i.test(cov));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-21b', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('certificates, information and numbering: build crm-2026-11-21b'));
    const words = [read(path.join(WEB, 'PropertyInfo.tsx')), ...['PropertyInfoScreen.tsx', 'AddressRequestsScreen.tsx', 'InfoAccessScreen.tsx'].map((f) => read(path.join(MOB, 'screens', f))), read(path.join(API, 'property-info', 'property-info.service.ts')), read(path.join(__dirname, 'migrations', '0484_certificates_gipa_addressing_21b.sql')), cov, wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
