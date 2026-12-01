/* =============================================================================
 * LGERP build 18a: the motor vehicle registry.
 *
 *   1. Fees and rules the council confirms.
 *   2. Inspections (a fail never counts, a pass only for the council's days)
 *      and the plate stock.
 *   3. Registering and renewing (the day after the current one ends),
 *      transferring (history kept), cancelling with the refund rule, expiry.
 *   4. The resident's side: only their own vehicles, renewing in the app on
 *      the same rule, nothing of a previous operator shown.
 *   5. The menu, erasure, security, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr18a-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr18atest';
const PORT = 4418;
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
  console.log('LGERP 18a self-test, building a throwaway test database…');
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
    const today = plusDays(0);

    /* ===================================================================== */
    section('1. Fees and rules the council confirms');
    const f0 = await G('/api/motor-vehicles/fees');
    ok('A fee for every vehicle type and term, transfer and plate fees, and the inspection and refund rules, none confirmed', f0.status === 200 && f0.body.length === 26 && f0.body.every((f) => !f.confirmed));
    const badRule = await PUT('/api/motor-vehicles/fees/refund', { amount: 5 });
    ok('The refund rule is 1 or 0', badRule.status === 400);
    const v0 = await P('/api/motor-vehicles/vehicles', { vin: 'jtf-1234567', vehicleType: 'car', make: 'Toyota', model: 'Hilux', yearBuilt: 2019, ownerCustomerId: cA });
    ok('A vehicle can be added before any fee is set, with its registered operator', v0.status < 300, msgOf(v0));
    const V = v0.body.id;
    const dupVin = await P('/api/motor-vehicles/vehicles', { vin: 'JTF 1234567', vehicleType: 'car', make: 'Toyota', ownerName: 'x' });
    ok('Two vehicles cannot share a VIN, however it is spaced or cased', dupVin.status === 400 && /already on the registry/.test(msgOf(dupVin)));
    const early = await G(`/api/motor-vehicles/vehicles/${V}/quote?term=12`);
    ok('Nothing is quoted until the council confirms the inspection rule and the fee', early.status === 400 && /not confirmed/.test(msgOf(early)));
    for (const [code, amt] of [['car:12', 420], ['car:6', 220], ['transfer', 35], ['plate:standard', 45], ['inspection_days', 42], ['refund', 1], ['trailer:12', 90]]) {
      await PUT(`/api/motor-vehicles/fees/${code}`, { amount: amt }); await P(`/api/motor-vehicles/fees/${code}/confirm`, {});
    }
    ok('The council sets and confirms them', (await G('/api/motor-vehicles/fees')).body.filter((f) => f.confirmed).length === 7);

    /* ===================================================================== */
    section('2. Inspections and plates');
    const noInsp = await P(`/api/motor-vehicles/vehicles/${V}/register`, { termMonths: 12, plate: 'NI 100' });
    ok('A vehicle with no passed inspection cannot be registered', noInsp.status === 400 && /no passed inspection/.test(msgOf(noInsp)));
    const failNoDefects = await P(`/api/motor-vehicles/vehicles/${V}/inspections`, { inspectedOn: plusDays(-3), inspector: 'Island Motors', result: 'fail' });
    ok('A failed inspection lists what has to be fixed', failNoDefects.status === 400);
    await P(`/api/motor-vehicles/vehicles/${V}/inspections`, { inspectedOn: plusDays(-3), inspector: 'Island Motors', result: 'fail', defects: 'Worn front tyres' });
    const stillNo = await P(`/api/motor-vehicles/vehicles/${V}/register`, { termMonths: 12, plate: 'NI 100' });
    ok('…and a failed inspection never counts', stillNo.status === 400);
    const old = await P(`/api/motor-vehicles/vehicles/${V}/inspections`, { inspectedOn: plusDays(-60), inspector: 'Island Motors', result: 'pass' });
    const tooOld = await P(`/api/motor-vehicles/vehicles/${V}/register`, { termMonths: 12, plate: 'NI 100' });
    ok('A pass older than the council\'s 42 days is not relied on', old.status < 300 && tooOld.status === 400 && /more than 42 days old/.test(msgOf(tooOld)), msgOf(tooOld));
    const future = await P(`/api/motor-vehicles/vehicles/${V}/inspections`, { inspectedOn: plusDays(2), inspector: 'x', result: 'pass' });
    ok('An inspection cannot be dated in the future', future.status === 400);
    await P(`/api/motor-vehicles/vehicles/${V}/inspections`, { inspectedOn: plusDays(-1), inspector: 'Island Motors', result: 'pass', certificateNumber: 'RWC-77' });
    const noPlate = await P(`/api/motor-vehicles/vehicles/${V}/register`, { termMonths: 12, plate: 'NI 100' });
    ok('A plate has to be in the council\'s stock', noPlate.status === 400 && /not in the council’s stock/.test(msgOf(noPlate)));
    const badRun = await P('/api/motor-vehicles/plates', { from: 'NI 100', to: 'XY 120' });
    ok('A run of plates keeps the same letters', badRun.status === 400);
    const run = await P('/api/motor-vehicles/plates', { from: 'NI 100', to: 'NI 109' });
    const again = await P('/api/motor-vehicles/plates', { plates: 'NI 105\nNI 110' });
    ok('Plates are added as a run, and a plate already held is not added twice', run.status < 300 && run.body.added === 10 && again.body.added === 1 && again.body.alreadyHeld === 1, JSON.stringify([run.body, again.body]));

    /* ===================================================================== */
    section('3. Registering, renewing, transferring, cancelling');
    const q = await G(`/api/motor-vehicles/vehicles/${V}/quote?term=12`);
    ok('The quote says from today for 12 months, the fee, and that a plate is needed', q.status === 200 && q.body.from === today && q.body.fee === 420 && q.body.inspectionOk && q.body.needsPlate, JSON.stringify(q.body));
    const reg = await P(`/api/motor-vehicles/vehicles/${V}/register`, { termMonths: 12, plate: 'ni 100' });
    const r1 = reg.status < 300 ? reg.body.registrations[0] : null;
    ok('Registering issues the plate and starts a 12 month registration ending the day before the anniversary', !!r1 && reg.body.plate === 'NI 100' && reg.body.status === 'registered' && r1.periodFrom === today && r1.periodTo === (() => { const d = new Date(); return ymd(new Date(d.getFullYear() + 1, d.getMonth(), d.getDate() - 1)); })(), msgOf(reg));
    ok('…the fee and the plates are invoiced to the operator together', !!r1?.invoiceNumber && (await one(`SELECT total FROM property.ar_invoice WHERE invoice_number=$1`, [r1.invoiceNumber])).total == 465);
    ok('…and the plate is marked issued to the vehicle', (await one(`SELECT status FROM property.mv_plate WHERE plate='NI 100'`)).status === 'issued');
    const v2 = await P('/api/motor-vehicles/vehicles', { vin: 'TRL0000099', vehicleType: 'trailer', make: 'Homemade', ownerCustomerId: cB });
    await P(`/api/motor-vehicles/vehicles/${v2.body.id}/inspections`, { inspectedOn: today, inspector: 'x', result: 'pass' });
    const taken = await P(`/api/motor-vehicles/vehicles/${v2.body.id}/register`, { termMonths: 12, plate: 'NI 100' });
    ok('A plate already on one vehicle cannot go on another', taken.status === 400 && /issued, not in stock/.test(msgOf(taken)));
    const ren = await P(`/api/motor-vehicles/vehicles/${V}/register`, { termMonths: 6 });
    const r2 = ren.status < 300 ? ren.body.registrations[0] : null;
    ok('Renewing early starts the day after the current registration ends, so nothing is lost', !!r2 && r2.periodFrom === plusDaysFrom(r1.periodTo, 1) && r2.termMonths === 6, msgOf(ren));
    const noOwnerFee = await P(`/api/motor-vehicles/vehicles/${V}/register`, { termMonths: 3 });
    ok('A term whose fee is not confirmed cannot be registered', noOwnerFee.status === 400 && /not confirmed the fee for a car for 3 months/.test(msgOf(noOwnerFee)));
    const xBad = await P(`/api/motor-vehicles/vehicles/${V}/transfer`, { toCustomerId: cA });
    ok('A vehicle cannot be transferred to its current operator', xBad.status === 400);
    const xf = await P(`/api/motor-vehicles/vehicles/${V}/transfer`, { toCustomerId: cC, transferDate: plusDays(1) });
    const ow = xf.status < 300 ? xf.body.owners : [];
    ok('Transferring ends the old operator the day before and starts the new one, with the transfer fee', ow.length === 2 && ow.find((o) => o.current).customerId === cC && ow.find((o) => !o.current).toDate === today && !!(await one(`SELECT fee_invoice_id FROM property.mv_owner WHERE vehicle_id=$1 AND to_date IS NULL`, [V])).fee_invoice_id, msgOf(xf));
    const cancelNoWhy = await P(`/api/motor-vehicles/registrations/${r1.id}/cancel`, {});
    ok('Cancelling needs a reason', cancelNoWhy.status === 400);
    const cxl = await P(`/api/motor-vehicles/registrations/${r1.id}/cancel`, { reason: 'Vehicle sold off island', returnPlate: true });
    ok('Cancelling refunds the unused full months (the month it is cancelled in counts as used) at the term\'s monthly rate, and takes the plate back into the returned pile', cxl.status < 300 && cxl.body.refundMonths === 11 && Math.abs(cxl.body.refund - 385) < 0.01 && cxl.body.plate == null && (await one(`SELECT status FROM property.mv_plate WHERE plate='NI 100'`)).status === 'returned', JSON.stringify({ m: cxl.body?.refundMonths, r: cxl.body?.refund, msg: msgOf(cxl) }));
    // Checked before this suite writes to the registry directly itself, below.
    ok('Every write to the registry is attributed to the officer who made it', Number((await one(`SELECT count(*) AS n FROM audit.audit_log WHERE entity_table IN ('mv_vehicle','mv_owner','mv_registration','mv_inspection','mv_plate') AND changed_by IS NULL`)).n) === 0);
    await tdb.query(`UPDATE property.mv_registration SET period_to = current_date - 1, period_from = current_date - 200 WHERE id = $1`, [r2.id]);
    const exp = await P('/api/motor-vehicles/expire', {});
    ok('Lapsed registrations expire and the vehicle becomes unregistered', exp.status < 300 && exp.body.expired >= 1 && (await one(`SELECT status FROM property.mv_vehicle WHERE id=$1`, [V])).status === 'unregistered');
    const dash = await G('/api/motor-vehicles/dashboard');
    ok('The dashboard counts the registry', dash.status === 200 && typeof dash.body.platesInStock === 'number' && dash.body.platesInStock === 10, JSON.stringify(dash.body));
    const one1 = await G(`/api/motor-vehicles/vehicles/${V}`);
    ok('Opening the vehicle shows its operators, registrations and inspections in order', one1.status === 200 && one1.body.owners.length === 2 && one1.body.registrations.length === 2 && one1.body.inspections.length === 3);
    ok('The vehicles and the plates are listed', (await G('/api/motor-vehicles/vehicles')).body.length >= 2 && (await G('/api/motor-vehicles/plates')).body.length === 11 && (await G('/api/motor-vehicles/due?days=30')).status === 200);

    /* ===================================================================== */
    section('4. The resident\'s side');
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'mv.b@example.test', crypt('MvB1!xxx', gen_salt('bf',10)), true, now()), ($2,'mv.c@example.test', crypt('MvC1!xxx', gen_salt('bf',10)), true, now()), ($3,'mv.a@example.test', crypt('MvA1!xxx', gen_salt('bf',10)), true, now())`, [cB, cC, cA]);
    const tB = (await api('POST', '/api/portal/login', { email: 'mv.b@example.test', password: 'MvB1!xxx' })).body?.token;
    const tC = (await api('POST', '/api/portal/login', { email: 'mv.c@example.test', password: 'MvC1!xxx' })).body?.token;
    const tA = (await api('POST', '/api/portal/login', { email: 'mv.a@example.test', password: 'MvA1!xxx' })).body?.token;
    const myC = await api('GET', '/api/portal/vehicles', null, tC), myA = await api('GET', '/api/portal/vehicles', null, tA);
    ok('The new registered operator sees the vehicle in the app; the previous one no longer does', myC.status === 200 && myC.body.some((v) => v.id === V) && myA.status === 200 && !myA.body.some((v) => v.id === V));
    ok('…and the new operator does not see the previous operator\'s registrations or name', !JSON.stringify(myC.body).includes(custs[0].full_name) && myC.body.find((v) => v.id === V).registrations.every((r) => r.periodFrom >= plusDays(1)));
    const trl = (await api('GET', '/api/portal/vehicles', null, tB)).body.find((v) => v.id === v2.body.id);
    ok('A trailer with no plate cannot be renewed in the app (plates are issued at the council)', !!trl && trl.canRenewInApp === false);
    await P('/api/motor-vehicles/plates', { plates: 'NI 200' });
    await P(`/api/motor-vehicles/vehicles/${v2.body.id}/register`, { termMonths: 12, plate: 'NI 200' });
    const qB = await api('GET', `/api/portal/vehicles/${v2.body.id}/quote?term=12`, null, tB);
    const qC = await api('GET', `/api/portal/vehicles/${v2.body.id}/quote?term=12`, null, tC);
    ok('The operator gets a renewal quote; anyone else is refused', qB.status === 200 && qB.body.fee === 90 && qC.status === 404, JSON.stringify(qB.body));
    const rC = await api('POST', `/api/portal/vehicles/${v2.body.id}/renew`, { termMonths: 12 }, tC);
    ok('Someone else cannot renew it', rC.status === 403);
    const rB = await api('POST', `/api/portal/vehicles/${v2.body.id}/renew`, { termMonths: 12 }, tB);
    ok('The operator renews in the app, recorded as renewed in the app', rB.status < 300 && (await one(`SELECT count(*) AS n FROM property.mv_registration WHERE vehicle_id=$1 AND renewed_in_app`, [v2.body.id])).n == 1, msgOf(rB));
    await tdb.query(`UPDATE property.mv_inspection SET inspected_on = current_date - 100 WHERE vehicle_id=$1`, [v2.body.id]);
    const rStale = await api('POST', `/api/portal/vehicles/${v2.body.id}/renew`, { termMonths: 12 }, tB);
    ok('…but not once its inspection is too old to rely on', rStale.status === 400 && /more than 42 days old/.test(msgOf(rStale)));
    const anon = await api('GET', '/api/portal/vehicles');
    ok('Nobody signed out sees any vehicle', anon.status === 401 || anon.status === 403);

    /* ===================================================================== */
    section('5. The menu, erasure, security, the stamp and the wording');
    const ws = read(path.join(WEB, 'CouncilServicesWorkspace.tsx'));
    ok('The menu has Vehicle Registry and Registrations Due, and Number Plates and Vehicle Fees under Setup and Maintenance', /label: 'Vehicle Registry'/.test(ws) && /label: 'Registrations Due'/.test(ws) && /label: 'Number Plates'/.test(ws) && /label: 'Vehicle Fees'/.test(ws));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['councilsvc:vehicles', 'councilsvc:mvdue', 'councilsvc:plates', 'councilsvc:mvfees'].every((k) => menuRows.some((r) => r.key === k)));
    const pack = read(path.join(API, 'council-services', 'council-packs.ts'));
    ok('The old generic motor vehicle service is gone from the pack, and the registry is named where it is handled', !/NIRC-MVREG/.test(pack) && /Motor vehicle registration', where: 'Utilities, Registry & Enterprises, Vehicle Registry/.test(pack));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies the registry', /entity: 'property\.mv_owner'/.test(erasure) && /entity: 'property\.mv_registration'/.test(erasure));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident vehicle routes', /p: '\/api\/portal\/vehicles\/:id\/renew', how: 'idor'/.test(sec) && /p: '\/api\/portal\/vehicles', how: 'session'/.test(sec));
    for (const dir of [MOB, MOB2]) ok(`The resident app has My vehicles, reached from Utilities & Registry (${path.basename(path.dirname(dir))})`, /navigate\('MyVehicles'\)/.test(read(path.join(dir, 'screens', 'CouncilServicesScreen.tsx'))) && fs.existsSync(path.join(dir, 'screens', 'MyVehiclesScreen.tsx')));
    ok('The two resident app folders are identical for the new screen', read(path.join(MOB, 'screens', 'MyVehiclesScreen.tsx')) === read(path.join(MOB2, 'screens', 'MyVehiclesScreen.tsx')));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-18a', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    const top = wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'));
    ok('What\'s New records this delivery', wn.includes('the vehicle registry: build crm-2026-11-18a'));
    const words = [top, read(path.join(WEB, 'MotorVehicles.tsx')), read(path.join(MOB, 'screens', 'MyVehiclesScreen.tsx')), read(path.join(API, 'motor-vehicles', 'motor-vehicles.service.ts')), read(path.join(__dirname, 'migrations', '0477_motor_vehicle_registry_18a.sql'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
