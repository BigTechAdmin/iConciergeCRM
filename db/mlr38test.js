/* =============================================================================
 * LGERP build 38: Changes for Claude version 8.
 *
 *   1. Land parcels: a parcel is made on its own with its owners, and a
 *      property is made from one parcel or several, taking their owners.
 *   2. Owners Name on the Properties register: every parcel's owners, once.
 *   3. An owner of a property of one parcel is that parcel's owner.
 *   4. The property export carries every field, hidden and derived ones too.
 *   5. The staff app: one create position, Export and Columns and predefined
 *      filters on search screens, Search in the menu names, create forms that
 *      open where Create Customer does, Guided or Single form on long forms.
 * ===========================================================================*/

const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr38-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr38test';
const PORT = 4451;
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
  console.log('LGERP 38 self-test, building a throwaway test database…');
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




    section('1. Land parcels, made on their own, with their owners');
    const custs = await all(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 4`);
    const a = await P('/api/land-parcels', { titleTypeCode: 'DP', titleFields: { lot: '1', plan: '380001' }, landArea: 500, owners: [{ customerId: custs[0].id, ownershipShare: 0.5 }, { customerId: custs[1].id, ownershipShare: 0.5 }] });
    ok('A land parcel is created with two owners, in no property', a.status < 300 && !!a.body?.id, msgOf(a));
    const b = await P('/api/land-parcels', { titleTypeCode: 'DP', titleFields: { lot: '2', plan: '380001' }, landArea: 900, owners: [{ customerId: custs[1].id }, { customerName: 'MLR38 New Owner Pty Ltd', ownershipType: 'COMPANY' }] });
    ok('A second parcel is created, with an existing owner and a new one typed by name', b.status < 300 && !!b.body?.id, msgOf(b));
    const orphanRoles = await one(`SELECT count(*)::int AS n FROM property.property_role WHERE parcel_id = ANY($1::uuid[]) AND property_id IS NULL AND is_current`, [[a.body.id, b.body.id]]);
    ok('Their owners are held on the parcels, with no property yet', orphanRoles.n === 4, JSON.stringify(orphanRoles));
    const lr = await G('/api/land-parcels'); const list = Array.isArray(lr.body) ? lr.body : []; if (!Array.isArray(lr.body)) console.log('   list:', lr.status, msgOf(lr));
    const la = list.find((r) => r.id === a.body.id);
    ok('The register lists the parcel with its owners and no property', !!la && !la.propertyId && la.owners === [custs[0].full_name, custs[1].full_name].sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase())).join(' & '), JSON.stringify(la));
    const dup = await P(`/api/land-parcels/${a.body.id}/owners`, { customerId: custs[0].id });
    ok('The same person cannot be a current owner of the parcel twice', dup.status === 400, msgOf(dup));
    const added = await P(`/api/land-parcels/${a.body.id}/owners`, { customerId: custs[2].id });
    ok('Another owner is added to the parcel', added.status < 300, msgOf(added));
    const ended = await api('PATCH', `/api/properties/roles/${added.body.id}/end`, null, staff);
    ok('…and ended, with no property to settle', ended.status < 300, msgOf(ended));
    const det = (await G(`/api/land-parcels/${a.body.id}`)).body;
    ok('The parcel record shows its owners, current and ended', det?.owners?.length === 3 && det.owners.filter((o) => o.isCurrent).length === 2, JSON.stringify(det?.owners?.map((o) => [o.customer, o.isCurrent])));
    const bad = await tdb.query(`INSERT INTO property.property_role (customer_id, role) VALUES ($1, 'owner')`, [custs[0].id]).then(() => 'inserted', (e) => e.message);
    ok('An owner link with neither a property nor a parcel is refused by the database', /ck_property_role_parcel_owner/.test(bad), bad);

    section('2. A property made from two parcels');
    const prop = await P('/api/properties', { formatted_address: '38 Parcel Parade' });
    ok('The property is created', prop.status < 300 && !!prop.body?.id, msgOf(prop));
    const link = await P(`/api/land-parcels/link/${prop.body.id}`, { parcelIds: [a.body.id, b.body.id] });
    ok('Both parcels join it', link.status < 300 && link.body?.linked === 2, msgOf(link));
    const adopted = await one(`SELECT count(*)::int AS n FROM property.property_role WHERE parcel_id = ANY($1::uuid[]) AND property_id = $2 AND is_current`, [[a.body.id, b.body.id], prop.body.id]);
    ok('Every parcel owner comes with its parcel', adopted.n === 4, JSON.stringify(adopted));
    const pr = await one(`SELECT owners_display FROM property.property WHERE id=$1`, [prop.body.id]);
    ok('The property\'s owners are every parcel\'s owners, each name once', pr.owners_display === [custs[0].full_name, custs[1].full_name, 'MLR38 New Owner Pty Ltd'].sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase())).join(' & '), pr.owners_display);
    const primary = await one(`SELECT count(*)::int AS n FROM property.property_role WHERE property_id=$1 AND is_primary`, [prop.body.id]);
    ok('One of them is the primary owner, without anyone choosing', primary.n === 1);
    const again = await P(`/api/land-parcels/link/${(await P('/api/properties', { formatted_address: '39 Parcel Parade' })).body.id}`, { parcelIds: [a.body.id] });
    ok('A parcel already in a current property cannot make another', again.status === 400 && /already part of/.test(msgOf(again)), msgOf(again));
    const gridRow = (await G(`/api/properties?view=ALL_PROPERTIES&page=1&f_formatted_address=${encodeURIComponent('38 Parcel Parade')}`)).body;
    const ownersCol = gridRow?.columns?.find((c) => c.code === 'owners_display');
    ok('The Properties register calls the column Owners Name', ownersCol?.label === 'Owners Name', JSON.stringify(ownersCol));
    const lb = ((await G('/api/land-parcels')).body || []).find((r) => r.id === b.body.id);
    ok('The register now shows the parcel in that property', lb?.propertyId === prop.body.id, JSON.stringify(lb));

    section('3. An owner of a property of one parcel owns that parcel');
    const single = await P('/api/properties', { formatted_address: '40 Parcel Parade' });
    const sp = await P(`/api/properties/${single.body.id}/parcels`, { titleTypeCode: 'DP', titleFields: { lot: '5', plan: '380002' } });
    const role = await P(`/api/properties/${single.body.id}/roles`, { role: 'owner', customerId: custs[3].id });
    const rr = await one(`SELECT parcel_id FROM property.property_role WHERE id=$1`, [role.body?.id]);
    ok('The owner link carries the parcel', rr?.parcel_id === sp.body?.id, JSON.stringify(rr));
    const occ = await P(`/api/properties/${single.body.id}/roles`, { role: 'occupier', customerId: custs[2].id });
    const ro = await one(`SELECT parcel_id FROM property.property_role WHERE id=$1`, [occ.body?.id]);
    ok('…but an occupier stays on the property', ro && ro.parcel_id === null, JSON.stringify(ro));
    const backfilled = await one(`SELECT count(*)::int AS n FROM property.property_role r
       WHERE r.role='owner' AND r.parcel_id IS NULL AND r.property_id IN (SELECT pp.property_id FROM property.property_parcel pp JOIN property.parcel pa ON pa.id=pp.parcel_id AND pa.status='active' GROUP BY pp.property_id HAVING count(*)=1)`);
    ok('The upgrade gave every one-parcel property\'s owners their parcel', backfilled.n === 0, JSON.stringify(backfilled));

    section('4. The property export carries every field');
    const exp = await fetch(`${BASE}/api/imports/export/property`, { headers: { ...H, Authorization: 'Bearer ' + staff } });
    const csv = parseCsv(await exp.text());
    const hdr = csv[0] || [];
    for (const label of ['Owners Name', 'Title', 'All Parcels (Titles)', 'Total Land Area (m2)', 'Parcel Zoning', 'Collection Zone (kerbside)', 'Latitude', 'Status', 'Building Name']) ok(`The export has ${label}`, hdr.includes(label), hdr.length + ' columns');
    const hidden = await all(`SELECT f.form_label FROM meta.field_definition f JOIN meta.entity_definition e ON e.id=f.entity_id AND e.code='property' WHERE NOT f.is_visible`);
    ok('…and every field a council has hidden from the form', hidden.every((h) => hdr.includes(h.form_label)), hidden.map((h) => h.form_label).join(', '));
    const all38 = csv.find((r) => r.includes('38 Parcel Parade'));
    ok('A property made from two parcels exports both titles and its total area', !!all38 && all38[hdr.indexOf('Number of Parcels')] === '2' && Number(all38[hdr.indexOf('Total Land Area (m2)')]) === 1400, JSON.stringify(all38 && [all38[hdr.indexOf('Number of Parcels')], all38[hdr.indexOf('Total Land Area (m2)')]]));
    const cexp = await fetch(`${BASE}/api/imports/export/customer`, { headers: { ...H, Authorization: 'Bearer ' + staff } });
    const chdr = parseCsv(await cexp.text())[0] || [];
    const cfields = await all(`SELECT f.form_label FROM meta.field_definition f JOIN meta.entity_definition e ON e.id=f.entity_id AND e.code='customer'`);
    ok('The customer export carries every customer field too', cfields.every((f) => chdr.includes(f.form_label)), `${chdr.length} columns, ${cfields.length} fields`);

    section('5. The staff app, made consistent');
    const grid = read(path.join(WEB, 'DataGrid.tsx'));
    ok('Every register draws its create button first, on the left, then Export and Columns on the right', /\{onCreate && <button className="lg-btn" onClick=\{onCreate\}>\+ \{createLabel \|\| 'Create'\}<\/button>\}\{toolbarExtra\}/.test(grid) && /<ExportMenu get=/.test(grid));
    ok('Registers get predefined filters, from their Status column where they do not name their own', /statusQuickFilters\(columns, rows\)/.test(grid) && /aria-label="Predefined filters"/.test(grid));
    ok('Excel and CSV carry every column of a register, the ones put away too', /allColumns: exportCols\.map/.test(grid) && /format === 'xlsx' \|\| format === 'csv'/.test(read(path.join(WEB, 'ExportMenu.tsx'))));
    const eg = read(path.join(WEB, 'EntityGrid.tsx'));
    ok('The metadata registers (Customers, Streets, Suburbs) export the whole filtered register', /wholeServerGrid\(/.test(eg));
    const ps = read(path.join(WEB, 'PropertyScreen.tsx'));
    ok('Search Properties has its create button on the left and Export beside Columns', ps.indexOf('+ New Property') < ps.indexOf('Bulk update') && /wholeServerGrid\(/.test(ps));
    const dr = read(path.join(WEB, 'Drawer.tsx'));
    /* Build 39 widened this to every top-level form (Changes for Claude version 9, item 13). */
    ok('A form that makes a new record opens as a page where Create Customer does, unless it is opened from inside another form', (/const asPage = page \?\? \(isCreateTitle\(title\) && depth === 0\)/.test(dr) || /const asPage = page \?\? \(depth === 0 && !dismissOnBackdrop\)/.test(dr)));
    ok('…and a long one offers Guided or Single form', /<GuidedForm footer=\{footer\}/.test(dr) && read(path.join(WEB, 'GuidedForm.tsx')).includes('s.length >= 4 || (s.length >= 3 && fields >= 12)'));
    const centred = fs.readdirSync(WEB).filter((f) => f.endsWith('.tsx')).filter((f) => /^function Modal\(/m.test(read(path.join(WEB, f))) && !/return <Drawer title=\{title\}/.test(read(path.join(WEB, f))));
    ok('No module keeps a centred form box of its own', centred.length === 0, centred.join(', '));
    const app = read(path.join(WEB, 'App.tsx'));
    ok('Search screens are named Search in the menu', /SEARCH_MENU/.test(app) && /Search Bookings/.test(read(path.join(WEB, 'Modules.ts')) + app));
    ok('Search Land Parcels is on the Properties menu', /screenMenuLabel\('property', 'Land Parcels'\)/.test(app) && /menu: 'Search Land Parcels'/.test(read(path.join(WEB, 'Modules.ts'))));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
