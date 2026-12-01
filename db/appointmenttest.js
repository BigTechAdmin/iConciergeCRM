/* =============================================================================
 * LGERP Customer Appointments self-test. Builds a throwaway database and proves
 * the Concierge appointments module end to end — configurable hosts, booking an
 * appointment for a customer with a host, the double-booking guard, the calendar
 * date-range query, status changes, and permission gating. Run with Test.bat or:
 *   node appointmenttest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_appttest';
const PORT = 4130;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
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
  console.log('LGERP Customer Appointments self-test — building a throwaway test database…');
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

  try {
    section('0. Access control');
    ok('Unauthenticated access is refused', (await api('GET', '/api/appointments')).status === 401);

    section('1. Configurable hosts (who an appointment is with)');
    const hosts0 = (await G('/api/appointments/hosts')).body || [];
    ok('Default hosts are seeded (Mayor / Deputy Mayor / General Manager)',
      hosts0.length >= 3 && hosts0.some((h) => h.name === 'Mayor') && hosts0.some((h) => h.name === 'General Manager'));
    const mayor = hosts0.find((h) => h.name === 'Mayor');
    const newHost = await P('/api/appointments/hosts', { name: 'Director of Planning', title: 'Planning & Environment' });
    ok('A new host can be added', newHost.status < 300 && !!newHost.body?.id);
    ok('The new host appears in the active list', ((await G('/api/appointments/hosts?activeOnly=1')).body || []).some((h) => h.id === newHost.body.id));

    section('2. Create an appointment for a customer with a host');
    const cust = (await tdb.query(`SELECT id, full_name FROM property.customer LIMIT 1`)).rows[0];
    ok('Found a customer to book for', !!cust);
    const mk = (extra = {}) => P('/api/appointments', { customerId: cust.id, hostId: mayor.id, subject: 'Meet the Mayor', startAt: '2030-09-21T10:30:00Z', endAt: '2030-09-21T12:00:00Z', ...extra });
    const appt = await mk();
    ok('An appointment is created with a reference number', appt.status < 300 && !!appt.body?.id && /^AP/.test(String(appt.body?.appointmentNumber || '')), `ref ${appt.body?.appointmentNumber}`);
    const got = (await G(`/api/appointments/${appt.body.id}`)).body;
    ok('It reads back with the customer, host and subject', got.customer === cust.full_name && got.host === 'Mayor' && got.subject === 'Meet the Mayor' && got.status === 'pending_confirmation');

    section('3. Validation');
    ok('End before start is rejected', (await mk({ endAt: '2030-09-21T10:00:00Z' })).status === 400);
    ok('Missing customer is rejected', (await P('/api/appointments', { hostId: mayor.id, startAt: '2030-09-22T10:00:00Z', endAt: '2030-09-22T11:00:00Z' })).status === 400);
    ok('Missing host is rejected', (await P('/api/appointments', { customerId: cust.id, startAt: '2030-09-22T10:00:00Z', endAt: '2030-09-22T11:00:00Z' })).status === 400);

    section('4. A host can’t be double-booked');
    const clash = await mk({ startAt: '2030-09-21T11:00:00Z', endAt: '2030-09-21T12:30:00Z' }); // overlaps the first
    ok('An overlapping appointment for the same host is refused', clash.status === 400 && /clash/i.test(clash.body?.message || ''));
    const forced = await mk({ startAt: '2030-09-21T11:00:00Z', endAt: '2030-09-21T12:30:00Z', override: true });
    ok('…but an officer can override the clash', forced.status < 300 && !!forced.body?.id);
    const other = await P('/api/appointments', { customerId: cust.id, hostId: newHost.body.id, subject: 'Planning chat', startAt: '2030-09-21T11:00:00Z', endAt: '2030-09-21T12:00:00Z' });
    ok('A different host at the same time is fine (no clash across hosts)', other.status < 300);

    section('5. Calendar range + filters');
    const inRange = (await G('/api/appointments?from=2030-09-01T00:00:00Z&to=2030-10-01T00:00:00Z')).body || [];
    ok('The calendar date-range query returns the September appointments', inRange.length >= 3 && inRange.every((a) => a.startAt >= '2030-09-01' && a.startAt < '2030-10-01'));
    ok('A range in a different month returns none', ((await G('/api/appointments?from=2031-01-01T00:00:00Z&to=2031-02-01T00:00:00Z')).body || []).length === 0);
    ok('Filtering by host returns only that host’s appointments', ((await G(`/api/appointments?hostId=${mayor.id}`)).body || []).every((a) => a.host === 'Mayor'));
    ok('Filtering by customer works', ((await G(`/api/appointments?customerId=${cust.id}`)).body || []).some((a) => a.id === appt.body.id));

    section('6. Lifecycle: Pending → Confirm → Check in → Check out');
    const conf = await P(`/api/appointments/${appt.body.id}/confirm`, {});
    ok('An appointment can be confirmed', conf.body?.status === 'confirmed' && !!conf.body?.confirmedAt);
    const chin = await P(`/api/appointments/${appt.body.id}/checkin`, {});
    ok('A confirmed appointment can be checked in', chin.body?.status === 'checked_in' && !!chin.body?.checkedInAt);
    const chout = await P(`/api/appointments/${appt.body.id}/checkout`, {});
    ok('A checked-in appointment can be checked out', chout.body?.status === 'checked_out' && !!chout.body?.checkedOutAt);
    ok('Filtering by status returns the checked-out one', ((await G('/api/appointments?status=checked_out')).body || []).some((a) => a.id === appt.body.id));
    const canc = await P(`/api/appointments/${forced.body.id}/cancel`, { reason: 'Customer rescheduled' });
    ok('An appointment can be cancelled with a reason', canc.body?.status === 'cancelled' && /rescheduled/i.test(canc.body?.cancelReason || ''));
    // A cancelled appointment frees the host's slot again.
    const reuse = await mk({ startAt: '2030-09-21T11:00:00Z', endAt: '2030-09-21T12:30:00Z' });
    ok('Cancelling frees the slot — the same host/time can be booked again', reuse.status < 300);
    // The 'scheduled'/'completed' legacy status aliases still map onto the new lifecycle.
    ok('Legacy "completed" status maps to checked_out', (await P(`/api/appointments/${other.body.id}/status`, { status: 'completed' })).body?.status === 'checked_out');

    // =========================================================================
    section('7. When a host can be seen — and the app offering only that');
    // =========================================================================
    // The resident app used to show every half hour from 9am to 4:30pm, every day of
    // the year, for every host: a timetable it made up for itself. People asked for
    // Sundays, for times already taken, and for tomorrow morning when the host wants
    // a day's notice — and the request was refused after the form was filled in. The
    // availability is council configuration now, and this section holds the offer and
    // the acceptance together: everything offered is bookable, everything else is
    // refused with a reason.
    const ymdL = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const nextDowL = (dow, from = 3) => { const d = new Date(Date.now() + from * 86400000); while (d.getDay() !== dow) d.setDate(d.getDate() + 1); return d; };
    const hostCfg = await P('/api/appointments/hosts', { id: newHost.body.id, name: 'Director of Planning', title: 'Planning & Environment', availableDays: '2,4', availableFrom: '10:00', availableTo: '12:00', slotMinutes: 30, minNoticeHours: 24 });
    ok('A host’s available days, hours, slot length and notice can be configured', hostCfg.status < 300);
    const cfg = ((await G('/api/appointments/hosts')).body || []).find((h) => h.id === newHost.body.id);
    ok('…and read back on the host', cfg?.availableDays === '2,4' && cfg?.availableFrom === '10:00' && cfg?.availableTo === '12:00' && Number(cfg?.slotMinutes) === 30);
    ok('Renaming a host does not silently reset when they are available',
      (await P('/api/appointments/hosts', { id: newHost.body.id, name: 'Director of Planning & Environment' })).status < 300
      && ((await G('/api/appointments/hosts')).body || []).find((h) => h.id === newHost.body.id)?.availableDays === '2,4');

    const tue = nextDowL(2, 3), sun = nextDowL(0, 3);
    const offer = (await G(`/api/appointments/hosts/${newHost.body.id}/times?date=${ymdL(tue)}&duration=30`)).body;
    ok('The times offered sit inside the host’s window, at their slot length',
      offer.slots.length === 4 && offer.slots[0].start === '10:00' && offer.slots[3].start === '11:30',
      offer.slots.map((s) => s.start).join(','));
    const offSun = (await G(`/api/appointments/hosts/${newHost.body.id}/times?date=${ymdL(sun)}&duration=30`)).body;
    ok('A day the host does not work offers nothing, and says why', offSun.slots.length === 0 && /available on Sundays/i.test(offSun.reason || ''), offSun.reason);
    const offToday = (await G(`/api/appointments/hosts/${newHost.body.id}/times?date=${ymdL(new Date())}&duration=30`)).body;
    ok('Inside the host’s notice period nothing is offered, and it says why', offToday.slots.length === 0 && !!offToday.reason, offToday.reason);

    // The resident surface: what the app is offered is what the request accepts.
    await api('POST', '/api/portal/register', { email: 'apptprobe@example.com', password: 'appt-probe-8821', firstName: 'Ada', lastName: 'Asker' });
    const rTok = (await api('POST', '/api/portal/login', { email: 'apptprobe@example.com', password: 'appt-probe-8821' })).body?.token;
    const RG = (p) => api('GET', p, null, rTok);
    const RP = (p, b) => api('POST', p, b, rTok);
    const rHost = ((await RG('/api/portal/appointment-hosts')).body || []).find((h) => h.id === newHost.body.id);
    ok('The app is told when each host is available', Array.isArray(rHost?.availableDays) && rHost.availableDays.join(',') === '2,4' && rHost.availableFrom === '10:00');
    const rOffer = (await RG(`/api/portal/appointment-hosts/${newHost.body.id}/times?date=${ymdL(tue)}&duration=30`)).body;
    ok('The app asks for the times rather than inventing them', (rOffer.slots || []).length === 4);
    let refusedOffered = 0; const taken = [];
    for (const s of (rOffer.slots || []).filter((x) => !x.taken)) {
      const r = await RP('/api/portal/appointments', { hostId: newHost.body.id, subject: 'Offer check', startAt: s.startAt, durationMinutes: 30 });
      if (r.status >= 300) refusedOffered++; else taken.push(r.body.id);
    }
    ok('Every time the app is offered is one the request accepts', refusedOffered === 0, `${refusedOffered} refused`);
    const reOffer = (await RG(`/api/portal/appointment-hosts/${newHost.body.id}/times?date=${ymdL(tue)}&duration=30`)).body;
    ok('Once booked, those times show as taken rather than being offered again',
      (reOffer.slots || []).every((s) => s.taken) && /fully booked/i.test(reOffer.reason || ''), reOffer.reason);
    const clashReq = await RP('/api/portal/appointments', { hostId: newHost.body.id, subject: 'Clash', startAt: new Date(`${ymdL(tue)}T10:00:00`).toISOString(), durationMinutes: 30 });
    ok('Asking for a time that is now taken is refused, and says so', clashReq.status === 400 && /just taken|another/i.test(clashReq.body?.message || ''), clashReq.body?.message);
    const sunReq = await RP('/api/portal/appointments', { hostId: newHost.body.id, subject: 'Sunday', startAt: new Date(`${ymdL(sun)}T10:00:00`).toISOString(), durationMinutes: 30 });
    ok('Asking for a day the host does not work is refused, naming the day', sunReq.status === 400 && /Sundays/i.test(sunReq.body?.message || ''), sunReq.body?.message);
    const earlyReq = await RP('/api/portal/appointments', { hostId: newHost.body.id, subject: 'Too early', startAt: new Date(`${ymdL(nextDowL(4, 3))}T08:15:00`).toISOString(), durationMinutes: 30 });
    ok('Asking outside the host’s hours is refused, and gives the hours', earlyReq.status === 400 && /10:00–12:00/.test(earlyReq.body?.message || ''), earlyReq.body?.message);

    // ---- A host whose slots are not half an hour ----------------------------
    // Every check above names its own `durationMinutes`, which is what the app
    // does — and is exactly why this went unnoticed. Asked WITHOUT one, the times
    // endpoint answered in the host's own slot length while the request endpoint
    // assumed a flat 30 minutes, so the two disagreed for every council that set a
    // host to anything else. A host seen in 15-minute slots offered the last slot
    // of the day and then refused it, because the write path was asking about the
    // half hour starting there, which runs past the end of the host's day.
    const quick = await P('/api/appointments/hosts', {
      name: 'Duty Planner', title: 'Counter enquiries',
      availableDays: '1,2,3,4,5,6,7', availableFrom: '08:15', availableTo: '09:00', slotMinutes: 15, minNoticeHours: 0,
    });
    const quickSaved = ((await G('/api/appointments/hosts')).body || []).find((h) => h.id === quick.body?.id);
    ok('A host can be set to 15-minute slots', quick.status < 300 && Number(quickSaved?.slotMinutes) === 15, `${quick.status} ${quickSaved?.slotMinutes}`);
    const qDate = ymdL(new Date(Date.now() + 3 * 86400000));
    const qOffer = (await RG(`/api/portal/appointment-hosts/${quick.body.id}/times?date=${qDate}`)).body;
    ok('Asked with no length, the times endpoint answers in the host’s own slot length',
      Number(qOffer.slotMinutes) === 15 && Number(qOffer.durationMinutes) === 15 && (qOffer.slots || []).length === 3,
      `slot=${qOffer.slotMinutes} dur=${qOffer.durationMinutes} slots=${(qOffer.slots || []).length}`);
    let qRefused = 0; const qMade = [];
    for (const s of (qOffer.slots || []).filter((x) => !x.taken)) {
      const r = await RP('/api/portal/appointments', { hostId: quick.body.id, subject: 'Short slot', startAt: s.startAt });
      if (r.status >= 300) qRefused++; else qMade.push(r.body.id);
    }
    ok('Asked with no length either, the request accepts every slot that was offered — the last of the day included',
      qRefused === 0, `${qRefused} of ${(qOffer.slots || []).length} refused`);
    const qLengths = [];
    for (const id of qMade) { const a = (await G(`/api/appointments/${id}`)).body; qLengths.push(Math.round((new Date(a.endAt) - new Date(a.startAt)) / 60000)); }
    ok('…and each is booked for the host’s slot length, not a borrowed half hour',
      qLengths.length === 3 && qLengths.every((m) => m === 15), qLengths.join(','));

    // An appointment that has been and gone is a record, not something to cancel.
    ok('A resident can cancel an appointment that is still ahead of them',
      (await RP(`/api/portal/appointments/${taken[0]}/cancel`, { reason: 'Something came up' })).status < 300);
    await P(`/api/appointments/${taken[1]}/checkin`, {});
    await P(`/api/appointments/${taken[1]}/checkout`, {});
    const cancelDone = await RP(`/api/portal/appointments/${taken[1]}/cancel`, { reason: 'oops' });
    ok('A finished appointment can no longer be “cancelled” by the resident', cancelDone.status === 400, `${cancelDone.status} ${cancelDone.body?.message}`);
    ok('…and it still reads as checked out', (await G(`/api/appointments/${taken[1]}`)).body?.status === 'checked_out');

    /* ---- RETIRING A HOST, AND THE COUNTER'S OWN NUMBER -------------------
     *
     * A delete and a read the coverage ratchet found nothing driving. The
     * delete carries the most important rule in this module's configuration:
     * a host who has ever taken an appointment CANNOT be deleted, because
     * deleting them would orphan or erase the record of appointments residents
     * actually attended. They are retired instead, which stops them being
     * offered and keeps their history. */
    const freshHost = await P('/api/appointments/hosts', { name: 'Acting Coordinator', title: 'Stood in for a fortnight' });
    ok('A host nobody has booked is set up', freshHost.status < 300 && !!freshHost.body?.id, `status ${freshHost.status}`);
    const gone = await api('DELETE', `/api/appointments/hosts/${freshHost.body.id}`, null, tok);
    ok('…and can be deleted outright, because there is no history to lose',
      gone.status < 300, `status ${gone.status}`);
    ok('…and is off the list a resident picks from',
      !((await G('/api/appointments/hosts')).body || []).some((h) => h.id === freshHost.body.id));
    /* AND THE ONE THAT MATTERS. newHost has taken appointments by now. */
    const bookedDelete = await api('DELETE', `/api/appointments/hosts/${newHost.body.id}`, null, tok);
    ok('A HOST WHO HAS TAKEN APPOINTMENTS CANNOT BE DELETED, because it would erase what residents attended',
      bookedDelete.status === 400, `status ${bookedDelete.status}`);
    ok('…and the refusal says how many, and what to do instead',
      /appointment/i.test(bookedDelete.body?.message || '') && /retire|Available for booking/i.test(bookedDelete.body?.message || ''),
      (bookedDelete.body?.message || '').slice(0, 110));
    ok('…and the host is still there, with their appointments',
      ((await G('/api/appointments/hosts')).body || []).some((h) => h.id === newHost.body.id));
    ok('Deleting a host who does not exist fails cleanly',
      (await api('DELETE', '/api/appointments/hosts/00000000-0000-0000-0000-000000000000', null, tok)).status >= 400);
    /* The counter's own number, which the dashboard tile reads. */
    const count = await G('/api/appointments/count');
    ok('The appointment count is readable on its own, for the tile that shows it',
      count.status === 200 && Number(count.body?.total) >= 1, JSON.stringify(count.body));
    /* AND IT CARRIES THE CAP, which is the whole reason the count is its own
       route: a register at its cap reports a page of rows and a true total, and
       a tile that counted the page would understate it. */
    ok('…and it says what the cap is, so a tile never reports the size of one page as the total',
      Number(count.body?.cap) > 0, JSON.stringify(count.body));
  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  APPOINTMENTS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Customer Appointments works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Appointments self-test could not run:', e.message); process.exit(2); });
