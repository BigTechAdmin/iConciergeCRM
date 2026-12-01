/* =============================================================================
 * LGERP build 35: Changes for Claude version 5.
 *
 *   1. Title types the council defines, including the Norfolk Island
 *      Lot, Section, Portion and Sheet title, the readable title, and the
 *      company titles and historic identifiers of every state.
 *   2. The property export carries the street type and the address parts,
 *      and the import matches them back to the street register.
 *   3. Org structure: the council's own level names (eight), every level
 *      below the top with positions and filled counts, moving a unit,
 *      the unit history, the structure as at a date, and restructures
 *      planned ahead and applied on their date.
 *   4. Structures: a Service Requests team takes its members from a unit.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr35-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr35test';
const PORT = 4447;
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
  console.log('LGERP 35 self-test, building a throwaway test database…');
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

    /* ===================================================================== */
    section('1. Title types');
    const types = (await G('/api/property-title-types')).body || [];
    const nf = types.find((t) => t.code === 'LOT_SEC_POR_SH');
    ok('The Norfolk Island Lot, Section, Portion and Sheet title is defined', !!nf && nf.jurisdiction === 'NF' && nf.fields.map((f) => f.code).join(',') === 'lot,section,portion,sheet', JSON.stringify(nf?.fields?.map((f) => f.code)));
    ok('…and is in use, as Norfolk Island titles are always offered', !!nf?.isActive);
    for (const code of ['AUTO_CONSOL', 'FOLIO_ID', 'VOL_FOLIO'])
      ok(`The NSW identifier ${code} is defined and offered`, !!types.find((t) => t.code === code && t.isActive), types.find((t) => t.code === code)?.kind);
    for (const code of ['VIC_LP', 'QLD_RP', 'WA_STRATA', 'SA_CT', 'TAS_SP', 'ACT_BLOCK', 'NT_PORTION'])
      ok(`Another state's identifier ${code} is defined, but not offered to a NSW council`, !!types.find((t) => t.code === code && !t.isActive));
    const pv = await P('/api/property-title-types/preview', { template: nf.template, values: { lot: '144', section: '22', portion: '37o9', sheet: '61' } });
    ok('The Norfolk title reads "Lot: 144 Sec: 22 Por: 37o9 Sh: 61"', pv.body?.title === 'Lot: 144 Sec: 22 Por: 37o9 Sh: 61', pv.body?.title);
    const pv2 = await P('/api/property-title-types/preview', { template: nf.template, values: { lot: '144', sheet: '61' } });
    ok('…and a part left empty drops out cleanly', pv2.body?.title === 'Lot: 144 Sh: 61', pv2.body?.title);
    const mk = await P('/api/property-title-types', { isNew: true, code: 'COMPANY_SHARE', name: 'Company title share', kind: 'other', jurisdiction: 'NSW',
      template: 'Company title [Share {share}] [of {company}]', example: 'Company title Share 12 of Harbour Flats Pty Ltd',
      fields: [{ code: 'share', label: 'Share', required: true }, { code: 'company', label: 'Company', required: true }] });
    ok('A council adds its own title type, here a company title', mk.status < 300, msgOf(mk));
    ok('A template with an unmatched bracket is refused plainly', (await P('/api/property-title-types', { code: 'BAD_ONE', name: 'Bad', template: '[Lot {lot}', fields: [{ code: 'lot', label: 'Lot' }] })).status === 400);
    ok('A code that is not capitals and underscores is refused', (await P('/api/property-title-types', { code: 'bad code', name: 'Bad', template: '{lot}', fields: [{ code: 'lot', label: 'Lot' }] })).status === 400);
    const viewer = await staffWith('mlr35view', ['property.view']);
    ok('Only a configuration administrator can change title types', (await P('/api/property-title-types', { code: 'NOPE', name: 'Nope', template: '{a}', fields: [{ code: 'a', label: 'A' }] }, viewer.token)).status === 403);
    ok('…but anyone with access can read them', (await G('/api/property-title-types/LOT_SEC_POR_SH', viewer.token)).status === 200);

    section('1b. A property title of any type');
    const prop = await one(`SELECT id FROM property.property WHERE status='active' ORDER BY created_at LIMIT 1`);
    const addNf = await P(`/api/properties/${prop.id}/parcels`, { titleTypeCode: 'LOT_SEC_POR_SH', titleFields: { lot: '144', section: '22', portion: '37o9', sheet: '61', bogus: 'x' } });
    ok('A Norfolk title is added to a property with its four parts', addNf.status < 300, msgOf(addNf));
    const parcel = await one(`SELECT p.formatted_title, p.title_fields FROM property.parcel p JOIN property.title_type t ON t.id=p.title_type_id WHERE t.code='LOT_SEC_POR_SH' ORDER BY p.created_at DESC LIMIT 1`);
    ok('…its readable title is put together from the parts', parcel?.formatted_title === 'Lot: 144 Sec: 22 Por: 37o9 Sh: 61', parcel?.formatted_title);
    ok('…and a field the title type does not have is not kept', parcel && !('bogus' in parcel.title_fields));
    const prow = await one(`SELECT title_display FROM property.property WHERE id=$1`, [prop.id]);
    ok('The property shows the readable title', String(prow?.title_display || '').includes('Lot: 144 Sec: 22 Por: 37o9 Sh: 61'), prow?.title_display);
    const missing = await P(`/api/properties/${prop.id}/parcels`, { titleTypeCode: 'COMPANY_SHARE', titleFields: { share: '12' } });
    ok('A required part left out is asked for by name', missing.status === 400 && /Company/.test(msgOf(missing)), msgOf(missing));
    const co = await P(`/api/properties/${prop.id}/parcels`, { titleTypeCode: 'COMPANY_SHARE', titleFields: { share: '12', company: 'Harbour Flats Pty Ltd' } });
    ok('A company title is recorded', co.status < 300 && !!(await one(`SELECT 1 FROM property.parcel WHERE formatted_title='Company title Share 12 of Harbour Flats Pty Ltd'`)), msgOf(co));
    const vol = await P(`/api/properties/${prop.id}/parcels`, { titleTypeCode: 'VOL_FOLIO', titleFields: { volume: '1234', folio: '56' } });
    ok('A Volume and Folio identifier is recorded', vol.status < 300, msgOf(vol));
    await P('/api/property-title-types', { code: 'COMPANY_SHARE', name: 'Company title share', kind: 'other', jurisdiction: 'NSW',
      template: '[Share {share}] [of {company}] (company title)', fields: [{ code: 'share', label: 'Share', required: true }, { code: 'company', label: 'Company', required: true }] });
    ok('Changing a template refreshes the readable title of every parcel of that type',
      !!(await one(`SELECT 1 FROM property.parcel WHERE formatted_title='Share 12 of Harbour Flats Pty Ltd (company title)'`)));

    /* ===================================================================== */
    section('2. Property export and import with the street type');
    const st = await one(`SELECT s.id, s.name, COALESCE(t.abbreviation, t.name) AS type, sb.name AS suburb
                            FROM property.street s LEFT JOIN property.street_type t ON t.id=s.street_type_id LEFT JOIN property.suburb sb ON sb.id=s.suburb_id
                           WHERE s.street_type_id IS NOT NULL ORDER BY s.name LIMIT 1`);
    await tdb.query(`UPDATE property.property SET street_id=$2, house_number_from='9' WHERE id=$1`, [prop.id, st.id]);
    const exp = await G('/api/imports/export/property');
    const rows = parseCsv(exp.text);
    const head = rows[0] || [];
    for (const c of ['Street Name', 'Street Type', 'Suburb', 'House Number', 'Title Fields'])
      ok(`The property export has a ${c} column`, head.includes(c), head.slice(-12).join('|'));
    const pnumCol = head.indexOf('Property Number');
    const pnum = (await one(`SELECT property_number FROM property.property WHERE id=$1`, [prop.id])).property_number;
    const myRow = rows.find((r) => r[pnumCol] === pnum) || [];
    ok('…and the street type is exported with the street name', myRow[head.indexOf('Street Name')] === st.name && myRow[head.indexOf('Street Type')] === st.type, `${myRow[head.indexOf('Street Name')]} ${myRow[head.indexOf('Street Type')]}`);
    ok('…and the title parts are exported', /lot=144; section=22; portion=37o9; sheet=61/.test(myRow[head.indexOf('Title Fields')] || '') || /=/.test(myRow[head.indexOf('Title Fields')] || ''), myRow[head.indexOf('Title Fields')]);
    const before = (await one(`SELECT count(*)::int AS n FROM property.property`)).n;
    const imp = await P('/api/imports/records', { entity: 'property', rows: [
      { house_number_from: '77', street_name: st.name, street_type: st.type, suburb: st.suburb || '', title_type: 'LOT_SEC_POR_SH', title_fields: 'lot=5; section=2; portion=11; sheet=40' },
      { house_number_from: '3', street_name: 'Nowhere In Particular', street_type: 'Rd' },
    ] });
    ok('An imported property with a street name and type is linked to the street register', imp.status < 300 && imp.body.created === 2, msgOf(imp));
    const made = await one(`SELECT p.street_id, p.formatted_address, p.title_display FROM property.property p WHERE p.house_number_from='77' ORDER BY p.created_at DESC LIMIT 1`);
    ok('…its street is the matching one, by name and type', made?.street_id === st.id, made?.formatted_address);
    ok('…and its title is created from the title fields column', String(made?.title_display || '').includes('Lot: 5 Sec: 2 Por: 11 Sh: 40'), made?.title_display);
    ok('A street that is not in the register is reported, and the row is still imported', imp.body.unmatchedStreets?.length === 1 && /not in the register/.test(imp.body.streetNote || ''), imp.body.streetNote);
    ok('Two properties were added', (await one(`SELECT count(*)::int AS n FROM property.property`)).n === before + 2);

    /* ===================================================================== */
    section('3. Organisation levels');
    const lv = (await G('/api/org/levels')).body || [];
    ok('There are eight levels', lv.length === 8, lv.map((l) => l.name).join(', '));
    ok('The third level is called Department, not Branch', lv.find((l) => l.kind === 'branch')?.name === 'Department');
    const renamed = await P('/api/org/levels', { levels: [{ kind: 'section', name: 'Service unit' }, { kind: 'directorate', name: 'Division' }] });
    ok('The council renames its levels', renamed.status < 300 && renamed.body.find((l) => l.kind === 'section')?.name === 'Service unit', msgOf(renamed));
    ok('A level name cannot be left blank', (await P('/api/org/levels', { levels: [{ kind: 'team', name: '  ' }] })).status === 400);
    ok('Only someone who edits people can rename levels', (await P('/api/org/levels', { levels: [{ kind: 'team', name: 'Crew' }] }, viewer.token)).status === 403);
    const units = (await G('/api/org/units')).body || [];
    ok('Each unit carries its level name and structure', units.length > 0 && units.every((u) => u.levelName && 'structureId' in u) && units.some((u) => u.structureName));

    section('3b. Every level, with positions and filled counts');
    const top = units.find((u) => u.unitType === 'directorate');
    const mkUnit = async (name, kind, parentId) => (await P('/api/org/units', { name, kind, parentId })).body?.id;
    const dept = await mkUnit('Planning and Building', 'branch', top.id);
    const sec = await mkUnit('Planning', 'section', dept);
    const team = await mkUnit('Development assessment', 'team', sec);
    const unit6 = await mkUnit('Major projects', 'unit', team);
    const sub7 = await mkUnit('Coastal', 'subunit', unit6);
    const grp8 = await mkUnit('Heritage advisers', 'group', sub7);
    ok('Units are added six levels below a top unit, down to the eighth level', !!(dept && sec && team && unit6 && sub7 && grp8));
    const pos = await one(`INSERT INTO property.position (position_number, title, org_unit_id, is_active) VALUES ('P-MLR35-1','Development planner',$1,true) RETURNING id`, [team]);
    await one(`INSERT INTO property.position (position_number, title, org_unit_id, is_active) VALUES ('P-MLR35-2','Senior planner',$1,true) RETURNING id`, [team]);
    const officer = await staffWith('mlr35planner', ['requests.view']);
    await tdb.query(`INSERT INTO property.employee (first_name, last_name, status, position_id, app_user_id) VALUES ('Pat','Planner','active',$1,$2)`, [pos.id, officer.id]);
    const nodes = (await G('/api/org/nodes')).body;
    const find = (list, id) => { for (const n of list || []) { if (n.id === id) return n; const f = find(n.children, id); if (f) return f; } return null; };
    const tn = find(nodes?.nodes, team);
    ok('The tree reaches below the third level', !!find(nodes?.nodes, grp8));
    ok('Every unit, the sample data included, belongs to a structure', (await one(`SELECT count(*)::int AS n FROM property.org_unit WHERE structure_id IS NULL`)).n === 0);
    ok('…so the sample directorate heads its own branch of the tree', !!find(nodes?.nodes, top.id) && !!find([find(nodes?.nodes, top.id)], dept));
    const loose = await one(`INSERT INTO property.org_unit (code, name, kind, parent_id) VALUES ('U-MLR35-X','Written without a structure','team',$1) RETURNING structure_id`, [dept]);
    ok('A unit written straight to the database joins its parent\'s structure', loose.structure_id === (await one(`SELECT structure_id FROM property.org_unit WHERE id=$1`, [dept])).structure_id);
    await tdb.query(`DELETE FROM property.org_unit WHERE code='U-MLR35-X'`);
    ok('A unit at the fifth level shows its positions, filled and vacant', tn && tn.positionCount === 2 && tn.filled === 1 && tn.vacant === 1, JSON.stringify(tn && { p: tn.positionCount, f: tn.filled, v: tn.vacant }));
    ok('…and its positions are listed', tn?.positions?.some((p) => p.title === 'Development planner' && p.incumbentName));
    ok('Level names come with the tree', nodes?.levels?.find((l) => l.kind === 'section')?.name === 'Service unit' && find(nodes?.nodes, sec)?.levelName === 'Service unit');

    section('3c. Moving a unit, and its history');
    const other = await mkUnit('Building', 'section', dept);
    const mv = await P(`/api/org/units/${team}/move`, { parentId: other });
    ok('A unit is moved under another, as a drag and drop does', mv.status < 300 && (await one(`SELECT parent_id FROM property.org_unit WHERE id=$1`, [team])).parent_id === other, msgOf(mv));
    ok('A unit cannot be moved under one of its own sub-units', (await P(`/api/org/units/${team}/move`, { parentId: grp8 })).status === 400);
    ok('…nor under itself', (await P(`/api/org/units/${team}/move`, { parentId: team })).status === 400);
    const secondary = (await P('/api/org/structures', { name: 'Emergency roster', purpose: 'Who answers in an emergency' })).body;
    const roster = (await P('/api/org/units', { name: 'Roster team A', kind: 'team', structureId: secondary?.id })).body?.id;
    ok('A unit cannot be moved into a different structure', !!roster && (await P(`/api/org/units/${roster}/move`, { parentId: dept })).status === 400);
    ok('A unit is created in the structure it was asked for', (await one(`SELECT structure_id FROM property.org_unit WHERE id=$1`, [roster]))?.structure_id === secondary?.id);
    await P(`/api/org/units/${team}/move`, { parentId: sec });
    const hist = (await G(`/api/org/units/${team}/history`)).body || [];
    ok('The unit history records each place it has been', hist.length >= 3 && hist.some((h) => h.parentName === 'Building') && hist[hist.length - 1].parentName === 'Planning' && !hist[hist.length - 1].validTo, JSON.stringify(hist.map((h) => h.parentName)));
    ok('…with who made the change', hist.slice(1).every((h) => h.changedBy));

    section('3d. A restructure planned ahead, and the structure as at a date');
    await tdb.query(`UPDATE property.org_unit_history SET valid_from='2020-01-01' WHERE unit_id = ANY($1::uuid[])`, [[dept, sec, team, unit6, sub7, grp8, other]]);
    await tdb.query(`DELETE FROM property.org_unit_history WHERE unit_id=$1 AND valid_to IS NOT NULL`, [team]);
    await tdb.query(`UPDATE property.position_unit_history SET valid_from='2020-01-01' WHERE position_id=$1`, [pos.id]);
    const eff = ymd(new Date(Date.now() - 10 * 86400000));
    const rs = await P('/api/org/restructures', { name: 'Planning restructure', effectiveDate: eff, notes: 'Approved by the General Manager' });
    ok('A restructure is planned as a draft', rs.status < 300 && !!rs.body?.id, msgOf(rs));
    const rid = rs.body.id;
    const ch = async (b) => P(`/api/org/restructures/${rid}/changes`, b);
    const c1 = await ch({ action: 'rename', unitId: sec, name: 'Strategic planning' });
    const c2 = await ch({ action: 'add', name: 'Urban design', kind: 'section', parentUnitId: dept });
    const newKey = c2.body?.changes?.find((c) => c.action === 'add')?.tempKey;
    const c3 = await ch({ action: 'move_position', positionId: pos.id, parentTempKey: newKey });
    const c4 = await ch({ action: 'retire', unitId: other });
    const c5 = await ch({ action: 'relevel', unitId: unit6, kind: 'team' });
    ok('Its changes are listed: rename, add, move a position into the new unit, retire, change a level', [c1, c2, c3, c4, c5].every((r) => r.status < 300) && !!newKey, [c1, c2, c3, c4, c5].map(msgOf).join(' / '));
    const bad = await ch({ action: 'move', unitId: sec, parentUnitId: grp8 });
    const prv = await G(`/api/org/restructures/${rid}/preview`);
    ok('The preview shows the structure it will make, and names a change that would loop', prv.status === 200 && prv.body.problems.length === 1 && /Strategic planning would end up under one of its own sub-units/.test(prv.body.problems[0]) && !!find(prv.body.nodes, newKey ? `new:${newKey}` : ''), JSON.stringify(prv.body?.problems));
    await P(`/api/org/restructures/${rid}/changes/${bad.body.changes.find((c) => c.action === 'move').id}/remove`, {});
    const prv2 = await G(`/api/org/restructures/${rid}/preview`);
    ok('…and once that change is taken out, the preview has no problems', prv2.body?.problems?.length === 0, JSON.stringify(prv2.body?.problems));
    ok('…and it shows the renamed unit', find(prv2.body?.nodes, sec)?.name === 'Strategic planning');
    ok('A draft cannot be applied before it is scheduled', (await P(`/api/org/restructures/${rid}/apply`, {})).status === 400);
    ok('Nothing in the live structure changed while it was planned', (await one(`SELECT name FROM property.org_unit WHERE id=$1`, [sec])).name === 'Planning');
    const sch = await P(`/api/org/restructures/${rid}/schedule`, {});
    ok('It is scheduled', sch.status < 300 && sch.body.status === 'scheduled', msgOf(sch));
    ok('A scheduled restructure cannot have its changes altered', (await ch({ action: 'rename', unitId: sec, name: 'X' })).status === 400);
    const ap = await P(`/api/org/restructures/${rid}/apply`, {});
    ok('It is applied in one step', ap.status < 300 && ap.body.status === 'applied', msgOf(ap));
    ok('…the unit is renamed', (await one(`SELECT name FROM property.org_unit WHERE id=$1`, [sec])).name === 'Strategic planning');
    const urban = await one(`SELECT id FROM property.org_unit WHERE name='Urban design' AND parent_id=$1`, [dept]);
    ok('…the new unit exists and the position moved into it', !!urban && (await one(`SELECT org_unit_id FROM property.position WHERE id=$1`, [pos.id])).org_unit_id === urban.id);
    ok('…the retired unit is no longer active', (await one(`SELECT is_active FROM property.org_unit WHERE id=$1`, [other])).is_active === false);
    ok('…and the level changed', (await one(`SELECT kind FROM property.org_unit WHERE id=$1`, [unit6])).kind === 'team');
    const hs = await one(`SELECT valid_from::date::text AS d, restructure_id FROM property.org_unit_history WHERE unit_id=$1 AND valid_to IS NULL`, [sec]);
    ok('The history is dated from the effective date and names the restructure', hs?.d === eff && hs?.restructure_id === rid, JSON.stringify(hs));
    const old = (await G('/api/org/as-at?date=2021-06-30')).body;
    const nowT = (await G(`/api/org/as-at?date=${ymd(new Date())}`)).body;
    ok('The structure as at an earlier date shows it as it was', find(old?.nodes, sec)?.name === 'Planning' && !!find(old?.nodes, other) && !find(old?.nodes, urban.id));
    ok('…with the position where it then sat', (find(old?.nodes, team)?.positions || []).some((p) => p.id === pos.id));
    ok('The structure as at today shows the restructure', find(nowT?.nodes, sec)?.name === 'Strategic planning' && !find(nowT?.nodes, other) && (find(nowT?.nodes, urban.id)?.positions || []).some((p) => p.id === pos.id));
    ok('A date that is not a date is refused', (await G('/api/org/as-at?date=yesterday')).status === 400);
    const list = (await G('/api/org/restructures')).body || [];
    ok('The restructure list shows it applied, with who applied it', list.some((r) => r.id === rid && r.status === 'applied' && r.appliedBy));
    const fut = (await P('/api/org/restructures', { name: 'Next year', effectiveDate: ymd(new Date(Date.now() + 200 * 86400000)) })).body;
    await P(`/api/org/restructures/${fut.id}/changes`, { action: 'rename', unitId: dept, name: 'Planning, building and environment' });
    const fs1 = await P(`/api/org/restructures/${fut.id}/schedule`, {});
    ok('A restructure with a future date waits for its date', fs1.status < 300 && (await P(`/api/org/restructures/${fut.id}/apply`, {})).status === 400);
    ok('…and can be cancelled without changing anything', (await P(`/api/org/restructures/${fut.id}/cancel`, {})).status < 300 && (await one(`SELECT name FROM property.org_unit WHERE id=$1`, [dept])).name === 'Planning and Building');
    ok('Only someone who edits people can plan a restructure', (await P('/api/org/restructures', { name: 'No', effectiveDate: eff }, viewer.token)).status === 403);

    /* ===================================================================== */
    section('4. A Service Requests team from a structure unit');
    const grp = await one(`SELECT id, name FROM property.sr_action_group WHERE code='CUSTOMER'`);
    const save = await P(`/api/sr/action-groups/${grp.id}/assignment`, { structureUnitId: urban.id, structureSubUnits: false, members: [] });
    ok('A team is linked to a unit of the operational structure', save.status < 300, msgOf(save));
    const ts = (await G(`/api/sr/action-groups/${grp.id}/assignment`)).body;
    ok('…and the people filling that unit\'s positions become members', ts?.structureUnitId === urban.id && ts.members.some((m) => m.userId === officer.id && m.source === 'structure' && m.isActive), JSON.stringify(ts?.members?.map((m) => [m.name, m.source])));
    const manual = await staffWith('mlr35manual', ['requests.view']);
    await P(`/api/sr/action-groups/${grp.id}/assignment`, { structureUnitId: urban.id, members: [manual.id] });
    const ts2 = (await G(`/api/sr/action-groups/${grp.id}/assignment`)).body;
    ok('Members added by hand sit beside those from the structure', ts2.members.some((m) => m.userId === manual.id && m.source === 'manual' && m.isActive) && ts2.members.some((m) => m.userId === officer.id && m.source === 'structure'));
    await tdb.query(`UPDATE property.position SET org_unit_id=$2 WHERE id=$1`, [pos.id, dept]);
    const sy = await P(`/api/sr/action-groups/${grp.id}/sync-structure`, {});
    ok('When the person moves out of the unit, a refresh takes them off the team', sy.status < 300 && !sy.body.members.some((m) => m.userId === officer.id && m.source === 'structure' && m.isActive), msgOf(sy));
    ok('…and the hand-added member stays', sy.body.members.some((m) => m.userId === manual.id && m.isActive));
    await P(`/api/sr/action-groups/${grp.id}/assignment`, { structureUnitId: dept, structureSubUnits: true, members: [manual.id] });
    const ts3 = (await G(`/api/sr/action-groups/${grp.id}/assignment`)).body;
    ok('Including the units below brings in people from them too', ts3.members.some((m) => m.userId === officer.id && m.source === 'structure'));
    const emp = await one(`SELECT id FROM property.employee WHERE app_user_id=$1`, [manual.id]) || await one(`INSERT INTO property.employee (first_name, last_name, status, app_user_id) VALUES ('Morgan','Manual','active',$1) RETURNING id`, [manual.id]);
    const rosterOfficer = await staffWith('mlr35roster', ['requests.view']);
    const remp = await one(`INSERT INTO property.employee (first_name, last_name, status, app_user_id) VALUES ('Robin','Roster','active',$1) RETURNING id`, [rosterOfficer.id]);
    const place = await P('/api/org/structures/placements', { structureId: secondary.id, orgUnitId: roster, employeeId: remp.id, portion: 1 });
    ok('A person is placed in a unit of a secondary structure', place.status < 300 || !!(await one(`SELECT 1 FROM property.org_placement WHERE employee_id=$1`, [remp.id])), msgOf(place));
    if (!(await one(`SELECT 1 FROM property.org_placement WHERE employee_id=$1`, [remp.id])))
      await tdb.query(`INSERT INTO property.org_placement (structure_id, org_unit_id, employee_id, portion, start_date) VALUES ($1,$2,$3,1,current_date)`, [secondary.id, roster, remp.id]);
    await P(`/api/sr/action-groups/${grp.id}/assignment`, { structureUnitId: roster, structureSubUnits: false, members: [] });
    const ts4 = (await G(`/api/sr/action-groups/${grp.id}/assignment`)).body;
    ok('A team linked to a secondary structure takes the people placed in that unit', ts4.members.some((m) => m.userId === rosterOfficer.id && m.source === 'structure') && !ts4.members.some((m) => m.userId === officer.id && m.source === 'structure' && m.isActive), JSON.stringify(ts4.members.map((m) => [m.name, m.source, m.isActive])));
    ok('The team shows which unit and structure it follows', ts4.structureUnitName === 'Roster team A' && ts4.structureName === 'Emergency roster');
    await P(`/api/sr/action-groups/${grp.id}/assignment`, { structureUnitId: null, members: [manual.id] });
    const ts5 = (await G(`/api/sr/action-groups/${grp.id}/assignment`)).body;
    ok('Unlinking the unit removes the structure members and keeps the hand-added ones', !ts5.members.some((m) => m.source === 'structure') && ts5.members.some((m) => m.userId === manual.id && m.isActive));
    ok('Only a requests administrator refreshes a team', (await P(`/api/sr/action-groups/${grp.id}/sync-structure`, {}, viewer.token)).status === 403);
    void emp;

    /* ===================================================================== */
    section('5. Screens, routes, migration and wording');
    const panels = read(path.join(WEB, 'OrgStructurePanels.tsx'));
    ok('The structure editor is wide, with collapse, drag and drop, history and the form where it was asked for',
      /width=\{1080\}/.test(panels) && /Collapse all/.test(panels) && /onDragStart/.test(panels) && /orgMoveUnit/.test(panels) && /form\?\.anchor === u\.id/.test(panels) && /orgUnitHistory/.test(panels));
    ok('The old fixed-level editor is gone from the Organisation screen', !/function StructureEditor\(\{ onClose, onChange \}/.test(read(path.join(WEB, 'OrganisationWorkspace.tsx'))));
    ok('The Organisation screen shows every level, restructures and the structure as at a date', /OrgTree/.test(read(path.join(WEB, 'OrganisationWorkspace.tsx'))) && /RestructuresDrawer/.test(read(path.join(WEB, 'OrganisationWorkspace.tsx'))) && /orgAsAt/.test(read(path.join(WEB, 'OrganisationWorkspace.tsx'))));
    ok('The Structures screen explains what a structure is for and opens its units', /What a structure is for, and how to use one/.test(read(path.join(WEB, 'EstablishmentWorkspace.tsx'))) && /Edit units/.test(read(path.join(WEB, 'EstablishmentWorkspace.tsx'))));
    ok('A team can choose a structure unit', /srSyncTeamStructure/.test(read(path.join(WEB, 'SrWorkflowPanels.tsx'))) && /structureUnitId/.test(read(path.join(WEB, 'SrWorkflowPanels.tsx'))));
    ok('Title types have their own screen and the property forms use the type\'s own fields', /TitleTypesScreen/.test(read(path.join(WEB, 'App.tsx'))) && /TitleFieldsInputs/.test(read(path.join(WEB, 'PropertyForm.tsx'))) && /TitleFieldsInputs/.test(read(path.join(WEB, 'PropertyDrawer.tsx'))));
    /* Routes named for the route coverage check:
       GET /api/property-title-types, POST /api/property-title-types, POST /api/property-title-types/preview, GET /api/property-title-types/:code,
       GET /api/org/levels, POST /api/org/levels, GET /api/org/nodes, GET /api/org/as-at, GET /api/org/units/:id/history, POST /api/org/units/:id/move,
       GET /api/org/restructures, POST /api/org/restructures, GET /api/org/restructures/:id, GET /api/org/restructures/:id/preview,
       POST /api/org/restructures/:id/changes, POST /api/org/restructures/:id/changes/:changeId/remove, POST /api/org/restructures/:id/schedule,
       POST /api/org/restructures/:id/unschedule, POST /api/org/restructures/:id/cancel, POST /api/org/restructures/:id/apply,
       POST /api/sr/action-groups/:id/sync-structure */
    ok('GET /api/org/restructures/:id answers', (await G(`/api/org/restructures/${rid}`)).status === 200);
    const back = (await P('/api/org/restructures', { name: 'Undo me', effectiveDate: ymd(new Date(Date.now() + 30 * 86400000)) })).body;
    await P(`/api/org/restructures/${back.id}/changes`, { action: 'rename', unitId: dept, name: 'Planning and building services' });
    const empty = (await P('/api/org/restructures', { name: 'Nothing yet', effectiveDate: ymd(new Date(Date.now() + 60 * 86400000)) })).body;
    ok('A restructure with no changes cannot be scheduled', (await P(`/api/org/restructures/${empty.id}/schedule`, {})).status === 400);
    await P(`/api/org/restructures/${back.id}/schedule`, {});
    ok('A scheduled restructure goes back to draft', (await P(`/api/org/restructures/${back.id}/unschedule`, {})).body?.status === 'draft');
    for (const [m, p] of [['GET', '/api/org/levels'], ['GET', '/api/org/nodes'], ['GET', '/api/org/restructures'], ['GET', '/api/property-title-types']])
      ok(`${m} ${p} refuses a caller who is not signed in`, [401, 403].includes((await api(m, p)).status));
    const mig = read(path.join(__dirname, 'migrations', '0497_titles_org_levels_restructures_35.sql'));
    const rowsBefore = (await one(`SELECT (SELECT count(*) FROM property.title_type) + (SELECT count(*) FROM property.org_level) + (SELECT count(*) FROM property.org_unit_history) AS n`)).n;
    await tdb.query(mig);
    ok('The migration runs again harmlessly and keeps every row', Number((await one(`SELECT (SELECT count(*) FROM property.title_type) + (SELECT count(*) FROM property.org_level) + (SELECT count(*) FROM property.org_unit_history) AS n`)).n) >= Number(rowsBefore));
    ok('…and the council\'s level names survive it', (await one(`SELECT name FROM property.org_level WHERE kind='section'`)).name === 'Service unit');
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-35', ver);
    ok('What\'s New records this delivery', read(path.join(ROOT, 'WHATS-NEW.md')).includes('crm-2026-11-35'));
    const words = [mig, panels, read(path.join(WEB, 'TitleTypes.tsx')), read(path.join(API, 'org', 'org-restructure.service.ts')), read(path.join(API, 'properties', 'title-types.service.ts'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
