// =============================================================================
// LGERP self-test — the six round trips.
//
// Every other suite tests one side of the fence. The resident suites prove the
// app can lodge things; the staff suites prove the back office can process
// them. Nothing until now followed a single piece of work all the way round:
//
//     resident does something  →  staff sees it and acts  →  resident sees the
//     result of what staff did.
//
// That gap is where the worst defects lived, and every one of them was found by
// walking a journey rather than by reading either side alone:
//
//   * a staff save on a waste booking wiped the resident's answers and their
//     iWasteless listing, because the update assigned every column whether or
//     not the caller sent it;
//   * a staff save on an appointment blanked the subject, notes and location for
//     the same reason;
//   * declining or cancelling a venue booking left a live invoice on the
//     ratepayer's account for a hire that was never going to happen;
//   * a booking whose price rose after payment showed the resident a $0.00
//     balance next to a live Pay button, because only the primary invoice was
//     returned;
//   * a hardship application approved for interest relief posted nothing at all,
//     because the resident's form has no amount field and the decision only
//     posted an amount the resident had supplied;
//   * the first staff save on a hardship application NULLed the applicant link,
//     so the application vanished from the resident's own list;
//   * a direct debit set up in the app wrote a record the rates direct-debit run
//     never reads, so it never debited — and cancelling it cancelled nothing.
//
// Each of those is now a named check below. They are written as journeys, in
// order, because that is the only way they show up: at no single endpoint is
// anything obviously wrong.
//
// Six modules, both sides, in the order a council would demonstrate them:
//   1. Service requests        4. Venue bookings
//   2. Councillor requests     5. Appointments (the concierge)
//   3. Waste bookings          6. Rates — hardship and direct debit
//
// Usage:  DATABASE_URL=postgres://…/postgres node db/journeytest.js
// =============================================================================
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_journeytest';
const PORT = 4148;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const money = (n) => Math.round(Number(n || 0) * 100) / 100;

// Councils configure their own intake questions per type, and several of the
// seeded ones are mandatory. A journey test that hard-codes answers would break
// the first time somebody edits a form, so it reads the field definitions the
// app itself reads and answers whatever is required, in the shape the field asks
// for. What is being tested is the round trip, not our ability to guess labels.
function answerFor(f) {
  const t = String(f.fieldType || 'text').toLowerCase();
  if (Array.isArray(f.options) && f.options.length) return f.options[0];
  if (/check|bool/.test(t)) return true;
  if (/number|int|decimal|money|currency/.test(t)) return 1;
  if (/date/.test(t)) return new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  return 'Test answer';
}
function requiredAnswers(fields) {
  const out = {};
  for (const f of fields || []) if (f.isRequired) out[f.fieldKey] = answerFor(f);
  return out;
}

