#!/usr/bin/env node
/* =============================================================================
 * Build 48: the Org Structure everywhere (Changes for Claude version 12).
 *
 * A throwaway database and the API started on it. Email stays off, so every
 * send is logged as off and nothing leaves the building.
 *
 * =========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr48';
const PORT = 5578;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr48-keyring-${process.pid}.json`);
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
  if (!process.env.MLR48_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}


/* ---- 1. THE SOURCE -------------------------------------------------------- */
section('1. The source');
{
  const mig = read('db/migrations/0510_org_structure_everywhere_48.sql').replace(/--[^\n]*/g, '');
  ok('The migration only adds and updates', !/\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(mig));
  const sr = read('apps/web/src/ServiceRequestsWorkspace.tsx');
  ok('The request type screen no longer offers the Service Requests structure', !/units kept on Service Requests/.test(sr) && !/id="sr-structure"/.test(sr));
  ok('…its Directorate, Department, Section and Team are read-only, from the Responsible Officer', /id="sr-type-dept" className="lg-input" readOnly/.test(sr) && /from where their position sits in the Org Structure/.test(sr));
  ok('The dashboard filters by the levels of the Org Structure, not Division and Team', !/sr-dash-div/.test(sr) && /sr-dash-\$\{slot\}/.test(sr));
  ok('The register has Directorate, Section and Team columns beside Department', /key: 'directorate', label: 'Directorate'/.test(sr) && /key: 'team', label: 'Team'/.test(sr));
  const crm = read('apps/web/src/CrmScreens.tsx');
  ok('The escalation screen chooses a unit of the Org Structure, not a team', /Anywhere in the Org Structure/.test(crm) && !/>Any team</.test(crm));
  ok('Action groups take a unit of the Org Structure', /Org Structure unit/.test(read('apps/web/src/UserAdmin.tsx')));
  const svc = read('apps/api/src/servicerequests/sr.service.ts');
  ok('Service Requests read no Service Requests unit any more', !/JOIN property\.sr_org_unit/.test(svc) && !/JOIN property\.sr_org_unit/.test(read('apps/api/src/servicerequests/sla.service.ts')));
  const ld = read('apps/api/src/migration/loaders.sr-config.ts');
  ok('The workbook loads a Responsible Officer and an Org Structure unit', /code: 'responsibleOfficer'/.test(ld) && /code: 'structureUnitCode'/.test(ld));
  ok('Procurement sends an order for approval up the Org Structure', /send-for-approval/.test(read('apps/api/src/procurement/procurement.controller.ts')) && /Send for approval/.test(read('apps/web/src/ProcurementWorkspace.tsx')));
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
      stdio: process.env.MLR48_LOG ? ['ignore', fs.openSync(process.env.MLR48_LOG, 'w'), fs.openSync(process.env.MLR48_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  const row = async (q, p = []) => (await tdb.query(q, p)).rows[0];
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;

    /* ---- THE ORG STRUCTURE, as People & Payroll would hold it ------------ */
    const op = await val(`SELECT property.operational_structure()`);
    const infra = await val(`SELECT id FROM property.org_unit WHERE structure_id=$1 AND name='Infrastructure'`, [op]);
    const envDir = await val(`SELECT id FROM property.org_unit WHERE structure_id=$1 AND name='Environment & Planning'`, [op]);
    const dirInfraPos = await val(`SELECT id FROM property.position WHERE title='Director Infrastructure'`);
    const dirEnvPos = await val(`SELECT id FROM property.position WHERE title='Director Environment & Planning'`);
    const unit = async (code, name, kind, parent) => val(`INSERT INTO property.org_unit (code, name, kind, parent_id, structure_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [code, name, kind, parent, op]);
    const WORKS = await unit('WORKS48', 'Works & Operations', 'branch', infra);
    const ROADS = await unit('ROADS48', 'Roads', 'section', WORKS);
    const CREW = await unit('CREW48', 'Roads Crew', 'team', ROADS);
    const RANGERS = await unit('RANGE48', 'Rangers & Compliance', 'branch', envDir);
    const position = async (num, title, u, up, limit) => val(`INSERT INTO property.position (position_number, title, org_unit_id, reports_to_id, purchase_limit, is_manager) VALUES ($1,$2,$3,$4,$5,true) RETURNING id`, [num, title, u, up, limit]);
    const pMgr = await position('P48-1', 'Manager Works & Operations', WORKS, dirInfraPos, 20000);
    const pCoord = await position('P48-2', 'Coordinator Roads', ROADS, pMgr, 2000);
    const pOff = await position('P48-3', 'Roads Officer', CREW, pCoord, 500);
    const pRanger = await position('P48-4', 'Ranger', RANGERS, dirEnvPos, 500);
    await tdb.query(`UPDATE property.org_unit SET manager_position_id=$2 WHERE id=$1`, [WORKS, pMgr]);
    await tdb.query(`UPDATE property.org_unit SET manager_position_id=$2 WHERE id=$1`, [ROADS, pCoord]);
    await tdb.query(`UPDATE property.position SET purchase_limit=200000 WHERE id=$1`, [dirInfraPos]);
    const role = (await api('POST', '/api/roles', { name: 'Works officer (fixture)', permissions: ['requests.view', 'requests.edit', 'procurement.view', 'procurement.edit', 'approvals.view', 'approvals.edit'] }, gloria)).body?.id;
    const staff = {};
    for (const [u, name, pos] of [['mwork', 'Morgan Works', pMgr], ['rcoord', 'Riley Coord', pCoord], ['roff', 'Robin Roads', pOff], ['ranger', 'Rae Ranger', pRanger]]) {
      await api('POST', '/api/users', { username: u, password: 'copper-kettle-marigold-4', displayName: name, email: `${u}@council.example`, roleId: role, mustChangePassword: false }, gloria);
      const uid = await val(`SELECT id FROM platform.app_user WHERE username=$1`, [u]);
      await tdb.query(`UPDATE platform.app_user SET email=$2 WHERE id=$1`, [uid, `${u}@council.example`]);
      const [fn, ln] = name.split(' ');
      await tdb.query(`INSERT INTO property.employee (employee_number, first_name, last_name, email, position_id, app_user_id, status, start_date) VALUES ($1,$2,$3,$4,$5,$6,'active','2025-01-01')`, [`E48-${u}`, fn, ln, `${u}@council.example`, pos, uid]);
      staff[u] = { id: uid, token: (await api('POST', '/api/auth/login', { username: u, password: 'copper-kettle-marigold-4' })).body?.token };
    }
    /* The Director of Infrastructure signs in too, to approve the larger order. */
    const peterEmp = await val(`SELECT id FROM property.employee WHERE position_id=$1`, [dirInfraPos]);
    await api('POST', '/api/users', { username: 'peterv', password: 'copper-kettle-marigold-4', displayName: 'Peter Vasquez', email: 'peterv@council.example', roleId: await val(`SELECT id FROM platform.app_role WHERE code='administrator'`), mustChangePassword: false }, gloria);
    const peterUid = await val(`SELECT id FROM platform.app_user WHERE username='peterv'`);
    await tdb.query(`UPDATE property.employee SET app_user_id=$2, email='peterv@council.example' WHERE id=$1`, [peterEmp, peterUid]);
    const peter = (await api('POST', '/api/auth/login', { username: 'peterv', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('Staff with positions in the Org Structure sign in', !!gloria && !!peter && Object.values(staff).every((x) => x.token));

    section('2. The units Service Requests use are the Org Structure');
    const units = (await api('GET', '/api/sr/org-units', null, gloria)).body || [];
    ok('The units are the Org Structure\'s', units.some((u) => u.name === 'Works & Operations' && u.levelName === 'Department' && u.slot === 'department') && units.some((u) => u.name === 'Roads Crew' && u.slot === 'team'));
    ok('…and none of the old Service Requests units', !units.some((u) => ['City Services', 'Digital, Information and Customer'].includes(u.name)));
    const crewU = units.find((u) => u.id === CREW);
    ok('Each unit knows the units above it', crewU && crewU.directorateId === infra && crewU.departmentId === WORKS && crewU.sectionId === ROADS && /Infrastructure > Works & Operations > Roads > Roads Crew/.test(crewU.path), JSON.stringify(crewU));
    const st = (await api('GET', '/api/sr/structure', null, gloria)).body;
    ok('The levels are named as People & Payroll names them', (st.levels || []).map((l) => l.name).join(',') === 'Directorate,Department,Section,Team' && st.structureId === op);
    await tdb.query(`UPDATE property.org_level SET name='Division' WHERE kind='directorate'`);
    ok('…and a renamed level is renamed here too', ((await api('GET', '/api/sr/structure', null, gloria)).body.levels || [])[0]?.name === 'Division');
    await tdb.query(`UPDATE property.org_level SET name='Directorate' WHERE kind='directorate'`);

    section('3. A request type takes its place from its Responsible Officer');
    const off = ((await api('GET', '/api/sr/structure/officers?q=robin', null, gloria)).body || [])[0];
    ok('The Responsible Officer lookup shows where each person sits', off && off.id === staff.roff.id && off.directorate === 'Infrastructure' && off.department === 'Works & Operations' && off.section === 'Roads' && off.team === 'Roads Crew', JSON.stringify(off));
    const type = await row(`SELECT t.* FROM property.sr_request_type t WHERE t.is_active AND t.kind='service' AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) ORDER BY t.name LIMIT 1`);
    await tdb.query(`UPDATE property.sr_action_group SET assignment_method='queue' WHERE id=$1`, [type.action_group_id]);
    const types0 = (await api('GET', '/api/sr/types', null, gloria)).body || [];
    const t0 = types0.find((t) => t.id === type.id);
    let r = await api('POST', '/api/sr/types', { ...t0, id: type.id, responsibleOfficerId: staff.roff.id, divisionId: '00000000-0000-0000-0000-000000000000' }, gloria);
    ok('Choosing the officer saves the type (a stray old Division is ignored)', r.status < 300, msg(r));
    let t1 = ((await api('GET', '/api/sr/types', null, gloria)).body || []).find((t) => t.id === type.id);
    ok('…and fills its Directorate, Department, Section and Team from the officer\'s position', t1.directorate === 'Infrastructure' && t1.department === 'Works & Operations' && t1.section === 'Roads' && t1.team === 'Roads Crew' && t1.structureUnitId === CREW, JSON.stringify({ d: t1.directorate, dep: t1.department, s: t1.section, t: t1.team }));
    ok('…with the officer\'s email as the responsible email', t1.responsibleEmail === 'roff@council.example');
    const nopos = await val(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active) VALUES ('nopos48','nopos48@council.example','No Position',crypt('x',gen_salt('bf',4)),$1,true) RETURNING id`, [role]);
    r = await api('POST', '/api/sr/types', { ...t1, responsibleOfficerId: nopos }, gloria);
    ok('Someone with no position in the Org Structure cannot be the Responsible Officer', r.status === 400 && /no position in the Org Structure/.test(msg(r)), msg(r));
    await api('POST', '/api/sr/types', { ...t1, responsibleOfficerId: staff.roff.id }, gloria);

    section('4. A request carries it: Department and Officer in the register');
    const prop = await val(`SELECT id FROM property.property ORDER BY created_at LIMIT 1`);
    r = await api('POST', '/api/sr/requests', { typeId: type.id, description: 'Pothole outside the shops', propertyId: prop, locationKind: 'property' }, gloria);
    const sr1 = r.body?.id;
    ok('Staff lodge a request', r.status < 300 && !!sr1, msg(r));
    let det = (await api('GET', `/api/sr/requests/${sr1}`, null, gloria)).body;
    ok('Its Department is the Responsible Officer\'s department in the Org Structure', det.department === 'Works & Operations' && /Infrastructure > Works & Operations > Roads > Roads Crew/.test(det.structurePath || ''), JSON.stringify({ d: det.department, p: det.structurePath }));
    ok('With nobody in the team taking it, it is allocated to the Responsible Officer', det.officerUserId === staff.roff.id && det.officer === 'Robin Roads', JSON.stringify({ o: det.officer }));
    ok('…and the history says why', Number(await val(`SELECT count(*) FROM property.sr_status_history WHERE request_id=$1 AND note LIKE '%the Responsible Officer for%'`, [sr1])) === 1);
    const list = (await api('GET', '/api/sr/requests?scope=all', null, gloria)).body || [];
    const lr = list.find((x) => x.id === sr1);
    ok('The register shows the Department and the Officer, and the levels around them', lr && lr.department === 'Works & Operations' && lr.officer === 'Robin Roads' && lr.directorate === 'Infrastructure' && lr.section === 'Roads' && lr.team === 'Roads Crew');
    await tdb.query(`UPDATE property.service_request SET officer_name=NULL WHERE id=$1`, [sr1]);
    ok('…and the Officer is shown even where the name was never copied onto the request', ((await api('GET', `/api/sr/requests/${sr1}`, null, gloria)).body || {}).officer === 'Robin Roads');
    const sr2 = (await api('POST', '/api/sr/requests', { typeId: type.id, description: 'Second pothole', propertyId: prop, locationKind: 'property' }, gloria)).body?.id;
    await tdb.query(`UPDATE property.service_request SET officer_user_id=NULL, officer_name=NULL, officer_email=NULL WHERE id=$1`, [sr2]);
    /* Any insert takes the unit, however it is made (the resident app, a loader). */
    const sr3 = await val(`INSERT INTO property.service_request (reference_number, type_id, description, status_id, received_date, lodged_by) VALUES ('T48-1', $1, 'Inserted directly', (SELECT id FROM property.sr_status WHERE code='received'), now(), 'customer') RETURNING id`, [type.id]);
    ok('A request however it is made takes its type\'s unit', await val(`SELECT structure_unit_id FROM property.service_request WHERE id=$1`, [sr3]) === CREW);

    /* A resident's own request takes its unit, and the resident is never shown where it sits inside the council. */
    const cust = await row(`SELECT c.id, c.email, r.property_id FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id WHERE r.is_current AND c.is_active AND c.email IS NOT NULL ORDER BY c.id LIMIT 1`);
    await tdb.query(`DELETE FROM property.portal_account WHERE lower(email)=lower($1)`, [cust.email]);
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,$2, crypt('Resident!1', gen_salt('bf',10)), true, now())`, [cust.id, cust.email]);
    const res = (await api('POST', '/api/portal/login', { email: cust.email, password: 'Resident!1' })).body?.token;
    await tdb.query(`UPDATE property.sr_request_type SET is_public=true WHERE id=$1`, [type.id]);
    r = await api('POST', '/api/portal/service-requests', { typeId: type.id, description: 'Pothole near my driveway', propertyId: cust.property_id, locationKind: 'property' }, res);
    const srP = r.body?.id;
    ok('A resident\'s request takes the unit of its type', r.status < 300 && await val(`SELECT structure_unit_id FROM property.service_request WHERE id=$1`, [srP]) === CREW, msg(r));
    const pd = (await api('GET', `/api/portal/service-requests/${srP}`, null, res)).body || {};
    const pl = ((await api('GET', '/api/portal/service-requests', null, res)).body || []).find((x) => x.id === srP) || {};
    ok('…and the resident is never shown where it sits in the Org Structure, or who has it', [pd, pl].every((x) => !('structurePath' in x) && !('directorate' in x) && !('department' in x) && !('officer' in x) && !('structureUnitId' in x)), JSON.stringify(Object.keys(pd)));

    section('5. The dashboard, the filters and the breakdowns');
    const dsh = (u) => api('GET', `/api/sr/dashboard?unitId=${u}`, null, gloria).then((x) => x.body);
    const dInfra = await dsh(infra), dRangers = await dsh(RANGERS), dAll = (await api('GET', '/api/sr/dashboard', null, gloria)).body;
    ok('Choosing a Directorate takes in everything under it', Number(dInfra.kpis.total) >= 3, JSON.stringify(dInfra.kpis));
    ok('…and another Department shows none of it', Number(dRangers.kpis.total) === 0);
    ok('…and the whole board counts more than one Directorate does', Number(dAll.kpis.total) > Number(dInfra.kpis.total));
    ok('The board breaks requests down by the Department level', (dInfra.byTeam || []).some((x) => x.id === WORKS && x.name === 'Works & Operations' && x.total >= 3), JSON.stringify(dInfra.byTeam));
    ok('The older names for the filter still work', Number((await api('GET', `/api/sr/dashboard?divisionId=${infra}`, null, gloria)).body.kpis.total) === Number(dInfra.kpis.total));
    const bd = async (by) => ((await api('GET', `/api/sr/breakdown?by=${by}`, null, gloria)).body || []).map((x) => x.name);
    ok('The breakdowns are by Directorate, Department, Section and Team', (await bd('division')).includes('Infrastructure') && (await bd('department')).includes('Works & Operations') && (await bd('section')).includes('Roads') && (await bd('team')).includes('Roads Crew'));
    const drill = (await api('GET', `/api/sr/breakdown/requests?by=department&value=${encodeURIComponent('Works & Operations')}`, null, gloria)).body || [];
    ok('…and a slice opens to its requests', drill.some((x) => x.id === sr1));
    const byUnit = (await api('GET', `/api/sr/requests?scope=all&unitId=${ROADS}`, null, gloria)).body || [];
    ok('The register can be scoped to a unit and the units under it', byUnit.some((x) => x.id === sr1) && byUnit.every((x) => x.structureUnitId === ROADS || x.structureUnitId === CREW));

    section('6. Who sees which request follows the Org Structure');
    await api('POST', '/api/sr/structure', { restrictVisibility: true }, gloria);
    const sees = async (u) => ((await api('GET', '/api/sr/requests?scope=all', null, staff[u].token)).body || []).map((x) => x.id);
    const rOff = await sees('roff'), rCoord = await sees('rcoord'), rMgr = await sees('mwork'), rRanger = await sees('ranger');
    ok('An officer sees the requests allocated to them', rOff.includes(sr1) && !rOff.includes(sr2));
    ok('The manager of the Section sees every request in it, allocated or not', rCoord.includes(sr1) && rCoord.includes(sr2));
    ok('The manager of the Department sees them too, through the units under theirs', rMgr.includes(sr1) && rMgr.includes(sr2) && rMgr.includes(sr3));
    ok('Someone elsewhere in the Org Structure sees none of them', ![sr1, sr2, sr3].some((x) => rRanger.includes(x)));
    const myTeam = ((await api('GET', '/api/sr/requests?scope=my-team', null, staff.mwork.token)).body || []).map((x) => x.id);
    ok('My Team\'s Requests is the people who report up to me and the units I manage', myTeam.includes(sr1) && myTeam.includes(sr2));
    const dMgr = (await api('GET', '/api/sr/dashboard', null, staff.mwork.token)).body, dRng = (await api('GET', '/api/sr/dashboard', null, staff.ranger.token)).body;
    ok('The dashboard counts only what each officer may see', Number(dMgr.kpis.total) >= 3 && Number(dRng.kpis.total) === 0);
    await api('POST', '/api/sr/structure', { restrictVisibility: false }, gloria);

    section('7. Escalation goes up the Org Structure');
    r = await api('POST', '/api/sr/sla/rules', { name: 'Works', structureUnitId: WORKS, escalateAfterHours: 1, followStructure: true }, gloria);
    ok('An escalation rule is limited to a unit of the Org Structure', r.status < 300, msg(r));
    const oldUnit = await val(`SELECT id FROM property.sr_org_unit LIMIT 1`);
    ok('…and an old Service Requests unit is refused', (await api('POST', '/api/sr/sla/rules', { name: 'Old', structureUnitId: oldUnit }, gloria)).status === 400);
    const cfg = (await api('GET', '/api/sr/sla/config', null, gloria)).body;
    ok('The rules list shows where in the Org Structure each applies', (cfg.rules || []).some((x) => x.name === 'Works' && /Works & Operations/.test(x.structurePath || '') && x.followStructure === true));
    await tdb.query(`UPDATE property.service_request SET due_date=now() - interval '3 hours', received_date=now() - interval '10 days', sla_business=false WHERE id=$1`, [sr1]);
    await api('POST', '/api/sr/sla/settings', { isEnabled: true }, gloria);
    await api('POST', '/api/sr/sla/sweep', {}, gloria);
    const breach = await row(`SELECT recipients FROM property.sr_sla_event WHERE request_id=$1 AND target='resolution' AND kind='breach'`, [sr1]);
    const rec = (breach?.recipients || []).map(String);
    ok('A breach is told to the officer, their manager and the manager of the unit', rec.includes('roff@council.example') && rec.includes('rcoord@council.example'), JSON.stringify(rec));
    await tdb.query(`UPDATE property.sr_sla_event SET fired_at=now() - interval '2 hours' WHERE request_id=$1 AND kind='breach'`, [sr1]);
    await api('POST', '/api/sr/sla/sweep', {}, gloria);
    const esc = await row(`SELECT recipients FROM property.sr_sla_event WHERE request_id=$1 AND target='resolution' AND kind='escalation'`, [sr1]);
    ok('…and an escalation goes to the manager above them', (esc?.recipients || []).map(String).includes('mwork@council.example'), JSON.stringify(esc?.recipients));

    section('8. Teams belong to a unit of the Org Structure');
    r = await api('POST', '/api/sr/action-groups', { name: 'Roads crew team', email: 'roads@council.example', structureUnitId: CREW }, gloria);
    ok('An action group takes a unit of the Org Structure', r.status < 300, msg(r));
    ok('…and the people in that unit become its members', Number(await val(`SELECT count(*) FROM property.sr_action_group_member WHERE group_id=$1 AND user_id=$2 AND is_active`, [r.body.id, staff.roff.id])) === 1);
    const ag = ((await api('GET', '/api/sr/action-groups', null, gloria)).body || []).find((g) => g.id === r.body.id);
    ok('…and the list shows where it sits', ag && /Roads Crew/.test(ag.structurePath || ''));
    ok('An old Service Requests unit is refused for a team', (await api('POST', '/api/sr/action-groups', { name: 'Old team', structureUnitId: oldUnit }, gloria)).status === 400);

    section('9. The type follows its officer through the Org Structure');
    const fin = await val(`SELECT id FROM property.sr_status WHERE is_final LIMIT 1`);
    const srDone = (await api('POST', '/api/sr/requests', { typeId: type.id, description: 'Already fixed', propertyId: prop, locationKind: 'property' }, gloria)).body?.id;
    await tdb.query(`UPDATE property.service_request SET finalised_date=now(), status_id=$2 WHERE id=$1`, [srDone, fin]);
    await api('POST', '/api/sr/types', { ...t1, responsibleOfficerId: staff.ranger.id }, gloria);
    ok('A new Responsible Officer moves the type, and its open requests, to their department', await val(`SELECT structure_unit_id FROM property.service_request WHERE id=$1`, [sr2]) === RANGERS && await val(`SELECT structure_unit_id FROM property.sr_request_type WHERE id=$1`, [type.id]) === RANGERS);
    ok('…while a finalised request keeps where it was', await val(`SELECT structure_unit_id FROM property.service_request WHERE id=$1`, [srDone]) === CREW);
    await tdb.query(`UPDATE property.position SET org_unit_id=$2 WHERE id=$1`, [pRanger, ROADS]);
    await tdb.query(`SELECT property.sr_refresh_structure_units()`);
    ok('When the officer\'s position moves in the Org Structure, the type follows it', await val(`SELECT structure_unit_id FROM property.sr_request_type WHERE id=$1`, [type.id]) === ROADS);

    const two = (await tdb.query(`SELECT id FROM property.sr_request_type WHERE kind='service' AND id<>$1 ORDER BY name LIMIT 2`, [type.id])).rows.map((x) => x.id);
    r = await api('POST', '/api/sr/types/bulk', { ids: two, field: 'responsibleOfficerId', value: staff.mwork.id }, gloria);
    ok('Many request types can be given a Responsible Officer at once', r.status < 300 && r.body.changed === 2, msg(r));
    ok('…and each takes its place in the Org Structure from them', Number(await val(`SELECT count(*) FROM property.sr_request_type WHERE id = ANY($1::uuid[]) AND structure_unit_id=$2 AND responsible_email='mwork@council.example'`, [two, WORKS])) === 2);
    ok('…but not from someone with no position in it', (await api('POST', '/api/sr/types/bulk', { ids: two, field: 'responsibleOfficerId', value: nopos }, gloria)).status === 400);

    section('10. Procurement follows the Org Structure');
    const ps = (await api('GET', '/api/procurement/settings', null, gloria)).body;
    ok('Requisitions and orders go through Approvals', ps.requisitionApproval === true && ps.poApproval === true);
    const acc = await val(`SELECT id FROM property.gl_account WHERE code='5810'`);
    const cred = (await api('POST', '/api/ap/creditors', { name: 'Road Supplies Pty Ltd', abn: '53004085616', email: 'sales@roadsupplies.example', paymentMethod: 'eft', bankBsb: '062-000', bankAccount: '12345678' }, gloria)).body?.id;
    let rq = await api('POST', '/api/procurement/requisitions', { title: 'Cold mix', suggestedCreditorId: cred, lines: [{ description: 'Cold mix bags', quantity: 20, unitPrice: 100, accountId: acc }] }, staff.roff.token);
    const rqd = (await api('GET', `/api/procurement/requisitions/${rq.body?.id}`, null, gloria)).body;
    ok('A requisition is for the unit its raiser sits in', rqd.orgUnitId === CREW && rqd.departmentName === 'Works & Operations', JSON.stringify({ u: rqd.orgUnitId, d: rqd.departmentName }));
    r = await api('POST', `/api/procurement/requisitions/${rq.body?.id}/submit`, {}, staff.roff.token);
    const rqa = await row(`SELECT a.approver_position_id FROM property.purchase_requisition q JOIN property.approval_request a ON a.id=q.approval_id WHERE q.id=$1`, [rq.body?.id]);
    ok('…and its approval goes up the Org Structure to a position whose limit covers it', r.status < 300 && rqa?.approver_position_id === pMgr, msg(r));
    const mkPo = async (qty) => (await api('POST', '/api/procurement/orders', { creditorId: cred, lines: [{ description: 'Gravel', quantity: qty, unitPrice: 100, accountId: acc }] }, staff.roff.token)).body?.id;
    const po1 = await mkPo(10);
    r = await api('POST', `/api/procurement/orders/${po1}/send-for-approval`, {}, staff.roff.token);
    ok('An order is sent for approval up the Org Structure', r.status < 300 && r.body.approverPosition === 'Coordinator Roads', msg(r));
    const a1 = await val(`SELECT approval_id FROM property.purchase_order WHERE id=$1`, [po1]);
    ok('…once', (await api('POST', `/api/procurement/orders/${po1}/send-for-approval`, {}, staff.roff.token)).status === 400);
    r = await api('POST', `/api/approvals/${a1}/approve`, {}, staff.rcoord.token);
    ok('When it is approved in Approvals, the order is approved', r.status < 300 && await val(`SELECT status FROM property.purchase_order WHERE id=$1`, [po1]) === 'approved', msg(r));
    const po2 = await mkPo(30);
    r = await api('POST', `/api/procurement/orders/${po2}/send-for-approval`, {}, staff.roff.token);
    ok('A larger order goes past a limit that does not cover it, to one that does', r.status < 300 && r.body.approverPosition === 'Manager Works & Operations', msg(r));
    const pod = (await api('GET', `/api/procurement/orders/${po2}`, null, gloria)).body;
    ok('…and the order shows where its approval is', pod.approvalReference === r.body.approval && pod.approverPosition === 'Manager Works & Operations' && pod.approverName === 'Morgan Works');
    r = await api('POST', `/api/procurement/orders/${po2}/approve`, {}, peter);
    ok('Approved directly by someone with the authority, the waiting request is withdrawn', r.status < 300 && await val(`SELECT status FROM property.approval_request WHERE id=(SELECT approval_id FROM property.purchase_order WHERE id=$1)`, [po2]) === 'withdrawn', msg(r));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  console.log(`\nBuild 48: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
