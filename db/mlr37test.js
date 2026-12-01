/* =============================================================================
 * LGERP build 37: Changes for Claude version 7, and why a photo was not read.
 *
 *   1. Each parcel has its own zoning; the property follows its largest parcel.
 *   2. Property attributes can belong to one parcel.
 *   3. Ownership per parcel; the property's owners are every parcel's owners,
 *      each name once; a transfer of one parcel; on Norfolk Island a parcel's
 *      registered title gives its owners.
 *   4. Strata on strata shown on the parcels (the scheme within a scheme).
 *   5. The Set Up Your Council templates: a fuller Properties file, a Parcels
 *      and Titles file, a Property Attributes file, and Parcel on Ownership.
 *   6. Photo reading: the small copy first, the real image type, a longer time
 *      limit for photos, a full-size test photo, and the last photo's outcome.
 * ===========================================================================*/

const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr37-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr37test';
const PORT = 4449;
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
  console.log('LGERP 37 self-test, building a throwaway test database…');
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



    const lead = await staffWith('mlr37lead', ['property.view', 'property.edit', 'requests.view', 'requests.admin']);
    const prop = await one(`SELECT id, property_number FROM property.property WHERE status='active' ORDER BY created_at LIMIT 1`);
    await tdb.query(`DELETE FROM property.property_role WHERE property_id=$1`, [prop.id]);
    const zones = await all(`SELECT v.id, v.code, v.label FROM meta.lookup_value v JOIN meta.lookup_set s ON s.id=v.lookup_set_id WHERE s.code='PROPERTY_CLASSIFICATION' AND v.is_active ORDER BY v.sort_order LIMIT 3`);
    const existingParcels = (await G(`/api/properties/${prop.id}/parcels`)).body || [];

    /* ===================================================================== */
    section('1. Zoning on each parcel');
    const a1 = await P(`/api/properties/${prop.id}/parcels`, { titleTypeCode: 'DP', titleFields: { lot: '1', plan: '370001' }, landArea: 400, zoningCode: zones[0].code });
    const a2 = await P(`/api/properties/${prop.id}/parcels`, { titleTypeCode: 'DP', titleFields: { lot: '2', plan: '370001' }, landArea: 900, zoningCode: zones[1].code });
    ok('A parcel is added with its own zoning', a1.status < 300 && a2.status < 300, msgOf(a1) + msgOf(a2));
    const parcels = (await G(`/api/properties/${prop.id}/parcels`)).body;
    const p1 = parcels.find((p) => p.id === a1.body.id), p2 = parcels.find((p) => p.id === a2.body.id);
    ok('Each parcel shows its own zoning', p1?.zoningCode === zones[0].code && p2?.zoningCode === zones[1].code, JSON.stringify(parcels.map((p) => [p.title, p.zoning])));
    ok('The property takes its largest parcel\'s zoning', (await one(`SELECT classification_id FROM property.property WHERE id=$1`, [prop.id])).classification_id === zones[1].id);
    const pv = (await G(`/api/properties/${prop.id}`)).body;
    ok('The property shows each parcel\'s zoning', pv?.parcelZoning?.some((z) => z.zoning === zones[0].label) && pv.parcelZoning.some((z) => z.zoning === zones[1].label));
    const ed = await api('PATCH', `/api/properties/parcels/${a1.body.id}`, { zoningCode: zones[2].code, landArea: 1200 }, staff);
    ok('A parcel\'s zoning is changed on its own', ed.status < 300 && (await one(`SELECT zoning_id FROM property.parcel WHERE id=$1`, [a1.body.id])).zoning_id === zones[2].id, msgOf(ed));
    ok('…and the property follows when that parcel becomes the largest', (await one(`SELECT classification_id FROM property.property WHERE id=$1`, [prop.id])).classification_id === zones[2].id);
    await tdb.query(`UPDATE property.property SET classification_id=$2 WHERE id=$1`, [prop.id, zones[0].id]);
    ok('With several zoned parcels, the property keeps its largest parcel\'s zoning', (await one(`SELECT classification_id FROM property.property WHERE id=$1`, [prop.id])).classification_id === zones[2].id);
    ok('A zoning not on the council\'s list is refused', (await api('PATCH', `/api/properties/parcels/${a1.body.id}`, { zoningCode: 'NOPE' }, staff)).status === 400);
    const single = await one(`SELECT p.id, p.classification_id FROM property.property p WHERE p.status='active' AND (SELECT count(*) FROM property.property_parcel pp WHERE pp.property_id=p.id)=1 AND p.id<>$1 LIMIT 1`, [prop.id]);
    if (single) {
      const zn = zones.find((z) => z.id !== single.classification_id);
      await tdb.query(`UPDATE property.property SET classification_id=$2 WHERE id=$1`, [single.id, zn.id]);
      const got = await one(`SELECT pa.zoning_id, pa.status FROM property.property_parcel pp JOIN property.parcel pa ON pa.id=pp.parcel_id WHERE pp.property_id=$1`, [single.id]);
      ok('A property of one parcel passes its zoning to that parcel', got.zoning_id === zn.id, JSON.stringify(got));
    }

    section('2. Attributes on a parcel');
    const attr = await one(`SELECT v.code FROM meta.lookup_value v JOIN meta.lookup_set s ON s.id=v.lookup_set_id WHERE s.code='PROPERTY_ATTRIBUTE' AND v.is_active ORDER BY v.sort_order LIMIT 1`);
    const at = await P(`/api/properties/${prop.id}/attributes`, { attributeCode: attr.code, parcelId: a2.body.id, message: 'Lot 2 only' });
    ok('An attribute is added to one parcel', at.status < 300, msgOf(at));
    const atl = (await G(`/api/properties/${prop.id}/attributes`)).body || [];
    ok('…and the attribute says which parcel', atl.some((x) => x.parcelId === a2.body.id && /Lot 2/.test(x.parcel || '')), JSON.stringify(atl.map((x) => [x.attribute, x.parcel])));
    ok('…and the parcel counts it', ((await G(`/api/properties/${prop.id}/parcels`)).body || []).find((p) => p.id === a2.body.id)?.attributes === 1);
    const other = await one(`SELECT pa.id FROM property.parcel pa WHERE NOT EXISTS (SELECT 1 FROM property.property_parcel pp WHERE pp.parcel_id=pa.id AND pp.property_id=$1) LIMIT 1`, [prop.id]);
    ok('A parcel of another property is refused', (await P(`/api/properties/${prop.id}/attributes`, { attributeCode: attr.code, parcelId: other.id })).status === 400);
    ok('An attribute with no parcel is the whole property, as before', (await P(`/api/properties/${prop.id}/attributes`, { attributeCode: attr.code, message: 'Whole' })).status < 300);

    section('3. Ownership per parcel');
    const custs = await all(`SELECT id, full_name FROM property.customer WHERE is_active AND full_name IS NOT NULL ORDER BY created_at LIMIT 3`);
    const r1 = await P(`/api/properties/${prop.id}/roles`, { role: 'owner', customerId: custs[0].id, parcelId: a1.body.id });
    const r2 = await P(`/api/properties/${prop.id}/roles`, { role: 'owner', customerId: custs[1].id, parcelId: a2.body.id });
    const r3 = await P(`/api/properties/${prop.id}/roles`, { role: 'owner', customerId: custs[1].id, parcelId: a1.body.id });
    ok('Owners are added to individual parcels, and one person can own two parcels', [r1, r2, r3].every((r) => r.status < 300), [r1, r2, r3].map(msgOf).join(' / '));
    const shown = (await one(`SELECT owners_display FROM property.property WHERE id=$1`, [prop.id])).owners_display;
    const expect = [custs[0].full_name, custs[1].full_name].sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase())).join(' & ');
    ok('The property\'s owners are every parcel\'s owners, each name once', shown === expect, `${shown} | ${expect}`);
    const roles = (await G(`/api/properties/${prop.id}/roles`)).body || [];
    ok('Each owner link says which parcel', roles.filter((r) => r.parcelId).length === 3);
    const pl = (await G(`/api/properties/${prop.id}/parcels`)).body;
    ok('Each parcel lists its own owners', pl.find((p) => p.id === a1.body.id)?.owners?.includes(custs[0].full_name) && !pl.find((p) => p.id === a2.body.id)?.owners?.includes(custs[0].full_name));
    ok('An owner of a parcel that is not part of the property is refused', (await P(`/api/properties/${prop.id}/roles`, { role: 'owner', customerId: custs[2].id, parcelId: other.id })).status === 400);

    const wholeProp = await one(`SELECT p.id FROM property.property p WHERE p.status='active' AND p.id<>$1 AND NOT EXISTS (SELECT 1 FROM property.property_role r WHERE r.property_id=p.id AND r.is_current AND r.role='owner') ORDER BY created_at LIMIT 1`, [prop.id]) || await one(`SELECT id FROM property.property WHERE status='active' AND id<>$1 ORDER BY created_at DESC LIMIT 1`, [prop.id]);
    await tdb.query(`UPDATE property.property_role SET is_current=false WHERE property_id=$1 AND role='owner'`, [wholeProp.id]);
    const w1 = (await P(`/api/properties/${wholeProp.id}/parcels`, { titleTypeCode: 'DP', titleFields: { lot: '7', plan: '370002' } })).body;
    const w2 = (await P(`/api/properties/${wholeProp.id}/parcels`, { titleTypeCode: 'DP', titleFields: { lot: '8', plan: '370002' } })).body;
    await P(`/api/properties/${wholeProp.id}/roles`, { role: 'owner', customerId: custs[0].id });
    const tr = await P(`/api/properties/${wholeProp.id}/ownership/transfer`, { newOwnerName: custs[2].full_name, customerId: custs[2].id, parcelId: w2.id, transferDate: '2026-11-20' });
    ok('One parcel of a property is transferred', tr.status < 300, msgOf(tr));
    const wr = await all(`SELECT customer_id, parcel_id, is_current FROM property.property_role WHERE property_id=$1 AND role='owner'`, [wholeProp.id]);
    ok('…the buyer owns that parcel', wr.some((r) => r.customer_id === custs[2].id && r.parcel_id === w2.id && r.is_current));
    ok('…and the seller still owns the other parcels', wr.some((r) => r.customer_id === custs[0].id && r.parcel_id === w1.id && r.is_current) && !wr.some((r) => r.customer_id === custs[0].id && r.parcel_id === w2.id && r.is_current) && !wr.some((r) => r.customer_id === custs[0].id && !r.parcel_id && r.is_current), JSON.stringify(wr));
    const wshown = (await one(`SELECT owners_display FROM property.property WHERE id=$1`, [wholeProp.id])).owners_display;
    ok('…and the property names both, once each', wshown.includes(custs[0].full_name) && wshown.includes(custs[2].full_name) && wshown.split(' & ').length === 2, wshown);

    section('3b. Norfolk Island: a parcel\'s registered title gives its owners');
    const lt = await one(`INSERT INTO property.land_title (title_ref, property_id, land_description, status) VALUES ('NI-MLR37', $1, 'Lot 33 Sec 20 Por 76j3', 'current') RETURNING id`, [prop.id]);
    await tdb.query(`INSERT INTO property.land_title_proprietor (title_id, name, share_num, share_den, tenancy) VALUES ($1,'Christian Quintal',1,1,'sole')`, [lt.id]);
    const nf = await P(`/api/properties/${prop.id}/parcels`, { titleTypeCode: 'LOT_SEC_POR_SH', titleFields: { lot: '33', section: '20', portion: '76j3', sheet: '54' }, landTitleId: 'NI-MLR37' });
    ok('A Norfolk Island parcel is linked to its registered title', nf.status < 300, msgOf(nf));
    ok('…and the title\'s proprietors are among the property\'s owners', (await one(`SELECT owners_display FROM property.property WHERE id=$1`, [prop.id])).owners_display.includes('Christian Quintal'));
    ok('…and the parcel shows them as the registered proprietors', ((await G(`/api/properties/${prop.id}/parcels`)).body || []).find((p) => p.id === nf.body.id)?.registeredProprietors === 'Christian Quintal');
    await tdb.query(`INSERT INTO property.land_title_proprietor (title_id, name, share_num, share_den, tenancy) VALUES ($1,'Mary Adams',1,2,'common')`, [lt.id]);
    ok('A proprietor registered on the title updates the property\'s owners', (await one(`SELECT owners_display FROM property.property WHERE id=$1`, [prop.id])).owners_display.includes('Mary Adams'));
    ok('A title that is not on the register is refused', (await api('PATCH', `/api/properties/parcels/${nf.body.id}`, { landTitleId: 'NI-NOPE' }, staff)).status === 400);

    section('4. Strata on strata');
    const base = (await P(`/api/properties/${wholeProp.id}/parcels`, { titleTypeCode: 'DP', titleFields: { lot: '9', plan: '370003' }, zoningCode: zones[0].code })).body;
    const sp = await P('/api/property-ops/subdivide/strata', { parcelId: base.id, planNumber: '90001', aggregateEntitlement: 100, lots: [{ lot: '1', unitEntitlement: 60 }, { lot: '2', unitEntitlement: 40 }] });
    ok('A strata scheme is registered over a lot', sp.status < 300, msgOf(sp));
    const lotParcel = sp.body.outputs[0];
    const ps = await P('/api/property-ops/subdivide/part-strata', { parcelId: lotParcel.parcelId, planNumber: '90002', aggregateEntitlement: 10, lots: [{ lot: '1', unitEntitlement: 5 }, { lot: '2', unitEntitlement: 5 }] });
    ok('…and a strata scheme is registered within one of its lots (strata on strata)', ps.status < 300, msgOf(ps));
    const inner = ((await G(`/api/properties/${ps.body.outputs[0].propertyId}/parcels`)).body || [])[0];
    ok('The inner lot\'s parcel shows its scheme and the scheme it sits within', inner?.schemePlan === '90002' && inner?.parentSchemePlan === '90001', JSON.stringify(inner && [inner.schemePlanType, inner.schemePlan, inner.parentSchemePlan]));
    ok('…and a new lot keeps the zoning of the land it came from', inner?.zoningCode === zones[0].code, inner?.zoningCode);

    /* ===================================================================== */
    section('5. Set Up Your Council templates');
    const tpl = async (e) => (await api('GET', `/api/migration/template/${e}`, null, staff)).text;
    const pt = await tpl('property');
    for (const col of ['Unit Number', 'House Number To', 'Street Type', 'Postcode', 'Title Fields', 'Land Area (m2)', 'Property Description', 'Effective Date', 'Resident Parking Area', 'Occupancy Status', 'Parish', 'County', 'Frontage (m)'])
      ok(`The Properties template has ${col}`, pt.split('\n')[0].split(',').includes(col) || pt.split('\n')[0].includes(`"${col}"`), pt.split('\n')[0].slice(0, 200));
    const head = pt.split('\n')[0].split(','), sampleRow = pt.split('\n')[1];
    ok('…and its worked example has a value or a blank for every column', sampleRow.split(',').length >= head.length - 2, `${sampleRow.split(',').length} of ${head.length}`);
    ok('A Parcels and Titles template exists, with Zoning on each parcel', /Property Number/.test(await tpl('parcels')) && /Zoning/.test(await tpl('parcels')));
    ok('A Property Attributes template exists, with Parcel', /Parcel/.test(await tpl('property_attributes')) && /Attribute/.test(await tpl('property_attributes')));
    ok('The Ownership template has Parcel', /Parcel/.test((await tpl('ownership')).split('\n')[0]));
    const plan = (await api('GET', '/api/migration/plan', null, staff)).body;
    ok('Set Up Your Council lists the new files in order, after Properties', JSON.stringify(plan).includes('Parcels and Titles') && JSON.stringify(plan).includes('Property Attributes'));
    const L = (entity, rows, preview = false) => api('POST', '/api/migration/load/' + entity, { rows, preview }, staff);
    const lp = await L('property', [{ propertyNumber: 'MLR37-P1', formattedAddress: '5 New Farm Rd, Burnt Pine', unitNumber: '2', houseNumberTo: '7', houseNumberSuffix: 'A', titleType: 'LOT_SEC_POR_SH', titleFields: 'lot=33; section=20; portion=76j3; sheet=54', landArea: '1500', zoning: zones[0].code, propertyDescription: 'Corner block', parish: 'Cascade', frontage: '20' }]);
    ok('A property loads with the new columns', lp.status < 300 && !lp.body?.errors?.length, JSON.stringify(lp.body?.errors || lp.body).slice(0, 300));
    const lpr = await one(`SELECT p.unit_number, p.house_number_to, p.house_number_suffix, p.custom_data, p.title_display FROM property.property p WHERE property_number='MLR37-P1'`);
    ok('…the address parts, the form fields and the title', lpr?.unit_number === '2' && lpr.house_number_to === '7' && lpr.custom_data.parish === 'Cascade' && lpr.custom_data.property_description === 'Corner block' && /Lot: 33 Sec: 20 Por: 76j3 Sh: 54/.test(lpr.title_display || ''), JSON.stringify(lpr));
    const lpa = await L('parcels', [
      { propertyNumber: 'MLR37-P1', titleType: 'LOT_SEC_POR_SH', titleFields: 'lot=34; section=20; portion=76j3; sheet=54', zoning: zones[1].code, landArea: '2500' },
      { propertyNumber: 'MLR37-P1', titleType: 'LOT_SEC_POR_SH', titleFields: 'lot=33; section=20; portion=76j3; sheet=54', zoning: zones[0].code, landArea: '1500' }]);
    ok('Parcels load: a second lot is added and the first is matched, not repeated', lpa.status < 300 && !lpa.body?.errors?.length && (await one(`SELECT count(*)::int AS n FROM property.property_parcel pp JOIN property.property p ON p.id=pp.property_id WHERE p.property_number='MLR37-P1'`)).n === 2, JSON.stringify(lpa.body).slice(0, 300));
    ok('…each with its own zoning, and the property follows the larger', (await one(`SELECT v.code FROM property.property p JOIN meta.lookup_value v ON v.id=p.classification_id WHERE p.property_number='MLR37-P1'`)).code === zones[1].code);
    const lat = await L('property_attributes', [{ propertyNumber: 'MLR37-P1', parcel: 'Lot: 34 Sec: 20 Por: 76j3 Sh: 54', attribute: attr.code, message: 'Lot 34 only', printOnCertificate: 'Y' }]);
    ok('An attribute loads onto one parcel, named by its title', lat.status < 300 && !lat.body?.errors?.length && !!(await one(`SELECT 1 FROM property.property_attribute a JOIN property.parcel pa ON pa.id=a.parcel_id WHERE pa.formatted_title='Lot: 34 Sec: 20 Por: 76j3 Sh: 54' AND a.print_on_certificate`)), JSON.stringify(lat.body?.errors || ''));
    const cnum = (await one(`SELECT customer_number FROM property.customer WHERE id=$1`, [custs[0].id])).customer_number;
    const low = await L('ownership', [{ propertyNumber: 'MLR37-P1', customerNumber: cnum, role: 'owner', parcel: 'Lot: 34 Sec: 20 Por: 76j3 Sh: 54' }]);
    ok('Ownership loads for one parcel', low.status < 300 && !low.body?.errors?.length && !!(await one(`SELECT 1 FROM property.property_role r JOIN property.parcel pa ON pa.id=r.parcel_id WHERE pa.formatted_title='Lot: 34 Sec: 20 Por: 76j3 Sh: 54' AND r.is_current`)), JSON.stringify(low.body?.errors || ''));
    const low2 = await L('ownership', [{ propertyNumber: 'MLR37-P1', customerNumber: cnum, role: 'owner', parcel: 'Lot: 34 Sec: 20 Por: 76j3 Sh: 54' }]);
    ok('…and loading it again matches the same link', low2.status < 300 && (await one(`SELECT count(*)::int AS n FROM property.property_role r JOIN property.property p ON p.id=r.property_id WHERE p.property_number='MLR37-P1'`)).n === 1);
    ok('A parcel the property does not have is refused by name', /no parcel "Lot 99"/.test(((await L('ownership', [{ propertyNumber: 'MLR37-P1', customerNumber: cnum, parcel: 'Lot 99' }], true)).body?.errors || []).map((e) => e.message).join(' ')));

    /* ===================================================================== */
    section('6. Reading a photo');
    const pr = require(path.join(ROOT, 'apps', 'api', 'dist', 'servicerequests', 'photo-read.js'));
    const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP' + 'A'.repeat(40);
    const PNG = pr.testPhotoPng(8, 8);
    const seen = []; const recorded = [];
    const deps = (answer) => ({
      ai: { diagnose: async () => ({ ok: true, reason: null, photoModel: 'claude-haiku-5-5' }), lastFailure: () => 'the AI service did not answer within 45 seconds',
        completeJson: async (_c, _s, _u, o) => { seen.push(o.images[0]); return answer; }, recordPhoto: async (_c, r) => { recorded.push(r); } },
      reverseGeocode: async () => null,
      types: async () => [{ id: 't1', code: 'POTHOLE', name: 'Pothole', category: 'Roads' }],
    });
    const r1p = await pr.readPhoto(deps({ typeCode: 'POTHOLE', description: 'A deep pothole in the traffic lane.', priority: 'high', isHazard: true }), 'DEMO', { image: { dataBase64: PNG, contentType: 'image/jpeg' }, preview: { dataBase64: JPEG } });
    ok('The small copy the device sends is what the AI reads', seen[0].dataBase64 === JPEG && seen[0].mediaType === 'image/jpeg' && r1p.typeCode === 'POTHOLE');
    seen.length = 0;
    await pr.readPhoto(deps({ typeCode: 'POTHOLE', description: 'x', priority: 'normal' }), 'DEMO', { image: { dataBase64: PNG, contentType: 'image/jpeg' } });
    ok('A PNG called a JPEG is sent as what it really is', seen[0].mediaType === 'image/png', seen[0].mediaType);
    seen.length = 0;
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(40)]).toString('base64');
    const r3p = await pr.readPhoto(deps({}), 'DEMO', { image: { dataBase64: heic, contentType: 'image/heic' }, staff: true });
    ok('An iPhone HEIC photo with no readable copy is not sent, and the reason is given', seen.length === 0 && /HEIC/.test(r3p.aiNote || '') && recorded.some((r) => !r.ok && /HEIC/.test(r.detail)), r3p.aiNote);
    const r4p = await pr.readPhoto(deps(null), 'DEMO', { image: { dataBase64: JPEG, contentType: 'image/jpeg' }, staff: true });
    ok('A read that fails is recorded with the reason', /45 seconds/.test(r4p.aiNote || '') && recorded.some((r) => !r.ok && /45 seconds/.test(r.detail)));
    ok('A photo read gets far longer than a sentence before it is cut off', /AI_PHOTO_TIMEOUT_MS \?\? 45_000/.test(read(path.join(API, 'ai', 'ai.service.ts'))));
    const png = Buffer.from(pr.testPhotoPng(), 'base64');
    ok('Test the AI sends a full-size photo (1024 by 768, over a megabyte)', png.readUInt32BE(16) === 1024 && png.readUInt32BE(20) === 768 && png.length > 1_000_000 && pr.sniffImage(png.toString('base64')) === 'image/png');
    await P('/api/sr/ai/config', { enabled: false, provider: 'anthropic', model: 'claude-3-5-haiku-latest' });
    const res = await one(`SELECT r.customer_id AS cid, c.email FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id WHERE r.is_current AND c.is_active AND c.email IS NOT NULL ORDER BY r.created_at LIMIT 1`);
    await tdb.query(`DELETE FROM property.portal_account WHERE lower(email)=lower($1)`, [res.email]);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('Resident!37', gen_salt('bf',8)), true, now())`, [res.cid, res.email]);
    const rtok = (await api('POST', '/api/portal/login', { email: res.email, password: 'Resident!37' })).body?.token;
    const rp = await api('POST', '/api/portal/service-requests/photo-read', { image: { dataBase64: JPEG, contentType: 'image/jpeg' } }, rtok);
    ok('A resident\'s photo with the AI switched off is answered plainly', rp.status < 300 && rp.body.engine === 'none' && !/switched off/.test(rp.body.aiNote || ''), JSON.stringify(rp.body).slice(0, 200));
    const cfg = (await G('/api/sr/ai/config')).body;
    ok('…and the AI settings say why that last photo was not read', cfg?.lastPhoto?.ok === false && /switched off/.test(cfg.lastPhoto.detail || ''), JSON.stringify(cfg?.lastPhoto));
    const t = (await P('/api/sr/ai/test', {})).body;
    ok('Test the AI reports the last photo a person sent', t?.steps?.some((s) => s.step === 'The last photo a person sent' && /switched off/.test(s.detail)), JSON.stringify(t?.steps?.map((s) => s.step)));

    /* ===================================================================== */
    section('7. Screens, migration and wording');
    const pd = read(path.join(WEB, 'PropertyDrawer.tsx'));
    ok('The parcels table shows zoning, owners and strata scheme, and the parcel form sets zoning', /'Zoning', 'Owners', 'Strata scheme'/.test(pd) && /zoningCode: editP.zoningCode/.test(pd));
    ok('Attributes and owners can be for one parcel', /label="Applies to"/.test(pd) && /label="Owns"/.test(pd) && /label="Parcel transferred"/.test(pd));
    ok('The AI settings show the last photo a person sent', /The last photo a person sent/.test(read(path.join(WEB, 'ServiceRequestsWorkspace.tsx'))));
    /* Routes named for the route coverage check: none new; parcels, attributes, roles and transfer take a parcel. */
    const mig = read(path.join(__dirname, 'migrations', '0499_parcel_zoning_ownership_photo_37.sql'));
    const before = (await one(`SELECT (SELECT count(*) FROM property.parcel) + (SELECT count(*) FROM property.property_role) AS n`)).n;
    await tdb.query(mig);
    ok('The migration runs again harmlessly and keeps every row', Number((await one(`SELECT (SELECT count(*) FROM property.parcel) + (SELECT count(*) FROM property.property_role) AS n`)).n) === Number(before) && !/DELETE FROM|TRUNCATE|DROP TABLE/i.test(mig));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-37', ver);
    ok('What\'s New records this delivery', read(path.join(ROOT, 'WHATS-NEW.md')).includes('crm-2026-11-37'));
    const words = [mig, read(path.join(API, 'migration', 'loaders.parcels.ts')), read(path.join(API, 'servicerequests', 'photo-read.ts'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
    void lead; void existingParcels; void p1; void p2;
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