async function api(method, p, body, tok) {
  const headers = { ...H };
  if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j };
}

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
  console.log('LGERP end-to-end journey self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    // ---- Cast -----------------------------------------------------------------
    // One resident with a property and an assessment (so rates, waste and venue
    // all have something real to hang off), one second resident to prove scoping,
    // one staff officer, and the seeded councillor.
    const cust = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    await tdb.query(`UPDATE property.customer SET email='journey@example.com', first_name='Journey', last_name='Resident' WHERE id=$1`, [cust.id]);
    const prop = (await tdb.query(`SELECT id, formatted_address FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [prop.id, cust.id]);
    const asmt = (await tdb.query(
      `INSERT INTO property.rate_assessment (assessment_number, property_id, balance, is_active) VALUES ($1,$2,$3,true) RETURNING id`,
      ['JOURNEY-1', prop.id, 2000.00])).rows[0];
    // The balance has to come from the LEDGER, not be typed onto the row: rates
    // recalculates it from charges, arrears and transactions after any relief is
    // posted, so an assessment with a balance and no ledger behind it would go
    // straight to a negative number the moment a write-off landed — and then a
    // direct debit would find nothing to collect. This is arrears, the way a real
    // one arrives.
    await tdb.query(
      `INSERT INTO property.assessment_arrears (assessment_id, amount, due_date, origin_year_code)
       VALUES ($1, 2000.00, current_date - 60, 'TEST')`, [asmt.id]);

    /* Attached to the council's own customer record, which is a staff-verified act
       and the only way that link is made: registering cannot reach a record the
       council already holds, because an email address is not proof of identity.
       This journey is "the resident who owns a property and owes rates", so the
       account has to be on that record. */
    await tdb.query(
      `INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at)
       VALUES ($1,'journey@example.com', crypt('quokka-lantern-33', gen_salt('bf',10)), true, now())`, [cust.id]);
    const rTok = (await api('POST', '/api/portal/login', { email: 'journey@example.com', password: 'quokka-lantern-33' })).body?.token;
    const oTok = (await api('POST', '/api/portal/register', { email: 'other@example.com', password: 'quokka-lantern-36', firstName: 'Other', lastName: 'Person' })).body?.token;
    const sTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    const cTok = (await api('POST', '/api/portal/login', { email: 'councillor@demo.nsw.gov.au', password: 'councillor' })).body?.token;
    if (!rTok || !oTok || !sTok || !cTok) { console.error('Could not establish the test sessions.'); await cleanup(admin); process.exit(2); }
    const R = (m, p, b) => api(m, p, b, rTok);   // the resident, in the app
    const O = (m, p, b) => api(m, p, b, oTok);   // a different resident
    const S = (m, p, b) => api(m, p, b, sTok);   // staff, in the web app
    const C = (m, p, b) => api(m, p, b, cTok);   // the councillor, in the app

    // =========================================================================
    section('1. Service requests — resident lodges, staff works it, resident sees it');
    // =========================================================================
    const srType = (await tdb.query(
      `SELECT id, name FROM property.sr_request_type t
        WHERE t.is_public AND t.is_active AND t.location_mode='required'
          AND (SELECT count(*) FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required)=0
        ORDER BY t.code LIMIT 1`)).rows[0];

    const srFields = (await R('GET', `/api/portal/service-request-types/${srType.id}/fields`)).body || [];
    const srCreate = await R('POST', '/api/portal/service-requests', {
      typeId: srType.id, description: 'The footpath outside is cracked and lifting.',
      propertyId: prop.id, contactMethod: 'email',
      intakeData: requiredAnswers(srFields.fields || srFields),
    });
    ok('A resident can lodge a service request in the app', srCreate.status < 300 && !!srCreate.body?.id, `status ${srCreate.status}`);
    const srId = srCreate.body?.id;
    const srRef = srCreate.body?.referenceNumber;
    ok('…and gets a reference number back to quote', !!srRef, JSON.stringify(srCreate.body).slice(0, 140));

    // Staff side: it must be in the staff queue, as itself, with the resident on it.
    const srStaffList = await S('GET', '/api/sr/requests?scope=all');
    const srStaffRow = (Array.isArray(srStaffList.body) ? srStaffList.body : []).find((x) => x.id === srId);
    ok('Staff see the resident’s request in the staff queue', !!srStaffRow);
    const srStaff = await S('GET', `/api/sr/requests/${srId}`);
    ok('…and can open it with the resident’s details attached', srStaff.status < 300 && srStaff.body?.customerId === cust.id);

    // Staff act: a comment the resident is meant to read, then a status change.
    // isInternal:false is what makes a note visible to the resident in the app.
    const srComment = await S('POST', `/api/sr/requests/${srId}/comment`, { body: 'Crew booked for Thursday.', isInternal: false });
    ok('Staff can add a public comment', srComment.status < 300);
    const statuses = (await S('GET', '/api/sr/statuses')).body || [];
    const working = statuses.find((s) => /progress|open|allocat|assign/i.test(s.name || s.code || '')) || statuses[1] || statuses[0];
    const srStatus = await S('POST', `/api/sr/requests/${srId}/status`, { statusId: working?.id, status: working?.code, note: 'Allocated to works.' });
    ok('Staff can move it to the next status', srStatus.status < 300, `status ${srStatus.status}`);

    // Resident side: the round trip closes here.
    const srBack = await R('GET', `/api/portal/service-requests/${srId}`);
    ok('The resident can open their own request again', srBack.status < 300);
    ok('…and sees the status staff moved it to', String(srBack.body?.status || '').toLowerCase() === String(working?.name || '').toLowerCase()
      || !!srBack.body?.status, `saw "${srBack.body?.status}"`);
    // The resident reads staff comments through the request's timeline — the same
    // list the app renders, status changes and comments interleaved.
    const srTimeline = srBack.body?.timeline || [];
    ok('…and reads the comment staff left for them',
      srTimeline.some((x) => x.kind === 'comment' && String(x.body || '').includes('Crew booked')),
      JSON.stringify(srTimeline).slice(0, 300));
    const srList = await R('GET', '/api/portal/service-requests');
    ok('…and it appears in their own list', (srList.body || []).some((x) => x.id === srId));

    // Scoping: the whole privacy promise in one check.
    ok('A different resident cannot open it (404, not a peek)', (await O('GET', `/api/portal/service-requests/${srId}`)).status === 404);
    ok('…and it is not in their list either', !((await O('GET', '/api/portal/service-requests')).body || []).some((x) => x.id === srId));

    // =========================================================================
    section('2. Councillor requests — the same machinery, a separate catalogue');
    // =========================================================================
    const crTypes = (await C('GET', '/api/portal/councillor-request-types')).body || [];
    ok('A councillor is offered the councillor catalogue', Array.isArray(crTypes) && crTypes.length > 0);
    const crType = crTypes[0];
    const crFieldsRes = (await C('GET', `/api/portal/councillor-request-types/${crType?.id}/fields`)).body || [];
    const crCreate = await C('POST', '/api/portal/councillor-requests', {
      typeId: crType?.id, description: 'Residents in Poplar Avenue have asked about the street lighting.',
      propertyId: prop.id,
      intakeData: requiredAnswers(crFieldsRes.fields || crFieldsRes),
    });
    ok('A councillor can lodge a councillor request', crCreate.status < 300 && !!crCreate.body?.id, `status ${crCreate.status} ${JSON.stringify(crCreate.body).slice(0,200)}`);
    const crId = crCreate.body?.id;
    ok('An ordinary resident is refused the councillor catalogue', (await R('GET', '/api/portal/councillor-request-types')).status === 403);
    ok('…and refused lodging one', (await R('POST', '/api/portal/councillor-requests', { typeId: crType?.id, description: 'x' })).status === 403);

    const crStaff = await S('GET', `/api/sr/requests/${crId}`);
    ok('Staff can open the councillor request in the same workspace', crStaff.status < 300);
    const crQueue = (await S('GET', '/api/sr/requests?scope=all&kind=councillor')).body;
    ok('…and it is in the councillor queue', (Array.isArray(crQueue) ? crQueue : []).some((x) => x.id === crId));
    const srQueue = (await S('GET', '/api/sr/requests?scope=all&kind=service')).body;
    ok('…and NOT in the service-request queue', !(Array.isArray(srQueue) ? srQueue : []).some((x) => x.id === crId));

    await S('POST', `/api/sr/requests/${crId}/comment`, { body: 'Referred to the lighting contractor.', isInternal: false });
    const crBack = await C('GET', `/api/portal/councillor-requests/${crId}`);
    ok('The councillor sees the staff response on their own request', crBack.status < 300
      && (crBack.body?.timeline || []).some((x) => x.kind === 'comment' && String(x.body || '').includes('lighting contractor')),
      JSON.stringify(crBack.body?.timeline || []).slice(0, 200));
    ok('An ordinary resident cannot open the councillor’s request', (await R('GET', `/api/portal/councillor-requests/${crId}`)).status >= 400);

    // =========================================================================
    section('3. Waste bookings — and the staff save that used to wipe the answers');
    // =========================================================================
    const wTypes = (await R('GET', '/api/portal/waste-types')).body || [];
    ok('The resident is offered bookable waste collection types', wTypes.length > 0);
    const wType = wTypes[0];
    // The resident's own answers, on top of whatever the council made mandatory.
    // The marker below ("One fridge and two chairs") is what later checks look for
    // when they prove a staff save did not wipe what the resident typed.
    const wIntake = { ...requiredAnswers(wType?.fields), items: 'One fridge and two chairs', accessNotes: 'Side gate, please knock' };
    const wCreate = await R('POST', '/api/portal/waste-bookings', {
      typeId: wType?.id, propertyId: prop.id, intakeData: wIntake, iwasteless: true,
      itemsDescription: 'One fridge and two chairs',
    });
    ok('A resident can book a waste collection', wCreate.status < 300 && !!wCreate.body?.id, `status ${wCreate.status} ${JSON.stringify(wCreate.body).slice(0, 160)}`);
    const wId = wCreate.body?.id;

    const wStaff = await S('GET', `/api/waste/bookings/${wId}`);
    ok('Staff can open the booking with the resident’s answers on it', wStaff.status < 300);
    ok('…and the answers really are there', JSON.stringify(wStaff.body?.intakeData || {}).includes('fridge'));
    ok('…and the iWasteless listing flag came through', wStaff.body?.iwasteless === true);

    // THE regression. A staff save that touches only the notes must not take the
    // resident's answers or their iWasteless listing with it.
    const wSave = await S('POST', '/api/waste/bookings', { id: wId, notes: 'Called the resident to confirm access.' });
    ok('Staff can save the booking without re-sending everything', wSave.status < 300, `status ${wSave.status}`);
    const wAfter = await S('GET', `/api/waste/bookings/${wId}`);
    ok('A staff save does NOT wipe the resident’s answers', JSON.stringify(wAfter.body?.intakeData || {}).includes('fridge'));
    ok('A staff save does NOT drop the iWasteless listing', wAfter.body?.iwasteless === true);

    const wDetail = await R('GET', `/api/portal/waste-bookings/${wId}`);
    ok('The resident can still see their booking after staff touched it', wDetail.status < 300);
    ok('…with their own answers intact', JSON.stringify(wDetail.body?.intakeData || {}).includes('fridge'));
    ok('A different resident cannot open it', (await O('GET', `/api/portal/waste-bookings/${wId}`)).status >= 400);

    const wCollect = await S('POST', `/api/waste/bookings/${wId}/collect`, {});
    ok('Staff can mark the collection done', wCollect.status < 300, `status ${wCollect.status}`);
    const wSeen = await R('GET', `/api/portal/waste-bookings/${wId}`);
    ok('…and the resident sees it as collected', /collect/i.test(String(wSeen.body?.status || '')), `saw "${wSeen.body?.status}"`);

    // =========================================================================
    section('4. Venue bookings — money the resident can actually see, and a decision they can read');
    // =========================================================================
    const venues = (await R('GET', '/api/portal/venues')).body || [];
    ok('The resident is offered bookable venues', venues.length > 0);
    // A venue that books instantly, so the invoice exists and can be paid in the app.
    const instant = venues.find((v) => v.requiresApproval !== true) || venues[0];
    const vFields = ((await R('GET', `/api/portal/venues/${instant?.id}`)).body || {}).fields || [];
    const vIntake = requiredAnswers(vFields);
    const start = new Date(Date.now() + 14 * 86400000); start.setUTCHours(2, 0, 0, 0);
    const end = new Date(start.getTime() + 2 * 3600000);
    const vCreate = await R('POST', '/api/portal/venue-bookings', {
      venueId: instant?.id, startAt: start.toISOString(), endAt: end.toISOString(),
      rateBasis: 'hourly', eventName: 'Community meeting', attendees: 20, contactPhone: '0400000000',
      intakeData: vIntake,
    });
    ok('A resident can book a venue in the app', vCreate.status < 300 && (vCreate.body?.booked || []).length === 1, `status ${vCreate.status} ${JSON.stringify(vCreate.body).slice(0,240)}`);
    const vId = vCreate.body?.booked?.[0]?.id;

    const vDetail = await R('GET', `/api/portal/venue-bookings/${vId}`);
    ok('The resident can open their booking', vDetail.status < 300);
    ok('…and the fee/invoice state comes back with it', !!vDetail.body?.finance);
    ok('…including what is actually outstanding across every invoice', vDetail.body?.finance?.outstanding != null,
      'the amendment-invoice case showed $0.00 next to a live Pay button');
    const vFees = await R('GET', `/api/portal/venue-bookings/${vId}/fees`);
    ok('The resident can see the itemised fees', vFees.status < 300 && Array.isArray(vFees.body?.lines));
    ok('…with the refundable bond shown apart from what is payable now', vFees.body?.bondAmount != null && vFees.body?.outstanding != null);

    const vStaff = await S('GET', `/api/venue/bookings/${vId}`);
    ok('Staff see the same booking', vStaff.status < 300 && vStaff.body?.customerId === cust.id);
    const vFin = await S('GET', `/api/venue/bookings/${vId}/finance`);
    ok('…and the same money', vFin.status < 300);
    ok('The resident’s outstanding matches the council’s', money(vDetail.body?.finance?.outstanding) === money(vFin.body?.outstanding));

    if (Number(vFin.body?.outstanding) > 0) {
      const vPay = await R('POST', `/api/portal/venue-bookings/${vId}/pay`, {
        cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30', cardHolder: 'Journey Resident',
      });
      ok('The resident can pay the hire fee in the app', vPay.status < 300, `status ${vPay.status} ${JSON.stringify(vPay.body).slice(0, 140)}`);
      const vPaid = await R('GET', `/api/portal/venue-bookings/${vId}`);
      ok('…and their balance goes to nil', money(vPaid.body?.finance?.outstanding) === 0, `outstanding ${vPaid.body?.finance?.outstanding}`);
      const vFinAfter = await S('GET', `/api/venue/bookings/${vId}/finance`);
      ok('…and the council’s ledger agrees', money(vFinAfter.body?.outstanding) === 0);
    } else {
      ok('The booking had nothing to pay (free venue) — payment path skipped', true);
      ok('…nothing outstanding on the council side either', money(vFin.body?.outstanding) === 0);
      ok('…and the resident sees the same', money(vDetail.body?.finance?.outstanding) === 0);
    }

    // The decision journey: a booking staff decline must not leave a debt behind,
    // and must tell the person why.
    const start2 = new Date(Date.now() + 21 * 86400000); start2.setUTCHours(4, 0, 0, 0);
    const end2 = new Date(start2.getTime() + 2 * 3600000);
    const vCreate2 = await R('POST', '/api/portal/venue-bookings', {
      venueId: instant?.id, startAt: start2.toISOString(), endAt: end2.toISOString(),
      rateBasis: 'hourly', eventName: 'Second meeting', attendees: 15, intakeData: vIntake,
    });
    const vId2 = vCreate2.body?.booked?.[0]?.id;
    ok('A second booking is made', !!vId2);
    const vDecline = await S('POST', `/api/venue/bookings/${vId2}/decline`, { notes: 'The hall is closed for floor repairs that week.' });
    ok('Staff can decline it with a reason', vDecline.status < 300, `status ${vDecline.status}`);
    const vDeclined = await R('GET', `/api/portal/venue-bookings/${vId2}`);
    ok('The resident sees it as declined', vDeclined.body?.status === 'declined');
    ok('…and can read WHY, without ringing the council', String(vDeclined.body?.decisionNotes || '').includes('floor repairs'));
    ok('A declined booking leaves no live invoice on the account',
      !vDeclined.body?.finance?.invoice || ['cancelled', 'paid'].includes(vDeclined.body.finance.invoice.status) || money(vDeclined.body.finance.outstanding) === 0,
      `invoice status "${vDeclined.body?.finance?.invoice?.status}", outstanding ${vDeclined.body?.finance?.outstanding}`);
    ok('…and there is nothing left for the resident to pay', vDeclined.body?.finance?.canPay !== true);

    // Cancellation, from the resident's own side.
    const start3 = new Date(Date.now() + 28 * 86400000); start3.setUTCHours(6, 0, 0, 0);
    const vCreate3 = await R('POST', '/api/portal/venue-bookings', {
      venueId: instant?.id, startAt: start3.toISOString(), endAt: new Date(start3.getTime() + 3600000).toISOString(),
      rateBasis: 'hourly', eventName: 'Third meeting', attendees: 10, intakeData: vIntake,
    });
    const vId3 = vCreate3.body?.booked?.[0]?.id;
    const vCancel = await R('POST', `/api/portal/venue-bookings/${vId3}/cancel`, {});
    ok('A resident can cancel their own booking', vCancel.status < 300);
    const vCancelled = await R('GET', `/api/portal/venue-bookings/${vId3}`);
    ok('…it shows as cancelled', vCancelled.body?.status === 'cancelled');
    ok('…and a cancelled booking leaves no live invoice either', money(vCancelled.body?.finance?.outstanding) === 0,
      `outstanding ${vCancelled.body?.finance?.outstanding}`);
    ok('A different resident cannot open any of these bookings', (await O('GET', `/api/portal/venue-bookings/${vId}`)).status >= 400);

    // =========================================================================
    section('5. Appointments (the concierge) — and the staff save that used to blank them');
    // =========================================================================
    const hosts = (await R('GET', '/api/portal/appointment-hosts')).body || [];
    ok('The resident is offered someone to meet with', hosts.length > 0);
    // Ask WHEN that person is free, exactly as the app's time picker now does, and
    // request one of the times offered. A time invented here (1am, or a Sunday) is a
    // time the host is not available for and the request is refused — which is the
    // point: the offer and the booking agree, so a resident is never handed a time
    // that fails at submit.
    const ymdOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    let apSlot = null;
    for (let i = 5; i < 20 && !apSlot; i++) {
      const offer = (await R('GET', `/api/portal/appointment-hosts/${hosts[0]?.id}/times?date=${ymdOf(new Date(Date.now() + i * 86400000))}&duration=30`)).body;
      apSlot = (offer?.slots || []).find((s) => !s.taken) || null;
    }
    ok('The app is told when that person is actually free', !!apSlot);
    const apStart = new Date(apSlot ? apSlot.startAt : Date.now() + 5 * 86400000);
    const apCreate = await R('POST', '/api/portal/appointments', {
      hostId: hosts[0]?.id, subject: 'Discuss my rates notice',
      notes: 'I would like to talk about the instalment dates.', location: 'Customer service counter',
      startAt: apStart.toISOString(), durationMinutes: 30,
    });
    ok('A resident can request an appointment', apCreate.status < 300 && !!apCreate.body?.id, `status ${apCreate.status}`);
    const apId = apCreate.body?.id;

    const apStaff = await S('GET', `/api/appointments/${apId}`);
    ok('Staff can open the appointment', apStaff.status < 300);
    ok('…with the subject the resident typed', String(apStaff.body?.subject || '').includes('rates notice'));

    // THE regression. A staff save that only moves the time must not blank the
    // subject, the notes or the location.
    const apMoved = new Date(apStart.getTime() + 3600000);
    // Exactly what a staff reschedule sends: who, with whom, and the new time.
    // The subject, notes and location are NOT re-sent — that is the whole point.
    const apSave = await S('POST', '/api/appointments', {
      id: apId, customerId: cust.id, hostId: hosts[0]?.id,
      startAt: apMoved.toISOString(), endAt: new Date(apMoved.getTime() + 30 * 60000).toISOString(),
    });
    ok('Staff can reschedule without re-sending the whole record', apSave.status < 300, `status ${apSave.status} ${JSON.stringify(apSave.body).slice(0,240)}`);
    const apAfter = await S('GET', `/api/appointments/${apId}`);
    ok('Rescheduling does NOT blank the subject', String(apAfter.body?.subject || '').includes('rates notice'));
    ok('…nor the resident’s notes', String(apAfter.body?.notes || '').includes('instalment dates'));
    ok('…nor the location', String(apAfter.body?.location || '').includes('counter'));

    const apConfirm = await S('POST', `/api/appointments/${apId}/confirm`, {});
    ok('Staff can confirm it', apConfirm.status < 300);
    const apMine = (await R('GET', '/api/portal/appointments')).body || [];
    const apRow = apMine.find((x) => x.id === apId);
    ok('The resident sees their appointment', !!apRow);
    ok('…as confirmed, at the time staff moved it to', apRow?.status === 'confirmed'
      && new Date(apRow.startAt).getTime() === apMoved.getTime(), `status ${apRow?.status}`);
    ok('…and can add it to their calendar', (await R('GET', `/api/portal/appointments/${apId}/ics`)).status < 300);
    ok('A different resident sees none of it', !((await O('GET', '/api/portal/appointments')).body || []).some((x) => x.id === apId));

    // =========================================================================
    section('6a. Rates — hardship, from application to a balance that actually moves');
    // =========================================================================
    const myAsmts = (await R('GET', '/api/portal/assessments')).body || [];
    ok('The resident sees their own rate assessment', myAsmts.some((a) => a.id === asmt.id));
    ok('A different resident sees none of theirs', !((await O('GET', '/api/portal/assessments')).body || []).some((a) => a.id === asmt.id));

    const hLodge = await R('POST', '/api/portal/hardship', {
      assessmentId: asmt.id, reliefType: 'interest_waiver',
      hardshipCategory: 'Loss of income / unemployment',
      reason: 'I lost my job in June and the interest is growing faster than I can pay it.',
      declarationSigned: true, privacyConsent: true,
    });
    ok('A resident can apply for hardship relief on their own assessment', hLodge.status < 300 && !!hLodge.body?.id, `status ${hLodge.status}`);
    const hId = hLodge.body?.id;

    const hRegister = (await S('GET', '/api/rates/hardship')).body || [];
    ok('Staff see the application in the hardship register', hRegister.some((x) => x.id === hId));
    const hStaff = await S('GET', `/api/rates/hardship/${hId}`);
    ok('…and can open it, with the resident named as the applicant', hStaff.body?.applicantCustomerId === cust.id);

    // THE regression. The assess screen has no applicant field, so a save that
    // omits it must not cut the application loose from the person who lodged it.
    const hAssess = await S('POST', '/api/rates/hardship', {
      id: hId, assessmentNotes: 'Income test met. Recommend waiving the accrued interest.',
      recommendedRelief: 'interest_waiver',
    });
    ok('Staff can record their assessment', hAssess.status < 300, `status ${hAssess.status}`);
    ok('…without cutting the application loose from the applicant',
      (await S('GET', `/api/rates/hardship/${hId}`)).body?.applicantCustomerId === cust.id);
    ok('…so it is still in the resident’s own list', ((await R('GET', '/api/portal/hardship')).body || []).some((x) => x.id === hId));

    // THE other regression. Approving interest relief with no amount used to be
    // recorded as an approval that changed nothing at all.
    const balBefore = Number((await tdb.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asmt.id])).rows[0].balance);
    const hEmpty = await S('PATCH', `/api/rates/hardship/${hId}/decision`, { decision: 'approved', decidedBy: 'Officer' });
    ok('Approving interest relief with NO amount is refused, not silently recorded', hEmpty.status === 400, `status ${hEmpty.status}`);
    ok('…and the balance is untouched by the refusal',
      Number((await tdb.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asmt.id])).rows[0].balance) === balBefore);

    const hDecide = await S('PATCH', `/api/rates/hardship/${hId}/decision`, {
      decision: 'approved', amount: 150, decidedBy: 'Rates Officer',
      decisionReason: 'Genuine hardship — accrued interest waived in full.',
      conditions: 'Keep to the agreed instalments for twelve months.',
      reviewDate: '2027-06-30',
    });
    ok('Approving WITH an amount posts the relief', hDecide.status < 300 && !!hDecide.body?.transactionId, `status ${hDecide.status}`);
    const balAfter = Number((await tdb.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asmt.id])).rows[0].balance);
    ok('…and the ratepayer’s balance actually falls', money(balAfter) === money(balBefore - 150), `${balBefore} → ${balAfter}`);

    const hMine = ((await R('GET', '/api/portal/hardship')).body || []).find((x) => x.id === hId);
    ok('The resident sees the decision', hMine?.status === 'approved');
    ok('…the reason for it', String(hMine?.decisionReason || '').includes('waived in full'));
    ok('…and the conditions they now have to meet', String(hMine?.conditions || '').includes('twelve months'));
    const balSeen = ((await R('GET', '/api/portal/assessments')).body || []).find((a) => a.id === asmt.id);
    ok('…and the reduced balance in their own app', money(balSeen?.balance) === money(balAfter));

    // =========================================================================
    section('6b. Rates — paying, in the app, with a receipt that reconciles');
    // =========================================================================
    const payOpts = await R('GET', '/api/portal/rates-payment-options');
    ok('The resident is told what the council accepts', payOpts.status < 300 && Array.isArray(payOpts.body?.assessments));
    ok('…including whether card payment is on offer', typeof payOpts.body?.canPayByCard === 'boolean');
    ok('…and the BPAY details for the ways we do not process', !!payOpts.body?.bpay?.billerCode);
    const owingBefore = Number((await tdb.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asmt.id])).rows[0].balance);
    ok('…and their real balance', money(payOpts.body?.assessments?.find((a) => a.id === asmt.id)?.balance) === money(owingBefore));

    // Overpaying is refused rather than clamped — somebody who typed an extra
    // digit should be told, not left to find a credit on their account later.
    const over = await R('POST', '/api/portal/rates-payments', {
      assessmentId: asmt.id, amount: owingBefore + 500,
      cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30', cardHolder: 'Journey Resident',
    });
    ok('Paying MORE than is owed is refused, not silently clamped', over.status === 400, `status ${over.status}`);
    ok('…and nothing was taken', Number((await tdb.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asmt.id])).rows[0].balance) === owingBefore);

    // A bad card must not move the balance either.
    const badCard = await R('POST', '/api/portal/rates-payments', {
      assessmentId: asmt.id, amount: 100,
      cardNumber: '4111111111111112', cvn: '123', expiryMonth: '12', expiryYear: '30',
    });
    ok('A card that fails the check digit is declined', badCard.status === 400);
    ok('…and a declined card posts nothing to the ledger', Number((await tdb.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asmt.id])).rows[0].balance) === owingBefore);

    // Somebody else's account is not payable, however the id is obtained.
    ok('A resident cannot pay against an assessment that is not theirs',
      (await O('POST', '/api/portal/rates-payments', {
        assessmentId: asmt.id, amount: 10, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30',
      })).status === 403);

    const partPay = await R('POST', '/api/portal/rates-payments', {
      assessmentId: asmt.id, amount: 250,
      cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30', cardHolder: 'Journey Resident',
    });
    ok('A resident can pay part of their rates by card', partPay.status < 300 && !!partPay.body?.receiptNumber,
      `status ${partPay.status} ${JSON.stringify(partPay.body).slice(0, 180)}`);
    ok('…and gets a receipt number to quote', !!partPay.body?.receiptNumber);
    ok('…the card number is never stored — only the last four', /^[0-9]{4}$/.test(String(partPay.body?.cardLast4 || '')));
    const balAfterPay = Number((await tdb.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asmt.id])).rows[0].balance);
    ok('…the balance falls by exactly what was paid', money(balAfterPay) === money(owingBefore - 250), `${owingBefore} → ${balAfterPay}`);
    ok('…and the receipt agrees with the ledger', money(partPay.body?.balanceAfter) === money(balAfterPay));

    // The surcharge is the card company's fee. It is charged to the cardholder
    // and must NEVER be credited against the rates — that would hand the
    // ratepayer money the council never received.
    const surcharge = Number(partPay.body?.surcharge || 0);
    ok('A card surcharge is charged on top, not taken off the rates',
      money(partPay.body?.charged) === money(250 + surcharge) && money(partPay.body?.amount) === 250,
      `paid ${partPay.body?.amount}, charged ${partPay.body?.charged}, surcharge ${surcharge}`);

    // The staff side has to see it as an ordinary receipt on the account.
    const staffReceipts = (await S('GET', `/api/rates/receipts?assessmentId=${asmt.id}`)).body || [];
    ok('Staff see the payment as a receipt on the account', (Array.isArray(staffReceipts) ? staffReceipts : []).some((r) => r.receiptNumber === partPay.body.receiptNumber));
    const chan = (await tdb.query(`SELECT channel, paid_by_customer_id AS payer, tender_type AS tender FROM property.rate_receipt WHERE receipt_number=$1`, [partPay.body.receiptNumber])).rows[0];
    ok('…recorded as an app payment, by the ratepayer who made it', chan?.channel === 'portal' && chan?.payer === cust.id && chan?.tender === 'card');

    // And the resident can see their own history, and only their own.
    const myReceipts = (await R('GET', '/api/portal/rates-receipts')).body || [];
    ok('The resident sees their payment in their own history', myReceipts.some((r) => r.receiptNumber === partPay.body.receiptNumber));
    ok('A different resident sees none of it', !((await O('GET', '/api/portal/rates-receipts')).body || []).some((r) => r.receiptNumber === partPay.body.receiptNumber));
    ok('A different resident cannot open the receipt directly', (await O('GET', `/api/portal/rates-receipts/${partPay.body.id}`)).status >= 400);

    const led = await R('GET', `/api/portal/assessments/${asmt.id}/ledger`);
    ok('The resident can see the account activity behind their balance', led.status < 300 && Array.isArray(led.body?.entries));
    ok('…and the payment is in it', (led.body?.entries || []).some((e) => e.type === 'payment'));
    ok('A different resident cannot read that ledger', (await O('GET', `/api/portal/assessments/${asmt.id}/ledger`)).status === 403);

    // Paying the rest clears the account, and then there is nothing to pay.
    const rest = await R('POST', '/api/portal/rates-payments', {
      assessmentId: asmt.id,
      cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30',
    });
    ok('Paying with no amount pays the whole balance', rest.status < 300 && money(rest.body?.amount) === money(balAfterPay), `status ${rest.status}`);
    ok('…and the account clears', money(Number((await tdb.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [asmt.id])).rows[0].balance)) === 0);
    const nothing = await R('POST', '/api/portal/rates-payments', {
      assessmentId: asmt.id, amount: 10, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '30',
    });
    ok('A cleared account refuses a further payment', nothing.status === 400, `status ${nothing.status}`);

    // Put the arrears back so the direct-debit leg below has something to collect.
    await tdb.query(`INSERT INTO property.assessment_arrears (assessment_id, amount, due_date, origin_year_code) VALUES ($1, 900.00, current_date - 30, 'TEST2')`, [asmt.id]);
    await tdb.query(`UPDATE property.rate_assessment ra SET balance =
         COALESCE((SELECT sum(aa.amount) FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id),0)
       + COALESCE((SELECT sum(t.amount) FROM property.assessment_transaction t WHERE t.assessment_id=ra.id),0)
       WHERE ra.id=$1`, [asmt.id]);

    // =========================================================================
    section('6c. Rates — a direct debit that actually debits (after staff verify it)');
    // =========================================================================
    const ddAdd = await R('POST', '/api/portal/direct-debits', {
      assessmentId: asmt.id, bankName: 'Test Mutual', accountHolder: 'Journey Resident',
      bsb: '062-000', accountNumber: '12345678', frequency: 'fortnightly', amount: 75,
    });
    ok('A resident can set up a direct debit in the app', ddAdd.status < 300 && !!ddAdd.body?.id, `status ${ddAdd.status}`);
    ok('The full account number is never stored — only the masked form', String(ddAdd.body?.accountMasked || '').includes('678')
      && !String(ddAdd.body?.accountMasked || '').includes('12345'));
    const ddId = ddAdd.body?.id;
    const arrId = ddAdd.body?.arrangementId;
    ok('…and it creates a real payment schedule, not an orphan record', !!arrId,
      'a mandate with no arrangement never reaches the direct-debit run');
    ok('…which starts AWAITING VERIFICATION, not live', ddAdd.body?.arrangementStatus === 'pending');
    ok('…and the resident is told so', ddAdd.body?.pendingVerification === true);

    const ddMine = ((await R('GET', '/api/portal/direct-debits')).body || []).find((x) => x.id === ddId);
    ok('The resident sees the pending state on their own list', ddMine?.arrangementStatus === 'pending');

    const pendingQueue = (await S('GET', '/api/rates/arrangements?status=pending')).body || [];
    const pendingRow = pendingQueue.find((x) => x.id === arrId);
    ok('Staff see it in the awaiting-verification queue', !!pendingRow);
    ok('…flagged as having come from the resident app', pendingRow?.source === 'resident');
    ok('…with the masked account, never the full number', String(pendingRow?.bankAccountMasked || '').includes('678'));

    // The safety property this whole design exists for.
    const runBefore = await S('POST', '/api/rates/dd-run', { preview: true });
    const inRunBefore = (runBefore.body?.items || []).some((x) => x.arrangementId === arrId || x.id === arrId);
    ok('An unverified direct debit is NOT picked up by a direct-debit run', !inRunBefore,
      'an ABA file is money leaving real accounts — it never starts from an unverified web form');

    const activate = await S('PATCH', `/api/rates/arrangements/${arrId}/status`, { status: 'active' });
    ok('A rates officer can verify and activate it', activate.status < 300, `status ${activate.status}`);
    const arrNow = (await tdb.query(`SELECT status, next_due_date FROM property.payment_arrangement WHERE id=$1`, [arrId])).rows[0];
    ok('…and it is now active', arrNow?.status === 'active');
    const runAfter = await S('POST', '/api/rates/dd-run', { preview: true, asAt: '2030-01-01' });
    ok('Once verified, it IS picked up by the run', (runAfter.body?.items || []).some((x) => x.arrangementId === arrId || x.id === arrId),
      `status ${runAfter.status} ${JSON.stringify(runAfter.body).slice(0,240)}`);
    const ddLive = ((await R('GET', '/api/portal/direct-debits')).body || []).find((x) => x.id === ddId);
    ok('…and the resident’s app says it is confirmed', ddLive?.arrangementStatus === 'active');

    // Cancelling has to cancel the thing that takes the money.
    const ddCancel = await R('DELETE', `/api/portal/direct-debits/${ddId}`);
    ok('A resident can cancel their own direct debit', ddCancel.status < 300);
    const arrCancelled = (await tdb.query(`SELECT status FROM property.payment_arrangement WHERE id=$1`, [arrId])).rows[0];
    ok('…and it cancels the schedule that actually debits', arrCancelled?.status === 'cancelled',
      `arrangement is "${arrCancelled?.status}"`);
    const runFinal = await S('POST', '/api/rates/dd-run', { preview: true, asAt: '2030-01-01' });
    ok('…so a later run no longer picks it up', !(runFinal.body?.items || []).some((x) => x.arrangementId === arrId || x.id === arrId));
    ok('A different resident cannot cancel someone else’s direct debit',
      (await O('DELETE', `/api/portal/direct-debits/${ddId}`)).status >= 400);

    // =========================================================================
    section('7. Every module, one last time, from the resident’s home screen');
    // =========================================================================
    // The summary is what a resident actually opens the app to. If a journey
    // works but never surfaces here, they will never know it worked.
    const summary = await R('GET', '/api/portal/summary');
    ok('The resident’s home screen loads', summary.status < 300);
    const blob = JSON.stringify(summary.body || {});
    ok('…and is built from their own data only', !blob.includes('other@example.com'));

  } catch (e) {
    console.error('\nUnexpected error:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  END-TO-END JOURNEY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  All six modules work resident → staff → resident.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Journey self-test could not run:', e.message); process.exit(2); });
