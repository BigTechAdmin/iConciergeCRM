if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_rangertest';
const PORT = 4308;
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
/* =============================================================================
 * HISTORY FROM THE OLD SYSTEM (M21 WP19.01, WP19.02, WP19.03; migration 0401)
 *
/* =============================================================================
 * RANGER SERVICES (WP13.13 to WP13.21; migration 0412)
 *
 * Routes this suite names:
 *   GET  /api/ranger/field/offences
 *   POST /api/ranger/field/notice
 *   POST /api/ranger/field/report
 *   GET  /api/ranger/premises
 *   POST /api/ranger/premises
 *   GET  /api/ranger/inspections
 *   POST /api/ranger/inspections
 *   POST /api/ranger/firebreaks/program
 *   GET  /api/ranger/inspections/:id
 *   POST /api/ranger/inspections/:id/result
 *   GET  /api/ranger/inspections/:id/notice
 *   POST /api/ranger/inspections/:id/infringement
 *   GET  /api/ranger/cases
 *   POST /api/ranger/cases
 *   GET  /api/ranger/deadlines
 *   GET  /api/ranger/cases/:id
 *   POST /api/ranger/cases/:id/update
 *   POST /api/ranger/cases/:id/notes
 *   POST /api/ranger/cases/:id/inspections
 *   POST /api/ranger/cases/:id/infringement
 *   POST /api/ranger/order-work/:id/rates
 *   GET  /api/ranger/volunteers
 *   POST /api/ranger/volunteers
 *   GET  /api/ranger/volunteers/brigades
 *   GET  /api/ranger/volunteers/expiring
 *   GET  /api/ranger/volunteers/:id
 *   POST /api/ranger/volunteers/:id/medical
 *   POST /api/ranger/volunteers/:id/credentials
 *   DELETE /api/ranger/volunteers/credentials/:credentialId
 * ========================================================================== */
