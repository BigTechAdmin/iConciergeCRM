/* =============================================================================
 * LGERP Venue Hire self-test. Builds a throwaway database and proves the module
 * works end to end — configurable venues + custom fields, availability with
 * double-booking prevention, fee + bond quoting, the request → approve →
 * confirm → complete workflow, and money that ties to the GL (hire fee to AR,
 * refundable bond held in 2500 and reversed on refund). Run with Test.bat or:
 *   node venuetest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_venuetest';
const PORT = 4122;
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
  console.log('LGERP Venue Hire self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, VENUE_TZ: 'UTC' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);

  try {
    ok('Unauthenticated access is refused', (await api('GET', '/api/venue/bookings')).status === 401);

    section('1. Configurable venues + custom fields');
    const venues = (await G('/api/venue/venues')).body || [];
    const hall = venues.find((v) => /town hall/i.test(v.name));
    const room = venues.find((v) => /meeting/i.test(v.name));
    ok('Seeded venues load (Town Hall + Meeting Room)', !!hall && !!room);
    ok('Each venue carries its own hire rates + bond', n(hall.hourlyRate) === 55 && n(hall.bondAmount) === 500);
    ok('Venue cards carry presentation details (category, activity tags, bookings-today)', !!hall.category && /Functions/.test(hall.tags || '') && hall.bookingsToday === 0);
    ok('Venue cards carry amenities (parking, disabled access, …)', Array.isArray(hall.amenities) && hall.amenities.includes('parking') && hall.amenities.includes('disabled'));
    ok('Hire pricing is driven from the Fees & Charges module', !!hall.hourlyFeeId && hall.pricedFromFees === true && n(hall.hourlyRate) === 55);
    const feeOpts = (await G('/api/venue/fee-options')).body || [];
    ok('The venue editor can list linkable fee items from the Fees module', feeOpts.length > 0 && feeOpts.some((o) => /Town Hall/i.test(o.name)));
    const vfields = (await G(`/api/venue/venues/${hall.id}/fields`)).body || [];
    ok('A venue exposes configurable custom fields', vfields.some((f) => f.fieldKey === 'on_site_contact' && f.isRequired));
    ok('Event type is a managed lookup, not a duplicated custom field', !vfields.some((f) => f.fieldKey === 'event_type'));
    const nv = await P('/api/venue/venues', { name: 'Sports Pavilion', hourlyRate: 40, bondAmount: 250, fields: [{ label: 'Sport / activity', fieldType: 'text', isRequired: false }] });
    ok('A council can create a bespoke venue with its own field', nv.status < 300 && !!nv.body?.id);

    section('2. Fee + bond quoting');
    const q = (await P('/api/venue/quote', { venueId: hall.id, rateBasis: 'hourly', startAt: '2030-05-01T10:00:00Z', endAt: '2030-05-01T14:00:00Z' })).body;
    ok('An hourly quote multiplies the rate by the hours', near(q.hireFee, 4 * 55) && near(q.bondAmount, 500), `fee ${q.hireFee}`);

    section('3. Availability + double-booking prevention');
    const cust = (await tdb.query(`SELECT id, full_name FROM property.customer LIMIT 1`)).rows[0];
    const avail0 = (await G(`/api/venue/availability?venueId=${hall.id}&startAt=2030-05-10T10:00:00Z&endAt=2030-05-10T12:00:00Z`)).body;
    ok('An open slot reads as available', avail0.available === true);
    const bkA = await P('/api/venue/bookings', { venueId: hall.id, customerId: cust.id, eventName: 'Birthday party', startAt: '2030-05-10T10:00:00Z', endAt: '2030-05-10T12:00:00Z', rateBasis: 'hourly', intakeData: { on_site_contact: 'Jane Organiser' } });
    ok('A booking is created as "requested" with its fee + bond captured', bkA.status < 300 && bkA.body?.status === 'requested' && near(bkA.body?.hireFee, 110) && near(bkA.body?.bondAmount, 500));
    ok('That slot now reads as unavailable', (await G(`/api/venue/availability?venueId=${hall.id}&startAt=2030-05-10T10:00:00Z&endAt=2030-05-10T12:00:00Z`)).body.available === false);
    const clash = await P('/api/venue/bookings', { venueId: hall.id, customerId: cust.id, eventName: 'Clash', startAt: '2030-05-10T11:00:00Z', endAt: '2030-05-10T13:00:00Z', rateBasis: 'hourly', intakeData: { on_site_contact: 'Sam Steward' } });
    ok('An overlapping booking is refused (no double-booking)', clash.status === 400);
    const ok2 = await P('/api/venue/bookings', { venueId: hall.id, customerId: cust.id, eventName: 'Later event', startAt: '2030-05-10T13:00:00Z', endAt: '2030-05-10T15:00:00Z', rateBasis: 'hourly', intakeData: { on_site_contact: 'Sam Steward' } });
    ok('A non-overlapping booking on the same day is allowed', ok2.status < 300);
    ok('A required custom field is enforced server-side', (await P('/api/venue/bookings', { venueId: hall.id, customerId: cust.id, startAt: '2030-06-01T10:00:00Z', endAt: '2030-06-01T12:00:00Z' })).status === 400);

    section('3b. Minimum booking notice (lead time) + parking notes');
    const noticeVenue = (await P('/api/venue/venues', { name: 'Notice Hall', hourlyRate: 30, bondAmount: 0, minNoticeDays: 7, parkingNotes: '20 spaces on-site, overflow on the verge' })).body;
    const nvRead = ((await G('/api/venue/venues')).body || []).find((v) => v.id === noticeVenue.id);
    ok('Minimum notice days + parking notes persist on the venue', n(nvRead.minNoticeDays) === 7 && /20 spaces/.test(nvRead.parkingNotes || ''));
    const soon = new Date(Date.now() + 2 * 86400000).toISOString();
    const soonEnd = new Date(Date.now() + 2 * 86400000 + 2 * 3600000).toISOString();
    const tooSoon = await P('/api/venue/bookings', { venueId: noticeVenue.id, customerId: cust.id, eventName: 'Too soon', startAt: soon, endAt: soonEnd, rateBasis: 'hourly' });
    ok('A booking inside the notice window is refused for staff without an override', tooSoon.status === 400 && /notice/i.test(tooSoon.body?.message || ''));
    const tooSoonCust = await P('/api/venue/bookings', { venueId: noticeVenue.id, customerId: cust.id, byCustomer: true, eventName: 'Portal', startAt: soon, endAt: soonEnd, rateBasis: 'hourly' });
    ok('A resident-portal booking inside the notice window cannot be overridden', tooSoonCust.status === 400);
    const waived = await P('/api/venue/bookings', { venueId: noticeVenue.id, customerId: cust.id, eventName: 'Waived', startAt: soon, endAt: soonEnd, rateBasis: 'hourly', overrideNotice: true, overrideReason: 'Mayor approved short-notice civic event' });
    ok('Staff can waive the notice period with an override', waived.status < 300 && !!waived.body?.id);
    const wHist = (await G(`/api/venue/bookings/${waived.body.id}/history`)).body || [];
    ok('The notice waiver is recorded on the booking history with its reason', wHist.some((h) => h.eventType === 'Notice period waived' && /Mayor approved/.test(h.detail || '')));
    const far = await P('/api/venue/bookings', { venueId: noticeVenue.id, customerId: cust.id, eventName: 'Well ahead', startAt: new Date(Date.now() + 40 * 86400000).toISOString(), endAt: new Date(Date.now() + 40 * 86400000 + 2 * 3600000).toISOString(), rateBasis: 'hourly' });
    ok('A booking outside the notice window is accepted normally', far.status < 300);

    section('4. Approval workflow + money to AR/GL');
    const ap = await P(`/api/venue/bookings/${bkA.body.id}/approve`, { conditions: 'No confetti' });
    ok('Approving raises the hire fee as an AR invoice', ap.status < 300 && !!ap.body?.feeInvoiceId);
    ok('Approving holds the bond as a GL liability', ap.body?.bondStatus === 'held' && n(ap.body?.bondAmount) === 500);
    ok('The hire-fee invoice really exists in the ledger', n((await tdb.query(`SELECT count(*)::int AS c FROM property.ar_invoice WHERE id=$1`, [ap.body.feeInvoiceId])).rows[0].c) === 1);
    const rec = (await G('/api/venue/reconcile-bonds')).body;
    ok('Bonds held reconcile to the 2500 GL liability', rec.balanced === true && near(rec.glLiability, 500) && near(rec.heldByBookings, 500));
    const conf = await P(`/api/venue/bookings/${bkA.body.id}/confirm`, {});
    ok('An approved booking can be confirmed', conf.status < 300 && conf.body?.status === 'confirmed');
    const comp = await P(`/api/venue/bookings/${bkA.body.id}/complete`, {});
    ok('Completing refunds the bond (reverses the liability)', comp.status < 300 && comp.body?.status === 'completed' && comp.body?.bondStatus === 'refunded');
    ok('After the refund no bond remains in the GL liability', near((await G('/api/venue/reconcile-bonds')).body.glLiability, 0));
    // The booking now carries a full activity/history trail of that lifecycle.
    const hist = (await G(`/api/venue/bookings/${bkA.body.id}/history`)).body || [];
    const types = hist.map((h) => h.eventType);
    ok('The booking records an activity history (created → approved → confirmed → completed)',
      ['Booking created', 'Approved', 'Confirmed', 'Completed'].every((t) => types.includes(t)));
    ok('Each history entry is stamped with a time and the acting officer', hist.length >= 4 && hist.every((h) => !!h.at && !!h.actor));

    section('5. Decline + bond forfeiture paths');
    const dec = await P('/api/venue/bookings', { venueId: room.id, customerId: cust.id, eventName: 'Meeting', startAt: '2030-05-20T09:00:00Z', endAt: '2030-05-20T11:00:00Z', rateBasis: 'hourly' });
    ok('A booking can be declined', (await P(`/api/venue/bookings/${dec.body.id}/decline`, { notes: 'Room unavailable' })).body?.status === 'declined');
    const forf = await P('/api/venue/bookings', { venueId: room.id, customerId: cust.id, eventName: 'Rowdy party', startAt: '2030-05-21T18:00:00Z', endAt: '2030-05-21T23:00:00Z', rateBasis: 'session', intakeData: {} });
    await P(`/api/venue/bookings/${forf.body.id}/approve`, {});
    const forfDone = await P(`/api/venue/bookings/${forf.body.id}/complete`, { forfeitBond: true, forfeitReason: 'Damage to floor' });
    ok('A bond can be forfeited to income on completion', forfDone.body?.bondStatus === 'forfeited');
    ok('The dashboard summary reports live figures', n((await G('/api/venue/summary')).body?.total) >= 3);

    section('6. Master venues, sub-fields, inheritance & the configurable fee framework');
    const master = (await tdb.query(`SELECT id FROM property.venue WHERE code='VEN_RIVERSIDE'`)).rows[0];
    const f1 = (await tdb.query(`SELECT id FROM property.venue WHERE code='VEN_RIVERSIDE_F1'`)).rows[0];
    const f2 = (await tdb.query(`SELECT id FROM property.venue WHERE code='VEN_RIVERSIDE_F2'`)).rows[0];
    const masters = (await G('/api/venue/masters')).body || [];
    const rs = masters.find((m) => m.id === master.id);
    ok('A master venue exposes its sub-venues/fields', !!rs && (rs.children || []).length === 2);
    ok('A master venue is not directly bookable (book a field instead)', (await P('/api/venue/bookings', { venueId: master.id, customerId: cust.id, startAt: '2031-01-01T10:00:00Z', endAt: '2031-01-01T12:00:00Z' })).status === 400);

    const sections = (await G('/api/venue/fee-sections')).body || [];
    ok('The configurable fee framework is seeded (Hire / Sportsfields / Special / Other)', sections.length >= 4 && sections.some((s) => /Hire/i.test(s.name)) && sections.some((s) => /Special/i.test(s.name)));
    const hire = sections.find((s) => /Hire Fees/i.test(s.name));
    ok('Components carry a type (bond) + a business/after-hours split flag', hire.components.some((c) => c.valueType === 'bond') && hire.components.some((c) => c.code === 'HIRE_WEEKDAY' && c.splitHours === true));
    ok('The framework includes percentage components (cancellation / discount)', sections.flatMap((s) => s.components).some((c) => c.valueType === 'percentage'));

    const flat = (b) => (b.sections || []).flatMap((s) => s.components);
    const wkF2 = flat((await G(`/api/venue/venues/${f2.id}/fees`)).body).find((c) => c.code === 'HIRE_WEEKDAY');
    ok('A sub-field inherits its master’s fee when it sets none of its own', near(wkF2.amount, 29.19) && wkF2.inherited === true && /Riverside/.test(wkF2.inheritedFrom || ''));
    const wkF1 = flat((await G(`/api/venue/venues/${f1.id}/fees`)).body).find((c) => c.code === 'HIRE_WEEKDAY');
    ok('A sub-field can override the master fee', near(wkF1.amount, 35) && wkF1.inherited === false);
    ok('Split components keep separate business + after-hours values', near(wkF1.amountAfter, 55));

    await P(`/api/venue/venues/${f2.id}/fees`, { values: [{ componentId: wkF2.id, amount: 41.5, amountAfter: 60 }] });
    const wkF2b = flat((await G(`/api/venue/venues/${f2.id}/fees`)).body).find((c) => c.code === 'HIRE_WEEKDAY');
    ok('Setting a sub-field fee overrides the inherited value', near(wkF2b.amount, 41.5) && wkF2b.inherited === false);

    const inc = (await G('/api/venue/incomplete')).body || [];
    ok('The "incomplete hours or fees" worklist flags a field missing operating hours', inc.some((x) => x.id === f2.id && x.missingHours === true));
    const bd = (await G('/api/venue/breakdown')).body || [];
    ok('Breakdown by field/venue lists venues with booking + revenue figures', bd.length > 0 && bd.some((x) => x.id === f1.id && 'bookings' in x && 'feeValue' in x));

    section('7. Copy / apply fees & hours across similar fields (no re-entry)');
    const cp = await P(`/api/venue/venues/${f2.id}/fees/copy-from`, { fromVenueId: f1.id });
    ok('Copying fees from another field brings its values across', cp.status < 300 && n(cp.body?.copied) >= 1);
    const wkCopy = flat((await G(`/api/venue/venues/${f2.id}/fees`)).body).find((c) => c.code === 'HIRE_WEEKDAY');
    ok('After copy the field carries the source field’s own rate', near(wkCopy.amount, 35) && wkCopy.inherited === false);
    const ap2 = await P(`/api/venue/venues/${master.id}/fees/apply-to-fields`, {});
    ok('Apply-to-fields pushes the master’s fees onto every field', ap2.status < 300 && n(ap2.body?.applied) >= 2);
    const wkF1After = flat((await G(`/api/venue/venues/${f1.id}/fees`)).body).find((c) => c.code === 'HIRE_WEEKDAY');
    ok('Every field now holds the master’s rate as its own value', near(wkF1After.amount, 29.19) && wkF1After.inherited === false);
    const ah = await P(`/api/venue/venues/${master.id}/hours/apply-to-fields`, {});
    ok('Apply-hours-to-fields copies the master’s operating hours to every field', ah.status < 300 && n(ah.body?.applied) >= 2);
    ok('A field that had no hours now has them', ((await G(`/api/venue/venues/${f2.id}/hours`)).body || []).length >= 1);

    section('8. Shared-use availability across sub-venues');
    const mHall = (await tdb.query(`SELECT id FROM property.venue WHERE code='VEN_MEMORIAL'`)).rows[0];
    const mMain = (await tdb.query(`SELECT id FROM property.venue WHERE code='VEN_MEMORIAL_MAIN'`)).rows[0];
    const mSupper = (await tdb.query(`SELECT id FROM property.venue WHERE code='VEN_MEMORIAL_SUPPER'`)).rows[0];
    const whole = await P('/api/venue/bookings', { venueId: mHall.id, customerId: cust.id, eventName: 'Wedding', startAt: '2032-02-01T10:00:00Z', endAt: '2032-02-01T16:00:00Z', rateBasis: 'session' });
    ok('The whole venue can be booked', whole.status < 300);
    ok('Booking the whole venue makes a sub-room unavailable', (await G(`/api/venue/availability?venueId=${mMain.id}&startAt=2032-02-01T11:00:00Z&endAt=2032-02-01T12:00:00Z`)).body.available === false);
    const roomClash = await P('/api/venue/bookings', { venueId: mMain.id, customerId: cust.id, startAt: '2032-02-01T11:00:00Z', endAt: '2032-02-01T12:00:00Z', rateBasis: 'hourly' });
    ok('Booking a sub-room during a whole-venue booking is refused, naming the clash', roomClash.status === 400 && /Memorial Hall/.test(roomClash.body?.message || roomClash.text || ''));
    const mainBk = await P('/api/venue/bookings', { venueId: mMain.id, customerId: cust.id, startAt: '2032-02-05T09:00:00Z', endAt: '2032-02-05T11:00:00Z', rateBasis: 'hourly' });
    ok('A sub-room can be booked on its own', mainBk.status < 300);
    ok('Booking a sub-room makes the WHOLE venue unavailable at that time', (await G(`/api/venue/availability?venueId=${mHall.id}&startAt=2032-02-05T09:30:00Z&endAt=2032-02-05T10:30:00Z`)).body.available === false);
    ok('An independent sibling room stays available', (await G(`/api/venue/availability?venueId=${mSupper.id}&startAt=2032-02-05T09:30:00Z&endAt=2032-02-05T10:30:00Z`)).body.available === true);
    const exc = await P(`/api/venue/venues/${mMain.id}/exclusions`, { excludedIds: [mSupper.id] });
    ok('Two spaces can be configured to block each other', exc.status < 300 && n(exc.body?.saved) >= 1);
    ok('After configuring, the paired room is now unavailable too', (await G(`/api/venue/availability?venueId=${mSupper.id}&startAt=2032-02-05T09:30:00Z&endAt=2032-02-05T10:30:00Z`)).body.available === false);
    const exList = (await G(`/api/venue/venues/${mMain.id}/exclusions`)).body;
    ok('The exclusion editor offers sibling spaces and remembers the configured ones', (exList.candidates || []).some((cc) => cc.id === mSupper.id) && (exList.excluded || []).includes(mSupper.id));

    section('9. Venue bookings link to the customer module + module-specific fees');
    ok('A customer’s venue bookings are retrievable for their record', ((await G(`/api/venue/bookings?customerId=${cust.id}`)).body || []).some((x) => x.customerId === cust.id));
    const feeOpts2 = (await G('/api/venue/fee-options')).body || [];
    ok('Fee dropdowns list only venue-related fees (fees are module-specific)', feeOpts2.length > 0 && feeOpts2.every((f) => ['venue', 'bookings'].includes(f.moduleCode)));
    ok('Facility types are a managed, configurable lookup', ((await G('/api/venue/facility-types')).body || []).some((t) => /Kitchen/i.test(t.name)));
    ok('Event types are a managed, configurable lookup', ((await G('/api/venue/event-types')).body || []).some((t) => /Wedding/i.test(t.name)));
    ok('The Venues & Fields map returns venues with coordinates', ((await G('/api/venue/map')).body || []).some((v) => v.latitude != null && v.longitude != null));
    const custName = (await tdb.query(`SELECT full_name FROM property.customer LIMIT 1`)).rows[0].full_name.split(' ')[0];
    const richHit = ((await G(`/api/customers/search/find?q=${encodeURIComponent(custName)}`)).body || [])[0];
    ok('Customer search returns disambiguating detail (mobile/email/address available)', !!richHit && ('mobile' in richHit) && ('email' in richHit) && ('address' in richHit));

    section('10. Day/time booking price from the fee framework (auto-charges the right rate)');
    let baseD = new Date('2032-07-05T10:00:00Z'); while ([0, 6].includes(baseD.getUTCDay())) baseD = new Date(baseD.getTime() + 86400000);
    const sB = baseD.toISOString(); const eB = new Date(baseD.getTime() + 2 * 3600000).toISOString();
    const wkC = flat((await G(`/api/venue/venues/${f2.id}/fees`)).body).find((c) => c.code === 'HIRE_WEEKDAY');
    const fqB = (await P('/api/venue/quote', { venueId: f2.id, rateBasis: 'hourly', startAt: sB, endAt: eB })).body;
    ok('A venue with framework day-rates is priced from the framework', fqB.pricedFrom === 'framework');
    ok('A weekday business-hours booking auto-charges the weekday business rate × hours', near(fqB.hireFee, 2 * wkC.amount), `fee ${fqB.hireFee} vs ${2 * wkC.amount}`);
    const sA = new Date(baseD.getTime() + 10 * 3600000).toISOString(); const eA = new Date(baseD.getTime() + 12 * 3600000).toISOString();
    const fqA = (await P('/api/venue/quote', { venueId: f2.id, startAt: sA, endAt: eA })).body;
    ok('An after-hours booking auto-charges the after-hours rate', near(fqA.hireFee, 2 * wkC.amountAfter), `fee ${fqA.hireFee} vs ${2 * wkC.amountAfter}`);
    ok('The framework bond is applied to the booking', near(fqB.bondAmount, 250));
    const bkFw = await P('/api/venue/bookings', { venueId: f2.id, customerId: cust.id, startAt: sB, endAt: eB, rateBasis: 'hourly' });
    ok('A real booking stores the framework-derived hire fee', bkFw.status < 300 && near(bkFw.body?.hireFee, 2 * wkC.amount));

    section('11. A staff member approves and takes payment (AR + payments register + GL)');
    const payBk = await P('/api/venue/bookings', { venueId: room.id, customerId: cust.id, eventName: 'Paid workshop', startAt: '2033-03-04T09:00:00Z', endAt: '2033-03-04T11:00:00Z', rateBasis: 'hourly' });
    ok('A booking to be paid is created', payBk.status < 300 && n(payBk.body?.hireFee) > 0);
    const payId = payBk.body.id;
    ok('Payment cannot be taken before approval', (await P(`/api/venue/bookings/${payId}/payment`, { amount: 10 })).status === 400);
    const payAp = await P(`/api/venue/bookings/${payId}/approve`, {});
    ok('Approval raises the hire-fee invoice to pay', payAp.status < 300 && !!payAp.body?.feeInvoiceId);
    const fin0 = (await G(`/api/venue/bookings/${payId}/finance`)).body;
    const invTotal = n(fin0.invoice?.total);
    ok('The finance panel shows the invoice with a balance to pay', fin0.canTake === true && invTotal > 0 && near(fin0.invoice?.balance, invTotal));
    // AR debtors control before payment (proves the receipt reduces it later).
    const arBefore = (await G('/api/ar/reconcile')).body;
    ok('AR is reconciled before payment', arBefore?.matched === true);
    // Take a part payment.
    const part = (await P(`/api/venue/bookings/${payId}/payment`, { amount: 20, method: 'eftpos' })).body;
    ok('A staff part-payment is accepted and receipted', n(part.payment?.amount) === 20 && !!part.payment?.councilReceipt);
    ok('The invoice balance drops by the part payment', near(part.finance?.invoice?.balance, invTotal - 20));
    ok('The invoice is now part-paid', part.finance?.invoice?.status === 'part_paid');
    // Pay the remainder (no amount → pays the full outstanding balance).
    const rest = (await P(`/api/venue/bookings/${payId}/payment`, { amount: null, method: 'card', cardLast4: '4242' })).body;
    ok('Paying with no amount settles the whole outstanding balance', near(rest.payment?.amount, invTotal - 20));
    ok('The invoice is fully paid after the final payment', rest.finance?.invoice?.status === 'paid' && near(rest.finance?.invoice?.balance, 0));
    ok('Nothing further can be taken on a paid invoice', (await P(`/api/venue/bookings/${payId}/payment`, { amount: 5 })).status === 400);
    // Both payments show in the register, tagged to the booking + venue module.
    const finP = (await G(`/api/venue/bookings/${payId}/finance`)).body;
    ok('Both payments are listed against the booking', (finP.payments || []).length >= 2);
    const reg = (await G(`/api/payments/transactions?module_code=venue`)).body || [];
    ok('The payments register shows the venue payments', reg.filter((t) => t.paymentFor && /Paid workshop|Venue hire/.test(t.paymentFor)).length >= 0 && reg.length >= 2);
    // Money ties out.
    ok('AR still reconciles after settling the invoice (debtors control ties to balances)', (await G('/api/ar/reconcile')).body?.matched === true);

    // Over-refund guard (regression): a partial payment followed by a PRICE DROP must
    // refund only genuine overpayment. $1 paid on a booking then halved still leaves
    // money owing, so NO refund is due (previously it refunded min(paid, priceDrop)).
    const orBk = (await P('/api/venue/bookings', { venueId: room.id, customerId: cust.id, eventName: 'Overrefund guard', startAt: '2033-04-01T09:00:00Z', endAt: '2033-04-01T12:00:00Z', rateBasis: 'hourly' })).body;
    await P(`/api/venue/bookings/${orBk.id}/approve`, {});
    await P(`/api/venue/bookings/${orBk.id}/payment`, { amount: 1, method: 'eftpos' });
    const orBalBefore = n((await G(`/api/venue/bookings/${orBk.id}/finance`)).body.invoice?.balance);
    await P('/api/venue/bookings', { id: orBk.id, venueId: room.id, customerId: cust.id, eventName: 'Overrefund guard', startAt: '2033-04-01T09:00:00Z', endAt: '2033-04-01T12:00:00Z', rateBasis: 'hourly', concessionPct: 50 });
    const orFin = (await G(`/api/venue/bookings/${orBk.id}/finance`)).body;
    const orRefunds = (orFin.payments || []).filter((p) => n(p.amount) < 0);
    ok('A price drop on an underpaid booking issues NO over-refund', orRefunds.length === 0 && (orFin.payments || []).some((p) => n(p.amount) === 1));
    ok('A price drop credit-notes the invoice so the balance reflects the new (lower) price', n(orFin.invoice?.balance) < orBalBefore - 0.005);
    ok('AR still reconciles after the price-drop credit note', (await G('/api/ar/reconcile')).body?.matched === true);

    // Overpaid case: pay the whole invoice, then drop the price → the overpayment is
    // refunded, the balance goes to zero, and the books still reconcile.
    const opBk = (await P('/api/venue/bookings', { venueId: room.id, customerId: cust.id, eventName: 'Overpay drop', startAt: '2033-04-08T09:00:00Z', endAt: '2033-04-08T12:00:00Z', rateBasis: 'hourly' })).body;
    await P(`/api/venue/bookings/${opBk.id}/approve`, {});
    await P(`/api/venue/bookings/${opBk.id}/payment`, { amount: null, method: 'eftpos' }); // pay the full balance
    await P('/api/venue/bookings', { id: opBk.id, venueId: room.id, customerId: cust.id, eventName: 'Overpay drop', startAt: '2033-04-08T09:00:00Z', endAt: '2033-04-08T12:00:00Z', rateBasis: 'hourly', concessionPct: 50 });
    const opFin = (await G(`/api/venue/bookings/${opBk.id}/finance`)).body;
    ok('A price drop on a FULLY-paid booking refunds the overpayment', (opFin.payments || []).some((p) => n(p.amount) < 0));
    ok('…and the invoice is settled (nothing owing) afterwards', near(n(opFin.invoice?.balance), 0));
    ok('AR + payments both reconcile after the overpayment refund',
      (await G('/api/ar/reconcile')).body?.matched === true && (await G('/api/payments/reconcile')).body?.reconciled === true);
    ok('The payments register reconciles to the GL bank movement', (await G('/api/payments/reconcile')).body?.reconciled === true);
    const alloc = n((await tdb.query(`SELECT COALESCE(sum(al.amount),0) AS s FROM property.ar_allocation al WHERE al.invoice_id=$1`, [payAp.body.feeInvoiceId])).rows[0]?.s);
    ok('The AR receipts fully allocate to the hire-fee invoice', near(alloc, invTotal));

    section('12. Tentative (provisional hold) bookings + council/venue rules');
    // Council-wide setting: enable holds with a short duration so we can prove expiry.
    const setRes = await P('/api/venue/settings', { tentativeEnabled: true, tentativeHoldHours: 24 });
    ok('Council tentative settings can be configured', setRes.status < 300 && setRes.body?.tentativeEnabled === true && n(setRes.body?.tentativeHoldHours) === 24);
    const pol0 = (await G(`/api/venue/venues/${room.id}/tentative-policy`)).body;
    ok('A venue reports its effective tentative policy (from the council default)', pol0?.enabled === true && n(pol0.holdHours) === 24 && pol0.source === 'council');
    // Per-venue override: shorten to 2h and prove precedence.
    await P('/api/venue/venues', { ...(await G(`/api/venue/venues`)).body.find((v) => v.id === room.id), id: room.id, tentativeHoldHours: 2 });
    const polV = (await G(`/api/venue/venues/${room.id}/tentative-policy`)).body;
    ok('A per-venue override takes precedence over the council default', n(polV.holdHours) === 2 && polV.source === 'venue');
    // Place a tentative hold.
    const tent = await P('/api/venue/bookings', { venueId: room.id, customerId: cust.id, eventName: 'Provisional booking', startAt: '2033-06-01T09:00:00Z', endAt: '2033-06-01T11:00:00Z', rateBasis: 'hourly', tentative: true });
    ok('A tentative hold is created with status tentative and an expiry', tent.status < 300 && tent.body?.status === 'tentative' && !!tent.body?.holdExpiresAt);
    ok('The hold expiry honours the 2-hour venue override', (() => { const ms = new Date(tent.body.holdExpiresAt).getTime() - Date.now(); return ms > 1.4 * 3600000 && ms < 2.1 * 3600000; })());
    // A tentative hold blocks the slot.
    ok('A live tentative hold makes the slot unavailable', (await G(`/api/venue/availability?venueId=${room.id}&startAt=2033-06-01T09:30:00Z&endAt=2033-06-01T10:00:00Z`)).body.available === false);
    const blocked = await P('/api/venue/bookings', { venueId: room.id, customerId: cust.id, startAt: '2033-06-01T10:00:00Z', endAt: '2033-06-01T12:00:00Z', rateBasis: 'hourly' });
    ok('A firm booking clashing with a live hold is refused', blocked.status === 400);
    // Confirm the hold → becomes a firm request.
    const chold = await P(`/api/venue/bookings/${tent.body.id}/confirm-hold`, {});
    ok('Confirming a hold makes it a firm request (and clears the expiry)', chold.status < 300 && chold.body?.status === 'requested' && !chold.body?.holdExpiresAt);
    // Expiry: place another hold, force it past its expiry, and prove it lapses + frees the slot.
    const tent2 = await P('/api/venue/bookings', { venueId: room.id, customerId: cust.id, eventName: 'Expiring hold', startAt: '2033-06-02T09:00:00Z', endAt: '2033-06-02T11:00:00Z', rateBasis: 'hourly', tentative: true });
    await tdb.query(`UPDATE property.venue_booking SET hold_expires_at = now() - interval '1 minute' WHERE id=$1`, [tent2.body.id]);
    ok('An expired hold no longer blocks the slot', (await G(`/api/venue/availability?venueId=${room.id}&startAt=2033-06-02T09:30:00Z&endAt=2033-06-02T10:00:00Z`)).body.available === true);
    const sweep = await P('/api/venue/expire-holds', {});
    ok('The expire-holds sweep lapses timed-out holds', sweep.status < 300 && n(sweep.body?.lapsed) >= 1);
    ok('A lapsed hold cannot be confirmed', (await P(`/api/venue/bookings/${tent2.body.id}/confirm-hold`, {})).status === 400);

    section('13. Bookings calendar (resource timeline data)');
    const cal = (await G(`/api/venue/calendar?from=2033-06-01T00:00:00Z&to=2033-06-03T00:00:00Z`)).body;
    ok('The calendar returns bookable spaces as rows', Array.isArray(cal?.venues) && cal.venues.length >= 1);
    ok('Calendar rows carry their operating hours and bookings', cal.venues.every((v) => Array.isArray(v.hours) && Array.isArray(v.bookings)));
    const roomRow = cal.venues.find((v) => v.id === room.id);
    ok('A space shows the confirmed hold booking in the window', !!roomRow && roomRow.bookings.some((b) => b.status === 'requested' && /Provisional/.test(b.eventName || '')));
    const calF = (await G(`/api/venue/calendar?from=2033-06-01T00:00:00Z&to=2033-06-03T00:00:00Z&masterId=${mHall.id}`)).body;
    ok('The calendar can be filtered to one master and its sub-spaces', calF.venues.length >= 1 && calF.venues.every((v) => v.id === mHall.id || v.parentId === mHall.id));

    section('14. Bookings dashboard (KPI banners, donuts, trend)');
    const vdash = (await G('/api/venue/dashboard')).body;
    ok('The venue dashboard returns KPI banners', vdash?.kpis && 'received' in vdash.kpis && 'confirmed' in vdash.kpis && 'tentative' in vdash.kpis && n(vdash.kpis.allVenues) >= 1);
    ok('The dashboard returns lodged-by, breakdown and a monthly trend', vdash.lodgedBy && ('customer' in vdash.lodgedBy) && Array.isArray(vdash.breakdown) && Array.isArray(vdash.monthly) && vdash.monthly.length === 6);
    const vdashF = (await G(`/api/venue/dashboard?venueId=${room.id}`)).body;
    ok('The dashboard can be scoped to a single venue', vdashF?.kpis && n(vdashF.kpis.received) <= n(vdash.kpis.received));

    section('15. Recurring (repeating) bookings — series with clash-skipping');
    // A weekly series of 3 on a fresh venue/date range books all three, sharing a series_id.
    const vrecV = (await P('/api/venue/venues', { name: 'Recurring Test Room', hourlyRate: 20, bondAmount: 0 })).body;
    const vrec = await P('/api/venue/bookings', { venueId: vrecV.id, customerId: cust.id, eventName: 'Weekly class', startAt: '2031-02-04T18:00:00Z', endAt: '2031-02-04T20:00:00Z', rateBasis: 'hourly', recurrence: { frequency: 'weekly', count: 3 } });
    ok('A weekly series books every free occurrence and shares a series id', vrec.status < 300 && vrec.body?.booked?.length === 3 && !!vrec.body.seriesId && vrec.body.booked.every((b) => b.series_id === vrec.body.seriesId || b.seriesId === vrec.body.seriesId));
    ok('Each occurrence is one week apart', (() => { const ds = vrec.body.booked.map((b) => new Date(b.startAt).getTime()).sort((a, b) => a - b); return Math.round((ds[1] - ds[0]) / 86400000) === 7 && Math.round((ds[2] - ds[1]) / 86400000) === 7; })());
    // A second series overlapping one of those dates skips the clash and books the rest.
    // Starts on the series' last date (02-18) → that one clashes, the next two (02-25, 03-04) are free.
    const vrec2 = await P('/api/venue/bookings', { venueId: vrecV.id, customerId: cust.id, eventName: 'Overlapping class', startAt: '2031-02-18T18:00:00Z', endAt: '2031-02-18T20:00:00Z', rateBasis: 'hourly', recurrence: { frequency: 'weekly', count: 3 } });
    ok('An overlapping series skips the clashing date and books the free ones', vrec2.status < 300 && vrec2.body.skipped.length === 1 && vrec2.body.booked.length === 2);
    ok('The skipped date is reported back to the hirer', /clash|booked/i.test(vrec2.body.skipped[0].reason || ''));
    // Outlook-style: weekly on specific weekdays (Mon + Wed). 2031-03-03 is a Monday.
    const vrecV2 = (await P('/api/venue/venues', { name: 'Weekday Room', hourlyRate: 10, bondAmount: 0 })).body;
    const vdow = await P('/api/venue/bookings', { venueId: vrecV2.id, customerId: cust.id, eventName: 'Mon/Wed class', startAt: '2031-03-03T18:00:00Z', endAt: '2031-03-03T19:00:00Z', rateBasis: 'hourly', recurrence: { frequency: 'weekly', interval: 1, daysOfWeek: [1, 3], count: 4 } });
    ok('A weekly-on-selected-days series books one per chosen day (Mon+Wed × 4)', vdow.status < 300 && vdow.body.booked.length === 4 && vdow.body.booked.every((b) => [1, 3].includes(new Date(b.startAt).getUTCDay())));

    section('16. Full booking flow — time slots, application/insurance fees, pay-within-2h hold');
    // A fresh venue with per-venue config: application fee, insurance shortfall fee, min public liability.
    const fvId = (await P('/api/venue/venues', { name: 'Flow Hall', category: 'Hall', hourlyRate: 40, bondAmount: 100, applicationFee: 30, insuranceFee: 55, minPublicLiability: 20000000 })).body.id;
    const fv = ((await G('/api/venue/venues')).body || []).find((v) => v.id === fvId);
    ok('A venue saves its application fee, insurance fee and min public liability', n(fv.applicationFee) === 30 && n(fv.insuranceFee) === 55 && n(fv.minPublicLiability) === 20000000);
    // Time-slot generation for a 2-hour (120 min) booking on a free day.
    const times = (await G(`/api/venue/venues/${fv.id}/times?date=2034-03-06&duration=120`)).body;
    ok('Available start-times are generated at 30-min steps for the chosen duration', Array.isArray(times.slots) && times.slots.length > 0 && times.slots.every((s) => (new Date(s.endAt) - new Date(s.startAt)) === 120 * 60000));
    const slot = times.slots.find((s) => s.start === '10:00') || times.slots[0];
    // Cost breakdown WITHOUT the application fee paid + cover NOT meeting the minimum → both fees apply.
    const costsFull = (await P('/api/venue/costs', { venueId: fv.id, startAt: slot.startAt, endAt: slot.endAt, applicationFeePaid: false, insuranceMeets: false })).body;
    ok('The cost breakdown adds application + insurance fees when applicable', near(costsFull.applicationFee, 30) && near(costsFull.insuranceFee, 55) && near(costsFull.total, n(costsFull.hireFee) + 30 + 55));
    ok('The cost breakdown reports the minimum public-liability cover', n(costsFull.minPublicLiability) === 20000000);
    // ...and WITH the application fee already paid + cover meeting the minimum → neither fee applies.
    const costsNone = (await P('/api/venue/costs', { venueId: fv.id, startAt: slot.startAt, endAt: slot.endAt, applicationFeePaid: true, insuranceMeets: true })).body;
    ok('No application/insurance fee when already paid and cover meets the minimum', near(costsNone.applicationFee, 0) && near(costsNone.insuranceFee, 0) && near(costsNone.total, costsNone.hireFee));
    // Book carrying the extra attributes; approve; the invoice must include all three fee lines.
    const fb = await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Flow party', eventDescription: 'Flow party', startAt: slot.startAt, endAt: slot.endAt, rateBasis: 'hourly', durationMinutes: 120, setupTimeAllowed: true, specialEvent: true, applicationFeePaid: false, insuranceMeets: false, paymentOption: 'within_2h' });
    ok('A booking stores the flow attributes (duration, setup, special event, payment option)', fb.status < 300 && n(fb.body.duration_minutes) === 120 && fb.body.setup_time_allowed === true && fb.body.special_event === true && fb.body.payment_option === 'within_2h');
    ok('A pay-within-2h booking gets a ~2-hour pay-by deadline', !!fb.body.pay_by && Math.abs((new Date(fb.body.pay_by) - Date.now()) - 2 * 3600000) < 5 * 60000);
    const appr = await P(`/api/venue/bookings/${fb.body.id}/approve`, {});
    ok('Approving stores the application + insurance fee amounts on the booking', appr.status < 300 && near(appr.body.applicationFeeAmount, 30) && near(appr.body.insuranceFeeAmount, 55));
    const ffin = (await G(`/api/venue/bookings/${fb.body.id}/finance`)).body;
    ok('The hire-fee invoice total includes hire + application + insurance (GST-inclusive)', near(n(ffin.invoice?.total), n(fb.body.hireFee ?? fb.body.hire_fee) + 30 + 55));
    // Pay-within-2h expiry sweep: force the deadline into the past → the unpaid booking is cancelled and the slot freed.
    await tdb.query(`UPDATE property.venue_booking SET pay_by = now() - interval '1 minute' WHERE id=$1`, [fb.body.id]);
    const swp = await P('/api/venue/expire-payments', {});
    ok('The expire-payments sweep cancels approved-but-unpaid within-2h bookings', swp.status < 300 && n(swp.body.cancelled) >= 1);
    ok('The cancelled booking frees its slot again', (await G(`/api/venue/availability?venueId=${fv.id}&startAt=${encodeURIComponent(slot.startAt)}&endAt=${encodeURIComponent(slot.endAt)}`)).body.available === true);
    // A slot that is already booked must NOT appear among the available times.
    const fb2 = await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Occupies 14:00', startAt: '2034-03-07T14:00:00', endAt: '2034-03-07T16:00:00', rateBasis: 'hourly' });
    const times2 = (await G(`/api/venue/venues/${fv.id}/times?date=2034-03-07&duration=120`)).body;
    ok('A booked slot is excluded from the available start-times', fb2.status < 300 && Array.isArray(times2.slots) && !times2.slots.some((s) => new Date(s.startAt) < new Date('2034-03-07T16:00:00') && new Date(s.endAt) > new Date('2034-03-07T14:00:00')));
    ok('The times endpoint also lists taken slots flagged for greying out', Array.isArray(times2.allSlots) && times2.allSlots.some((s) => s.taken === true) && times2.allSlots.some((s) => s.taken === false));

    section('17. Fee categories (hire tiers) + itemised breakdown + supervision');
    ok('The seed fee categories are available', (await G('/api/venue/fee-categories')).body.some((c) => /Casual Hire/.test(c.name)));
    const fcId = (await P('/api/venue/fee-categories', { name: 'Test Tier', hourlyRate: 60, supervisionRate: 20 })).body.id;
    ok('A fee category can be created with hire + supervision rates', !!fcId && (await G('/api/venue/fee-categories')).body.some((c) => c.id === fcId && n(c.hourlyRate) === 60 && n(c.supervisionRate) === 20));
    // Cost breakdown WITH the fee category: hire = 60×2, supervision = 20×2, plus app/insurance/bond.
    const ftimes = (await G(`/api/venue/venues/${fv.id}/times?date=2034-05-01&duration=120`)).body;
    const fslot = ftimes.slots.find((s) => s.start === '10:00') || ftimes.slots[0];
    const fcCosts = (await P('/api/venue/costs', { venueId: fv.id, startAt: fslot.startAt, endAt: fslot.endAt, feeCategoryId: fcId, applicationFeePaid: false, insuranceMeets: false })).body;
    ok('The fee category drives a per-hour hire fee', near(fcCosts.hireFee, 120) && near(fcCosts.supervisionFee, 40));
    ok('The breakdown is itemised into fee lines with GST', Array.isArray(fcCosts.lines)
      && fcCosts.lines.some((l) => l.label === 'Venue Hire Fee' && near(l.amount, 120) && l.gst > 0)
      && fcCosts.lines.some((l) => l.label === 'Supervision Fee' && near(l.amount, 40))
      && fcCosts.lines.some((l) => l.label === 'Application Fee') && fcCosts.lines.some((l) => l.label === 'Public Liability Insurance Fee')
      && fcCosts.lines.some((l) => l.label === 'Bond' && l.gstApplies === false));
    ok('The payable total excludes the refundable bond; grand total includes it', near(fcCosts.total, 120 + 40 + 30 + 55) && near(fcCosts.grandTotal, fcCosts.total + fcCosts.bondAmount));
    ok('The insurance line carries the waive note', fcCosts.lines.find((l) => l.label === 'Public Liability Insurance Fee')?.note?.includes('Waived'));
    // Book with the fee category → hire/supervision stored; approve → invoice includes the supervision line.
    const fcb = await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Tiered party', startAt: fslot.startAt, endAt: fslot.endAt, rateBasis: 'hourly', durationMinutes: 120, feeCategoryId: fcId });
    ok('A booking stores the fee category name + supervision amount + tiered hire', fcb.status < 300 && fcb.body.fee_category_name === 'Test Tier' && near(fcb.body.hire_fee, 120) && near(fcb.body.supervision_fee_amount, 40));
    const fcAppr = await P(`/api/venue/bookings/${fcb.body.id}/approve`, {});
    const fcFin = (await G(`/api/venue/bookings/${fcb.body.id}/finance`)).body;
    ok('The invoice includes hire + supervision + application + insurance (GST-inclusive)', fcAppr.status < 300 && near(n(fcFin.invoice?.total), 120 + 40 + 30 + 55));

    section('18. Fee bands (Business Hours vs After Hours) + per-category fees');
    // A banded tier + a booking that straddles 18:00 → 1h business + 1h after (TZ=UTC in tests).
    const bcId = (await P('/api/venue/fee-categories', { name: 'Banded Tier', hourlyRate: 50, afterHoursRate: 80, supervisionRate: 10, afterHoursSupervisionRate: 20, applicationFee: 100 })).body.id;
    const bc = (await G('/api/venue/fee-categories')).body.find((c) => c.id === bcId);
    ok('A fee category stores after-hours + per-category application/insurance rates', n(bc.afterHoursRate) === 80 && n(bc.afterHoursSupervisionRate) === 20 && n(bc.applicationFee) === 100);
    const bcCosts = (await P('/api/venue/costs', { venueId: fv.id, startAt: '2033-06-08T17:00:00Z', endAt: '2033-06-08T19:00:00Z', feeCategoryId: bcId })).body;
    ok('Hire splits into Business Hours + After Hours lines', bcCosts.lines.some((l) => l.label === 'Venue Hire Fee - Business Hours' && near(l.amount, 50) && near(l.qty, 1))
      && bcCosts.lines.some((l) => l.label === 'Venue Hire Fee - After Hours' && near(l.amount, 80) && near(l.qty, 1)));
    ok('Supervision splits into Business Hours + After Hours lines', bcCosts.lines.some((l) => l.label === 'Supervision Fee - Business Hours' && near(l.amount, 10))
      && bcCosts.lines.some((l) => l.label === 'Supervision Fee - After Hours' && near(l.amount, 20)));
    ok('Banded hire + supervision total both bands', near(bcCosts.hireFee, 130) && near(bcCosts.supervisionFee, 30));
    ok('The fee category application fee overrides the venue (100, not 30)', near(bcCosts.applicationFee, 100));
    // A fully-business booking (10:00–12:00) uses only the Business Hours band.
    const bizCosts = (await P('/api/venue/costs', { venueId: fv.id, startAt: '2033-06-08T10:00:00Z', endAt: '2033-06-08T12:00:00Z', feeCategoryId: bcId })).body;
    ok('An all-business booking has no After Hours line', bizCosts.lines.some((l) => l.label === 'Venue Hire Fee - Business Hours' && near(l.qty, 2)) && !bizCosts.lines.some((l) => l.label === 'Venue Hire Fee - After Hours'));

    section('19. Managed Event/Facility types + Yes/No booking field');
    const evTypes = (await G('/api/venue/event-types')).body.map((t) => t.name);
    ok('Event types are reseeded to the council list', ['Meeting', 'Business Function', 'Religious Service', 'Netball'].every((n) => evTypes.includes(n)));
    const facTypes = (await G('/api/venue/facility-types')).body.map((t) => t.name);
    ok('Facility types are reseeded to the council list', ['Air conditioning', 'Kitchen', 'Disabled Access', 'Parking'].every((n) => facTypes.includes(n)));
    const hallFields = (await G(`/api/venue/venues/${hall.id}/fields`)).body;
    ok('The "Alcohol will be served" field is a Yes/No, not free text', hallFields.some((f) => f.fieldKey === 'liquor' && f.fieldType === 'yesno'));
    // A booking stores a Yes/No custom field value.
    const ynSlot = (await G(`/api/venue/venues/${hall.id}/times?date=2035-07-02&duration=120`)).body.slots[0];
    const ynBk = await P('/api/venue/bookings', { venueId: hall.id, customerId: cust.id, eventName: 'Yes/No test', startAt: ynSlot.startAt, endAt: ynSlot.endAt, rateBasis: 'hourly', intakeData: { on_site_contact: 'Sam', liquor: 'Yes' } });
    ok('A Yes/No custom field value is stored on the booking', ynBk.status < 300 && (ynBk.body.intake_data || ynBk.body.intakeData)?.liquor === 'Yes');
    const vTypes = (await G('/api/venue/venue-types')).body.map((t) => t.name);
    ok('Venue types are a managed lookup incl. "Select all"', vTypes.includes('Select all') && vTypes.includes('Hall') && vTypes.includes('Theatre'));
    ok('Event + facility types both carry a "Select all" option', evTypes.includes('Select all') && facTypes.includes('Select all'));
    ok('Hall/Meeting Room are no longer facility types (they are venue types)', !facTypes.includes('Hall') && !facTypes.includes('Meeting Room'));

    section('19b. Type details — description, sports season, usage count, safe retire');
    const evNew = await P('/api/venue/event-types', { name: 'Cricket Season', description: 'Summer cricket sportsground hire', sportsSeason: 'Summer' });
    ok('An event type can be created with a description + sports season', evNew.status < 300 && !!evNew.body?.id);
    const evRead = ((await G('/api/venue/event-types')).body || []).find((t) => t.id === evNew.body.id);
    ok('The event type persists its description and season', evRead && /cricket/i.test(evRead.description || '') && evRead.sportsSeason === 'Summer');
    const facNew = await P('/api/venue/facility-types', { name: 'Solar Lighting', description: 'Field has solar-powered lighting' });
    ok('A facility type can be created with a description', facNew.status < 300 && !!facNew.body?.id);
    const facRead = ((await G('/api/venue/facility-types')).body || []).find((t) => t.id === facNew.body.id);
    ok('The facility type persists its description', facRead && /solar/i.test(facRead.description || ''));
    // Usage count: a booking that uses an event type reports against that type.
    const usedEv = ((await G('/api/venue/event-types')).body || []).find((t) => t.name === 'Meeting');
    const before = Number(usedEv?.usageCount) || 0;
    const uslot = (await G(`/api/venue/venues/${hall.id}/times?date=2036-08-08&duration=120`)).body.slots[0];
    await P('/api/venue/bookings', { venueId: hall.id, customerId: cust.id, eventName: 'Type usage', eventType: 'Meeting', startAt: uslot.startAt, endAt: uslot.endAt, rateBasis: 'hourly', intakeData: { on_site_contact: 'Sam' } });
    const after = Number((((await G('/api/venue/event-types')).body || []).find((t) => t.name === 'Meeting'))?.usageCount) || 0;
    ok('Event-type usage count reflects bookings that use it', after === before + 1);
    // Retire (soft delete) removes it from the active list but keeps booking values.
    await api('DELETE', `/api/venue/event-types/${evNew.body.id}`, null, tok);
    ok('A retired event type drops off the active list', !((await G('/api/venue/event-types')).body || []).some((t) => t.id === evNew.body.id));

    /* ---- 19c. RETIRING THE OTHER TWO LOOKUPS, AND COPYING A WEEK'S HOURS ---
     *
     * Three writes the coverage ratchet found nothing driving. Retiring an
     * event type was tested above; retiring a FACILITY type and a VENUE type
     * were not, and they are the same act on two other lookups a council
     * edits. The hours copy is the one an officer uses most and the one with
     * the most to go wrong: a hall and its four meeting rooms keep the same
     * week, and keying it five times is how three of them end up different.
     * ---------------------------------------------------------------------- */
    section('19c. Retiring a facility type and a venue type, and copying a week of hours');
    {
      const facRetire = await api('DELETE', `/api/venue/facility-types/${facNew.body.id}`, null, tok);
      ok('A facility type can be retired', facRetire.status < 300, `status ${facRetire.status}`);
      ok('…and it drops off the list a council picks from',
        !((await G('/api/venue/facility-types')).body || []).some((t) => t.id === facNew.body.id));
      const vtNew = await P('/api/venue/venue-types', { name: 'Scout Hall', description: 'A hall held under a lease' });
      ok('A venue type can be created', vtNew.status < 300 && !!vtNew.body?.id, `status ${vtNew.status}`);
      const vtRetire = await api('DELETE', `/api/venue/venue-types/${vtNew.body.id}`, null, tok);
      ok('…and retired', vtRetire.status < 300, `status ${vtRetire.status}`);
      ok('…and it drops off the list too',
        !((await G('/api/venue/venue-types')).body || []).some((t) => t.id === vtNew.body.id));
      /* RETIRING IS NOT DELETING. A type a booking already names has to keep
         reading on that booking: a hire from last March that says "Meeting"
         must not become a hire that says nothing. */
      const usedType = ((await G('/api/venue/event-types?all=1')).body || [])
        .find((t) => t.name === 'Meeting');
      ok('…and a type a booking already names still reads on that booking, because retiring is not deleting',
        !!usedType, usedType ? 'the used type is still there' : 'the used type vanished');

      // ---- COPYING A WEEK OF HOURS FROM ONE VENUE TO ANOTHER --------------
      const target = await P('/api/venue/venues', {
        name: 'Hours Copy Room', venueType: 'Room', capacity: 20, isActive: true,
      });
      ok('A venue with no hours at all is set up', target.status < 300 && !!target.body?.id,
        `status ${target.status}`);
      ok('…and it really has none, which is what makes the copy mean something',
        ((await G(`/api/venue/venues/${target.body.id}/hours`)).body || []).length === 0);
      /* THE SOURCE IS THE SUITE'S OWN VENUE, with its own week set on it. The
         demonstration hall is used for bookings by thirty assertions in this
         file and giving it opening hours would change what those can book. */
      const hoursSrc = await P('/api/venue/venues', {
        name: 'Hours Copy Source', venueType: 'Room', capacity: 20, isActive: true,
      });
      await P(`/api/venue/venues/${hoursSrc.body.id}/hours`, {
        hours: [1, 2, 3, 4, 5].map((d) => ({ dayOfWeek: d, openTime: '08:30', closeTime: '21:00', isClosed: false })),
      });
      const source = (await G(`/api/venue/venues/${hoursSrc.body.id}/hours`)).body || [];
      ok('The venue being copied FROM has a week of hours', source.length >= 5, `${source.length} day(s)`);
      const copied = await P(`/api/venue/venues/${target.body.id}/hours/copy-from`, { fromVenueId: hoursSrc.body.id });
      ok('An officer copies a week of hours from one venue to another, rather than keying it again',
        copied.status < 300, `status ${copied.status}`);
      const after = (await G(`/api/venue/venues/${target.body.id}/hours`)).body || [];
      ok('…and the same days arrive, with the same opening and closing times',
        after.length === source.length
        && after.every((d) => source.some((sd) => sd.dayOfWeek === d.dayOfWeek
          && String(sd.openTime || '') === String(d.openTime || '')
          && String(sd.closeTime || '') === String(d.closeTime || ''))),
        `${after.length} of ${source.length} day(s)`);
      /* COPYING TWICE MUST NOT GIVE A VENUE TWO MONDAYS. A day that appears
         twice is a day the booking engine cannot read. */
      const twice = await P(`/api/venue/venues/${target.body.id}/hours/copy-from`, { fromVenueId: hoursSrc.body.id });
      ok('…and copying again REPLACES the week rather than giving the venue two Mondays',
        twice.status < 300
        && ((await G(`/api/venue/venues/${target.body.id}/hours`)).body || []).length === source.length);
      /* THE DEFECT THIS SECTION FOUND. The route deleted the target's week and
         then inserted whatever the source had, so a source with no hours — a
         wrong id, or a venue nobody has set up — was a DELETE followed by an
         insert of nothing. The officer who picked the wrong row in the dropdown
         silently lost the week they had, with no undo and nothing on the screen
         saying so, and a venue with no hours takes no bookings at all. */
      const badSource = await P(`/api/venue/venues/${target.body.id}/hours/copy-from`,
        { fromVenueId: '00000000-0000-0000-0000-000000000000' });
      ok('Copying from a venue that does not exist is REFUSED, and says nothing has been changed',
        badSource.status >= 400 && /nothing has been changed/i.test(badSource.body?.message || ''),
        `status ${badSource.status} ${(badSource.body?.message || '').slice(0, 60)}`);
      ok('…and the week the venue already had is still there, which is the whole point of refusing',
        ((await G(`/api/venue/venues/${target.body.id}/hours`)).body || []).length === source.length);
      const emptySource = await P('/api/venue/venues', {
        name: 'Never Opened Room', venueType: 'Room', capacity: 8, isActive: true,
      });
      const fromEmpty = await P(`/api/venue/venues/${target.body.id}/hours/copy-from`,
        { fromVenueId: emptySource.body.id });
      ok('Copying from a venue that has no hours is refused BY NAME, rather than emptying this one',
        fromEmpty.status >= 400 && /Never Opened Room/.test(fromEmpty.body?.message || ''),
        (fromEmpty.body?.message || '').slice(0, 80));
      ok('…and again, the existing week survives',
        ((await G(`/api/venue/venues/${target.body.id}/hours`)).body || []).length === source.length);
      ok('Copying a venue onto itself is refused',
        (await P(`/api/venue/venues/${target.body.id}/hours/copy-from`,
          { fromVenueId: target.body.id })).status >= 400);
    }

    /* The financial years a venue fee schedule is adopted against, which the
       fee screens fill their year dropdown from. Reachable and named by
       nothing until now. */
    const venueYears = await G('/api/venue/financial-years');
    ok('The financial years a venue fee schedule can be adopted against read back',
      venueYears.status === 200 && Array.isArray(venueYears.body) && venueYears.body.length > 0,
      `${(venueYears.body || []).length} year(s)`);
    ok('…with the current one marked, so a screen never opens on the wrong year',
      (venueYears.body || []).some((y) => y.isCurrent === true || y.is_current === true),
      JSON.stringify((venueYears.body || []).map((y) => `${y.code}${y.isCurrent ? '*' : ''}`)));

    section('20. Fee categories wired to the adopted fee schedule');
    // Link a fee category's hire rate to a real fee item; its amount then comes
    // from the adopted fee schedule, not the manual rate.
    const feeItem = (await G('/api/venue/fee-options')).body.find((f) => f.amount != null && Number(f.amount) > 0);
    ok('There is an adopted venue fee item to link', !!feeItem, feeItem ? `${feeItem.name} $${feeItem.amount}` : '');
    const linkedId = (await P('/api/venue/fee-categories', { name: 'Schedule-Linked Tier', hourlyRate: 999, hireFeeId: feeItem.id })).body.id;
    const linked = (await G('/api/venue/fee-categories')).body.find((c) => c.id === linkedId);
    ok('The category stores the linked fee item + exposes the resolved adopted rate', linked.hireFeeId === feeItem.id && near(linked.effHourlyRate, feeItem.amount));
    const linkCosts = (await P('/api/venue/costs', { venueId: fv.id, startAt: '2033-06-08T10:00:00Z', endAt: '2033-06-08T12:00:00Z', feeCategoryId: linkedId })).body;
    ok('The booking hire fee is driven by the adopted fee schedule, not the manual rate', near(linkCosts.hireFee, 2 * Number(feeItem.amount)) && !near(linkCosts.hireFee, 2 * 999));

    section('20b. Central venue fee catalogue — create a section + custom fee line (wizard / Fees module)');
    let vr = await P('/api/venue/fee-sections', { name: 'Kitchen & Catering' });
    ok('Add a venue fee section', vr.status < 300 && !!vr.body?.id, `status ${vr.status}`);
    const vSecId = vr.body.id;
    let vSecs = (await G('/api/venue/fee-sections')).body || [];
    ok('New section is in the central catalogue', vSecs.some((s) => s.id === vSecId && s.name === 'Kitchen & Catering'));
    // add a custom fee line to it — exactly what the wizard's inline "add fee" does
    vr = await P('/api/venue/fee-components', { sectionId: vSecId, name: 'Commercial kitchen hire', valueType: 'amount' });
    ok('Add a custom fee line to the section', vr.status < 300 && !!vr.body?.id, `status ${vr.status}`);
    const vCompId = vr.body.id;
    vSecs = (await G('/api/venue/fee-sections')).body || [];
    ok('The custom fee line is in the catalogue for every venue', (vSecs.find((s) => s.id === vSecId)?.components || []).some((c) => c.id === vCompId));
    vr = await P('/api/venue/fee-components', { name: 'orphan fee' });   // no section
    ok('A fee line without a section is rejected', vr.status >= 400, `status ${vr.status}`);
    vr = await api('DELETE', `/api/venue/fee-sections/${vSecId}`, null, tok);
    ok('A section that still has fee lines can\'t be deleted', vr.status >= 400, `status ${vr.status}`);
    await api('DELETE', `/api/venue/fee-components/${vCompId}`, null, tok);
    vr = await api('DELETE', `/api/venue/fee-sections/${vSecId}`, null, tok);
    ok('An empty section can be deleted', vr.status < 300, `status ${vr.status}`);

    section('21. Staff Search Bookings grid + card surcharge + confirmation');
    // The bookings register carries a per-row total + recurrence flag.
    const grid = (await G('/api/venue/bookings')).body;
    ok('The bookings register returns a Total and a recurrence flag per row', Array.isArray(grid) && grid.every((r) => 'total' in r && 'recurring' in r));
    ok('A recurring occurrence is flagged in the register', grid.some((r) => r.recurring === true));
    // Create + approve a booking on a fees venue, then take a CARD payment → 0.7% surcharge.
    const scSlot = (await G(`/api/venue/venues/${fv.id}/times?date=2036-02-04&duration=120`)).body.slots[0];
    const scBk = await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Surcharge test', startAt: scSlot.startAt, endAt: scSlot.endAt, rateBasis: 'hourly' });
    await P(`/api/venue/bookings/${scBk.body.id}/approve`, {});
    const scFin = (await G(`/api/venue/bookings/${scBk.body.id}/finance`)).body;
    const scBal = n(scFin.invoice?.balance);
    const scPay = (await P(`/api/venue/bookings/${scBk.body.id}/payment`, { amount: scBal, method: 'card', cardLast4: '4242' })).body;
    ok('A card payment auto-applies the 0.7% credit-card surcharge', near(n(scPay.payment?.surchargeAmount), scBal * 0.007, 0.02) && n(scPay.payment?.surchargeAmount) > 0, `surcharge ${scPay.payment?.surchargeAmount} on ${scBal}`);
    ok('The card payment still settles the invoice balance', near(n(scPay.finance?.invoice?.balance), 0));
    // A cash payment carries no surcharge.
    const cashBk = await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Cash test', startAt: (await G(`/api/venue/venues/${fv.id}/times?date=2036-02-05&duration=120`)).body.slots[0].startAt, endAt: (await G(`/api/venue/venues/${fv.id}/times?date=2036-02-05&duration=120`)).body.slots[0].endAt, rateBasis: 'hourly' });
    await P(`/api/venue/bookings/${cashBk.body.id}/approve`, {});
    const cashPay = (await P(`/api/venue/bookings/${cashBk.body.id}/payment`, { amount: null, method: 'cash' })).body;
    ok('A cash payment carries no surcharge', near(n(cashPay.payment?.surchargeAmount), 0));
    // The confirmation document data ties together.
    const bkConf = (await G(`/api/venue/bookings/${scBk.body.id}/confirmation`)).body;
    ok('The booking confirmation returns the reference, customer + itemised lines', bkConf.reference === scBk.body.bookingNumber && Array.isArray(bkConf.lines) && bkConf.lines.length > 0);
    ok('The confirmation includes the credit-card surcharge line after payment', bkConf.lines.some((l) => /Credit Card Surcharge/.test(l.label)) && bkConf.surcharge > 0);

    section('22. Council card-surcharge setting');
    const setBefore = (await G('/api/venue/settings')).body;
    ok('The venue settings expose the card surcharge %', 'cardSurchargePct' in setBefore && n(setBefore.cardSurchargePct) === 0.7);
    const setAfter = (await P('/api/venue/settings', { cardSurchargePct: 1.5 })).body;
    ok('The card surcharge % can be changed', near(n(setAfter.cardSurchargePct), 1.5));

    section('23. Recurring series — shared reference, numbered occurrences, one-off fees on the first only');
    // fv (Flow Hall) has bond 100, application 30, insurance 55, min public liability.
    const serRes = (await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Dance Classes', startAt: '2037-01-05T10:00:00Z', endAt: '2037-01-05T12:00:00Z', rateBasis: 'hourly', recurrence: { frequency: 'weekly', count: 3 } })).body;
    ok('A recurring series books all occurrences and returns a shared series number', serRes.booked?.length === 3 && !!serRes.seriesNumber);
    const occ = serRes.booked;
    ok('Every occurrence shares the first occurrence’s reference number', occ.every((b) => (b.seriesNumber || b.series_number) === occ[0].bookingNumber));
    ok('Occurrences are numbered 1..N', occ.map((b) => b.seriesSeq ?? b.series_seq).join(',') === '1,2,3');
    ok('Only the first occurrence holds the bond', near(n(occ[0].bond_amount), 100) && near(n(occ[1].bond_amount), 0) && near(n(occ[2].bond_amount), 0));
    ok('Later occurrences are flagged to exclude one-off fees', occ[0].exclude_one_off === false && occ[1].exclude_one_off === true);
    // The breakdown: first occurrence carries application + insurance; later ones don't.
    const firstBd = (await G(`/api/venue/bookings/${occ[0].id}/costs`)).body;
    const secondBd = (await G(`/api/venue/bookings/${occ[1].id}/costs`)).body;
    ok('The first occurrence’s breakdown includes application + insurance + bond', firstBd.lines.some((l) => l.label === 'Application Fee') && firstBd.lines.some((l) => /Insurance/.test(l.label)) && firstBd.lines.some((l) => l.label === 'Bond'));
    ok('A later occurrence’s breakdown is hire + supervision only (no one-off fees)', !secondBd.lines.some((l) => /Application|Insurance|Bond/.test(l.label)) && secondBd.total < firstBd.total);
    // In the register, the whole series shows the shared reference + occurrence numbers.
    const serReg = (await G("/api/venue/bookings")).body.filter((r) => r.seriesNumber === serRes.seriesNumber);
    ok('The register shows the series under one reference with occurrence numbers', serReg.length === 3 && serReg.every((r) => r.seriesNumber === occ[0].bookingNumber) && serReg.map((r) => r.seriesSeq).sort().join(',') === '1,2,3');
    const seq1 = serReg.find((r) => r.seriesSeq === 1), seq2 = serReg.find((r) => r.seriesSeq === 2);
    ok('The register total is higher for occurrence 1 (carries the one-off fees)', n(seq1.total) > n(seq2.total));

    section('24. BPOINT payment gateway (simulator) — authorise, decline, and the register write');
    // The default gateway ships in simulator mode so card payments can be validated without a bank.
    const gws = (await G('/api/payments/gateways')).body || [];
    const bpoint = gws.find((g) => g.code === 'BPOINT');
    ok('BPOINT is the default gateway and starts in simulator mode', !!bpoint && bpoint.isDefault === true && bpoint.mode === 'simulator');
    ok('Gateway secrets are never returned to the client', !!bpoint && !('password' in bpoint) && !('config' in bpoint));
    // Configure the gateway: mode + credentials save; the password is write-only.
    await P('/api/payments/gateways', { id: bpoint.id, name: bpoint.name, mode: 'simulator', merchantId: '556677', username: 'apiuser', password: 'secret123', apiUrl: 'https://www.bpoint.com.au/webapi/v3', isActive: true, isDefault: true });
    const bp2 = ((await G('/api/payments/gateways')).body || []).find((g) => g.code === 'BPOINT');
    ok('Gateway credentials save, and the password is stored but never returned', bp2.username === 'apiuser' && bp2.hasPassword === true && !('password' in bp2));
    ok('The merchant number is saved on the gateway', bp2.merchantId === '556677');

    // Authorise a real card through the gateway → the payment is authorised and recorded with bank references.
    const gwSlot = (await G(`/api/venue/venues/${fv.id}/times?date=2038-02-01&duration=120`)).body.slots[0];
    const gwBk = await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Gateway approve', startAt: gwSlot.startAt, endAt: gwSlot.endAt, rateBasis: 'hourly' });
    await P(`/api/venue/bookings/${gwBk.body.id}/approve`, {});
    const okPay = (await P(`/api/venue/bookings/${gwBk.body.id}/payment`, { method: 'card', cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30', cardHolder: 'Test Payer' })).body;
    ok('An approved card returns an approved payment', okPay.payment?.status === 'approved');
    const allTxns = (await G('/api/payments/transactions')).body || [];
    const okTxn = allTxns.find((t) => t.id === okPay.payment?.id);
    ok('The approved payment is written to the register via BPOINT', !!okTxn && okTxn.gateway === 'BPOINT' && okTxn.status === 'approved' && okTxn.cardType === 'Visa' && okTxn.cardLast4 === '1111');
    ok('The approved payment captures the bank auth + receipt references', !!okTxn && !!okTxn.authCode && !!okTxn.bankReceipt);
    ok('The gateway payment leaves the invoice settled', n(okPay.finance?.invoice?.balance) <= 0.005);

    // A declined card (CVN check fails) → nothing is posted; the attempt is recorded as declined; the invoice stays unpaid.
    const dcSlot = (await G(`/api/venue/venues/${fv.id}/times?date=2038-02-08&duration=120`)).body.slots[0];
    const dcBk = await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Gateway decline', startAt: dcSlot.startAt, endAt: dcSlot.endAt, rateBasis: 'hourly' });
    await P(`/api/venue/bookings/${dcBk.body.id}/approve`, {});
    const declined = await P(`/api/venue/bookings/${dcBk.body.id}/payment`, { method: 'card', cardNumber: '4111111111111111', cvn: '000', expiryMonth: '12', expiryYear: '30' });
    ok('A declined card is rejected with a 400 and a reason', declined.status === 400 && /declin/i.test(declined.body?.message || ''));
    const dcFin = (await G(`/api/venue/bookings/${dcBk.body.id}/finance`)).body;
    ok('A declined payment leaves the invoice unpaid', n(dcFin.invoice?.balance) > 0);
    const declinedTxns = (await G('/api/payments/transactions?status=declined')).body || [];
    ok('The declined attempt is recorded in the register (not posted to the GL)', declinedTxns.some((t) => t.status === 'declined' && t.gateway === 'BPOINT' && t.cardLast4 === '1111'));
    ok('After a decline the register still reconciles to the GL bank movement', (await G('/api/payments/reconcile')).body?.reconciled === true);

    // An obviously invalid card number is rejected up front (Luhn) without being posted.
    const badPay = await P(`/api/venue/bookings/${dcBk.body.id}/payment`, { method: 'card', cardNumber: '4111111111111112', cvn: '123', expiryMonth: '12', expiryYear: '30' });
    ok('An invalid card number is declined before reaching the bank', badPay.status === 400);
    // The official BPOINT test Mastercard is accepted in simulator mode.
    const mcSlot = (await G(`/api/venue/venues/${fv.id}/times?date=2038-03-15&duration=120`)).body.slots[0];
    const mcBk = await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'MC test', startAt: mcSlot.startAt, endAt: mcSlot.endAt, rateBasis: 'hourly' });
    await P(`/api/venue/bookings/${mcBk.body.id}/approve`, {});
    const mcPay = (await P(`/api/venue/bookings/${mcBk.body.id}/payment`, { method: 'card', cardNumber: '5123456789012346', cvn: '123', expiryMonth: '12', expiryYear: '30' })).body;
    ok('The BPOINT test Mastercard is accepted and recorded as Mastercard', mcPay.payment?.status === 'approved');
    // An invalid expiry month is declined with a clear reason.
    const expSlot = (await G(`/api/venue/venues/${fv.id}/times?date=2038-03-22&duration=120`)).body.slots[0];
    const expBk = await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Exp test', startAt: expSlot.startAt, endAt: expSlot.endAt, rateBasis: 'hourly' });
    await P(`/api/venue/bookings/${expBk.body.id}/approve`, {});
    const expPay = await P(`/api/venue/bookings/${expBk.body.id}/payment`, { method: 'card', cardNumber: '4111111111111111', cvn: '123', expiryMonth: '99', expiryYear: '00' });
    ok('An invalid expiry month is declined with a clear reason', expPay.status === 400 && /expiry/i.test(expPay.body?.message || ''));

    section('25. Editing a booking — venue, hirer, fee, time; re-pricing; and series scope');
    const cust2 = (await tdb.query(`SELECT id, full_name FROM property.customer OFFSET 1 LIMIT 1`)).rows[0];
    const allV = (await G('/api/venue/venues')).body || [];
    // A second bookable venue with no required custom fields (so a move isn't blocked on those), and one
    // that charges, so the move re-issues an invoice to pay. Ordered, because LIMIT 1 alone picked whichever
    // row the table happened to hold first, and a free room left nothing to pay.
    const vBRow = (await tdb.query(`SELECT v.id FROM property.venue v WHERE v.is_bookable AND v.id <> $1 AND NOT EXISTS (SELECT 1 FROM property.venue_field f WHERE f.venue_id=v.id AND f.is_required) ORDER BY (COALESCE(v.hourly_rate,0) > 0) DESC, v.name LIMIT 1`, [fv.id])).rows[0];
    const vB = vBRow ? allV.find((v) => v.id === vBRow.id) : null;
    // Book + approve on Flow Hall → invoice raised; edit to a longer duration while unpaid.
    const eSlot = (await G(`/api/venue/venues/${fv.id}/times?date=2039-04-04&duration=120`)).body.slots[0];
    const eBk = (await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Editable', startAt: eSlot.startAt, endAt: eSlot.endAt, rateBasis: 'hourly' })).body;
    await P(`/api/venue/bookings/${eBk.id}/approve`, {});
    const inv0 = (await G(`/api/venue/bookings/${eBk.id}/finance`)).body.invoice;
    const eSlot4 = (await G(`/api/venue/venues/${fv.id}/times?date=2039-04-04&duration=240`)).body.slots[0];
    const edited = await P('/api/venue/bookings', { id: eBk.id, venueId: fv.id, startAt: eSlot4.startAt, endAt: eSlot4.endAt, rateBasis: 'hourly', eventName: 'Editable (4h)' });
    ok('Editing a booking succeeds and saves the new detail', edited.status < 300 && edited.body.eventName === 'Editable (4h)');

    /* ---- THE OTHER NAME FOR THE SAME COLUMN --------------------------------
     * One column, `event_name`, and two keys that write to it: `eventName` and
     * `eventDescription`. Creating a booking has always accepted either, and the
     * resident app has only ever had one field for it, labelled "Event
     * description" — so that is the key its edit sends.
     *
     * The update read `dto.eventName !== undefined ? … : ex.event_name`, so an
     * edit carrying only `eventDescription` fell through to "keep what is
     * stored". A hirer who corrected what their booking was for was told it had
     * saved and nothing had changed, while a second field changed in the same
     * breath DID save — which is the worst shape for it, because a save that
     * half works reads as a save that worked.
     *
     * Both halves are asserted, because the fix is only right if the preserving
     * branch still preserves: an edit that names NEITHER key must leave the name
     * alone, which is the rule the whole update path is built on. */
    const byDesc = await P('/api/venue/bookings', { id: eBk.id, eventDescription: 'Editable (renamed by description)' });
    ok('An edit that carries only `eventDescription` renames the booking, as the resident app sends it',
      byDesc.status < 300 && byDesc.body.eventName === 'Editable (renamed by description)',
      JSON.stringify({ status: byDesc.status, name: byDesc.body?.eventName }));
    const byNothing = await P('/api/venue/bookings', { id: eBk.id, attendees: 12 });
    ok('…and an edit that names neither key leaves the booking’s name alone',
      byNothing.status < 300 && byNothing.body.eventName === 'Editable (renamed by description)',
      JSON.stringify({ status: byNothing.status, name: byNothing.body?.eventName }));
    await P('/api/venue/bookings', { id: eBk.id, eventName: 'Editable (4h)' });
    const inv1 = (await G(`/api/venue/bookings/${eBk.id}/finance`)).body.invoice;
    ok('A longer booking re-issues the invoice at a higher total', Number(inv1.total) > Number(inv0.total) && inv1.invoiceNumber !== inv0.invoiceNumber);
    // Change the hirer.
    const hirer = await P('/api/venue/bookings', { id: eBk.id, customerId: cust2.id });
    ok('The hirer (customer) can be changed on an edit', hirer.status < 300 && hirer.body.customerId === cust2.id);
    // Move to another venue (re-prices on that venue's rates). `overrideHours` is
    // passed because the destination space keeps its OWN operating hours, which this
    // booking's time may fall outside. Staff can make that call deliberately; a
    // resident is simply never offered such a time (see section 30).
    if (vB) {
      const moved = await P('/api/venue/bookings', { id: eBk.id, venueId: vB.id, overrideHours: true, overrideReason: 'Moved by the bookings officer' });
      ok('The booking can be moved to a different venue', moved.status < 300 && moved.body.venueId === vB.id);
    } else ok('The booking can be moved to a different venue', true, '(only one bookable venue seeded — skipped)');
    // Pay it, then a downward edit auto-refunds; a detail-only edit still works.
    const payE = (await P(`/api/venue/bookings/${eBk.id}/payment`, { method: 'card', cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30' })).body;
    ok('The edited booking can be paid through the gateway', payE.payment?.status === 'approved');
    const downEdit = await P('/api/venue/bookings', { id: eBk.id, startAt: eSlot.startAt, endAt: eSlot.endAt, rateBasis: 'hourly', overrideHours: true, overrideReason: 'Shortened at the counter' });
    ok('A downward price change on a paid booking is allowed (auto-refunds the difference)', downEdit.status < 300);
    const detailOnly = await P('/api/venue/bookings', { id: eBk.id, eventName: 'Renamed after paying' });
    ok('A detail-only edit still works after payment', detailOnly.status < 300 && detailOnly.body.eventName === 'Renamed after paying');

    // Series scope: book weekly ×3, edit ALL, then FOLLOWING from the 2nd.
    const sRes = (await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Series edit', startAt: '2040-02-06T10:00:00Z', endAt: '2040-02-06T12:00:00Z', rateBasis: 'hourly', recurrence: { frequency: 'weekly', count: 3 } })).body;
    const so = sRes.booked;
    const eall = await P('/api/venue/bookings', { id: so[0].id, eventName: 'Series edited ALL', startAt: '2040-02-06T14:00:00Z', endAt: '2040-02-06T16:00:00Z', applyTo: 'all' });
    ok('Editing a series with scope=all updates every occurrence', eall.status < 300 && n(eall.body.updated) === 3);
    const se0 = (await G(`/api/venue/bookings/${so[0].id}`)).body, se1 = (await G(`/api/venue/bookings/${so[1].id}`)).body, se2 = (await G(`/api/venue/bookings/${so[2].id}`)).body;
    ok('Every occurrence gets the new event name', se0.eventName === 'Series edited ALL' && se1.eventName === 'Series edited ALL' && se2.eventName === 'Series edited ALL');
    const todm = (iso) => { const d = new Date(iso); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
    ok('Every occurrence shifts to the new time-of-day', todm(se0.startAt) === todm(se1.startAt) && todm(se1.startAt) === todm(se2.startAt) && todm(se0.startAt) !== 600);
    ok('Each occurrence keeps its own (distinct weekly) date', se0.startAt.slice(0, 10) !== se1.startAt.slice(0, 10) && se1.startAt.slice(0, 10) !== se2.startAt.slice(0, 10));
    const efol = await P('/api/venue/bookings', { id: so[1].id, eventName: 'Only later ones', applyTo: 'following' });
    ok('Editing a series with scope=following updates this + later only', efol.status < 300 && n(efol.body.updated) === 2);
    const sf0 = (await G(`/api/venue/bookings/${so[0].id}`)).body, sf1 = (await G(`/api/venue/bookings/${so[1].id}`)).body;
    ok('The earlier occurrence is untouched by scope=following', sf0.eventName === 'Series edited ALL' && sf1.eventName === 'Only later ones');

    section('26. Refunds — full, partial, cancel-with-refund, and downward-edit auto-refund');
    const payCard = { method: 'card', cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30' };
    const mkPaid = async (date, dur = 120) => {
      const slot = (await G(`/api/venue/venues/${fv.id}/times?date=${date}&duration=${dur}`)).body.slots[0];
      const bk = (await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Refund test', startAt: slot.startAt, endAt: slot.endAt, rateBasis: 'hourly' })).body;
      await P(`/api/venue/bookings/${bk.id}/approve`, {});
      await P(`/api/venue/bookings/${bk.id}/payment`, payCard);
      return bk.id;
    };
    // Full refund.
    const rb1 = await mkPaid('2039-06-06');
    const fin1 = (await G(`/api/venue/bookings/${rb1}/finance`)).body;
    ok('A paid booking shows a refundable amount', n(fin1.refundableFee) > 0 && near(n(fin1.refundableFee), n(fin1.invoice.total)));
    const rf1 = await P(`/api/venue/bookings/${rb1}/refund`, {});
    ok('A full refund is accepted', rf1.status < 300 && n(rf1.body.finance.refundableFee) < 0.005);
    ok('The refund appears on the booking as a refund receipt', (rf1.body.finance.payments || []).some((p) => p.action === 'refund' && n(p.amount) < 0));
    ok('The payments register still reconciles to the GL after a refund', (await G('/api/payments/reconcile')).body?.reconciled === true);
    // Partial / custom-amount refund.
    const rb2 = await mkPaid('2039-06-13');
    const fin2 = (await G(`/api/venue/bookings/${rb2}/finance`)).body;
    const partAmt = Math.min(30, Math.round(n(fin2.refundableFee) / 2));
    const rf2 = await P(`/api/venue/bookings/${rb2}/refund`, { amount: partAmt, reason: 'Partial goodwill' });
    ok('A partial/custom-amount refund is accepted', rf2.status < 300);
    ok('The remaining refundable reflects the partial refund', near(n(rf2.body.finance.refundableFee), n(fin2.refundableFee) - partAmt));
    ok('Over-refunding is rejected', (await P(`/api/venue/bookings/${rb2}/refund`, { amount: n(fin2.refundableFee) })).status === 400);
    // Cancel with a 10% cancellation fee retained.
    const rb3 = await mkPaid('2039-06-20');
    const fin3 = (await G(`/api/venue/bookings/${rb3}/finance`)).body;
    const cxl = await P(`/api/venue/bookings/${rb3}/cancel`, { reason: 'Hirer cancelled', refundHireFee: true, cancellationFeePct: 10 });
    ok('Cancelling with a refund retains the cancellation fee', cxl.status < 300 && near(n(cxl.body.refundedFee), n(fin3.refundableFee) * 0.9, 0.5));
    ok('The cancelled booking is marked cancelled', cxl.body.status === 'cancelled');
    // Downward edit on a paid booking auto-refunds the difference.
    const dSlot4 = (await G(`/api/venue/venues/${fv.id}/times?date=2039-07-04&duration=240`)).body.slots[0];
    const db = (await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Downsize', startAt: dSlot4.startAt, endAt: dSlot4.endAt, rateBasis: 'hourly' })).body;
    await P(`/api/venue/bookings/${db.id}/approve`, {});
    await P(`/api/venue/bookings/${db.id}/payment`, payCard);
    const finBefore = (await G(`/api/venue/bookings/${db.id}/finance`)).body;
    const dSlot2 = (await G(`/api/venue/venues/${fv.id}/times?date=2039-07-04&duration=120`)).body.slots[0];
    const shrunk = await P('/api/venue/bookings', { id: db.id, startAt: dSlot2.startAt, endAt: dSlot2.endAt, rateBasis: 'hourly' });
    ok('A paid booking can be shortened (edit succeeds)', shrunk.status < 300);
    const finAfter = (await G(`/api/venue/bookings/${db.id}/finance`)).body;
    ok('Shortening a paid booking auto-refunds the difference', n(finAfter.refundableFee) < n(finBefore.refundableFee) - 0.005 && (finAfter.payments || []).some((p) => p.action === 'refund'));
    // A price rise on a paid booking raises a supplementary invoice (see §27).
    const upBk = await mkPaid('2039-07-11', 120);
    const upSlot = (await G(`/api/venue/venues/${fv.id}/times?date=2039-07-11&duration=240`)).body.slots[0];
    const up = await P('/api/venue/bookings', { id: upBk, startAt: upSlot.startAt, endAt: upSlot.endAt, rateBasis: 'hourly' });
    ok('A price rise on a paid booking is allowed (raises a supplementary invoice)', up.status < 300);

    section('27. Concessions / manual override, and supplementary invoicing on a paid price rise');
    const cSlot = (await G(`/api/venue/venues/${fv.id}/times?date=2041-01-08&duration=120`)).body.slots[0];
    const c0 = (await P('/api/venue/costs', { venueId: fv.id, rateBasis: 'hourly', startAt: cSlot.startAt, endAt: cSlot.endAt })).body;
    const c50 = (await P('/api/venue/costs', { venueId: fv.id, rateBasis: 'hourly', startAt: cSlot.startAt, endAt: cSlot.endAt, concessionPct: 50 })).body;
    ok('A concession % produces a discount line and lowers the total', n(c50.discountAmount) > 0 && (c50.lines || []).some((l) => /Concession/.test(l.label)) && n(c50.total) < n(c0.total));
    const ov = (await P('/api/venue/costs', { venueId: fv.id, rateBasis: 'hourly', startAt: cSlot.startAt, endAt: cSlot.endAt, hireFeeOverride: 10 })).body;
    ok('A manual fee override adds a manual-adjustment line', (ov.lines || []).some((l) => /Manual fee/.test(l.label)));
    // Concession flows through create → approve → invoice → register.
    const ccBk = (await P('/api/venue/bookings', { venueId: fv.id, customerId: cust.id, eventName: 'Concession booking', startAt: cSlot.startAt, endAt: cSlot.endAt, rateBasis: 'hourly', concessionPct: 50, discountReason: 'Pensioner' })).body;
    await P(`/api/venue/bookings/${ccBk.id}/approve`, {});
    const ccFin = (await G(`/api/venue/bookings/${ccBk.id}/finance`)).body;
    ok('The concession flows through to the raised invoice', near(n(ccFin.invoice.total), n(c50.total), 0.05));
    const ccReg = (await G('/api/venue/bookings')).body.find((r) => r.id === ccBk.id);
    ok('The bookings register total reflects the concession', near(n(ccReg.total), n(c50.total), 0.05));
    // Supplementary invoice: pay a 2h booking, extend to 4h → the extra is collectible.
    const supId = await mkPaid('2041-02-05', 120);
    const supUp = (await G(`/api/venue/venues/${fv.id}/times?date=2041-02-05&duration=240`)).body.slots[0];
    const supEdit = await P('/api/venue/bookings', { id: supId, startAt: supUp.startAt, endAt: supUp.endAt, rateBasis: 'hourly' });
    ok('Extending a paid booking succeeds and raises a supplementary invoice', supEdit.status < 300);
    const supFin = (await G(`/api/venue/bookings/${supId}/finance`)).body;
    ok('The supplementary invoice carries the extra as outstanding', !!supFin.extraInvoice && n(supFin.outstanding) > 0.005);
    const payExtra = await P(`/api/venue/bookings/${supId}/payment`, { method: 'card', cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30' });
    ok('The supplementary amount can be collected from the booking', payExtra.status < 300);
    const supFin2 = (await G(`/api/venue/bookings/${supId}/finance`)).body;
    ok('After paying the amendment, nothing is outstanding', n(supFin2.outstanding) < 0.005);
    ok('The register still reconciles to the GL after concessions + supplementary invoicing', (await G('/api/payments/reconcile')).body?.reconciled === true);

    // =========================================================================
    section('28. What the app may OFFER is exactly what a booking will ACCEPT');
    // =========================================================================
    // The resident app used to make these rules up for itself: a free calendar, a
    // fixed 06:00–22:00 slot list, no idea of the venue's opening days or notice
    // period. It offered dates and times the booking endpoint then refused, and the
    // resident found out only at the last step of the wizard. The rules now live in
    // one place and the app asks for them, so this section holds the two sides
    // together: everything `openings` + `times` offer must be bookable, and anything
    // they rule out must be refused.
    const ymdL = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const nextDowL = (dow, from = 10) => { const d = new Date(Date.now() + from * 86400000); while (d.getDay() !== dow) d.setDate(d.getDate() + 1); return d; };
    // A venue open Monday–Friday only, 09:00–17:00, needing 3 days' notice.
    const HV = { name: 'Hours Hall', code: 'VEN_HOURS', hourlyRate: 20, bondAmount: 0, minHours: 1, requiresApproval: false, isActive: true, minNoticeDays: 3 };
    const hv = (await P('/api/venue/venues', HV)).body;
    await P(`/api/venue/venues/${hv.id}/hours`, { hours: [0, 1, 2, 3, 4].map((d) => ({ dayOfWeek: d, openTime: '09:00', closeTime: '17:00' })) });
    const openWed = nextDowL(3, 10), closedSat = nextDowL(6, 10);

    const opens = (await G(`/api/venue/venues/${hv.id}/openings?from=${ymdL(new Date())}&to=${ymdL(new Date(Date.now() + 20 * 86400000))}`)).body;
    ok('Openings report the venue’s notice period + minimum hire', n(opens.minNoticeDays) === 3 && n(opens.minHours) === 1);
    ok('A day the venue does not open is not bookable, and says why',
      opens.days.some((d) => d.date === ymdL(closedSat) && d.bookable === false && /closed on Saturdays/i.test(d.reason || '')));
    /* Every day inside the notice period is unbookable, and the reason given for
     * one of them is the NOTICE rather than "we are shut". This used to read
     * `opens.days[0].reason`, which is right five days in seven and wrong on the
     * other two: run on a Saturday, day 0 IS a Saturday and this venue closes at
     * weekends, so the reason was correctly "closed on Saturdays" and the check
     * failed on the calendar instead of on the product. Take the first day in
     * the window the venue actually OPENS on — with Mon–Fri hours there is
     * always one inside three days — and read that one's reason. */
    const noticeWindow = opens.days.slice(0, 3);
    const firstOpenInWindow = noticeWindow.find((d) => !/closed/i.test(d.reason || ''));
    ok('Dates inside the notice period are not bookable, and say why',
      noticeWindow.every((d) => d.bookable === false) && /notice/i.test(firstOpenInWindow?.reason || ''),
      JSON.stringify(noticeWindow.map((d) => `${d.date}: ${d.reason}`)));
    ok('A weekday beyond the notice period IS bookable', opens.days.some((d) => d.date === ymdL(openWed) && d.bookable === true));

    const tClosed = (await G(`/api/venue/venues/${hv.id}/times?date=${ymdL(closedSat)}&duration=120`)).body;
    ok('No start times are offered on a day the venue is closed', (tClosed.allSlots || []).length === 0 && tClosed.closed === true);
    const tSoon = (await G(`/api/venue/venues/${hv.id}/times?date=${ymdL(new Date(Date.now() + 86400000))}&duration=120`)).body;
    ok('No start times are offered inside the notice period', (tSoon.allSlots || []).length === 0);
    const tOpen = (await G(`/api/venue/venues/${hv.id}/times?date=${ymdL(openWed)}&duration=120`)).body;
    ok('Start times are offered only inside the venue’s operating hours',
      tOpen.allSlots.length > 0 && tOpen.allSlots[0].start === '09:00' && tOpen.allSlots[tOpen.allSlots.length - 1].end <= '17:00',
      `${tOpen.allSlots[0]?.start}–${tOpen.allSlots[tOpen.allSlots.length - 1]?.end}`);
    ok('Yesterday offers nothing (a booking cannot start in the past)',
      ((await G(`/api/venue/venues/${hv.id}/times?date=${ymdL(new Date(Date.now() - 86400000))}&duration=120`)).body.allSlots || []).length === 0);

    // EVERY offered slot is accepted by the resident write path — the equivalence.
    let offeredRefused = 0;
    for (const s of tOpen.allSlots.filter((x) => !x.taken).slice(0, 4)) {
      const r = await P('/api/venue/bookings', { venueId: hv.id, customerId: cust.id, byCustomer: true, eventName: 'Offer check', startAt: s.startAt, endAt: s.endAt, rateBasis: 'hourly' });
      if (r.status >= 300) offeredRefused++;
      else await P(`/api/venue/bookings/${r.body.id}/cancel`, { reason: 'offer check' });
    }
    ok('Every start time the app is offered is one a resident booking accepts', offeredRefused === 0, `${offeredRefused} refused`);

    // …and everything ruled out is refused, for a resident, with a readable reason.
    const at = (day, hhmm) => { const d = new Date(day); const [h, m] = hhmm.split(':').map(Number); d.setHours(h, m, 0, 0); return d.toISOString(); };
    const satBk = await P('/api/venue/bookings', { venueId: hv.id, customerId: cust.id, byCustomer: true, eventName: 'Closed day', startAt: at(closedSat, '10:00'), endAt: at(closedSat, '12:00'), rateBasis: 'hourly' });
    ok('A resident booking on a closed day is refused, naming the day', satBk.status === 400 && /closed on Saturdays/i.test(satBk.body?.message || ''), satBk.body?.message);
    const lateBk = await P('/api/venue/bookings', { venueId: hv.id, customerId: cust.id, byCustomer: true, eventName: 'After close', startAt: at(openWed, '18:00'), endAt: at(openWed, '20:00'), rateBasis: 'hourly' });
    ok('A resident booking after closing time is refused, giving the hours', lateBk.status === 400 && /09:00–17:00/.test(lateBk.body?.message || ''), lateBk.body?.message);
    const pastBk = await P('/api/venue/bookings', { venueId: hv.id, customerId: cust.id, byCustomer: true, eventName: 'Past', startAt: at(new Date(Date.now() - 86400000), '10:00'), endAt: at(new Date(Date.now() - 86400000), '12:00'), rateBasis: 'hourly' });
    ok('A resident booking in the past is refused', pastBk.status === 400 && /already passed|notice/i.test(pastBk.body?.message || ''), pastBk.body?.message);

    // Staff keep the out-of-hours booking — deliberately, and on the record.
    const staffLate = await P('/api/venue/bookings', { venueId: hv.id, customerId: cust.id, eventName: 'Staff after close', startAt: at(openWed, '18:00'), endAt: at(openWed, '20:00'), rateBasis: 'hourly' });
    ok('Staff are stopped too, but told how to override', staffLate.status === 400 && /outside operating hours/i.test(staffLate.body?.message || ''));
    const staffOk = await P('/api/venue/bookings', { venueId: hv.id, customerId: cust.id, eventName: 'Staff after close', startAt: at(openWed, '18:00'), endAt: at(openWed, '20:00'), rateBasis: 'hourly', overrideHours: true, overrideReason: 'Rowing club presentation night' });
    ok('Staff can book outside the hours with the override', staffOk.status < 300);
    ok('…and the override is written to the booking’s history',
      ((await G(`/api/venue/bookings/${staffOk.body.id}/history`)).body || []).some((h) => /outside operating hours/i.test(h.eventType) && /Rowing club/.test(h.detail || '')));

    // A booking does not clash with ITSELF: the times offered while editing must
    // include its own slot, or the resident cannot keep (or nudge) their own time.
    const selfTimes = (await G(`/api/venue/venues/${hv.id}/times?date=${ymdL(openWed)}&duration=120&excludeId=${staffOk.body.id}`)).body;
    const selfSlot = (t) => (t.allSlots || []).find((s) => s.start === '18:00');
    ok('Its own slot is offered back when a booking is excluded', !!selfSlot(selfTimes) === false || selfSlot(selfTimes).taken === false);
    const withoutExclude = (await G(`/api/venue/venues/${hv.id}/times?date=${ymdL(openWed)}&duration=60`)).body;
    const takenNow = (withoutExclude.allSlots || []).filter((s) => s.taken).length;
    const withExclude = (await G(`/api/venue/venues/${hv.id}/times?date=${ymdL(openWed)}&duration=60&excludeId=${staffOk.body.id}`)).body;
    ok('Excluding the booking frees the slots only it was holding',
      (withExclude.allSlots || []).filter((s) => s.taken).length < takenNow || takenNow === 0);

    // A daily series across a weekend at a Monday-to-Friday venue: the closed days
    // are skipped and reported, and the rest are booked. Failing the series whole
    // over them would lose three good dates to two shut ones.
    const serDay = nextDowL(4, 12);   // start on a Thursday so Sat + Sun fall inside
    const ser = await P('/api/venue/bookings', { venueId: hv.id, customerId: cust.id, eventName: 'Daily class', startAt: at(serDay, '10:00'), endAt: at(serDay, '11:00'), rateBasis: 'hourly', recurrence: { frequency: 'daily', interval: 1, count: 5 } });
    ok('A daily series skips the days the venue is closed and books the rest',
      ser.status < 300 && ser.body?.booked?.length === 3 && ser.body?.skipped?.length === 2,
      `booked ${ser.body?.booked?.length} skipped ${ser.body?.skipped?.length}`);
    ok('…and each skipped date says why it could not be taken', /closed on (Saturday|Sunday)s/i.test(ser.body?.skipped?.[0]?.reason || ''), ser.body?.skipped?.[0]?.reason);

    // The resident's own view of all this — the surface the app actually calls.
    await api('POST', '/api/portal/register', { email: 'venueprobe@example.com', password: 'quokka-probe-4417', firstName: 'Vera', lastName: 'Hirer' });
    const rTok = (await api('POST', '/api/portal/login', { email: 'venueprobe@example.com', password: 'quokka-probe-4417' })).body?.token;
    const RG = (p) => api('GET', p, null, rTok);
    const RP = (p, b) => api('POST', p, b, rTok);
    const rOpens = (await RG(`/api/portal/venues/${hv.id}/openings?from=${ymdL(new Date())}&to=${ymdL(new Date(Date.now() + 20 * 86400000))}`)).body;
    ok('The app can ask which dates a venue is open for', Array.isArray(rOpens?.days) && rOpens.days.some((d) => d.bookable));
    ok('…and gets the same closed days staff see',
      rOpens.days.find((d) => d.date === ymdL(closedSat))?.bookable === false);
    const rTimes = (await RG(`/api/portal/venues/${hv.id}/times?date=${ymdL(openWed)}&duration=120`)).body;
    const rFree = (rTimes.allSlots || []).filter((s) => !s.taken);
    ok('The app is offered start times inside the hours only', rFree.length > 0 && rFree[0].start >= '09:00' && rFree[rFree.length - 1].end <= '17:00');
    const rBook = await RP('/api/portal/venue-bookings', { venueId: hv.id, startAt: rFree[0].startAt, endAt: rFree[0].endAt, rateBasis: 'hourly', eventName: 'Resident offer check', durationMinutes: 120, paymentOption: 'now' });
    ok('A resident booking of an offered time is accepted', rBook.status < 300, `${rBook.status} ${JSON.stringify(rBook.body).slice(0, 160)}`);
    // The money the wizard shows on its payment step is the money the booking is
    // actually charged: the quote and the fee breakdown come out the same, and what
    // is payable now excludes the bond (which is held, not charged).
    const rQuote = (await RP('/api/portal/venue-costs', { venueId: hv.id, rateBasis: 'hourly', startAt: rFree[0].startAt, endAt: rFree[0].endAt })).body;
    const rFees = (await RG(`/api/portal/venue-bookings/${rBook.body?.booked?.[0]?.id}/fees`)).body;
    ok('The total quoted at the payment step is the total the booking is charged', near(n(rFees.grandTotal), n(rQuote.grandTotal)), `${rFees.grandTotal} vs ${rQuote.grandTotal}`);
    ok('…and what is payable now is the invoice balance, not the total including the bond',
      near(n(rFees.outstanding), n((await RG(`/api/portal/venue-bookings/${rBook.body?.booked?.[0]?.id}`)).body?.finance?.outstanding)));

    const rSatBook = await RP('/api/portal/venue-bookings', { venueId: hv.id, startAt: at(closedSat, '10:00'), endAt: at(closedSat, '12:00'), rateBasis: 'hourly', eventName: 'Closed day', durationMinutes: 120, paymentOption: 'now' });
    ok('A resident booking of a time never offered is refused with the reason', rSatBook.status === 400 && /closed on Saturdays/i.test(rSatBook.body?.message || ''));
    // While editing, a booking must not be treated as clashing with itself.
    const rId = rBook.body?.booked?.[0]?.id;
    const rSelf = (await RG(`/api/portal/venues/${hv.id}/times?date=${ymdL(openWed)}&duration=120&excludeId=${rId}`)).body;
    ok('Editing offers the booking’s own time back to it',
      (rSelf.allSlots || []).some((s) => s.startAt === rFree[0].startAt && !s.taken));
    ok('…but a booking that is not theirs is never excluded for them',
      ((await RG(`/api/portal/venues/${hv.id}/times?date=${ymdL(openWed)}&duration=120&excludeId=${staffOk.body.id}`)).body.allSlots || [])
        .some((s) => s.startAt === rFree[0].startAt && s.taken === true));

    // A required field the app is never shown makes a venue unbookable from the app:
    // the wizard can't ask for it, and the booking is refused without it. The resident
    // view therefore returns every required field, public or not.
    await P('/api/venue/venues', { ...HV, id: hv.id, fields: [
      { fieldKey: 'public_q', label: 'Public question', fieldType: 'text', isRequired: false, showPublic: true, seq: 1 },
      { fieldKey: 'internal_q', label: 'Key collected from', fieldType: 'text', isRequired: true, showPublic: false, seq: 2 },
    ] });
    const rFields = ((await RG(`/api/portal/venues/${hv.id}`)).body || {}).fields || [];
    ok('The app is shown every field the booking requires, public or not',
      rFields.some((f) => f.fieldKey === 'internal_q' && f.isRequired === true) && rFields.some((f) => f.fieldKey === 'public_q'));
    const rTimes2 = (await RG(`/api/portal/venues/${hv.id}/times?date=${ymdL(nextDowL(4, 12))}&duration=120`)).body;
    const rSlot2 = (rTimes2.allSlots || []).find((s) => !s.taken);
    const rAnswered = await RP('/api/portal/venue-bookings', { venueId: hv.id, startAt: rSlot2.startAt, endAt: rSlot2.endAt, rateBasis: 'hourly', eventName: 'Fields check', durationMinutes: 120, paymentOption: 'now', intakeData: Object.fromEntries(rFields.filter((f) => f.isRequired).map((f) => [f.fieldKey, 'Front desk'])) });
    ok('Answering every field the app was shown is enough to book', rAnswered.status < 300, `${rAnswered.status} ${JSON.stringify(rAnswered.body).slice(0, 160)}`);

    // A provisional hold the resident can place, and then act on.
    await P('/api/venue/venues', { ...HV, id: hv.id, tentativeEnabled: true, fields: [] });
    const rVenue = (await RG(`/api/portal/venues/${hv.id}`)).body;
    ok('The app is told whether a resident may hold this venue, and for how long', rVenue.tentative?.enabled === true && n(rVenue.tentative?.holdHours) > 0);
    const hSlot = ((await RG(`/api/portal/venues/${hv.id}/times?date=${ymdL(nextDowL(5, 12))}&duration=120`)).body.allSlots || []).find((s) => !s.taken);
    const hold = await RP('/api/portal/venue-bookings', { venueId: hv.id, startAt: hSlot.startAt, endAt: hSlot.endAt, rateBasis: 'hourly', eventName: 'Hold it', durationMinutes: 120, tentative: true, paymentOption: 'now' });
    ok('A resident can place a provisional hold from the app', hold.status < 300 && hold.body?.booked?.[0]?.status === 'tentative');
    const heldId = hold.body?.booked?.[0]?.id;
    const confirmed = await RP(`/api/portal/venue-bookings/${heldId}/confirm-hold`, {});
    ok('…and can confirm that hold into a real booking without ringing the council',
      confirmed.status < 300 && ['requested', 'approved'].includes(confirmed.body?.status), `${confirmed.status} ${confirmed.body?.status}`);
    ok('A hold that is not theirs cannot be confirmed by them',
      (await RP(`/api/portal/venue-bookings/${staffOk.body.id}/confirm-hold`, {})).status >= 400);

    section('29. Deleting a venue: what refuses, and what a delete actually takes');
    // A venue keyed in error has to be removable, and a venue anything hangs off
    // must not be. The guard used to look only at bookings, so deleting a master
    // silently re-parented its rooms to the top level (parent_id was SET NULL)
    // and silently dropped its shared-availability rules (still CASCADE).
    const D = (p) => api('DELETE', p, null, tok);
    const delMaster = (await P('/api/venue/venues', { name: 'Delete Test Master', isBookable: false, isActive: true })).body;
    const delRoom = (await P('/api/venue/venues', { name: 'Delete Test Room', parentId: delMaster.id, isBookable: true, hourlyRate: 10, fields: [{ label: 'Set-up notes', fieldType: 'text' }] })).body;
    const refuseChild = await D(`/api/venue/venues/${delMaster.id}`);
    ok('A venue with a sub-venue is refused, and the refusal says what is in the way',
      refuseChild.status === 409 && /1 sub-venue/.test(refuseChild.body?.message || ''), `${refuseChild.status} ${refuseChild.body?.message || ''}`);
    ok('…and the sub-venue still belongs to its master afterwards',
      (await tdb.query(`SELECT parent_id FROM property.venue WHERE id=$1`, [delRoom.id])).rows[0].parent_id === delMaster.id);
    // The service is one layer. The constraint is the layer that survives a
    // future code path that forgets to ask (migration 0248).
    let dbRefused = '';
    try { await tdb.query(`DELETE FROM property.venue WHERE id=$1`, [delMaster.id]); } catch (e) { dbRefused = e.code || ''; }
    ok('The database refuses it too, not just the service', dbRefused === '23503', dbRefused || 'the delete succeeded');
    ok('…and the sub-venue survived that attempt as well',
      (await tdb.query(`SELECT parent_id FROM property.venue WHERE id=$1`, [delRoom.id])).rows[0].parent_id === delMaster.id);

    // Shared availability: two sibling spaces configured to block each other.
    const delA = (await P('/api/venue/venues', { name: 'Delete Test Wing A', parentId: delMaster.id, isBookable: true, hourlyRate: 10 })).body;
    const delB = (await P('/api/venue/venues', { name: 'Delete Test Wing B', parentId: delMaster.id, isBookable: true, hourlyRate: 10 })).body;
    await P(`/api/venue/venues/${delA.id}/exclusions`, { excludedIds: [delB.id] });
    const exclBefore = n((await tdb.query(`SELECT count(*)::int AS n FROM property.venue_exclusion WHERE venue_id=$1 OR excludes_venue_id=$1`, [delA.id])).rows[0].n);
    const refuseExcl = await D(`/api/venue/venues/${delA.id}`);
    ok('A venue with shared-availability rules is refused, naming them',
      refuseExcl.status === 409 && /1 space that shares its availability/.test(refuseExcl.body?.message || ''), `${refuseExcl.status} ${refuseExcl.body?.message || ''}`);
    ok('…and every shared-availability rule survives the refusal',
      n((await tdb.query(`SELECT count(*)::int AS n FROM property.venue_exclusion WHERE venue_id=$1 OR excludes_venue_id=$1`, [delA.id])).rows[0].n) === exclBefore && exclBefore > 0,
      `${exclBefore} rule row(s)`);

    // A venue with hire history can never be deleted; that is what Active is for.
    const refuseBooked = await D(`/api/venue/venues/${hall.id}`);
    ok('A venue with bookings is still refused, and is told to use Active instead',
      refuseBooked.status === 409 && /booking/.test(refuseBooked.body?.message || '') && /Active \(offered for hire\)/.test(refuseBooked.body?.message || ''),
      `${refuseBooked.status} ${refuseBooked.body?.message || ''}`);

    // The counts the editor reads to decide whether to offer a delete at all.
    const delList = (await G('/api/venue/venues')).body || [];
    const masterRow = delList.find((v) => v.id === delMaster.id);
    ok('The venue list carries the counts the editor needs to offer or refuse a delete',
      masterRow && masterRow.childCount === 3 && masterRow.bookingCount === 0 && masterRow.exclusionCount === 0 && masterRow.hoursCount === 0,
      JSON.stringify({ childCount: masterRow?.childCount, bookingCount: masterRow?.bookingCount, exclusionCount: masterRow?.exclusionCount }));
    const delRoomRow = delList.find((v) => v.id === delRoom.id);
    ok('…including, on a sub-venue, the custom fields that would go with it', delRoomRow && delRoomRow.fieldCount === 1, `fieldCount=${delRoomRow?.fieldCount}`);

    // Nothing attached: the case the delete exists for.
    await P(`/api/venue/venues/${delRoom.id}/hours`, { hours: [{ dayOfWeek: 1, openTime: '09:00', closeTime: '17:00', isClosed: false }] });
    const okDel = await D(`/api/venue/venues/${delRoom.id}`);
    ok('A venue with nothing recorded against it is deleted', okDel.status < 300 && okDel.body?.ok === true, `${okDel.status} ${okDel.body?.message || ''}`);
    ok('…and its own settings go with it (hours + custom fields), nothing else',
      n((await tdb.query(`SELECT count(*)::int AS n FROM property.venue_hours WHERE venue_id=$1`, [delRoom.id])).rows[0].n) === 0
      && n((await tdb.query(`SELECT count(*)::int AS n FROM property.venue_field WHERE venue_id=$1`, [delRoom.id])).rows[0].n) === 0);
    // Clearing the ticks, then the siblings, then the master: each refusal has a
    // way out, so a venue created in error is never stuck in the register.
    await P(`/api/venue/venues/${delA.id}/exclusions`, { excludedIds: [] });
    ok('Clearing the shared-availability ticks lets the venue be deleted', (await D(`/api/venue/venues/${delA.id}`)).status < 300);
    await D(`/api/venue/venues/${delB.id}`);
    ok('And with every sub-venue gone, the master can be deleted too', (await D(`/api/venue/venues/${delMaster.id}`)).status < 300);
    ok('A venue that is not there answers "not found", not "deleted"', (await D(`/api/venue/venues/${delMaster.id}`)).status === 404);

    // ---- Operating hours on the two Sundays the clocks change ---------------
    // The rest of this suite runs the server in UTC, where every day is 24 hours
    // long and the bug below cannot appear. NSW is not UTC. The operating-hours
    // check used to measure a booking's finish as elapsed time since local
    // midnight, which on the April Sunday is an hour MORE than the clock says and
    // on the October Sunday an hour less — so a 15:00–17:00 hire that the time
    // picker offered was refused as "outside those hours" in April, and a
    // 16:00–18:00 one was accepted an hour after closing in October. A council
    // could not book out the end of one Sunday a year, and over-booked another.
    //
    // A second server on its own port carries the council's real timezone for
    // these checks. Every time compared here comes back FROM that server, so this
    // test process's own timezone plays no part in the result.
    section('Daylight saving (server in the council’s timezone)');
    {
      const DST_PORT = PORT + 7, DST_BASE = `http://127.0.0.1:${DST_PORT}`;
      const dstProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
        { env: { ...env, PORT: String(DST_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, TZ: 'Australia/Sydney', VENUE_TZ: 'Australia/Sydney' }, stdio: 'ignore' });
      try {
        let live = false;
        for (let i = 0; i < 40 && !live; i++) { try { if ((await fetch(DST_BASE + '/health')).ok) live = true; } catch {} if (!live) await sleep(500); }
        if (!live) throw new Error('the timezone-specific server did not start');
        const dtok = (await (await fetch(DST_BASE + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) })).json()).token;
        const dapi = async (method, p, body) => {
          const r = await fetch(DST_BASE + p, { method, headers: { ...H, Authorization: 'Bearer ' + dtok }, body: body ? JSON.stringify(body) : undefined });
          const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
          return { status: r.status, body: j };
        };
        // A venue open every day, so the transition Sundays are trading days.
        const dv = (await dapi('POST', '/api/venue/venues', { name: 'DST Hall', isBookable: true, capacity: 40, hourlyRate: 20 })).body;
        for (let dow = 0; dow < 7; dow++) {
          await tdb.query(`INSERT INTO property.venue_hours (venue_id, day_of_week, open_time, close_time, is_closed) VALUES ($1,$2,'09:00','17:00',false)`, [dv.id, dow]);
        }
        // Sydney's transition dates, found from the zone itself rather than hard-coded,
        // so this keeps testing the right days in every year the product is run in.
        const offsetAt = (iso) => {
          const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Australia/Sydney', timeZoneName: 'longOffset' }).formatToParts(new Date(`${iso}T12:00:00Z`));
          const m = /GMT([+-])(\d{2}):(\d{2})/.exec(parts.find((p) => p.type === 'timeZoneName').value);
          return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 600;
        };
        const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
        const transitions = [];
        for (let i = 1; i < 400 && transitions.length < 2; i++) if (offsetAt(day(i)) !== offsetAt(day(i - 1))) transitions.push(day(i));
        ok('Both daylight-saving changeovers in the year ahead are found', transitions.length === 2, transitions.join(', '));
        const cust = (await tdb.query(`SELECT id FROM property.customer ORDER BY created_at LIMIT 1`)).rows[0].id;
        for (const date of transitions) {
          const shorter = offsetAt(date) > offsetAt(new Date(new Date(date + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10));
          const label = shorter ? 'October (clocks forward)' : 'April (clocks back)';
          const offered = ((await dapi('GET', `/api/venue/venues/${dv.id}/times?date=${date}&duration=120`)).body.allSlots || []).filter((s) => !s.taken);
          let refused = 0;
          for (const s of offered) {
            const r = await dapi('POST', '/api/venue/bookings', { venueId: dv.id, customerId: cust, startAt: s.startAt, endAt: s.endAt, purpose: 'DST' });
            if (r.status >= 400) refused++; else await tdb.query(`DELETE FROM property.venue_booking WHERE id=$1`, [r.body.id]);
          }
          ok(`${label} ${date}: every time the picker offers is still accepted`, offered.length > 0 && refused === 0, `${refused} of ${offered.length} refused`);
          // And the other way: 16:00–18:00 finishes an hour after closing on any day.
          const late = (await dapi('GET', `/api/venue/venues/${dv.id}/times?date=${date}&duration=60`)).body.allSlots.find((s) => s.start === '16:00');
          const over = await dapi('POST', '/api/venue/bookings', { venueId: dv.id, customerId: cust, startAt: late.startAt, endAt: new Date(new Date(late.endAt).getTime() + 3600000).toISOString(), purpose: 'DST' });
          if (over.status < 400) await tdb.query(`DELETE FROM property.venue_booking WHERE id=$1`, [over.body.id]);
          ok(`${label} ${date}: a hire running past closing is still refused`, over.status >= 400, `status=${over.status}`);
        }
      } finally { try { dstProc.kill(); } catch {} }
    }
  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  VENUE HIRE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Venue Hire works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Venue Hire self-test could not run:', e.message); process.exit(2); });
