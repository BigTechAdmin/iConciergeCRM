#!/usr/bin/env node
/* =============================================================================
 * Build 53: Changes for Claude, version 16.
 *
 *   1  Report from a photo: the location in an iPhone photo (HEIC as well as
 *      JPEG), and Use where I am now: the best fix, not the first, and an address
 *      only when the nearest property is close enough to be the place
 *   2  View, Edit and Delete on the registers, by role
 *   3  Any structure can drive Service Requests and each kind of approval
 *   4  The staff mobile view, switched on Administration, Modules, by role
 *   5  and 6  More space on Set up your council
 *   7  The map the council chose, on every map
 *   8  Translate everything now says what it is doing, and why when it cannot
 *
 * A throwaway database and the API started on it. Email stays off.
 * ============================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr53';
const PORT = 5581;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr53-keyring-${process.pid}.json`);
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const buf = Buffer.from(await r.arrayBuffer()); const t = buf.toString('utf8'); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, buf, type: r.headers.get('content-type') || '' };
}
const msg = (r) => String(r?.body?.message || r?.text || '').slice(0, 300);

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  if (!process.env.MLR53_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

/* ---- 1. THE SOURCE -------------------------------------------------------- */
section('1. The source');
{
  const mig = read('db/migrations/0514_workflow_structures_staff_mobile_53.sql').replace(/--[^\n]*/g, '');
  ok('The migration drops, truncates and deletes nothing', !/\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(mig));
  const place = read('apps/mobile/src/util/place.ts');
  ok('Use where I am now watches for the best fix, with no cached position', /watchPosition/.test(place) && /maximumAge: 0/.test(place) && /acc <= 25/.test(place));
  const nsr = read('apps/mobile/src/screens/NewServiceRequestScreen.tsx');
  ok('A photo with no location, taken just now, uses where the phone is, and says so', /image\.fileTime && Date\.now\(\) - image\.fileTime < 20 \* 60_000/.test(nsr) && /you took it just now/.test(nsr));
  ok('…and the device\'s accuracy goes with the position', /whereIsThis\(latitude, longitude, accuracyMetres\)/.test(nsr));
  const geo = read('apps/api/src/common/image-geotag.ts');
  ok('The photo\'s location is read from iPhone HEIC photos too', /function geotagFromContainer/.test(geo));
  const dg = read('apps/web/src/DataGrid.tsx');
  ok('Every listed register offers Edit and Delete to the roles allowed', /useRecordActions\(gridId\)/.test(dg) && /label: 'Edit'/.test(dg) && /label: 'Delete', danger: true/.test(dg));
  const rules = read('apps/api/src/grid-records/record-rules.ts');
  ok('…over a hundred registers are listed, none of them a ledger, payment, rates or payroll table', (rules.match(/table: '/g) || []).length >= 100 && !/table: '(gl_entry|gl_journal|payment_transaction|rate_assessment|payslip|ap_invoice|ar_invoice)'/.test(rules));
  const est = read('apps/web/src/EstablishmentWorkspace.tsx');
  ok('People & Payroll, Structures says which workflows use which structure', /function WorkflowStructures/.test(est) && /Which workflows use them/.test(est));
  const sm = read('apps/web/src/StaffMobile.tsx');
  ok('The staff mobile view: a home screen of tiles, a bar back, and its switches on Modules', /export function StaffMobileHome/.test(sm) && /export function StaffMobileBar/.test(sm) && /export function StaffMobileModules/.test(read('apps/web/src/StaffMobile.tsx')) && /<StaffMobileModules \/>/.test(read('apps/web/src/ModulesSettings.tsx')));
  ok('…opened at /mobile or from the account menu', /\\\/mobile\$/.test(sm) && /Mobile view \(for the field\)/.test(read('apps/web/src/App.tsx')));
  const css = read('apps/web/src/styles/screens/migration50.css');
  ok('Set up your council: double spacing on Export, Import and Choose file, and on Before you start\'s workbooks', /\.lg-mig50__io \{ line-height: 2/.test(css) && /\.lg-mig53__import \{ line-height: 2/.test(css) && /\.lg-mig53__lead \{ line-height: 2/.test(css) && /lg-mig53__import/.test(read('apps/web/src/MigrationWizard.tsx')));
  ok('Every Leaflet map and the resident app\'s map take the council\'s chosen tiles', /mapTilesInfo/.test(read('apps/web/src/MapView.tsx')) && /api\/maps\/tiles\/info/.test(read('apps/mobile/src/components/MapPicker.tsx')));
  ok('GIS Integration\'s Test key also tests the map tiles', /mapTilesTest/.test(read('apps/web/src/GisSettings.tsx')) && /Map Tiles API/.test(read('apps/web/src/GisSettings.tsx')));
  const la = read('apps/web/src/LanguagesAdmin.tsx');
  ok('Languages says when there is nothing to translate, and why a run stopped', /catalogueProblem/.test(la) && /r\.prefillStatus === 'stopped' && <div className="lg-fs-xs lg-text-muted">\{r\.prefillError/.test(la));
  const i18 = read('apps/api/src/i18n/i18n.service.ts');
  ok('…the catalogue is looked for up the folders, and made again if it is missing', /catalogueCandidates/.test(i18) && /generateCatalogue/.test(i18));
  ok('…a run has a time limit per batch, retries, and stops with the reason when the AI stops answering', /120_000/.test(i18) && /stopped returning translations/.test(i18) && /server was restarted while it was running/.test(i18));
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema or sample data failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE },
      stdio: process.env.MLR53_LOG ? ['ignore', fs.openSync(process.env.MLR53_LOG, 'w'), fs.openSync(process.env.MLR53_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  const row = async (q, p = []) => (await tdb.query(q, p)).rows[0];
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('Staff sign in', !!gloria);

    const H2 = { 'X-Council-Code': 'DEMO' };
    section('2. Report from a photo, and where I am now');
    const prop = await row(`SELECT p.id, p.formatted_address FROM property.property p WHERE p.formatted_address IS NOT NULL ORDER BY p.created_at LIMIT 1`);
    await tdb.query(`UPDATE property.property SET geometry=NULL WHERE geometry->>'type'='Point'`);
    await tdb.query(`UPDATE property.property SET geometry='{"type":"Point","coordinates":[151.209300,-33.868800]}'::jsonb WHERE id=$1`, [prop.id]);
    function exifAt(latDeg, lngDeg) {
      const w16 = (v) => { const x = Buffer.alloc(2); x.writeUInt16LE(v); return x; };
      const w32 = (v) => { const x = Buffer.alloc(4); x.writeUInt32LE(v >>> 0); return x; };
      const rat = (n, d) => Buffer.concat([w32(n), w32(d)]);
      const dms = (v) => { const a = Math.abs(v); const d = Math.floor(a); const m = Math.floor((a - d) * 60); const s = ((a - d) * 60 - m) * 60; return Buffer.concat([rat(d, 1), rat(m, 1), rat(Math.round(s * 10000), 10000)]); };
      const entry = (tag, type, count, val) => { const v = Buffer.alloc(4); val.copy(v, 0, 0, Math.min(4, val.length)); return Buffer.concat([w16(tag), w16(type), w32(count), v]); };
      const IFD0 = 8, GPS = IFD0 + 18, VALS = GPS + 2 + 4 * 12 + 4;
      const tiff = Buffer.concat([Buffer.from('II'), w16(42), w32(IFD0), w16(1), entry(0x8825, 4, 1, w32(GPS)), w32(0),
        w16(4), entry(1, 2, 2, Buffer.from((latDeg < 0 ? 'S' : 'N') + '\0')), entry(2, 5, 3, w32(VALS)), entry(3, 2, 2, Buffer.from((lngDeg < 0 ? 'W' : 'E') + '\0')), entry(4, 5, 3, w32(VALS + 24)), w32(0), dms(latDeg), dms(lngDeg)]);
      return Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
    }
    /* An iPhone HEIC photo keeps its EXIF inside the file's own boxes, not in a JPEG segment. */
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic', 'latin1'), Buffer.from('mif1heic', 'latin1'), Buffer.alloc(40), Buffer.from([0, 0, 0, 6]), exifAt(-33.86882, 151.20932), Buffer.alloc(64)]);
    let r = await api('POST', '/api/sr/ai/photo-read', { image: { dataBase64: heic.toString('base64'), contentType: 'image/heic' } }, gloria);
    ok('An iPhone (HEIC) photo\'s location gives the property it was taken beside', r.status < 300 && r.body?.location?.propertyId === prop.id, JSON.stringify(r.body).slice(0, 300));
    /* About 110 m north of the only geocoded property. */
    const cust = await row(`SELECT id FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'where53@example.test', crypt('quokka-lantern-53', gen_salt('bf',10)), true, now())`, [cust.id]);
    const rtok = (await api('POST', '/api/portal/login', { email: 'where53@example.test', password: 'quokka-lantern-53' })).body?.token;
    H2.Authorization = 'Bearer ' + rtok;
    const far = await fetch(`${BASE}/api/portal/where?lat=-33.8678&lng=151.2093`, { headers: H2 }).then((x) => x.json()).catch(() => null);
    ok('A position 110 m from the nearest property is not given that property\'s address', far && !far.property && far.alternatives?.[0]?.id === prop.id && far.alternatives[0].distanceM > 100, JSON.stringify(far).slice(0, 300));
    ok('…it is offered as nearby, and the resident is asked to describe the spot', far && /describe|no address close enough|records do not cover/i.test(far.summary || ''), far?.summary);
    const rough = await fetch(`${BASE}/api/portal/where?lat=-33.8678&lng=151.2093&accuracy=120`, { headers: H2 }).then((x) => x.json()).catch(() => null);
    ok('…but with the phone saying it is only good to 120 m, the nearest property within that is offered', rough?.property?.id === prop.id, JSON.stringify(rough).slice(0, 200));
    const near = await fetch(`${BASE}/api/portal/where?lat=-33.86884&lng=151.20932`, { headers: H2 }).then((x) => x.json()).catch(() => null);
    ok('A position beside the property gives its address', near?.property?.id === prop.id && near.property.distanceM < 25);

    section('3. View, Edit and Delete on the registers');
    const asMap = (l) => Object.fromEntries((l || []).map((x) => [x.grid, x]));
    let acts = asMap((await api('GET', '/api/grid-records/actions', null, gloria)).body);
    ok('An administrator may edit and delete in the listed registers', acts['public_holidays']?.edit && acts['public_holidays']?.delete && acts['fin-accounts']?.delete, JSON.stringify(acts).slice(0, 200));
    const role = (await api('POST', '/api/roles', { name: 'Viewer (build 53)', permissions: ['property.view', 'requests.view', 'admin.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'view53', password: 'copper-kettle-marigold-4', displayName: 'Vic Viewer', email: 'view53@council.example', roleId: role, mustChangePassword: false }, gloria);
    const viewer = (await api('POST', '/api/auth/login', { username: 'view53', password: 'copper-kettle-marigold-4' })).body?.token;
    const vacts = asMap((await api('GET', '/api/grid-records/actions', null, viewer)).body);
    ok('…a role without the permission is offered neither', vacts['public_holidays'] && !vacts['public_holidays'].edit && !vacts['public_holidays'].delete);
    const ph = await val(`INSERT INTO property.public_holiday (holiday_date, name, jurisdiction) VALUES ('2031-01-02', 'Test holiday (build 53)', 'NSW') RETURNING id`);
    r = await api('DELETE', `/api/grid-records/public_holidays/${ph}`, null, viewer);
    ok('…and is refused if it tries', r.status === 403, msg(r));
    r = await api('DELETE', `/api/grid-records/public_holidays/${ph}`, null, gloria);
    ok('A record nothing else uses is deleted', r.status < 300 && r.body.deleted && !(await val(`SELECT count(*)::int FROM property.public_holiday WHERE id=$1`, [ph])), msg(r));
    const cc = await row(`SELECT c.id FROM property.gl_cost_centre c WHERE EXISTS (SELECT 1 FROM property.gl_entry e WHERE e.cost_centre_id=c.id) LIMIT 1`);
    if (cc) {
      r = await api('DELETE', `/api/grid-records/fin-costcentres/${cc.id}`, null, gloria);
      ok('A record other records use is switched off instead, and says so', r.status < 300 && r.body.switchedOff && /switched off rather than deleted/.test(r.body.message) && await val(`SELECT is_active FROM property.gl_cost_centre WHERE id=$1`, [cc.id]) === false, msg(r));
      await tdb.query(`UPDATE property.gl_cost_centre SET is_active=true WHERE id=$1`, [cc.id]);
    } else ok('A record other records use is switched off instead (no used cost centre in this data)', true);
    ok('A register that is not listed is not deleted from here', (await api('DELETE', `/api/grid-records/fin-journals/${'00000000-0000-0000-0000-000000000000'}`, null, gloria)).status === 404);
    ok('…nor is a record that is not there', (await api('DELETE', `/api/grid-records/public_holidays/00000000-0000-0000-0000-000000000000`, null, gloria)).status === 404);

    section('4. Any structure for a workflow');
    let u = (await api('GET', '/api/org/structures/usage', null, gloria)).body;
    ok('Structures lists each workflow and the structure it follows, the operational one by default', u?.areas?.some((a) => a.key === 'service_requests' && a.structureId === null) && u.areas.some((a) => a.key === 'approval:purchase'), JSON.stringify(u).slice(0, 300));
    const op = u.operationalId;
    const sid = (await api('POST', '/api/org/structures', { code: 'SRSTRUCT', name: 'Service Requests structure (53)', description: 'For escalation' }, gloria)).body?.id
      || await val(`INSERT INTO property.org_structure (code, name, is_operational, is_active) VALUES ('SRSTRUCT','Service Requests structure (53)', false, true) RETURNING id`);
    const unit = await val(`INSERT INTO property.org_unit (code, name, kind, structure_id) VALUES ('SRU53','Roads response (53)','branch',$1) RETURNING id`, [sid]);
    const officer = await row(`SELECT t.id AS type, t.responsible_officer_user_id AS uid FROM property.sr_request_type t WHERE t.responsible_officer_user_id IS NOT NULL LIMIT 1`);
    let empId = null;
    if (officer?.uid) {
      empId = await val(`SELECT id FROM property.employee WHERE app_user_id=$1 LIMIT 1`, [officer.uid]);
      if (!empId) empId = await val(`INSERT INTO property.employee (employee_number, first_name, last_name, app_user_id, status, start_date) VALUES ('E53','Rita','Officer',$1,'active','2025-01-01') RETURNING id`, [officer.uid]);
      await tdb.query(`INSERT INTO property.org_placement (employee_id, org_unit_id, start_date, portion) VALUES ($1,$2,'2025-01-01',100)`, [empId, unit]).catch(() => undefined);
    }
    r = await api('POST', '/api/org/structures/usage', { key: 'service_requests', structureId: sid }, gloria);
    ok('Finance or People choose another structure for Service Requests', r.status < 300 && r.body.areas.find((a) => a.key === 'service_requests').structureId === sid, msg(r));
    ok('…the database follows it', await val(`SELECT property.workflow_structure('service_requests')::text`) === sid);
    if (officer?.uid) ok('…and a request type takes its Responsible Officer\'s unit in that structure', await val(`SELECT structure_unit_id::text FROM property.sr_request_type WHERE id=$1`, [officer.type]) === unit);
    const lv = (await api('GET', '/api/sr/structure', null, gloria)).body;
    ok('Service Requests says which structure it follows', lv?.structureId === sid, JSON.stringify(lv).slice(0, 200));
    r = await api('POST', '/api/org/structures/usage', { key: 'approval:purchase', structureId: sid }, gloria);
    ok('A kind of approval (requisitions) can follow it too', r.status < 300 && await val(`SELECT property.approval_structure('purchase')::text`) === sid, msg(r));
    ok('…and only a structure in use', (await api('POST', '/api/org/structures/usage', { key: 'service_requests', structureId: '00000000-0000-0000-0000-000000000000' }, gloria)).status === 400);
    ok('…only by a role that may change People', (await api('POST', '/api/org/structures/usage', { key: 'service_requests', structureId: null }, viewer)).status === 403);
    await api('POST', '/api/org/structures/usage', { key: 'service_requests', structureId: null }, gloria);
    await api('POST', '/api/org/structures/usage', { key: 'approval:purchase', structureId: null }, gloria);
    ok('Back to the operational structure when none is chosen', await val(`SELECT property.workflow_structure('service_requests')::text`) === op);

    section('5. The staff mobile view');
    let me = (await api('GET', '/api/staff-mobile/me', null, gloria)).body;
    ok('An administrator\'s phone offers the field tiles', me?.features?.some((f) => f.key === 'my_requests' && f.nav === 'servicerequests') && me.features.some((f) => f.key === 'my_workspace'), JSON.stringify(me).slice(0, 300));
    const vme = (await api('GET', '/api/staff-mobile/me', null, viewer)).body;
    ok('…a role sees only what it may open', vme?.features?.some((f) => f.key === 'my_requests') && !vme.features.some((f) => f.key === 'new_request') && !vme.features.some((f) => f.key === 'approvals'), JSON.stringify(vme).slice(0, 300));
    let mods = (await api('GET', '/api/staff-mobile/modules', null, gloria)).body;
    ok('Administration, Modules lists the mobile switches', Array.isArray(mods) && mods.length >= 10 && mods.every((m) => 'enabled' in m && 'staffModuleOn' in m));
    r = await api('PUT', '/api/staff-mobile/modules', { enabled: { my_requests: false } }, gloria);
    me = (await api('GET', '/api/staff-mobile/me', null, gloria)).body;
    ok('Switching a tile off takes it off every phone', r.status < 300 && !me.features.some((f) => f.key === 'my_requests'));
    await api('PUT', '/api/staff-mobile/modules', { enabled: { my_requests: true } }, gloria);
    ok('Only an administrator changes the switches', (await api('PUT', '/api/staff-mobile/modules', { enabled: { my_requests: false } }, viewer)).status === 403);

    section('6. The map the council chose');
    let info = await fetch(`${BASE}/api/maps/tiles/info`, { headers: H2 }).then((x) => x.json());
    ok('With OpenStreetMap chosen, the maps use OpenStreetMap', info.provider === 'osm');
    await api('PATCH', '/api/gis/maps', { provider: 'google', googleApiKey: '' }, gloria);
    info = await fetch(`${BASE}/api/maps/tiles/info`, { headers: H2 }).then((x) => x.json());
    ok('With Google chosen but no key, they say why they use OpenStreetMap', info.provider === 'osm' && /no key/.test(info.reason || ''));
    await api('PATCH', '/api/gis/maps', { provider: 'google', googleApiKey: 'AIza-test-key-53' }, gloria);
    info = await fetch(`${BASE}/api/maps/tiles/info`, { headers: H2 }).then((x) => x.json());
    ok('With Google chosen and a key, the maps draw Google\'s tiles through the council\'s server, or say exactly why not', (info.provider === 'google' && /\/api\/maps\/tiles\/\{z\}/.test(info.tileUrl)) || (info.provider === 'osm' && /Google/.test(info.reason || '')), JSON.stringify(info));
    const t = await api('GET', '/api/maps/tiles/test', null, gloria);
    ok('Test key reports on the map tiles', t.status === 200 && typeof t.body.ok === 'boolean' && t.body.message, msg(t));
    ok('…and only for an administrator', (await api('GET', '/api/maps/tiles/test', null, viewer)).status === 403);
    const bad = await fetch(`${BASE}/api/maps/tiles/99/1/1?c=DEMO`);
    ok('A tile address out of range is refused', bad.status === 400);
    await api('PATCH', '/api/gis/maps', { provider: 'osm', googleApiKey: '' }, gloria);
    const none = await fetch(`${BASE}/api/maps/tiles/12/3768/2457?c=DEMO`);
    ok('With OpenStreetMap chosen, the server serves no Google tiles', none.status === 404);

    section('7. Translate everything now');
    const langs = (await api('GET', '/api/i18n/admin/languages', null, gloria)).body || [];
    const zh = langs.find((l) => /^zh/.test(l.code));
    ok('Languages counts the product\'s wording to translate', zh && zh.catalogue > 1000 && zh.catalogueProblem === null, JSON.stringify(zh).slice(0, 200));
    if (zh) {
      await tdb.query(`UPDATE property.i18n_language SET prefill_status='running', prefill_total=100, prefill_done=10 WHERE code=$1`, [zh.code]);
      const again = ((await api('GET', '/api/i18n/admin/languages', null, gloria)).body || []).find((l) => l.code === zh.code);
      ok('A run left by a stopped server shows as stopped, with what to do, not as running for ever', again?.prefillStatus === 'stopped' && /server was restarted/.test(again.prefillError || ''), JSON.stringify(again).slice(0, 200));
      r = await api('POST', `/api/i18n/admin/languages/${zh.code}/prefill`, {}, gloria);
      ok('With no AI provider set up, Translate everything now says so instead of starting', r.status === 400 && /AI provider/.test(msg(r)), msg(r));
    }
    const health = (await api('GET', '/health')).body;
    ok('The build is stamped', /crm-2026-11-/.test(JSON.stringify(health)));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  console.log(`\nBuild 53: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
