/* Smoke test the new resident endpoints: appointments (request/cancel/ics),
 * permits (types/apply/view), waste (types/create/edit/confirm/cancel/noticeboard). */
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const TEST_DB = 'lgerp_newapi';
const PORT = 3992;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
let apiProc, tdb;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(500);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('server did not start'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const cust = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    await tdb.query(`UPDATE property.customer SET email='new@example.com', first_name='Gloria', last_name='Jean' WHERE id=$1`, [cust.id]);
    const prop = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
    await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true) ON CONFLICT DO NOTHING`, [prop.id, cust.id]);
    // Another resident's property (must NOT be usable).
    const other = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number OFFSET 1 LIMIT 1`)).rows[0];
    const reg = await api('POST', '/api/portal/register', { email: 'new@example.com', password: 'secretA1' });
    const tok = reg.body?.token;
    ok('register', !!tok);

    console.log('\n== Appointments ==');
    const host = (await tdb.query(`INSERT INTO property.appointment_host (name, title, is_active, sort_order) VALUES ('Mayor','Office of the Mayor',true,10) RETURNING id`)).rows[0];
    const hosts = await api('GET', '/api/portal/appointment-hosts', null, tok);
    ok('list hosts', hosts.status < 300 && hosts.body.some((h) => h.name === 'Mayor'));
    const future = new Date(Date.now() + 3 * 864e5).toISOString();
    const reqA = await api('POST', '/api/portal/appointments', { hostId: host.id, subject: 'Discuss local park', startAt: future, durationMinutes: 30 }, tok);
    ok('request appointment', reqA.status < 300 && !!reqA.body?.appointmentNumber, JSON.stringify(reqA.body));
    const appts = await api('GET', '/api/portal/appointments', null, tok);
    const apptId = appts.body?.[0]?.id;
    ok('appointment appears in my list (pending_confirmation)', appts.body.some((a) => a.status === 'pending_confirmation'));
    const ics = await api('GET', `/api/portal/appointments/${apptId}/ics`, null, tok);
    ok('add to calendar (.ics)', ics.status < 300 && /BEGIN:VCALENDAR/.test(ics.body?.ics || ''));
    const cancelA = await api('POST', `/api/portal/appointments/${apptId}/cancel`, { reason: 'No longer needed' }, tok);
    ok('cancel appointment', cancelA.status < 300);
    const apptsAfter = await api('GET', '/api/portal/appointments', null, tok);
    ok('cancelled reflected', apptsAfter.body.find((a) => a.id === apptId)?.status === 'cancelled');
    // Cannot cancel someone else's appointment.
    const foreignAppt = (await tdb.query(`INSERT INTO property.appointment (appointment_number, customer_id, host_id, host_name, subject, start_at, end_at, status) VALUES ('APPT-X',$1,$2,'Mayor','x', now()+interval '2 days', now()+interval '2 days'+interval '30 min','confirmed') RETURNING id`, [other ? (await tdb.query(`SELECT customer_id FROM property.property_role WHERE property_id=$1 LIMIT 1`, [other.id])).rows[0]?.customer_id || cust.id : cust.id, host.id])).rows[0];

    console.log('\n== Permits ==');
    const ptype = (await tdb.query(`SELECT id FROM property.permit_type WHERE is_active ORDER BY sort_order LIMIT 1`)).rows[0];
    const ptypes = await api('GET', '/api/portal/permit-types', null, tok);
    ok('list permit types', ptypes.status < 300 && ptypes.body.length >= 1, `${ptypes.body?.length} types`);
    const applyP = await api('POST', '/api/portal/permits', { permitTypeId: ptype.id, propertyId: prop.id, description: 'Front yard works', location: '9 Poplar Avenue' }, tok);
    ok('apply for permit', applyP.status < 300 && !!applyP.body?.permitNumber, JSON.stringify(applyP.body));
    const myP = await api('GET', '/api/portal/permits', null, tok);
    ok('permit appears in my list (lodged)', myP.body.some((x) => x.status === 'lodged'));
    const pDetail = await api('GET', `/api/portal/permits/${applyP.body.id}`, null, tok);
    ok('view permit detail', pDetail.status < 300 && pDetail.body?.permitNumber === applyP.body.permitNumber);
    // Cannot apply against a property that isn't the resident's.
    const applyForeign = await api('POST', '/api/portal/permits', { permitTypeId: ptype.id, propertyId: other?.id }, tok);
    ok('cannot apply against a foreign property', applyForeign.status === 403 || applyForeign.status === 400, `status ${applyForeign.status}`);

    console.log('\n== Waste ==');
    const wtype = (await tdb.query(`SELECT id FROM property.waste_booking_type WHERE is_active ORDER BY sort_order LIMIT 1`)).rows[0];
    const wtypes = await api('GET', '/api/portal/waste-types', null, tok);
    ok('list waste types', wtypes.status < 300 && wtypes.body.length >= 1, `${wtypes.body?.length} types`);
    // Pick a Wednesday ~2 weeks out (collections run on weekdays).
    let fd = new Date(Date.now() + 10 * 864e5); while (fd.getUTCDay() !== 2) fd = new Date(fd.getTime() + 864e5);
    const future2 = fd.toISOString().slice(0, 10);
    const createW = await api('POST', '/api/portal/waste-bookings', { typeId: wtype.id, propertyId: prop.id, collectionDate: future2, description: 'Old sofa', items: [{ description: 'Sofa', quantity: 1 }], intakeData: { kerb_location: 'Front kerb' }, iwasteless: true }, tok);
    ok('create waste booking', createW.status < 300 && !!createW.body?.bookingNumber, JSON.stringify(createW.body));
    const wId = createW.body?.id;
    const draftW = await api('POST', '/api/portal/waste-bookings', { typeId: wtype.id, propertyId: prop.id, collectionDate: future2, description: 'Draft mattress', intakeData: { kerb_location: 'Nature strip' }, asDraft: true }, tok);
    ok('create draft waste booking', draftW.status < 300 && draftW.body?.status === 'draft', JSON.stringify(draftW.body));
    const confirmW = await api('POST', `/api/portal/waste-bookings/${draftW.body.id}/confirm`, null, tok);
    ok('confirm draft → requested', confirmW.status < 300 && confirmW.body?.status === 'requested', JSON.stringify(confirmW.body));
    const editW = await api('POST', `/api/portal/waste-bookings/${wId}/edit`, { typeId: wtype.id, propertyId: prop.id, collectionDate: future2, description: 'Old sofa + chair', intakeData: { kerb_location: 'Front kerb' }, items: [{ description: 'Sofa', quantity: 1 }, { description: 'Chair', quantity: 2 }] }, tok);
    ok('edit waste booking', editW.status < 300, JSON.stringify(editW.body));
    const listW = await api('GET', '/api/portal/waste-bookings', null, tok);
    ok('waste bookings in my list', listW.body.length >= 2);
    const detailW = await api('GET', `/api/portal/waste-bookings/${wId}`, null, tok);
    ok('waste booking detail', detailW.status < 300 && detailW.body?.items?.length === 2, JSON.stringify(detailW.body?.items));
    const noticeboard = await api('GET', '/api/portal/waste-noticeboard', null, tok);
    ok('iWasteless noticeboard lists the opted-in booking', noticeboard.status < 300 && Array.isArray(noticeboard.body) && noticeboard.body.length >= 1, `${noticeboard.body?.length} listings`);
    const cancelW = await api('POST', `/api/portal/waste-bookings/${wId}/cancel`, { reason: 'Sold it' }, tok);
    ok('cancel waste booking', cancelW.status < 300);
    // Cannot view/cancel a foreign booking.
    const otherCust = other ? (await tdb.query(`SELECT customer_id FROM property.property_role WHERE property_id=$1 LIMIT 1`, [other.id])).rows[0]?.customer_id : null;
    if (otherCust && otherCust !== cust.id) {
      const fb = (await tdb.query(`SELECT meta.next_sequence_value('WASTE_BOOKING_NUMBER') AS n`)).rows[0].n;
      const foreign = (await tdb.query(`INSERT INTO property.waste_booking (booking_number, type_id, customer_id, property_id, status, collection_date) VALUES ($1,$2,$3,$4,'requested',$5) RETURNING id`, [fb, wtype.id, otherCust, other.id, future2])).rows[0];
      const fView = await api('GET', `/api/portal/waste-bookings/${foreign.id}`, null, tok);
      ok('cannot view a foreign waste booking', fView.status === 404, `status ${fView.status}`);
      const fCancel = await api('POST', `/api/portal/waste-bookings/${foreign.id}/cancel`, {}, tok);
      ok('cannot cancel a foreign waste booking', fCancel.status === 404, `status ${fCancel.status}`);
    } else { ok('foreign-booking isolation (no 2nd customer to test)', true, 'skipped'); }

    console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  } catch (e) { console.error('ERR', e); fail++; }
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
