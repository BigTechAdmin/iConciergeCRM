#!/usr/bin/env node
/* =============================================================================
 * Build 47: customer app testing, 26 November 2026.
 *
 * A throwaway database and the API started on it. Email stays off, so every
 * send is logged as off and nothing leaves the building.
 *
 * =========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr47';
const PORT = 5577;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr47-keyring-${process.pid}.json`);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const buf = Buffer.from(await r.arrayBuffer()); const t = buf.toString('utf8'); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, buf, type: r.headers.get('content-type') || '' };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  if (!process.env.MLR47_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}


/* ---- 1. THE SOURCE -------------------------------------------------------- */
section('1. The source');
{
  const mig = read('db/migrations/0509_customer_app_testing_47.sql').replace(/--[^\n]*/g, '');
  ok('The migration only renames a lookup value', !/\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(mig) && /Select all/.test(mig));
  const sr = read('apps/mobile/src/screens/NewServiceRequestScreen.tsx');
  ok('The service request address is chosen from the council\'s property register as it is typed', /portal\.addressSearch\(q\)/.test(sr) && /Choose the address:/.test(sr));
  ok('A draft can be deleted from the edit screen', /Delete this draft/.test(sr) && /portal\.deleteServiceRequest\(draftId\)/.test(sr));
  const nv = read('apps/mobile/src/screens/NewVenueBookingScreen.tsx');
  ok('The booking no longer asks whether the application fee was already paid', !/Have you already paid the application fee\?/.test(nv));
  ok('Every booking step says the same fees, with the bond apart', /Fees to pay/.test(nv) && !/>Total fee<\/Text><Text style=\{\[styles\.estVal/.test(nv));
  ok('Each date in a series shows the same fee, with the one-off fees said once', /o\.dateFee \?\? o\.total/.test(nv) && /oneOffFees/.test(read('apps/mobile/src/screens/VenueBookingDetailScreen.tsx')));
  const cal = read('apps/mobile/src/components/Calendar.tsx');
  ok('A typed date with the slash typed after the one put in for you is read', /replace\(\/\\\/\{2,\}\/g, '\/'\)/.test(cal));
  ok('A waste booking\'s "where will the items be placed" question is not the item list', /where\|placed\?\|placement/.test(read('apps/mobile/src/screens/NewWasteBookingScreen.tsx')));
  ok('One invoice can be paid on its own', /Pay this invoice/.test(read('apps/mobile/src/screens/MyInvoicesScreen.tsx')) && /invoiceId/.test(read('apps/mobile/src/screens/PayMyAccountScreen.tsx')));
  ok('Staff see how many people reported an issue', /Reported by \$\{Number\(r\.additionalReports\) \+ 1\} people/.test(read('apps/web/src/ServiceRequestsWorkspace.tsx')));
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema or sample data failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE },
      stdio: process.env.MLR47_LOG ? ['ignore', fs.openSync(process.env.MLR47_LOG, 'w'), fs.openSync(process.env.MLR47_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  const row = async (q, p = []) => (await tdb.query(q, p)).rows[0];
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const custs = (await tdb.query(`SELECT DISTINCT ON (c.id) c.id, c.email FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id
      WHERE r.is_current AND c.is_active AND c.email IS NOT NULL ORDER BY c.id LIMIT 2`)).rows;
    const tok = [];
    for (const c of custs) {
      await tdb.query(`DELETE FROM property.portal_account WHERE lower(email)=lower($1)`, [c.email]);
      await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('Resident!1', gen_salt('bf',10)), true, now())`, [c.id, c.email]);
      tok.push((await api('POST', '/api/portal/login', { email: c.email, password: 'Resident!1' })).body?.token);
    }
    ok('Staff and two residents sign in', !!gloria && tok.every(Boolean));
    const [A, B] = tok;

    section('2. The concierge and a missed bin');
    let r = await api('POST', '/api/portal/assistant', { message: 'my red bin was not collected last week' }, A);
    ok('Told a bin was not collected, the concierge offers to report a missed collection', r.status < 300 && r.body.intent === 'request_confirm' && /missed/i.test(r.body.reply) && r.body.awaiting === 'confirm_request', JSON.stringify(r.body).slice(0, 300));
    r = await api('POST', '/api/portal/assistant', { conversationId: r.body.conversationId, message: 'yes' }, A);
    ok('…and lodges it when the resident says yes', r.status < 300 && r.body.intent === 'request_lodged' && !!r.body.request?.reference, JSON.stringify(r.body).slice(0, 300));
    r = await api('POST', '/api/portal/assistant', { message: 'when is my bin collected?' }, A);
    ok('A question about bin days still answers with the dates', r.status < 300 && r.body.intent !== 'request_confirm');

    section('3. Venues');
    const lk = (await api('GET', '/api/portal/venue-lookups', null, A)).body;
    ok('The venue lists offer "Select all"', (lk.venueTypes || []).includes('Select all') && !(lk.venueTypes || []).includes('Show all'));
    const all = (await api('GET', '/api/portal/venues', null, A)).body || [];
    const sel = (await api('GET', '/api/portal/venues?venueType=Select%20all&eventType=Select%20all&facilityType=Select%20all', null, A)).body || [];
    ok('…which filters nothing out', all.length >= 1 && sel.length === all.length);
    const v = all[0];
    await tdb.query(`UPDATE property.venue SET application_fee=50 WHERE id=$1`, [v.id]);
    const day = new Date(Date.now() + 40 * 86400000); day.setUTCHours(23, 0, 0, 0);
    const q = (await api('POST', '/api/portal/venue-costs', { venueId: v.id, rateBasis: 'hourly', startAt: day.toISOString(), endAt: new Date(day.getTime() + 2 * 3600000).toISOString(), recurrence: { frequency: 'weekly', interval: 1, count: 3 } }, A)).body;
    const fees = (q.occurrences || []).filter((o) => o.available).map((o) => o.dateFee);
    ok('Every date in a series is quoted the same fee', fees.length === 3 && fees.every((f) => f === fees[0]), JSON.stringify(q.occurrences));
    ok('…with the one-off fees said once, and the dates and one-off fees adding up to the fees to pay', q.oneOffFees >= 50 && Math.abs(fees.reduce((t, f) => t + f, 0) + q.oneOffFees - q.total) < 0.02, JSON.stringify({ total: q.total, oneOff: q.oneOffFees }));

    section('4. Paying one invoice');
    let debtor = await row(`SELECT d.id FROM property.ar_debtor d WHERE d.customer_id=$1`, [custs[0].id]);
    if (!debtor) debtor = { id: (await api('POST', '/api/ar/debtors', { name: 'Resident hirer', email: custs[0].email, categoryCode: 'HIRE', termsDays: 14, customerId: custs[0].id }, gloria)).body?.id };
    for (const amt of [120, 80]) await api('POST', '/api/ar/invoices', { debtorId: debtor.id, invoiceDate: new Date().toISOString().slice(0, 10), description: 'Hall hire', lines: [{ description: 'Hall', quantity: 1, unitPrice: amt, taxable: false }] }, gloria);
    let invs = [];
    if (debtor) invs = (await tdb.query(`SELECT id, invoice_number, balance FROM property.ar_invoice WHERE debtor_id=$1 AND balance>0.005 AND status<>'cancelled' ORDER BY due_date`, [debtor.id])).rows;
    if (debtor && invs.length >= 1) {
      const target = invs[invs.length - 1];
      const before = await val(`SELECT sum(balance) FROM property.ar_invoice WHERE debtor_id=$1 AND status<>'cancelled'`, [debtor.id]);
      r = await api('POST', `/api/portal/invoices/accounts/${debtor.id}/pay`, { invoiceId: target.id, cardNumber: '4111111111111111', expiryMonth: '12', expiryYear: '30', cvn: '123' }, A);
      ok('A resident pays one invoice on its own', r.status < 300 && Math.abs(Number(r.body.amount) - Number(target.balance)) < 0.01, JSON.stringify(r.body).slice(0, 200));
      ok('…and it is that invoice that is paid', Number(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [target.id])) < 0.005 && Math.abs(Number(before) - Number(target.balance) - Number(await val(`SELECT sum(balance) FROM property.ar_invoice WHERE debtor_id=$1 AND status<>'cancelled'`, [debtor.id]))) < 0.01);
      r = await api('POST', `/api/portal/invoices/accounts/${debtor.id}/pay`, { invoiceId: '00000000-0000-0000-0000-000000000000', cardNumber: '4111111111111111', expiryMonth: '12', expiryYear: '30', cvn: '123' }, A);
      ok('…and an invoice not open on the account cannot be named', r.status === 404 || r.status === 400);
    } else ok('A resident with an open invoice is found', false, 'no debtor with an open invoice in the sample data');

    section('5. Duplicate reports');
    const type = await row(`SELECT t.id FROM property.sr_request_type t WHERE t.is_active AND COALESCE(t.kind,'service')='service' AND COALESCE(t.is_public,true) AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) ORDER BY t.name LIMIT 1`);
    const prop = await row(`SELECT p.id FROM property.property_role r JOIN property.property p ON p.id=r.property_id WHERE r.customer_id=$1 AND r.is_current LIMIT 1`, [custs[0].id]);
    r = await api('POST', '/api/portal/service-requests', { typeId: type.id, description: 'Pothole outside the house', propertyId: prop?.id, locationKind: 'property' }, A);
    const srId = r.body?.id;
    ok('A resident reports an issue', r.status < 300 && !!srId, JSON.stringify(r.body).slice(0, 200));
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'tenant',true)`, [prop.id, custs[1].id]);
    const dup = (await api('POST', '/api/portal/service-requests/check-duplicates', { typeId: type.id, propertyId: prop.id }, B)).body;
    ok('The second resident is warned the issue is already reported, without the first reporter\'s name or address', (dup.matches || []).some((m) => m.id === srId && !m.location && !m.customerName && !m.reporterName), JSON.stringify(dup).slice(0, 300));
    r = await api('POST', `/api/portal/service-requests/${srId}/corroborate`, { typeId: type.id, propertyId: prop.id }, B);
    ok('A second resident links their report to it', r.status < 300, JSON.stringify(r.body).slice(0, 200));
    const det = (await api('GET', `/api/sr/requests/${srId}`, null, gloria)).body;
    ok('Staff see that two people reported it', det.additionalReports === 1);
    r = await api('POST', `/api/sr/requests/${srId}/finalise`, { comment: 'The road has been repaired.', commentPublic: true }, gloria);
    ok('Staff finalise the one request', r.status < 300, JSON.stringify(r.body).slice(0, 200));
    await sleep(1000);
    const told = Number(await val(`SELECT count(*) FROM property.notification_message n WHERE n.customer_id=$1 AND n.source_record_id=$2`, [custs[1].id, srId]));
    ok('…and the resident who linked their report is told with everyone else', told >= 1);
    const note = await row(`SELECT title, body FROM property.notification_message WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 1`, [custs[1].id]);
    ok('…in words that name nobody else', note && !String(note.body).includes(String((await row(`SELECT first_name FROM property.customer WHERE id=$1`, [custs[0].id]))?.first_name || '@@')));
    r = await api('POST', '/api/portal/service-requests', { typeId: type.id, description: 'A draft to throw away', propertyId: prop?.id, locationKind: 'property', isDraft: true }, A);
    const dr = r.body?.id;
    ok('A draft can be deleted by the resident', !!dr && (await api('DELETE', `/api/portal/service-requests/${dr}`, null, A)).status < 300 && !(await row(`SELECT id FROM property.service_request WHERE id=$1 AND deleted_at IS NULL`, [dr])));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  console.log(`\nBuild 47: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
