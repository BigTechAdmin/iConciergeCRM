/* =============================================================================
 * novembertest.js: Gloria's 5 November evening list (crm-2026-11-05d).
 *
 * Venue hire on the council's clock (the live server runs in UTC), a venue's
 * own business and after-hours bands and booking interval, a repeat booking
 * priced, moved and paid as a whole series, capacity, seasonal bookings of
 * several spaces, several photos on a waste booking, and the three ways to pay
 * rates by direct debit across several properties.
 * ========================================================================== */
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_novembertest';
const PORT = 4343;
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
  console.log('LGERP 5 November evening list self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  // The server runs in UTC on purpose: the live server does, and that is the
  // clock that put a 16:30 booking at 03:30 am.
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const staff = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!staff);
    const custId = await val(`SELECT id::text FROM property.customer ORDER BY created_at LIMIT 1`);
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

    section('1. The council clock, on a server kept in UTC');
    const venues = (await api('GET', '/api/venue/venues', null, staff)).body || [];
    const v = venues.find((x) => x.isBookable !== false && (x.childCount || 0) === 0 && /Town Hall/.test(x.name)) || venues.find((x) => x.isBookable !== false && (x.childCount || 0) === 0);
    let r = await api('POST', '/api/venue/venues', { ...v, businessHoursFrom: '08:00', businessHoursTo: '17:00', afterHoursFrom: '17:00', afterHoursTo: '22:00', durationStepMinutes: 15 }, staff);
    ok('A venue saves its own business hours, after hours and booking interval', r.status < 300, msgOf(r));
    const vv = (await api('GET', '/api/venue/venues', null, staff)).body.find((x) => x.id === v.id);
    ok('…and reads them back', vv.businessHoursFrom === '08:00' && vv.businessHoursTo === '17:00' && vv.afterHoursFrom === '17:00' && vv.durationStepMinutes === 15, JSON.stringify([vv.businessHoursFrom, vv.businessHoursTo, vv.afterHoursFrom, vv.durationStepMinutes]));
    r = await api('POST', '/api/venue/venues', { ...v, durationStepMinutes: 25 }, staff);
    ok('A minimum duration that is not a whole number of intervals is refused', r.status === 400, msgOf(r));
    r = await api('POST', '/api/venue/venues', { ...v, businessHoursFrom: '17:00', businessHoursTo: '08:00', durationStepMinutes: 15 }, staff);
    ok('Business hours that finish before they start are refused', r.status === 400, msgOf(r));
    const day = '2031-12-09'; // a Tuesday
    r = await api('GET', `/api/venue/venues/${v.id}/times?date=${day}&duration=90`, null, staff);
    const s1630 = (r.body.allSlots || []).find((x) => x.start === '16:30');
    ok('Start times come on the venue\'s 15-minute interval', r.body.stepMinutes === 15 && (r.body.allSlots || []).some((x) => x.start.endsWith(':15')));
    ok('A duration under the venue minimum is rounded up to it', Number(r.body.durationMinutes) >= Math.round(Number(v.minHours || 1) * 60), String(r.body.durationMinutes));
    ok('16:30 in Sydney is 05:30 UTC in December, whatever the server clock says', s1630 && s1630.startAt === '2031-12-09T05:30:00.000Z', s1630 && s1630.startAt);

    section('2. Business hours and after hours on one booking');
    const cat = ((await api('GET', '/api/venue/fee-categories?activeOnly=1', null, staff)).body || []).find((c) => Number(c.afterHoursRate ?? c.after_hours_rate) > 0);
    const end1630 = new Date(new Date(s1630.startAt).getTime() + 90 * 60000).toISOString();
    r = await api('POST', '/api/venue/costs', { venueId: v.id, startAt: s1630.startAt, endAt: end1630, feeCategoryId: cat?.id }, staff);
    const biz = (r.body.lines || []).find((l) => l.label === 'Venue Hire Fee - Business Hours');
    const aft = (r.body.lines || []).find((l) => l.label === 'Venue Hire Fee - After Hours');
    ok('16:30 to 18:00 is half an hour of business hours and an hour of after hours, each with its quantity', !!cat && biz?.qty === 0.5 && aft?.qty === 1, JSON.stringify((r.body.lines || []).map((l) => [l.label, l.qty])));

    // crm-2026-11-06a: the venue's own default rate is split too, and can carry its own after-hours rate.
    const s1600 = (r0 => r0)(new Date(new Date(s1630.startAt).getTime() - 30 * 60000).toISOString());
    const end1800 = new Date(new Date(s1600).getTime() + 120 * 60000).toISOString();
    r = await api('POST', '/api/venue/costs', { venueId: v.id, startAt: s1600, endAt: end1800 }, staff);
    const dBiz = (r.body.lines || []).find((l) => l.label === 'Venue Hire Fee - Business Hours');
    const dAft = (r.body.lines || []).find((l) => l.label === 'Venue Hire Fee - After Hours');
    ok('On the venue\'s default rate, 16:00 to 18:00 is one hour of business hours and one of after hours', dBiz?.qty === 1 && dAft?.qty === 1 && Math.abs(dBiz.amount - dAft.amount) < 0.01, JSON.stringify((r.body.lines || []).map((l) => [l.label, l.qty, l.amount])));
    r = await api('POST', '/api/venue/venues', { ...vv, afterHoursRate: 99 }, staff);
    ok('A venue saves its own after-hours rate', r.status < 300 && (await api('GET', '/api/venue/venues', null, staff)).body.find((x) => x.id === v.id)?.afterHoursRate == 99, msgOf(r));
    r = await api('POST', '/api/venue/costs', { venueId: v.id, startAt: s1600, endAt: end1800 }, staff);
    ok('…and the after-hours hour is charged at it', Math.abs(((r.body.lines || []).find((l) => l.label === 'Venue Hire Fee - After Hours')?.amount || 0) - 99) < 0.01, JSON.stringify((r.body.lines || []).map((l) => [l.label, l.qty, l.amount])));
    r = await api('POST', '/api/venue/venues', { ...vv, afterHoursRate: -5 }, staff);
    ok('A negative after-hours rate is refused', r.status === 400, msgOf(r));
    await api('POST', '/api/venue/venues', { ...vv, afterHoursRate: null }, staff);

    // 12:04 on 6 November: each day can have its own business and after hours.
    r = await api('POST', '/api/venue/venues', { ...vv, afterHoursRate: null, businessHoursByDay: { 2: { from: '08:00', to: '19:00', afterFrom: '19:00', afterTo: '23:00' }, 6: { from: '09:00', to: '12:00' }, 0: { none: true } } }, staff);
    const vd = (await api('GET', '/api/venue/venues', null, staff)).body.find((x) => x.id === v.id);
    ok('A venue saves business and after hours that differ by day', r.status < 300 && vd.businessHoursByDay?.['2']?.to === '19:00' && vd.businessHoursByDay?.['6']?.from === '09:00' && vd.businessHoursByDay?.['0']?.none === true, msgOf(r));
    r = await api('POST', '/api/venue/costs', { venueId: v.id, startAt: s1600, endAt: end1800 }, staff);
    ok('…a Tuesday with business hours to 19:00 charges 16:00 to 18:00 as business hours', (r.body.lines || []).find((l) => l.label === 'Venue Hire Fee - Business Hours')?.qty === 2
      && !(r.body.lines || []).some((l) => l.label === 'Venue Hire Fee - After Hours'), JSON.stringify((r.body.lines || []).map((l) => [l.label, l.qty])));
    r = await api('POST', '/api/venue/costs', { venueId: v.id, startAt: '2031-12-12T23:00:00.000Z', endAt: '2031-12-13T03:00:00.000Z' }, staff);
    ok('…a Saturday with its own morning business hours charges 10:00 to 12:00 as business hours and 12:00 to 14:00 as after hours',
      (r.body.lines || []).find((l) => l.label === 'Venue Hire Fee - Business Hours')?.qty === 2 && (r.body.lines || []).find((l) => l.label === 'Venue Hire Fee - After Hours')?.qty === 2, JSON.stringify((r.body.lines || []).map((l) => [l.label, l.qty])));
    r = await api('POST', '/api/venue/venues', { ...vv, businessHoursByDay: { 3: { from: '18:00', to: '09:00' } } }, staff);
    ok('…and a day whose business hours finish before they start is refused by name', r.status === 400 && /Wednesday/.test(msgOf(r)), msgOf(r));
    await api('POST', '/api/venue/venues', { ...vv, afterHoursRate: null, businessHoursByDay: {} }, staff);

    section('3. A repeat booking, priced and booked as a series');
    const rec = { frequency: 'weekly', daysOfWeek: [2], count: 4 };
    r = await api('POST', '/api/venue/costs', { venueId: v.id, startAt: s1630.startAt, endAt: end1630, feeCategoryId: cat?.id, recurrence: rec }, staff);
    ok('The quote is for every date: four dates, hours = 4 × 1.5', r.body.series === true && r.body.count === 4 && r.body.hours === 6, JSON.stringify([r.body.count, r.body.hours]));
    ok('…each fee line is summed over the dates, and the one-off fees are counted once', (r.body.lines || []).find((l) => l.label === 'Venue Hire Fee - After Hours')?.qty === 4 && ((r.body.lines || []).find((l) => l.label === 'Application Fee')?.qty ?? 1) === 1);
    ok('…and every date is listed with its own time', (r.body.occurrences || []).map((o) => o.startAt).join(',') === ['2031-12-09', '2031-12-16', '2031-12-23', '2031-12-30'].map((d) => `${d}T05:30:00.000Z`).join(','));
    const fieldKeys = await tdb.query(`SELECT field_key FROM property.venue_field WHERE venue_id=$1 AND is_required`, [v.id]);
    const intake = Object.fromEntries(fieldKeys.rows.map((x) => [x.field_key, 'Test']));
    r = await api('POST', '/api/venue/bookings', { venueId: v.id, customerId: custId, eventName: 'Series', startAt: s1630.startAt, endAt: end1630, feeCategoryId: cat?.id, rateBasis: 'hourly', recurrence: rec, intakeData: intake }, staff);
    const booked = r.body.booked || [];
    ok('The series books all four dates', booked.length === 4, msgOf(r));
    const nums = booked.map((b) => Number(String(b.bookingNumber).replace(/\D/g, '')));
    ok('Reference numbers run in the order the dates fall', nums.every((n, i) => i === 0 || n > nums[i - 1]) && booked.every((b, i) => i === 0 || b.startAt > booked[i - 1].startAt));
    r = await api('GET', `/api/venue/venues/${v.id}/times?date=${day}&duration=90&recurrence=${encodeURIComponent(JSON.stringify(rec))}`, null, staff);
    ok('A taken time is not offered for another series on the same dates', (r.body.allSlots || []).find((x) => x.start === '16:30')?.taken === true);
    const first = booked[0];
    let ser = (await api('GET', `/api/venue/bookings/${first.id}/series`, null, staff)).body;
    ok('The series summary adds the dates up', ser.count === 4 && ser.hours === 6 && (ser.occurrences || []).length === 4);

    section('4. Moving dates in a series without a double booking');
    const blocker = (await api('POST', '/api/venue/bookings', { venueId: v.id, customerId: custId, eventName: 'In the way', startAt: '2031-12-16T08:00:00.000Z', endAt: '2031-12-16T09:00:00.000Z', rateBasis: 'hourly', intakeData: intake }, staff)).body;
    ok('Another booking takes 19:00 on the 16th', !!blocker?.id, JSON.stringify(blocker).slice(0, 120));
    r = await api('POST', `/api/venue/bookings/${first.id}/series/reschedule`, { changes: [{ id: ser.occurrences[1].id, start: '18:30', end: '20:00' }] }, staff);
    ok('Moving a date onto it is refused, and nothing moves', r.status === 400 && /Nothing was changed/.test(msgOf(r)), msgOf(r));
    r = await api('POST', `/api/venue/bookings/${first.id}/series/reschedule`, { changes: [{ id: ser.occurrences[1].id, start: '10:00', end: '11:30' }] }, staff);
    ok('Moving one date to a free time works', r.status < 300 && r.body.moved === 1, msgOf(r));
    r = await api('POST', `/api/venue/bookings/${first.id}/series/reschedule`, { weekday: 2, start: '09:00', end: '10:30' }, staff);
    ok('Moving every Tuesday at once works, and the fees follow the new times', r.status < 300 && r.body.moved === 4 && r.body.series.total < ser.total, JSON.stringify([r.body.moved, r.body.series?.total, ser.total]));

    section('5. Paying the whole series on one card');
    for (const b of booked) await api('POST', `/api/venue/bookings/${b.id}/approve`, {}, staff);
    ser = (await api('GET', `/api/venue/bookings/${first.id}/series`, null, staff)).body;
    r = await api('POST', `/api/venue/bookings/${first.id}/series/payment`, { method: 'card', cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30' }, staff);
    ok('One charge pays every date', r.status < 300 && r.body.paid === 4 && Math.abs(r.body.total - ser.outstanding) < 0.01, msgOf(r));
    ok('…and nothing is left owing on the series', ((await api('GET', `/api/venue/bookings/${first.id}/series`, null, staff)).body.outstanding) === 0);
    ok('…with a receipt against each date', Number(await val(`SELECT count(*)::int FROM property.payment_transaction WHERE module_code='venue' AND source_record_id = ANY($1::uuid[]) AND status='approved'`, [booked.map((b) => b.id)])) === 4);

    section('6. Capacity');
    r = await api('POST', '/api/venue/bookings', { venueId: v.id, customerId: custId, eventName: 'Too many', attendees: Number(v.capacity) + 1, startAt: '2031-12-11T00:00:00Z', endAt: '2031-12-11T02:00:00Z', rateBasis: 'hourly', intakeData: intake }, staff);
    ok('More people than the venue holds is refused', r.status === 400 && /holds up to/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/venue/bookings', { venueId: v.id, customerId: custId, eventName: 'Allowed', attendees: Number(v.capacity) + 1, overrideCapacity: true, startAt: '2031-12-11T00:00:00Z', endAt: '2031-12-11T02:00:00Z', rateBasis: 'hourly', intakeData: intake }, staff);
    ok('…unless an officer allows it on purpose', r.status < 300, msgOf(r));

    section('7. Several spaces for a season');
    const fields = venues.filter((x) => x.isBookable !== false && (x.childCount || 0) === 0 && x.id !== v.id).slice(0, 2);
    const items = fields.map((f) => ({ venueId: f.id, startAt: '2032-03-02T23:00:00Z', endAt: '2032-03-03T01:00:00Z', rateBasis: 'hourly' }));
    r = await api('POST', '/api/venue/carts/quote', { customerId: custId, items, recurrence: { frequency: 'weekly', count: 3 } }, staff);
    ok('The season is priced space by space and date by date', r.status < 300 && (r.body.spaces || []).length === fields.length, msgOf(r));
    const q = r.body;
    r = await api('POST', '/api/venue/carts', { customerId: custId, eventName: 'Season', items, recurrence: { frequency: 'weekly', count: 3 } }, staff);
    ok('Booking the season makes the dates the quote said it would', r.status < 300 && (r.body.spaces || []).length === q.dates, JSON.stringify([(r.body.spaces || []).length, q.dates, msgOf(r)]));
    const sp = r.body.spaces || [];
    const spNums = sp.map((x) => Number(String(x.bookingNumber).replace(/\D/g, '')));
    ok('…numbered in date order across the spaces', sp.every((x, i) => i === 0 || (x.startAt >= sp[i - 1].startAt && spNums[i] > spNums[i - 1])));

    section('8. Resident side: capacity, set-up time, waste photos, direct debit plans');
    const em = `nov${Date.now()}@example.com`;
    const reg = await api('POST', '/api/portal/register', { email: em, password: 'Correct horse battery 9', firstName: 'Nora', lastName: 'Vember', mobile: '0400999123', address: '9 Poplar Ave, Elizabeth Hills' });
    const tok = reg.body?.token;
    ok('A resident signs up', !!tok, msgOf(reg));
    r = await api('POST', '/api/portal/venue-bookings', { venueId: v.id, startAt: '2031-12-12T00:00:00Z', endAt: '2031-12-12T02:00:00Z', rateBasis: 'hourly', eventName: 'Big', attendees: Number(v.capacity) + 10, setupTimeAllowed: true, intakeData: intake }, tok);
    ok('A resident cannot book more people than the venue holds', r.status === 400 && /holds up to/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/portal/venue-bookings', { venueId: v.id, startAt: '2031-12-12T00:00:00Z', endAt: '2031-12-12T02:00:00Z', rateBasis: 'hourly', eventName: 'No setup', attendees: 10, setupTimeAllowed: false, intakeData: intake }, tok);
    ok('…nor go on having said No to set-up and pack-down time', r.status === 400 && /set-up/.test(msgOf(r)), msgOf(r));
    const wt = ((await api('GET', '/api/portal/waste-types', null, tok)).body || [])[0];
    const wd = (((await api('GET', `/api/portal/waste-bookable-days?typeId=${wt.id}&from=2031-01-01&to=2031-12-31`, null, tok)).body || {}).days || []).find((d) => d.bookable)?.date
      || (((await api('GET', `/api/portal/waste-bookable-days?typeId=${wt.id}`, null, tok)).body || {}).days || []).find((d) => d.bookable)?.date;
    const wIntake = Object.fromEntries((wt.fields || []).filter((f) => f.isRequired).map((f) => [f.fieldKey, (f.options || [])[0] || 'Kerb']));
    const ph = { dataBase64: png, contentType: 'image/png', filename: 'a.png' };
    r = await api('POST', '/api/portal/waste-bookings', { typeId: wt.id, locationText: '9 Poplar Ave', collectionDate: wd, items: [{ description: 'Sofa' }, { description: 'Fridge' }], intakeData: wIntake, photos: [ph, ph, ph] }, tok);
    ok('A waste booking takes several photos', r.status < 300, msgOf(r));
    const det = (await api('GET', `/api/portal/waste-bookings/${r.body.id}`, null, tok)).body;
    ok('…and the resident sees every one of them', (det.photoPaths || []).length === 3);
    const ph0 = await fetch(BASE + det.photoPaths[2]);
    ok('…each through its own signed link', ph0.status === 200);
    r = await api('POST', `/api/portal/waste-bookings/${det.id}/edit`, { photos: [ph, ph, ph, ph] }, tok);
    ok('More than six photos on a booking is refused', r.status === 400 && /6 photos/.test(msgOf(r)), msgOf(r));
    const other = (await api('POST', '/api/portal/register', { email: `x${em}`, password: 'Correct horse battery 9', firstName: 'Oth', lastName: 'Er', mobile: '0400999124', address: '9 Poplar Ave, Elizabeth Hills' })).body?.token;
    ok('Another resident cannot open those photos', (await api('GET', `/api/portal/waste-bookings/${det.id}`, null, other)).status === 404);
    const resCust = await val(`SELECT customer_id::text FROM property.portal_account WHERE lower(email)=lower($1)`, [em]);
    for (const pid of (await tdb.query(`SELECT property_id FROM property.rate_assessment WHERE is_active AND property_id IS NOT NULL LIMIT 2`)).rows.map((x) => x.property_id)) {
      await tdb.query(`INSERT INTO property.property_role (customer_id, property_id, role, is_current) VALUES ($1,$2,'owner',true)`, [resCust, pid]);
    }
    const ass = (await api('GET', '/api/portal/assessments', null, tok)).body || [];
    const bank = { accountHolder: 'Nora Vember', bsb: '062000', accountNumber: '12345678', bankName: 'CBA' };
    r = await api('POST', '/api/portal/direct-debits', { ...bank, plan: 'instalments', assessmentIds: ass.map((a) => a.id) }, tok);
    ok('One direct debit application can pay several properties by quarterly instalments', ass.length >= 2 && r.status < 300 && r.body.count === ass.length, msgOf(r));
    r = await api('POST', '/api/portal/direct-debits', { ...bank, plan: 'annual', assessmentIds: [ass[0].id] }, tok);
    ok('An annual plan is accepted with no amount', r.status < 300 && r.body.plan === 'annual', msgOf(r));
    r = await api('POST', '/api/portal/direct-debits', { ...bank, plan: 'smoothing', assessmentIds: [ass[0].id] }, tok);
    ok('Rates smoothing needs an amount', r.status === 400, msgOf(r));
    const plans = (await tdb.query(`SELECT pa.payment_plan, pa.frequency, pa.status FROM property.payment_arrangement pa JOIN property.customer_direct_debit dd ON dd.arrangement_id = pa.id WHERE dd.customer_id=$1`, [resCust])).rows;
    ok('Each schedule records its plan and waits for the council to verify it', plans.length === ass.length + 1 && plans.every((p) => p.status === 'pending') && plans.some((p) => p.payment_plan === 'annual' && p.frequency === 'annual') && plans.some((p) => p.payment_plan === 'instalments'), JSON.stringify(plans));
    r = await api('POST', '/api/portal/direct-debits', { ...bank, plan: 'instalments', assessmentIds: [ass[0].id, '00000000-0000-0000-0000-000000000000'] }, tok);
    ok('An application naming somebody else\'s account is refused whole', r.status === 403, msgOf(r));

    section('9. My Workspace no longer shows Tomas Leung (migration 0460)');
    const fs = require('fs');
    const m0460 = fs.readFileSync(path.join(__dirname, 'migrations', '0460_release_demo_staff_link.sql'), 'utf8');
    const linkOf = async (u) => val(`SELECT e.employee_number FROM property.employee e JOIN platform.app_user a ON a.id=e.app_user_id WHERE a.username=$1`, [u]);
    ok('Before: the demonstration links the administrator to Tomas Leung (E0110)', (await linkOf('gloria')) === 'E0110');
    const maiBefore = await linkOf('mai');
    await tdb.query(m0460);
    ok('The demonstration link is released from a sign-in that is not Tomas Leung', (await linkOf('gloria')) == null);
    ok('A real staff link is not touched', (await linkOf('mai')) === maiBefore && !!maiBefore, String(maiBefore));
    const gEmail = await val(`SELECT email::text FROM platform.app_user WHERE username='gloria'`);
    await tdb.query(`UPDATE property.employee SET app_user_id=(SELECT id FROM platform.app_user WHERE username='gloria') WHERE employee_number='E0110'`);
    await tdb.query(`INSERT INTO property.employee (employee_number, first_name, last_name, email, status) VALUES ('E9460','Gloria','Jean',$1,'active')`, [gEmail]);
    await tdb.query(m0460);
    ok('Where the sign-in\'s own staff record has the same email, it is linked to that record instead', (await linkOf('gloria')) === 'E9460');
    await tdb.query(m0460);
    ok('Running it again changes nothing', (await linkOf('gloria')) === 'E9460');

    section('10. The staff testing notes and general requirements (crm-2026-11-06c)');
    const W = (f) => fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', f), 'utf8');
    const M = (f) => fs.readFileSync(path.join(__dirname, '..', 'apps', 'MobileApp', 'src', f), 'utf8');
    // Email: what happened to recent emails, and why a notice would not be emailed.
    let ea = await api('GET', '/api/email/activity', null, staff);
    ok('The Email account tab can read what happened to recent emails', ea.status === 200 && Array.isArray(ea.body?.checks) && Array.isArray(ea.body?.events), msgOf(ea));
    ok('…and it checks whether any notification category sends email', (ea.body?.checks || []).some((c) => /notification categor|emailed to residents/i.test(c.text)));
    ok('…and whether the background sender that sends every notice is running', (ea.body?.checks || []).some((c) => /background sender/i.test(c.text)));
    const m0463 = fs.readFileSync(path.join(__dirname, 'migrations', '0463_notification_categories_reference.sql'), 'utf8');
    await tdb.query(`UPDATE property.notification_category SET name='Our updates' WHERE code='service_updates'`);
    await tdb.query(m0463); await tdb.query(m0463);
    ok('Migration 0463 leaves a council\'s own category names alone and can run twice', (await val(`SELECT name FROM property.notification_category WHERE code='service_updates'`)) === 'Our updates');
    ok('A notice about a resident\'s own records is emailed by default (service updates include email)', (await val(`SELECT 'email' = ANY(default_channels) FROM property.notification_category WHERE code='service_updates'`)) === true);
    // Drill: every Customers dashboard tile opens what it counts.
    for (const seg of ['', 'organisations', 'pensioners', 'portal', 'missing_contact', 'new']) {
      const d = await api('GET', `/api/drill/customers.list${seg ? '?segment=' + seg : ''}`, null, staff);
      ok(`The customers drill-down answers for ${seg || 'all customers'}`, d.status === 200 && Array.isArray(d.body?.rows) && typeof d.body?.count === 'number', msgOf(d));
    }
    const orgs = (await api('GET', '/api/drill/customers.list?segment=organisations', null, staff)).body;
    ok('…and counts organisations the way the dashboard does', orgs.count === Number(await val(`SELECT count(*) FROM property.customer WHERE is_active AND kind='organisation'`)));
    // Venue calendar: unpaid bookings are tentative.
    const cal = (await api('GET', '/api/venue/calendar?from=2026-01-01T00:00:00Z&to=2033-01-01T00:00:00Z', null, staff)).body;
    const calB = (cal?.venues || []).flatMap((x) => x.bookings || []);
    ok('The venue calendar says of every booking whether it has been paid', calB.length > 0 && calB.every((b) => typeof b.unpaid === 'boolean'), String(calB.length));
    // On screen, read from the source.
    ok('Every drawer is drawn on top of the page, above the drawer it came from (a portal to the body)', /createPortal\(/.test(W('src/Drawer.tsx')) && /document\.body/.test(W('src/Drawer.tsx')));
    const absLists = ['ServiceRequestsWorkspace.tsx', 'CustomerPropertyLinks.tsx', 'CustomerTypeahead.tsx', 'StructuredAddress.tsx', 'PostalAddressLookup.tsx'].filter((f) => !/<FloatList\b/.test(W('src/' + f)));
    ok('Suggestion lists are drawn above the page, never cut off by a dialog', absLists.length === 0, absLists.join(', '));
    ok('The request type box lists every type, not the first twelve', !/types\)\.slice\(0, 12\)/.test(W('src/ServiceRequestsWorkspace.tsx')));
    ok('A half-written request comment is kept while another tab is looked at', /commentDrafts/.test(W('src/ServiceRequestsWorkspace.tsx')));
    ok('The row menu opens towards the side where all of it fits', /actions\.length \* 44/.test(W('src/RowCog.tsx')));
    ok('A grid\'s hidden labels can no longer stretch the page past the end of the app', /\.lg-gridwrap \{[^}]*position: relative/.test(W('index.html')));
    ok('Next stops at an empty required field and outlines it in red', /findMissingRequired/.test(W('src/Wizard.tsx')) && /findMissingRequired/.test(W('src/CustomerForm.tsx')) && /\.lg-missing/.test(W('index.html')) && /aria-invalid="true"\]/.test(W('index.html')));
    ok('Linking a property suggests addresses from the first character', /length < 1\) \{ setOpts\(\[\]\)/.test(W('src/CustomerPropertyLinks.tsx')));
    ok('The 360 view opens each waste and venue booking, and says Waste Collections', /WasteBookingView/.test(W('src/CustomerView.tsx')) && /VenueBookingView/.test(W('src/CustomerView.tsx')) && /'Waste Collections'/.test(W('src/CustomerView.tsx')));
    ok('Every Customers dashboard figure opens what it counts', (W('src/CustomerDashboard.tsx').match(/drill: dr\(/g) || []).length === 6);
    ok('A shortcut opened from a dashboard comes back to it', /returnTo/.test(W('src/App.tsx')) && /onReturn/.test(W('src/CustomerScreen.tsx')));
    ok('The screens you have open are tabs along the top', /<OpenTabs /.test(W('src/App.tsx')));
    const ww = W('src/WasteWorkspace.tsx');
    ok('Waste bookings: the iWasteless column is in words, the notes are with the comments, the questions are shown', /Listed<\/span>/.test(ww) && /Notes for the crew/.test(ww) && /b\.fields \|\| \[\]\)\.map/.test(ww));
    ok('Book a Waste Collection opens the form, and a run of slots can be made in one go', /onBook \? onBook\(\)/.test(ww) && /function SlotRunForm/.test(ww));
    ok('Photos wait for a fresh download ticket and retry once', /<AuthImg /.test(ww) && /renewDownloadTicket/.test(W('src/AuthImg.tsx')));
    const vw = W('src/VenueWorkspace.tsx');
    ok('Venue hours: business and after hours sit on each day\'s row', /business hours from`\} (style=\{cell\}|className="lg-input[^"]*")/.test(vw) && !/Business and after hours by day<\/div>/.test(vw));
    ok('Unpaid venue bookings are drawn as tentative', /function isTentative/.test(vw));
    const nsr = M('screens/NewServiceRequestScreen.tsx');
    ok('Resident app: the Fill with AI tip sits above Your privacy', nsr.indexOf('DIRECTLY UNDER THE BOX') > 0 && nsr.indexOf('DIRECTLY UNDER THE BOX') < nsr.indexOf("<CollectionNotice context=\"request\""));
    ok('Resident app: "This may already be reported" is at the foot of the step, and the screen scrolls to it', nsr.indexOf('This may already be reported') > nsr.indexOf('<StepDots step={2} />') && /scrollToEndOn=/.test(nsr));

    section('11. Integrations in one place, and the 7 November sweep');
    const dir = await api('GET', '/api/integration/directory', null, staff);
    const keys = (dir.body || []).map((x) => x.key);
    ok('Administration, Integrations lists every outside system with its status', dir.status === 200 && ['email', 'sms', 'push', 'gateways', 'eftpos', 'cm', 'sso', 'planningportal', 'stp', 't1', 'ai', 'api'].every((k) => keys.includes(k)), keys.join(','));
    ok('…each with a status and a place for its settings', (dir.body || []).every((x) => ['on', 'off', 'not_set_up', 'unknown'].includes(x.status) && (x.panel || x.open)));
    await tdb.query(`UPDATE property.sr_ai_config SET api_key='SWEEP-SECRET-7731'`).catch(() => {});
    await tdb.query(`UPDATE property.messaging_settings SET sms_api_key='SWEEP-SECRET-7731'`).catch(() => {});
    const dir2 = await api('GET', '/api/integration/directory', null, staff);
    const allowed = new Set(['key', 'name', 'group', 'purpose', 'status', 'detail', 'panel', 'open']);
    ok('…and never a key, secret, password or token: only status fields are returned', (dir2.body || []).every((x) => Object.keys(x).every((k) => allowed.has(k))) && !JSON.stringify(dir2.body || []).includes('SWEEP-SECRET-7731'));
    const appSrc = W('src/App.tsx');
    ok('The integration screens sit together under Administration, Integrations in the menu', /sub: 'Integrations', items: \[/.test(appSrc) && /key: 'integrations', label: 'All Integrations'/.test(appSrc) && /key: 'paygateways'/.test(appSrc.slice(appSrc.indexOf("sub: 'Integrations'"))));
    const badHeader = fs.readdirSync(path.join(__dirname, '..', 'apps', 'web', 'src')).filter((f) => f.endsWith('.tsx') && /\{moduleHeader\(/.test(W('src/' + f)));
    ok('No screen draws moduleHeader() as a child, which stopped the whole app on Reminders', badHeader.length === 0, badHeader.join(', '));

    section('12. The Concierge opens the screens it names, and screens have room to breathe (crm-2026-11-09a)');
    const asst = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'portal', 'assistant.service.ts'), 'utf8');
    ok('No Concierge reply offers "Open ..." as words to send back, which only repeated the refusal', !/suggestions: \[[^\]]*'Open /.test(asst));
    ok('"Pay my rates" is answered with a button to the Pay my rates screen', /rates_pay_redirect/.test(asst) && /screen: 'PayRates'/.test(asst));
    const scr = M('screens/AssistantScreen.tsx');
    ok('The Concierge screen opens a reply\'s screen only from its fixed list, and only when the council has it switched on', /ACTION_MODULE/.test(scr) && /isModuleOn/.test(scr) && /navigation\.navigate as any\)\(a\.screen\)/.test(scr));
    ok('…and its conversation sits inside the page margins, not against the edge', /body: \{ flex: 1, paddingHorizontal: spacing\(4\)/.test(scr));
    ok('The resident app copies are the same', scr === fs.readFileSync(path.join(__dirname, '..', 'apps', 'mobile', 'src', 'screens', 'AssistantScreen.tsx'), 'utf8'));
    // Since the inline styles became classes (10 November) the margin is a class in z-inline.css.
    { const pw = W('src/PaymentsWorkspace.tsx'); const zi = W('src/styles/screens/z-inline.css');
      const rule = [...zi.matchAll(/\.(lg-payments-workspace__[a-z0-9-]+) \{([^}]*)\}/g)].find((m) => /padding: (20px|var\(--lg-sp-5\)); max-width: 1040px/.test(m[2]));
      ok('Payment Gateways has a margin under its title bar', /padding: (20|'var\(--lg-sp-5\)'), maxWidth: 1040/.test(pw) || (!!rule && pw.includes(rule[1]))); }
    const la = W('src/LegacyArchive.tsx'), rm = W('src/Reminders.tsx');
    ok('Legacy Archive, Pay History (old system) and Reminders sit inside the page margins', (la.match(/moduleHeader\([^\n]*\)\} \/>\n\s*<div (style=\{\{ padding: 20 \}\}|className="lg-p-5")>/g) || []).length === 2 && /moduleHeader\('Administration', 'Reminders'\)\} \/>\n\s*<div (style=\{\{ padding: 20 \}\}|className="lg-p-5")>/.test(rm));
  } catch (e) {
    ok('The suite ran to the end without an exception', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e));
  } finally {
    console.log('\n==================================================');
    console.log(`  NOVEMBER LIST RESULT:  ${pass} passed,  ${fail} failed`);
    if (fails.length) for (const f of fails) console.log('  ❗ ' + f);
    console.log('==================================================');
    await cleanup(admin);
    process.exit(fail ? 1 : 0);
  }
})();
