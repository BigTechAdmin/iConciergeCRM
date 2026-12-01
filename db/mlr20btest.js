/* =============================================================================
 * LGERP build 20b: council enterprise services (lighterage, the airport and
 * community radio advertising).
 *
 *   1. The rates the council confirms.
 *   2. Lighterage: ship calls, consignments by the freight tonne (the greater
 *      of weight and measurement), dangerous goods, short shipping, and the
 *      charge raised when the call is completed.
 *   3. The airport: landings on maximum take-off weight, parking beyond the
 *      free days, charged on departure.
 *   4. Radio: quotes, bookings, script approval and charging, and the day's
 *      schedule.
 *   5. The resident's side: only their own; ship calls without anyone's cargo.
 *   6. The menu, permissions, erasure, security, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr20b-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr20btest';
const PORT = 4424;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const API = path.join(ROOT, 'apps', 'api', 'src');
const MOB = path.join(ROOT, 'apps', 'mobile', 'src');
const MOB2 = path.join(ROOT, 'apps', 'MobileApp', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
/** A calendar date, built from local components (never toISOString). */
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
const plusDaysFrom = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const asYmd = (v) => (v instanceof Date ? ymd(v) : String(v || '').slice(0, 10));
/** Source with comment furniture stripped, so a check never passes on a comment. */
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/[^\n]*/gm, '$1');

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 20b self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false' }, stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);



    const custs = (await tdb.query(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 3`)).rows;
    const [cA, cB, cC] = custs.map((r) => r.id);
    const nameOf = Object.fromEntries(custs.map((r) => [r.id, r.full_name]));
    const today = plusDays(0);
    const invTotal = async (cust) => Number((await one(`SELECT coalesce(sum(i.total),0) AS n FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id = i.debtor_id WHERE d.customer_id=$1`, [cust])).n);

    /* ===================================================================== */
    section('1. Rates');
    const r0 = await G('/api/enterprise-services/rates');
    ok('Every rate is there, none confirmed', r0.status === 200 && r0.body.length === 11 && r0.body.every((r) => !r.confirmed));
    ok('A number of days is whole', (await PUT('/api/enterprise-services/rates/air_free_days', { amount: 1.5 })).status === 400);
    ok('A rate is set before it is confirmed', (await P('/api/enterprise-services/rates/ltr_min/confirm', {})).status === 400);
    const setR = async (c, a) => { await PUT(`/api/enterprise-services/rates/${encodeURIComponent(c)}`, { amount: a }); await P(`/api/enterprise-services/rates/${encodeURIComponent(c)}/confirm`, {}); };
    for (const [c, a] of [['ltr_per_ft', 45], ['ltr_min', 60], ['air_per_tonne', 12], ['air_min', 80], ['air_park_day', 25], ['air_free_days', 1], ['radio:breakfast', 15], ['radio:daytime', 8], ['radio_max_days', 60]]) await setR(c, a);
    ok('The council sets and confirms them (dangerous goods and drive left unset)', (await G('/api/enterprise-services/rates')).body.filter((r) => r.confirmed).length === 9);

    /* ===================================================================== */
    section('2. Lighterage');
    ok('A ship call names the vessel', (await P('/api/enterprise-services/calls', { callDate: plusDays(3) })).status === 400);
    const call = await P('/api/enterprise-services/calls', { vessel: 'MV Southern Cross', callDate: plusDays(3), landingPlace: 'Kingston' });
    ok('A ship call is scheduled with its number', call.status < 300 && /^SC\d+$/.test(call.body.callNumber) && call.body.status === 'scheduled', msgOf(call));
    const C = call.body.id;
    const add = (b) => P(`/api/enterprise-services/calls/${C}/consignments`, b);
    ok('Cargo says which way it is going', (await add({ customerId: cA, description: 'x', tonnes: 1, cubicMetres: 1 })).status === 400);
    ok('…and its weight or measurement', (await add({ direction: 'inbound', customerId: cA, description: 'x', tonnes: 0, cubicMetres: 0 })).status === 400);
    const c1 = await add({ direction: 'inbound', customerId: cA, description: 'Building supplies, 2 pallets', tonnes: 1.8, cubicMetres: 3.2 });
    ok('Freight tonnes are the greater of tonnes and cubic metres', c1.status < 300 && c1.body.consignments[0].freightTonnes === 3.2, msgOf(c1));
    await add({ direction: 'inbound', customerId: cA, description: 'Parcel', tonnes: 0.05, cubicMetres: 0.1 });
    await add({ direction: 'outbound', consigneeName: 'Island Fuel Co', description: 'Empty gas cylinders', tonnes: 0.6, cubicMetres: 1.1, dangerous: true });
    const c4 = await add({ direction: 'inbound', customerId: cB, description: 'Car', tonnes: 1.4, cubicMetres: 9 });
    const short = c4.body.consignments.find((x) => x.description === 'Car');
    const sh = await P(`/api/enterprise-services/consignments/${short.id}/status`, { status: 'short_shipped' });
    ok('Cargo not handled is marked short shipped', sh.status < 300 && sh.body.consignments.find((x) => x.id === short.id).status === 'short_shipped');
    const noDg = await P(`/api/enterprise-services/calls/${C}/complete`, {});
    ok('With dangerous goods aboard, the call is not completed until the council confirms the loading', noDg.status === 400 && /dangerous goods/.test(msgOf(noDg)), msgOf(noDg));
    await setR('ltr_dg_loading', 50);
    const ivA = await invTotal(cA), ivB = await invTotal(cB);
    const done = await P(`/api/enterprise-services/calls/${C}/complete`, {});
    const byDesc = (d) => done.body.consignments.find((x) => x.description === d);
    ok('Completing the call charges each consignment: 3.2 freight tonnes at 45 is 144', done.status < 300 && done.body.status === 'completed' && byDesc('Building supplies, 2 pallets').charge === 144 && byDesc('Building supplies, 2 pallets').status === 'handled', msgOf(done));
    ok('…a small one pays the minimum of 60', byDesc('Parcel').charge === 60);
    ok('…dangerous goods carry the loading (1.1 x 45 = 49.50, under the minimum, so 60, plus 50%: 90)', byDesc('Empty gas cylinders').charge === 90);
    ok('…the short shipped car is not charged', byDesc('Car').charge === null && byDesc('Car').status === 'short_shipped');
    ok('The consignee is invoiced, GST included (204 plus GST is 224.40)', Math.abs((await invTotal(cA)) - ivA - 224.4) < 0.005 && (await invTotal(cB)) === ivB);
    ok('A completed call takes no more cargo, and is not completed twice', (await add({ direction: 'inbound', customerId: cA, description: 'x', tonnes: 1, cubicMetres: 1 })).status === 400 && (await P(`/api/enterprise-services/calls/${C}/complete`, {})).status === 400);
    const call2 = await P('/api/enterprise-services/calls', { vessel: 'MV Trader', callDate: plusDays(10) });
    await P(`/api/enterprise-services/calls/${call2.body.id}/consignments`, { direction: 'inbound', customerId: cB, description: 'Furniture', tonnes: 0.5, cubicMetres: 4 });
    ok('Cancelling a call needs the reason', (await P(`/api/enterprise-services/calls/${call2.body.id}/status`, { status: 'cancelled' })).status === 400);
    const cx = await P(`/api/enterprise-services/calls/${call2.body.id}/status`, { status: 'cancelled', note: 'The ship was diverted to Lord Howe Island' });
    ok('…and cancels its bookings', cx.status < 300 && cx.body.status === 'cancelled' && cx.body.consignments.every((x) => x.status === 'cancelled'));
    ok('The calls are listed, and one opens with its cargo', (await G('/api/enterprise-services/calls')).body.length === 2 && (await G(`/api/enterprise-services/calls/${C}`)).body.consignments.length === 4);

    /* ===================================================================== */
    section('3. The airport');
    ok('A registration is needed', (await P('/api/enterprise-services/movements', { mtowKg: 5000, customerId: cA })).status === 400);
    ok('…and the maximum take-off weight', (await P('/api/enterprise-services/movements', { registration: 'VH-NLK', customerId: cA })).status === 400);
    ok('A landing is not recorded before it happens', (await P('/api/enterprise-services/movements', { registration: 'VH-NLK', mtowKg: 5000, customerId: cA, landedOn: plusDays(1) })).status === 400);
    const l1 = await P('/api/enterprise-services/movements', { registration: 'vh-nlk', aircraftType: 'Beech King Air', mtowKg: 5670, customerId: cA, landedOn: plusDays(-4) });
    ok('A landing is recorded, the registration tidied', l1.status < 300 && l1.body.registration === 'VH-NLK' && l1.body.status === 'on_ground' && /^AM\d+$/.test(l1.body.movementNumber), msgOf(l1));
    ok('The same aircraft does not land twice without departing', (await P('/api/enterprise-services/movements', { registration: 'VH-NLK', mtowKg: 5670, customerId: cA })).status === 400);
    ok('It does not depart before it landed', (await P(`/api/enterprise-services/movements/${l1.body.id}/depart`, { departedOn: plusDays(-5) })).status === 400);
    const ivA2 = await invTotal(cA);
    const d1 = await P(`/api/enterprise-services/movements/${l1.body.id}/depart`, {});
    ok('On departure the landing (5.67 tonnes at 12 is 68.04, under the minimum, so 80) and 3 days parking beyond the free day (75) are charged', d1.status < 300 && d1.body.landingCharge === 80 && d1.body.parkingDays === 3 && d1.body.parkingCharge === 75 && d1.body.status === 'charged' && Math.abs((await invTotal(cA)) - ivA2 - 170.5) < 0.005, msgOf(d1));
    ok('…once', (await P(`/api/enterprise-services/movements/${l1.body.id}/depart`, {})).status === 400);
    const l2 = await P('/api/enterprise-services/movements', { registration: 'VH-QQA', mtowKg: 42000, operatorName: 'Visiting Charter Pty Ltd' });
    const d2 = await P(`/api/enterprise-services/movements/${l2.body.id}/depart`, {});
    ok('A same day turnaround pays the landing only (42 tonnes at 12 is 504); with no customer record it is recorded, not invoiced', d2.status < 300 && d2.body.landingCharge === 504 && d2.body.parkingDays === 0 && d2.body.status === 'departed');
    ok('The movements are listed, and one opens', (await G('/api/enterprise-services/movements')).body.length === 2 && (await G(`/api/enterprise-services/movements/${l1.body.id}`)).body.registration === 'VH-NLK');

    /* ===================================================================== */
    section('4. Radio advertising');
    const q0 = await P('/api/enterprise-services/radio/quote', { slot: 'drive', spotsPerDay: 2, startDate: plusDays(1), endDate: plusDays(7) });
    ok('A slot whose rate is not confirmed is not booked', q0.status === 400 && /drive slot/.test(msgOf(q0)), msgOf(q0));
    ok('Spots a day are 1 to 12', (await P('/api/enterprise-services/radio/quote', { slot: 'daytime', spotsPerDay: 20, startDate: plusDays(1), endDate: plusDays(2) })).status === 400);
    ok('A booking starts today or later', (await P('/api/enterprise-services/radio/quote', { slot: 'daytime', spotsPerDay: 2, startDate: plusDays(-1), endDate: plusDays(2) })).status === 400);
    ok('…and runs no longer than the council\'s longest', (await P('/api/enterprise-services/radio/quote', { slot: 'daytime', spotsPerDay: 1, startDate: plusDays(1), endDate: plusDays(90) })).status === 400);
    const q = await P('/api/enterprise-services/radio/quote', { slot: 'breakfast', spotsPerDay: 3, startDate: plusDays(1), endDate: plusDays(7) });
    ok('A quote counts every spot: 3 a day for 7 days at 15 is 315', q.status < 300 && q.body.totalSpots === 21 && q.body.charge === 315, msgOf(q));
    ok('A booking has a script', (await P('/api/enterprise-services/radio', { customerId: cC, slot: 'breakfast', spotsPerDay: 3, startDate: plusDays(1), endDate: plusDays(7) })).status === 400);
    const ivC = await invTotal(cC);
    const bk = await P('/api/enterprise-services/radio', { customerId: cC, slot: 'breakfast', spotsPerDay: 3, startDate: plusDays(1), endDate: plusDays(7), script: 'The Bowls Club barefoot bowls is on Saturday from 2pm. All welcome.' });
    ok('A booking is taken, not yet charged', bk.status < 300 && bk.body.status === 'requested' && bk.body.charge === 315 && (await invTotal(cC)) === ivC, msgOf(bk));
    ok('Declining needs the reason', (await P(`/api/enterprise-services/radio/${bk.body.id}/decide`, { decision: 'decline' })).status === 400);
    const ap = await P(`/api/enterprise-services/radio/${bk.body.id}/decide`, { decision: 'approve' });
    ok('Approving the script charges it (315 plus GST is 346.50)', ap.status < 300 && ap.body.status === 'approved' && !!ap.body.invoiceNumber && Math.abs((await invTotal(cC)) - ivC - 346.5) < 0.005, msgOf(ap));
    ok('…once', (await P(`/api/enterprise-services/radio/${bk.body.id}/decide`, { decision: 'approve' })).status === 400);
    const bk2 = await P('/api/enterprise-services/radio', { customerId: cB, slot: 'daytime', spotsPerDay: 1, startDate: plusDays(1), endDate: plusDays(2), script: 'Cheap smokes at the back of the shed.' });
    const dc = await P(`/api/enterprise-services/radio/${bk2.body.id}/decide`, { decision: 'decline', note: 'The station does not advertise tobacco' });
    ok('A declined booking records why and is not charged', dc.status < 300 && dc.body.status === 'declined' && !dc.body.invoiceNumber);
    const sch = await G(`/api/enterprise-services/radio/schedule?day=${plusDays(2)}`);
    ok('The day\'s schedule lists the approved spots by slot, not the declined ones', sch.status === 200 && sch.body.slots.find((s) => s.slot === 'breakfast').spots.length === 1 && sch.body.slots.find((s) => s.slot === 'daytime').spots.length === 0);
    ok('The bookings are listed and filtered', (await G('/api/enterprise-services/radio')).body.length === 2 && (await G('/api/enterprise-services/radio?status=declined')).body.length === 1 && (await G(`/api/enterprise-services/radio/${bk.body.id}`)).body.totalSpots === 21);
    const bk3 = await P('/api/enterprise-services/radio', { customerId: cA, slot: 'daytime', spotsPerDay: 1, startDate: plusDays(3), endDate: plusDays(3), script: 'Lost dog, answers to Rex.' });
    const cx3no = await P(`/api/enterprise-services/radio/${bk3.body.id}/cancel`, {});
    const cx3 = await P(`/api/enterprise-services/radio/${bk3.body.id}/cancel`, { note: 'Dog found' });
    ok('Staff cancel a booking still waiting, with the reason', cx3no.status === 400 && cx3.status < 300 && cx3.body.status === 'cancelled');
    const dash = await G('/api/enterprise-services/dashboard');
    ok('The dashboard counts what is waiting', dash.status === 200 && dash.body.aircraftOnGround === 0 && dash.body.radioWaiting === 0 && dash.body.unconfirmedRates === 1, JSON.stringify(dash.body));

    /* ===================================================================== */
    section('5. The resident\'s side');
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'es.a@example.test', crypt('EsA1!xxx', gen_salt('bf',10)), true, now()), ($2,'es.b@example.test', crypt('EsB1!xxx', gen_salt('bf',10)), true, now()), ($3,'es.c@example.test', crypt('EsC1!xxx', gen_salt('bf',10)), true, now())`, [cA, cB, cC]);
    const tok = async (e, p) => (await api('POST', '/api/portal/login', { email: e, password: p })).body?.token;
    const tA = await tok('es.a@example.test', 'EsA1!xxx'), tB = await tok('es.b@example.test', 'EsB1!xxx'), tC = await tok('es.c@example.test', 'EsC1!xxx');
    const call3 = await P('/api/enterprise-services/calls', { vessel: 'MV Norfolk Trader', callDate: plusDays(14) });
    await P(`/api/enterprise-services/calls/${call3.body.id}/consignments`, { direction: 'inbound', customerId: cA, description: 'Secret machinery', tonnes: 3, cubicMetres: 2 });
    const oc = await api('GET', '/api/portal/enterprise-services/calls', null, tB);
    ok('A resident sees the open ship calls, the vessel and day only, never anyone\'s cargo', oc.status === 200 && oc.body.length === 1 && Object.keys(oc.body[0]).sort().join() === 'callDate,id,vessel' && !JSON.stringify(oc.body).includes('Secret'));
    const bc = await api('POST', `/api/portal/enterprise-services/calls/${call3.body.id}/consignments`, { description: 'Honey for export', tonnes: 0.2, cubicMetres: 0.3, direction: 'inbound', customerId: cA }, tB);
    ok('A resident books outbound cargo, as themselves whatever the body says', bc.status < 300 && (await one(`SELECT direction, customer_id, booked_in_app FROM property.ltr_consignment WHERE description='Honey for export'`)).customer_id === cB && (await one(`SELECT direction FROM property.ltr_consignment WHERE description='Honey for export'`)).direction === 'outbound', msgOf(bc));
    ok('…not on a completed call', (await api('POST', `/api/portal/enterprise-services/calls/${C}/consignments`, { description: 'x', tonnes: 1, cubicMetres: 1 }, tB)).status === 400);
    const honey = (await one(`SELECT id FROM property.ltr_consignment WHERE description='Honey for export'`)).id;
    ok('A resident cannot cancel another\'s cargo', (await api('POST', `/api/portal/enterprise-services/consignments/${honey}/cancel`, {}, tC)).status === 403);
    const mB = await api('GET', '/api/portal/enterprise-services', null, tB);
    ok('A resident sees their own cargo, including the short shipped car and the cancelled call\'s reason', mB.status === 200 && mB.body.consignments.length === 3 && mB.body.consignments.some((x) => x.status === 'short_shipped') && mB.body.consignments.some((x) => /Lord Howe/.test(x.callNote || '')) && !JSON.stringify(mB.body).includes('Secret') && !JSON.stringify(mB.body).includes('Building supplies'));
    ok('…and cancels their own booking while the call is scheduled', (await api('POST', `/api/portal/enterprise-services/consignments/${honey}/cancel`, {}, tB)).status < 300);
    const mA = await api('GET', '/api/portal/enterprise-services', null, tA);
    ok('An operator sees their own landings and charges', mA.body.landings.length === 1 && mA.body.landings[0].registration === 'VH-NLK' && mA.body.landings[0].parkingCharge === 75 && !JSON.stringify(mA.body).includes('VH-QQA'));
    const qr = await api('POST', '/api/portal/enterprise-services/radio/quote', { slot: 'daytime', spotsPerDay: 2, startDate: plusDays(2), endDate: plusDays(4) }, tC);
    ok('A resident prices a radio booking', qr.status < 300 && qr.body.charge === 48);
    const br = await api('POST', '/api/portal/enterprise-services/radio', { slot: 'daytime', spotsPerDay: 2, startDate: plusDays(2), endDate: plusDays(4), script: 'Garage sale, 12 Queen Elizabeth Avenue, Sunday 8am.', customerId: cA }, tC);
    ok('…and books it, as themselves; it waits for the station', br.status < 300 && br.body.status === 'requested' && (await one(`SELECT customer_id, booked_in_app FROM property.radio_booking WHERE id=$1`, [br.body.id])).customer_id === cC, msgOf(br));
    ok('A resident cannot cancel another\'s booking', (await api('POST', `/api/portal/enterprise-services/radio/${br.body.id}/cancel`, {}, tA)).status === 403);
    ok('…nor their own once it is decided', (await api('POST', `/api/portal/enterprise-services/radio/${bk.body.id}/cancel`, {}, tC)).status === 400);
    ok('…but cancels their own while it waits', (await api('POST', `/api/portal/enterprise-services/radio/${br.body.id}/cancel`, {}, tC)).body.status === 'cancelled');
    const mC = await api('GET', '/api/portal/enterprise-services', null, tC), mB2 = await api('GET', '/api/portal/enterprise-services', null, tB);
    ok('Each sees only their own radio bookings, and the reason for a declined one', mC.body.radio.length === 2 && mB2.body.radio.length === 1 && /tobacco/.test(mB2.body.radio[0].statusNote));
    ok('Nobody signed out sees anything', [401, 403].includes((await api('GET', '/api/portal/enterprise-services')).status));
    const audited = await one(`SELECT count(*)::int AS n FROM audit.audit_log WHERE entity_table IN ('ltr_ship_call','ltr_consignment','air_movement','radio_booking') AND changed_by IS NOT NULL`);
    ok('Staff changes are attributed in the audit log', audited.n > 5);

    /* ===================================================================== */
    section('6. The menu, permissions, erasure, security, the stamp and the wording');
    const ctl = read(path.join(API, 'enterprise-services', 'enterprise-services.controller.ts'));
    ok('Approving radio needs the register permission; rates need configuration', /@RequirePermission\('councilsvc\.register'\) @Post\('radio\/:id\/decide'\)/.test(ctl) && /@RequirePermission\('councilsvc\.config'\) @Put\('rates\/:code'\)/.test(ctl));
    const portalCtl = code(path.join(API, 'portal', 'portal.controller.ts'));
    ok('The resident routes take the customer from the session', /bookMyCargo[\s\S]{0,400}residentCustomerId: me/.test(portalCtl) && /bookMyAd[\s\S]{0,500}residentCustomerId: me/.test(portalCtl));
    const ws = read(path.join(WEB, 'CouncilServicesWorkspace.tsx'));
    ok('The menu has the three services, and the rates under Setup and Maintenance', ['Lighterage', 'Airport Movements', 'Radio Advertising', 'Enterprise Rates'].every((l) => ws.includes(`label: '${l}'`)));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['councilsvc:lighterage', 'councilsvc:airport', 'councilsvc:radio', 'councilsvc:entrates'].every((k) => menuRows.some((r) => r.key === k)));
    const pack = read(path.join(API, 'council-services', 'council-packs.ts'));
    ok('The old generic services are gone from the pack, and named where they are handled', !/NIRC-LIGHTER|NIRC-AIRPORT|NIRC-RADIO/.test(pack) && /Lighterage/.test(pack) && /Airport Movements/.test(pack) && /Radio Advertising/.test(pack));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies the three', ['ltr_consignment', 'air_movement', 'radio_booking'].every((t2) => new RegExp(`entity: 'property\\.${t2}'`).test(erasure)));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident routes', /p: '\/api\/portal\/enterprise-services', how: 'session'/.test(sec) && /p: '\/api\/portal\/enterprise-services\/radio\/:id\/cancel', how: 'idor'/.test(sec));
    for (const dir of [MOB, MOB2]) ok(`The resident app has Cargo, landings and radio, reached from Utilities & Registry (${path.basename(path.dirname(dir))})`, /navigate\('MyEnterpriseServices'\)/.test(read(path.join(dir, 'screens', 'CouncilServicesScreen.tsx'))) && fs.existsSync(path.join(dir, 'screens', 'MyEnterpriseServicesScreen.tsx')));
    ok('The two resident app folders are identical for the new screen', read(path.join(MOB, 'screens', 'MyEnterpriseServicesScreen.tsx')) === read(path.join(MOB2, 'screens', 'MyEnterpriseServicesScreen.tsx')));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-20b', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('cargo, airport and radio: build crm-2026-11-20b'));
    const words = [read(path.join(WEB, 'EnterpriseServices.tsx')), read(path.join(MOB, 'screens', 'MyEnterpriseServicesScreen.tsx')), read(path.join(API, 'enterprise-services', 'enterprise-services.service.ts')), read(path.join(__dirname, 'migrations', '0482_enterprise_services_20b.sql')), wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
