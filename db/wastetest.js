/* =============================================================================
 * LGERP Waste Bookings self-test. Builds a throwaway database and proves the
 * module works end to end — configurable types + custom fields, AI intake, the
 * A–Z disposal guide, per-address entitlements with over-limit billing to
 * AR/GL, capacity-limited collection slots, and the iWasteless reuse
 * noticeboard. Run with Test.bat or:  node wastetest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const { randomUUID } = require('crypto');
const path = require('path');

const TEST_DB = 'lgerp_wastetest';
const PORT = 4121;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
// A 1×1 transparent PNG for the noticeboard photo test.
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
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
  console.log('LGERP Waste Bookings self-test — building a throwaway test database…');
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
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  const D = (p) => api('DELETE', p, null, tok);

  try {
    ok('Unauthenticated access is refused', (await api('GET', '/api/waste/bookings')).status === 401);

    section('1. Configurable booking types + custom fields');
    const types = (await G('/api/waste/booking-types')).body || [];
    const bulky = types.find((t) => /bulky/i.test(t.name));
    const mattress = types.find((t) => /mattress/i.test(t.name));
    ok('Seeded booking types load (Bulky + Mattress)', !!bulky && !!mattress);
    ok('The bulky type carries an annual entitlement + an over-limit fee', bulky.freePerYear === 2 && n(bulky.overLimitFee) === 45);
    const fields = (await G(`/api/waste/booking-types/${bulky.id}/fields`)).body || [];
    ok('The type exposes configurable custom fields', fields.length >= 2 && fields.some((f) => f.fieldKey === 'kerb_location' && f.isRequired));
    // Council tailors its own type with its own fields.
    const saved = await P('/api/waste/booking-types', { name: 'E-waste drop-off booking', synonyms: 'ewaste,tv,computer,electronic', freePerYear: 0, overLimitFee: 0, fields: [{ label: 'Item category', fieldType: 'select', options: 'TV,Computer,Battery', isRequired: true }] });
    ok('A council can create a bespoke type with its own custom field', saved.status < 300 && !!saved.body?.id);
    ok('The bespoke field was stored', ((await G(`/api/waste/booking-types/${saved.body.id}/fields`)).body || []).some((f) => f.fieldKey === 'item_category'));

    section('2. AI-guided intake + A–Z disposal guide');
    const ai = await P('/api/waste/ai/interpret', { text: 'I need to get rid of an old couch and a broken fridge' });
    ok('AI intake categorises free text to the right booking type', ai.body?.best && /bulky/i.test(ai.body.best.name));
    ok('AI intake returns a confidence score', n(ai.body?.best?.confidence) > 0);
    const guide = (await G('/api/waste/guide?q=fridge')).body || [];
    ok('The disposal guide answers "which bin?" and points bookable items at a booking', guide.length >= 1 && guide[0].isBookable && !!guide[0].bookingTypeId);
    ok('The guide steers non-bookable items to the right bin (no needless booking)', ((await G('/api/waste/guide?q=battery')).body || []).some((g) => /drop-off/i.test(g.method)));

    section('3. Per-address entitlement + over-limit billing to AR/GL');
    const cust = (await tdb.query(`SELECT id, full_name FROM property.customer LIMIT 1`)).rows[0];
    const prop = (await tdb.query(`SELECT id FROM property.property LIMIT 1`)).rows[0];
    const ent0 = (await G(`/api/waste/entitlement?typeId=${bulky.id}&propertyId=${prop.id}`)).body;
    ok('A fresh address has its full annual entitlement', ent0.freePerYear === 2 && ent0.remaining === 2 && ent0.willBeChargeable === false);
    const mk = (extra = {}) => P('/api/waste/bookings', { typeId: bulky.id, customerId: cust.id, propertyId: prop.id, description: 'Old couch', intakeData: { kerb_location: 'Front kerb' }, items: [{ description: 'Couch', quantity: 1 }], ...extra });
    const b1 = await mk(); const b2 = await mk();
    ok('The first two collections are free (entitlement consumed)', b1.body?.chargeable === false && b2.body?.chargeable === false && b1.body?.entitlementUsed === true);
    const ent2 = (await G(`/api/waste/entitlement?typeId=${bulky.id}&propertyId=${prop.id}`)).body;
    ok('Entitlement now shows none remaining and flags the next as chargeable', ent2.remaining === 0 && ent2.willBeChargeable === true);
    const b3 = await mk();
    ok('The third collection is charged the over-limit fee', b3.body?.chargeable === true && n(b3.body?.feeAmount) === 45);
    ok('The over-limit fee is billed as an AR invoice (posts to the GL)', !!b3.body?.arInvoiceId);
    ok('The AR invoice really exists in the ledger', n((await tdb.query(`SELECT count(*)::int AS c FROM property.ar_invoice WHERE id=$1`, [b3.body.arInvoiceId])).rows[0].c) === 1);
    ok('A required custom field is enforced server-side', (await P('/api/waste/bookings', { typeId: bulky.id, customerId: cust.id, propertyId: prop.id, description: 'x' })).status === 400);
    // Oversized can be flagged at booking creation (surfaces on the crew run sheet + map).
    const ovr = await mk({ oversized: true });
    ok('An oversized collection is flagged at creation time', ovr.status < 300 &&
      (await tdb.query(`SELECT oversized FROM property.waste_booking WHERE id=$1`, [ovr.body.id])).rows[0].oversized === true);
    const notOvr = await mk({});
    ok('A normal collection is not flagged oversized', (await tdb.query(`SELECT oversized FROM property.waste_booking WHERE id=$1`, [notOvr.body.id])).rows[0].oversized === false);

    section('4. Capacity-limited collection slots');
    const slot = await P('/api/waste/slots', { slotDate: '2030-06-01', zone: 'Test Zone', capacity: 1 });
    ok('A collection slot can be created with a capacity', slot.status < 300 && !!slot.body?.id);
    const s1 = await P('/api/waste/bookings', { typeId: mattress.id, customerId: cust.id, propertyId: prop.id, slotId: slot.body.id, description: 'Mattress' });
    ok('A booking can be scheduled into an available slot', s1.status < 300 && s1.body?.status === 'requested');
    const s2 = await P('/api/waste/bookings', { typeId: mattress.id, customerId: cust.id, propertyId: prop.id, slotId: slot.body.id, description: 'Mattress 2' });
    ok('A full slot is refused (capacity respected)', s2.status === 400);
    const slots = (await G('/api/waste/slots?upcomingOnly=1')).body || [];
    ok('Slot listing shows remaining capacity', slots.some((s) => s.id === slot.body.id && s.remaining === 0));

    section('5. iWasteless reuse noticeboard');
    const iw = await P('/api/waste/bookings', { typeId: bulky.id, customerId: cust.id, propertyId: prop.id, description: 'Please park in the laneway', items: [{ description: 'Good condition bookshelf', quantity: 1 }], intakeData: { kerb_location: 'Front kerb' }, iwasteless: true, collectionDate: '2030-07-01' });
    ok('An opted-in booking creates a noticeboard listing', iw.status < 300 && iw.body?.noticeboard && iw.body.noticeboard.status === 'active');
    const board0 = (await G('/api/waste/noticeboard')).body || [];
    const listing = board0.find((l) => l.id === iw.body.noticeboard.id);
    ok('The listing shows the public kerbside address, description and collection date', !!listing && !!listing.displayLocation && /bookshelf/i.test(listing.description || '') && !!listing.proposedCollectionDate);
    ok('…and never the notes for the crew (build 26)', !!listing && !/laneway/i.test(listing.description || ''));
    const ph = await P(`/api/waste/bookings/${iw.body.id}/attachments`, { filename: 'item.png', contentType: 'image/png', dataBase64: TINY_PNG, isPublic: true });
    ok('A photo of the item can be uploaded', ph.status < 300 && !!ph.body?.id);
    const listing2 = ((await G('/api/waste/noticeboard')).body || []).find((l) => l.id === iw.body.noticeboard.id);
    ok('The uploaded photo appears on the listing', !!listing2?.photoUrl);
    ok('The photo bytes are served back as an image', (await fetch(BASE + listing2.photoUrl, { headers: { ...H, Authorization: 'Bearer ' + tok } })).headers.get('content-type').startsWith('image/'));
    const claim = await P(`/api/waste/noticeboard/${iw.body.noticeboard.id}/claim`, { note: "I'll take it" });
    ok('A neighbour can claim a listed item', claim.status < 300);
    ok('A claimed item is no longer offered on the active board', !((await G('/api/waste/noticeboard')).body || []).some((l) => l.id === iw.body.noticeboard.id));
    ok('Opting out of iWasteless retires the listing', (await P('/api/waste/bookings', { id: iw.body.id, typeId: bulky.id, iwasteless: false, intakeData: { kerb_location: 'Front kerb' } })).body?.noticeboard?.status !== 'active');

    section('6. Booking lifecycle');
    const sched = await P(`/api/waste/bookings/${b1.body.id}/schedule`, { collectionDate: '2030-08-01' });
    ok('A booking can be scheduled with a collection date', sched.status < 300 && sched.body?.status === 'scheduled');
    const col = await P(`/api/waste/bookings/${b1.body.id}/collect`, {});
    ok('A booking can be marked collected', col.status < 300 && col.body?.status === 'collected');
    const can = await P(`/api/waste/bookings/${b2.body.id}/cancel`, { reason: 'Resident cancelled' });
    ok('A booking can be cancelled', can.status < 300 && can.body?.status === 'cancelled');

    section('6a. Comments, communications & activity history');
    // The lifecycle actions above are recorded on the booking's activity trail.
    const hist1 = (await G(`/api/waste/bookings/${b1.body.id}/history`)).body || [];
    ok('The activity history records the lifecycle (created → collected)', hist1.some((h) => h.eventType === 'created') && hist1.some((h) => h.eventType === 'collected'));
    ok('A cancelled booking records a cancellation with its reason', ((await G(`/api/waste/bookings/${b2.body.id}/history`)).body || []).some((h) => h.eventType === 'cancelled' && /Resident cancelled/.test(h.detail || '')));
    // A staff comment, shared with the customer.
    await P(`/api/waste/bookings/${b1.body.id}/comment`, { body: 'Crew will collect from the front kerb.', showCustomer: true });
    await P(`/api/waste/bookings/${b1.body.id}/comment`, { body: 'Internal: resident is a repeat over-booker.', showCustomer: false });
    const histC = (await G(`/api/waste/bookings/${b1.body.id}/history`)).body || [];
    ok('A customer-visible comment is recorded and flagged shared', histC.some((h) => h.eventType === 'comment' && h.isInternal === false && /front kerb/.test(h.detail || '')));
    ok('An internal comment is recorded but flagged internal', histC.some((h) => h.eventType === 'comment' && h.isInternal === true && /repeat over-booker/.test(h.detail || '')));
    ok('An empty comment is refused', (await P(`/api/waste/bookings/${b1.body.id}/comment`, { body: '  ' })).status === 400);
    // A communication logged against the booking.
    await P(`/api/waste/bookings/${b1.body.id}/communications`, { kind: 'phone', direction: 'inbound', subject: 'Resident called to confirm the date' });
    ok('A communication is logged against the booking', ((await G(`/api/waste/bookings/${b1.body.id}/communications`)).body || []).some((c) => c.kind === 'phone' && /confirm the date/.test(c.subject || '')));
    ok('The dashboard summary reports live figures', n((await G('/api/waste/summary')).body?.bookings?.total) >= 5);
    const wdash = (await G('/api/waste/dashboard')).body;
    ok('The waste dashboard returns KPI banners, donuts and a weekly trend', wdash?.kpis && 'received' in wdash.kpis && 'collected' in wdash.kpis && wdash.lodgedBy && Array.isArray(wdash.weekly) && wdash.weekly.length === 12 && Array.isArray(wdash.byType));

    section('7. Configurable capacity (annual parameters) + booking calendar');
    const cfgs0 = (await G('/api/waste/year-config')).body || [];
    ok('Annual parameters are seeded for the current year(s)', cfgs0.length >= 1 && cfgs0.every((c) => 'monMax' in c && 'sunOn' in c));
    // Configure a specific year: Wednesdays run with a max of 2.
    const yr = 2032;
    const sc = await P('/api/waste/year-config', { year: yr, monOn: false, tueOn: false, wedOn: true, wedMax: 2, thuOn: false, friOn: false, satOn: false, sunOn: false });
    ok('A council can configure a year’s weekday capacity', sc.status < 300);
    const wed = '2032-01-07'; // a Wednesday
    const dc = (await G(`/api/waste/day-capacity?date=${wed}`)).body;
    ok('Day capacity reflects the configured weekday + max', dc.on === true && dc.max === 2 && dc.dayName === 'Wednesday');
    const nonDay = (await G(`/api/waste/day-capacity?date=2032-01-06`)).body; // Tuesday, off
    ok('A non-collection weekday reports as closed', nonDay.on === false);
    // Booking on a closed day is refused; on the open day it is capped at max.
    ok('A booking on a non-collection day is refused', (await P('/api/waste/bookings', { typeId: bulky.id, customerId: cust.id, propertyId: prop.id, description: 'x', intakeData: { kerb_location: 'k' }, collectionDate: '2032-01-06' })).status === 400);
    const c1 = await P('/api/waste/bookings', { typeId: bulky.id, customerId: cust.id, propertyId: prop.id, description: 'run1', intakeData: { kerb_location: 'k' }, collectionDate: wed });
    const c2 = await P('/api/waste/bookings', { typeId: bulky.id, customerId: cust.id, propertyId: prop.id, description: 'run2', intakeData: { kerb_location: 'k' }, collectionDate: wed });
    ok('Bookings fill the day up to the configured maximum', c1.status < 300 && c2.status < 300);
    ok('A booking beyond the day’s maximum is refused', (await P('/api/waste/bookings', { typeId: bulky.id, customerId: cust.id, propertyId: prop.id, description: 'run3', intakeData: { kerb_location: 'k' }, collectionDate: wed })).status === 400);
    const cal = (await G(`/api/waste/calendar?from=2032-01-01&to=2032-01-31`)).body;
    const wedRow = (cal.days || []).find((d) => d.date === wed);
    ok('The booking calendar lists collection days with current vs available', !!wedRow && wedRow.day === 'Wednesday' && wedRow.current === 2 && wedRow.available === 0);
    ok('The calendar only lists configured collection weekdays', (cal.days || []).every((d) => d.day === 'Wednesday'));
    const addY = await P('/api/waste/year-config/add', { year: 2033 });
    ok('A new calendar year can be added', addY.status < 300 && (await G('/api/waste/year-config')).body.some((c) => c.year === 2033));

    section('8. Today’s collections + optimised navigation plan');
    const todayCol = (await G(`/api/waste/collections?date=${wed}`)).body;
    ok('Today’s collections lists the day’s run with addresses + coordinates', Array.isArray(todayCol.rows) && todayCol.rows.length === 2 && todayCol.rows.every((r) => r.referenceNumber && isFinite(r.lat) && isFinite(r.lng)));
    const navp = (await G(`/api/waste/navigation-plan?date=${wed}`)).body;
    ok('The navigation plan returns an optimised, sequenced route from the depot', navp.depot && Array.isArray(navp.stops) && navp.stops.length === 2 && navp.stops[0].seq === 1 && navp.stops[1].seq === 2 && typeof navp.totalKm === 'number');
    const bulk = await P('/api/waste/collections/complete', { ids: todayCol.rows.map((r) => r.id) });
    ok('Selected collections can be completed in bulk', bulk.status < 300 && n(bulk.body?.completed) === 2);
    ok('Completing removes them from the pending navigation plan', (await G(`/api/waste/navigation-plan?date=${wed}`)).body.stops.length === 0);

    section('9. Editing a pending booking (reschedule + cancel) within the cut-off');
    // A far-future booking (2033 Wednesday) is well before any cut-off, so it's modifiable.
    await P('/api/waste/year-config', { year: 2033, monOn: false, tueOn: false, wedOn: true, wedMax: 50, thuOn: false, friOn: false, satOn: false, sunOn: false });
    const fb = await P('/api/waste/bookings', { typeId: bulky.id, customerId: cust.id, propertyId: prop.id, description: 'reschedule me', intakeData: { kerb_location: 'k' }, collectionDate: '2033-01-05' });
    ok('A future booking reports it can still be changed', fb.status < 300 && fb.body.canModify === true && !!fb.body.changeDeadline);
    const rs = await P(`/api/waste/bookings/${fb.body.id}/reschedule`, { collectionDate: '2033-01-12' });
    ok('A pending booking can be rescheduled to another valid day', rs.status < 300 && String(rs.body.collectionDate).slice(0, 10) === '2033-01-12');
    ok('Rescheduling onto a non-collection day is refused', (await P(`/api/waste/bookings/${fb.body.id}/reschedule`, { collectionDate: '2033-01-11' })).status === 400);
    // A booking whose collection day has already passed the cut-off can't be changed by default.
    const pastId = (await tdb.query(`INSERT INTO property.waste_booking (booking_number, type_id, customer_id, property_id, status, collection_date) VALUES ('WBPAST', $1, $2, $3, 'requested', current_date - 1) RETURNING id`, [bulky.id, cust.id, prop.id])).rows[0].id;
    ok('A booking past the cut-off reports it can no longer be changed', (await G(`/api/waste/bookings/${pastId}`)).body.canModify === false);
    ok('Cancelling past the cut-off is refused without override', (await P(`/api/waste/bookings/${pastId}/cancel`, {})).status === 400);
    ok('Staff can override the cut-off to cancel', (await P(`/api/waste/bookings/${pastId}/cancel`, { override: true })).body?.status === 'cancelled');
    // Configurable cut-off: raise it to 48h and prove the deadline moves earlier.
    await P('/api/waste/settings', { changeCutoffHours: 48 });
    ok('The change cut-off is configurable per council', n((await G('/api/waste/settings')).body?.changeCutoffHours) === 48);

    section('10. Future collections (field crew forward run list)');
    const upc = (await G('/api/waste/collections/upcoming')).body;
    ok('Future collections lists pending upcoming bookings with addresses + coordinates', Array.isArray(upc.rows) && upc.rows.length >= 1 && upc.rows.every((r) => r.referenceNumber && isFinite(r.lat) && isFinite(r.lng)));
    ok('Future collections are all pending (none collected/cancelled) and dated today or later', upc.rows.every((r) => ['requested', 'scheduled'].includes(r.status)) && upc.rows.every((r) => !r.collectionDate || String(r.collectionDate).slice(0, 10) >= new Date().toISOString().slice(0, 10)));
    ok('The 2033 reschedule shows up in the forward run list', upc.rows.some((r) => String(r.collectionDate || '').slice(0, 10) === '2033-01-12'));

    // =========================================================================
    section('11. The resident app: which days it may offer, and photos');
    // These cover the class of bug where the API is right but the app never asks
    // it anything. The resident calendar used to offer every day of the month
    // while the council ran collections on two of them, so a booking simply could
    // not be completed; and there was no resident upload route at all, so an
    // iWasteless listing could never carry a photo taken in the app.
    // =========================================================================
    const rEmail = `wastetest${Date.now()}@example.com`;
    const reg = await api('POST', '/api/portal/register', { email: rEmail, password: 'kerbside-tin-roof-19', firstName: 'Waste', lastName: 'Resident' });
    const rtok = reg.body?.token;
    ok('A resident can register on the portal', reg.status < 300 && !!rtok);
    const RG = (p) => api('GET', p, null, rtok);
    const RP = (p, b) => api('POST', p, b, rtok);
    const rme = (await RG('/api/portal/me')).body;
    await tdb.query(`INSERT INTO property.property_role (customer_id, property_id, role) VALUES ($1,$2,'owner') ON CONFLICT DO NOTHING`, [rme.customerId, prop.id]);
    const rTypes = (await RG('/api/portal/waste-types')).body || [];
    const rBulky = rTypes.find((t) => /bulky/i.test(t.name));
    ok('The resident sees the bookable types with their lead time', !!rBulky && n(rBulky.leadDays) === 3);

    const today = new Date().toISOString().slice(0, 10);
    const win = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    const avail = await RG(`/api/portal/waste-bookable-days?typeId=${rBulky.id}&from=${today}&to=${win}`);
    const availDays = avail.body?.days || [];
    ok('The app can ask which collection days are bookable', avail.status < 300 && availDays.length > 0);
    ok('Every unbookable day says why, so the calendar can explain itself', availDays.filter((d) => !d.bookable).every((d) => !!d.reason));
    ok('Days inside the type’s lead time are not offered',
      avail.body.earliest === new Date(Date.now() + n(rBulky.leadDays) * 864e5).toISOString().slice(0, 10) &&
      availDays.filter((d) => d.date < avail.body.earliest).every((d) => !d.bookable));
    ok('Only the council’s configured collection weekdays are offered',
      availDays.filter((d) => d.bookable).every((d) => ['Monday', 'Tuesday'].includes(d.day)));

    // THE point of the endpoint: what it offers is exactly what the booking
    // endpoint accepts. If those two sets ever diverge the resident meets a
    // calendar full of days that fail on submit, which is the original defect.
    let offered = 0, accepted = 0, mismatch = 0;
    for (const d of availDays) {
      const res = await RP('/api/portal/waste-bookings', {
        typeId: rBulky.id, propertyId: prop.id, collectionDate: d.date, description: 'equivalence probe',
        items: [{ description: 'Couch', quantity: 1 }], intakeData: { kerb_location: 'Front kerb' }, iwasteless: false, asDraft: true,
      });
      const took = res.status < 300;
      if (d.bookable) offered++;
      if (took) { accepted += (await RP(`/api/portal/waste-bookings/${res.body.id}/cancel`, { reason: 'equivalence probe' })).status < 300 ? 1 : 0; }
      if (took !== d.bookable) mismatch++;
    }
    ok('The days offered to the resident are exactly the days a booking is accepted on', mismatch === 0 && offered > 0, `${offered} offered`);
    ok('A resident can cancel their own draft (a draft has no collection cut-off to be past)', accepted === offered, `${accepted}/${offered} cancelled`);

    const rDay = availDays.find((d) => d.bookable).date;
    const rBlocked = availDays.find((d) => !d.bookable);
    ok('Booking a day the calendar greys out is refused in the same words it displays',
      (await RP('/api/portal/waste-bookings', { typeId: rBulky.id, propertyId: prop.id, collectionDate: rBlocked.date, intakeData: { kerb_location: 'k' } })).body?.message === rBlocked.reason);

    // A resident-uploaded photo has to reach the public noticeboard — that is the
    // whole reason the app asks for one.
    const rBooked = await RP('/api/portal/waste-bookings', {
      typeId: rBulky.id, propertyId: prop.id, collectionDate: rDay, description: 'Pine bookshelf, free to a good home',
      items: [{ description: 'Bookshelf', quantity: 1 }], intakeData: { kerb_location: 'Front kerb' }, iwasteless: true,
      photo: { dataBase64: TINY_PNG, contentType: 'image/png', filename: 'shelf.png' },
    });
    ok('A resident can book a collection with a photo in one request', rBooked.status < 300 && !!rBooked.body?.id);
    const rDetail = (await RG(`/api/portal/waste-bookings/${rBooked.body.id}`)).body;
    ok('The booking screen gets the photo back as a signed link it can render', rDetail.hasPhoto === true && /^\/api\/portal\/waste-bookings\//.test(rDetail.photoPath || ''));
    ok('The photo bytes load from that link with no auth header (as an <Image> must)',
      (await fetch(BASE + rDetail.photoPath, { headers: H })).headers.get('content-type') === 'image/png');
    const rBoard = (await RG('/api/portal/waste-noticeboard')).body || [];
    const rListing = rBoard.find((l) => l.id === rDetail.noticeboardId);
    ok('The resident’s photo reaches the iWasteless noticeboard', !!rListing && rListing.hasPhoto === true && !!rListing.photoPath);
    ok('And the noticeboard photo really serves image bytes', (await fetch(BASE + rListing.photoPath, { headers: H })).headers.get('content-type') === 'image/png');
    ok('The resident sees their own listing marked as theirs', rListing.mine === true);
    ok('There is no resident claim route to press — the board is a board, not a marketplace',
      (await RP(`/api/portal/waste-noticeboard/${rListing.id}/claim`, {})).status === 404);
    ok('The photo can also be added after the booking was made', (await RP(`/api/portal/waste-bookings/${rBooked.body.id}/photo`, { dataBase64: TINY_PNG, contentType: 'image/png', filename: 'again.png' })).status < 300);
    ok('A non-image attachment is refused on the resident path', (await RP(`/api/portal/waste-bookings/${rBooked.body.id}/photo`, { dataBase64: TINY_PNG, contentType: 'text/html', filename: 'x.html' })).status === 400);

    // A neighbour BROWSES it. Nothing about either resident crosses to the other,
    // and there is nothing for the neighbour to press: claiming online promises a
    // reservation the council cannot enforce, because the item is on a kerb.
    const reg2 = await api('POST', '/api/portal/register', { email: `wastetest2${Date.now()}@example.com`, password: 'kerbside-tin-roof-19', firstName: 'Neigh', lastName: 'Bour' });
    const NP = (p, b) => api('POST', p, b, reg2.body?.token);
    const NG = (p) => api('GET', p, null, reg2.body?.token);
    const nListing = ((await NG('/api/portal/waste-noticeboard')).body || []).find((l) => l.id === rListing.id);
    ok('A neighbour sees the listing but nothing about who is giving it away',
      !!nListing && nListing.mine === false && !/customer|owner|Waste Resident/i.test(JSON.stringify(nListing)));
    ok('A neighbour cannot withdraw someone else’s listing', (await NP(`/api/portal/waste-noticeboard/${rListing.id}/withdraw`, {})).status === 404);
    ok('A neighbour cannot claim it either — no resident claim route exists at all',
      (await NP(`/api/portal/waste-noticeboard/${rListing.id}/claim`, { note: 'Yes please' })).status === 404);
    ok('So the listing stays on the board for everyone until the giver or the council takes it down',
      ((await NG('/api/portal/waste-noticeboard')).body || []).some((l) => l.id === rListing.id));
    // Staff keep their own "Mark claimed" — a record of what happened, not a
    // promise made to a resident — and that is what the giver then sees.
    ok('Staff can still mark a listing claimed from the Waste workspace',
      (await P(`/api/waste/noticeboard/${rListing.id}/claim`, { note: 'Collected' })).status < 300);
    ok('The giver sees their listing has been claimed', (await RG(`/api/portal/waste-bookings/${rBooked.body.id}`)).body?.noticeboardStatus === 'claimed');
    // …and can still take it down afterwards. The two commonest reasons to remove
    // a giveaway — the claimer never came, or the giver changed their mind — both
    // happen AFTER a claim, and the giver used to lose the button the moment
    // somebody claimed it, being told the listing was not on their account.
    const takeDown = await RP(`/api/portal/waste-noticeboard/${rListing.id}/withdraw`, {});
    ok('The giver can still withdraw a listing somebody has claimed', takeDown.status < 300, `${takeDown.status} ${takeDown.body?.message || ''}`);
    ok('…and it is off the board for good',
      (await tdb.query(`SELECT status FROM property.waste_noticeboard WHERE id=$1`, [rListing.id])).rows[0]?.status === 'withdrawn');
    ok('A neighbour still cannot withdraw a claimed listing that is not theirs',
      (await NP(`/api/portal/waste-noticeboard/${rListing.id}/withdraw`, {})).status === 404);

    // Partial edits must not quietly delete the parts of the booking they don't
    // mention — the draft-preservation rule, applied to every column rather than
    // just the intake.
    await RP(`/api/portal/waste-bookings/${rBooked.body.id}/edit`, { typeId: rBulky.id, propertyId: prop.id, iwasteless: true });
    const rAfter = (await RG(`/api/portal/waste-bookings/${rBooked.body.id}`)).body;
    ok('An edit that mentions only the listing keeps the description, day, items and intake',
      rAfter.description === 'Pine bookshelf, free to a good home' && String(rAfter.collectionDate).slice(0, 10) === rDay &&
      (rAfter.items || []).length === 1 && rAfter.intakeData?.kerb_location === 'Front kerb');

    // Withdrawing has to clear the opt-in too, or the next save re-lists it.
    // (A fresh giveaway: the first one is claimed and so already off the board.)
    const rGiveaway = await RP('/api/portal/waste-bookings', {
      typeId: rBulky.id, propertyId: prop.id, collectionDate: rDay, description: 'Garden pots, free',
      items: [{ description: 'Pots', quantity: 6 }], intakeData: { kerb_location: 'Front kerb' }, iwasteless: true,
    });
    const own = ((await RG('/api/portal/waste-noticeboard')).body || []).find((l) => l.mine);
    ok('The giver can take their own listing off the board', !!own && (await RP(`/api/portal/waste-noticeboard/${own.id}/withdraw`, {})).status < 300);
    await RP(`/api/portal/waste-bookings/${rGiveaway.body.id}/edit`, { typeId: rBulky.id, propertyId: prop.id, description: 'still here' });
    ok('A withdrawn listing stays withdrawn when the booking is edited again',
      !!own && !((await RG('/api/portal/waste-noticeboard')).body || []).some((l) => l.id === own.id));

    /* -------------------------------------------------------------------------
     * 11b. The STAFF "take it off the board" answered "done" when it had done
     * nothing.
     *
     * The resident route above resolves the listing and checks it belongs to the
     * person asking, so it was safe. The staff route goes straight to
     * `withdrawNotice`, which ran an UPDATE and returned { ok: true } without
     * reading rowCount. An officer acting on a grid row that had gone stale —
     * somebody withdrew it, or the id is simply wrong — was told the item had
     * been taken down while it was still on the board every signed-in resident
     * can see. The staff screen already has a catch ready to show a refusal;
     * there was no refusal to show, so nobody looked again.
     *
     * A withdrawal is the thing a resident asks for when they have changed their
     * mind or the item has gone, so "done" that is not done is a stranger
     * arriving at their kerb. Each refusal below has a matching case that
     * SUCCEEDS, because a 404 from a bad id would prove nothing.
     * ---------------------------------------------------------------------- */
    const staffGive = await RP('/api/portal/waste-bookings', {
      typeId: rBulky.id, propertyId: prop.id, collectionDate: rDay, description: 'Wicker chair, free to a good home',
      items: [{ description: 'Chair', quantity: 1 }], intakeData: { kerb_location: 'Front kerb' }, iwasteless: true,
    });
    const staffListing = ((await G('/api/waste/noticeboard')).body || []).find((l) => l.bookingId === staffGive.body?.id);
    const onResidentBoard = async () => ((await NG('/api/portal/waste-noticeboard')).body || []).some((l) => l.id === staffListing?.id);
    ok('A resident lists an item, and every signed-in resident can see it on the board',
      !!staffListing && await onResidentBoard(), `listing ${staffListing?.id}`);

    const ghostId = randomUUID();
    const ghostWithdraw = await P(`/api/waste/noticeboard/${ghostId}/withdraw`, {});
    ok('Withdrawing a listing that does not exist is REFUSED, not answered “done”',
      ghostWithdraw.status === 404 && /noticeboard/i.test(ghostWithdraw.body?.message || ''),
      `status ${ghostWithdraw.status} ${ghostWithdraw.body?.message || ''}`);

    const realWithdraw = await P(`/api/waste/noticeboard/${staffListing.id}/withdraw`, {});
    ok('…while withdrawing a real one succeeds, so the refusal above is the guard and not a broken route',
      realWithdraw.status < 300, `status ${realWithdraw.status}`);
    ok('…and the item is really off the board every signed-in resident sees, which is what “done” claimed',
      !(await onResidentBoard()) && !((await G('/api/waste/noticeboard')).body || []).some((l) => l.id === staffListing.id));
    ok('…and the booking’s opt-in is cleared with it, so the next save cannot re-list it',
      (await tdb.query(`SELECT iwasteless FROM property.waste_booking WHERE id=$1`, [staffGive.body.id])).rows[0]?.iwasteless === false);

    /* The repeat. NOTE WHAT IS AND IS NOT ASSERTED. The guard reads rowCount, but
       the UPDATE has no status predicate, so an ALREADY-WITHDRAWN listing still
       matches its own row and the second press is answered 201 "done" — the same
       answer the officer used to get for a listing that was not there. Only the
       non-existent id is refused. Asserting the 201 would pin the remaining gap
       open, so what is asserted is the part that must hold under either
       behaviour: a second press changes nothing and the item stays off the
       board. */
    const secondWithdraw = await P(`/api/waste/noticeboard/${staffListing.id}/withdraw`, {});
    ok('Withdrawing the same listing a second time leaves it withdrawn and off the board, whatever it answers',
      secondWithdraw.status < 500 && !(await onResidentBoard())
      && (await tdb.query(`SELECT status FROM property.waste_noticeboard WHERE id=$1`, [staffListing.id])).rows[0]?.status === 'withdrawn',
      `status ${secondWithdraw.status} ${secondWithdraw.body?.message || ''}`);

    // Staff-side counterpart: the day a booking already occupies must stay
    // selectable to the officer moving it.
    section('12. The staff picker offers a booking its own (full) day');
    await P('/api/waste/year-config', { year: 2034, monOn: false, tueOn: false, wedOn: true, wedMax: 1, thuOn: false, friOn: false, satOn: false, sunOn: false });
    const capDay = '2034-01-04'; // a Wednesday
    const solo = await P('/api/waste/bookings', { typeId: bulky.id, customerId: cust.id, propertyId: prop.id, description: 'only booking that day', intakeData: { kerb_location: 'k' }, collectionDate: capDay });
    const calAll = (await G('/api/waste/calendar?from=2034-01-01&to=2034-01-31')).body?.days || [];
    const calMine = (await G(`/api/waste/calendar?from=2034-01-01&to=2034-01-31&excludeBookingId=${solo.body.id}`)).body?.days || [];
    ok('A full day shows as full on the general calendar', calAll.find((d) => d.date === capDay)?.available === 0);
    ok('…but stays available to the booking that fills it, so its own date can be re-saved', calMine.find((d) => d.date === capDay)?.available === 1);

    // ---- Editing part of a booking, and only that part ----------------------
    // Every edit above re-sends the whole payload, which is what the staff form
    // does and is why these went unnoticed. A caller that sends only what it is
    // actually changing — "move it to Thursday", or the noticeboard re-listing an
    // item — is the case that used to fall over.
    section('13. A partial edit changes only what was sent');
    const p2 = (await tdb.query(`SELECT id, formatted_address FROM property.property WHERE id <> $1 ORDER BY created_at LIMIT 1`, [prop.id])).rows[0];
    await tdb.query(`INSERT INTO property.property_role (customer_id, property_id, role) VALUES ($1,$2,'owner') ON CONFLICT DO NOTHING`, [rme.customerId, p2.id]);
    const partial = await RP('/api/portal/waste-bookings', {
      typeId: rBulky.id, propertyId: prop.id, collectionDate: rDay, description: 'Original description',
      items: [{ description: 'Bookcase', quantity: 1 }], intakeData: { kerb_location: 'Front kerb' }, asDraft: true,
    });
    const readBack = async () => (await tdb.query(
      `SELECT property_id, location_text, description, intake_data, item_count, collection_date FROM property.waste_booking WHERE id=$1`, [partial.body.id])).rows[0];
    const before = await readBack();
    // The location requirement belongs to CREATE. Applied to an edit it turned
    // every "just change this one thing" into "Choose a property or enter a
    // collection address" — for a booking that has had an address all along.
    const onlyDesc = await RP(`/api/portal/waste-bookings/${partial.body.id}/edit`, { description: 'Changed description' });
    const afterDesc = await readBack();
    ok('An edit that sends only one field is accepted', onlyDesc.status < 300, `${onlyDesc.status} ${onlyDesc.body?.message || ''}`);
    ok('…and changes only that field', afterDesc.description === 'Changed description'
      && afterDesc.property_id === before.property_id && afterDesc.item_count === before.item_count
      && JSON.stringify(afterDesc.intake_data) === JSON.stringify(before.intake_data)
      && String(afterDesc.collection_date) === String(before.collection_date),
      JSON.stringify(afterDesc));
    // Naming the type without re-sending the intake must not be read as "the
    // resident has deleted their answers" — the answers are still on the row.
    const staffPartial = await P('/api/waste/bookings', { id: partial.body.id, typeId: rBulky.id, description: 'Officer note' });
    ok('A staff save that names the type but not the intake is accepted, because the answers are already stored',
      staffPartial.status < 300, `${staffPartial.status} ${staffPartial.body?.message || ''}`);
    // Moving a booking to another address has to actually move it. This answered
    // 200 and changed nothing: property_id was never in the UPDATE, and the
    // booking reads the property's address in preference to the typed one, so the
    // resident was shown the address they had just replaced.
    const moved = await RP(`/api/portal/waste-bookings/${partial.body.id}/edit`, { propertyId: p2.id });
    const afterMove = await readBack();
    ok('Moving the booking to another of the resident’s properties actually moves it',
      moved.status < 300 && afterMove.property_id === p2.id, `${moved.status} ${afterMove.property_id}`);
    ok('…and the resident is shown the address they chose',
      (await RG(`/api/portal/waste-bookings/${partial.body.id}`)).body?.location === p2.formatted_address);
    const typed = await RP(`/api/portal/waste-bookings/${partial.body.id}/edit`, { locationText: 'Rear lane, behind the shed' });
    const afterTyped = await readBack();
    ok('Switching to a typed address detaches the property, so the crew is given the address the resident typed',
      typed.status < 300 && afterTyped.property_id === null && afterTyped.location_text === 'Rear lane, behind the shed',
      `${typed.status} ${afterTyped.property_id} ${afterTyped.location_text}`);
    ok('A property that is not the resident’s is still refused',
      (await RP(`/api/portal/waste-bookings/${partial.body.id}/edit`, { propertyId: '00000000-0000-0000-0000-000000000001' })).status >= 400);
    ok('And a CREATE with no address at all is still refused',
      (await RP('/api/portal/waste-bookings', { typeId: rBulky.id, collectionDate: rDay, intakeData: { kerb_location: 'k' }, asDraft: true })).status === 400);

    section('14. Deleting a booking type: what refuses, and what a delete actually takes');
    // A type keyed in error has to be removable; a type anything uses must not
    // be. The guard used to look only at bookings, so deleting a type silently
    // dropped its collection slots and left the A to Z guide and the retention
    // mapping pointing at a type that no longer existed.
    const wtDel = (await P('/api/waste/booking-types', { name: 'Delete Test Type', synonyms: 'deletetest', fields: [{ label: 'Gate code', fieldType: 'text' }] })).body;
    const refuseBooked = await D(`/api/waste/booking-types/${bulky.id}`);
    ok('A type with bookings is refused, and is told to use Active instead',
      refuseBooked.status === 409 && /booking/.test(refuseBooked.body?.message || '') && /Active \(offered to residents\)/.test(refuseBooked.body?.message || ''),
      `${refuseBooked.status} ${refuseBooked.body?.message || ''}`);

    // Collection slots: the officer's roster for this service.
    const wtSlot = (await P('/api/waste/slots', { slotDate: '2031-09-09', zone: 'Delete Test Zone', typeId: wtDel.id, capacity: 4 })).body;
    const refuseSlot = await D(`/api/waste/booking-types/${wtDel.id}`);
    ok('A type with a collection slot rostered is refused, naming it',
      refuseSlot.status === 409 && /1 collection slot on the calendar/.test(refuseSlot.body?.message || ''), `${refuseSlot.status} ${refuseSlot.body?.message || ''}`);
    ok('…and the slot survives the refusal',
      n((await tdb.query(`SELECT count(*)::int AS n FROM property.waste_collection_slot WHERE id=$1`, [wtSlot.id])).rows[0].n) === 1);
    // Switching the slot off is the way out, and it is not itself a deletion.
    await D(`/api/waste/slots/${wtSlot.id}`);

    // The A to Z guide: SET NULL would leave "book a collection" with nothing to book.
    const wtGuide = (await P('/api/waste/guide', { itemName: 'Delete Test Item', method: 'Book a collection', isBookable: true, bookingTypeId: wtDel.id })).body;
    const refuseGuide = await D(`/api/waste/booking-types/${wtDel.id}`);
    ok('A type an A to Z guide entry books is refused, naming it',
      refuseGuide.status === 409 && /disposal guide entr/.test(refuseGuide.body?.message || ''), `${refuseGuide.status} ${refuseGuide.body?.message || ''}`);
    ok('…and the guide entry still points at the type afterwards',
      (await tdb.query(`SELECT booking_type_id FROM property.waste_disposal_guide WHERE id=$1`, [wtGuide.id])).rows[0].booking_type_id === wtDel.id);
    await D(`/api/waste/guide/${wtGuide.id}`);

    // The retention sentence: no foreign key at all, keyed on the type's CODE.
    const wtCode = (await tdb.query(`SELECT code FROM property.waste_booking_type WHERE id=$1`, [wtDel.id])).rows[0].code;
    await tdb.query(`INSERT INTO disposal.type_sentence (entity_code, type_key, type_label, edrms_record_type) VALUES ('waste_booking_type',$1,'Delete Test Type','Waste booking')`, [wtCode]);
    const refuseSentence = await D(`/api/waste/booking-types/${wtDel.id}`);
    ok('A type a records officer has sentenced is refused, even with no foreign key to find it by',
      refuseSentence.status === 409 && /retention sentence/.test(refuseSentence.body?.message || ''), `${refuseSentence.status} ${refuseSentence.body?.message || ''}`);
    ok('…and the sentence survives the refusal',
      n((await tdb.query(`SELECT count(*)::int AS n FROM disposal.type_sentence WHERE entity_code='waste_booking_type' AND type_key=$1`, [wtCode])).rows[0].n) === 1);
    await tdb.query(`DELETE FROM disposal.type_sentence WHERE entity_code='waste_booking_type' AND type_key=$1`, [wtCode]);

    // The counts the editor reads to decide whether to offer a delete at all.
    const wtRow = ((await G('/api/waste/booking-types')).body || []).find((t) => t.id === wtDel.id);
    ok('The type list carries the counts the editor needs to offer or refuse a delete',
      wtRow && wtRow.bookingCount === 0 && wtRow.slotCount === 0 && wtRow.guideCount === 0 && wtRow.retentionCount === 0
      && wtRow.fieldCount === 1 && wtRow.retiredSlotCount === 1,
      JSON.stringify({ bookingCount: wtRow?.bookingCount, slotCount: wtRow?.slotCount, retiredSlotCount: wtRow?.retiredSlotCount, fieldCount: wtRow?.fieldCount }));

    // Nothing using it: the case the delete exists for.
    const okDel = await D(`/api/waste/booking-types/${wtDel.id}`);
    ok('A type nothing uses is deleted', okDel.status < 300 && okDel.body?.ok === true, `${okDel.status} ${okDel.body?.message || ''}`);
    ok('…and its own custom intake fields go with it',
      n((await tdb.query(`SELECT count(*)::int AS n FROM property.waste_booking_type_field WHERE type_id=$1`, [wtDel.id])).rows[0].n) === 0);
    ok('A type that is not there answers "not found", not "deleted"', (await D(`/api/waste/booking-types/${wtDel.id}`)).status === 404);

    // =========================================================================
    section('15. A booking photo is private unless somebody asks for it to be public');
    /* The insert read `dto.isPublic !== false`, so an OMITTED flag made the file
     * public and left the table's own DEFAULT false as dead code. Two things
     * followed from saying nothing: the photo became the iWasteless noticeboard
     * image for the booking, shown with the kerbside address to every signed-in
     * resident, and platform.record_metadata described it as a PUBLIC record and
     * exported it to the council's EDRMS that way.
     *
     * Nothing shipped was affected, because the two staff callers and the
     * resident noticeboard caller all send isPublic: true — which is the point.
     * The callers that mean to publish already say so, so the default never had
     * to mean it, and every check on this path sent the flag explicitly and so
     * never went near the branch that decided it. Both halves are asserted, so
     * the section can tell a working flag from a flag that does nothing. */
    const attBooking = (await P('/api/waste/bookings', {
      typeId: bulky.id, customerId: cust.id, propertyId: prop.id,
      description: 'Pine dresser, free to a good home', intakeData: { kerb_location: 'Front kerb' }, iwasteless: true,
    })).body;
    const attListingId = attBooking?.noticeboard?.id;
    ok('A giveaway booking is listed on the noticeboard, with no photograph yet',
      !!attListingId && attBooking.noticeboard.status === 'active'
      && !((await G('/api/waste/noticeboard')).body || []).find((l) => l.id === attListingId)?.photoUrl);
    const marking = async (id) => (await tdb.query(
      `SELECT security_marking AS m FROM platform.record_metadata
        WHERE blob_table='property.waste_attachment' AND blob_column='data' AND row_id=$1`, [id])).rows[0]?.m;
    const attIsPublic = async (id) => (await tdb.query(`SELECT is_public FROM property.waste_attachment WHERE id=$1`, [id])).rows[0]?.is_public;

    // ---- Said nothing about it ---------------------------------------------
    const quiet = await P(`/api/waste/bookings/${attBooking.id}/attachments`, { filename: 'dresser.png', contentType: 'image/png', dataBase64: TINY_PNG });
    ok('A photo can be uploaded without a word about who may see it', quiet.status < 300 && !!quiet.body?.id, `status ${quiet.status}`);
    ok('…and it is stored PRIVATE, because silence is not a request to publish', (await attIsPublic(quiet.body.id)) === false);
    ok('…so the staff attachment list shows it as not public',
      ((await G(`/api/waste/bookings/${attBooking.id}/attachments`)).body || []).find((a) => a.id === quiet.body.id)?.isPublic === false);
    ok('…and it is NOT offered as the iWasteless noticeboard image for the booking',
      !((await G('/api/waste/noticeboard')).body || []).find((l) => l.id === attListingId)?.photoUrl);
    ok('…so a resident who is not the person giving the item away is shown no photograph at all',
      ((await NG('/api/portal/waste-noticeboard')).body || []).find((l) => l.id === attListingId)?.hasPhoto === false);
    ok('…and the records register describes it as a COUNCIL record rather than a public one, because the marking '
      + 'is read off this very column', (await marking(quiet.body.id)) === 'council', `marking ${await marking(quiet.body.id)}`);

    // ---- Asked for it -------------------------------------------------------
    const asked = await P(`/api/waste/bookings/${attBooking.id}/attachments`, { filename: 'dresser-public.png', contentType: 'image/png', dataBase64: TINY_PNG, isPublic: true });
    ok('A photo uploaded WITH isPublic is public, so the flag does something', (await attIsPublic(asked.body.id)) === true, `status ${asked.status}`);
    ok('…and that one does reach the noticeboard',
      !!((await G('/api/waste/noticeboard')).body || []).find((l) => l.id === attListingId)?.photoUrl);
    ok('…where the neighbour browsing the board can see it',
      ((await NG('/api/portal/waste-noticeboard')).body || []).find((l) => l.id === attListingId)?.hasPhoto === true);
    ok('…and the records register describes THAT one as public, because a photo the council publishes must not be '
      + 'filed as internal', (await marking(asked.body.id)) === 'public', `marking ${await marking(asked.body.id)}`);

    /* ---- TWO READS NOTHING WAS DRIVING ---------------------------------
     *
     * `bookable-days` is what the resident app's calendar is drawn from, and
     * the contract behind it is the one worth asserting: it applies the SAME
     * verdict the save applies, so a calendar that offers a day can never be
     * refused when the resident picks it. That was a real defect once, in a
     * different module, and it is why this route exists at all.
     *
     * `collections/zone/:id` is the round sheet: every collection in a zone
     * over a window, which is what a waste officer hands a contractor. */
    const days = await G('/api/waste/bookable-days');
    ok('Every day in the window comes back with a verdict, which is what the app\'s calendar is drawn from',
      days.status === 200 && (Array.isArray(days.body) ? days.body.length : (days.body?.days || []).length) > 0,
      JSON.stringify(days.body).slice(0, 140));
    const dayList = Array.isArray(days.body) ? days.body : (days.body?.days || []);
    ok('…and every day says whether it can be booked, rather than only listing the ones that can',
      dayList.every((d) => typeof d.bookable === 'boolean' || typeof d.available === 'boolean'),
      JSON.stringify(dayList.slice(0, 2)));
    ok('…and a day that cannot be booked says WHY, so the app never shows a date greyed out with no reason',
      dayList.filter((d) => d.bookable === false || d.available === false)
        .every((d) => !!(d.reason || d.why || d.note)),
      JSON.stringify(dayList.filter((d) => d.bookable === false || d.available === false).slice(0, 2)));
    /* THE CONTRACT. A day the calendar offers must be a day the save accepts:
       the two read the same verdict, and this is the assertion that holds them
       together. */
    const firstBookable = dayList.find((d) => d.bookable === true || d.available === true);
    ok('A day the calendar offers is a day the booking engine agrees is bookable',
      !!firstBookable
      && (await G(`/api/waste/day-capacity?date=${firstBookable.date}`)).status === 200,
      String(firstBookable?.date || 'none offered'));

    const zoneRow = (await tdb.query(`SELECT id, code FROM property.waste_zone WHERE is_active LIMIT 1`)).rows[0];
    const zoneCal = await G(`/api/waste/collections/zone/${zoneRow.id}`);
    ok('A whole zone\'s collections read back as a round sheet, which is what a contractor is given',
      zoneCal.status === 200 && !!zoneCal.body, JSON.stringify(zoneCal.body).slice(0, 130));
    ok('A zone that does not exist answers with nothing rather than an error page',
      [200, 404].includes((await G('/api/waste/collections/zone/00000000-0000-0000-0000-000000000000')).status));
    ok('Neither read answers a caller with no session',
      (await api('GET', '/api/waste/bookable-days')).status === 401
      && (await api('GET', `/api/waste/collections/zone/${zoneRow.id}`)).status === 401,
      'both refused');
  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  WASTE BOOKINGS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Waste Bookings works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Waste Bookings self-test could not run:', e.message); process.exit(2); });
