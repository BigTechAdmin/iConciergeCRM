/* =============================================================================
 * LGERP build 36: Changes for Claude version 6.
 *
 *   1. Collection zones defined by the council (Waste Bookings, Setup and
 *      Maintenance), chosen on the property form, each bin's day and frequency,
 *      and the scheduled kerbside clean-up dates (Annual Parameters limit),
 *      which the resident sees for their own property only.
 *   2. Bulk update of property data by ticked rows, map area, suburb, or street
 *      (whole, number range, side): classification, planning attributes,
 *      collection zone, clean-up dates, resident parking area, ward.
 *   3. One resident parking area list: the parking module's own areas, and an
 *      area set on a property is honoured for permits.
 * ===========================================================================*/

const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr36-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr36test';
const PORT = 4448;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const API = path.join(ROOT, 'apps', 'api', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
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
const ymd = (d) => d.toISOString().slice(0, 10);
function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; } else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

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
  console.log('LGERP 36 self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false' },
      stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const all = async (q, p = []) => (await tdb.query(q, p)).rows;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    async function staffWith(username, perms) {
      const role = (await one(`INSERT INTO platform.app_role (code, name, permissions) VALUES ($1::text,$1::text,$2) ON CONFLICT (code) DO UPDATE SET permissions=EXCLUDED.permissions RETURNING id`, ['role_' + username, perms])).id;
      await tdb.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
                       VALUES ($1::text, $1::text || '@council.example', initcap($1::text), crypt('Test-pass-2026!', gen_salt('bf', 8)), $2, true, false)
                       ON CONFLICT (username) DO UPDATE SET role_id=EXCLUDED.role_id`, [username, role]);
      return { token: await login(username, 'Test-pass-2026!'), id: (await one(`SELECT id FROM platform.app_user WHERE username=$1`, [username])).id };
    }


    const viewer = await staffWith('mlr36prop', ['property.view', 'property.edit']);
    const wasteEd = await staffWith('mlr36waste', ['property.view', 'property.edit', 'waste.view', 'waste.edit']);
    const yr = new Date().getFullYear();

    /* ===================================================================== */
    section('1. Collection zones, the property form, each bin\'s day, clean-up dates');
    const fld = await all(`SELECT f.code, f.is_visible FROM meta.field_definition f JOIN meta.entity_definition e ON e.id=f.entity_id WHERE e.code='property' AND f.code IN ('collection_zone','bin_collection_day','resident_parking_area')`);
    ok('The old free-text Collection Zone and Bin Collection Day are no longer on the property form', fld.filter((f) => f.code !== 'resident_parking_area').every((f) => f.is_visible === false) && fld.length === 3);
    ok('…and Resident Parking Area still is', fld.find((f) => f.code === 'resident_parking_area')?.is_visible === true);
    const opts = (await G('/api/property-collection-options', viewer.token)).body;
    ok('The property form offers the council\'s collection zones and services', opts?.zones?.length > 0 && opts?.services?.length > 0, JSON.stringify(opts && { z: opts.zones.length, s: opts.services.length }));
    ok('…and the clean-ups allowed this year (four when the year is not set up)', opts?.cleanupsPerYear?.[yr] >= 1);
    const zone = opts.zones[0];
    const svc = (await one(`SELECT st.id FROM property.waste_service_type st WHERE st.is_active AND EXISTS (SELECT 1 FROM property.waste_service_bin b WHERE b.service_type_id=st.id AND b.frequency_weeks=2) ORDER BY st.sort_order LIMIT 1`)) || { id: opts.services[0].id };
    const props = await all(`SELECT p.id, p.street_id, p.house_number_from FROM property.property p WHERE p.status='active' AND p.street_id IS NOT NULL ORDER BY p.created_at LIMIT 6`);
    const pA = props[0].id;
    const dates = [`${yr + 1}-02-23`, `${yr + 1}-08-03`, `${yr + 1}-10-26`];
    const sv = await P(`/api/properties/${pA}/collection`, { zoneId: zone.id, serviceTypeId: svc.id, cleanupDates: dates }, viewer.token);
    ok('A property officer sets the property\'s collection zone, service and clean-up dates', sv.status === 200, msgOf(sv));
    const pc = (await G(`/api/properties/${pA}/collection`, viewer.token)).body?.current;
    ok('…each bin shows its day, how often and its next collection', pc?.schedule?.length > 0 && pc.schedule.every((b) => b.weekdayName && b.frequency && b.next), JSON.stringify(pc?.schedule?.map((b) => [b.name, b.weekdayName, b.frequency, b.next])));
    ok('…a fortnightly bin says so, beside a weekly one', pc.schedule.some((b) => /^Fortnightly/.test(b.frequency)) && pc.schedule.some((b) => b.frequency === 'Weekly'));
    ok('…and the clean-up dates are kept', JSON.stringify(pc?.cleanupDates) === JSON.stringify(dates), JSON.stringify(pc?.cleanupDates));
    ok('A zone without a service is refused plainly', (await P(`/api/properties/${pA}/collection`, { zoneId: zone.id }, viewer.token)).status === 400);
    const ycfg = await P('/api/waste/year-config', { year: yr + 1, cleanupsPerYear: 2 });
    ok('Annual Parameters sets the number of clean-ups a year', ycfg.status < 300 && (await one(`SELECT cleanups_per_year AS n FROM property.waste_year_config WHERE year=$1`, [yr + 1]))?.n === 2, msgOf(ycfg));
    ok('…and it must be from 1 to 12', (await P('/api/waste/year-config', { year: yr + 1, cleanupsPerYear: 13 })).status === 400);
    const tooMany = await P(`/api/properties/${pA}/collection`, { cleanupDates: dates }, viewer.token);
    ok('More clean-up dates than the year allows are refused, and say why', tooMany.status === 400 && /allows 2 scheduled clean-ups/.test(msgOf(tooMany)), msgOf(tooMany));
    await P('/api/waste/year-config', { year: yr + 1, cleanupsPerYear: 4 });
    ok('…and nothing was changed by the refusal', (await one(`SELECT count(*)::int AS n FROM property.waste_cleanup_date WHERE property_id=$1`, [pA])).n === 3);
    const one2 = await P(`/api/properties/${pA}/collection`, { cleanupDates: [`${yr + 1}-02-23`], years: [yr + 1] }, viewer.token);
    ok('Saving the property\'s dates replaces that year\'s dates', one2.status === 200 && JSON.stringify(one2.body.cleanupDates) === JSON.stringify([`${yr + 1}-02-23`]), JSON.stringify(one2.body?.cleanupDates));
    const off = await P(`/api/properties/${pA}/collection`, { zoneId: null, serviceTypeId: null }, viewer.token);
    ok('Taking the zone off leaves the property with no kerbside service', off.status === 200 && off.body.unserviced === true && off.body.cleanupDates.length === 1);
    await P(`/api/properties/${pA}/collection`, { zoneId: zone.id, serviceTypeId: svc.id }, viewer.token);

    section('1b. The resident sees their own clean-up dates, and nobody else\'s');
    const mine = await one(`SELECT r.customer_id AS cid, r.property_id AS pid, c.email FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id WHERE r.is_current AND c.is_active AND c.email IS NOT NULL ORDER BY r.created_at LIMIT 1`);
    await tdb.query(`DELETE FROM property.portal_account WHERE lower(email)=lower($1)`, [mine.email]);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('Resident!36', gen_salt('bf',8)), true, now())`, [mine.cid, mine.email]);
    const rtok = (await api('POST', '/api/portal/login', { email: mine.email, password: 'Resident!36' })).body?.token;
    await P(`/api/properties/${mine.pid}/collection`, { zoneId: zone.id, serviceTypeId: svc.id, cleanupDates: [`${yr + 1}-03-02`, `${yr + 1}-09-07`] }, viewer.token);
    const rp = await G(`/api/portal/properties/${mine.pid}`, rtok);
    ok('The resident\'s property shows its scheduled clean-up dates', rp.status === 200 && JSON.stringify(rp.body?.cleanupDates) === JSON.stringify([`${yr + 1}-03-02`, `${yr + 1}-09-07`]), JSON.stringify(rp.body?.cleanupDates));
    const notMine = await one(`SELECT p.id FROM property.property p WHERE NOT EXISTS (SELECT 1 FROM property.resident_property_access a WHERE a.property_id=p.id AND a.customer_id=$1) ORDER BY p.created_at LIMIT 1`, [mine.cid]);
    ok('…and another property\'s are refused', [403, 404].includes((await G(`/api/portal/properties/${notMine.id}`, rtok)).status) && [403, 404].includes((await G(`/api/portal/properties/${notMine.id}/collections`, rtok)).status));
    const list = (await G('/api/portal/properties', rtok)).body || [];
    ok('…and the property list carries only the resident\'s own', list.length > 0 && list.every((x) => x.propertyId !== notMine.id));

    /* ===================================================================== */
    section('2. Bulk update: choosing the properties');
    const street = props[0].street_id;
    /* The sample data has one property to a street, so six are put on one street, numbered 1 to 6. */
    await tdb.query(`UPDATE property.property SET street_id=$1 WHERE id = ANY($2::uuid[])`, [street, props.map((p) => p.id)]);
    const onStreet = await all(`SELECT id, house_number_from AS n FROM property.property WHERE street_id=$1 AND status='active'`, [street]);
    const ct = await P('/api/property-bulk/count', { selection: { mode: 'street', streetId: street } }, viewer.token);
    ok('A whole street is counted', ct.status === 200 && ct.body.matched === onStreet.length && ct.body.describe === 'the whole street', JSON.stringify(ct.body && { m: ct.body.matched, d: ct.body.describe }));
    await tdb.query(`UPDATE property.property SET house_number_from = v.n FROM (SELECT id, (row_number() OVER (ORDER BY id))::text AS n FROM property.property WHERE street_id=$1 AND status='active') v WHERE property.property.id = v.id`, [street]);
    const total = onStreet.length;
    const r2 = await P('/api/property-bulk/count', { selection: { mode: 'street', streetId: street, numberFrom: 2, numberTo: total, side: 'even' } }, viewer.token);
    const expectEven = Array.from({ length: total }, (_, i) => i + 1).filter((n) => n >= 2 && n % 2 === 0).length;
    ok('From one house number to another, on the even side', r2.status === 200 && r2.body.matched === expectEven && /even numbers/.test(r2.body.describe), JSON.stringify(r2.body && { m: r2.body.matched, e: expectEven, d: r2.body.describe }));
    ok('…a From number after the To number is refused', (await P('/api/property-bulk/count', { selection: { mode: 'street', streetId: street, numberFrom: 9, numberTo: 2 } }, viewer.token)).status === 400);
    const sub = await one(`SELECT suburb_id AS id FROM property.street WHERE id=$1`, [street]);
    const inSub = (await one(`SELECT count(*)::int AS n FROM property.property p JOIN property.street s ON s.id=p.street_id WHERE s.suburb_id=$1 AND p.status='active'`, [sub.id])).n;
    ok('A whole suburb', (await P('/api/property-bulk/count', { selection: { mode: 'suburb', suburbId: sub.id } }, viewer.token)).body?.matched === inSub);
    const pts = [[-30.5, 151.6], [-30.5, 151.7], [-30.6, 151.7], [-30.6, 151.6]];
    await tdb.query(`UPDATE property.property SET geometry = jsonb_build_object('type','Point','coordinates', jsonb_build_array(151.65, -30.55)) WHERE id = ANY($1::uuid[])`, [[props[1].id, props[2].id]]);
    await tdb.query(`UPDATE property.property SET geometry = jsonb_build_object('type','Point','coordinates', jsonb_build_array(151.95, -30.55)) WHERE id = $1`, [props[3].id]);
    await tdb.query(`UPDATE property.property SET geometry = NULL WHERE id = $1`, [props[4].id]);
    const inArea = await P('/api/property-bulk/count', { selection: { mode: 'area', polygon: pts } }, viewer.token);
    ok('An area drawn on the map finds the properties inside it, and not one outside', inArea.status === 200 && inArea.body.sample.some((s) => s.id === props[1].id) && inArea.body.sample.some((s) => s.id === props[2].id) && !inArea.body.sample.some((s) => s.id === props[3].id), JSON.stringify(inArea.body && inArea.body.matched));
    ok('…and says how many properties have no map location', /no map location/.test(inArea.body?.note || ''));
    ok('An area needs three corners', (await P('/api/property-bulk/count', { selection: { mode: 'area', polygon: pts.slice(0, 2) } }, viewer.token)).status === 400);
    const ticked = [props[0].id, props[1].id];
    ok('The rows ticked in the property list', (await P('/api/property-bulk/count', { selection: { mode: 'ids', propertyIds: ticked } }, viewer.token)).body?.matched === 2);
    ok('Streets and suburbs are found by name, with their property counts', ((await G(`/api/property-bulk/places?kind=street&q=${encodeURIComponent((await one(`SELECT name FROM property.street WHERE id=$1`, [street])).name.slice(0, 4))}`, viewer.token)).body || []).some((x) => x.id === street));
    ok('Someone who can only read properties cannot bulk update', (await P('/api/property-bulk/count', { selection: { mode: 'ids', propertyIds: ticked } }, (await staffWith('mlr36read', ['property.view'])).token)).status === 403);

    section('2b. Bulk update: what changes');
    const cls = await one(`SELECT v.code, v.id, v.label FROM meta.lookup_value v JOIN meta.lookup_set s ON s.id=v.lookup_set_id WHERE s.code='PROPERTY_CLASSIFICATION' AND v.is_active ORDER BY v.sort_order DESC LIMIT 1`);
    const attr = await one(`SELECT v.code, v.id FROM meta.lookup_value v JOIN meta.lookup_set s ON s.id=v.lookup_set_id WHERE s.code='PROPERTY_ATTRIBUTE' AND v.is_active ORDER BY v.sort_order LIMIT 1`);
    const ward = await one(`SELECT v.code FROM meta.lookup_value v JOIN meta.lookup_set s ON s.id=v.lookup_set_id WHERE s.code='WARD' AND v.is_active ORDER BY v.sort_order DESC LIMIT 1`);
    const area = await one(`SELECT code, id FROM property.parking_area WHERE is_active ORDER BY seq, name LIMIT 1`);
    const sel = { mode: 'street', streetId: street, numberFrom: 2, numberTo: total, side: 'even' };
    const evenIds = (await all(`SELECT id FROM property.property WHERE street_id=$1 AND status='active' AND house_number_from::int % 2 = 0 AND house_number_from::int >= 2`, [street])).map((r) => r.id);
    const ap = await P('/api/property-bulk/apply', { selection: sel, confirmCount: evenIds.length, changes: {
      classificationCode: cls.code, attributes: [{ attributeCode: attr.code, message: 'Bulk test notation', printOnCertificate: true }], ward: ward.code, residentParkingArea: area.code } }, viewer.token);
    ok('Classification, a planning attribute, the ward and the parking area are set for every property selected', ap.status === 200 && ap.body.matched === evenIds.length && ap.body.done.length === 4, msgOf(ap));
    const after = await all(`SELECT id, classification_id, custom_data->>'ward' AS ward, custom_data->>'resident_parking_area' AS park FROM property.property WHERE id = ANY($1::uuid[])`, [evenIds]);
    ok('…every one of them', after.length === evenIds.length && after.every((r) => r.classification_id === cls.id && r.ward === ward.code && r.park === area.code));
    ok('…and the attribute is on each, shown on certificates', (await one(`SELECT count(DISTINCT property_id)::int AS n FROM property.property_attribute WHERE property_id = ANY($1::uuid[]) AND attribute_value_id=$2 AND print_on_certificate AND message='Bulk test notation'`, [evenIds, attr.id])).n === evenIds.length);
    const oddOne = (await one(`SELECT id, custom_data->>'ward' AS ward FROM property.property WHERE street_id=$1 AND house_number_from='1'`, [street]));
    ok('…and an odd-numbered property on the same street is untouched', oddOne && oddOne.ward !== ward.code);
    ok('A change in the meantime is caught: the count must still match', (await P('/api/property-bulk/apply', { selection: sel, confirmCount: evenIds.length + 1, changes: { ward: ward.code } }, viewer.token)).status === 409);
    ok('A code that is not on the council\'s list is refused before anything changes', (await P('/api/property-bulk/apply', { selection: sel, changes: { ward: 'NOT_A_WARD', classificationCode: cls.code } }, viewer.token)).status === 400);
    ok('Nothing ticked to change is refused', (await P('/api/property-bulk/apply', { selection: sel, changes: {} }, viewer.token)).status === 400);
    const clr = await P('/api/property-bulk/apply', { selection: sel, changes: { ward: null } }, viewer.token);
    ok('A value is cleared as easily', clr.status === 200 && (await one(`SELECT count(*)::int AS n FROM property.property WHERE id = ANY($1::uuid[]) AND custom_data ? 'ward'`, [evenIds])).n === 0);
    const zoneB = opts.zones[opts.zones.length - 1];
    ok('Moving the collection zone of many properties needs System configuration', (await P('/api/property-bulk/apply', { selection: sel, changes: { zoneId: zoneB.id, serviceTypeId: svc.id } }, viewer.token)).status === 403);
    const zz = await P('/api/property-bulk/apply', { selection: sel, changes: { zoneId: zoneB.id, serviceTypeId: svc.id } });
    ok('…and with it, every property selected is put in the zone (and so on its bin day)', zz.status === 200 && (await one(`SELECT count(*)::int AS n FROM property.waste_property_service WHERE property_id = ANY($1::uuid[]) AND zone_id=$2`, [evenIds, zoneB.id])).n === evenIds.length, msgOf(zz));
    ok('Clean-up dates in bulk need edit access to Waste Bookings', (await P('/api/property-bulk/apply', { selection: sel, changes: { cleanup: { dates: [`${yr + 1}-04-20`] } } }, viewer.token)).status === 403);
    const cu = await P('/api/property-bulk/apply', { selection: sel, changes: { cleanup: { dates: [`${yr + 1}-04-20`, `${yr + 1}-11-16`], mode: 'replace' } } }, wasteEd.token);
    ok('…and with it, every property selected gets the scheduled clean-up dates', cu.status === 200 && (await one(`SELECT count(*)::int AS n FROM property.waste_cleanup_date WHERE property_id = ANY($1::uuid[])`, [evenIds])).n === evenIds.length * 2, msgOf(cu));
    const add = await P('/api/property-bulk/apply', { selection: sel, changes: { cleanup: { dates: [`${yr + 1}-06-01`, `${yr + 1}-07-01`, `${yr + 1}-08-01`], mode: 'add' } } }, wasteEd.token);
    ok('Adding dates that would pass the year\'s limit is refused, naming a property', add.status === 400 && /more than 4 clean-ups/.test(msgOf(add)), msgOf(add));
    const clrYr = await P('/api/property-bulk/apply', { selection: sel, changes: { cleanup: { clearYear: yr + 1 } } }, wasteEd.token);
    ok('A year\'s dates can be cleared', clrYr.status === 200 && (await one(`SELECT count(*)::int AS n FROM property.waste_cleanup_date WHERE property_id = ANY($1::uuid[])`, [evenIds])).n === 0, msgOf(clrYr));
    const audited = await one(`SELECT count(*)::int AS n, count(changed_by)::int AS who FROM audit.audit_log WHERE entity_table='waste_cleanup_date'`);
    ok('Clean-up date changes are recorded in the audit trail, with who made them', audited.n > 0 && audited.who === audited.n, JSON.stringify(audited));

    /* ===================================================================== */
    section('3. One list of resident parking areas, honoured for permits');
    const lk = (await G('/api/metadata/lookups/RESIDENT_PARKING_AREA', viewer.token)).body || [];
    const pa = await all(`SELECT code FROM property.parking_area WHERE is_active`);
    ok('The property form\'s parking areas are the parking module\'s areas', lk.length === pa.length && pa.every((a) => lk.some((l) => l.code === a.code)), JSON.stringify(lk.map((l) => l.code)));
    await tdb.query(`INSERT INTO property.parking_area (code, name, is_active, seq) VALUES ('MLR36_NEW','Station precinct',true,99)`);
    ok('An area added in Parking appears on the property form', ((await G('/api/metadata/lookups/RESIDENT_PARKING_AREA', viewer.token)).body || []).some((l) => l.code === 'MLR36_NEW' && l.label === 'Station precinct'));
    await tdb.query(`UPDATE property.parking_area SET is_active=false WHERE code='MLR36_NEW'`);
    ok('…and one switched off there is no longer offered', !((await G('/api/metadata/lookups/RESIDENT_PARKING_AREA', viewer.token)).body || []).some((l) => l.code === 'MLR36_NEW'));
    const areas = (await G(`/api/parking/properties/${evenIds[0]}/areas`)).body;
    ok('An area set on the property is the one a permit uses', areas?.resolved?.code === area.code && areas.resolved.match === 'set-on-property' && !areas.ambiguous, JSON.stringify(areas?.resolved));

    /* ===================================================================== */
    section('4. Screens, routes, migration and wording');
    const read2 = (f) => read(path.join(WEB, f));
    ok('Collection Zones is a Waste Bookings menu entry (filed under Setup and Maintenance by its name)', /key: 'zones', label: 'Collection Zones'/.test(read2('WasteWorkspace.tsx')) && /initialSection="rounds"/.test(read2('WasteWorkspace.tsx')));
    ok('The property form shows the kerbside panel in Waste & Parking and saves it with the property', /PropertyKerbside/.test(read2('PropertyForm.tsx')) && /savePropertyKerbside\(id, kerb\)/.test(read2('PropertyForm.tsx')));
    ok('The property list opens Bulk update; the old attributes-only dialog is gone', /PropertyBulkDrawer/.test(read2('PropertyScreen.tsx')) && !fs.existsSync(path.join(WEB, 'BulkAttribute.tsx')));
    ok('Kerbside Collections assigns through Bulk update rather than a second assignment form', /PropertyBulkDrawer preset="zone"/.test(read2('KerbsideSetup.tsx')) && !/Count them first/.test(read2('KerbsideSetup.tsx')));
    ok('One map for drawing an area, shared by Select by area and Bulk update', /export function AreaMap/.test(read2('GisLayers.tsx')) && /<AreaMap/.test(read2('PropertyBulk.tsx')) && /<AreaMap/.test(read2('GisLayers.tsx')));
    ok('The resident app shows the clean-up dates', /Scheduled clean-ups/.test(read(path.join(ROOT, 'apps', 'mobile', 'src', 'screens', 'PropertyDetailScreen.tsx'))));
    /* Routes named for the route coverage check:
       POST /api/property-bulk/count, POST /api/property-bulk/apply, GET /api/property-bulk/places,
       GET /api/property-collection-options, GET /api/properties/:id/collection, POST /api/properties/:id/collection */
    for (const [m, p] of [['POST', '/api/property-bulk/count'], ['GET', '/api/property-collection-options'], ['GET', `/api/properties/${pA}/collection`]])
      ok(`${m} ${p} refuses a caller who is not signed in`, [401, 403].includes((await api(m, p, m === 'POST' ? {} : null)).status));
    const mig = read(path.join(__dirname, 'migrations', '0498_collection_zones_cleanups_bulk_update_36.sql'));
    const before = (await one(`SELECT (SELECT count(*) FROM property.waste_cleanup_date) + (SELECT count(*) FROM meta.lookup_value) AS n`)).n;
    await tdb.query(mig);
    ok('The migration runs again harmlessly and keeps every row', Number((await one(`SELECT (SELECT count(*) FROM property.waste_cleanup_date) + (SELECT count(*) FROM meta.lookup_value) AS n`)).n) === Number(before) && !/DELETE FROM|TRUNCATE|DROP TABLE/i.test(mig));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-36', ver);
    ok('What\'s New records this delivery', read(path.join(ROOT, 'WHATS-NEW.md')).includes('crm-2026-11-36'));
    const words = [mig, read2('PropertyBulk.tsx'), read2('PropertyKerbside.tsx'), read(path.join(API, 'property-detail', 'property-bulk.service.ts'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
