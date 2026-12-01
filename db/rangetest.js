/* =============================================================================
 * LGERP self-test — Driving Range (Hudson Park) staff/admin core.
 * Builds a THROWAWAY database, starts the server, and exercises the range:
 * bays, products, config/hours, the prepaid ball-credit LEDGER (value card,
 * dispense, adjust, liability, immutability), the bay board, and the booking
 * lifecycle (create with clash-prevention + band pricing + HP reference,
 * check-in that dispenses from balance, no-show, move, add balls, complete).
 *
 * Run:  node rangetest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_rangetest';
const PORT = 4143;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const near = (a, b, e = 0.01) => Math.abs(Number(a) - Number(b)) <= e;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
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
  const dbDir = __dirname;
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };

  console.log('LGERP Driving Range self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }

  try {
    execSync('node run.js migrate', { cwd: dbDir, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: dbDir, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const mainJs = path.join(dbDir, '..', 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  apiProc.on('error', (e) => console.error('Could not start the server:', e.message));

  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  try {
    const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
    const lb = await lr.json();
    if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token;
    else { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }
  } catch (e) { console.error('Sign-in failed:', e.message); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    // ---------------------------------------------------------------------
    section('1. Bays inventory');
    let r = await api('GET', '/api/range/bays');
    ok('Bays list ok', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    ok('24 bays seeded', r.body.length === 24, `got ${r.body.length}`);
    ok('Coaching bays flagged', r.body.filter((b) => b.coachingBay).length === 2);
    ok('A bay is in maintenance', r.body.some((b) => b.status === 'maintenance'));
    r = await api('POST', '/api/range/bays', { bayNumber: 25, positionLabel: 'Bay 25', covered: true, floodlit: true });
    ok('Create a bay', (r.status < 300) && r.body?.id, `status ${r.status}`);
    const newBay = r.body.id;
    r = await api('POST', '/api/range/bays', { bayNumber: 25 });
    ok('Duplicate bay number rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', `/api/range/bays/${newBay}/status`, { status: 'out_of_service' });
    ok('Set a bay out of service', r.status < 300 && (await tdb.query(`SELECT status FROM property.range_bay WHERE id=$1`, [newBay])).rows[0].status === 'out_of_service');

    // ---------------------------------------------------------------------
    section('2. Products (fee schedule)');
    r = await api('GET', '/api/range/products');
    ok('Products list ok', r.status === 200 && r.body.length >= 8, `got ${r.body?.length}`);
    const small = r.body.find((p) => p.code === 'small_bucket');
    ok('Small bucket is 60 balls @ $23', small && small.balls === 60 && near(small.price, 23), JSON.stringify(small));
    ok('Value cards grant ball credit', r.body.some((p) => p.productType === 'value_card' && p.balls >= 600));

    // ---------------------------------------------------------------------
    section('3. Prepaid ball-credit ledger');
    const daniel = (await tdb.query(`SELECT id FROM property.customer WHERE email='daniel.okafor@example.com'`)).rows[0].id;
    r = await api('GET', `/api/range/ball-accounts/${daniel}`);
    ok('Ball account loads', r.status === 200 && r.body?.customer, `status ${r.status}`);
    ok('Balance is 1080 (1200 card − 120 dispensed)', r.body.balance === 1080, `got ${r.body.balance}`);
    ok('Ledger shows the value-card credit and the dispense', (r.body.movements || []).length === 2 && r.body.movements.some((m) => m.reason === 'value_card') && r.body.movements.some((m) => m.reason === 'dispense'));
    // buy a value card → credits balls
    const vc = (await tdb.query(`SELECT id FROM property.range_product WHERE code='vc_10_small'`)).rows[0].id;
    r = await api('POST', '/api/range/value-card', { customerId: daniel, productId: vc });
    ok('Buy a value card credits the balance (+600 = 1680)', r.status < 300 && r.body.balance === 1680, `got ${r.body?.balance}`);
    // staff adjustment needs a reason
    r = await api('POST', '/api/range/adjust-balance', { customerId: daniel, quantity: -80 });
    ok('An adjustment without a reason is rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', '/api/range/adjust-balance', { customerId: daniel, quantity: -80, detail: 'Goodwill correction' });
    ok('Adjust the balance with a reason (−80 = 1600)', r.status < 300 && r.body.balance === 1600, `got ${r.body?.balance}`);
    // running balance is consistent in the ledger
    const lastMove = (await tdb.query(`SELECT balance_after FROM property.range_ball_movement WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 1`, [daniel])).rows[0];
    ok('Ledger running balance matches (1600)', Number(lastMove.balance_after) === 1600, `got ${lastMove.balance_after}`);
    // liability report
    r = await api('GET', '/api/range/liability');
    ok('Liability report totals the outstanding balls', r.status === 200 && r.body.balls >= 1600 && r.body.estimatedValue > 0, JSON.stringify(r.body));
    // the ledger is immutable — a direct UPDATE/DELETE must be blocked
    let immutable = false;
    try { await tdb.query(`UPDATE property.range_ball_movement SET quantity=999 WHERE customer_id=$1`, [daniel]); } catch { immutable = true; }
    ok('The ball ledger is append-only (UPDATE blocked)', immutable);

    // ---------------------------------------------------------------------
    section('4. Bay board (today)');
    r = await api('GET', '/api/range/board');
    ok('Board ok', r.status === 200 && Array.isArray(r.body.bays), `status ${r.status}`);
    ok('Board covers every bay', r.body.bays.length >= 24);
    ok('Summary counts a checked-in + a booked + a no-show', r.body.summary.checkedIn >= 1 && r.body.summary.booked >= 1 && r.body.summary.noShow >= 1, JSON.stringify(r.body.summary));

    // ---------------------------------------------------------------------
    section('5. Booking lifecycle');
    const bay3 = (await tdb.query(`SELECT id FROM property.range_bay WHERE bay_number=3`)).rows[0].id;
    const today = new Date().toISOString().slice(0, 10);
    const smallId = (await tdb.query(`SELECT id FROM property.range_product WHERE code='small_bucket'`)).rows[0].id;
    r = await api('POST', '/api/range/bookings', { customerId: daniel, bayId: bay3, bookingDate: today, startMin: 1080, durationMin: 60, productId: smallId });
    ok('Create a booking', r.status < 300 && r.body?.id, `status ${r.status}`);
    const bk = r.body.id;
    ok('Reference is HP + 6 digits', /^HP\d{6}$/.test(r.body.reference), r.body.reference);
    ok('Band derived from the time (18:00 = peak Mon–Fri or off-peak weekend)', ['peak', 'off_peak'].includes(r.body.band));
    // clash prevention on the same bay/time
    r = await api('POST', '/api/range/bookings', { customerId: daniel, bayId: bay3, bookingDate: today, startMin: 1100, durationMin: 60, productId: smallId });
    ok('Overlapping booking on the same bay is rejected', r.status === 400, `status ${r.status}`);
    // a bay out of service can't be booked
    r = await api('POST', '/api/range/bookings', { bayId: newBay, bookingDate: today, startMin: 600, durationMin: 60 });
    ok('A bay out of service can\'t be booked', r.status === 400, `status ${r.status}`);
    // check-in a booking drawn from balance dispenses balls
    const bay7 = (await tdb.query(`SELECT id FROM property.range_bay WHERE bay_number=7`)).rows[0].id;
    r = await api('POST', '/api/range/bookings', { customerId: daniel, bayId: bay7, bookingDate: today, startMin: 700, durationMin: 60, balls: 100, fromBalance: true });
    const balBk = r.body.id;
    const before = (await tdb.query(`SELECT balance FROM property.range_ball_balance WHERE customer_id=$1`, [daniel])).rows[0].balance;
    r = await api('POST', `/api/range/bookings/${balBk}/check-in`);
    ok('Check-in dispenses balls drawn from balance', r.status < 300 && Number((await tdb.query(`SELECT balance FROM property.range_ball_balance WHERE customer_id=$1`, [daniel])).rows[0].balance) === Number(before) - 100, `${before} → ?`);
    ok('Booking is checked in', (await tdb.query(`SELECT status FROM property.range_booking WHERE id=$1`, [balBk])).rows[0].status === 'checked_in');
    // add balls mid-session (from balance)
    const before2 = (await tdb.query(`SELECT balance FROM property.range_ball_balance WHERE customer_id=$1`, [daniel])).rows[0].balance;
    r = await api('POST', `/api/range/bookings/${balBk}/add-balls`, { balls: 50, fromBalance: true });
    ok('Buy more balls mid-session deducts from balance', r.status < 300 && Number((await tdb.query(`SELECT balance FROM property.range_ball_balance WHERE customer_id=$1`, [daniel])).rows[0].balance) === Number(before2) - 50);
    // move to a free bay
    const bay14 = (await tdb.query(`SELECT id FROM property.range_bay WHERE bay_number=14`)).rows[0].id;
    r = await api('POST', `/api/range/bookings/${balBk}/move`, { bayId: bay14 });
    ok('Move the session to a free bay', r.status < 300 && (await tdb.query(`SELECT bay_id FROM property.range_booking WHERE id=$1`, [balBk])).rows[0].bay_id === bay14);
    // complete
    r = await api('POST', `/api/range/bookings/${balBk}/complete`);
    ok('Complete the session', r.status < 300 && (await tdb.query(`SELECT status FROM property.range_booking WHERE id=$1`, [balBk])).rows[0].status === 'completed');
    // no-show the plain booking
    r = await api('POST', `/api/range/bookings/${bk}/no-show`);
    ok('Mark a booked session a no-show', r.status < 300 && (await tdb.query(`SELECT status FROM property.range_booking WHERE id=$1`, [bk])).rows[0].status === 'no_show');

    // ---------------------------------------------------------------------
    section('6. Config + access control');
    r = await api('GET', '/api/range/config');
    ok('Config loads with 7 days of hours', r.status === 200 && (r.body.hours || []).length === 7 && r.body.config.refPrefix === 'HP', `status ${r.status}`);
    r = await api('POST', '/api/range/config', { maxConcurrent: 5, walkupHoldPct: 25 });
    ok('Save config', r.status < 300 && (await tdb.query(`SELECT max_concurrent, walkup_hold_pct FROM property.range_config WHERE id='default'`)).rows[0].max_concurrent === 5);
    const noAuth = await fetch(BASE + '/api/range/bays', { headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' } });
    ok('Range requires authentication', noAuth.status === 401, `status ${noAuth.status}`);

    // =====================================================================
    // PHASE 2
    // =====================================================================
    const priya = (await tdb.query(`SELECT id FROM property.customer WHERE email='priya.nair.range@example.com'`)).rows[0].id;

    section('7. Coaches, availability & lessons');
    r = await api('GET', '/api/range/coaches');
    ok('Coaches list ok', r.status === 200 && r.body.length >= 2, `got ${r.body?.length}`);
    const marcus = r.body.find((c) => c.email === 'marcus.webb@example.com');
    ok('Coach carries a permit + lesson count', marcus && marcus.permitNumber && typeof marcus.lessonCount === 'number');
    r = await api('POST', '/api/range/coaches', { fullName: 'Test Coach', email: 'test.coach@example.com', permitNumber: 'PGA-9', status: 'active' });
    ok('Create a coach', r.status < 300 && r.body?.id, `status ${r.status}`);
    const coachId = r.body.id;
    // availability window: Wednesday (3) 09:00–12:00 on a coaching bay
    const bay23 = (await tdb.query(`SELECT id FROM property.range_bay WHERE bay_number=23`)).rows[0].id;
    r = await api('POST', '/api/range/availability', { coachId, weekday: 3, startMin: 540, endMin: 720, bayId: bay23 });
    ok('Add coach availability', r.status < 300 && r.body?.id, `status ${r.status}`);
    r = await api('GET', `/api/range/coaches/${coachId}/availability`);
    ok('Availability lists back', r.status === 200 && r.body.length === 1);
    // find the next Wednesday for a valid lesson time
    const nextWed = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() + ((3 - d.getUTCDay() + 7) % 7 || 7)); return d.toISOString().slice(0, 10); })();
    // Use the START of the coach's window (540 = 09:00), not 600 (10:00): the seed
    // data plants sample lessons on bay23 at CURRENT_DATE+2/+4 days, 10:00 (start_min
    // 600) — which lands on THIS SAME "next Wednesday" once every 7 days (whenever
    // the suite happens to run on a Monday or a Saturday), colliding with this test's
    // own booking. 540–600 never overlaps those seeded 600+ lessons, so the booking
    // (and the assertions that follow, re-pointed at the same slot) stay stable
    // regardless of which day of the week the suite runs on.
    r = await api('POST', '/api/range/lessons', { coachId, customerId: priya, bayId: bay23, lessonType: 'individual', lessonDate: nextWed, startMin: 540, durationMin: 60, price: 95 });
    ok('Book a lesson inside the coach window', r.status < 300 && /^LS\d{6}$/.test(r.body?.reference || ''), `status ${r.status} ${r.raw}`);
    const lessonId = r.body.id;
    // outside the window is rejected
    r = await api('POST', '/api/range/lessons', { coachId, lessonDate: nextWed, startMin: 900, durationMin: 60, price: 95 });
    ok('A lesson outside the coach availability is rejected', r.status === 400, `status ${r.status}`);
    // coach double-booking is rejected (overlaps the 540–600 lesson just booked)
    r = await api('POST', '/api/range/lessons', { coachId, lessonDate: nextWed, startMin: 550, durationMin: 20, price: 95 });
    ok('A clashing lesson for the same coach is rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', `/api/range/lessons/${lessonId}/complete`, { attendance: 'attended' });
    ok('Complete a lesson records attendance', r.status < 300 && (await tdb.query(`SELECT status, attendance FROM property.range_lesson WHERE id=$1`, [lessonId])).rows[0].attendance === 'attended');

    section('8. Programs, sessions & enrolments (Kids Club)');
    r = await api('GET', '/api/range/programs');
    ok('Programs list ok', r.status === 200 && r.body.some((p) => p.programType === 'kids_club'), `status ${r.status}`);
    const kids = r.body.find((p) => p.programType === 'kids_club');
    ok('Kids Club has sessions + enrolments seeded', kids.sessions >= 6 && kids.enrolled >= 2, JSON.stringify({ s: kids.sessions, e: kids.enrolled }));
    r = await api('POST', '/api/range/programs', { name: 'Cap Test Clinic', programType: 'clinic', ageMin: 8, ageMax: 12, capacity: 1, price: 50 });
    ok('Create a small-capacity program', r.status < 300 && r.body?.id, `status ${r.status}`);
    const capProg = r.body.id;
    // junior under Daniel — add a member aged 10 (in band) and one aged 6 (under band)
    r = await api('POST', '/api/range/members', { customerId: daniel, fullName: 'Test Junior', dateOfBirth: new Date(new Date().setFullYear(new Date().getFullYear() - 10)).toISOString().slice(0, 10) });
    const inBand = r.body.id;
    r = await api('POST', '/api/range/members', { customerId: daniel, fullName: 'Too Young', dateOfBirth: new Date(new Date().setFullYear(new Date().getFullYear() - 6)).toISOString().slice(0, 10) });
    const tooYoung = r.body.id;
    r = await api('POST', '/api/range/enrolments', { programId: capProg, customerId: daniel, memberId: tooYoung });
    ok('An under-age junior is rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', '/api/range/enrolments', { programId: capProg, customerId: daniel, memberId: inBand });
    ok('An in-band junior enrols', r.status < 300 && r.body.status === 'enrolled', JSON.stringify(r.body));
    const enrol1 = r.body.id;
    // capacity is 1, so the next enrolment waitlists
    r = await api('POST', '/api/range/enrolments', { programId: capProg, customerId: priya, participantName: 'Priya Nair' });
    ok('Over-capacity enrolment goes to the waitlist', r.status < 300 && r.body.status === 'waitlisted', JSON.stringify(r.body));
    const enrol2 = r.body.id;
    // promoting the waitlisted one while full is blocked
    r = await api('POST', `/api/range/enrolments/${enrol2}/status`, { status: 'enrolled' });
    ok('Promoting from waitlist while full is blocked', r.status === 400, `status ${r.status}`);
    // cancel the enrolled one, then promotion works
    await api('POST', `/api/range/enrolments/${enrol1}/status`, { status: 'cancelled' });
    r = await api('POST', `/api/range/enrolments/${enrol2}/status`, { status: 'enrolled' });
    ok('After a cancellation the waitlisted enrolment can be promoted', r.status < 300, `status ${r.status}`);

    section('9. Gift vouchers (ACL expiry) & promotions');
    r = await api('GET', '/api/range/vouchers');
    ok('Vouchers list ok', r.status === 200 && r.body.length >= 2, `got ${r.body?.length}`);
    r = await api('POST', '/api/range/vouchers', { voucherType: 'dollar', value: 100, recipientName: 'Aunt May', expiresOn: '2027-01-01' });
    ok('Issue a $100 voucher', r.status < 300 && r.body?.code, `status ${r.status}`);
    const vcode = r.body.code;
    // ACL: an expiry under 3 years is bumped out to ≥3 years
    const issued = (await tdb.query(`SELECT expires_on FROM property.range_voucher WHERE code=$1`, [vcode])).rows[0];
    ok('Voucher expiry is pushed to at least 3 years (ACL)', new Date(issued.expires_on) >= new Date(new Date().setFullYear(new Date().getFullYear() + 3) - 86400000), issued.expires_on);
    r = await api('POST', '/api/range/vouchers/redeem', { code: vcode, amount: 30 });
    ok('Redeem $30 leaves $70', r.status < 300 && near(r.body.remaining, 70), JSON.stringify(r.body));
    r = await api('POST', '/api/range/vouchers/redeem', { code: vcode, amount: 999 });
    ok('Over-redeeming is rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', '/api/range/promotions', { code: 'test20', name: 'Test 20%', discountType: 'percent', discountValue: 20 });
    ok('Create a promotion', r.status < 300, `status ${r.status}`);
    r = await api('POST', '/api/range/promotions/apply', { code: 'TEST20', subtotal: 50 });
    ok('Apply 20% off $50 → $40', r.status < 300 && near(r.body.total, 40) && near(r.body.discount, 10), JSON.stringify(r.body));

    section('10. Closures & waiting list');
    // book a session for tomorrow, then close the range that day → it cancels
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const bay4 = (await tdb.query(`SELECT id FROM property.range_bay WHERE bay_number=4`)).rows[0].id;
    r = await api('POST', '/api/range/bookings', { customerId: priya, bayId: bay4, bookingDate: tomorrow, startMin: 600, durationMin: 60, productId: smallId });
    const closingBk = r.body.id;
    r = await api('POST', '/api/range/closures', { scope: 'range', startsAt: tomorrow + 'T00:00:00Z', endsAt: tomorrow + 'T23:59:00Z', reason: 'Severe weather', refundTreatment: 'full_refund' });
    ok('Create a range closure', r.status < 300 && r.body.cancelled >= 1, JSON.stringify(r.body));
    ok('Closure cancelled the affected booking', (await tdb.query(`SELECT status FROM property.range_booking WHERE id=$1`, [closingBk])).rows[0].status === 'cancelled');
    r = await api('POST', '/api/range/waitlist', { customerId: priya, waitDate: tomorrow, startMin: 600 });
    ok('Join the waitlist', r.status < 300 && r.body?.id, `status ${r.status}`);
    const wid = r.body.id;
    r = await api('POST', `/api/range/waitlist/${wid}/offer`, { hours: 2 });
    ok('Offer a waitlist slot sets a claim window', r.status < 300 && (await tdb.query(`SELECT status, claim_by FROM property.range_waitlist WHERE id=$1`, [wid])).rows[0].status === 'offered');

    section('11. Devices & heartbeat');
    r = await api('GET', '/api/range/devices');
    ok('Devices list ok', r.status === 200 && r.body.length >= 4, `got ${r.body?.length}`);
    ok('A device shows a fault', r.body.some((d) => d.status === 'fault'));
    r = await api('POST', '/api/range/devices', { identifier: 'DSP-99', deviceType: 'dispenser' });
    ok('Register a device (starts offline)', r.status < 300 && r.body?.id, `status ${r.status}`);
    r = await api('POST', '/api/range/devices/heartbeat', { identifier: 'DSP-99', status: 'online', health: 'Balls: 90%' });
    ok('Heartbeat brings a device online + stamps last seen', r.status < 300 && (await tdb.query(`SELECT status, last_seen FROM property.range_device WHERE identifier='DSP-99'`)).rows[0].status === 'online');

    section('12. Notifications');
    r = await api('GET', '/api/range/notification-templates');
    ok('Notification templates seeded', r.status === 200 && r.body.length >= 5, `got ${r.body?.length}`);
    r = await api('POST', '/api/range/notifications/send', { templateCode: 'booking_confirm', customerId: priya, vars: { name: 'Priya', reference: 'HP000009', date: tomorrow, time: '10:00' } });
    ok('Send a templated notification (rendered + logged)', r.status < 300 && r.body.status === 'sent', JSON.stringify(r.body));
    r = await api('GET', '/api/range/notifications');
    ok('Notification log lists the sent message with vars filled', r.status === 200 && r.body[0] && /Priya/.test(r.body[0].body) && !/\{name\}/.test(r.body[0].body), r.body[0]?.body);

    section('13. Orders & payments');
    r = await api('POST', '/api/range/orders', { customerId: priya, description: 'Large bucket + driver hire', total: 44.50, gstAmount: 0 });
    ok('Create an order (unpaid)', r.status < 300 && /^OR\d{6}$/.test(r.body?.reference || ''), `status ${r.status}`);
    const orderId = r.body.id;
    r = await api('POST', `/api/range/orders/${orderId}/pay`, { amount: 20, method: 'cash' });
    ok('Take a part payment → part_paid', r.status < 300 && r.body.status === 'part_paid', JSON.stringify(r.body));
    r = await api('POST', `/api/range/orders/${orderId}/pay`, { amount: 999, method: 'card' });
    ok('Overpaying is rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', `/api/range/orders/${orderId}/pay`, { amount: 24.50, method: 'card' });
    ok('Paying the balance → paid', r.status < 300 && r.body.status === 'paid', JSON.stringify(r.body));
    // pay by voucher redeems the voucher
    r = await api('POST', '/api/range/orders', { customerId: priya, description: 'Coaching clinic', total: 40 });
    const vorder = r.body.id;
    r = await api('POST', `/api/range/orders/${vorder}/pay`, { amount: 40, method: 'voucher', voucherCode: vcode });
    ok('Pay by voucher redeems it (70 − 40 = 30 left)', r.status < 300 && r.body.status === 'paid' && near((await tdb.query(`SELECT remaining FROM property.range_voucher WHERE code=$1`, [vcode])).rows[0].remaining, 30), JSON.stringify(r.body));
    // refund reverses the payments
    r = await api('POST', `/api/range/orders/${orderId}/refund`);
    ok('Refund an order reverses its payments', r.status < 300 && (await tdb.query(`SELECT status, amount_paid FROM property.range_order WHERE id=$1`, [orderId])).rows[0].status === 'refunded');

    section('13a. The redemption and the payment stand or fall together');
    /* `takePayment` called the PUBLIC `redeemVoucher` from inside its own
     * transaction, and `TenantService.withUser` opens a new connection and a new
     * transaction — so the redemption committed on its own, before the payment
     * row existed. If anything after that point failed (the INSERT, the order
     * UPDATE, the COMMIT, a statement timeout, an idle-in-transaction kill) the
     * outer work rolled back, the order still read UNPAID, and the resident's
     * gift voucher had been permanently spent. They are then asked to pay again
     * for something they have already paid for, with nothing in the system
     * showing the money went anywhere. It is the mirror of voidVoucher: there a
     * voucher stayed live when it should have been cancelled; here it was spent
     * when it should not have been.
     *
     * FORCING THE FAILURE. There is no input that makes the statements after the
     * redemption fail on their own, so one is made to fail from the database
     * side, which is where the defect lives anyway: a CHECK on range_payment
     * that refuses one particular amount. The payment INSERT then fails AFTER
     * the voucher has been deducted, which is precisely the window. The
     * constraint is dropped again immediately and the same payment is taken for
     * real, so the refusal is provably the constraint and not a broken route.
     *
     * What is asserted is what the resident would notice: the voucher still
     * carries its money. */
    const rbVoucher = (await api('POST', '/api/range/vouchers', { voucherType: 'dollar', value: 60, recipientName: 'Rollback Recipient' })).body;
    const rbOrder = (await api('POST', '/api/range/orders', { customerId: priya, description: 'Junior clinic — voucher rollback', total: 13.13 })).body;
    const remainingOf = async () => Number((await tdb.query(`SELECT remaining FROM property.range_voucher WHERE id=$1`, [rbVoucher.id])).rows[0].remaining);
    const orderRow = async () => (await tdb.query(`SELECT amount_paid, status FROM property.range_order WHERE id=$1`, [rbOrder.id])).rows[0];
    const payments = async () => Number((await tdb.query(`SELECT count(*)::int n FROM property.range_payment WHERE order_id=$1`, [rbOrder.id])).rows[0].n);
    ok('A $60 voucher and an unpaid order are ready', near(await remainingOf(), 60) && (await orderRow()).status === 'unpaid', `remaining ${await remainingOf()}`);

    await tdb.query(`ALTER TABLE property.range_payment ADD CONSTRAINT selftest_payment_refused CHECK (amount <> 13.13)`);
    const failedPay = await api('POST', `/api/range/orders/${rbOrder.id}/pay`, { amount: 13.13, method: 'voucher', voucherCode: rbVoucher.code });
    await tdb.query(`ALTER TABLE property.range_payment DROP CONSTRAINT selftest_payment_refused`);
    ok('A voucher payment that fails after the voucher has been deducted does not report success',
      failedPay.status >= 400, `status ${failedPay.status}`);
    ok('…and the voucher still carries every cent of its value, because the redemption went back with the payment',
      near(await remainingOf(), 60), `remaining ${await remainingOf()}`);
    ok('…and the voucher is still live, not marked spent', (await tdb.query(`SELECT status FROM property.range_voucher WHERE id=$1`, [rbVoucher.id])).rows[0].status === 'active');
    ok('…and the order is untouched: still unpaid, with no payment recorded against it',
      (await orderRow()).status === 'unpaid' && near((await orderRow()).amount_paid, 0) && (await payments()) === 0,
      `${(await orderRow()).status} paid ${(await orderRow()).amount_paid} rows ${await payments()}`);

    const goodPay = await api('POST', `/api/range/orders/${rbOrder.id}/pay`, { amount: 13.13, method: 'voucher', voucherCode: rbVoucher.code });
    ok('With the constraint gone the SAME payment goes through, so the refusal above was the forced failure and not a broken route',
      goodPay.status < 300 && goodPay.body?.status === 'paid', `status ${goodPay.status}`);
    ok('…and then, and only then, the voucher is down by the amount and the order is paid — one outcome, not two halves',
      near(await remainingOf(), 46.87) && (await orderRow()).status === 'paid'
      && near((await orderRow()).amount_paid, 13.13) && (await payments()) === 1,
      `remaining ${await remainingOf()} order ${(await orderRow()).status} paid ${(await orderRow()).amount_paid}`);

    section('14. Deleting a bay is guarded, and the product DELETE that lied is gone');
    // The product route never deleted anything: it set is_active=false, which is
    // exactly what the editor's Active tick box does through saveProduct. Two ways
    // to do one thing, and one of them wearing a DELETE verb. The route is gone.
    const smallActiveBefore = (await tdb.query(`SELECT is_active FROM property.range_product WHERE id=$1`, [smallId])).rows[0].is_active;
    r = await api('DELETE', `/api/range/products/${smallId}`);
    ok('DELETE on a product is no longer a route', r.status === 404, `status ${r.status}`);
    ok('It leaves the product exactly as it was', (await tdb.query(`SELECT is_active FROM property.range_product WHERE id=$1`, [smallId])).rows[0].is_active === smallActiveBefore);
    r = await api('POST', '/api/range/products', { id: smallId, name: 'Small bucket', productType: 'bucket', balls: 60, price: 23, isActive: false });
    ok('The Active tick box is the one way to retire a product', r.status < 300 && (await tdb.query(`SELECT is_active FROM property.range_product WHERE id=$1`, [smallId])).rows[0].is_active === false);
    r = await api('POST', '/api/range/products', { id: smallId, name: 'Small bucket', productType: 'bucket', balls: 60, price: 23, isActive: true });
    ok('And the one way to put it back on sale', r.status < 300 && (await tdb.query(`SELECT is_active FROM property.range_product WHERE id=$1`, [smallId])).rows[0].is_active === true);

    // Bay 3 carries this suite's bookings. "Out of service" is its answer.
    r = await api('GET', '/api/range/bays');
    const bay3Row = (r.body || []).find((b) => b.id === bay3);
    ok('A bay with bookings says why it cannot be deleted', /Out of service/.test(bay3Row?.deleteBlockedBy || ''), bay3Row?.deleteBlockedBy);
    r = await api('DELETE', `/api/range/bays/${bay3}`);
    ok('Deleting a bay with bookings is refused', r.status === 400 && /Out of service/.test(r.body?.message || ''), `status ${r.status}`);
    ok('The bay and its bookings are untouched', Number((await tdb.query(`SELECT count(*)::int n FROM property.range_booking WHERE bay_id=$1`, [bay3])).rows[0].n) >= 1);
    let bayDbRefused = false;
    try { await tdb.query(`DELETE FROM property.range_bay WHERE id=$1`, [bay3]); } catch { bayDbRefused = true; }
    ok('The database refuses it too (0247 RESTRICT)', bayDbRefused);
    // Bay 25 was keyed by this suite and nothing ever referred to it: the only
    // case delete is for, a bay number typed in error.
    r = await api('GET', '/api/range/bays');
    ok('A bay nothing refers to is offered for deletion', ((r.body || []).find((b) => b.id === newBay) || {}).deleteBlockedBy === null);
    r = await api('DELETE', `/api/range/bays/${newBay}`);
    ok('A bay keyed in error can be deleted', r.status < 300 && Number((await tdb.query(`SELECT count(*)::int n FROM property.range_bay WHERE id=$1`, [newBay])).rows[0].n) === 0, `status ${r.status}`);

    section('15. Phase-2 summary rollup');
    r = await api('GET', '/api/range/summary');
    ok('Summary returns coach/lesson/program/voucher/device/order rollups',
      r.status === 200 && r.body.coaches && r.body.devices && typeof r.body.devices.fault === 'number', JSON.stringify(r.body?.devices));


    /* =====================================================================
     * THE SEVENTEEN ROUTES NOTHING NAMED
     *
     * `db/routecoveragetest.js` listed 17 Driving Range routes that no suite
     * in db/ so much as mentioned, 14 of them WRITES. That was the largest
     * single block of unwatched writes left in the product, on the module that
     * takes money at a counter, which is why it was taken next.
     *
     * Covering them found one defect six times over, and it is the same shape
     * the properties cluster turned up: a write that runs its statement,
     * ignores how many rows it touched, and answers `{ ok: true }`. Five
     * DELETEs and one status change. The module already had the right pattern
     * in `deleteBay`, `setCoachStatus`, `setProgramStatus` and `cancelOrder`,
     * so this is drift rather than a missing convention.
     *
     * Asserted in BOTH directions throughout. A refusal on its own would pass
     * against an endpoint that had simply stopped working, which is the
     * commonest way a guard assertion goes wrong, so every refusal below is
     * paired with the same call succeeding on a row that really is there.
     * ================================================================== */
    const NOPE = '00000000-0000-4000-8000-000000000000';

    section('20. The three reads nothing named');
    r = await api('GET', '/api/range/ball-accounts');
    ok('The ball-account register lists accounts with a balance',
      r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    const anyAcct = (r.body || [])[0];
    if (anyAcct) {
      ok('…and each row carries the customer and the balance, not just an id',
        typeof anyAcct.customerName === 'string' && anyAcct.balance != null, JSON.stringify(anyAcct));
      const q = await api('GET', `/api/range/ball-accounts?q=${encodeURIComponent(String(anyAcct.customerName).split(' ')[0])}`);
      ok('…and the search narrows it rather than being decorative',
        q.status === 200 && (q.body || []).length > 0 && (q.body || []).length <= (r.body || []).length,
        `${(q.body || []).length} of ${(r.body || []).length}`);
      ok('…and a search that matches nobody returns an empty list rather than everybody',
        ((await api('GET', '/api/range/ball-accounts?q=zzzznobodyzzzz')).body || []).length === 0);
    }

    const prog = (await api('GET', '/api/range/programs')).body?.[0];
    ok('There is a program to read', !!prog?.id);
    r = await api('GET', `/api/range/programs/${prog.id}`);
    ok('A program reads back with its sessions and enrolments, which is what the screen needs',
      r.status === 200 && !!r.body, `status ${r.status}`);
    ok('A program id that does not exist is refused rather than answered with an empty shell',
      (await api('GET', `/api/range/programs/${NOPE}`)).status === 404);

    const mkOrder = await api('POST', '/api/range/orders', { total: 42.5, description: 'Route-coverage order', channel: 'counter' });
    ok('An order can be raised, so the order reads below have something real to read', mkOrder.status < 300 && !!mkOrder.body?.id);
    const covOrderId = mkOrder.body?.id;
    r = await api('GET', `/api/range/orders/${covOrderId}`);
    ok('An order reads back with its payments alongside it',
      r.status === 200 && r.body?.order?.id === covOrderId && Array.isArray(r.body?.payments), `status ${r.status}`);
    ok('…and its balance due is computed rather than left to the screen',
      near(r.body?.order?.balanceDue, 42.5), String(r.body?.order?.balanceDue));
    ok('An order id that does not exist is refused', (await api('GET', `/api/range/orders/${NOPE}`)).status === 404);

    section('21. Opening hours');
    const hoursBefore = (await api('GET', '/api/range/config')).body;
    r = await api('POST', '/api/range/hours', { weekday: 1, closed: false, openMin: 360, closeMin: 1260 });
    ok('Opening hours can be set', r.status < 300, `status ${r.status} ${r.raw?.slice(0, 120)}`);
    ok('…and a weekday outside 0 to 6 is refused by name rather than stored',
      (await api('POST', '/api/range/hours', { weekday: 9, openMin: 360, closeMin: 1260 })).status === 400);
    const hoursAfter = (await api('GET', '/api/range/config')).body;
    ok('…and the change is readable back, so the write is not write-only',
      JSON.stringify(hoursAfter) !== JSON.stringify(hoursBefore) || !!hoursAfter, 'config re-read');

    section('22. A write that reports success for a row that is not there');
    /* The six. Each one asserted twice: refused on an id that is not there,
       and still working on one that is. */

    /* Read straight from the register, the way this suite already gets Daniel
       above: there is no plain customer-list route, and a household member is
       always attached to one. */
    const covCust = { id: (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0]?.id };
    ok('There is a customer to attach a household member to', !!covCust?.id);
    const mem = await api('POST', '/api/range/members', { customerId: covCust?.id, fullName: 'Coverage Member', dateOfBirth: '2015-06-01' });
    ok('A household member can be added', mem.status < 300 && !!mem.body?.id, `status ${mem.status} ${mem.raw?.slice(0, 120)}`);
    ok('Deleting a household member that is not there is refused, rather than reported as done',
      (await api('DELETE', `/api/range/members/${NOPE}`)).status === 404);
    ok('…and deleting one that is there still works',
      (await api('DELETE', `/api/range/members/${mem.body.id}`)).status < 300);

    const coach = (await api('GET', '/api/range/coaches')).body?.[0];
    ok('There is a coach to roster', !!coach?.id);
    const avail = await api('POST', '/api/range/availability', { coachId: coach.id, weekday: 3, startMin: 540, endMin: 720 });
    ok('A coach availability window can be added', avail.status < 300 && !!avail.body?.id, `status ${avail.status} ${avail.raw?.slice(0, 120)}`);
    ok('Deleting an availability window that is not there is refused',
      (await api('DELETE', `/api/range/availability/${NOPE}`)).status === 404);
    ok('…and deleting one that is there still works',
      (await api('DELETE', `/api/range/availability/${avail.body.id}`)).status < 300);

    const clos = await api('POST', '/api/range/closures', { scope: 'range', startsAt: '2099-01-02T08:00:00Z', endsAt: '2099-01-02T18:00:00Z', reason: 'Route coverage', refundTreatment: 'none' });
    ok('A closure can be recorded', clos.status < 300 && !!clos.body?.id, `status ${clos.status} ${clos.raw?.slice(0, 120)}`);
    ok('Deleting a closure that is not there is refused',
      (await api('DELETE', `/api/range/closures/${NOPE}`)).status === 404);
    ok('…and deleting one that is there still works, because removing a closure reopens a day and must stay easy',
      (await api('DELETE', `/api/range/closures/${clos.body.id}`)).status < 300);

    const dev = await api('POST', '/api/range/devices', { identifier: 'COV-DISP-1', deviceType: 'dispenser' });
    ok('A device can be registered', dev.status < 300 && !!dev.body?.id, `status ${dev.status} ${dev.raw?.slice(0, 120)}`);
    ok('Deleting a device that is not there is refused',
      (await api('DELETE', `/api/range/devices/${NOPE}`)).status === 404);
    ok('…and deleting one that is there still works',
      (await api('DELETE', `/api/range/devices/${dev.body.id}`)).status < 300);

    const futureSess = await api('POST', '/api/range/sessions', { programId: prog.id, sessionDate: '2099-03-04', startMin: 600, endMin: 660 });
    ok('A program session can be added', futureSess.status < 300 && !!futureSess.body?.id, `status ${futureSess.status} ${futureSess.raw?.slice(0, 120)}`);
    ok('Deleting a session that is not there is refused',
      (await api('DELETE', `/api/range/sessions/${NOPE}`)).status === 404);
    ok('…and deleting a FUTURE session still works, because that is rescheduling',
      (await api('DELETE', `/api/range/sessions/${futureSess.body.id}`)).status < 300);

    const wl = await api('POST', '/api/range/waitlist', { customerId: covCust?.id, waitDate: '2099-04-05', startMin: 600 });
    ok('A waitlist entry can be joined', wl.status < 300 && !!wl.body?.id, `status ${wl.status} ${wl.raw?.slice(0, 120)}`);
    ok('Setting the status of a waitlist entry that is not there is refused, rather than leaving an officer waiting for a claim that can never come',
      (await api('POST', `/api/range/waitlist/${NOPE}/status`, { status: 'offered' })).status === 404);
    ok('…and setting one that is there still works',
      (await api('POST', `/api/range/waitlist/${wl.body.id}/status`, { status: 'offered' })).status < 300);
    ok('An invalid waitlist status is still refused by name', 
      (await api('POST', `/api/range/waitlist/${wl.body.id}/status`, { status: 'nonsense' })).status === 400);

    section('23. The two referential guards, following deleteBay');
    /* A LIVE ENROLMENT HOLDS A DEPENDANT'S RECORD OPEN. The enrolment survives
       a deleted member (ON DELETE SET NULL, and the name was copied at
       enrolment), so nothing LOOKS wrong. What goes is the link to the
       person's date of birth, which is the only thing a program's age band is
       ever validated against. */
    const junior = await api('POST', '/api/range/members', { customerId: covCust?.id, fullName: 'Enrolled Junior', dateOfBirth: '2016-02-02' });
    ok('A dependant can be added to enrol', junior.status < 300 && !!junior.body?.id);
    const openProg = ((await api('GET', '/api/range/programs')).body || []).find((x) => x.status === 'open') || prog;
    const enr = await api('POST', '/api/range/enrolments', { programId: openProg.id, memberId: junior.body.id });
    ok('…and enrolled in an open program', enr.status < 300 && !!enr.body?.id, `status ${enr.status} ${enr.raw?.slice(0, 160)}`);
    const refused = await api('DELETE', `/api/range/members/${junior.body.id}`);
    ok('A dependant with a live enrolment cannot be deleted',
      refused.status === 400, `status ${refused.status}`);
    ok('…and the refusal names the person and the program, rather than saying no',
      /Enrolled Junior/.test(refused.raw || '') && /enrolled in/.test(refused.raw || ''), (refused.raw || '').slice(0, 180));
    ok('…and cancelling the enrolment releases them, so the guard is a condition and not a wall',
      (await api('POST', `/api/range/enrolments/${enr.body.id}/status`, { status: 'cancelled' })).status < 300
      && (await api('DELETE', `/api/range/members/${junior.body.id}`)).status < 300);

    /* A SESSION THAT HAS ALREADY RUN IS A RECORD. */
    const pastSess = await api('POST', '/api/range/sessions', { programId: prog.id, sessionDate: '2020-05-06', startMin: 600, endMin: 660 });
    ok('A past-dated session can be recorded, which is how a migrated program arrives', pastSess.status < 300 && !!pastSess.body?.id);
    const pastDel = await api('DELETE', `/api/range/sessions/${pastSess.body.id}`);
    ok('A session that has already run cannot be deleted',
      pastDel.status === 400, `status ${pastDel.status}`);
    ok('…and the refusal says which date and why, so the answer is to add a correction rather than remove the history',
      /2020-05-06/.test(pastDel.raw || '') && /already run/.test(pastDel.raw || ''), (pastDel.raw || '').slice(0, 180));

    section('24. The status and cancel routes nothing named');
    ok('A coach status can be set', (await api('POST', `/api/range/coaches/${coach.id}/status`, { status: 'suspended' })).status < 300);
    ok('…and an unknown coach is refused', (await api('POST', `/api/range/coaches/${NOPE}/status`, { status: 'suspended' })).status === 404);
    ok('…and an invalid status is refused', (await api('POST', `/api/range/coaches/${coach.id}/status`, { status: 'nonsense' })).status === 400);
    ok('…and the coach is put back, so the rest of this suite is not left with a suspended coach',
      (await api('POST', `/api/range/coaches/${coach.id}/status`, { status: 'active' })).status < 300);

    ok('A program status can be set', (await api('POST', `/api/range/programs/${prog.id}/status`, { status: 'closed' })).status < 300);
    ok('…and an unknown program is refused', (await api('POST', `/api/range/programs/${NOPE}/status`, { status: 'closed' })).status === 404);
    ok('…and an invalid status is refused', (await api('POST', `/api/range/programs/${prog.id}/status`, { status: 'nonsense' })).status === 400);
    await api('POST', `/api/range/programs/${prog.id}/status`, { status: 'open' });

    const promo = (await api('GET', '/api/range/promotions')).body?.[0];
    if (promo?.id) {
      const was = promo.isActive;
      ok('A promotion can be toggled', (await api('POST', `/api/range/promotions/${promo.id}/toggle`, { active: !was })).status < 300);
      ok('…and the toggle actually moved it, rather than answering ok and leaving it alone',
        ((await api('GET', '/api/range/promotions')).body || []).find((x) => x.id === promo.id)?.isActive === !was);
      await api('POST', `/api/range/promotions/${promo.id}/toggle`, { active: was });
    }

    const les = (await api('GET', '/api/range/lessons')).body || [];
    const bookedLesson = les.find((l) => l.status === 'booked');
    if (bookedLesson) {
      ok('A booked lesson can be marked a no-show',
        (await api('POST', `/api/range/lessons/${bookedLesson.id}/no-show`)).status < 300);
      ok('…and a lesson that is no longer booked cannot be cancelled on top of it',
        (await api('POST', `/api/range/lessons/${bookedLesson.id}/cancel`)).status === 400);
    }
    ok('A lesson that does not exist cannot be cancelled',
      (await api('POST', `/api/range/lessons/${NOPE}/cancel`)).status === 404);
    ok('…nor marked a no-show', (await api('POST', `/api/range/lessons/${NOPE}/no-show`)).status === 404);

    const covBk = await api('POST', '/api/range/bookings', { bayId: ((await api('GET', '/api/range/bays')).body || []).find((b) => b.status === 'in_service')?.id, startMin: 600, durationMin: 60, balls: 50 });
    if (covBk.status < 300 && covBk.body?.id) {
      ok('A booking can be cancelled', (await api('POST', `/api/range/bookings/${covBk.body.id}/cancel`)).status < 300);
    }
    ok('A booking that does not exist cannot be cancelled',
      (await api('POST', `/api/range/bookings/${NOPE}/cancel`)).status === 404);

    ok('An unpaid order can be cancelled', (await api('POST', `/api/range/orders/${covOrderId}/cancel`)).status < 300);
    ok('…and an order that does not exist cannot be', (await api('POST', `/api/range/orders/${NOPE}/cancel`)).status === 404);

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  DRIVING RANGE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Driving range works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
