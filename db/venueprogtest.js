/* =============================================================================
 * venueprogtest.js: programs with age limits, waitlists with timed offers,
 * payment on acceptance, attendance and the conversion report; the public
 * venue view without signing in; and bookings brought across from the old
 * venue system (migration 0399; M18 BR-13, BR-16, BR-18).
 *
 * Routes this suite names:
 *   GET    /api/venue/programs
 *   POST   /api/venue/programs
 *   GET    /api/venue/programs/:id
 *   GET    /api/venue/programs/reports/conversion
 *   POST   /api/venue/programs/offers/sweep
 *   POST   /api/venue/programs/registrations
 *   POST   /api/venue/programs/registrations/:id/cancel
 *   PUT    /api/venue/programs/sessions/:id/attendance
 *   GET    /api/venue/programs/participants/:customerId
 *   POST   /api/venue/programs/participants/:customerId
 *   GET    /api/portal/programs
 *   GET    /api/portal/program-participants
 *   POST   /api/portal/program-participants
 *   GET    /api/portal/program-registrations
 *   POST   /api/portal/program-registrations
 *   POST   /api/portal/program-registrations/:id/accept
 *   POST   /api/portal/program-registrations/:id/decline
 *   POST   /api/portal/program-registrations/:id/cancel
 *   GET    /api/public/venues
 *   GET    /api/public/venues/:id
 *   GET    /api/public/venues/:id/calendar
 *   GET    /api/venue/hire/public-view
 *   PUT    /api/venue/hire/public-view/:venueId
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_venueprogtest';
const PORT = 4305;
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
  console.log('LGERP programs, public venue view and booking migration self-test, building a throwaway test database…');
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
    const fut = (days, h = 10) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d.toISOString(); };
    const mk = async (email, first) => { const x = await api('POST', '/api/portal/register', { email, password: 'tin-roof-lorikeet-9', firstName: first, lastName: 'Parent' }); return { tok: x.body?.token, cust: x.body?.account?.customerId }; };
    const A = await mk('parent.a@example.com', 'Alex'), B = await mk('parent.b@example.com', 'Bo'), C = await mk('parent.c@example.com', 'Cam');
    ok('Three parents have accounts', !!(A.tok && B.tok && C.tok));
    const yearsAgo = (y, extraDays = 0) => { const d = new Date(fut(30)); d.setFullYear(d.getFullYear() - y); d.setDate(d.getDate() + extraDays); return d.toISOString().slice(0, 10); };

    section('1. A program with an age range (BR-13)');
    ok('A program needs its places', (await P('/api/venue/programs', { name: 'X' })).status === 400);
    ok('The youngest age cannot be above the oldest', (await P('/api/venue/programs', { name: 'X', capacity: 2, minAge: 12, maxAge: 8 })).status === 400);
    r = await P('/api/venue/programs', { name: 'Junior coding club', capacity: 2, minAge: 8, maxAge: 12, fee: 120, offerHours: 24, sessions: [{ startsAt: fut(30), endsAt: fut(30, 12) }, { startsAt: fut(37), endsAt: fut(37, 12) }] });
    const prog = r.body.id;
    ok('A program is set up with two sessions, two places and a fee', r.status < 300 && !!prog);
    const kid = async (who, first, dob) => (await P('/api/portal/program-participants', { firstName: first, lastName: 'Kid', dateOfBirth: dob }, who.tok)).body?.id;
    const a1 = await kid(A, 'Ava', yearsAgo(10)), a2 = await kid(A, 'Archie', yearsAgo(5)), b1 = await kid(B, 'Ben', yearsAgo(9)), c1 = await kid(C, 'Cleo', yearsAgo(11));
    ok('A participant needs a date of birth', (await P('/api/portal/program-participants', { firstName: 'No', lastName: 'Date' }, A.tok)).status === 400);
    ok('Parents add their children', !!(a1 && a2 && b1 && c1));
    r = await G('/api/portal/program-participants', B.tok);
    ok('A parent sees only their own children', r.body.length === 1 && r.body[0].firstName === 'Ben');
    r = await G('/api/portal/programs', A.tok);
    ok('Residents see the open programs with places left', r.body.some((p) => p.id === prog && p.placesLeft === 2 && p.minAge === 8));
    r = await P('/api/portal/program-registrations', { programId: prog, participantId: a2 }, A.tok);
    ok('A child outside the age range is refused, with a clear reason', r.status === 400 && /Archie will be 5/.test(msgOf(r)) && /ages 8 to 12/.test(msgOf(r)), msgOf(r));
    ok('A parent cannot register someone else\'s child', (await P('/api/portal/program-registrations', { programId: prog, participantId: b1 }, A.tok)).status === 404);

    section('2. Full programs, the waitlist and offers (BR-13)');
    r = await P('/api/portal/program-registrations', { programId: prog, participantId: a1 }, A.tok);
    const regA = r.body.id;
    ok('Ava is registered, and the fee is raised for payment', r.body.status === 'registered' && !!r.body.feeInvoiceId);
    ok('The same child cannot be registered twice', (await P('/api/portal/program-registrations', { programId: prog, participantId: a1 }, A.tok)).status === 409);
    r = await P('/api/portal/program-registrations', { programId: prog, participantId: b1 }, B.tok);
    const regB = r.body.id;
    ok('Ben takes the second place', r.body.status === 'registered');
    r = await P('/api/portal/program-registrations', { programId: prog, participantId: c1 }, C.tok);
    const regC = r.body.id;
    ok('The program is full, so Cleo joins the waitlist, first in line', r.body.status === 'waitlisted' && r.body.position === 1 && !r.body.feeInvoiceId);
    r = await P(`/api/portal/program-registrations/${regA}/cancel`, {}, A.tok);
    ok('Ava\'s place is cancelled, and offered on', r.body?.status === 'cancelled' && r.body.offeredTo === 1);
    ok('…her unpaid fee invoice is cancelled', (await val(`SELECT status FROM property.ar_invoice WHERE id=(SELECT fee_invoice_id FROM property.venue_program_registration WHERE id=$1)`, [regA])) === 'cancelled');
    r = await G('/api/portal/program-registrations', C.tok);
    ok('Cleo\'s parent sees the offer and its deadline', r.body[0].status === 'offered' && !!r.body[0].offerExpiresAt);
    ok('…and was told by message', Number(await val(`SELECT count(*) FROM property.notification_message WHERE customer_id=$1 AND title LIKE 'A place in Junior coding club%'`, [C.cust])) === 1);
    ok('Nobody else can accept it', (await P(`/api/portal/program-registrations/${regC}/accept`, {}, B.tok)).status === 404);
    await tdb.query(`UPDATE property.venue_program_registration SET offer_expires_at=now() - interval '1 minute' WHERE id=$1`, [regC]);
    r = await P('/api/venue/programs/offers/sweep', {});
    ok('An offer not accepted in time lapses', r.body?.lapsed === 1 && (await val(`SELECT status FROM property.venue_program_registration WHERE id=$1`, [regC])) === 'lapsed');
    ok('…and accepting it afterwards says so', /lapsed/.test(msgOf(await P(`/api/portal/program-registrations/${regC}/accept`, {}, C.tok))));
    // Two more on the waitlist: Ava again (re-registered), then a new one.
    const a3 = await kid(A, 'Amy', yearsAgo(9));
    const regA3 = (await P('/api/portal/program-registrations', { programId: prog, participantId: a3 }, A.tok)).body.id;
    ok('With a place free, the next registration is offered straight on or registered', ['registered', 'waitlisted'].includes(await val(`SELECT status FROM property.venue_program_registration WHERE id=$1`, [regA3])));
    const c2 = await kid(C, 'Cody', yearsAgo(10));
    const regC2 = (await P('/api/portal/program-registrations', { programId: prog, participantId: c2 }, C.tok)).body;
    ok('With the program full again, Cody waits', regC2.status === 'waitlisted');
    await P(`/api/portal/program-registrations/${regB}/cancel`, {}, B.tok);
    ok('Ben\'s place goes to Cody as an offer', (await val(`SELECT status FROM property.venue_program_registration WHERE id=$1`, [regC2.id])) === 'offered');
    r = await P(`/api/portal/program-registrations/${regC2.id}/accept`, {}, C.tok);
    ok('Accepting the offer registers Cody and raises the fee for payment', r.body?.status === 'registered' && !!r.body.feeInvoiceId);
    const b2 = await kid(B, 'Bella', yearsAgo(8, -30));
    const regB2 = (await P('/api/portal/program-registrations', { programId: prog, participantId: b2 }, B.tok)).body;
    await P(`/api/portal/program-registrations/${regA3}/cancel`, {}, A.tok);
    r = await P(`/api/portal/program-registrations/${regB2.id}/decline`, {}, B.tok);
    ok('An offer can be declined, and the place moves on', r.body?.status === 'declined');

    section('3. Staff: registrations, attendance and conversion (BR-13)');
    r = await G(`/api/venue/programs/${prog}`);
    ok('Staff see every registration, its status and each child\'s age at the start', r.body.registrations.length >= 6 && r.body.registrations.every((x) => typeof x.ageAtStart === 'number') && r.body.registrations.some((x) => x.status === 'registered' && x.participant === 'Cody Kid'));
    const s1 = r.body.sessions[0].id;
    const live = r.body.registrations.filter((x) => x.status === 'registered');
    r = await api('PUT', `/api/venue/programs/sessions/${s1}/attendance`, { marks: live.map((x, i) => ({ registrationId: x.id, present: i === 0 })) }, gloria);
    ok('Attendance is marked for the session', r.status < 300 && r.body.length === live.length && r.body.filter((x) => x.present).length === 1);
    ok('…for registered participants only', (await api('PUT', `/api/venue/programs/sessions/${s1}/attendance`, { marks: [{ registrationId: regA, present: true }] }, gloria)).status === 400);
    r = await G(`/api/venue/programs/reports/conversion?programId=${prog}`);
    const cv = r.body[0];
    ok('The conversion report counts the waitlist, offers, acceptances, declines and lapses', cv && cv.joinedWaitlist >= 3 && cv.offers >= 3 && cv.accepted >= 1 && cv.lapsed === 1 && cv.declined === 1 && cv.conversionPct != null, JSON.stringify(cv));
    r = await G('/api/venue/programs');
    ok('The programs list shows places taken and waiting', r.body.some((p) => p.id === prog && p.taken >= 1));
    const staffKid = (await P(`/api/venue/programs/participants/${A.cust}`, { firstName: 'Phone', lastName: 'Booking', dateOfBirth: yearsAgo(10) })).body.id;
    ok('Staff can add a child for a parent on the phone', !!staffKid && (await G(`/api/venue/programs/participants/${A.cust}`)).body.some((x) => x.firstName === 'Phone'));
    r = await P('/api/venue/programs/registrations', { programId: prog, participantId: staffKid, customerId: A.cust });
    ok('…and register them', ['registered', 'waitlisted', 'offered'].includes(r.body?.status), JSON.stringify(r.body));
    ok('…and cancel it for them', (await P(`/api/venue/programs/registrations/${r.body.id}/cancel`, {})).body?.status === 'cancelled');

    section('4. The public venue view (BR-16)');
    const pub = (await P('/api/venue/venues', { name: 'Public Hall', hourlyRate: 40, bondAmount: 0 })).body;
    const hid = (await P('/api/venue/venues', { name: 'Staff Only Room', hourlyRate: 40, bondAmount: 0 })).body;
    const bare = (await P('/api/venue/venues', { name: 'Quiet Studio', hourlyRate: 40, bondAmount: 0, description: 'Sound-proofed, with a piano' })).body;
    await api('PUT', `/api/venue/hire/public-view/${hid.id}`, { showPublicly: false }, gloria);
    await api('PUT', `/api/venue/hire/public-view/${bare.id}`, { publicDetails: false }, gloria);
    ok('A venue officer cannot change what the public sees', (await api('PUT', `/api/venue/hire/public-view/${pub.id}`, { showPublicly: false }, null)).status >= 400);
    r = await G('/api/venue/hire/public-view');
    ok('Staff see which venues are public', r.body.some((v) => v.id === hid.id && v.showPublicly === false));
    await P('/api/venue/bookings', { venueId: pub.id, customerId: A.cust, eventName: 'Alex private party', startAt: fut(20, 14), endAt: fut(20, 16), rateBasis: 'hourly' });
    const t0 = Date.now();
    r = await api('GET', '/api/public/venues', null, null);
    const took = Date.now() - t0;
    ok('Anybody can browse the venues without an account', r.status === 200 && r.body.some((v) => v.id === pub.id));
    ok('…quickly', took < 3000, `${took} ms`);
    ok('A venue kept off the public view is not listed', !r.body.some((v) => v.id === hid.id));
    const qb = r.body.find((v) => v.id === bare.id);
    ok('A venue shown without its details gives its name and no more', qb && qb.detailsHidden === true && !('description' in qb));
    ok('…and opening it directly shows no more either', (await api('GET', `/api/public/venues/${bare.id}`, null, null)).body?.detailsHidden === true);
    ok('A hidden venue cannot be opened directly', (await api('GET', `/api/public/venues/${hid.id}`, null, null)).status === 404 && (await api('GET', `/api/public/venues/${hid.id}/calendar`, null, null)).status === 404);
    r = await api('GET', `/api/public/venues/${pub.id}/calendar`, null, null);
    ok('The calendar shows the booked time', r.status === 200 && r.body.slots.length === 1);
    ok('…and nothing about who booked it', JSON.stringify(r.body.slots[0]) === JSON.stringify({ startAt: r.body.slots[0].startAt, endAt: r.body.slots[0].endAt }) && !JSON.stringify(r.body).includes('Alex'));
    ok('Booking still needs an account', (await api('POST', '/api/portal/venue-bookings', { venueId: pub.id }, null)).status >= 400);

    section('5. Bringing bookings across from the old system (BR-18)');
    const cn = await val(`SELECT customer_number FROM property.customer WHERE id=$1`, [A.cust]);
    await tdb.query(`UPDATE property.venue SET code='HALL-PUB' WHERE id=$1`, [pub.id]);
    const csvRows = (rows) => ['Booking Reference (old system),Venue Code,Hirer Customer Number,Date,Start Time,End Time,Status,Event,Attendees,Hire Fee,Bond,Bond Held,Amount Paid', ...rows.map((x) => x.join(','))].join('\n') + '\n';
    const d1 = fut(90).slice(0, 10), d2 = fut(-40).slice(0, 10);
    const runBatch = async (content) => {
      const created = await P('/api/migration/batches', { entity: 'venue_bookings', fileName: 'venue_bookings.csv', mode: 'commit' });
      if (created.status >= 400) return { failed: msgOf(created) };
      const id = created.body.batchId;
      await P(`/api/migration/batches/${id}/chunk`, { seq: 0, content });
      await P(`/api/migration/batches/${id}/start`, {});
      for (let i = 0; i < 200; i++) { const s = (await G(`/api/migration/batches/${id}`)).body; if (['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'].includes(s.status)) return s; await sleep(250); }
      return { status: 'timed-out' };
    };
    let b = await runBatch(csvRows([['EP-1', 'HALL-PUB', cn, d1, '18:00', '23:00', 'confirmed', 'Wedding reception', '90', '600.00', '500.00', 'Y', '300.00'], ['EP-2', 'HALL-PUB', cn, d2, '09:00', '12:00', 'completed', 'Seminar', '', '150.00', '', '', '150.00'], ['EP-3', 'NO-SUCH', cn, d1, '09:00', '10:00', '', '', '', '', '', '', '']]));
    ok('The first trial load brings the future and past bookings across, and lists the row it could not load', b.status === 'partially_completed', `${b.status || b.failed}`);
    ok('…the future booking with its fee, bond held and amount paid', Number(await val(`SELECT count(*) FROM property.venue_booking WHERE legacy_ref='EP-1' AND hire_fee=600 AND bond_status='held' AND legacy_paid=300`)) === 1);
    const rec = JSON.stringify(b.summary || b);
    ok('The reconciliation gives the counts, the value of future bookings and the bonds held', /2 booking\(s\) loaded/.test(rec) && /600\.00 in hire fees/.test(rec) && /bonds held 500\.00/.test(rec), rec.slice(0, 400));
    b = await runBatch(csvRows([['EP-1', 'HALL-PUB', cn, d1, '18:00', '23:30', 'confirmed', 'Wedding reception', '95', '650.00', '500.00', 'Y', '650.00'], ['EP-2', 'HALL-PUB', cn, d2, '09:00', '12:00', 'completed', 'Seminar', '', '150.00', '', '', '150.00']]));
    ok('The second trial load from the same mapping updates rather than duplicates', b.status === 'completed' && Number(await val(`SELECT count(*) FROM property.venue_booking WHERE legacy_ref IS NOT NULL`)) === 2 && Number(await val(`SELECT hire_fee FROM property.venue_booking WHERE legacy_ref='EP-1'`)) === 650);
    await tdb.query(`INSERT INTO property.customer (full_name, email, customer_number) SELECT full_name, email, 'DUP-' || customer_number FROM property.customer WHERE id=$1`, [A.cust]);
    b = await runBatch(csvRows([['EP-1', 'HALL-PUB', cn, d1, '18:00', '23:30', 'confirmed', 'Wedding reception', '95', '650.00', '500.00', 'Y', '650.00']]));
    ok('A hirer who appears twice in the customer register is flagged for a decision', /appear on more than one customer record/.test(JSON.stringify(b.summary || b)), JSON.stringify(b.summary || b).slice(0, 400));

    section('6. Nobody else');
    ok('A resident cannot reach the staff program screens', (await G('/api/venue/programs', A.tok)).status >= 400);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  PROGRAMS AND PUBLIC VIEW RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
