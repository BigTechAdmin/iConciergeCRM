#!/usr/bin/env node
/* =============================================================================
 * Build 50: Changes for Claude, version 13.
 *
 *   1  Service Request Type: one "Responsible Officer" box, no search, no email
 *   2  Procurement: "Organisational Unit", defaulted to the user's own
 *   3  Procurement delegation: the approver's limit covers the requisition, a
 *      nominee short of it is passed over with a warning, and a requisition no
 *      one above can approve is refused
 *   4-6 Set Up Your Council: grouped, in dependency order, "Before you start",
 *      export and import on every step, accept or rewind, every column, links
 *      as relationships, and the land's three relationships as three files
 *   7  The four-part account number, Cost Centre-Natural Account-Project-Sub
 *      Project, numeric cost centres, and the four parts used where lines are coded
 *   8  Budgets: by the four parts, months, the Org Structure, variations at a
 *      review approved through it, clone with uplift, and the report for council
 *
 * A throwaway database and the API started on it. Email stays off.
 * =========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr50';
const PORT = 5578;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr50-keyring-${process.pid}.json`);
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
  if (!process.env.MLR50_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

/* ---- 1. THE SOURCE -------------------------------------------------------- */
section('1. The source');
{
  const mig = read('db/migrations/0511_four_part_account_budgets_migration_50.sql').replace(/--[^\n]*/g, '');
  ok('The migration drops, truncates and deletes nothing', !/\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(mig));
  const srw = read('apps/web/src/ServiceRequestsWorkspace.tsx');
  ok('A request type has one box labelled "Responsible Officer"', /htmlFor="sr-officer">Responsible Officer<\/label>/.test(srw) && /<select id="sr-officer"/.test(srw));
  ok('…with no search box and no Responsible Email control', !/sr-officer-q/.test(srw) && !/>Responsible Email</.test(srw));
  const pw = read('apps/web/src/ProcurementWorkspace.tsx');
  ok('Procurement says "Organisational Unit"', /Organisational Unit<\/label>/.test(pw) && !/Unit \(Org Structure\)/.test(pw));
  ok('…and the requisitioner sees who it will go to, and a warning when their delegation falls short', /procReqApprovalPreview/.test(pw) && /route\.warnings/.test(pw));
  const mw = read('apps/web/src/MigrationWizard.tsx');
  ok('The Set Up Your Council menu has teal section bars, numbered circles and status pills', /lg-mig50__group-head/.test(mw) && /lg-mig50__num/.test(mw) && /<StatusChip label=\{chip\[0\]\}/.test(mw) && /lg-mig50__group-head \{[^}]*background: var\(--lg-brand\)/.test(read('apps/web/src/styles/screens/migration50.css')));
  ok('"Before you start" holds the module map, Moving from Civica Authority and the workbooks, once', /Before you start/.test(mw) && (mw.match(/<CivicaAuthorityKit /g) || []).length === 1 && /Workbooks with every dataset/.test(mw) && !/migWorkbookUrl\('payroll'\)/.test(mw));
  ok('Every step says "Export current" and "Import your … file", each with its icon', /<ExportIcon \/>Export current \{step\.label\}/.test(mw) && /<ImportIcon \/>/.test(mw) && /Import your \{lowerFirst\(step\.label\)\} file/.test(mw));
  ok('After an import the operator accepts it or rewinds it', /Accept this import/.test(mw) && /Rewind, do not keep it/.test(mw));
  for (const [file, what] of [['ProcurementWorkspace.tsx', 'requisition and order lines'], ['FinanceWorkspace.tsx', 'journal lines'], ['ApWorkspace.tsx', 'bill lines'], ['BudgetPrep.tsx', 'budget lines'], ['BudgetReviews.tsx', 'budget variations']]) {
    ok(`The four-part account number is entered on ${what}`, /<AccountCode4 /.test(read('apps/web/src/' + file)));
  }
  ok('Projects and Sub Projects have their own screen under General Ledger', /key: 'projects', label: 'Projects and Sub Projects'/.test(read('apps/web/src/FinanceWorkspace.tsx')));
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema or sample data failed:', e.message); await cleanup(admin); process.exit(2); }
  /* A column added to a table by a later build, before the server starts: the
     step offers it and loads it without anybody listing it in the loader. */
  { const p = quietPool({ connectionString: testUrl.toString() }); await p.query(`ALTER TABLE property.gl_sub_project ADD COLUMN IF NOT EXISTS site_reference text`); await p.end(); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', LGERP_SECRET_KEY_FILE: KEYRING, PUBLIC_API_URL: BASE },
      stdio: process.env.MLR50_LOG ? ['ignore', fs.openSync(process.env.MLR50_LOG, 'w'), fs.openSync(process.env.MLR50_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  const row = async (q, p = []) => (await tdb.query(q, p)).rows[0];
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('Staff sign in', !!gloria);

    section('2. Cost centres are numbered');
    const ccs = (await tdb.query(`SELECT code, legacy_code, org_unit_id FROM property.gl_cost_centre`)).rows;
    ok('Every cost centre code is four digits', ccs.length > 0 && ccs.every((c) => /^[0-9]{4}$/.test(c.code)), JSON.stringify(ccs.filter((c) => !/^[0-9]{4}$/.test(c.code))));
    ok('…a code that was in letters is kept as its legacy code', ccs.some((c) => c.legacy_code === 'GOV'));
    ok('…and the seed found its cost centres by their old codes', !!(await val(`SELECT 1 FROM property.asset_class a JOIN property.gl_cost_centre c ON c.id=a.cost_centre_id WHERE a.code='ROADS' AND c.legacy_code='TRANS'`)));
    ok('Each Org Structure unit with a cost centre number has it in the ledger, linked to the unit', Number(await val(`SELECT count(*) FROM property.org_unit o WHERE o.cost_centre ~ '^[0-9]{4}$' AND NOT EXISTS (SELECT 1 FROM property.gl_cost_centre c WHERE c.code=o.cost_centre)`)) === 0 && ccs.some((c) => c.org_unit_id));
    let r = await api('POST', '/api/finance/cost-centres', { code: 'ABC', name: 'Letters' }, gloria);
    ok('A new cost centre in letters is refused, and says why', r.status === 400 && /0001 to 9999/.test(msg(r)), msg(r));
    r = await api('POST', '/api/finance/cost-centres', { code: '777', name: 'Short code' }, gloria);
    ok('…a short number is padded to four digits', r.status < 300 && await val(`SELECT code FROM property.gl_cost_centre WHERE name='Short code'`) === '0777');

    section('3. The four-part account number');
    r = await api('POST', '/api/finance/projects', { code: '101', name: 'Main Street upgrade', kind: 'capital', approvedBudget: 2400000 }, gloria);
    const projId = r.body?.id;
    ok('A project is added, its code padded to four digits', r.status < 300 && r.body.code === '0101', msg(r));
    r = await api('POST', `/api/finance/projects/${projId}/sub-projects`, { code: '1', name: 'Design and approvals', kind: 'stage', approvedBudget: 180000 }, gloria);
    const subId = r.body?.id;
    ok('…and a sub project under it', r.status < 300 && r.body.code === '0001', msg(r));
    await api('POST', '/api/finance/projects', { code: '0202', name: 'Bridge program', kind: 'capital' }, gloria);
    const otherProj = await val(`SELECT id FROM property.gl_project WHERE code='0202'`);
    ok('0000 is not a project', (await api('POST', '/api/finance/projects', { code: '0000', name: 'Nothing' }, gloria)).status === 400);
    const seg = (await api('GET', '/api/finance/coding-segments', null, gloria)).body;
    ok('The coding screens are offered the four parts', seg.format === '9999-9999-9999-9999' && seg.costCentres.length > 0 && seg.accounts.length > 0 && seg.projects.some((p) => p.code === '0101') && seg.subProjects.some((s) => s.code === '0001' && s.projectCode === '0101'));
    const cc = await val(`SELECT code FROM property.gl_cost_centre WHERE legacy_code='TRANS'`);
    const chk = async (t) => (await api('GET', `/api/finance/account-string/check?text=${encodeURIComponent(t)}`, null, gloria)).body;
    let c1 = await chk(`${cc}-5810-0101-0001`);
    ok('A whole account number is read, with the name of each part', c1.valid && c1.text === `${cc}-5810-0101-0001` && c1.names.project === 'Main Street upgrade' && c1.names.subProject === 'Design and approvals', JSON.stringify(c1));
    c1 = await chk(`${cc}-5810`);
    ok('…a blank project and sub project are 0000', c1.valid && c1.text === `${cc}-5810-0000-0000` && !c1.projectId);
    ok('…and the cost centre and natural account are both required', !(await chk('0000-5810')).valid && !(await chk(cc)).valid);
    ok('…a sub project needs its project, and must be one of its', !(await chk(`${cc}-5810-0000-0001`)).valid && !(await chk(`${cc}-5810-0202-0001`)).valid);
    ok('…and each part has to exist', /no natural account 9998/.test((await chk(`${cc}-9998`)).message || ''));

    r = await api('POST', '/api/finance/journals', { date: new Date().toISOString().slice(0, 10), narration: 'Project cost transfer', category: 'general', post: true,
      lines: [{ accountString: `${cc}-5810-0101-0001`, debit: 250, credit: 0 }, { accountCode: '1100', debit: 0, credit: 250 }] }, gloria);
    ok('A journal line coded with all four parts posts', r.status < 300, msg(r));
    const je = await row(`SELECT e.project_id, e.sub_project_id, c.code FROM property.gl_entry e JOIN property.gl_cost_centre c ON c.id=e.cost_centre_id WHERE e.journal_id=$1 AND e.debit=250`, [r.body?.id]);
    ok('…and the ledger keeps all four', je && je.project_id === projId && je.sub_project_id === subId && je.code === cc, JSON.stringify(je));
    let refused = null;
    try { await tdb.query(`UPDATE property.gl_entry SET project_id=$2 WHERE journal_id=$1 AND debit=250`, [r.body?.id, otherProj]); } catch (e) { refused = e.message; }
    ok('A sub project cannot be put on a different project\'s line, anywhere', /different project/.test(refused || ''));
    const reversed = await api('POST', `/api/finance/journals/${r.body?.id}/reverse`, {}, gloria);
    ok('…and a reversal carries the project and sub project back', reversed.status < 300 && await val(`SELECT project_id FROM property.gl_entry WHERE journal_id=$1 AND credit=250`, [reversed.body?.id]) === projId, msg(reversed));

    const cred = (await api('POST', '/api/ap/creditors', { name: 'Bridge Builders Pty Ltd', abn: '53004085616', email: 'accounts@bridges.example', paymentMethod: 'eft', bankBsb: '062-000', bankAccount: '12345678' }, gloria)).body?.id;
    r = await api('POST', '/api/ap/bills', { creditorId: cred, supplierRef: 'INV-50', description: 'Design fees', lines: [{ description: 'Concept design', amount: 1000, taxable: true, accountString: `${cc}-5810-0101-0001` }] }, gloria);
    ok('A bill line coded with the four parts posts', r.status < 300, msg(r));
    const bl = await row(`SELECT l.cost_centre_id, l.project_id, l.sub_project_id FROM property.ap_invoice_line l WHERE l.invoice_id=$1`, [r.body?.id]);
    ok('…the bill line keeps the cost centre, project and sub project', bl && bl.project_id === projId && bl.sub_project_id === subId && !!bl.cost_centre_id);
    ok('…and so does its ledger line', await val(`SELECT count(*) FROM property.gl_entry e JOIN property.ap_invoice i ON i.gl_journal_id=e.journal_id WHERE i.id=$1 AND e.project_id=$2 AND e.debit=1000`, [r.body?.id, projId]) === '1');
    ok('…and a bad account number is refused before anything is written', (await api('POST', '/api/ap/bills', { creditorId: cred, supplierRef: 'INV-51', lines: [{ description: 'X', amount: 10, accountString: `${cc}-5810-0909` }] }, gloria)).status === 400);
    const projects = (await api('GET', '/api/finance/projects', null, gloria)).body || [];
    const p0101 = projects.find((p) => p.code === '0101');
    ok('A project shows what has been spent on it, from the ledger', p0101 && p0101.spentToDate === 1000 && p0101.subProjects[0]?.spentToDate === 1000, JSON.stringify(p0101).slice(0, 300));

    section('4. Who a requisition goes to, and their delegation');
    const op = await val(`SELECT property.operational_structure()`);
    const infra = await val(`SELECT id FROM property.org_unit WHERE structure_id=$1 AND name='Infrastructure'`, [op]);
    const dirInfraPos = await val(`SELECT id FROM property.position WHERE title='Director Infrastructure'`);
    const unit = async (code, name, kind, parent) => val(`INSERT INTO property.org_unit (code, name, kind, parent_id, structure_id, cost_centre) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [code, name, kind, parent, op, null]);
    const WORKS = await unit('WORKS50', 'Works & Operations', 'branch', infra);
    const ROADS = await unit('ROADS50', 'Roads', 'section', WORKS);
    const position = async (num, title, u, up, limit) => val(`INSERT INTO property.position (position_number, title, org_unit_id, reports_to_id, purchase_limit, is_manager) VALUES ($1,$2,$3,$4,$5,true) RETURNING id`, [num, title, u, up, limit]);
    const pMgr = await position('P50-1', 'Manager Works & Operations', WORKS, dirInfraPos, 20000);
    const pCoord = await position('P50-2', 'Coordinator Roads', ROADS, pMgr, 2000);
    const pOff = await position('P50-3', 'Roads Officer', ROADS, pCoord, 500);
    await tdb.query(`UPDATE property.org_unit SET manager_position_id=$2 WHERE id=$1`, [WORKS, pMgr]);
    await tdb.query(`UPDATE property.org_unit SET manager_position_id=$2 WHERE id=$1`, [ROADS, pCoord]);
    await tdb.query(`UPDATE property.position SET purchase_limit=50000 WHERE id=$1`, [dirInfraPos]);
    await tdb.query(`UPDATE property.position SET purchase_limit=50000 WHERE id=(SELECT reports_to_id FROM property.position WHERE id=$1)`, [dirInfraPos]);
    const role = (await api('POST', '/api/roles', { name: 'Works officer (build 50)', permissions: ['procurement.view', 'procurement.edit', 'approvals.view', 'approvals.edit', 'budget.view', 'budget.edit', 'finance.view'] }, gloria)).body?.id;
    const staff = {};
    for (const [u, name, pos] of [['mwork50', 'Morgan Works', pMgr], ['rcoord50', 'Riley Coord', pCoord], ['roff50', 'Robin Roads', pOff]]) {
      await api('POST', '/api/users', { username: u, password: 'copper-kettle-marigold-4', displayName: name, email: `${u}@council.example`, roleId: role, mustChangePassword: false }, gloria);
      const uid = await val(`SELECT id FROM platform.app_user WHERE username=$1`, [u]);
      const [fn, ln] = name.split(' ');
      const emp = await val(`INSERT INTO property.employee (employee_number, first_name, last_name, email, position_id, app_user_id, status, start_date) VALUES ($1,$2,$3,$4,$5,$6,'active','2025-01-01') RETURNING id`, [`E50-${u}`, fn, ln, `${u}@council.example`, pos, uid]);
      staff[u] = { id: uid, emp, token: (await api('POST', '/api/auth/login', { username: u, password: 'copper-kettle-marigold-4' })).body?.token };
    }
    ok('Staff with positions in the Org Structure sign in', Object.values(staff).every((x) => x.token));
    const opts = (await api('GET', '/api/procurement/coding-options', null, staff.roff50.token)).body;
    ok('The Organisational Unit starts as the requisitioner\'s own', opts.myOrgUnitId === ROADS, JSON.stringify(opts.myOrgUnitId));
    const acc = await val(`SELECT id FROM property.gl_account WHERE code='5810'`);
    let pv = (await api('POST', '/api/procurement/requisitions/approval-preview', { lines: [{ description: 'Gravel', quantity: 10, unitPrice: 100 }] }, staff.roff50.token)).body;
    ok('Before submitting, a requisitioner sees who it will go to and that their delegation covers it', pv.approverPosition === 'Coordinator Roads' && pv.covers === true && !pv.warnings.length, JSON.stringify(pv));
    pv = (await api('POST', '/api/procurement/requisitions/approval-preview', { lines: [{ description: 'Gravel', quantity: 30, unitPrice: 100 }], nominatedApproverId: staff.rcoord50.emp }, staff.roff50.token)).body;
    ok('A nominated approver whose delegation is less than the requisition gets a plain warning', pv.warnings.length === 1 && /Your nominated approver, Riley Coord, has a delegation of \$2,000\.00, which is less than this requisition's \$3,300\.00/.test(pv.warnings[0]) && /Manager Works & Operations/.test(pv.warnings[0]), JSON.stringify(pv.warnings));
    let rq = await api('POST', '/api/procurement/requisitions', { title: 'Gravel', nominatedApproverId: staff.rcoord50.emp, lines: [{ description: 'Gravel', quantity: 30, unitPrice: 100, accountString: `${cc}-5810-0101-0001` }] }, staff.roff50.token);
    ok('A requisition line is coded with the four parts', rq.status < 300, msg(rq));
    const rqd = (await api('GET', `/api/procurement/requisitions/${rq.body?.id}`, null, staff.roff50.token)).body;
    ok('…and reads back as the account number it was given', rqd.lines?.[0]?.accountString === `${cc}-5810-0101-0001` && rqd.lines[0].projectId === projId, JSON.stringify(rqd.lines?.[0]).slice(0, 300));
    r = await api('POST', `/api/procurement/requisitions/${rq.body?.id}/submit`, {}, staff.roff50.token);
    const rqa = await row(`SELECT a.approver_position_id FROM property.purchase_requisition q JOIN property.approval_request a ON a.id=q.approval_id WHERE q.id=$1`, [rq.body?.id]);
    ok('Submitted, it goes past the nominee whose delegation is too small, to the next level up that covers it', r.status < 300 && rqa?.approver_position_id === pMgr, msg(r));
    ok('…and the requisitioner is told why', /less than this requisition/.test(String(r.body?.delegationWarning || '')), JSON.stringify(r.body).slice(0, 300));
    rq = await api('POST', '/api/procurement/requisitions', { title: 'A new depot', lines: [{ description: 'Depot', quantity: 1, unitPrice: 900000, accountId: acc }] }, staff.roff50.token);
    pv = (await api('POST', '/api/procurement/requisitions/approval-preview', { amount: 990000 }, staff.roff50.token)).body;
    ok('A requisition nobody above can approve is warned about before it is submitted', pv.covers === false && /Nobody above you/.test(pv.warnings.join(' ')), JSON.stringify(pv));
    r = await api('POST', `/api/procurement/requisitions/${rq.body?.id}/submit`, {}, staff.roff50.token);
    ok('…and refused when it is submitted, with the reason', r.status === 400 && /delegation that covers it/.test(msg(r)) && await val(`SELECT status FROM property.purchase_requisition WHERE id=$1`, [rq.body?.id]) === 'draft', msg(r));

    section('5. Budgets');
    const fy = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    await tdb.query(`INSERT INTO property.gl_cost_centre (code, name, kind, level, org_unit_id, sort_order) VALUES ('6100','Roads (build 50)','function','cost_centre',$1,610), ('6200','Works office (build 50)','function','service_area',$2,620)`, [ROADS, WORKS]);
    r = await api('POST', '/api/budget/versions', { financialYearId: fy, code: 'B50', name: 'Budget 2026-27 (build 50)', kind: 'adopted' }, gloria);
    const vid = r.body?.id;
    ok('Finance opens a budget version', r.status < 300, msg(r));
    const months = [100, 100, 100, 200, 200, 200, 300, 300, 300, 400, 400, 400];
    r = await api('POST', `/api/budget/versions/${vid}/lines`, { accountString: '6100-5810-0101-0001', description: 'Design stage', basis: 'incremental', months }, staff.rcoord50.token);
    ok('A team leader prepares a line for the cost centre of their own unit, by the four parts and month by month', r.status < 300 && r.body.amount === 3000, msg(r));
    r = await api('POST', `/api/budget/versions/${vid}/lines`, { accountString: '6200-5810', description: 'Office', amount: 1200 }, staff.rcoord50.token);
    ok('…but not for a unit above theirs', r.status === 403, msg(r));
    r = await api('POST', `/api/budget/versions/${vid}/lines`, { accountString: '6200-5810', description: 'Office', amount: 1200 }, staff.mwork50.token);
    ok('The manager of the unit above prepares that one', r.status < 300, msg(r));
    const mine = (await api('GET', `/api/budget/versions/${vid}`, null, staff.mwork50.token)).body;
    ok('…and sees every unit under them as well', mine.scope === 'mine' && mine.lines.length === 2 && mine.lines.some((l) => l.accountString === '6100-5810-0101-0001' && l.monthsEntered && l.months[11] === 400), JSON.stringify(mine.lines?.map((l) => l.accountString)));
    const coordView = (await api('GET', `/api/budget/versions/${vid}`, null, staff.rcoord50.token)).body;
    ok('…while the team leader sees only their own', coordView.lines.length === 1);

    r = await api('POST', '/api/budget/versions', { financialYearId: fy, code: 'B50U', name: 'Next year, cloned', kind: 'draft', copyFromVersionId: vid, inflatePercent: 10 }, gloria);
    const cloned = (await api('GET', `/api/budget/versions/${r.body?.id}`, null, gloria)).body;
    const cl = cloned.lines?.find((l) => l.accountString === '6100-5810-0101-0001');
    ok('Last year\'s budget is cloned with a 10% uplift, keeping the four parts and the months', r.status < 300 && r.body.copied === 2 && cl && cl.amount === 3300 && cl.monthsEntered && cl.months[0] === 110 && cl.months[11] === 440, JSON.stringify(cl).slice(0, 300));

    r = await api('POST', `/api/budget/versions/${vid}/variations`, { lineId: mine.lines.find((l) => l.accountString.startsWith('6100'))?.id, reviewKind: 'quarterly', reviewPeriod: 'Q2', amount: 500, reason: 'Geotechnical work found more rock than expected' }, staff.rcoord50.token);
    ok('At a quarterly review the team leader asks for a variation', r.status < 300 && !!r.body.approvalReference, msg(r));
    ok('…which goes past them, as the manager of their own unit, to the manager above', r.body.approverPosition === 'Manager Works & Operations', JSON.stringify(r.body));
    const varRef = r.body.reference;
    const before = await val(`SELECT amount FROM property.budget_line WHERE version_id=$1 AND description='Design stage'`, [vid]);
    ok('…and nothing changes until it is approved', Number(before) === 3000);
    const apr = await val(`SELECT approval_id FROM property.budget_variation WHERE reference=$1`, [varRef]);
    r = await api('POST', `/api/approvals/${apr}/approve`, {}, staff.mwork50.token);
    ok('The manager approves it in Approvals', r.status < 300, msg(r));
    const after = await row(`SELECT amount, months FROM property.budget_line WHERE version_id=$1 AND description='Design stage'`, [vid]);
    ok('…and the line changes by the variation, its months spread to the new total', Number(after.amount) === 3500 && Math.abs(after.months.map(Number).reduce((t, x) => t + x, 0) - 3500) < 0.01, JSON.stringify(after));
    const vars = (await api('GET', `/api/budget/versions/${vid}/variations`, null, gloria)).body || [];
    ok('Finance sees the variation and that it was approved', vars.some((v) => v.reference === varRef && v.status === 'approved' && v.accountString === '6100-5810-0101-0001'));
    r = await api('POST', `/api/budget/versions/${vid}/variations`, { accountString: '6200-5810', reviewKind: 'monthly', reviewPeriod: 'March', amount: -100, reason: 'Not needed' }, staff.rcoord50.token);
    ok('A team leader cannot ask for a variation on a unit above theirs', r.status === 403, msg(r));

    const rep = (await api('GET', `/api/budget/versions/${vid}/council-report`, null, gloria)).body;
    const g61 = rep.costCentres?.find((g) => g.costCentre === '6100');
    ok('The budget report groups by cost centre, then natural account, with twelve months and the year', rep.monthLabels?.length === 12 && g61 && g61.accounts[0].accountCode === '5810' && g61.subtotal.total === 3500 && g61.subtotal.months.length === 12 && g61.subtotal.variations === 500, JSON.stringify(g61).slice(0, 300));
    ok('…by project and sub project too', rep.projects?.some((p) => p.projectCode === '0101' && p.subtotal.total === 3500 && p.subProjects.some((s) => s.subProjectCode === '0001')));
    ok('…with the totals the council adopts', rep.totals.expense.total === 4700 && rep.totals.net.total === 4700, JSON.stringify(rep.totals.expense));
    const html = await api('GET', `/api/budget/versions/${vid}/council-report.html`, null, gloria);
    ok('…and as a page to print for the business paper', html.status === 200 && /text\/html/.test(html.type) && /By cost centre, natural account and project/.test(html.text) && /6100-5810-0101-0001/.test(html.text) && !/[–—]/.test(html.text));
    const hier = (await api('GET', '/api/budget/hierarchy', null, gloria)).body || [];
    ok('Finance sees each cost centre\'s Org Structure unit and its manager', hier.some((h) => h.code === '6100' && h.orgUnit === 'Roads' && h.unitManager === 'Coordinator Roads'));

    section('6. Set Up Your Council');
    const plan = (await api('GET', '/api/migration/plan', null, gloria)).body;
    const keys = plan.steps.map((s) => s.key);
    ok('Every step has its group and its place', plan.steps.every((s) => s.group && s.groupLabel && s.position));
    const at = (k) => keys.indexOf(k);
    ok('No step comes before a step it depends on', plan.steps.every((s, i) => (s.dependsOn || []).every((d) => !keys.includes(d) || keys.indexOf(d) < i)), JSON.stringify(plan.steps.filter((s, i) => (s.dependsOn || []).some((d) => keys.includes(d) && keys.indexOf(d) > i)).map((s) => s.key)));
    ok('The ledger\'s codes come first, then the land, then who owns what', at('accounts') < at('cost_centres') && at('cost_centres') < at('gl_projects') && at('gl_projects') < at('gl_sub_projects') && at('gl_sub_projects') < at('suburbs') && at('parcels') < at('property_parcel_links') && at('customer') < at('parcel_owners') && at('ownership') < at('assessments'));
    ok('…and a group is never split in two', (() => { const seen = new Set(); let last = null; for (const s of plan.steps) { if (s.group !== last) { if (seen.has(s.group)) return false; seen.add(s.group); last = s.group; } } return true; })());
    const wbs = (await api('GET', '/api/migration/workbooks', null, gloria)).body || [];
    ok('There is a workbook for every group of steps and one with every dataset', wbs.some((w) => w.area === 'all' && w.steps >= plan.steps.length) && ['ledger', 'land', 'people', 'organisation', 'service'].every((a) => wbs.some((w) => w.area === a)));
    const wb = await api('GET', '/api/migration/workbooks/all', null, gloria);
    ok('…which downloads as a workbook', wb.status === 200 && wb.buf.slice(0, 2).toString() === 'PK');
    ok('…and the old three still work', (await api('GET', '/api/migration/workbooks/payroll', null, gloria)).status === 200);

    const exp = await api('GET', '/api/migration/export/accounts', null, gloria);
    const expLines = exp.text.replace(/^﻿/, '').trim().split(/\r?\n/);
    ok('A step exports what is already loaded, in its own file layout', exp.status === 200 && /^Account Code,Account Name,Type/.test(expLines[0]) && expLines.some((l) => /^5810,/.test(l)) && expLines.length > 30, expLines.slice(0, 2).join(' | '));
    const expCc = await api('GET', '/api/migration/export/cost_centres', null, gloria);
    ok('…including the new Cost Centres step, with each unit by its code', expCc.status === 200 && /^Cost Centre Code,Name/.test(expCc.text.replace(/^﻿/, '')) && /6100,Roads \(build 50\),,cost_centre,ROADS50/.test(expCc.text), expCc.text.split('\n').filter((l) => l.startsWith('6100')).join(''));

    const runBatch = async (entity, content) => {
      const created = await api('POST', '/api/migration/batches', { entity, fileName: `${entity}.csv`, mode: 'commit' }, gloria);
      if (created.status >= 400) return { failed: msg(created) };
      const id = created.body.batchId;
      await api('POST', `/api/migration/batches/${id}/chunk`, { seq: 0, content }, gloria);
      await api('POST', `/api/migration/batches/${id}/start`, {}, gloria);
      for (let i = 0; i < 240; i++) { const s = (await api('GET', `/api/migration/batches/${id}`, null, gloria)).body; if (['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'].includes(s.status)) return { ...s, id }; await sleep(250); }
      return { status: 'timed-out', id };
    };
    let b = await runBatch('gl_projects', 'Project Code,Name,Kind,Cost Centre,Approved Budget\n0303,Footpath renewal,capital,6100,150000\n');
    ok('Projects load from a file', b.status === 'completed' && Number(b.inserted) === 1, JSON.stringify(b).slice(0, 300));
    ok('…and wait for the operator to accept them or rewind them', b.revertable === true && !b.acceptedAt);
    r = await api('POST', `/api/migration/batches/${b.id}/accept`, {}, gloria);
    const acc1 = (await api('GET', `/api/migration/batches/${b.id}`, null, gloria)).body;
    ok('Accepted, the load is kept and can no longer be rewound from the wizard', r.status < 300 && !!acc1.acceptedAt && acc1.revertable === false && (await api('POST', `/api/migration/batches/${b.id}/revert`, {}, gloria)).status === 409);
    b = await runBatch('gl_sub_projects', 'Project Code,Sub Project Code,Name,Kind\n0303,0001,North side,stage\n0303,0002,South side,stage\n');
    ok('Sub projects load under their project', b.status === 'completed' && Number(b.inserted) === 2, JSON.stringify(b).slice(0, 200));
    r = await api('POST', `/api/migration/batches/${b.id}/revert`, {}, gloria);
    ok('Rewound, nothing from the file is kept', r.status < 300 && Number(await val(`SELECT count(*) FROM property.gl_sub_project s JOIN property.gl_project p ON p.id=s.project_id WHERE p.code='0303'`)) === 0, msg(r));
    ok('…and a rewound load cannot then be accepted', (await api('POST', `/api/migration/batches/${b.id}/accept`, {}, gloria)).status === 409);
    ok('A check that wrote nothing has nothing to accept', await (async () => {
      const created = await api('POST', '/api/migration/batches', { entity: 'gl_projects', fileName: 'p.csv', mode: 'preview' }, gloria);
      await api('POST', `/api/migration/batches/${created.body.batchId}/chunk`, { seq: 0, content: 'Project Code,Name\n0404,Preview only\n' }, gloria);
      await api('POST', `/api/migration/batches/${created.body.batchId}/start`, {}, gloria);
      for (let i = 0; i < 120; i++) { const s = (await api('GET', `/api/migration/batches/${created.body.batchId}`, null, gloria)).body; if (s.finished) break; await sleep(250); }
      return (await api('POST', `/api/migration/batches/${created.body.batchId}/accept`, {}, gloria)).status === 400;
    })());

    const projSchema = plan.steps.find((s) => s.key === 'gl_projects');
    ok('A step offers every other column of its table as well', projSchema.fields.some((f) => f.code === 'x_notes'));
    const linkStep = plan.steps.find((s) => (s.fields || []).some((f) => f.code.startsWith('x_') && /_id$/.test(f.code)));
    ok('…and the links among them, as the linked record\'s own code or number', !!linkStep, '');
    ok('…but never a balance, a journal or a password', plan.steps.every((s) => !(s.fields || []).some((f) => /^x_(balance|subtotal|password_hash)$|_journal_id$/.test(f.code))));
    const sch = (await api('GET', '/api/migration/schema/gl_sub_projects', null, gloria)).body;
    ok('A column a later build adds to a table is offered on its step without anyone listing it', sch.fields.some((f) => f.code === 'x_site_reference' && f.label === 'Site reference'), JSON.stringify(sch.fields.map((f) => f.code)));
    b = await runBatch('gl_sub_projects', 'Project Code,Sub Project Code,Name,Site reference\n0303,0007,Bridge abutment,SITE-77\n');
    ok('…and loaded from the file', b.status === 'completed' && await val(`SELECT site_reference FROM property.gl_sub_project WHERE code='0007'`) === 'SITE-77', JSON.stringify(b).slice(0, 200));

    const parcel = await row(`SELECT pa.parcel_number, pr.property_number FROM property.parcel pa JOIN property.property_parcel pp ON pp.parcel_id=pa.id JOIN property.property pr ON pr.id=pp.property_id ORDER BY pa.parcel_number LIMIT 1`);
    const other = await row(`SELECT property_number FROM property.property WHERE property_number <> $1 ORDER BY property_number LIMIT 1`, [parcel.property_number]);
    const custNo = await val(`SELECT customer_number FROM property.customer WHERE customer_number IS NOT NULL ORDER BY customer_number LIMIT 1`);
    b = await runBatch('property_parcel_links', `Property Number,Parcel Number,Relationship\n${other.property_number},${parcel.parcel_number},associated\n`);
    ok('Which properties a parcel belongs to loads as its own file', b.status === 'completed' && Number(await val(`SELECT count(*) FROM property.property_parcel pp JOIN property.parcel pa ON pa.id=pp.parcel_id WHERE pa.parcel_number=$1`, [parcel.parcel_number])) === 2, JSON.stringify(b).slice(0, 300));
    b = await runBatch('parcel_owners', `Parcel Number,Property Number,Customer Number,Role,Ownership Share\n${parcel.parcel_number},${parcel.property_number},${custNo},owner,1\n`);
    const own = await row(`SELECT r.role, pa.parcel_number FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id JOIN property.parcel pa ON pa.id=r.parcel_id WHERE c.customer_number=$1 AND pa.parcel_number=$2`, [custNo, parcel.parcel_number]);
    ok('…and who owns each parcel, as its own file', b.status === 'completed' && own?.role === 'owner', JSON.stringify(b).slice(0, 300));

    const ver = (await api('GET', '/health')).body;
    ok('The build is stamped', /crm-2026-11-/.test(JSON.stringify(ver)));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  console.log(`\nBuild 50: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