(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP ranger services self-test, building a throwaway test database…');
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
    const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const P = (p, b, t = gloria) => api('POST', p, b, t), G = (p, t = gloria) => api('GET', p, null, t);
    const q = (o) => new URLSearchParams(o).toString();
    const mkUser = async (username, permissions) => {
      const role = (await P('/api/roles', { name: `Role ${username}`, permissions })).body?.id;
      await P('/api/users', { username, password: 'copper-kettle-marigold-4', displayName: username, roleId: role, mustChangePassword: false });
      return (await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token;
    };
    const today = new Date().toISOString().slice(0, 10);
    const addD = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    const prop = (await tdb.query(
      `SELECT ra.property_id AS id, max(ra.ratepayer_customer_id::text) AS cust FROM property.rate_assessment ra WHERE ra.property_id IS NOT NULL
        GROUP BY ra.property_id HAVING count(*) = 1 LIMIT 3`)).rows;
    ok('There are properties with one rate assessment to use', prop.length >= 2, String(prop.length));
    const offences = (await api('GET', '/api/infringements/offences', null, gloria)).body || [];
    const dump = offences.find((o) => o.code === 'W_DUMP') || offences[0];

    section('1. Licensed premises on a cycle (WP13.13, WP13.14)');
    let r = await P('/api/ranger/premises', { premisesType: 'kennel' });
    ok('Premises need a name', r.status === 400, msgOf(r));
    r = await P('/api/ranger/premises', { name: 'Wagtail Kennels', premisesType: 'zoo' });
    ok('A type that is not one is refused', r.status === 400, msgOf(r));
    r = await P('/api/ranger/premises', { name: 'Wagtail Kennels', premisesType: 'kennel', licenceNumber: 'K-101', cycleMonths: 12, nextDueOn: addD(today, -10), propertyId: prop[0].id, customerId: prop[0].cust });
    const premId = r.body?.id;
    ok('Kennels are licensed with a 12 month cycle', r.status < 300 && !!premId, msgOf(r));
    let list = (await G('/api/ranger/premises')).body;
    ok('…and show as overdue when the date has passed', list.find((p) => p.id === premId)?.overdue === true);
    r = await P('/api/ranger/inspections', { kind: 'licensed_premises', scheduledFor: today });
    ok('A premises inspection needs the premises', r.status === 400, msgOf(r));
    r = await P('/api/ranger/inspections', { kind: 'licensed_premises', premisesId: premId, scheduledFor: addD(today, -2) });
    const ins1 = r.body;
    ok('An inspection is scheduled with its number', r.status < 300 && /^RI/.test(ins1?.inspectionNumber || ''), msgOf(r));
    list = (await G(`/api/ranger/inspections?${q({ status: 'overdue' })}`)).body;
    ok('The overdue inspections are listed', list.some((i) => i.id === ins1.id && i.overdue));
    r = await P(`/api/ranger/inspections/${ins1.id}/result`, { result: 'non_compliant' });
    ok('A non compliant result needs what was found', r.status === 400, msgOf(r));
    r = await P(`/api/ranger/inspections/${ins1.id}/result`, { result: 'non_compliant', findings: 'Run fencing broken; water bowls empty.', complyBy: addD(today, 14) });
    ok('The result is recorded and the next inspection falls due a cycle on', r.status < 300 && r.body?.nextDueOn > addD(today, 300), JSON.stringify(r.body));
    ok('…and a reinspection is scheduled for the comply by date', !!r.body?.reinspection && await val(`SELECT scheduled_for::text FROM property.ranger_inspection WHERE id=$1`, [r.body.reinspection.id]) === addD(today, 14));
    r = await P(`/api/ranger/inspections/${ins1.id}/result`, { result: 'compliant' });
    ok('An inspection cannot be recorded twice', r.status === 409, msgOf(r));
    r = await P(`/api/ranger/inspections/${ins1.id}/infringement`, {});
    ok('A penalty notice needs the offence', r.status === 400, msgOf(r));
    r = await P(`/api/ranger/inspections/${ins1.id}/infringement`, { offenceId: dump.id });
    ok('A draft penalty notice is raised from the failed inspection', r.status < 300 && !!r.body?.noticeNumber && await val(`SELECT status FROM property.infringement WHERE id=$1`, [r.body.id]) === 'draft', msgOf(r));
    ok('…and linked back to it', (await G(`/api/ranger/inspections/${ins1.id}`)).body?.noticeNumber === r.body?.noticeNumber);
    r = await P(`/api/ranger/inspections/${ins1.id}/infringement`, { offenceId: dump.id });
    ok('…once', r.status === 409, msgOf(r));

    section('2. The firebreak program (WP13.15, WP13.16)');
    r = await P('/api/ranger/firebreaks/program', { season: '2026/27', scheduledFor: addD(today, 30) });
    ok('A program needs the properties or a locality', r.status === 400, msgOf(r));
    r = await P('/api/ranger/firebreaks/program', { season: '2026/27', scheduledFor: addD(today, 30), propertyIds: [prop[0].id, prop[1].id] });
    ok('Two properties go on the season\'s program', r.status < 300 && r.body?.added === 2, JSON.stringify(r.body));
    r = await P('/api/ranger/firebreaks/program', { season: '2026/27', scheduledFor: addD(today, 30), propertyIds: [prop[0].id] });
    ok('…and a property already on it is skipped', r.body?.added === 0 && r.body?.skipped === 1, JSON.stringify(r.body));
    r = await P('/api/ranger/inspections', { kind: 'firebreak', propertyId: prop[0].id, season: '2026/27', scheduledFor: addD(today, 30) });
    ok('…and cannot be put on twice by hand', r.status === 409, msgOf(r));
    const fb = (await G(`/api/ranger/inspections?${q({ kind: 'firebreak', season: '2026/27' })}`)).body;
    ok('The season\'s firebreak inspections are listed with the owner\'s address', fb.length === 2 && fb.every((i) => !!i.address));
    const fb1 = fb.find((i) => i.propertyId === prop[0].id);
    r = await G(`/api/ranger/inspections/${fb1.id}/notice`);
    ok('No notice before a failed inspection', r.status === 409, msgOf(r));
    await P(`/api/ranger/inspections/${fb1.id}/result`, { result: 'non_compliant', findings: 'No 3 metre firebreak along the eastern boundary.', complyBy: addD(today, 21) });
    r = await G(`/api/ranger/inspections/${fb1.id}/notice`);
    ok('A failed firebreak inspection produces the notice to the owner, with what was found and the date', r.status === 200 && /No 3 metre firebreak/.test(r.text) && r.text.includes(addD(today, 21)));

    section('3. Compliance cases (WP13.17, WP13.18)');
    r = await P('/api/ranger/cases', { category: 'noise', description: 'Dog barking all night' });
    ok('A case needs where', r.status === 400, msgOf(r));
    r = await P('/api/ranger/cases', { category: 'parking', description: 'x', locationText: 'Lane' });
    ok('A kind that is not one is refused', r.status === 400, msgOf(r));
    r = await P('/api/ranger/cases', { category: 'property_maintenance', propertyId: prop[1].id, customerId: prop[1].cust, subjectName: 'The owner', description: 'Overgrown yard and car bodies, harbouring vermin.' });
    const caseA = r.body;
    ok('A case is opened with its number', r.status < 300 && /^CC/.test(caseA?.caseNumber || ''), msgOf(r));
    r = await P(`/api/ranger/cases/${caseA.id}/notes`, { note: 'Photographs taken from the street.', kind: 'evidence' });
    ok('Evidence is added', r.status < 300);
    r = await P(`/api/ranger/cases/${caseA.id}/inspections`, { scheduledFor: addD(today, 1) });
    ok('A site inspection is scheduled as part of the case', r.status < 300 && await val(`SELECT case_id FROM property.ranger_inspection WHERE id=$1`, [r.body.id]) === caseA.id, msgOf(r));
    r = await P(`/api/ranger/cases/${caseA.id}/update`, { status: 'notice_issued' });
    ok('A notice needs a date to comply by', r.status === 400, msgOf(r));
    r = await P(`/api/ranger/cases/${caseA.id}/update`, { status: 'notice_issued', complyBy: addD(today, 2) });
    ok('A notice is issued with its deadline', r.status < 300);
    const dl = (await G(`/api/ranger/deadlines?${q({ days: '7' })}`)).body;
    ok('The deadline is on the worklist, with the inspections coming up', dl.some((d) => d.kind === 'case' && d.id === caseA.id) && dl.some((d) => d.kind === 'inspection'), JSON.stringify(dl).slice(0, 200));
    r = await P(`/api/ranger/cases/${caseA.id}/update`, { status: 'resolved' });
    ok('A case is not closed without how it ended', r.status === 400, msgOf(r));
    r = await P(`/api/ranger/cases/${caseA.id}/update`, { status: 'resolved', outcome: 'Yard cleared and car bodies removed.' });
    let k = (await G(`/api/ranger/cases/${caseA.id}`)).body;
    ok('Resolved, with every step on the file', r.status < 300 && k.status === 'resolved' && k.events.length >= 4 && k.inspections.length === 1, `${k.status} ${k.events?.length}`);
    r = await P(`/api/ranger/cases/${caseA.id}/update`, { status: 'investigating' });
    ok('A closed case is reopened only with a reason', r.status === 400, msgOf(r));
    r = await P('/api/ranger/cases', { category: 'illegal_dumping', locationText: 'Behind the oval', description: 'Mattresses dumped.' });
    r = await P(`/api/ranger/cases/${r.body.id}/infringement`, { offenceId: dump.id, recipientName: 'Dee Dumper' });
    ok('A draft penalty notice is raised from a case', r.status < 300 && !!r.body?.noticeNumber, msgOf(r));
    ok('Open cases are listed', (await G(`/api/ranger/cases?${q({ status: 'open' })}`)).body.length === 1 && (await G('/api/ranger/cases')).body.length === 2);
    const watches = (await G('/api/reminders')).body;
    const wl = Array.isArray(watches) ? watches : (watches?.watches || []);
    ok('Reminders watch the inspections, the case deadlines, order deadlines and volunteer credentials', ['ranger_inspection.due', 'compliance_case.deadline', 'regulatory_order.comply_by', 'volunteer_credential.expiring'].every((key) => wl.some((w) => w.key === key)), wl.map((w) => w.key).join(','));

    section('4. Work under an order, on the rates (WP13.19)');
    const ot = (await tdb.query(`SELECT id, act FROM property.order_type LIMIT 1`)).rows[0];
    const ordId = (await tdb.query(
      `INSERT INTO property.regulatory_order (order_number, order_type_id, act, property_id, customer_id, recipient_name) VALUES ('ORDTEST1',$1,$2,$3,$4,'The owner') RETURNING id`,
      [ot.id, ot.act, prop[1].id, prop[1].cust])).rows[0].id;
    const work = (await tdb.query(
      `INSERT INTO property.order_work (order_id, description, entry_basis, cost) VALUES ($1,'Slashing and removal by contractor','public_land',1250) RETURNING id`, [ordId])).rows[0].id;
    const assess = await val(`SELECT id FROM property.rate_assessment WHERE property_id=$1`, [prop[1].id]);
    const before = Number(await val(`SELECT COALESCE(sum(amount),0) FROM property.assessment_transaction WHERE assessment_id=$1`, [assess]));
    const officer = await mkUser('ranger.officer', ['orders.view', 'orders.edit']);
    r = await P(`/api/ranger/order-work/${work}/rates`, {}, officer);
    ok('Putting work on the rates needs orders.work', r.status === 403, String(r.status));
    r = await P(`/api/ranger/order-work/${work}/rates`, {});
    ok('The cost goes on the property\'s assessment as a land charge', r.status < 300 && Number(r.body?.amount) === 1250
      && near(Number(await val(`SELECT COALESCE(sum(amount),0) FROM property.assessment_transaction WHERE assessment_id=$1`, [assess])) - before, 1250)
      && await val(`SELECT lt.code FROM property.assessment_transaction t JOIN property.land_charge_type lt ON lt.id=t.land_charge_type_id WHERE t.id=$1`, [r.body?.transactionId]) === 'ORD_WORKS', msgOf(r));
    r = await P(`/api/ranger/order-work/${work}/rates`, {});
    ok('…once', r.status === 409, msgOf(r));
    r = await P(`/api/orders/work/${work}/charge`, {});
    ok('…and it cannot then also be charged to the person', r.status === 409, msgOf(r));
    const ord = (await G(`/api/orders/${ordId}`)).body;
    const wr = (ord?.work || []).find((w) => w.id === work);
    ok('The order shows the work is on the rates', !!wr?.rateTxnId && !!wr?.rateAssessmentNumber, JSON.stringify(wr || ord).slice(0, 200));

    section('5. Bushfire brigade volunteers (WP13.20, WP13.21)');
    r = await P('/api/ranger/volunteers', { firstName: 'Bea', lastName: 'Bright' });
    ok('A member needs a brigade', r.status === 400, msgOf(r));
    r = await P('/api/ranger/volunteers', { firstName: 'Bea', lastName: 'Bright', brigade: 'Hilltop BFB', role: 'Firefighter', phone: '0400 111 222', email: 'bea@example.com', nextOfKinName: 'Ray Bright', nextOfKinPhone: '0400 333 444', nextOfKinRelationship: 'Partner', dateJoined: '2019-08-01' });
    const vol = r.body;
    ok('A member is registered with a member number', r.status < 300 && /^VB/.test(vol?.memberNumber || ''), msgOf(r));
    r = await P(`/api/ranger/volunteers/${vol.id}/credentials`, { kind: 'First aid', issuedOn: '2026-01-10', expiresOn: '2025-01-01' });
    ok('A credential cannot expire before it was issued', r.status === 400, msgOf(r));
    r = await P(`/api/ranger/volunteers/${vol.id}/credentials`, { kind: 'Working with children check', reference: 'WWC123', issuedOn: '2022-01-01', expiresOn: addD(today, 20) });
    const cred = r.body?.id;
    await P(`/api/ranger/volunteers/${vol.id}/credentials`, { kind: 'Heavy rigid licence', expiresOn: addD(today, -5) });
    const exp = (await G(`/api/ranger/volunteers/expiring?${q({ days: '30' })}`)).body;
    ok('The credentials expired and expiring are listed', exp.length === 2 && exp.some((x) => x.expired) && exp.some((x) => !x.expired));
    list = (await G('/api/ranger/volunteers')).body;
    ok('The register shows a member with a lapsed credential', list.find((v) => v.id === vol.id)?.expiredCredentials === 1);
    ok('Members are counted by brigade', (await G('/api/ranger/volunteers/brigades')).body.some((b) => b.brigade === 'Hilltop BFB' && b.active === 1));
    const viewer = await mkUser('brigade.viewer', ['orders.view', 'orders.edit']);
    r = await P(`/api/ranger/volunteers/${vol.id}/medical`, { information: 'Asthma; carries a reliever.' }, viewer);
    ok('Recording medical information needs orders.volunteer_medical', r.status === 403, msgOf(r));
    r = await P(`/api/ranger/volunteers/${vol.id}/medical`, { information: 'Asthma; carries a reliever.' });
    ok('…which the administrator holds', r.status < 300, msgOf(r));
    let v = (await G(`/api/ranger/volunteers/${vol.id}`, viewer)).body;
    ok('Someone without it sees that medical information is recorded, never what it is', v.hasMedical === true && v.canSeeMedical === false && !('medical' in v) && !JSON.stringify(v).includes('Asthma'));
    const medic = await mkUser('brigade.medic', ['orders.view', 'orders.volunteer_medical']);
    v = (await G(`/api/ranger/volunteers/${vol.id}`, medic)).body;
    ok('Someone with it sees it', v.canSeeMedical === true && v.medical === 'Asthma; carries a reliever.');
    ok('The next of kin is on the record', v.nextOfKinName === 'Ray Bright' && v.nextOfKinPhone === '0400 333 444');
    r = await api('DELETE', `/api/ranger/volunteers/credentials/${cred}`, null, gloria);
    ok('A credential is removed', r.status < 300 && Number(await val(`SELECT count(*) FROM property.volunteer_credential WHERE volunteer_id=$1`, [vol.id])) === 1);

    section('6. Who may do this');
    const finance = await mkUser('fin.only', ['finance.view']);
    ok('Someone without the orders module sees none of it', (await G('/api/ranger/cases', finance)).status === 403 && (await G('/api/ranger/volunteers', finance)).status === 403);
    section('9. In the field: a notice, a complaint and an incident from a phone (WP13.22)');
    const fo = (await G('/api/ranger/field/offences')).body || [];
    const nonVehicle = fo.find((o) => !o.isVehicle) || fo[0];
    ok('The phone has the offences to choose from, short', fo.length > 0 && !!nonVehicle?.code, `${fo.length}`);
    const seen = new Date(Date.now() - 20 * 60000).toISOString();
    r = await P('/api/ranger/field/notice', { offenceCode: nonVehicle.code, observedAt: new Date(Date.now() + 3600000).toISOString(), locationText: 'Main St' });
    ok('A time in the future is refused (the phone clock is wrong)', r.status === 400, msgOf(r));
    const fkey = 'rf-' + Date.now();
    const keyed = (body) => fetch(BASE + '/api/ranger/field/notice', { method: 'POST', headers: { ...H, Authorization: 'Bearer ' + gloria, 'Idempotency-Key': fkey }, body: JSON.stringify(body) }).then(async (x) => ({ status: x.status, body: await x.json().catch(() => null) }));
    const nb = { offenceCode: nonVehicle.code, observedAt: seen, latitude: -30.5122, longitude: 151.6655, accuracy: 8, recipientName: 'Field Test Person', recipientAddress: '1 Test St', serviceMethod: 'in_person', notes: 'Dumped mattress' };
    const n1 = await keyed(nb);
    ok('A penalty notice is created and issued from the phone in one step, at the time it was seen', n1.status < 300 && n1.body?.issued === true && !!n1.body?.noticeNumber, JSON.stringify(n1.body));
    const n2 = await keyed(nb);
    ok('…and sent again when the phone reconnects, it is not issued twice', n2.status < 300 && n2.body?.id === n1.body?.id
      && Number(await val(`SELECT count(*) FROM property.infringement WHERE recipient_name='Field Test Person'`)) === 1);
    const nRow = (await tdb.query(`SELECT status, offence_at, notes FROM property.infringement WHERE id=$1`, [n1.body?.id])).rows[0];
    ok('…the offence time is when it was seen, and the location is kept on the notice', nRow && nRow.status !== 'draft' && Math.abs(new Date(nRow.offence_at).getTime() - Date.parse(seen)) < 61000 && /-30\.51220/.test(nRow.notes || ''), JSON.stringify(nRow));
    r = await P('/api/ranger/field/notice', { offenceCode: nonVehicle.code, observedAt: seen, locationText: 'Behind the depot', serviceMethod: 'in_person' });
    ok('A notice that cannot be issued as it stands is kept as a draft with the reason, so nothing seen is lost', r.status < 300 && r.body?.issued === false && /Name the person/.test(r.body?.keptAsDraft || '')
      && (await val(`SELECT status FROM property.infringement WHERE id=$1`, [r.body?.id])) === 'draft', JSON.stringify(r.body));
    r = await P('/api/ranger/field/report', { kind: 'complaint', observedAt: seen, description: 'Dog barking all night', category: 'animal_nuisance', locationText: '12 Wattle St', complainantName: 'Pat Neighbour', complainantPhone: '0400 000 000' });
    ok('A complaint taken in the field opens a compliance case', r.status < 300 && /^CC/.test(r.body?.caseNumber || ''), JSON.stringify(r.body));
    const cc = (await G(`/api/ranger/cases/${r.body?.id}`)).body;
    ok('…with the complainant on the case for the officer, marked not to be disclosed', (cc.events || []).some((e) => /Pat Neighbour/.test(e.detail || e.note || '') && /Not to be disclosed/.test(e.detail || e.note || '')), JSON.stringify((cc.events || []).map((e) => e.kind)));
    r = await P('/api/ranger/field/report', { kind: 'incident', observedAt: seen, description: 'Asbestos sheets dumped', category: 'illegal_dumping', latitude: -30.51, longitude: 151.66 });
    ok('An incident found in the field opens a case at the place the phone recorded', r.status < 300 && /Near -30\.51/.test((await G(`/api/ranger/cases/${r.body?.id}`)).body?.locationText || ''));
    r = await P('/api/ranger/field/report', { kind: 'gossip', observedAt: seen, description: 'x', locationText: 'x' });
    ok('A report that is neither is refused', r.status === 400);
    const noInf = await mkUser('fieldnoinf', ['orders.view', 'orders.edit']);
    ok('Issuing from the phone needs infringements.edit, as at the desk', (await P('/api/ranger/field/notice', nb, noInf)).status === 403);

    const res = await api('POST', '/api/portal/register', { email: 'ranger.resident@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Rae', lastName: 'Resident' });
    const rt = res.body?.token;
    ok('A resident cannot reach any of it', !!rt && (await G('/api/ranger/cases', rt)).status === 401 && (await G('/api/ranger/volunteers', rt)).status === 401 && (await G('/api/ranger/inspections', rt)).status === 401);
    ok('Nobody signed out can read any of it', (await G('/api/ranger/premises', null)).status === 401);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  RANGER SERVICES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
