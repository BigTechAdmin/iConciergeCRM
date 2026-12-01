#!/usr/bin/env node
/* =============================================================================
 * Build 43: Bookings (BKG-08 to BKG-11).
 *
 * A throwaway database, the API started on it, and stand-ins for an electronic
 * key cabinet service, Microsoft Graph (Exchange calendars and room mailboxes),
 * a SIP2 library server and a REST library service. Every /api/fleet,
 * /api/sportsgrounds, /api/rooms, /api/me/rooms, /api/public/room-panel, /api/libraries,
 * /api/portal/sportsgrounds and /api/portal/library route is called here.
 *
 *  1. The source.
 *  2. Fleet: driver eligibility, maintenance blocks, key cabinet, manual keys,
 *     late returns, Outlook.
 *  3. Sportsgrounds: a season, three clubs apply in the app, the fixture grid
 *     with clashes, issuing as seasonal bookings and invoices, wet weather.
 *  4. Internal rooms: bookings to Outlook, Outlook to here, the panel,
 *     check-in, no-show release, occupancy.
 *  5. Libraries: SIP2 and REST member checks, member and guest rates on a
 *     booking, loans with a waitlist.
 *  6. Privacy: residents never see internal rooms, nor another club's
 *     application or another person's loans.
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const net = require('net');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr43';
const PORT = 5551, KEY_PORT = 5552, MS_PORT = 5553, SIP_PORT = 5554, LIB_PORT = 5555;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYS = `http://127.0.0.1:${KEY_PORT}`, MS = `http://127.0.0.1:${MS_PORT}`, LIB = `http://127.0.0.1:${LIB_PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr43-keyring-${process.pid}.json`);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n').toString('base64');
const ymd = (d) => d.toISOString().slice(0, 10);

/* ---- 1. THE SOURCE ------------------------------------------------------- */
section('1. The source');
const mig = read('db/migrations/0505_bookings_43.sql');
ok('0505 drops no table or column and deletes nothing', !/\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM)\b/i.test(mig));
ok('Every switch arrives off: eligibility, the key cabinet, Outlook and the library system', /eligibility_required\s+boolean NOT NULL DEFAULT false/.test(mig) && /key_cabinet_enabled\s+boolean NOT NULL DEFAULT false/.test(mig) && /outlook_enabled\s+boolean NOT NULL DEFAULT false/.test(mig) && /enabled\s+boolean NOT NULL DEFAULT false/.test(mig));
const pool = read('apps/api/src/selfservice/pool-vehicle.service.ts');
ok('Pool vehicle bookings check the vehicle and the driver before they are made', /this\.fleet\.vehicleBlock\(/.test(pool) && /this\.fleet\.driverCheck\(/.test(pool) && /this\.fleet\.afterBooked\(/.test(pool));
const fleet = read('apps/api/src/fleet/fleet.service.ts');
ok('Maintenance blocks come from the plant service regimes', /this\.plant\.serviceDue\(/.test(fleet));
ok('A driver licence can be read from the council\'s own Driver Licences register', /property\.dl_licence/.test(fleet) && /dl_licence_class/.test(fleet));
ok('The key cabinet service key is sealed like every other credential', /secrets\.seal\(this\.tenant, council, FLEET_KEY_SECRET\(council\)/.test(fleet) && /SECRET_SLOTS\.push/.test(read('apps/api/src/fleet/fleet-secret.ts')));
ok('Key cabinet and library calls pass the outbound gate as their own channels', /outboundGateFor\(council, 'key-cabinet'/.test(fleet) && /outboundGateFor\(council, 'library'/.test(read('apps/api/src/libraries/libraries.service.ts')) && /'key-cabinet':/.test(read('apps/api/src/common/outbound-guard.ts')));
const sg = read('apps/api/src/sportsgrounds/sportsgrounds.service.ts');
ok('Allocations become ordinary seasonal venue bookings, approved through Venue Hire', /this\.venue\.saveRecurringBooking\(/.test(sg) && /this\.venue\.approve\(/.test(sg));
ok('Wet weather uses Venue Hire\'s closures and the resident notifications', /this\.extras\.applyClosure\(/.test(sg) && /notifyCustomer\(/.test(sg));
ok('Internal rooms are venues marked internal, never shown to residents', /is_internal/.test(read('apps/api/src/portal/portal.service.ts')) && /ADD COLUMN IF NOT EXISTS is_internal/.test(mig));
ok('The panel page runs one script from the same site, so the script policy holds', /<script src="\/api\/public\/room-panel\/panel\.js"><\/script>/.test(read('apps/api/src/rooms/room-panel.page.ts')) && !/<script>/.test(read('apps/api/src/rooms/room-panel.page.ts')));
ok('A library member number is kept only as its last four characters', /mask\(member\)/.test(read('apps/api/src/libraries/libraries.service.ts')) && /member_mask/.test(mig) && !/member_number\s+text/.test(mig));
const venueWs = read('apps/web/src/VenueWorkspace.tsx');
ok('Venue Hire has the three new screens, and Plant and Fleet the drivers and keys', ['Sportsground Seasons', 'Internal Rooms', 'Library Loans & Membership'].every((l) => venueWs.includes(`label: '${l}'`)) && /label: 'Pool Vehicle Drivers & Keys'/.test(read('apps/web/src/PlantWorkspace.tsx')));
ok('My Workspace has Book a Room', /key: 'rooms', label: 'Book a Room'/.test(read('apps/web/src/SelfServiceWorkspace.tsx')));
const mob = ['SportsgroundSeasonsScreen', 'LibraryLoansScreen'].map((f) => read(`apps/mobile/src/screens/${f}.tsx`));
ok('The app has club applications and library loans, reached from Venues', /navigate\('SportsgroundSeasons'\)/.test(read('apps/mobile/src/screens/VenuesScreen.tsx')) && /navigate\('LibraryLoans'\)/.test(read('apps/mobile/src/screens/VenuesScreen.tsx')) && /name="SportsgroundSeasons"/.test(read('apps/mobile/src/navigation/RootNavigator.tsx')));
ok('…and a library venue booking asks for the member number', /libraryMemberNumber/.test(read('apps/mobile/src/screens/NewVenueBookingScreen.tsx')));
ok('The resident app source and the MobileApp copy are the same', ['SportsgroundSeasonsScreen', 'LibraryLoansScreen'].every((f, i) => { try { return read(`apps/MobileApp/src/screens/${f}.tsx`) === mob[i]; } catch { return false; } }));
const docs = ['MODULE-COVERAGE.md', 'WHATS-NEW.md', 'SYSTEM-STATUS.md', 'docs/manuals/bookings-plus.md'].map((f) => { try { return read(f); } catch { return ''; } });
ok('MODULE-COVERAGE, WHATS-NEW and SYSTEM-STATUS describe seasonal allocation, and there is a manual', docs.every((d) => /[Ss]easonal allocation/.test(d)), docs.map((d, i) => (d ? '' : ['MODULE-COVERAGE', 'WHATS-NEW', 'SYSTEM-STATUS', 'manual'][i])).filter(Boolean).join(', '));
ok('…with no dashes in the manual or the screens', ![docs[3], ...mob, read('apps/web/src/Bookings43.tsx')].some((d) => /[–—]/.test(d)));

/* ---- Stand-ins ----------------------------------------------------------- */
const keySeen = []; let keyEvents = [];
const keySrv = http.createServer((rq, res) => {
  const chunks = []; rq.on('data', (c) => chunks.push(c));
  rq.on('end', () => {
    let body = null; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    keySeen.push({ method: rq.method, url: rq.url, auth: rq.headers.authorization, body });
    const send = (st, j) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(j ? JSON.stringify(j) : ''); };
    if (rq.headers.authorization !== 'Bearer key-secret-43') return send(401, { message: 'no' });
    if (rq.method === 'POST' && rq.url === '/authorisations') return send(201, { id: `AUTH-${body?.reference}` });
    if (rq.method === 'DELETE' && /^\/authorisations\//.test(rq.url)) return send(204);
    if (rq.method === 'GET' && /^\/events\?since=/.test(rq.url)) return send(200, { events: keyEvents });
    send(404, { message: 'No such stand-in route' });
  });
});
const msSeen = []; let roomEvents = [];
const msSrv = http.createServer((rq, res) => {
  const chunks = []; rq.on('data', (c) => chunks.push(c));
  rq.on('end', () => {
    let body = null; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    const url = decodeURIComponent(rq.url);
    msSeen.push({ method: rq.method, url, body });
    const send = (st, j) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(j ? JSON.stringify(j) : ''); };
    if (rq.method === 'POST' && /\/oauth2\/v2\.0\/token$/.test(url)) return send(200, { access_token: 'graph-token-43', token_type: 'Bearer', expires_in: 3600 });
    if (/\/calendarView\?/.test(url)) return send(200, { value: roomEvents });
    const m = /^\/v1\.0\/users\/([^/]+)\/events(?:\/([^/?]+))?/.exec(url);
    if (m && rq.method === 'POST') return send(201, { id: `evt-${msSeen.length}` });
    if (m && rq.method === 'PATCH') return send(200, { id: m[2] });
    if (m && rq.method === 'DELETE') { res.writeHead(204); return res.end(); }
    send(404, { error: { message: 'No such stand-in route ' + url } });
  });
});
const sipChecksum = (m) => { let s = 0; for (let i = 0; i < m.length; i++) s += m.charCodeAt(i); return ((-s) & 0xffff).toString(16).toUpperCase().padStart(4, '0'); };
const sipSeen = [];
const sipSrv = net.createServer((sock) => {
  let buf = '';
  sock.on('data', (d) => {
    buf += d.toString('latin1');
    let i;
    while ((i = buf.indexOf('\r')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1); sipSeen.push(line);
      if (line.startsWith('93')) { const m = '941AY0AZ'; sock.write(`${m}${sipChecksum(m)}\r`); continue; }
      if (line.startsWith('23')) {
        const aa = /\|AA([^|]*)\|/.exec(line)?.[1] || '';
        const valid = aa === 'M1001', blocked = aa === 'M2002';
        const status = (blocked ? 'YYYY' : '    ') + '          ';
        const m = `24${status}001${'20270101    120000'}AOLIB|AA${aa}|AE${valid || blocked ? 'Jane Member' : ''}|BL${valid || blocked ? 'Y' : 'N'}|AY1AZ`;
        sock.write(`${m}${sipChecksum(m)}\r`);
      }
    }
  });
});
const libSrv = http.createServer((rq, res) => {
  const send = (st, j) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(j ? JSON.stringify(j) : ''); };
  if (rq.headers.authorization !== 'Bearer lib-key-43') return send(401, {});
  const m = /^\/patrons\/(.+)$/.exec(rq.url);
  if (m && decodeURIComponent(m[1]) === 'R3003') return send(200, { valid: true, name: 'Rest Member', expires: '2099-01-01' });
  if (m && decodeURIComponent(m[1]) === 'R4004') return send(200, { valid: true, expires: '2001-01-01' });
  send(404, {});
});

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  for (const s of [keySrv, msSrv, sipSrv, libSrv]) { try { s.close(); } catch {} }
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema or sample data failed:', e.message); await cleanup(admin); process.exit(2); }
  for (const [s, p] of [[keySrv, KEY_PORT], [msSrv, MS_PORT], [sipSrv, SIP_PORT], [libSrv, LIB_PORT]]) await new Promise((r) => s.listen(p, '127.0.0.1', r));
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false', ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_TEST_ALLOW_HOSTS: '127.0.0.1', LGERP_SECRET_KEY_FILE: KEYRING }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };

  try {
    // robert runs venues day to day (Venue Hire view and edit, not its configuration) and reads Plant and Fleet.
    await tdb.query(`UPDATE platform.app_role SET permissions = permissions || '{venue.view,venue.edit,plant.view,plant.edit}'::text[] WHERE code='general_manager'`);
    const login = async (u) => (await api('POST', '/api/auth/login', { username: u, password: 'lgerp' })).body?.token;
    const gloria = await login('gloria'), mai = await login('mai'), nadia = await login('nadia'), robert = await login('robert');
    ok('Staff sign in', [gloria, mai, nadia, robert].every(Boolean));
    const uid = async (u) => val(`SELECT id FROM platform.app_user WHERE username=$1`, [u]);
    const MAI = await uid('mai');
    const MAI_EMP = await val(`SELECT id FROM property.employee WHERE app_user_id=$1`, [MAI]);
    await tdb.query(`UPDATE platform.app_user SET email='mai@council.example' WHERE id=$1`, [MAI]);
    await api('PATCH', '/api/email/settings', { provider: 'graph', tenantId: 'council-tenant', clientId: 'lgerp-app', clientSecret: 'graph-secret-43', senderUpn: 'noreply@council.example', graphLoginBase: MS, graphApiBase: `${MS}/v1.0` }, gloria);
    const custs = (await tdb.query(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 4`)).rows.map((r) => r.id);
    const emails = ['bk.a@example.test', 'bk.b@example.test', 'bk.c@example.test', 'bk.d@example.test'];
    for (let i = 0; i < 4; i++) await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('BkPass1!x', gen_salt('bf',10)), true, now())`, [custs[i], emails[i]]);
    const ptok = async (e) => (await api('POST', '/api/portal/login', { email: e, password: 'BkPass1!x' })).body?.token;
    const [rA, rB, rC, rD] = [await ptok(emails[0]), await ptok(emails[1]), await ptok(emails[2]), await ptok(emails[3])];
    ok('Four residents sign in to the app', [rA, rB, rC, rD].every(Boolean));

    /* ---- 2. FLEET ------------------------------------------------------ */
    section('2. Fleet');
    const plants = (await tdb.query(`SELECT id, plant_number FROM property.plant WHERE status='active' ORDER BY plant_number LIMIT 2`)).rows;
    ok('There are two vehicles to make pool vehicles', plants.length === 2);
    const [V1, V2] = plants;
    await tdb.query(`UPDATE property.plant SET is_pool_vehicle=true WHERE id = ANY($1::uuid[])`, [[V1.id, V2.id]]);
    await tdb.query(`UPDATE property.plant_service_regime SET is_active=false WHERE plant_id = ANY($1::uuid[])`, [[V1.id, V2.id]]);
    let r = await api('GET', '/api/fleet/settings', null, robert);
    ok('The fleet settings read: everything off, and the screen says keys are recorded by hand', r.status === 403 || (r.status === 200 && r.body.keyCabinetEnabled === false && /by hand/.test(r.body.keyMode)), msg(r));
    r = await api('GET', '/api/fleet/settings', null, gloria);
    ok('…for Plant and Fleet staff', r.status === 200 && r.body.eligibilityRequired === false && /by hand/.test(r.body.keyMode), msg(r));
    const t0 = new Date(Date.now() + 2 * 86400000); t0.setUTCMinutes(0, 0, 0);
    const span = (h0, h1) => ({ startsAt: new Date(t0.getTime() + h0 * 3600000).toISOString(), endsAt: new Date(t0.getTime() + h1 * 3600000).toISOString() });
    r = await api('POST', '/api/me/pool-vehicles/bookings', { plantId: V1.id, ...span(0, 2), purpose: 'Site visit' }, mai);
    ok('With eligibility off, anybody books as before', r.status < 300 && !!r.body.bookingNumber, msg(r));
    const b0 = r.body;
    await api('POST', `/api/me/pool-vehicles/bookings/${b0.id}/cancel`, {}, mai);
    r = await api('POST', '/api/fleet/settings', { eligibilityRequired: true }, robert);
    ok('Only Plant and Fleet rates staff change the settings', r.status === 403);
    r = await api('POST', '/api/fleet/settings', { eligibilityRequired: true, inductionRequired: true, maintenanceBlocks: true }, gloria);
    ok('The fleet officer switches the driver check on', r.status < 300 && r.body.eligibilityRequired === true, msg(r));
    r = await api('POST', '/api/me/pool-vehicles/bookings', { plantId: V1.id, ...span(0, 2), purpose: 'Site visit' }, mai);
    ok('A booking by somebody not on the register of drivers is refused, with the reason', r.status === 400 && /register of drivers/.test(msg(r)), msg(r));
    r = await api('POST', '/api/fleet/drivers', { employeeId: MAI_EMP, licenceNumber: '12345678', licenceClasses: ['C'], licenceExpires: ymd(new Date(Date.now() - 86400000)), verify: true }, gloria);
    ok('The fleet officer records the licence, sighted and verified', r.status < 300 && !!r.body.verifiedAt, msg(r));
    r = await api('POST', '/api/me/pool-vehicles/bookings', { plantId: V1.id, ...span(0, 2), purpose: 'Site visit' }, mai);
    ok('An expired licence is refused, and so is a driver without the induction', r.status === 400 && /expired/.test(msg(r)) && /induction/.test(msg(r)), msg(r));
    r = await api('POST', '/api/fleet/drivers', { employeeId: MAI_EMP, licenceNumber: '12345678', licenceClasses: ['C'], licenceExpires: ymd(new Date(Date.now() + 400 * 86400000)), inductionCompletedOn: ymd(new Date()), keyCredential: '4321' }, gloria);
    ok('…the licence is renewed and the induction recorded; unchanged licence number keeps its verification', r.status < 300 && r.body.current === true && !!r.body.verifiedAt, msg(r));
    r = await api('POST', '/api/fleet/drivers', { employeeId: MAI_EMP, licenceClasses: ['ZZ'] }, gloria);
    ok('A class that does not exist is refused', r.status === 400);
    r = await api('POST', `/api/fleet/vehicles/${V1.id}`, { licenceClassRequired: 'MR', keyId: 'K-17' }, gloria);
    ok('The vehicle\'s licence class and key number are set', r.status < 300 && r.body.licenceClassRequired === 'MR' && r.body.keyId === 'K-17', msg(r));
    r = await api('POST', '/api/me/pool-vehicles/bookings', { plantId: V1.id, ...span(0, 2), purpose: 'Site visit' }, mai);
    ok('A car licence does not cover a medium rigid truck', r.status === 400 && /needs a MR licence/.test(msg(r)), msg(r));
    await api('POST', `/api/fleet/vehicles/${V1.id}`, { licenceClassRequired: 'C' }, gloria);
    await tdb.query(`UPDATE property.plant SET status='workshop' WHERE id=$1`, [V1.id]);
    r = await api('POST', '/api/me/pool-vehicles/bookings', { plantId: V1.id, ...span(0, 2), purpose: 'Site visit' }, mai);
    ok('A vehicle in the workshop cannot be booked', r.status === 400 && /workshop/.test(msg(r)), msg(r));
    await tdb.query(`UPDATE property.plant SET status='active' WHERE id=$1`, [V1.id]);
    await tdb.query(`INSERT INTO property.plant_service_regime (plant_id, name, interval_days, last_service_date, is_active) VALUES ($1,'Annual service',365, current_date - 400, true)`, [V2.id]);
    r = await api('GET', `/api/me/pool-vehicles?startsAt=${encodeURIComponent(span(0, 2).startsAt)}&endsAt=${encodeURIComponent(span(0, 2).endsAt)}`, null, mai);
    const v2 = (r.body?.vehicles || []).find((v) => v.id === V2.id);
    ok('A vehicle with its service overdue is shown as not available, with the reason', r.status === 200 && v2 && v2.free === false && /overdue/.test(v2.blocked || ''), JSON.stringify(v2));
    r = await api('POST', '/api/me/pool-vehicles/bookings', { plantId: V2.id, ...span(0, 2), purpose: 'Site visit' }, mai);
    ok('…and cannot be booked', r.status === 400 && /overdue/.test(msg(r)), msg(r));
    await tdb.query(`UPDATE property.plant_service_regime SET last_service_date = current_date WHERE plant_id=$1`, [V2.id]);

    // Key cabinet and Outlook on.
    await api('PATCH', '/api/m365/settings', { calendarEnabled: true }, gloria);
    r = await api('POST', '/api/fleet/settings', { keyCabinetEnabled: true }, gloria);
    ok('The key cabinet cannot be switched on without its address and key', r.status === 400, msg(r));
    r = await api('POST', '/api/fleet/settings', { keyCabinetEnabled: true, keyBaseUrl: KEYS, keySecret: 'key-secret-43', keySite: 'Depot', outlookEnabled: true, lateGraceMinutes: 15 }, gloria);
    ok('…with them it is, and the screen says the cabinet is connected', r.status < 300 && r.body.keyCabinetEnabled === true && r.body.keySecretSet === true && /connected/.test(r.body.keyMode), msg(r));
    ok('The key is sealed, not stored as typed', (await val(`SELECT key_secret FROM property.fleet_settings WHERE id=1`)) !== 'key-secret-43');
    r = await api('POST', '/api/fleet/settings/test', {}, gloria);
    ok('The connection test reaches the key cabinet', r.status < 300 && r.body.ok === true, msg(r));
    await api('POST', `/api/fleet/vehicles/${V1.id}`, { exchangeMailbox: 'ute.17@council.example' }, gloria);
    await api('POST', `/api/fleet/vehicles/${V2.id}`, { keyId: 'K-18' }, gloria);
    r = await api('POST', '/api/me/pool-vehicles/bookings', { plantId: V1.id, ...span(0, 2), purpose: 'Site visit', destination: 'North depot' }, mai);
    ok('A current, inducted driver books the vehicle', r.status < 300, msg(r));
    const b1 = r.body;
    const auth = keySeen.find((x) => x.method === 'POST' && x.url === '/authorisations');
    ok('The driver\'s PIN is authorised for the vehicle\'s key for the booking window', auth && auth.body.keyId === 'K-17' && auth.body.credential === '4321' && auth.body.reference === b1.bookingNumber && auth.body.from === span(0, 2).startsAt, JSON.stringify(auth?.body));
    r = await api('GET', `/api/fleet/bookings/${b1.id}/keys`, null, gloria);
    ok('…and the booking shows the key authorised', r.status === 200 && r.body.keyStatus === 'authorised' && r.body.events.some((e) => e.event === 'authorised'), msg(r));
    ok('The booking is in the booker\'s Outlook calendar and the vehicle\'s resource mailbox', msSeen.some((x) => x.method === 'POST' && x.url === '/v1.0/users/mai@council.example/events' && /Pool vehicle/.test(x.body?.subject || '')) && msSeen.some((x) => x.method === 'POST' && x.url === '/v1.0/users/ute.17@council.example/events') && !!r.body.calendarEventId && !!r.body.resourceEventId);
    keyEvents = [{ reference: b1.bookingNumber, event: 'out', keyId: 'K-17', at: span(0.1, 0).startsAt }, { reference: b1.bookingNumber, event: 'in', keyId: 'K-17', at: new Date(t0.getTime() + 3 * 3600000).toISOString() }];
    r = await api('POST', '/api/fleet/keys/poll', {}, gloria);
    ok('Key out and key in events are read back from the cabinet', r.status < 300 && r.body.applied === 2, msg(r));
    r = await api('GET', `/api/fleet/bookings/${b1.id}/keys`, null, gloria);
    ok('…onto the booking, and a return an hour past the end is flagged late', r.body.keyStatus === 'returned' && r.body.keyLate === true && r.body.events.filter((e) => e.source === 'cabinet').length === 2, JSON.stringify(r.body));
    r = await api('POST', '/api/fleet/keys/poll', {}, gloria);
    ok('…and reading again does not add them twice', r.body.applied === 0);
    r = await api('POST', '/api/me/pool-vehicles/bookings', { plantId: V2.id, ...span(4, 5), purpose: 'Training' }, mai);
    const b2 = r.body;
    r = await api('POST', `/api/me/pool-vehicles/bookings/${b2.id}/cancel`, {}, mai);
    ok('Cancelling a booking withdraws the key authorisation and the calendar entry', r.status < 300 && keySeen.some((x) => x.method === 'DELETE' && x.url === `/authorisations/AUTH-${b2.bookingNumber}`) && msSeen.some((x) => x.method === 'DELETE' && /mai@council\.example\/events\//.test(x.url)), msg(r));
    await api('POST', '/api/fleet/settings', { keyCabinetEnabled: false }, gloria);
    r = await api('POST', '/api/me/pool-vehicles/bookings', { plantId: V2.id, ...span(6, 7), purpose: 'Training' }, mai);
    const b3 = r.body;
    ok('With the cabinet off, nothing is sent to it', r.status < 300 && !keySeen.some((x) => x.body?.reference === b3.bookingNumber));
    r = await api('POST', `/api/fleet/bookings/${b3.id}/keys`, { action: 'returned' }, gloria);
    ok('A key cannot be recorded returned before it was issued', r.status === 400);
    r = await api('POST', `/api/fleet/bookings/${b3.id}/keys`, { action: 'issued' }, gloria);
    ok('The fleet officer records the key issued by hand', r.status < 300 && r.body.keyStatus === 'out' && r.body.events.some((e) => e.source === 'manual'), msg(r));
    r = await api('POST', `/api/fleet/bookings/${b3.id}/keys`, { action: 'returned' }, gloria);
    ok('…and returned', r.status < 300 && r.body.keyStatus === 'returned', msg(r));
    await tdb.query(`UPDATE property.pool_vehicle_booking SET status='out', starts_at=now() - interval '3 hours', ends_at=now() - interval '1 hour', key_late=false WHERE id=$1`, [b0.id]);
    r = await api('POST', '/api/fleet/keys/late', {}, gloria);
    ok('A vehicle still out an hour after its booking is flagged late', r.status < 300 && r.body.flagged >= 1 && (await val(`SELECT key_late FROM property.pool_vehicle_booking WHERE id=$1`, [b0.id])) === true, msg(r));
    ok('…and the booker is told', Number(await val(`SELECT count(*)::int FROM property.staff_notification WHERE user_id=$1 AND link_kind='pool_booking'`, [MAI])) >= 1);
    r = await api('GET', '/api/fleet/drivers', null, gloria);
    ok('The register of drivers lists the driver as current', r.status === 200 && r.body.some((d) => d.employeeId === MAI_EMP && d.current && d.keyCredentialSet), msg(r));
    r = await api('GET', '/api/fleet/employees', null, gloria);
    ok('Staff can be chosen for the register', r.status === 200 && r.body.length >= 4);
    r = await api('GET', '/api/fleet/vehicles', null, gloria);
    ok('The pool vehicles list their licence class, key and mailbox', r.status === 200 && r.body.some((v) => v.id === V1.id && v.exchangeMailbox === 'ute.17@council.example'));

    /* ---- 3. SPORTSGROUNDS ---------------------------------------------- */
    section('3. Sportsground seasonal allocation');
    const F1 = await val(`SELECT id FROM property.venue WHERE code='VEN_RIVERSIDE_F1'`), F2 = await val(`SELECT id FROM property.venue WHERE code='VEN_RIVERSIDE_F2'`);
    ok('There are two fields to allocate', !!F1 && !!F2);
    for (const v of [F1, F2]) {
      await tdb.query(`DELETE FROM property.venue_hours WHERE venue_id=$1`, [v]);
      for (let d = 0; d < 7; d++) await tdb.query(`INSERT INTO property.venue_hours (venue_id, day_of_week, open_time, close_time, is_closed) VALUES ($1,$2,'06:00','22:00',false)`, [v, d]);
      await tdb.query(`UPDATE property.venue SET hourly_rate=40, requires_approval=true, min_notice_days=0 WHERE id=$1`, [v]);
    }
    let lk = (await api('GET', '/api/sportsgrounds/lookups', null, robert)).body;
    ok('The grounds and fee categories are offered', lk.venues.some((v) => v.id === F1) && Array.isArray(lk.feeCategories), JSON.stringify(lk).slice(0, 200));
    const sStart = new Date(Date.now() + 7 * 86400000), sEnd = new Date(Date.now() + 35 * 86400000);
    r = await api('POST', '/api/sportsgrounds/seasons', { name: 'Winter test', startsOn: ymd(sStart), endsOn: ymd(sEnd) }, robert);
    ok('Only Venue Hire configuration staff set up a season', r.status === 403);
    r = await api('POST', '/api/sportsgrounds/seasons', { name: 'Winter test', sport: 'Football', startsOn: ymd(sEnd), endsOn: ymd(sStart) }, gloria);
    ok('A season ending before it starts is refused', r.status === 400);
    r = await api('POST', '/api/sportsgrounds/seasons', { name: 'Winter test', sport: 'Football', startsOn: ymd(sStart), endsOn: ymd(sEnd), applicationsClose: new Date(Date.now() + 2 * 86400000).toISOString(),
      grounds: [{ venueId: F1, capacity: 1, lit: true, lightsUntil: '21:00' }, { venueId: F2, capacity: 1, lit: false, lightsUntil: '17:30' }] }, gloria);
    ok('A season is set up with its dates and two grounds (one lit, one not)', r.status < 300 && r.body.grounds.length === 2 && r.body.requiredDocuments.includes('child_safety'), msg(r));
    const season = r.body;
    r = await api('GET', `/api/sportsgrounds/seasons/${season.id}`, null, robert);
    ok('The season reads back with its grounds', r.status === 200 && r.body.grounds.some((g) => g.venueId === F1 && g.lit));
    r = await api('GET', '/api/portal/sportsgrounds', null, rA);
    ok('A draft season is not offered to clubs', r.status === 200 && !r.body.seasons.some((s) => s.id === season.id));
    r = await api('POST', `/api/sportsgrounds/seasons/${season.id}/action`, { action: 'open' }, gloria);
    ok('The season is opened to clubs', r.status < 300 && r.body.status === 'open', msg(r));
    r = await api('GET', '/api/portal/sportsgrounds', null, rA);
    ok('Clubs see the open season, the documents it needs and its grounds', r.body.seasons.some((s) => s.id === season.id && s.open && s.requiredDocuments.length === 2) && r.body.grounds.filter((g) => g.seasonId === season.id).length === 2);
    const apply = async (tok, club, team) => {
      let x = await api('POST', '/api/portal/sportsgrounds/applications', { seasonId: season.id, clubName: club }, tok);
      const id = x.body.id;
      x = await api('POST', `/api/portal/sportsgrounds/applications/${id}`, { teams: [team] }, tok);
      return { id, ref: x.body.reference, teams: x.body.teams };
    };
    const appA = await apply(rA, 'Riverside Rovers', { name: 'Under 12 Blue', ageGroup: 'Under 12', need: 'training', sessions: 1, durationMinutes: 90, preferredDays: [2], preferredVenueIds: [F1], preferredStart: '17:00', needsLights: true });
    ok('A club applies with its team, saved as a draft with a reference', /^SGA-\d{5}$/.test(appA.ref) && appA.teams.length === 1 && appA.teams[0].preferredDays[0] === 2, JSON.stringify(appA));
    let x = await api('POST', `/api/portal/sportsgrounds/applications/${appA.id}/submit`, {}, rA);
    ok('It cannot be sent without the insurance and child safety documents', x.status === 400 && /insurance/i.test(msg(x)), msg(x));
    for (const k of ['insurance', 'child_safety']) await api('POST', `/api/portal/sportsgrounds/applications/${appA.id}/documents`, { docType: k, document: { dataBase64: PDF, contentType: 'application/pdf', filename: `${k}.pdf` } }, rA);
    x = await api('POST', `/api/portal/sportsgrounds/applications/${appA.id}/submit`, {}, rA);
    ok('With them it is sent', x.status < 300 && x.body.status === 'submitted', msg(x));
    x = await api('POST', `/api/portal/sportsgrounds/applications/${appA.id}`, { clubName: 'changed' }, rA);
    ok('A sent application can no longer be changed in the app', x.status === 400);
    const appB = await apply(rB, 'Eastside Eagles', { name: 'Under 14', need: 'training', sessions: 1, durationMinutes: 60, preferredDays: [2] });
    const appC = await apply(rC, 'Hilltop Hawks', { name: 'Seniors', need: 'match', sessions: 1, durationMinutes: 90, preferredDays: [2] });
    for (const a of [[appB, rB], [appC, rC]]) { for (const k of ['insurance', 'child_safety']) await api('POST', `/api/portal/sportsgrounds/applications/${a[0].id}/documents`, { docType: k, document: { dataBase64: PDF, contentType: 'application/pdf', filename: `${k}.pdf` } }, a[1]); await api('POST', `/api/portal/sportsgrounds/applications/${a[0].id}/submit`, {}, a[1]); }
    const appD = await apply(rD, 'Late Lions', { name: 'Open', need: 'training' });
    x = await api('POST', `/api/portal/sportsgrounds/applications/${appD.id}/withdraw`, {}, rD);
    ok('A club withdraws a draft', x.status < 300, msg(x));
    x = await api('GET', `/api/portal/sportsgrounds/applications/${appA.id}`, null, rB);
    ok('One club cannot open another club\'s application', x.status === 404);
    r = await api('GET', `/api/sportsgrounds/seasons/${season.id}/applications`, null, robert);
    ok('Three clubs have applied, and the withdrawn draft is shown as withdrawn', r.status === 200 && r.body.filter((a) => a.status === 'submitted').length === 3 && r.body.some((a) => a.status === 'withdrawn'), msg(r));
    r = await api('GET', `/api/sportsgrounds/applications/${appA.id}`, null, robert);
    ok('An application shows its teams and documents', r.status === 200 && r.body.teams.length === 1 && r.body.documents.length === 2);
    r = await api('POST', `/api/sportsgrounds/seasons/${season.id}/action`, { action: 'allocate' }, gloria);
    ok('Applications close and allocation starts', r.status < 300 && r.body.status === 'allocating', msg(r));
    r = await api('GET', `/api/sportsgrounds/seasons/${season.id}/grid`, null, robert);
    ok('The fixture grid has the grounds, seven days, the time slots and three teams to place', r.status === 200 && r.body.grounds.length === 2 && r.body.days.length === 7 && r.body.slots.includes('17:00') && r.body.teams.filter((t) => t.unplaced).length === 3, msg(r));
    const tA = r.body.teams.find((t) => t.club === 'Riverside Rovers'), tB = r.body.teams.find((t) => t.club === 'Eastside Eagles'), tC = r.body.teams.find((t) => t.club === 'Hilltop Hawks');
    r = await api('POST', `/api/sportsgrounds/seasons/${season.id}/allocations`, { teamId: tA.id, venueId: F1, day: 2, start: '17:00' }, robert);
    ok('The officer places the first team on the lit field, Tuesday 5 pm, with no clash', r.status < 300 && r.body.clashes.length === 0, JSON.stringify(r.body?.clashes || msg(r)));
    r = await api('POST', `/api/sportsgrounds/seasons/${season.id}/allocations`, { teamId: tB.id, venueId: F1, day: 2, start: '17:30' }, robert);
    ok('A second team on the same field at the same time is flagged as a capacity clash', r.status < 300 && r.body.clashes.some((c) => /takes 1 team/.test(c)), JSON.stringify(r.body?.clashes));
    const allocB = r.body.id;
    r = await api('POST', `/api/sportsgrounds/seasons/${season.id}/allocations`, { teamId: tC.id, venueId: F2, day: 2, start: '17:00' }, robert);
    ok('A match on the unlit field past dusk is flagged as a lighting clash', r.status < 300 && r.body.clashes.some((c) => /no lights/.test(c)), JSON.stringify(r.body?.clashes));
    const allocC = r.body.id;
    r = await api('POST', `/api/sportsgrounds/seasons/${season.id}/issue`, {}, gloria);
    ok('Issuing with clashes left is refused, naming one', r.status === 400 && /clash/.test(msg(r)), msg(r));
    r = await api('POST', `/api/sportsgrounds/seasons/${season.id}/allocations`, { id: allocB, teamId: tB.id, venueId: F1, day: 3, start: '17:30' }, robert);
    ok('The officer moves the second team to Wednesday; its clash is gone', r.status < 300 && r.body.clashes.length === 0, JSON.stringify(r.body?.clashes));
    r = await api('POST', `/api/sportsgrounds/seasons/${season.id}/allocations`, { id: allocC, teamId: tC.id, venueId: F2, day: 6, start: '13:00' }, robert);
    ok('…and the match to Saturday afternoon on the unlit field', r.status < 300 && r.body.clashes.length === 0 && r.body.grid.clashes.length === 0, JSON.stringify(r.body?.grid?.clashes));
    await tdb.query(`INSERT INTO property.venue_booking (booking_number, venue_id, status, event_name, start_at, end_at, hire_fee, bond_amount, rate_basis) VALUES ('VB-CLASH', $1, 'approved', 'School carnival', ($2::date + ((6 - extract(dow FROM $2::date)::int + 7) % 7) + time '12:00') AT TIME ZONE 'Australia/Sydney', ($2::date + ((6 - extract(dow FROM $2::date)::int + 7) % 7) + time '15:00') AT TIME ZONE 'Australia/Sydney', 0, 0, 'hourly')`, [F2, ymd(sStart)]).catch((e) => console.log('   (clash fixture)', e.message));
    x = await api('GET', `/api/portal/sportsgrounds/applications/${appA.id}`, null, rA);
    ok('A club does not see a draft allocation before the council issues it', x.status === 200 && x.body.teams[0].allocations.length === 0, JSON.stringify(x.body?.teams?.[0]?.allocations));
    r = await api('GET', `/api/sportsgrounds/seasons/${season.id}/grid`, null, robert);
    ok('An existing booking of the ground in the season is flagged too', r.body.clashes.some((c) => c.kind === 'booking' && /VB-CLASH/.test(c.message)), JSON.stringify(r.body.clashes));
    await tdb.query(`UPDATE property.venue_booking SET status='cancelled' WHERE booking_number='VB-CLASH'`);
    r = await api('POST', '/api/sportsgrounds/allocations/00000000-0000-0000-0000-000000000000/remove', {}, robert);
    ok('An allocation that is not there cannot be removed', r.status === 400);
    r = await api('POST', `/api/sportsgrounds/seasons/${season.id}/issue`, {}, gloria);
    ok('The allocations are issued as seasonal bookings with invoices', r.status < 300 && r.body.allocations === 3 && r.body.bookings >= 9 && r.body.invoices >= 1, msg(r) || JSON.stringify(r.body));
    const issued = r.body;
    ok('…each a weekly series on the ground, at the allocated time, approved', Number(await val(`SELECT count(*)::int FROM property.venue_booking b JOIN property.sg_allocation x ON x.series_id=b.series_id WHERE x.season_id=$1 AND b.status IN ('approved','confirmed')`, [season.id])) === issued.bookings);
    ok('…and each raised its invoice', Number(await val(`SELECT count(*)::int FROM property.venue_booking b JOIN property.sg_allocation x ON x.series_id=b.series_id WHERE x.season_id=$1 AND b.fee_invoice_id IS NOT NULL`, [season.id])) >= 3);
    r = await api('GET', `/api/portal/sportsgrounds/applications/${appA.id}`, null, rA);
    ok('The club sees its allocation in the app', r.body.status === 'allocated' && r.body.teams[0].allocations.length === 1);
    r = await api('GET', '/api/portal/venue-bookings', null, rA);
    ok('…and its seasonal bookings under Venue Bookings', r.status === 200 && JSON.stringify(r.body).includes('Riverside Rovers'), msg(r));
    // Wet weather on the first Tuesday.
    const firstTue = (() => { const d = new Date(sStart); while (d.getUTCDay() !== 2) d.setUTCDate(d.getUTCDate() + 1); return ymd(d); })();
    r = await api('POST', '/api/sportsgrounds/weather-closures', { seasonId: season.id, venueIds: [F1], date: firstTue }, robert);
    ok('A wet weather closure needs the reason', r.status === 400);
    r = await api('POST', '/api/sportsgrounds/weather-closures', { seasonId: season.id, venueIds: [F1], date: firstTue, reason: 'Waterlogged after heavy rain' }, robert);
    ok('Closing the field for wet weather cancels what is on it that day and tells the club, in one action', r.status < 300 && r.body.cancelled >= 1 && r.body.clubs === 1 && r.body.notified === 1, msg(r) || JSON.stringify(r.body));
    ok('…the club has the notice in the app', Number(await val(`SELECT count(*)::int FROM property.notification_message WHERE customer_id=$1 AND title ILIKE '%wet weather%'`, [custs[0]]).catch(() => 0)) >= 1);
    r = await api('GET', '/api/sportsgrounds/weather-closures', null, robert);
    ok('The closure is listed', r.status === 200 && r.body.some((w) => w.reason === 'Waterlogged after heavy rain' && w.notified === 1));
    r = await api('POST', '/api/sportsgrounds/conditions', { venueId: F1, condition: 'poor', notes: 'Goal mouths worn' }, robert);
    ok('A ground inspection is recorded', r.status < 300 && r.body.condition === 'poor', msg(r));
    r = await api('POST', '/api/sportsgrounds/conditions', { venueId: F1, condition: 'good', fieldCaptureId: '00000000-0000-0000-0000-000000000000' }, robert);
    ok('…and linked only to a Field Inspections capture that exists', r.status === 400);
    r = await api('GET', `/api/sportsgrounds/conditions?venueId=${F1}`, null, robert);
    ok('The ground\'s condition history is listed', r.status === 200 && r.body.length === 1);
    x = await api('POST', '/api/portal/sportsgrounds/applications', { seasonId: season.id, clubName: 'Late Lions' }, rD);
    ok('A club cannot start an application once applications have closed', x.status === 400 && /not open/.test(msg(x)), msg(x));
    x = await api('POST', `/api/sportsgrounds/applications/${appB.id}/decline`, {}, robert);
    ok('Declining needs the reason', x.status === 400);

    /* ---- 4. INTERNAL ROOMS --------------------------------------------- */
    section('4. Internal rooms');
    r = await api('POST', '/api/rooms', { name: 'Committee Room', capacity: 12, roomMailbox: 'committee.room@council.example', layouts: 'Boardroom, U shape', equipment: 'Screen, Video conference', checkinReleaseMinutes: 15 }, robert);
    ok('Only Venue Hire configuration staff add a room', r.status === 403);
    r = await api('POST', '/api/rooms', { name: 'Committee Room', capacity: 12, roomMailbox: 'not a mailbox' }, gloria);
    ok('The room mailbox must be an email address', r.status === 400);
    r = await api('POST', '/api/rooms', { name: 'Committee Room', capacity: 12, location: 'Level 2', roomMailbox: 'committee.room@council.example', layouts: 'Boardroom, U shape', equipment: 'Screen, Video conference', checkinReleaseMinutes: 15 }, gloria);
    ok('A room is set up with its mailbox, layouts and equipment, two-way with Outlook', r.status < 300 && r.body.layouts.length === 2 && /Two-way/.test(r.body.outlook), msg(r));
    const room = r.body;
    r = await api('GET', '/api/portal/venues', null, rA);
    ok('Residents never see an internal room', r.status === 200 && !JSON.stringify(r.body).includes('Committee Room'), msg(r));
    r = await api('GET', `/api/portal/venues/${room.id}`, null, rA);
    ok('…nor open one', r.status === 404);
    r = await api('POST', '/api/portal/venue-bookings', { venueId: room.id, startAt: new Date(Date.now() + 86400000).toISOString(), endAt: new Date(Date.now() + 90000000).toISOString() }, rA);
    ok('…nor book one', r.status === 400 || r.status === 403);
    const soon = new Date(Date.now() + 3 * 86400000); soon.setUTCHours(1, 0, 0, 0);
    r = await api('GET', `/api/me/rooms/available?startAt=${soon.toISOString()}&endAt=${new Date(soon.getTime() + 3600000).toISOString()}&attendees=8`, null, nadia);
    ok('Any member of staff finds the free rooms for a time', r.status === 200 && r.body.some((x) => x.id === room.id && x.free), msg(r));
    r = await api('POST', '/api/me/rooms', { roomId: room.id, startAt: soon.toISOString(), endAt: new Date(soon.getTime() + 3600000).toISOString(), subject: 'Budget workshop', attendees: 30 }, nadia);
    ok('More people than the room seats are refused', r.status === 400 && /seats 12/.test(msg(r)));
    r = await api('POST', '/api/me/rooms', { roomId: room.id, startAt: soon.toISOString(), endAt: new Date(soon.getTime() + 3600000).toISOString(), subject: 'Budget workshop', attendees: 8, layout: 'Boardroom', equipment: ['Screen', 'Not there'] }, nadia);
    ok('A member of staff books the room, with a layout and equipment', r.status < 300 && /^RB-\d{5}$/.test(r.body.reference) && r.body.equipment.length === 1, msg(r));
    const rb1 = r.body;
    ok('…and it is written to the room\'s Outlook calendar', msSeen.some((x) => x.method === 'POST' && x.url === '/v1.0/users/committee.room@council.example/events' && /Budget workshop/.test(x.body?.subject || '')) && !!(await val(`SELECT outlook_event_id FROM property.room_booking WHERE id=$1`, [rb1.id])));
    r = await api('POST', '/api/me/rooms', { roomId: room.id, startAt: new Date(soon.getTime() + 1800000).toISOString(), endAt: new Date(soon.getTime() + 5400000).toISOString(), subject: 'Clash' }, mai);
    ok('An overlapping booking is refused', r.status === 400 && /already booked/.test(msg(r)));
    const oStart = new Date(soon.getTime() + 4 * 3600000), oEnd = new Date(soon.getTime() + 5 * 3600000);
    roomEvents = [{ id: 'outlook-1', subject: 'Staff consultative committee', start: { dateTime: oStart.toISOString().replace('Z', ''), timeZone: 'UTC' }, end: { dateTime: oEnd.toISOString().replace('Z', ''), timeZone: 'UTC' }, organizer: { emailAddress: { address: 'hr@council.example' } }, isCancelled: false, showAs: 'busy' },
      { id: 'outlook-2', subject: 'Overlaps ours', start: { dateTime: new Date(soon.getTime() + 1800000).toISOString().replace('Z', ''), timeZone: 'UTC' }, end: { dateTime: new Date(soon.getTime() + 2700000).toISOString().replace('Z', ''), timeZone: 'UTC' }, organizer: { emailAddress: { address: 'x@council.example' } }, isCancelled: false, showAs: 'busy' }];
    r = await api('POST', `/api/rooms/${room.id}/sync`, {}, robert);
    ok('A booking made in Outlook appears here when the room is read', r.status < 300 && r.body.added === 1 && r.body.conflicts === 1, msg(r) || JSON.stringify(r.body));
    ok('…as an Outlook booking, and the overlapping one is not taken (no double booking)', Number(await val(`SELECT count(*)::int FROM property.room_booking WHERE venue_id=$1 AND source='outlook' AND status='booked'`, [room.id])) === 1);
    r = await api('GET', '/api/rooms', null, robert);
    ok('The room says it was read from Outlook, and why one was not taken', r.body.some((x) => x.id === room.id && x.lastPulledAt && /overlap/.test(x.lastError || '')));
    r = await api('POST', '/api/me/rooms', { roomId: room.id, startAt: oStart.toISOString(), endAt: oEnd.toISOString(), subject: 'Clash with Outlook' }, mai);
    ok('A booking over the one made in Outlook is refused', r.status === 400);
    roomEvents = roomEvents.filter((e) => e.id !== 'outlook-1');
    r = await api('POST', `/api/rooms/${room.id}/sync`, {}, robert);
    ok('A booking cancelled in Outlook is cancelled here', r.status < 300 && r.body.removed === 1, msg(r));
    r = await api('POST', `/api/me/rooms/${rb1.id}/cancel`, {}, mai);
    ok('Somebody else cannot cancel your booking from My Workspace', r.status === 404);
    r = await api('POST', `/api/rooms/${room.id}/panel-token`, {}, gloria);
    ok('A panel address is made for the room', r.status < 300 && /\/api\/public\/room-panel\/DEMO\//.test(r.body.page), msg(r));
    const panel = r.body;
    await tdb.query(`INSERT INTO property.room_booking (reference, venue_id, booked_by, subject, start_at, end_at) VALUES ('RB-NEXT', $1, $2, 'Next meeting', now() + interval '50 minutes', now() + interval '80 minutes')`, [room.id, MAI]);
    let p = await fetch(BASE + panel.feed).then((x) => x.json());
    ok('The panel shows the room is available until the next booking', /^Available (until \d{1,2}:\d{2} [ap]m|for the rest of the day)$/.test(p.status) && p.available === true && p.next.some((n) => n.subject === 'Next meeting'), p.status);
    ok('…and nothing about who booked it', !JSON.stringify(p).includes('mai') && !JSON.stringify(p).includes('organiser'));
    const html = await fetch(BASE + panel.page).then((x) => x.text());
    ok('The full-screen page is served for any tablet that shows a web page', /<title>Committee Room<\/title>/.test(html) && /panel\.js/.test(html));
    const js = await fetch(BASE + '/api/public/room-panel/panel.js');
    ok('…with its script from the same site', js.status === 200 && /javascript/.test(js.headers.get('content-type') || ''));
    ok('A wrong token answers nothing', (await fetch(BASE + `/api/public/room-panel/DEMO/${'x'.repeat(32)}`)).status === 404);
    await tdb.query(`INSERT INTO property.room_booking (reference, venue_id, booked_by, subject, start_at, end_at) VALUES ('RB-NOW', $1, $2, 'Starting now', now() - interval '5 minutes', now() + interval '40 minutes')`, [room.id, MAI]);
    p = await fetch(BASE + panel.feed).then((x) => x.json());
    ok('A booking under way shows the room in use, with check-in offered', /^In use until/.test(p.status) && p.checkIn && p.checkIn.subject === 'Starting now', JSON.stringify(p));
    const ci = await fetch(BASE + panel.feed + '/check-in', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookingId: p.checkIn.id }) }).then((x) => x.json());
    ok('Check-in from the panel', ci.current?.checkedIn === true, JSON.stringify(ci));
    await tdb.query(`INSERT INTO property.room_booking (reference, venue_id, booked_by, subject, start_at, end_at) VALUES ('RB-NOSHOW', $1, $2, 'Nobody came', now() - interval '20 minutes', now() - interval '6 minutes')`, [room.id, MAI]).catch(() => undefined);
    await tdb.query(`UPDATE property.room_booking SET start_at = now() - interval '200 minutes', end_at = now() - interval '190 minutes' WHERE reference='RB-NOSHOW'`).catch(() => undefined);
    await tdb.query(`INSERT INTO property.room_booking (reference, venue_id, booked_by, subject, start_at, end_at) VALUES ('RB-LATE', $1, $2, 'Late start', now() + interval '2 hours' - interval '16 minutes', now() + interval '3 hours')`, [room.id, MAI]);
    await tdb.query(`UPDATE property.room_booking SET start_at = now() - interval '16 minutes' WHERE reference='RB-LATE'`).catch((e) => console.log('   (fixture)', e.message));
    r = await api('POST', '/api/rooms/release-no-shows', {}, robert);
    ok('A booking nobody checked in to is released after fifteen minutes', r.status < 300 && r.body.released >= 1 && (await val(`SELECT status FROM property.room_booking WHERE reference='RB-NOSHOW'`)) === 'released', msg(r));
    ok('…and the person who booked it is told', Number(await val(`SELECT count(*)::int FROM property.staff_notification WHERE user_id=$1 AND link_kind='room_booking'`, [MAI])) >= 1);
    r = await api('GET', '/api/rooms/occupancy', null, robert);
    ok('Occupancy shows booked against checked in', r.status === 200 && r.body.some((o) => o.id === room.id && o.booked >= 2 && o.checkedIn >= 1 && o.released >= 1), JSON.stringify(r.body));
    r = await api('GET', `/api/rooms/bookings?roomId=${room.id}`, null, robert);
    ok('Venue staff see every booking of the room', r.status === 200 && r.body.some((b) => b.source === 'outlook') && r.body.some((b) => b.reference === rb1.reference));
    r = await api('POST', `/api/rooms/bookings/${rb1.id}/cancel`, { reason: 'Room needed for council' }, robert);
    ok('Venue staff cancel a booking, and Outlook follows', r.status < 300 && r.body.status === 'cancelled' && msSeen.some((x) => x.method === 'DELETE' && /committee\.room@council\.example\/events\//.test(x.url)), msg(r));
    r = await api('GET', '/api/me/rooms', null, nadia);
    ok('My Workspace lists the person\'s own bookings', r.status === 200 && r.body.some((b) => b.id === rb1.id));
    r = await api('POST', `/api/me/rooms/${rb1.id}/check-in`, {}, nadia);
    ok('A cancelled booking cannot be checked in to', r.status === 400);

    /* ---- 5. LIBRARIES -------------------------------------------------- */
    section('5. Libraries');
    const memberCat = await val(`INSERT INTO property.venue_fee_category (code, name, hourly_rate, sort_order) VALUES ('LIBMEM','Library member',10,90) RETURNING id`);
    const guestCat = await val(`INSERT INTO property.venue_fee_category (code, name, hourly_rate, sort_order) VALUES ('LIBGST','Library guest',30,91) RETURNING id`);
    const LIBV = await val(`SELECT id FROM property.venue WHERE code='VEN_MEMORIAL_SUPPER'`);
    await tdb.query(`DELETE FROM property.venue_hours WHERE venue_id=$1`, [LIBV]);
    for (let d = 0; d < 7; d++) await tdb.query(`INSERT INTO property.venue_hours (venue_id, day_of_week, open_time, close_time, is_closed) VALUES ($1,$2,'06:00','22:00',false)`, [LIBV, d]);
    await tdb.query(`UPDATE property.venue SET requires_approval=false, min_notice_days=0, hourly_rate=20 WHERE id=$1`, [LIBV]);
    r = await api('POST', '/api/libraries/check', { memberNumber: 'M1001' }, robert);
    ok('With the connection off, a number is not checked and the guest rate applies', r.status < 300 && r.body.checked === false && r.body.rate === 'guest', msg(r));
    r = await api('POST', '/api/libraries/settings', { enabled: true }, gloria);
    ok('The connection cannot be switched on without the SIP2 host and port', r.status === 400);
    r = await api('POST', '/api/libraries/settings', { enabled: true, protocol: 'sip2', vendor: 'Spydus', sipHost: '127.0.0.1', sipPort: SIP_PORT, sipInstitution: 'LIB', sipLoginUser: 'lgerp', secret: 'sip-pass-43', memberFeeCategoryId: memberCat, guestFeeCategoryId: guestCat }, gloria);
    ok('The library system is connected by SIP2 with member and guest rates', r.status < 300 && r.body.enabled && r.body.memberFeeCategory === 'Library member' && /SIP2/.test(r.body.mode), msg(r));
    r = await api('POST', '/api/libraries/venues', { venueIds: [LIBV] }, gloria);
    ok('A venue is marked as a library venue', r.status < 300 && r.body.some((v) => v.id === LIBV && v.libraryRates));
    r = await api('POST', '/api/libraries/check', { memberNumber: 'M1001' }, robert);
    ok('A current member is confirmed over SIP2 and the member rate applies', r.status < 300 && r.body.valid === true && r.body.rate === 'member' && r.body.feeCategoryId === memberCat, msg(r) || JSON.stringify(r.body));
    ok('…the SIP2 sign in and patron status were sent, with checksums', sipSeen.some((l) => /^9300CNlgerp\|COsip-pass-43\|/.test(l)) && sipSeen.some((l) => /^23001.*AOLIB\|AAM1001\|.*AY\dAZ[0-9A-F]{4}$/.test(l)));
    r = await api('POST', '/api/libraries/check', { memberNumber: 'M9999' }, robert);
    ok('An unknown number is offered the guest rate', r.body.valid === false && r.body.rate === 'guest' && /guest rate/.test(r.body.message));
    r = await api('POST', '/api/libraries/check', { memberNumber: 'M2002' }, robert);
    ok('A blocked membership is not current', r.body.valid === false && /blocked/.test(r.body.message), r.body.message);
    ok('Only the last four characters of a number are kept', (await tdb.query(`SELECT member_mask FROM property.library_check`)).rows.every((x) => /^\*{4}.{0,4}$/.test(x.member_mask)) && !(await val(`SELECT count(*)::int FROM property.library_check WHERE member_mask LIKE '%M1001%'`)));
    const lt = new Date(Date.now() + 5 * 86400000); lt.setUTCHours(0, 0, 0, 0);
    const libBook = (tok, extra) => api('POST', '/api/portal/venue-bookings', { venueId: LIBV, startAt: lt.toISOString(), endAt: new Date(lt.getTime() + 3600000).toISOString(), eventName: 'Book club', purpose: 'Book club', attendees: 8, ...extra }, tok);
    r = await api('GET', `/api/portal/venues/${LIBV}`, null, rA);
    ok('The app is told the venue is a library venue', r.status === 200 && r.body.libraryRates === true, msg(r));
    r = await libBook(rA, { libraryMemberNumber: 'M1001' });
    ok('A resident with a current member number books at the member rate', r.status < 300 && r.body.booked?.length === 1, msg(r));
    const mb = (await tdb.query(`SELECT fee_category_id, library_rate, library_member_mask FROM property.venue_booking WHERE id=$1`, [r.body.booked?.[0]?.id])).rows[0] || {};
    ok('…the booking carries the member fee category and the masked number', mb.fee_category_id === memberCat && mb.library_rate === 'member' && mb.library_member_mask === '****1001', JSON.stringify(mb));
    lt.setUTCHours(2); r = await libBook(rB, { libraryMemberNumber: 'M9999' });
    ok('An invalid number is refused, and offered the guest booking', r.status === 400 && /guest/.test(msg(r)), msg(r));
    r = await libBook(rB, { libraryMemberNumber: 'M9999', libraryGuest: true });
    ok('…which the resident takes, at the guest rate', r.status < 300 && (await val(`SELECT fee_category_id FROM property.venue_booking WHERE id=$1`, [r.body.booked?.[0]?.id])) === guestCat, msg(r));
    r = await api('POST', '/api/libraries/settings', { protocol: 'rest', restBaseUrl: LIB, secret: 'lib-key-43' }, gloria);
    ok('The connection can be a REST lookup instead', r.status < 300 && r.body.protocol === 'rest', msg(r));
    r = await api('POST', '/api/libraries/check', { memberNumber: 'R3003' }, robert);
    ok('A current member by REST', r.body.valid === true && r.body.engine === 'rest', JSON.stringify(r.body));
    r = await api('POST', '/api/libraries/check', { memberNumber: 'R4004' }, robert);
    ok('An expired membership by REST is not current', r.body.valid === false && /expired/.test(r.body.message));
    r = await api('POST', '/api/libraries/items', { name: 'Laptop', kind: 'laptop', quantity: 1, loanDays: 7, holdDays: 3, membersOnly: true }, gloria);
    ok('A loanable item is set up', r.status < 300 && r.body.quantity === 1, msg(r));
    const item = r.body;
    r = await api('POST', '/api/portal/library/loans', { itemId: item.id }, rA);
    ok('A members-only item asks for the member number', r.status === 400 && /member number/.test(msg(r)));
    r = await api('POST', '/api/portal/library/loans', { itemId: item.id, memberNumber: 'R3003' }, rA);
    ok('A member asks for the laptop and it is held for collection', r.status < 300 && r.body.status === 'reserved' && !!r.body.reservedUntil, msg(r));
    const l1 = r.body;
    r = await api('POST', '/api/portal/library/loans', { itemId: item.id, memberNumber: 'R3003' }, rB);
    ok('The next member joins the waitlist, number 1', r.status < 300 && r.body.status === 'waitlisted' && r.body.position === 1, JSON.stringify(r.body));
    const l2 = r.body;
    r = await api('POST', '/api/portal/library/loans', { itemId: item.id, memberNumber: 'R3003' }, rB);
    ok('…once only', r.status === 400);
    r = await api('POST', `/api/libraries/loans/${l2.id}/issue`, {}, robert);
    ok('A waitlisted request cannot be handed over', r.status === 400);
    r = await api('POST', `/api/libraries/loans/${l1.id}/issue`, {}, robert);
    ok('Staff hand over the laptop, due back in seven days', r.status < 300 && r.body.status === 'out' && !!r.body.dueOn, msg(r));
    r = await api('POST', `/api/libraries/loans/${l1.id}/return`, {}, robert);
    ok('When it comes back, the next in line is offered it', r.status < 300 && r.body.offeredTo.includes(l2.reference), msg(r));
    r = await api('GET', '/api/portal/library', null, rB);
    ok('…and sees it ready to collect in the app', r.status === 200 && r.body.loans.some((l) => l.id === l2.id && l.status === 'reserved'), msg(r));
    r = await api('POST', `/api/portal/library/loans/${l2.id}/cancel`, {}, rA);
    ok('Nobody else can cancel another person\'s loan', r.status === 404);
    r = await api('GET', '/api/portal/library', null, rA);
    ok('A resident sees only their own loans', !r.body.loans.some((l) => l.id === l2.id));
    r = await api('POST', `/api/portal/library/loans/${l2.id}/cancel`, {}, rB);
    ok('The resident cancels their own request', r.status < 300);
    r = await api('POST', '/api/libraries/loans', { itemId: item.id, customerId: custs[3], memberNumber: 'R3003' }, robert);
    ok('Staff ask for an item for a resident at the desk', r.status < 300 && ['reserved', 'waitlisted'].includes(r.body.status), msg(r));
    r = await api('POST', `/api/libraries/loans/${r.body.id}/cancel`, {}, robert);
    ok('…and cancel it', r.status < 300 && r.body.cancelled === true, msg(r));
    r = await api('GET', '/api/libraries/loans', null, robert);
    ok('Staff see every loan', r.status === 200 && r.body.length >= 2);
    r = await api('GET', '/api/libraries/checks', null, robert);
    ok('…and the recent member checks, masked', r.status === 200 && r.body.every((c) => /^\*{4}/.test(c.memberMask)));
    r = await api('GET', '/api/libraries/items', null, robert);
    ok('Items list how many are out and waiting', r.status === 200 && r.body.some((i) => i.id === item.id));
    r = await api('POST', '/api/portal/library/check', { memberNumber: 'R3003' }, rC);
    ok('A resident checks their own membership in the app', r.status < 300 && r.body.valid === true && r.body.memberMask === '****3003', msg(r));
    r = await api('GET', '/api/libraries/settings', null, robert);
    ok('The settings never show the secret', r.status === 200 && r.body.secretSet === true && !JSON.stringify(r.body).includes('lib-key-43'));
  } catch (e) {
    ok('The bookings check ran to the end', false, String(e && e.stack || e));
  } finally {
    await cleanup(admin);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
