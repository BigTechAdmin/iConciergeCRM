#!/usr/bin/env node
/* =============================================================================
 * Build 51: Changes for Claude, version 14.
 *
 *   1  Budgets follow the General Ledger periods; the worksheet budgets at the
 *      parts of the four-part account number that are on, with subtotals and
 *      totals that follow them; a year with no budget offers how to start one
 *   2  Review rounds: variations in a round, each cost centre's review up a
 *      configurable chain (unit manager, then the directorate head, last), or
 *      first to a nominee; the budget changes at the final approval
 *   3  The Quarterly Budget Review Statement in the OLG layout
 *   4  The left menu's second level, the implementation guide, the default map,
 *      grids (view, pager, page size, one scrollbar), System Health cleared by
 *      an administrator, and backups removed from the list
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
const TEST_DB = 'lgerp_mlr51';
const PORT = 5579;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr51-keyring-${process.pid}.json`);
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
  if (!process.env.MLR51_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

/* ---- 1. THE SOURCE -------------------------------------------------------- */
section('1. The source');
{
  const mig = read('db/migrations/0512_budget_reviews_qbrs_health_51.sql').replace(/--[^\n]*/g, '');
  ok('The migration drops, truncates and deletes nothing', !/\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(mig));
  const bp = read('apps/web/src/BudgetPrep.tsx');
  ok('Budget Preparation no longer names July to June itself: the columns are the ledger\'s periods', !/'Jul', 'Aug', 'Sep'/.test(bp) && /periodLabels/.test(bp));
  ok('…offers a way to start when a year has no budget', /<BudgetStart /.test(bp) && /No versions for this year yet/.test(bp));
  ok('…and has the Worksheet, Quarterly reviews and Budget settings', /'worksheet'/.test(bp) && /<BudgetWorksheet /.test(bp) && /<BudgetReviewRounds /.test(bp) && /<BudgetSettingsPanel /.test(bp));
  const css = read('apps/web/src/styles/components.css');
  ok('The left menu\'s second-level folders stand out: larger, on their own band, with an accent bar', /#lg-sidebar \.lg-nav-group \{[^}]*font-size: 14\.5px[^}]*background: rgba\(255, 255, 255, \.08\)[^}]*border-left: 3px solid/.test(css));
  ok('…and the screens under a folder hang off a guide line', /#lg-sidebar \.lg-nav-item--nested \{[^}]*linear-gradient/.test(css));
  const gis = read('apps/web/src/GisSettings.tsx');
  ok('GIS Integration chooses the default map, Google Maps or OpenStreetMap, and is never greyed out', /name="gis-map-provider"/.test(gis) && !/disabled=\{!googleKey\.trim\(\)\}/.test(gis));
  ok('…and the same choice is on Integrations', /export function MapProviderSetting/.test(gis) && /MapProviderSetting/.test(read('apps/web/src/IntegrationsHub.tsx')));
  const dg = read('apps/web/src/DataGrid.tsx');
  ok('Every grid can view a record', /label: 'View'/.test(dg) && /function RecordView/.test(dg));
  ok('…has a pager with first, last, go to page and rows per page', /PAGE_SIZES = \[10, 25, 50, 100, 250\]/.test(dg) && /« First/.test(dg) && /Last »/.test(dg) && /Rows per page/.test(dg) && /Page number, 1 to/.test(dg));
  ok('…kept at the bottom of the page, with one scrollbar each way', /\.lg-gridpager \{[^}]*position: sticky[^}]*bottom: 0/.test(css) && /useFitHeight/.test(read('apps/web/src/GridChrome.tsx')));
  const mw = read('apps/web/src/MigrationWizard.tsx');
  ok('Before you start opens the implementation guide', /<ImplementationGuide /.test(mw) && /Open the implementation guide/.test(mw));
  ok('…and every step shows its own section of the guide, beside what was there', /<GuideForStep group=\{step\.group\} \/>/.test(mw) && /Export current/.test(mw) && /Import your/.test(mw));
  const guide = read('apps/web/src/implementationGuideData.ts');
  const groups = [...read('apps/api/src/migration/migration-groups.ts').matchAll(/\{ key: '([a-z_]+)', label:/g)].map((m) => m[1]).filter((g) => g !== 'other');
  ok('The guide has a section for every group of steps', groups.length >= 10 && groups.every((g) => guide.includes(`group: '${g}'`)), groups.filter((g) => !guide.includes(`group: '${g}'`)).join(', '));
  ok('…covers each phase, and is printable whole or in part', ['Initiation', 'Discovery', 'Configuration', 'Data migration', 'Testing', 'Training', 'Go-live', 'After go-live'].every((t) => guide.includes(t)) && /Print or save the whole guide as PDF/.test(read('apps/web/src/ImplementationGuide.tsx')) && /Print or save this chapter as PDF/.test(read('apps/web/src/ImplementationGuide.tsx')));
  ok('…in plain Australian English, with no long dashes', !/[–—]/.test(guide) && !/organiz|analyz|color\b/i.test(guide));
  const sh = read('apps/web/src/SystemHealth.tsx');
  ok('System Health lets an administrator acknowledge a check and clear dead letters', /opsAcknowledge/.test(sh) && /opsDismissDeadLetters/.test(sh) && /opsRetryDeadLetters/.test(sh));
  const bk = read('apps/web/src/Backups.tsx');
  ok('Backups explains how to clear the container warning, and a record can be deleted from the grid', /How to clear this warning/.test(bk) && /label: 'Delete', danger: true/.test(bk));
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
      stdio: process.env.MLR51_LOG ? ['ignore', fs.openSync(process.env.MLR51_LOG, 'w'), fs.openSync(process.env.MLR51_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  const row = async (q, p = []) => (await tdb.query(q, p)).rows[0];
  try {
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('Staff sign in', !!gloria);

    section('2. The year\'s own periods');
    const fy = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    const fyCode = await val(`SELECT code FROM property.financial_year WHERE id=$1`, [fy]);
    /* A council whose periods run 29th to 28th, named by the month they start in. */
    await tdb.query(`UPDATE property.gl_period SET name = 'Custom ' || period_no WHERE financial_year_id=$1`, [fy]);
    let r = await api('GET', `/api/budget/years/${fy}/periods`, null, gloria);
    ok('The budget asks the ledger for the year\'s periods', r.status === 200 && r.body.source === 'ledger' && r.body.labels[0] === 'Custom 1' && r.body.labels.length === 12, msg(r));
    r = await api('GET', `/api/budget/versions?financialYearId=${fy}`, null, gloria);
    const startsEmpty = Array.isArray(r.body) && r.body.length === 0;
    await tdb.query(`INSERT INTO property.gl_budget (account_id, financial_year_id, period_no, amount) SELECT id, $1, NULL, 12000 FROM property.gl_account WHERE code='5810'
                     ON CONFLICT (account_id, financial_year_id, period_no) DO UPDATE SET amount=EXCLUDED.amount`, [fy]).catch(() => undefined);
    r = await api('POST', '/api/budget/versions', { financialYearId: fy, code: 'GLB', name: 'From General Ledger, Budgets', kind: 'adopted', fromLedgerBudgetYearId: fy }, gloria);
    ok('A year\'s first budget can start from General Ledger, Budgets', r.status < 300 && r.body.copied >= 1, `${msg(r)} (there were ${startsEmpty ? 'no' : 'some'} versions)`);

    section('3. Budget settings and the worksheet');
    r = await api('PUT', '/api/budget/settings', { useCostCentre: false, useAccount: false }, gloria);
    ok('A budget needs the cost centre or the natural account, and says so', r.status === 400 && /at least one of the two/.test(msg(r)), msg(r));
    r = await api('PUT', '/api/budget/settings', { useSubProject: true, useProject: false }, gloria);
    ok('…and a sub project needs its project', r.status === 400 && /sub project sits under a project/i.test(msg(r)), msg(r));
    const settings = (await api('GET', '/api/budget/settings', null, gloria)).body;
    ok('The default approval chain is the unit\'s manager, then the directorate head', settings.steps.map((s) => s.rule).join(',') === 'unit_manager,directorate_head', JSON.stringify(settings.steps));

    /* An Org Structure: a directorate, a branch and a section, each with its manager. */
    const op = await val(`SELECT property.operational_structure()`);
    const unit = async (code, name, kind, parent) => val(`INSERT INTO property.org_unit (code, name, kind, parent_id, structure_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [code, name, kind, parent, op]);
    const position = async (num, title, u, up) => val(`INSERT INTO property.position (position_number, title, org_unit_id, reports_to_id, is_manager) VALUES ($1,$2,$3,$4,true) RETURNING id`, [num, title, u, up]);
    const DIR = await unit('DIR51', 'Assets Directorate (51)', 'directorate', null);
    const BR = await unit('BR51', 'Parks Branch (51)', 'branch', DIR);
    const SEC = await unit('SEC51', 'Gardens Section (51)', 'section', BR);
    const pDir = await position('P51-1', 'Director Assets (51)', DIR, null);
    const pBr = await position('P51-2', 'Manager Parks (51)', BR, pDir);
    const pSec = await position('P51-3', 'Coordinator Gardens (51)', SEC, pBr);
    const pOff = await position('P51-4', 'Gardens Officer (51)', SEC, pSec);
    for (const [u, p] of [[DIR, pDir], [BR, pBr], [SEC, pSec]]) await tdb.query(`UPDATE property.org_unit SET manager_position_id=$2 WHERE id=$1`, [u, p]);
    const role = (await api('POST', '/api/roles', { name: 'Budget manager (build 51)', permissions: ['approvals.view', 'approvals.edit', 'budget.view', 'budget.edit', 'finance.view'] }, gloria)).body?.id;
    const staff = {};
    for (const [u, name, pos] of [['dir51', 'Dana Director', pDir], ['mgr51', 'Max Manager', pBr], ['crd51', 'Casey Coord', pSec], ['off51', 'Olly Officer', pOff]]) {
      await api('POST', '/api/users', { username: u, password: 'copper-kettle-marigold-4', displayName: name, email: `${u}@council.example`, roleId: role, mustChangePassword: false }, gloria);
      const uid = await val(`SELECT id FROM platform.app_user WHERE username=$1`, [u]);
      const [fn, ln] = name.split(' ');
      const emp = await val(`INSERT INTO property.employee (employee_number, first_name, last_name, email, position_id, app_user_id, status, start_date) VALUES ($1,$2,$3,$4,$5,$6,'active','2025-01-01') RETURNING id`, [`E51-${u}`, fn, ln, `${u}@council.example`, pos, uid]);
      staff[u] = { id: uid, emp, token: (await api('POST', '/api/auth/login', { username: u, password: 'copper-kettle-marigold-4' })).body?.token };
    }
    ok('Staff with positions sign in', Object.values(staff).every((x) => x.token));
    await tdb.query(`INSERT INTO property.gl_cost_centre (code, name, kind, level, org_unit_id, sort_order) VALUES ('6510','Gardens (51)','function','cost_centre',$1,651), ('6520','Parks office (51)','function','service_area',$2,652)`, [SEC, BR]);
    /* The officer is the responsible officer for the Gardens cost centre. */
    await tdb.query(`UPDATE property.gl_cost_centre SET responsible_user_id=$1 WHERE code='6510'`, [staff.off51.id]);
    await api('POST', '/api/finance/projects', { code: '0511', name: 'Rose garden renewal', kind: 'capital', capitalCategory: 'renewal', fundingSource: 'reserves_internal', statusComment: 'Design complete' }, gloria);
    ok('A capital project records its category, funding and where it is up to', await val(`SELECT capital_category || '/' || funding_source || '/' || status_comment FROM property.gl_project WHERE code='0511'`) === 'renewal/reserves_internal/Design complete');

    r = await api('POST', '/api/budget/versions', { financialYearId: fy, code: 'B51', name: 'Budget (build 51)', kind: 'adopted' }, gloria);
    const vid = r.body?.id;
    ok('Finance opens a budget version', r.status < 300, msg(r));
    const months = [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 900];
    r = await api('POST', `/api/budget/versions/${vid}/lines`, { accountString: '6510-5820', description: 'Garden maintenance', basis: 'incremental', months }, staff.crd51.token);
    ok('A coordinator budgets their own cost centre by period', r.status < 300 && r.body.amount === 2000, msg(r));
    await api('POST', `/api/budget/versions/${vid}/lines`, { accountString: '6510-5400', description: 'Contractors', amount: 1200 }, staff.crd51.token);
    await api('POST', `/api/budget/versions/${vid}/lines`, { accountString: '6520-5400', description: 'Office materials', amount: 600 }, gloria);
    await api('POST', `/api/budget/versions/${vid}/lines`, { accountString: '6520-4400', description: 'Park hire fees', amount: 900 }, gloria);
    await api('POST', `/api/budget/versions/${vid}/lines`, { accountString: '6510-1400-0511', description: 'Rose garden renewal', amount: 50000 }, gloria);
    const ver = (await api('GET', `/api/budget/versions/${vid}`, null, gloria)).body;
    ok('The version carries the ledger\'s period names', ver.periodLabels?.[0] === 'Custom 1' && ver.periodLabels.length === 12, JSON.stringify(ver.periodLabels));
    let ws = (await api('GET', `/api/budget/versions/${vid}/worksheet?costCentre=true&account=true&project=false&subProject=false`, null, gloria)).body;
    const r6510 = ws.rows.find((x) => x.key === '6510-5820');
    ok('The worksheet has a row for each cost centre and account, across the year\'s periods', r6510 && r6510.months[11] === 900 && r6510.total === 2000 && ws.periodLabels[0] === 'Custom 1', JSON.stringify(ws.rows.map((x) => x.key)));
    const st6510 = ws.subtotals.find((s) => s.key === '6510' && s.depth === 1);
    ok('…a subtotal for each cost centre', st6510 && st6510.total === 53200, JSON.stringify(st6510));
    ok('…and income counts against the cost', ws.subtotals.find((s) => s.key === '6520')?.total === -300 && ws.totals.netCost.total === 2900, JSON.stringify(ws.totals));
    ws = (await api('GET', `/api/budget/versions/${vid}/worksheet?costCentre=false&account=true&project=false&subProject=false`, null, gloria)).body;
    const r5400 = ws.rows.find((x) => x.key === '5400');
    ok('With the cost centre switched off, the rows add the cost centres together', r5400 && r5400.total === 1800 && r5400.lines === 2 && !r5400.editable && /lines are added together/.test(r5400.why), JSON.stringify(r5400));
    ok('…and the totals do not change', ws.totals.netCost.total === 2900);
    ws = (await api('GET', `/api/budget/versions/${vid}/worksheet?costCentre=true&account=true&project=true&subProject=false`, null, gloria)).body;
    const rProj = ws.rows.find((x) => x.key === '6510-1400-0511');
    ok('With Project on, the project is its own part of the row', !!rProj && rProj.parts[2].name === 'Rose garden renewal' && ws.totals.capital.total === 50000);
    const line = ws.rows.find((x) => x.key === '6510-5820-0000');
    r = await api('PUT', `/api/budget/lines/${line.lineId}/periods`, { months: [200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200], netCost: true }, staff.crd51.token);
    ok('A row that is one line is edited in place, period by period', r.status < 300 && await val(`SELECT amount FROM property.budget_line WHERE id=$1`, [line.lineId]) === '2400.00', msg(r));
    r = await api('PUT', `/api/budget/lines/${line.lineId}/periods`, { months: Array(12).fill(1), netCost: true }, staff.mgr51.token);
    ok('…by the people responsible for it', r.status < 300, msg(r));
    await api('PUT', `/api/budget/lines/${line.lineId}/periods`, { months: Array(12).fill(200), netCost: true }, gloria);

    section('4. A quarterly review, up the Org Structure');
    r = await api('POST', `/api/budget/versions/${vid}/reviews`, { reviewKind: 'quarterly', quarter: 1 }, gloria);
    const rid = r.body?.id;
    ok('Finance opens the Q1 review', r.status < 300 && /^BR-/.test(r.body.reference) && /Q1 review/.test(r.body.name), msg(r));
    ok('…once for each quarter', (await api('POST', `/api/budget/versions/${vid}/reviews`, { reviewKind: 'quarterly', quarter: 1 }, gloria)).status === 409);
    r = await api('POST', `/api/budget/reviews/${rid}/variations`, { lineId: line.lineId, amount: 300, reason: 'Storm clean-up in the gardens', comment: 'Funded from savings in Q2' }, staff.off51.token);
    ok('An officer adds a variation to the review for their cost centre', r.status < 300 && r.body.inReview && !r.body.approvalReference, msg(r));
    const v1 = await row(`SELECT status, approval_id, review_round_id FROM property.budget_variation WHERE reference=$1`, [r.body?.reference]);
    ok('…it waits in the review, not in Approvals on its own', v1.status === 'pending' && !v1.approval_id && v1.review_round_id === rid);
    r = await api('POST', `/api/budget/reviews/${rid}/variations`, { accountString: '6520-4400', amount: 150, reason: 'More park hire bookings' }, staff.off51.token);
    ok('…and only for the cost centres they are responsible for', r.status === 403, msg(r));
    const cc6510 = await val(`SELECT id FROM property.gl_cost_centre WHERE code='6510'`);
    const cc6520 = await val(`SELECT id FROM property.gl_cost_centre WHERE code='6520'`);
    let chain = (await api('GET', `/api/budget/reviews/${rid}/chain/${cc6510}`, null, staff.off51.token)).body;
    ok('Before submitting, the officer sees the chain: the section\'s coordinator, then the director', chain.steps?.length === 2 && chain.steps[0].position === 'Coordinator Gardens (51)' && chain.steps[1].position === 'Director Assets (51)', JSON.stringify(chain));
    chain = (await api('GET', `/api/budget/reviews/${rid}/chain/${cc6510}`, null, staff.crd51.token)).body;
    ok('…a manager does not approve their own review: that step is skipped', chain.steps.length === 1 && chain.steps[0].position === 'Director Assets (51)' && chain.notes.some((n) => /that is you/.test(n)), JSON.stringify(chain));
    r = await api('POST', `/api/budget/reviews/${rid}/submit/${cc6510}`, { comment: 'Q1 for Gardens' }, staff.off51.token);
    ok('The review is submitted and step 1 goes to Approvals', r.status < 300 && r.body.steps.length === 2 && /^APR-/.test(r.body.approvalReference) && r.body.variations === 1 && r.body.net === 300, msg(r));
    ok('…and nothing in the budget has changed yet', await val(`SELECT amount FROM property.budget_line WHERE id=$1`, [line.lineId]) === '2400.00');
    ok('…and it cannot be changed while it is with its approvers', (await api('POST', `/api/budget/reviews/${rid}/variations`, { lineId: line.lineId, amount: 5, reason: 'One more change' }, staff.off51.token)).status === 409);
    let a1 = await row(`SELECT a.id, a.approver_position_id FROM property.budget_review_step t JOIN property.budget_review_submission s ON s.id=t.submission_id JOIN property.approval_request a ON a.id=t.approval_id WHERE s.cost_centre_id=$1 AND t.step_no=1`, [cc6510]);
    ok('Step 1 is with the coordinator', a1?.approver_position_id === pSec);
    r = await api('POST', `/api/approvals/${a1.id}/approve`, {}, staff.crd51.token);
    ok('The coordinator approves step 1', r.status < 300, msg(r));
    const a2 = await row(`SELECT a.id, a.approver_position_id, t.status FROM property.budget_review_step t JOIN property.budget_review_submission s ON s.id=t.submission_id JOIN property.approval_request a ON a.id=t.approval_id WHERE s.cost_centre_id=$1 AND t.step_no=2`, [cc6510]);
    ok('…and step 2 goes to the directorate head, the final approver', a2?.approver_position_id === pDir && a2.status === 'pending', JSON.stringify(a2));
    ok('…the budget still waits for the final approval', await val(`SELECT amount FROM property.budget_line WHERE id=$1`, [line.lineId]) === '2400.00');
    r = await api('POST', `/api/approvals/${a2.id}/approve`, {}, staff.dir51.token);
    ok('The director approves the review', r.status < 300, msg(r));
    ok('…and the budget line changes by the variation', await val(`SELECT amount FROM property.budget_line WHERE id=$1`, [line.lineId]) === '2700.00');
    const rd = (await api('GET', `/api/budget/reviews/${rid}`, null, gloria)).body;
    const sub = rd.submissions.find((s) => s.costCentreId === cc6510);
    ok('The review shows each step approved, and the cost centre approved', sub?.status === 'approved' && sub.steps.every((t) => t.status === 'approved') && rd.variations[0].status === 'approved' && rd.variations[0].favourable === false, JSON.stringify(sub));

    /* The next level up, and a nominee. */
    r = await api('PUT', '/api/budget/settings', { steps: [{ rule: 'unit_manager' }, { rule: 'next_up' }, { rule: 'directorate_head' }] }, gloria);
    ok('A council changes the approval chain', r.status < 300 && r.body.steps.filter((s) => s.isActive).length === 3, msg(r));
    await api('POST', `/api/budget/reviews/${rid}/variations`, { accountString: '6520-4400', amount: 150, reason: 'More park hire bookings' }, gloria);
    chain = (await api('GET', `/api/budget/reviews/${rid}/chain/${cc6520}?nomineeEmployeeId=${staff.crd51.emp}`, null, staff.mgr51.token)).body;
    ok('A manager can send their review first to a person they nominate, and it carries on up the chain', chain.steps[0].rule === 'nominee' && chain.steps[0].holder === 'Casey Coord' && chain.steps[chain.steps.length - 1].position === 'Director Assets (51)', JSON.stringify(chain));
    r = await api('POST', `/api/budget/reviews/${rid}/submit/${cc6520}`, { nomineeEmployeeId: staff.crd51.emp }, staff.mgr51.token);
    const n1 = await row(`SELECT a.nominated_employee_id::text AS nominee, a.approver_position_id FROM property.budget_review_step t JOIN property.budget_review_submission s ON s.id=t.submission_id JOIN property.approval_request a ON a.id=t.approval_id WHERE s.cost_centre_id=$1 AND t.step_no=1`, [cc6520]).catch(() => null);
    ok('…and step 1 goes to the nominee', r.status < 300 && (n1?.nominee === staff.crd51.emp || n1?.approver_position_id === pSec), `${msg(r)} ${JSON.stringify(n1)}`);
    const d1 = await val(`SELECT a.id FROM property.budget_review_step t JOIN property.budget_review_submission s ON s.id=t.submission_id JOIN property.approval_request a ON a.id=t.approval_id WHERE s.cost_centre_id=$1 AND t.step_no=1`, [cc6520]);
    r = await api('POST', `/api/approvals/${d1}/decline`, { note: 'Not this quarter', reason: 'Not this quarter' }, staff.crd51.token);
    ok('A declined review stops, and its variations do not change the budget', r.status < 300 && await val(`SELECT status FROM property.budget_review_submission WHERE cost_centre_id=$1`, [cc6520]) === 'declined'
      && await val(`SELECT amount FROM property.budget_line WHERE version_id=$1 AND description='Park hire fees'`, [vid]) === '900.00', msg(r));

    const rl = (await api('GET', `/api/budget/versions/${vid}/reviews`, null, gloria)).body || [];
    ok('The version lists its reviews, with their variations and submissions', rl.length === 1 && rl[0].variations >= 2 && rl[0].approved === 1, JSON.stringify(rl));
    r = await api('POST', `/api/budget/reviews/${rid}/variations`, { accountString: '6520-5400', amount: 50, reason: 'A change taken out again' }, gloria);
    const wv = await val(`SELECT id FROM property.budget_variation WHERE reference=$1`, [r.body?.reference]);
    r = await api('POST', `/api/budget/variations/${wv}/withdraw`, {}, gloria);
    ok('A variation not yet submitted can be taken out of the review', r.status < 300 && await val(`SELECT status FROM property.budget_variation WHERE id=$1`, [wv]) === 'withdrawn', msg(r));

    section('5. The Quarterly Budget Review Statement');
    r = await api('PUT', `/api/budget/reviews/${rid}`, { raoPosition: 'unsatisfactory' }, gloria);
    ok('An unsatisfactory position needs its recommendations', r.status === 400 && /recommendations/.test(msg(r)));
    r = await api('PUT', `/api/budget/reviews/${rid}`, { status: 'resolved' }, gloria);
    ok('…and a review is resolved only with the council\'s resolution', r.status === 400 && /resolution/.test(msg(r)));
    r = await api('PUT', `/api/budget/reviews/${rid}`, { raoPosition: 'satisfactory', raoSignedBy: 'Pat Finance', resolutionRef: 'Resolution 2026/123', resolutionDate: '2026-11-24', status: 'resolved' }, gloria);
    ok('Finance records the statement and the resolution', r.status < 300 && r.body.status === 'resolved', msg(r));
    const q = (await api('GET', `/api/budget/reviews/${rid}/qbrs`, null, gloria)).body;
    const cons = q.incomeAndExpenses?.[0];
    ok('The statement has the Office of Local Government\'s income and expense lines', cons && cons.income.map((l) => l.label).includes('Rates and annual charges') && cons.expense.map((l) => l.label).includes('Employee benefits and on-costs') && cons.expense.some((l) => l.code === 'materials_services'), JSON.stringify(cons?.income?.map((l) => l.label)));
    const mat = cons.expense.find((l) => l.code === 'materials_services');
    ok('…with original budget, revised, recommended, projected year end, variance and actual to date', ['prevActual', 'original', 'revised', 'recommended', 'pye', 'variance', 'actualYtd'].every((k) => k in mat) && mat.recommended === 300 && Math.abs(mat.pye - (mat.revised + 300)) < 0.01, JSON.stringify(mat));
    ok('…the operating result, before capital grants and excluding depreciation', 'operatingResult' in cons && 'beforeCapitalGrants' in cons && 'operatingResultExDepreciation' in cons);
    ok('…the capital statement by category and funding', q.capitalStatement.expenditure.find((x) => x.code === 'renewal')?.pye === 50000 && q.capitalStatement.funding.find((x) => x.code === 'reserves_internal')?.pye === 50000 && q.capitalStatement.projects[0]?.comment === 'Design complete', JSON.stringify(q.capitalStatement.expenditure));
    ok('…cash and investments, reserves, borrowings and developer contributions', 'totalCash' in q.cash && Array.isArray(q.cash.external) && 'totalOutstanding' in q.borrowings && Array.isArray(q.contributions));
    ok('…key performance indicators with their benchmarks', q.kpis.benchmarks.ownSourceRevenue === '60% or more' && 'operatingPerformance' in q.kpis.projected);
    ok('…the recommended variations, favourable or not, with their reasons', q.recommended.some((x) => x.amount === 300 && x.favourable === false && /Storm/.test(x.reason)));
    ok('…and the Responsible Accounting Officer\'s statement', /Quarterly Budget Review Statement/.test(q.rao.statement) && q.rao.signedBy === 'Pat Finance' && q.round.resolutionRef === 'Resolution 2026/123');
    const html = await api('GET', `/api/budget/reviews/${rid}/qbrs.html`, null, gloria);
    ok('The statement prints, landscape, in $000\'s, every part on its own page', html.status === 200 && /size:A4 landscape/.test(html.text) && /\$000's/.test(html.text)
      && ['Responsible Accounting Officer statement', 'Financial overview', 'Income and expenses budget review statement', 'Capital budget review statement', 'Cash and investments budget review statement', 'Developer contributions', 'Key performance indicators', 'Contracts, consultancy and legal expenses', 'Recommended variations', 'Variance analysis'].every((t) => html.text.includes(t)));
    const map = (await api('GET', '/api/budget/qbrs-lines', null, gloria)).body;
    const a5600 = map.accounts.find((a) => a.code === '5600');
    ok('Each account is reported on the line its nature implies', a5600?.line === 'other_expenses' && !a5600.set);
    r = await api('PUT', `/api/budget/qbrs-lines/${a5600.id}`, { line: 'materials_services' }, gloria);
    ok('…and Finance can report it elsewhere', r.status < 300 && (await api('GET', '/api/budget/qbrs-lines', null, gloria)).body.accounts.find((a) => a.code === '5600').line === 'materials_services');
    ok('…but only on a line of the right kind', (await api('PUT', `/api/budget/qbrs-lines/${a5600.id}`, { line: 'rates_annual_charges' }, gloria)).status === 400);

    section('6. Maps, System Health and backups');
    r = await api('PATCH', '/api/gis/maps', { provider: 'google', googleApiKey: '' }, gloria);
    let dir = (await api('GET', '/api/integration/directory', null, gloria)).body || [];
    ok('Choosing Google with no key says the maps stay on OpenStreetMap until one is saved', /OpenStreetMap \(Google is chosen but has no key\)/.test(dir.find((d) => d.key === 'maps')?.detail || ''), JSON.stringify(dir.find((d) => d.key === 'maps')));
    await api('PATCH', '/api/gis/maps', { provider: 'osm' }, gloria);
    dir = (await api('GET', '/api/integration/directory', null, gloria)).body || [];
    ok('…and OpenStreetMap is named as the default', /maps from OpenStreetMap/.test(dir.find((d) => d.key === 'maps')?.detail || ''));
    for (let i = 0; i < 6; i++) await tdb.query(`INSERT INTO platform.job (queue, payload, status, last_error, finished_at) VALUES ('email', '{}'::jsonb, 'failed', 'Could not reach Microsoft to authenticate', now())`);
    let h = (await api('POST', '/api/ops/health/run', {}, gloria)).body;
    ok('Dead letters show on System Health', h.deadLetters >= 6, String(h.deadLetters));
    r = await api('POST', '/api/ops/health/dead-letters/dismiss', { queue: 'email', note: 'x' }, gloria);
    ok('Clearing them needs a reason', r.status === 400);
    r = await api('POST', '/api/ops/health/dead-letters/dismiss', { queue: 'email', note: 'Test emails sent before Microsoft 365 was connected' }, gloria);
    ok('An administrator clears them, with the reason', r.status < 300 && r.body.dismissed >= 6 && r.body.health.deadLetters === 0, msg(r));
    await tdb.query(`INSERT INTO platform.job (queue, payload, status, last_error, finished_at) VALUES ('sms', '{}'::jsonb, 'failed', 'No gateway', now())`);
    r = await api('POST', '/api/ops/health/dead-letters/retry', { queue: 'sms' }, gloria);
    ok('…or puts them back in the queue once the cause is fixed', r.status < 300 && r.body.retried === 1, msg(r));
    ok('…they are kept, marked with who and why', Number(await val(`SELECT count(*) FROM platform.job WHERE dismissed_at IS NOT NULL AND dismissed_note LIKE 'Test emails%'`)) >= 6);
    h = (await api('GET', '/api/ops/health', null, gloria)).body;
    const failing = h.checks.find((c) => !c.ok);
    if (failing) {
      r = await api('POST', '/api/ops/health/acknowledge', { checkKey: failing.key, note: 'Understood, not needed until go-live', days: 7 }, gloria);
      const c2 = r.body?.checks?.find((c) => c.key === failing.key);
      ok('A failing check is acknowledged, with the reason, and no longer counts', r.status < 300 && !!c2?.acknowledged && /go-live/.test(c2.acknowledged.note), msg(r));
      r = await api('DELETE', `/api/ops/health/acknowledge/${failing.key}`, null, gloria);
      ok('…and the acknowledgement can be undone', r.status < 300 && !r.body.checks.find((c) => c.key === failing.key)?.acknowledged);
    } else ok('A failing check is acknowledged (every check passed here, so a passing one is refused)', (await api('POST', '/api/ops/health/acknowledge', { checkKey: h.checks[0]?.key, note: 'Nothing wrong at all' }, gloria)).status === 400);
    const officer = staff.off51.token;
    ok('Only an administrator clears System Health', (await api('POST', '/api/ops/health/dead-letters/dismiss', { note: 'Trying it as an officer' }, officer)).status === 403);
    const bid = await val(`INSERT INTO platform.backup_run (finished_at, status, file_name, host, note) VALUES (now(), 'failed', NULL, 'test', 'A failed test backup') RETURNING id`);
    r = await api('DELETE', `/api/ops/backups/${bid}`, { note: 'Test backup before go-live' }, gloria);
    const listed = (await api('GET', '/api/ops/backups', null, gloria)).body?.runs || [];
    ok('An administrator deletes a backup record from the list', r.status < 300 && !listed.some((x) => String(x.id) === String(bid)), msg(r));
    ok('…and it is kept in the history, marked removed with the reason', /Test backup before go-live/.test(await val(`SELECT removed_note FROM platform.backup_run WHERE id=$1`, [bid]) || ''));

    const health = (await api('GET', '/health')).body;
    ok('The build is stamped', /crm-2026-11-/.test(JSON.stringify(health)));
  } catch (e) { fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`); }
  console.log(`\nBuild 51: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
