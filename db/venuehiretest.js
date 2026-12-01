/* =============================================================================
 * venuehiretest.js: venue hire terms by hirer type with versions and recorded
 * acceptance, pricing rules, bookable resources with availability, closures
 * that cancel and refund, change rules and requests, and direct confirmation
 * rules (migration 0397; M18 BR-01 to BR-04, BR-06, BR-07, BR-17).
 *
 * Routes this suite names:
 *   POST   /api/venue/hire/bookings/:id/copy
 *   GET    /api/venue/hire/terms
 *   POST   /api/venue/hire/terms
 *   GET    /api/venue/hire/terms/for
 *   GET    /api/venue/hire/bookings/:id/terms
 *   POST   /api/venue/hire/bookings/:id/terms
 *   GET    /api/venue/hire/pricing-rules
 *   POST   /api/venue/hire/pricing-rules
 *   GET    /api/venue/hire/resources
 *   POST   /api/venue/hire/resources
 *   GET    /api/venue/hire/resources/schedule
 *   GET    /api/venue/hire/bookings/:id/resources
 *   PUT    /api/venue/hire/bookings/:id/resources
 *   GET    /api/venue/hire/closures
 *   POST   /api/venue/hire/closures
 *   GET    /api/venue/hire/closures/:id/preview
 *   POST   /api/venue/hire/closures/:id/apply
 *   GET    /api/venue/hire/change-rules
 *   POST   /api/venue/hire/change-rules
 *   GET    /api/venue/hire/changes
 *   POST   /api/venue/hire/bookings/:id/changes
 *   POST   /api/venue/hire/changes/:id/apply
 *   POST   /api/venue/hire/changes/:id/decline
 *   GET    /api/venue/hire/approval-rules
 *   POST   /api/venue/hire/approval-rules
 *   GET    /api/portal/venues/:id/booking-terms
 *   POST   /api/portal/venue-bookings/:id/changes
 *   GET    /api/portal/venue-bookings/:id/changes
 *   GET    /api/portal/venue-bookings/:id/terms
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_venuehiretest';
const PORT = 4303;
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
  console.log('LGERP venue hire rules self-test, building a throwaway test database…');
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
    const P = (p, b, t = gloria) => api('POST', p, b, t), G = (p, t = gloria) => api('GET', p, null, t);
    const day = (offset, dow) => { const d = new Date(); d.setDate(d.getDate() + offset); while (d.getDay() !== dow) d.setDate(d.getDate() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    /* Times are the COUNCIL's wall clock (crm-2026-11-05d): the venue module
       now reads hours, weekdays and pricing windows in Australia/Sydney
       whatever the server's time zone, so a Saturday 18:00 here is 18:00 in
       Sydney, not 18:00 on whatever clock this test happens to run on. */
    const at = (date, hm) => {
      const [y, mo, d] = date.split('-').map(Number); const [h, mi] = hm.split(':').map(Number);
      const guess = Date.UTC(y, mo - 1, d, h, mi);
      const off = (t) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Australia/Sydney', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(t)).map((x) => [x.type, x.value])); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - t; };
      let t = guess - off(guess); t = guess - off(t);
      return new Date(t).toISOString();
    };
    const sat = day(60, 6), wed = day(60, 3), wed2 = day(75, 3), wed3 = day(90, 3);

    const community = (await P('/api/venue/fee-categories', { name: 'Community group', hourlyRate: 50 })).body?.id;
    const commercial = (await P('/api/venue/fee-categories', { name: 'Commercial hirer', hourlyRate: 100 })).body?.id;
    const V = (await P('/api/venue/venues', { name: 'Hire Rules Hall', hourlyRate: 50, bondAmount: 0 })).body;
    ok('A venue and two hirer types to work with', !!(community && commercial && V?.id));
    const cust = (await tdb.query(`SELECT id FROM property.customer LIMIT 1`)).rows[0].id;

    section('1. Terms by venue and hirer type, with versions (BR-01, BR-06)');
    ok('Terms need a title and wording', (await P('/api/venue/hire/terms', { title: 'x' })).status === 400);
    r = await P('/api/venue/hire/terms', { title: 'Council hire conditions', body: 'Leave the hall as you found it.' });
    ok('The council sets terms for every venue', r.status < 300 && r.body.version === 1);
    r = await P('/api/venue/hire/terms', { venueId: V.id, feeCategoryId: commercial, title: 'Commercial hire of Hire Rules Hall', body: 'Commercial hirers carry $20m public liability.' });
    ok('…and different terms for a commercial hirer of this venue', r.status < 300);
    r = await P('/api/venue/hire/terms', { venueId: V.id, feeCategoryId: commercial, title: 'Commercial hire of Hire Rules Hall', body: 'Commercial hirers carry $20m public liability and a security plan.' });
    const commTerms = r.body;
    ok('A change is a new version', commTerms.version === 2);
    r = await G(`/api/venue/hire/terms/for?venueId=${V.id}&feeCategoryId=${commercial}`);
    ok('A commercial hirer of this venue is shown the commercial terms, current version', r.body?.id === commTerms.id && /security plan/.test(r.body.body));
    r = await G(`/api/venue/hire/terms/for?venueId=${V.id}&feeCategoryId=${community}`);
    ok('A community hirer of the same venue is shown the council\'s terms', r.body?.title === 'Council hire conditions');
    r = await G('/api/venue/hire/terms');
    ok('Every version is kept on record, only one current for each venue and hirer type', r.body.filter((t) => t.title === 'Commercial hire of Hire Rules Hall').length === 2 && r.body.filter((t) => t.title === 'Commercial hire of Hire Rules Hall' && t.isCurrent).length === 1);

    section('2. Pricing rules (BR-02)');
    ok('A surcharge needs a window', (await P('/api/venue/hire/pricing-rules', { name: 'X', kind: 'surcharge', percent: 10 })).status === 400);
    ok('A discount is for a hirer type', (await P('/api/venue/hire/pricing-rules', { name: 'X', kind: 'discount', percent: 10 })).status === 400);
    await P('/api/venue/hire/pricing-rules', { venueId: V.id, name: 'Minimum hire of 3 hours', kind: 'minimum', hours: 3 });
    await P('/api/venue/hire/pricing-rules', { venueId: V.id, name: 'Weekend evening rate', kind: 'surcharge', daysOfWeek: [0, 6], timeFrom: '18:00', timeTo: '23:59', percent: 50 });
    await P('/api/venue/hire/pricing-rules', { venueId: V.id, name: 'Full day package', kind: 'package', hours: 8, amount: 300 });
    r = await P('/api/venue/hire/pricing-rules', { name: 'Community group discount', kind: 'discount', feeCategoryId: community, percent: 10 });
    ok('Rules are set: a minimum, a weekend evening surcharge, a package and a hirer-type discount', r.status < 300 && (await G('/api/venue/hire/pricing-rules')).body.length === 4);
    r = await P('/api/venue/costs', { venueId: V.id, feeCategoryId: commercial, startAt: at(sat, '18:00'), endAt: at(sat, '20:00'), rateBasis: 'hourly' });
    const L = (x, label) => (x.lines || []).find((l) => l.label === label);
    ok('A Saturday evening is priced at the weekend evening rate by itself', near(L(r.body, 'Weekend evening rate')?.amount, 100), JSON.stringify(r.body.lines));
    ok('A two hour booking with a three hour minimum is charged three hours, with the reason shown', near(L(r.body, 'Minimum hire of 3 hours')?.amount, 100) && /Minimum hire of 3 hours; 2 booked/.test(L(r.body, 'Minimum hire of 3 hours').note));
    ok('…and the hire is the sum', near(r.body.hireFee, 400), `${r.body.hireFee}`);
    r = await P('/api/venue/costs', { venueId: V.id, feeCategoryId: community, startAt: at(wed, '10:00'), endAt: at(wed, '11:00'), rateBasis: 'hourly' });
    ok('A community group has its discount after the minimum', near(r.body.hireFee, 135) && near(L(r.body, 'Community group discount')?.amount, -15), JSON.stringify(r.body.lines));
    ok('…and no weekend surcharge on a Wednesday morning', !L(r.body, 'Weekend evening rate'));
    r = await P('/api/venue/costs', { venueId: V.id, feeCategoryId: commercial, startAt: at(wed, '08:00'), endAt: at(wed, '17:00'), rateBasis: 'hourly' });
    ok('A full day is the package price when that is cheaper', near(r.body.hireFee, 300) && near(L(r.body, 'Full day package')?.amount, -600), JSON.stringify(r.body.lines));

    section('3. Resources with availability (BR-03)');
    const mic = (await P('/api/venue/hire/resources', { venueId: V.id, name: 'Microphone', category: 'av', quantity: 10, unitPrice: 15, priceBasis: 'booking' })).body?.id;
    const tech = (await P('/api/venue/hire/resources', { venueId: V.id, name: 'AV technician', category: 'staff', quantity: 1, unitPrice: 80, priceBasis: 'hour', staffOnly: true })).body?.id;
    ok('A resource needs a name', (await P('/api/venue/hire/resources', { quantity: 1 })).status === 400);
    ok('Resources are registered with their quantity and price', !!mic && !!tech && (await G(`/api/venue/hire/resources?venueId=${V.id}`)).body.length === 2);
    const b1 = (await P('/api/venue/bookings', { venueId: V.id, customerId: cust, eventName: 'Conference', startAt: at(wed2, '10:00'), endAt: at(wed2, '14:00'), rateBasis: 'hourly', feeCategoryId: commercial })).body;
    const b2 = (await P('/api/venue/bookings', { venueId: V.id, customerId: cust, eventName: 'Workshop', startAt: at(wed2, '15:00'), endAt: at(wed2, '17:00'), rateBasis: 'hourly', feeCategoryId: commercial, overrideConflict: true })).body;
    ok('Two bookings on the same day', !!b1?.id && !!b2?.id, JSON.stringify(b2).slice(0, 200));
    r = await api('PUT', `/api/venue/hire/bookings/${b1.id}/resources`, { items: [{ resourceId: mic, quantity: 6 }, { resourceId: tech, quantity: 1 }] }, gloria);
    ok('Staff add six microphones and the technician', r.status < 300 && r.body.resources.length === 2, JSON.stringify(r.body).slice(0, 200));
    const b3 = (await P('/api/venue/bookings', { venueId: (await P('/api/venue/venues', { name: 'Hire Rules Annex', hourlyRate: 20, bondAmount: 0 })).body.id, customerId: cust, eventName: 'Overlap', startAt: at(wed2, '12:00'), endAt: at(wed2, '13:00'), rateBasis: 'hourly' })).body;
    await tdb.query(`UPDATE property.venue_resource SET venue_id=NULL WHERE id=$1`, [mic]);
    r = await api('PUT', `/api/venue/hire/bookings/${b3.id}/resources`, { items: [{ resourceId: mic, quantity: 5 }] }, gloria);
    ok('An overlapping booking cannot take more microphones than are left, and says how many are free', r.status === 409 && /4 of 10 free/.test(msgOf(r)), msgOf(r));
    r = await api('PUT', `/api/venue/hire/bookings/${b3.id}/resources`, { items: [{ resourceId: mic, quantity: 4 }] }, gloria);
    ok('…but can take the four that are', r.status < 300);
    r = await api('PUT', `/api/venue/hire/bookings/${b2.id}/resources`, { items: [{ resourceId: mic, quantity: 10 }] }, gloria);
    ok('A booking that does not overlap can have all ten', r.status < 300, msgOf(r));
    r = await G(`/api/venue/bookings/${b1.id}/costs`);
    ok('The resources are on the quote, priced per booking and per hour', near(L(r.body, 'Microphone x 6')?.amount, 90) && near(L(r.body, 'AV technician x 1')?.amount, 320) && near(r.body.resourceFee, 410), JSON.stringify(r.body.lines));
    const ap = await P(`/api/venue/bookings/${b1.id}/approve`, {});
    const invLines = (await tdb.query(`SELECT description FROM property.ar_invoice_line WHERE invoice_id=$1`, [ap.body?.feeInvoiceId])).rows.map((x) => x.description);
    ok('…and on the invoice approval raises', invLines.some((d) => /Microphone x 6/.test(d)) && invLines.some((d) => /AV technician/.test(d)), JSON.stringify(invLines));
    r = await G(`/api/venue/hire/bookings/${b1.id}/resources`);
    ok('The booking lists its resources', r.body.some((x) => x.name === 'Microphone' && x.quantity === 6));
    r = await G(`/api/venue/hire/resources/schedule?from=${wed2}&to=${wed2}`);
    ok('The events team sees what is booked of each resource that day', r.body.filter((x) => x.resource === 'Microphone').length === 3);
    const plusD = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    const clashDay = plusD(wed3, 49);
    await P('/api/venue/bookings', { venueId: V.id, customerId: cust, eventName: 'Already there', startAt: at(clashDay, '11:00'), endAt: at(clashDay, '12:00'), rateBasis: 'hourly' });
    ok('A copy needs a date', (await P(`/api/venue/hire/bookings/${b1.id}/copy`, { dates: [] })).status === 400);
    r = await P(`/api/venue/hire/bookings/${b1.id}/copy`, { dates: [plusD(wed3, 35), plusD(wed3, 42), clashDay] });
    ok('A booking is copied to new dates with its venue, times, hirer and resources (BR-20)', r.status < 300 && r.body.made.length === 2 && r.body.refused.length === 1, JSON.stringify(r.body).slice(0, 300));
    ok('…a date that clashes is refused with the reason, and the others are still made', /already booked|clash|overlap|conflict/i.test(r.body.refused[0]?.why || ''), r.body.refused[0]?.why);
    const copyId = r.body.made[0]?.id;
    const cb = (await tdb.query(`SELECT event_name, to_char(start_at AT TIME ZONE 'Australia/Sydney','HH24:MI') AS st, customer_id FROM property.venue_booking WHERE id=$1`, [copyId])).rows[0];
    ok('…the copy keeps the event, the times and the hirer', cb?.event_name === 'Conference' && cb?.st === '10:00' && cb?.customer_id === cust, JSON.stringify(cb));
    r = await G(`/api/venue/hire/bookings/${copyId}/resources`);
    ok('…and its resources, priced at today\'s rates', r.body.some((x) => x.name === 'Microphone' && x.quantity === 6) && near(L((await G(`/api/venue/bookings/${copyId}/costs`)).body, 'Microphone x 6')?.amount, 90));

    section('4. A resident books: terms, resources and direct confirmation (BR-01, BR-03, BR-06, BR-17)');
    const reg = await api('POST', '/api/portal/register', { email: 'hirer@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Hana', lastName: 'Hirer' });
    const tok = reg.body?.token;
    r = await api('GET', `/api/portal/venues/${V.id}/booking-terms?feeCategoryId=${community}`, null, tok);
    ok('The resident is shown the terms for their hirer type and the resources they may add, not the staff-only ones', r.body?.terms?.title === 'Council hire conditions' && r.body.resources.some((x) => x.name === 'Microphone') && !r.body.resources.some((x) => x.name === 'AV technician'), JSON.stringify(r.body).slice(0, 300));
    const termsId = r.body.terms.id;
    const base = { venueId: V.id, feeCategoryId: community, rateBasis: 'hourly', eventName: 'Choir practice', durationMinutes: 180, paymentOption: 'now' };
    r = await api('POST', '/api/portal/venue-bookings', { ...base, startAt: at(wed3, '09:00'), endAt: at(wed3, '12:00') }, tok);
    ok('A booking without accepting the terms is refused, naming them', r.status === 400 && /Council hire conditions/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/portal/venue-bookings', { ...base, startAt: at(wed3, '09:00'), endAt: at(wed3, '12:00'), acceptedTermsId: termsId, resources: [{ resourceId: tech, quantity: 1 }] }, tok);
    ok('A resident cannot book a staff-only resource', r.status === 403, msgOf(r));
    const before = Number(await val(`SELECT count(*) FROM property.venue_booking WHERE event_name='Choir practice' AND status<>'cancelled'`));
    ok('…and the booking it would have made is not left behind', before === 0);
    await api('PUT', `/api/venue/hire/bookings/${b2.id}/resources`, { items: [] }, gloria);
    await tdb.query(`UPDATE property.venue SET requires_approval=true WHERE id=$1`, [V.id]);
    r = await P('/api/venue/hire/approval-rules', { venueId: V.id, feeCategoryId: community, maxAttendees: 50, note: 'Community groups of up to 50 are confirmed straight away' });
    ok('A direct confirmation rule needs at least one condition', (await P('/api/venue/hire/approval-rules', {})).status === 400);
    ok('A rule confirms community groups of up to 50 without an officer', r.status < 300);
    r = await api('POST', '/api/portal/venue-bookings', { ...base, attendees: 30, startAt: at(wed3, '09:00'), endAt: at(wed3, '12:00'), acceptedTermsId: termsId, resources: [{ resourceId: mic, quantity: 2 }] }, tok);
    const mine = r.body?.booked?.[0];
    ok('Thirty people: the booking is confirmed straight away, terms accepted, microphones on it', r.status < 300 && mine && mine.status === 'approved', JSON.stringify(r.body).slice(0, 300));
    ok('The version accepted is kept on the booking, with when and from where', Number(await val(`SELECT count(*) FROM property.venue_booking_terms WHERE booking_id=$1 AND version=1 AND accepted_ip IS NOT NULL`, [mine.id])) === 1);
    r = await api('GET', `/api/portal/venue-bookings/${mine.id}/terms`, null, tok);
    ok('The resident can read back the terms they accepted', r.status === 200 && r.body[0].title === 'Council hire conditions' && r.body[0].version === 1);
    r = await G(`/api/venue/hire/bookings/${mine.id}/terms`);
    ok('Staff see who accepted which version', r.body[0].acceptedByHirer && r.body[0].version === 1);
    ok('The invoice raised carries the microphones', (await tdb.query(`SELECT l.description FROM property.ar_invoice_line l JOIN property.venue_booking b ON b.fee_invoice_id=l.invoice_id WHERE b.id=$1`, [mine.id])).rows.some((x) => /Microphone x 2/.test(x.description)));
    r = await api('POST', '/api/portal/venue-bookings', { ...base, attendees: 80, startAt: at(wed3, '13:00'), endAt: at(wed3, '16:00'), acceptedTermsId: termsId }, tok);
    ok('Eighty people: it waits for an officer', r.status < 300 && r.body.booked[0].status === 'requested', JSON.stringify(r.body).slice(0, 200));
    const big = r.body.booked[0];
    r = await P(`/api/venue/hire/bookings/${big.id}/terms`, { termsId: commTerms.id });
    ok('Staff cannot record acceptance of terms that are not the current ones for the booking', r.status === 400);

    section('5. Changes under the venue\'s rules (BR-07)');
    ok('A change rule is for a known kind of change', (await P('/api/venue/hire/change-rules', { changeType: 'colour' })).status === 400);
    await P('/api/venue/hire/change-rules', { venueId: V.id, changeType: 'date_time', feeAmount: 25, minNoticeDays: 14, autoApprove: true });
    await P('/api/venue/hire/change-rules', { venueId: V.id, changeType: 'attendees', feeAmount: 0, minNoticeDays: 0, autoApprove: false });
    ok('Change rules are set', (await G('/api/venue/hire/change-rules')).body.length === 2);
    r = await api('POST', `/api/portal/venue-bookings/${mine.id}/changes`, { changeType: 'date_time', startAt: at(wed3, '10:00'), endAt: at(wed3, '13:00') }, tok);
    ok('A time change with enough notice is made at once, with its fee raised', r.status < 300 && r.body.status === 'applied' && !!r.body.feeInvoiceId, JSON.stringify(r.body));
    ok('…the booking has the new time', new Date(await val(`SELECT start_at FROM property.venue_booking WHERE id=$1`, [mine.id])).toISOString() === at(wed3, '10:00'));
    ok('…and the fee is its own invoice line', (await tdb.query(`SELECT description FROM property.ar_invoice_line WHERE invoice_id=$1`, [r.body.feeInvoiceId])).rows.some((x) => /Change fee/.test(x.description)));
    r = await api('POST', `/api/portal/venue-bookings/${mine.id}/changes`, { changeType: 'attendees', attendees: 45 }, tok);
    ok('A change in numbers waits for staff', r.body?.status === 'pending');
    const pend = r.body.id;
    r = await api('GET', `/api/portal/venue-bookings/${mine.id}/changes`, null, tok);
    ok('The resident sees their changes and where they are', r.body.length === 2 && r.body.some((x) => x.status === 'pending'));
    r = await G('/api/venue/hire/changes?status=pending');
    ok('Staff see the pending change', r.body.some((x) => x.id === pend));
    ok('Declining needs a reason', (await P(`/api/venue/hire/changes/${pend}/decline`, {})).status === 400);
    r = await P(`/api/venue/hire/changes/${pend}/apply`, {});
    ok('Staff approve it and the numbers change', r.body?.status === 'applied' && Number(await val(`SELECT attendees FROM property.venue_booking WHERE id=$1`, [mine.id])) === 45);
    ok('A change cannot be decided twice', (await P(`/api/venue/hire/changes/${pend}/apply`, {})).status === 409);
    const soonB = (await P('/api/venue/bookings', { venueId: V.id, customerId: reg.body.account.customerId, eventName: 'Soon', startAt: at(day(5, 3), '10:00'), endAt: at(day(5, 3), '13:00'), rateBasis: 'hourly' })).body;
    r = await api('POST', `/api/portal/venue-bookings/${soonB.id}/changes`, { changeType: 'date_time', startAt: at(day(5, 3), '11:00'), endAt: at(day(5, 3), '14:00') }, tok);
    ok('Inside the notice the resident is told to contact the council', r.status === 409 && /14 days/.test(msgOf(r)), msgOf(r));
    r = await P(`/api/venue/hire/bookings/${soonB.id}/changes`, { changeType: 'details', eventName: 'Soon (renamed)' });
    ok('Staff can make a change for a hirer at any time', r.body?.status === 'applied');
    const r2c = await P(`/api/venue/hire/bookings/${soonB.id}/changes`, { changeType: 'attendees', attendees: 10 });
    ok('A staff request is applied directly', r2c.body?.status === 'applied');
    const other = await api('POST', '/api/portal/register', { email: 'other@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Otto', lastName: 'Other' });
    ok('Another resident cannot change someone else\'s booking', (await api('POST', `/api/portal/venue-bookings/${mine.id}/changes`, { changeType: 'attendees', attendees: 5 }, other.body.token)).status === 404);
    ok('…or read its changes or terms', (await api('GET', `/api/portal/venue-bookings/${mine.id}/changes`, null, other.body.token)).status === 404 && (await api('GET', `/api/portal/venue-bookings/${mine.id}/terms`, null, other.body.token)).status === 404);
    const declineMe = await api('POST', `/api/portal/venue-bookings/${mine.id}/changes`, { changeType: 'attendees', attendees: 48 }, tok);
    r = await P(`/api/venue/hire/changes/${declineMe.body.id}/decline`, { note: 'The hall holds 45 for this layout' });
    ok('Staff decline a change with the reason', r.body?.status === 'declined');

    section('6. Closures cancel and refund (BR-04)');
    ok('A closure needs its reason', (await P('/api/venue/hire/closures', { venueId: V.id, startsAt: at(wed2, '00:00'), endsAt: at(wed2, '23:00') })).status === 400);
    r = await P('/api/venue/hire/closures', { venueId: V.id, startsAt: at(wed2, '00:00'), endsAt: at(wed2, '23:00'), kind: 'reactive', reason: 'Storm damage to the roof' });
    const cl = r.body.id;
    r = await G(`/api/venue/hire/closures/${cl}/preview`);
    ok('The preview lists the bookings the closure would cancel', r.body.bookings.length === 2 && !r.body.applied, JSON.stringify(r.body.bookings.map((x) => x.bookingNumber)));
    r = await P(`/api/venue/hire/closures/${cl}/apply`, {});
    ok('Applying cancels them all', r.status < 300 && r.body.cancelled === 2, JSON.stringify(r.body).slice(0, 300));
    ok('…with the reason on each', (await tdb.query(`SELECT cancel_reason FROM property.venue_booking WHERE id = ANY($1::uuid[])`, [[b1.id, b2.id]])).rows.every((x) => /Storm damage/.test(x.cancel_reason)));
    ok('…and the unpaid invoice cancelled, so nobody owes for a hall they cannot have', ['cancelled', 'void'].includes(String(await val(`SELECT status FROM property.ar_invoice WHERE id=$1`, [ap.body.feeInvoiceId]))), String(await val(`SELECT status FROM property.ar_invoice WHERE id=$1`, [ap.body.feeInvoiceId])));
    r = await P('/api/venue/bookings', { venueId: V.id, customerId: cust, eventName: 'In the closure', startAt: at(wed2, '18:00'), endAt: at(wed2, '20:00'), rateBasis: 'hourly' });
    ok('A new booking in the closure is refused, with the reason', r.status === 400 && /closed at that time: Storm damage/.test(msgOf(r)), msgOf(r));
    r = await G('/api/venue/hire/closures');
    ok('The closures are listed with what they cancelled', r.body.some((x) => x.id === cl && x.bookingsCancelled === 2 && x.appliedAt));

    section('6b. Several spaces in one booking (BR-21)');
    const foyer = (await P('/api/venue/venues', { name: 'Hire Rules Foyer', hourlyRate: 30, bondAmount: 0 })).body;
    const cday = day(120, 4);
    r = await P('/api/venue/carts', { customerId: cust, items: [{ venueId: V.id, startAt: at(cday, '17:00'), endAt: at(cday, '23:00'), rateBasis: 'hourly' }] });
    ok('A multi-space booking has at least two spaces', r.status === 400);
    r = await P('/api/venue/carts', { customerId: cust, eventName: 'Wedding reception', items: [
      { venueId: V.id, startAt: at(cday, '17:00'), endAt: at(cday, '23:00'), rateBasis: 'hourly' },
      { venueId: foyer.id, startAt: at(cday, '16:00'), endAt: at(cday, '18:00'), rateBasis: 'hourly' }] });
    const cart = r.body;
    ok('The hall and the foyer are booked together, at different times, under one reference', r.status < 300 && /^VC/.test(cart?.cartNumber || '') && cart.spaces.length === 2 && cart.spaces.every((x) => x.status === 'requested'), JSON.stringify(cart).slice(0, 300));
    r = await P('/api/venue/carts', { customerId: cust, items: [
      { venueId: foyer.id, startAt: at(cday, '20:00'), endAt: at(cday, '21:00'), rateBasis: 'hourly' },
      { venueId: V.id, startAt: at(cday, '18:00'), endAt: at(cday, '19:00'), rateBasis: 'hourly' }] });
    ok('A space that clashes stops the whole booking, and releases the spaces it had taken', r.status === 400
      && Number((await tdb.query(`SELECT count(*) FROM property.venue_booking WHERE venue_id=$1 AND status NOT IN ('cancelled','declined') AND start_at=$2`, [foyer.id, at(cday, '20:00')])).rows[0].count) === 0, (r.body?.message || '').slice(0, 200));
    r = await P(`/api/venue/carts/${cart.id}/approve`, {});
    const cartNow = r.body;
    ok('Approved, the spaces are invoiced once, on one invoice', r.status < 300 && cartNow.status === 'approved' && !!cartNow.invoiceNumber && cartNow.spaces.every((x) => x.status === 'approved')
      && Number((await tdb.query(`SELECT count(DISTINCT fee_invoice_id) FROM property.venue_booking WHERE cart_id=$1`, [cart.id])).rows[0].count) === 1, JSON.stringify(cartNow).slice(0, 300));
    ok('…with each space\'s share recorded, adding up to the invoice', near(cartNow.spaces.reduce((t, x) => t + x.share, 0), cartNow.total), `${cartNow.spaces.map((x) => x.share)} vs ${cartNow.total}`);
    const foyerSpace = cartNow.spaces.find((x) => x.venue === 'Hire Rules Foyer');
    r = await P(`/api/venue/bookings/${foyerSpace.id}/cancel`, { reason: 'Foyer no longer needed' });
    const afterCancel = (await G(`/api/venue/carts/${cart.id}`)).body;
    ok('Cancelling one space credits its share off the one invoice, which stays for the rest', r.status < 300 && afterCancel.invoiceStatus !== 'cancelled' && near(afterCancel.balance, afterCancel.total - foyerSpace.share), `${afterCancel.balance} ${afterCancel.total} ${foyerSpace.share}`);
    const hallSpace = cartNow.spaces.find((x) => x.venue === 'Hire Rules Hall');
    r = await P(`/api/venue/bookings/${hallSpace.id}/cancel`, { reason: 'Event called off' });
    const afterAll = (await G(`/api/venue/carts/${cart.id}`)).body;
    ok('…and cancelling the last space cancels the booking and leaves nothing owing on its invoice', afterAll.status === 'cancelled' && (afterAll.invoiceStatus === 'cancelled' || near(afterAll.balance, 0)), JSON.stringify({ s: afterAll.status, i: afterAll.invoiceStatus, b: afterAll.balance }));
    ok('Multi-space bookings are listed', ((await G('/api/venue/carts')).body || []).some((x) => x.id === cart.id && x.spaces === 2));
    /* The same, from the resident app. */
    await tdb.query(`UPDATE property.venue SET requires_approval=false WHERE id=$1`, [foyer.id]);
    const rday = day(130, 4);
    const termsFor = async (vid) => (await api('GET', `/api/portal/venues/${vid}/booking-terms?feeCategoryId=${community}`, null, tok)).body?.terms?.id || null;
    const accepted = {}; for (const vid of [V.id, foyer.id]) { const t = await termsFor(vid); if (t) accepted[vid] = t; }
    const rItems = [{ venueId: V.id, startAt: at(rday, '10:00'), endAt: at(rday, '12:00'), rateBasis: 'hourly', attendees: 20 }, { venueId: foyer.id, startAt: at(rday, '09:00'), endAt: at(rday, '11:00'), rateBasis: 'hourly', attendees: 20 }];
    r = await api('POST', '/api/portal/venue-carts', { feeCategoryId: community, eventName: 'Choir open day', items: rItems.slice(0, 1), acceptedTerms: accepted }, tok);
    ok('BR-21 in the resident app: one space is not a multi-space booking', r.status === 400);
    if (Object.keys(accepted).length) {
      r = await api('POST', '/api/portal/venue-carts', { feeCategoryId: community, eventName: 'Choir open day', items: rItems }, tok);
      ok('…the hire terms for each venue have to be accepted', r.status === 400 && /hire terms/.test(msgOf(r)), msgOf(r));
    }
    r = await api('POST', '/api/portal/venue-carts', { feeCategoryId: community, eventName: 'Choir open day', items: rItems, acceptedTerms: accepted }, tok);
    const rc = r.body;
    ok('A resident books the hall and the foyer together, confirmed on the spot onto one invoice, to pay once', r.status < 300 && /^VC/.test(rc?.cartNumber || '') && rc.status === 'approved' && rc.spaces.length === 2 && rc.total > 0 && !!rc.payBookingId
      && Number((await tdb.query(`SELECT count(DISTINCT fee_invoice_id) FROM property.venue_booking WHERE cart_id=$1`, [rc.id])).rows[0].count) === 1, JSON.stringify(rc).slice(0, 400));
    const finR = await api('GET', `/api/portal/venue-bookings/${rc.payBookingId}/fees`, null, tok);
    ok('…and the space it is paid from is the resident\'s own, open to pay', finR.status === 200, `status ${finR.status}`);
    ok('The resident sees their multi-space bookings', ((await api('GET', '/api/portal/venue-carts', null, tok)).body || []).some((x) => x.id === rc.id && x.spaces === 2));
    ok('…and another resident cannot open one of them', (await api('GET', `/api/portal/venue-carts/${rc.id}`, null, other.body.token)).status === 404);

    section('7. Who may do this');
    const role = (await P('/api/roles', { name: 'Venue officer', permissions: ['venue.view', 'venue.edit'] })).body?.id;
    await P('/api/users', { username: 'venueoff', password: 'copper-kettle-marigold-4', displayName: 'Venue Officer', roleId: role, mustChangePassword: false });
    const vo = (await api('POST', '/api/auth/login', { username: 'venueoff', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('A venue officer cannot change the terms, prices or rules', (await P('/api/venue/hire/terms', { title: 'x', body: 'y' }, vo)).status === 403 && (await P('/api/venue/hire/pricing-rules', { name: 'x', kind: 'minimum', hours: 1 }, vo)).status === 403);
    ok('…but can read them and work bookings', (await G('/api/venue/hire/approval-rules', vo)).status === 200 && (await G('/api/venue/hire/changes', vo)).status === 200);
    ok('A resident cannot reach the staff side', (await G('/api/venue/hire/resources', tok)).status >= 400);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  VENUE HIRE RULES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
