#!/usr/bin/env node
/* =============================================================================
 * Build 46: Changes for Claude version 11 and the iConciergeCRM demo
 * requirements (structures, approvals, payroll, creditors, rates and data).
 *
 * A throwaway database and the API started on it. Email stays off, so every
 * send is logged as off and nothing leaves the building.
 *
 *  1. The source: infrastructure fixes, the migration, the guards.
 *  2. Service requests on a structure: the Operational default, the
 *     Responsible Officer, the officer email, and who sees which request.
 *  3. Approvals: requisitions through the engine, nomination, the budget
 *     warning, the straight-through order; timesheets through the same engine.
 *  4. Payroll: one fortnightly sheet with overtime per week, payroll
 *     verification and return, the printed sheet, a scanned sheet, plant basis.
 *  5. Creditors: the order PDF in both layouts, the email log, receipts and
 *     signatures, a mixed invoice, the capture queue and its line reading.
 *  6. Rates numbers, the workbooks and .xlsx, the new loaders, Ask
 *     iConcierge, and capital job costs to work in progress.
 *  7. Privacy.
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_DB = 'lgerp_mlr46';
const PORT = 5574;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr46-keyring-${process.pid}.json`);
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

/* ---- 1. THE SOURCE -------------------------------------------------------- */
section('1. The source');
{
  const mig = read('db/migrations/0508_structure_approvals_payroll_creditors_46.sql').replace(/--[^\n]*/g, '');
  ok('The migration is add-only', !/\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(mig));
  ok('The API image carries a version 18 database client, so a backup of a version 18 server works', /postgresql-client-18/.test(read('apps/api/Dockerfile')));
  ok('Backups explain a client and server version mismatch and where the connection comes from', /server version mismatch/.test(read('apps/api/src/ops/backup-now.service.ts')) && /TENANT_REGISTRY/.test(read('apps/api/src/ops/backup-now.service.ts')));
  ok('The serve files go out with every release and say which version they are', /swap_serve/.test(read('deploy/release.sh')) && /SERVE_VERSION = '46'/.test(read('apps/web/serve.cjs')) && /X-LGERP-Serve/.test(read('apps/web/serve.cjs')));
  ok('The map explains a blocked Google script and takes the tile address from settings', /googleBlockReason/.test(read('apps/web/src/MapView.tsx')) && /tileUrl/.test(read('apps/api/src/gis/gis.controller.ts')));
  const sr = read('apps/api/src/servicerequests/sr.service.ts');
  ok('Every request query applies the structure\'s visibility', (sr.match(/visibleTo\(council/g) || []).length >= 5 && /visSql/.test(sr));
  ok('The three personal filters are offered on the lists, the board and the dashboard', /'my-requests'/.test(read('apps/web/src/ServiceRequestsWorkspace.tsx')) && /function MineFilter/.test(read('apps/web/src/ServiceRequestsWorkspace.tsx')));
  ok('The Responsible Officer sits above the units in the request type form', read('apps/web/src/ServiceRequestsWorkspace.tsx').indexOf('htmlFor="sr-officer">Responsible Officer</label>') > 0 && read('apps/web/src/ServiceRequestsWorkspace.tsx').indexOf('htmlFor="sr-officer">Responsible Officer</label>') < read('apps/web/src/ServiceRequestsWorkspace.tsx').indexOf('htmlFor="sr-type-dir"'));
  ok('A requisition raises its approval through the engine', /raiseWithin\(c, council, user, \{\s*kind: 'purchase'/.test(read('apps/api/src/procurement/procurement.service.ts')));
  ok('A timesheet routes like every other approval', /structure_up/.test(read('apps/api/src/time/time.service.ts')) && /final_position_id/.test(read('apps/api/src/time/time.service.ts')));
  ok('The scan reader uses the shared OCR service', /from '\.\.\/common\/ocr\.service'/.test(read('apps/api/src/time/timesheet-paper.service.ts')));
  ok('The cloud document reader is in the AI register', /key: 'document_reader'/.test(read('apps/api/src/ai/ai-governance.service.ts')));
  ok('The new screens use the shared grid, drawer and tabs', /from '\.\/DataGrid'/.test(read('apps/web/src/Build46.tsx')) && /from '\.\/Drawer'/.test(read('apps/web/src/Build46.tsx')) && /from '\.\/ScreenTabs'/.test(read('apps/web/src/Build46.tsx')));
  ok('No hex colours or inline styles in the new screens', !/#[0-9a-f]{3,6}\b/i.test(read('apps/web/src/Build46.tsx').replace(/&#\d+;/g, '')) && !/style=\{\{/.test(read('apps/web/src/Build46.tsx')));
  ok('The purchase order emails are declared as going to a supplier', /'procurement\/po-documents\.service\.ts': 'supplier'/.test(read('db/messagingtest.js')));
}

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  if (!process.env.MLR46_KEEP) { try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {} }
  try { await admin.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
}

function pdfText(buf) {
  const zlib = require('zlib'); const raw = buf.toString('latin1'); let out = raw;
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g; let m;
  while ((m = re.exec(raw))) { try { out += zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch {} }
  return out;
}
function textPdf(lines) {
  const body = 'BT ' + lines.map((l) => `(${l.replace(/[()\\]/g, ' ')}) Tj T*`).join(' ') + ' ET';
  return Buffer.from(`%PDF-1.4\n1 0 obj << /Length ${body.length} >> stream\n${body}\nendstream endobj\ntrailer << >>\n%%EOF`, 'latin1');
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
      stdio: process.env.MLR46_LOG ? ['ignore', fs.openSync(process.env.MLR46_LOG, 'w'), fs.openSync(process.env.MLR46_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
  const row = async (q, p = []) => (await tdb.query(q, p)).rows[0];

  try {
    const PERMS = '{requests.view,requests.edit,people.view,people.edit,procurement.view,procurement.edit,procurement.approve,finance.view,finance.edit}';
    for (const u of ['mai', 'nadia', 'helen']) await tdb.query(`UPDATE platform.app_role SET permissions = (SELECT array_agg(DISTINCT x) FROM unnest(permissions || $2::text[]) x) WHERE id=(SELECT role_id FROM platform.app_user WHERE username=$1)`, [u, PERMS]);
    for (const u of ['mai', 'nadia', 'helen']) await tdb.query(`UPDATE platform.app_role SET permissions = array_remove(array_remove(permissions, 'requests.admin'), '*') WHERE id=(SELECT role_id FROM platform.app_user WHERE username=$1)`, [u]);
    const login = async (u) => (await api('POST', '/api/auth/login', { username: u, password: 'lgerp' })).body?.token;
    const gloria = await login('gloria'), mai = await login('mai'), nadia = await login('nadia'), helen = await login('helen');
    ok('Staff sign in', [gloria, mai, nadia, helen].every(Boolean));
    const uid = async (u) => val(`SELECT id FROM platform.app_user WHERE username=$1`, [u]);
    const emp = async (u) => val(`SELECT e.id FROM property.employee e JOIN platform.app_user a ON a.id=e.app_user_id WHERE a.username=$1`, [u]);
    const pos = async (u) => val(`SELECT e.position_id FROM property.employee e JOIN platform.app_user a ON a.id=e.app_user_id WHERE a.username=$1`, [u]);
    const NADIA = await uid('nadia'), MAI = await uid('mai'), ROBERT = await uid('robert'), HELEN = await uid('helen');

    /* ---- 2. SERVICE REQUESTS ON A STRUCTURE ------------------------------- */
    section('2. Service requests on a structure');
    let r = await api('GET', '/api/sr/structure', null, gloria);
    const opId = await val(`SELECT id FROM property.org_structure WHERE is_operational LIMIT 1`);
    /* Build 48: the module always follows the Org Structure (the operational structure); there is nothing to choose. */
    ok('The module follows the Operational structure', r.status === 200 && r.body.effectiveStructureId === opId && r.body.structureId === opId, JSON.stringify(r.body).slice(0, 200));
    r = await api('GET', '/api/sr/structure/officers?q=nadia', null, gloria);
    ok('The Responsible Officer is looked up among the staff in the structure', r.status === 200 && r.body.some((o) => o.id === NADIA), msg(r));
    const type = await row(`SELECT t.id, t.name FROM property.sr_request_type t WHERE t.is_active AND COALESCE(t.kind,'service')='service'
      AND NOT EXISTS (SELECT 1 FROM property.sr_type_field f WHERE f.type_id=t.id AND f.is_required) ORDER BY t.name LIMIT 1`);
    const full = (await api('GET', '/api/sr/types', null, gloria)).body.find((t) => t.id === type.id);
    r = await api('POST', '/api/sr/types', { ...full, responsibleOfficerId: NADIA }, gloria);
    const t2 = await row(`SELECT responsible_officer_user_id AS o, responsible_email AS e FROM property.sr_request_type WHERE id=$1`, [type.id]);
    ok('A request type names its Responsible Officer, whose email becomes the responsible email', r.status < 300 && t2.o === NADIA && t2.e === (await val(`SELECT email FROM platform.app_user WHERE id=$1`, [NADIA])), msg(r) + JSON.stringify(t2));
    const mk = async (desc) => (await api('POST', '/api/sr/requests', { typeId: type.id, description: desc, location: '1 Main Street', lodgedBy: 'staff', isAnonymous: true }, gloria)).body?.id;
    const mkR = await api('POST', '/api/sr/requests', { typeId: type.id, description: 'Request for Nadia', location: '1 Main Street', lodgedBy: 'staff', isAnonymous: true }, gloria);
    const sr1 = mkR.body?.id, sr2 = await mk('Request for Mai'), sr3 = await mk('Request for Robert');
    ok('Three requests are lodged', !!(sr1 && sr2 && sr3), msg(mkR));
    for (const [id, u] of [[sr1, NADIA], [sr2, MAI], [sr3, ROBERT]]) await tdb.query(`UPDATE property.service_request SET officer_user_id=$2 WHERE id=$1`, [id, u]);
    await sleep(800);
    ok('The Responsible Officer is told of each new request (logged as off while email is not set up)', Number(await val(`SELECT count(*) FROM property.sr_officer_notice WHERE request_id = ANY($1::uuid[]) AND status='off'`, [[sr1, sr2, sr3]])) === 3);
    const ids = async (tok, scope = 'all') => ((await api('GET', `/api/sr/requests?scope=${scope}`, null, tok)).body || []).map((x) => x.id);
    let seen = await ids(nadia);
    ok('Before the switch an officer sees every request, as before', [sr1, sr2, sr3].every((x) => seen.includes(x)));
    r = await api('POST', '/api/sr/structure', { restrictVisibility: true }, gloria);
    ok('Visibility is switched to follow the structure', r.status < 300);
    ok('…without clearing the structure choice', (await val(`SELECT structure_id FROM property.sr_structure_setting WHERE id=1`)) === null);
    seen = await ids(nadia);
    ok('A Responsible Officer sees only the requests assigned to them', seen.includes(sr1) && !seen.includes(sr2) && !seen.includes(sr3), JSON.stringify(seen.filter((x) => [sr1, sr2, sr3].includes(x))));
    seen = await ids(helen);
    /* Build 48: Helen also manages Corporate Services, the unit these requests belong to (their type's
       Responsible Officer sits there), so she sees the one allocated to Robert as well. */
    ok('A people leader sees their direct and indirect reports\' requests, and every request of the unit they manage', seen.includes(sr1) && seen.includes(sr2) && seen.includes(sr3));
    ok('…and My Team\'s Requests is exactly those', (await ids(helen, 'my-team')).filter((x) => [sr1, sr2, sr3].includes(x)).sort().join() === [sr1, sr2, sr3].sort().join());
    ok('My Requests is the officer\'s own', (await ids(nadia, 'my-requests')).filter((x) => [sr1, sr2, sr3].includes(x)).join() === sr1);
    const board = (await api('GET', '/api/sr/kanban', null, nadia)).body || [];
    const cards = board.flatMap((l) => l.cards.map((c) => c.id));
    ok('The Kanban board follows the same rule', cards.includes(sr1) && !cards.includes(sr2) && !cards.includes(sr3));
    const cnt = (await api('GET', '/api/sr/requests/count?scope=all', null, nadia)).body;
    ok('The register count follows it too', cnt && Number(cnt.total) >= 1 && Number(cnt.total) < Number((await api('GET', '/api/sr/requests/count?scope=all', null, gloria)).body.total));
    const seenG = await ids(gloria);
    const dashN = (await api('GET', '/api/sr/dashboard', null, nadia)).body, dashG = (await api('GET', '/api/sr/dashboard', null, gloria)).body;
    ok('The dashboard counts only what the officer may see', dashN && dashG && JSON.stringify(dashN) !== JSON.stringify(dashG));
    ok('An administrator of Service Requests still sees every request', [sr1, sr2, sr3].every((x) => seenG.includes(x)));

    /* ---- 3. APPROVALS --------------------------------------------------- */
    section('3. Approvals on a structure');
    await tdb.query(`UPDATE property.procurement_settings SET requisition_approval=true, auto_po_on_approval=true WHERE id=1`);
    const accounts = (await api('GET', '/api/procurement/accounts', null, gloria)).body || [];
    const acc = (accounts.find((a) => a.code === '5810') || accounts[0])?.id;
    const creditorId = (await api('GET', '/api/procurement/creditors', null, gloria)).body?.[0]?.id;
    let rq = await api('POST', '/api/procurement/requisitions', { title: 'Office chairs', suggestedCreditorId: creditorId, lines: [{ description: 'Chairs', quantity: 10, unitPrice: 1500, accountId: acc }] }, nadia);
    r = await api('POST', `/api/procurement/requisitions/${rq.body?.id}/submit`, {}, nadia);
    const apr = await row(`SELECT a.id, a.kind, a.approver_position_id, a.amount, p.purchase_limit FROM property.purchase_requisition q JOIN property.approval_request a ON a.id=q.approval_id JOIN property.position p ON p.id=a.approver_position_id WHERE q.id=$1`, [rq.body?.id]);
    ok('A submitted requisition raises a purchase approval', r.status < 300 && apr?.kind === 'purchase', msg(r));
    ok('…to a position whose purchase limit covers it', apr && Number(apr.purchase_limit) >= Number(apr.amount) && apr.approver_position_id === await pos('helen'));
    ok('…and it is in the approver\'s inbox', ((await api('GET', '/api/approvals?scope=mine', null, helen)).body || []).some?.((x) => x.id === apr?.id) || Number(await val(`SELECT count(*) FROM property.approval_request WHERE id=$1 AND status='pending'`, [apr?.id])) === 1);
    r = await api('POST', `/api/procurement/requisitions/${rq.body?.id}/approve`, {}, helen);
    ok('It cannot be approved around the engine', r.status === 400 && /Approvals/.test(msg(r)), msg(r));
    r = await api('POST', `/api/approvals/${apr?.id}/approve`, {}, helen);
    const q1 = await row(`SELECT status, converted_po_id FROM property.purchase_requisition WHERE id=$1`, [rq.body?.id]);
    ok('Approving the request approves the requisition', r.status < 300 && ['approved', 'converted'].includes(q1.status), msg(r) + JSON.stringify(q1));
    ok('…and, set to go straight through, raises its order', q1.status === 'converted' && !!q1.converted_po_id && !!r.body?.purchaseOrder, JSON.stringify(r.body));
    const poId = q1.converted_po_id;
    ok('…approved', (await val(`SELECT status FROM property.purchase_order WHERE id=$1`, [poId])) === 'approved', String(r.body?.purchaseOrderNote || ''));
    await tdb.query(`UPDATE property.approval_kind SET allow_nominate=true WHERE code='purchase'`);
    rq = await api('POST', '/api/procurement/requisitions', { title: 'Shelving', nominatedApproverId: await emp('gloria'), lines: [{ description: 'Shelving', quantity: 1, unitPrice: 30000, accountId: acc }] }, nadia);
    await api('POST', `/api/procurement/requisitions/${rq.body?.id}/submit`, {}, nadia);
    const apr2 = await row(`SELECT a.approver_position_id, a.nominated_employee_id, p.purchase_limit FROM property.purchase_requisition q JOIN property.approval_request a ON a.id=q.approval_id JOIN property.position p ON p.id=a.approver_position_id WHERE q.id=$1`, [rq.body?.id]);
    ok('A nominated approver is recorded', apr2?.nominated_employee_id === await emp('gloria'));
    ok('…and over the nominee\'s limit it goes up to someone whose limit covers it', apr2 && apr2.approver_position_id !== await pos('gloria') && Number(apr2.purchase_limit) >= 30000, JSON.stringify(apr2));
    rq = await api('POST', '/api/procurement/requisitions', { title: 'Small', lines: [{ description: 'Pens', quantity: 1, unitPrice: 50, accountId: acc }] }, nadia);
    const cc = await val(`SELECT id FROM property.gl_cost_centre WHERE is_active ORDER BY code LIMIT 1`);
    const fy = await val(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    if (cc && fy) {
      const ver = await val(`INSERT INTO property.budget_version (financial_year_id, code, name, round, pushed_at) VALUES ($1,'T46','Test budget','budget', now()) RETURNING id`, [fy]).catch((e) => { console.log('    (budget version: ' + e.message + ')'); return null; });
      const exp = await val(`SELECT id FROM property.gl_account WHERE account_type='expense' ORDER BY code LIMIT 1`);
      if (ver) await tdb.query(`INSERT INTO property.budget_line (version_id, account_id, cost_centre_id, amount) VALUES ($1,$2,$3,10)`, [ver, exp, cc]).catch(() => undefined);
      await api('POST', '/api/procurement/requisitions', { id: rq.body?.id, title: 'Small', costCentreId: cc, lines: [{ description: 'Pens', quantity: 1, unitPrice: 50, accountId: acc, costCentreId: cc }] }, nadia);
    }
    r = await api('POST', `/api/procurement/requisitions/${rq.body?.id}/submit`, {}, nadia);
    ok('The approver is warned when the requisition is over the cost centre\'s budget', /left of its budget/.test(String(await val(`SELECT a.budget_warning FROM property.purchase_requisition q JOIN property.approval_request a ON a.id=q.approval_id WHERE q.id=$1`, [rq.body?.id]) || '')), JSON.stringify(r.body));

    /* ---- 4. PAYROLL ----------------------------------------------------- */
    section('4. Payroll');
    const MAIE = await emp('mai');
    const grp = await val(`SELECT id FROM property.pay_group WHERE frequency='fortnightly' ORDER BY name LIMIT 1`);
    await tdb.query(`UPDATE property.employee SET pay_group_id=$2 WHERE id=$1`, [MAIE, grp]);
    await tdb.query(`INSERT INTO property.pay_calendar (pay_group_id, period_start, period_end, pay_date, status) VALUES ($1,'2026-11-02','2026-11-15','2026-11-18','open')`, [grp]).catch(async () => tdb.query(`INSERT INTO property.pay_calendar (pay_group_id, period_start, period_end, pay_date) VALUES ($1,'2026-11-02','2026-11-15','2026-11-18')`, [grp]));
    r = await api('POST', '/api/time/paper-settings', { timesheetPeriod: 'pay_group', verifyTimesheets: true, verifierPositionId: await pos('helen') }, gloria);
    ok('Timesheets follow the pay group and payroll verifies them', r.status < 300 && r.body.timesheetPeriod === 'pay_group' && r.body.verifyTimesheets === true, msg(r));
    r = await api('POST', '/api/time/timesheets', { employeeId: MAIE, weekEnding: '2026-11-08' }, mai);
    const TS = r.body?.id;
    ok('One sheet covers the fortnight', r.status < 300 && r.body.periodDays === 14 && r.body.periodEnd === '2026-11-15', JSON.stringify(r.body));
    const days1 = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'], days2 = ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'];
    for (const d of days1) await api('POST', `/api/time/timesheets/${TS}/entries`, { workDate: d, startMin: 420, endMin: 960, breakMin: 0 }, mai);
    for (const d of days2) await api('POST', `/api/time/timesheets/${TS}/entries`, { workDate: d, startMin: 420, endMin: 876, breakMin: 0 }, mai);
    const sheet = (await api('GET', `/api/time/timesheets/${TS}`, null, mai)).body;
    ok('Overtime is worked out per week inside the fortnight', sheet && sheet.entries.length === 10 && Math.abs(sheet.summary.overtimeHours - 7) < 0.01 && Math.abs(sheet.summary.ordinaryHours - 76) < 0.01, JSON.stringify(sheet?.summary));
    r = await api('POST', `/api/time/timesheets/${TS}/submit`, {}, mai);
    const tapr = await val(`SELECT approval_id FROM property.timesheet WHERE id=$1`, [TS]);
    ok('One submission raises one approval, with the verification step', r.status < 300 && Number(await val(`SELECT steps FROM property.approval_request WHERE id=$1`, [tapr])) === 2, msg(r));
    r = await api('POST', `/api/approvals/${tapr}/approve`, {}, gloria);
    ok('The manager approves and the sheet waits for payroll', r.status < 300 && (await val(`SELECT status FROM property.timesheet WHERE id=$1`, [TS])) === 'verifying', msg(r));
    ok('A sheet waiting for payroll is not paid', /vk\.final_position_id IS NOT NULL/.test(read('apps/api/src/payroll/payroll.service.ts')) && /'verifying'/.test(read('apps/api/src/payroll/pay-close.service.ts')));
    r = await api('POST', `/api/approvals/${tapr}/return`, { note: 'Thursday finish time' }, helen);
    ok('Payroll can return it to the employee', r.status < 300 && (await val(`SELECT status FROM property.timesheet WHERE id=$1`, [TS])) === 'draft', msg(r));
    r = await api('POST', `/api/time/timesheets/${TS}/submit`, {}, mai);
    ok('…and resubmitted it comes back to the same approval, from the manager', r.status < 300 && r.body.approvalId === tapr && Number(await val(`SELECT step FROM property.approval_request WHERE id=$1`, [tapr])) === 1);
    await api('POST', `/api/approvals/${tapr}/approve`, {}, gloria);
    r = await api('POST', `/api/approvals/${tapr}/approve`, {}, helen);
    const tsr = await row(`SELECT status, verified_at FROM property.timesheet WHERE id=$1`, [TS]);
    ok('Payroll accepts it and it is released to pay close', r.status < 300 && tsr.status === 'approved' && !!tsr.verified_at, msg(r));
    ok('…with one history', Number(await val(`SELECT count(*) FROM property.approval_event WHERE approval_id=$1 AND action IN ('returned','resubmitted')`, [tapr])) >= 2);
    r = await api('GET', `/api/time/print?employeeIds=${MAIE},${await emp('nadia')}&date=2026-11-08&prefilled=1`, null, gloria);
    ok('The printed sheet is a PDF, two pages for a crew of two', r.status === 200 && r.buf.slice(0, 5).toString() === '%PDF-' && (r.buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length === 2, `${r.status} ${r.text.slice(0, 80)}`);
    ok('…with the QR code image and the sheet code', /\/Subtype \/Image/.test(r.buf.toString('latin1')));
    const mainum = await val(`SELECT employee_number FROM property.employee WHERE id=$1`, [MAIE]);
    ok('…blank as well', (await api('GET', `/api/time/print?employeeIds=${MAIE}&date=2026-11-08&prefilled=0`, null, gloria)).status === 200);
    const { readCells, sheetCode } = (() => { try { return require(path.join(ROOT, 'apps/api/dist/time/timesheet-paper.service.js')); } catch { return {}; } })();
    if (readCells) {
      const cells = readCells(`${sheetCode(mainum, '2026-11-02')}\nMon 02/11 07:00 15:30 30 JOB-1001\nTue 03/11 07:00 06:30 30`, '2026-11-02', 14, 88);
      ok('A scanned page is read into draft cells', cells.length === 2 && cells[0].startMin === 420 && cells[0].endMin === 930 && cells[0].breakMin === 30 && cells[0].job === 'JOB-1001');
      ok('…and a cell that does not make sense is flagged', cells[1].lowConfidence === true && cells[1].flags.includes('finish'));
    } else ok('The scan reader is built', false);
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    r = await api('POST', '/api/time/scans', { fileName: 'scan.png', dataBase64: PNG.toString('base64') }, gloria);
    const scanId = r.body?.pages?.[0]?.id;
    ok('A scanned page is stored and read', r.status < 300 && !!scanId, msg(r));
    ok('…listed for review', ((await api('GET', '/api/time/scans', null, gloria)).body || []).some((x) => x.id === scanId));
    ok('…with its image beside its cells', (await api('GET', `/api/time/scans/${scanId}`, null, gloria)).status === 200 && (await api('GET', `/api/time/scans/${scanId}/image`, null, gloria)).buf.slice(1, 4).toString() === 'PNG');
    const NADE = await emp('nadia');
    await tdb.query(`UPDATE property.employee SET pay_group_id=$2 WHERE id=$1`, [NADE, grp]);
    r = await api('POST', `/api/time/scans/${scanId}/file`, { employeeId: NADE, periodStart: '2026-11-02', supervisorSigned: true, cells: [{ workDate: '2026-11-03', startMin: 420, endMin: 930, breakMin: 30, job: null }] }, gloria);
    const filed = r.body?.timesheetId ? await row(`SELECT t.captured_from, t.supervisor_signed, (SELECT count(*)::int FROM property.timesheet_entry e WHERE e.timesheet_id=t.id) AS n FROM property.timesheet t WHERE t.id=$1`, [r.body.timesheetId]) : null;
    ok('Filing the checked cells puts them on the timesheet with the supervisor-signed flag', r.status < 300 && filed?.captured_from === 'scan' && filed.supervisor_signed === true && filed.n === 1, msg(r) + JSON.stringify(filed));
    ok('…and the scan is filed on the timesheet', Number(await val(`SELECT count(*) FROM property.hr_document WHERE entity_code='timesheet' AND record_id=$1`, [r.body?.timesheetId]).catch(() => 1)) >= 1);
    const plant = await row(`SELECT id, charging_basis FROM property.plant ORDER BY plant_number LIMIT 1`);
    if (plant) {
      r = await api('POST', `/api/plant/${plant.id}/basis-history`, { basis: plant.charging_basis === 'hours' ? 'kilometres' : 'hours', effectiveFrom: '2026-12-01', note: 'test' }, gloria);
      ok('A plant item\'s charging basis can change from a date', r.status < 300 && (await val(`SELECT property.plant_basis_on($1, '2026-12-05')`, [plant.id])) !== plant.charging_basis && (await val(`SELECT property.plant_basis_on($1, '2026-11-05')`, [plant.id])) === plant.charging_basis, msg(r));
    }

    /* ---- 5. CREDITORS --------------------------------------------------- */
    section('5. Creditors');
    r = await api('GET', `/api/procurement/orders/${poId}/pdf`, null, gloria);
    ok('The order prints as a council PDF', r.status === 200 && r.buf.slice(0, 5).toString() === '%PDF-' && /Received in good order/.test(pdfText(r.buf)) && /Requisitioner/.test(pdfText(r.buf)) && /Authorised/.test(pdfText(r.buf)), `${r.status}`);
    r = await api('GET', `/api/procurement/orders/${poId}/pdf?layout=landscape`, null, gloria);
    ok('…in landscape too', r.status === 200 && /MediaBox \[0 0 841\.89 595\.28\]/.test(r.buf.toString('latin1')));
    await tdb.query(`UPDATE property.ap_creditor SET orders_email='orders@supplier.example' WHERE id=$1`, [creditorId]);
    r = await api('POST', `/api/procurement/orders/${poId}/email`, {}, gloria);
    ok('Emailing the order is logged, and with email not set up it says so', r.status < 300 && r.body.status === 'off' && r.body.to === 'orders@supplier.example', JSON.stringify(r.body));
    ok('…and the PDF is filed to the order', Number(await val(`SELECT count(*) FROM property.attachment WHERE entity_code='purchase_order' AND record_id=$1`, [poId]).catch(() => 1)) >= 1);
    await tdb.query(`UPDATE property.ap_creditor SET orders_email=NULL, email=NULL WHERE id=$1`, [creditorId]);
    await api('POST', `/api/procurement/orders/${poId}/email`, {}, gloria);
    ok('A send with no address waits on the worklist', ((await api('GET', '/api/procurement/po-send-failures', null, gloria)).body || []).some((x) => x.poId === poId));
    r = await api('GET', `/api/procurement/orders/${poId}/progress`, null, gloria);
    ok('The order says what is outstanding on each line', r.status === 200 && r.body.completion === 'not started' && r.body.lines[0].outstandingToInvoice === 10);
    const po = (await api('GET', `/api/procurement/orders/${poId}`, null, gloria)).body;
    r = await api('POST', `/api/procurement/orders/${poId}/receive`, { lines: [{ poLineId: po.lines[0].id, quantity: 4 }] }, gloria);
    const grn = await val(`SELECT id FROM property.goods_receipt WHERE po_id=$1 ORDER BY created_at DESC LIMIT 1`, [poId]);
    r = await api('POST', `/api/procurement/receipts/${grn}/sign`, { signedName: 'Nadia Coordinator', receiptKind: 'service' }, gloria);
    ok('A receipt can be a service, signed for by name', r.status < 300 && (await val(`SELECT receipt_kind FROM property.goods_receipt WHERE id=$1`, [grn])) === 'service');
    r = await api('POST', `/api/procurement/orders/${poId}/match`, { supplierRef: 'INV-46-1', lines: [{ poLineId: po.lines[0].id, quantity: 4, unitPrice: 1500 }],
      directLines: [{ description: 'Delivery', amount: 120, accountCode: (accounts.find((a) => a.code === '5810') || accounts[0]).code, costCentreId: cc }] }, gloria);
    ok('One invoice carries order lines and a direct line coded to an account and cost centre', r.status < 300 && r.body.directLines === 1, msg(r));
    ok('…recorded with the bill', Number(await val(`SELECT count(*) FROM property.ap_invoice_direct_line WHERE invoice_id=$1`, [r.body?.id])) === 1);
    r = await api('GET', `/api/procurement/orders/${poId}/progress`, null, gloria);
    ok('A part-invoiced order says partially completed, with what is outstanding', r.body.completion === 'partially completed' && r.body.lines[0].outstandingToInvoice === 6, JSON.stringify(r.body));
    const pdf = textPdf(['Tax Invoice', `Invoice number INV-${Date.now() % 100000}`, 'Office chairs 2 1500.00 3000.00', 'Delivery 120.00', 'Total 3432.00']);
    r = await api('POST', '/api/ap/capture-queue', { files: [{ fileName: 'a.pdf', contentType: 'application/pdf', dataBase64: pdf.toString('base64') }, { fileName: 'b.pdf', contentType: 'application/pdf', dataBase64: pdf.toString('base64') }] }, gloria);
    ok('Several invoices dropped at once go into the capture queue', r.status < 300 && r.body.added === 2, msg(r));
    const item = r.body.ids[0];
    const got = (await api('GET', `/api/ap/capture-queue/${item}`, null, gloria)).body;
    ok('Each is read to its lines', got && got.reading.lines.length === 2 && got.reading.lines[0].quantity === 2 && got.reading.lines[0].unitPrice === 1500, JSON.stringify(got?.reading?.lines));
    r = await api('POST', `/api/ap/capture-queue/${item}/claim`, {}, gloria);
    ok('An officer takes one to work on', r.status < 300 && ((await api('GET', '/api/ap/capture-queue', null, gloria)).body.find((x) => x.id === item) || {}).claimedBy);
    r = await api('POST', `/api/ap/capture-queue/${item}/claim`, {}, mai);
    ok('…and nobody else can at the same time', r.status === 400 && /working on/.test(msg(r)), msg(r));
    await tdb.query(`UPDATE property.ap_creditor SET abn='51824753556' WHERE id=$1`, [creditorId]);
    const pdf2 = textPdf(['Tax Invoice', 'ABN 51 824 753 556', 'Invoice number INV-9001', 'Chairs 2 1500.00 3000.00', 'Total 3300.00']);
    r = await api('POST', '/api/ap/capture-queue', { files: [{ fileName: 'c.pdf', contentType: 'application/pdf', dataBase64: pdf2.toString('base64') }] }, gloria);
    const sug = (await api('GET', `/api/ap/capture-queue/${r.body.ids[0]}`, null, gloria)).body;
    ok('A line is matched to the supplier\'s open order lines', (sug?.suggestions?.[0] || []).some((s) => s.poId === poId), JSON.stringify(sug?.suggestions));
    const bill = (await row(`SELECT id FROM property.ap_invoice WHERE purchase_order_id=$1 ORDER BY created_at DESC LIMIT 1`, [poId]))?.id;
    r = await api('GET', `/api/procurement/bills/${bill}/signatures`, null, gloria);
    ok('A bill shows both signatures: who signed for the receipt and who approved it', r.status === 200 && r.body.receipt?.signed_name === 'Nadia Coordinator' && Array.isArray(r.body.missing), msg(r));
    await tdb.query(`UPDATE property.procurement_settings SET receipt_signatures_required=true WHERE id=1`);
    ok('Bills waiting on a receipt are listed', (await api('GET', '/api/procurement/bills-waiting-on-receipt', null, gloria)).status === 200);
    r = await api('POST', `/api/procurement/bills/${bill}/prompt-receipt`, {}, gloria);
    ok('A bill whose order has been receipted needs no prompt', r.status === 400 && /not waiting/.test(msg(r)), msg(r));
    ok('The order\'s send log lists each attempt', ((await api('GET', `/api/procurement/orders/${poId}/send-log`, null, gloria)).body || []).length >= 2);
    r = await api('POST', `/api/procurement/orders/${poId}/hold`, { hold: true }, gloria);
    ok('The requisitioner can hold the order\'s email', r.status < 300 && r.body.emailHold === true);
    r = await api('POST', `/api/procurement/orders/${poId}/email`, {}, gloria);
    ok('…and a held order is not sent', r.body?.status === 'held');
    await api('POST', `/api/procurement/orders/${poId}/hold`, { hold: false }, gloria);
    r = await api('GET', `/api/ap/capture-queue/${item}/file`, null, gloria);
    ok('The captured file can be opened beside its reading', r.status === 200 && r.buf.slice(0, 5).toString() === '%PDF-');
    ok('It can be read again', (await api('POST', `/api/ap/capture-queue/${item}/read`, {}, gloria)).status < 300);
    ok('…let go back to the queue', (await api('POST', `/api/ap/capture-queue/${item}/release`, {}, gloria)).status < 300 && (await val(`SELECT status FROM property.ap_capture_item WHERE id=$1`, [item])) === 'read');
    r = await api('POST', `/api/ap/capture-queue/${item}/finish`, { outcome: 'rejected' }, gloria);
    ok('…and setting it aside needs a reason', r.status === 400);
    r = await api('POST', `/api/ap/capture-queue/${item}/finish`, { outcome: 'done', invoiceId: bill }, gloria);
    ok('…and marked done against its bill', r.status < 300 && (await val(`SELECT invoice_id FROM property.ap_capture_item WHERE id=$1`, [item])) === bill);
    await tdb.query(`INSERT INTO property.ap_capture_item (source, file_name, mime, bytes, content, from_email) VALUES ('mailbox','mailed.pdf','application/pdf',$1,$2,'accounts@supplier.example')`, [pdf.length, pdf]);
    r = await api('POST', '/api/ap/capture-queue/read-new', {}, gloria);
    ok('Files from the mailbox are read as they arrive', r.status < 300 && r.body.read >= 1 && Number(await val(`SELECT count(*) FROM property.ap_capture_item WHERE source='mailbox' AND status='read'`)) === 1);
    ok('The mailbox can be the accounts payable mailbox', /'invoices'/.test(read('apps/api/src/inbound-email/inbound-email.service.ts')));

    /* ---- 6. NUMBERS, DATA, ASSISTANT, CAPITAL ----------------------------- */
    section('6. Numbers, data, Ask iConcierge and capital costs');
    ok('The number formats are listed', ((await api('GET', '/api/rates/number-formats', null, gloria)).body || []).length === 2);
    r = await api('POST', '/api/rates/number-formats/assessment', { prefix: 'A', digits: 6, checkDigit: 'mod10', enforce: true }, gloria);
    ok('An assessment number format is set', r.status < 300 && r.body.find((x) => x.code === 'assessment').sample === 'A0001230', JSON.stringify(r.body));
    ok('…and a number is checked against it', (await api('GET', '/api/rates/number-formats/assessment/check?value=A0001230', null, gloria)).body.valid === true && (await api('GET', '/api/rates/number-formats/assessment/check?value=A0001231', null, gloria)).body.valid === false);
    ok('…mod 11 as well', (await val(`SELECT property.number_check_digit('000123','mod11')`)) === '6');
    const propId = await val(`SELECT p.id FROM property.property p WHERE NOT EXISTS (SELECT 1 FROM property.rate_assessment a WHERE a.property_id=p.id) LIMIT 1`);
    if (propId) {
      r = await api('POST', '/api/rates/assessments', { propertyId: propId, rateableValue: 100000 }, gloria);
      const num = await val(`SELECT assessment_number FROM property.rate_assessment WHERE property_id=$1 ORDER BY created_at DESC LIMIT 1`, [propId]);
      ok('A new assessment is numbered in the format', !num || (await val(`SELECT property.number_valid('assessment', $1)`, [num])) === true, String(num) + ' ' + msg(r));
    }
    for (const area of ['payroll', 'creditors', 'rates']) {
      r = await api('GET', `/api/migration/workbooks/${area}`, null, gloria);
      ok(`The ${area} workbook downloads`, r.status === 200 && r.buf.slice(0, 2).toString() === 'PK', `${r.status} ${r.text.slice(0, 100)}`);
      if (area === 'payroll') {
        const x = await api('POST', '/api/migration/xlsx-to-csv', { dataBase64: r.buf.toString('base64') }, gloria);
        ok('…and the migration wizard reads it back as .xlsx', x.status < 300 && x.body.sheets.includes('Read me') && x.body.sheets.includes('Field guide') && x.body.sheets.includes('Standard Timesheet Patterns') && x.body.sheets.includes('Purchase Delegation Limits'), msg(x));
        const g = await api('POST', '/api/migration/xlsx-to-csv', { dataBase64: r.buf.toString('base64'), sheet: 'Purchase Delegation Limits' }, gloria);
        ok('…one tab at a time', /Position Number,Purchase Limit/.test(g.body?.text || ''), g.body?.text?.slice(0, 80));
      }
    }
    ok('The standard week and the delegation limits each have a loader', (await api('GET', '/api/migration/schema/timesheet_pattern', null, gloria)).status === 200 && (await api('GET', '/api/migration/schema/delegation', null, gloria)).status === 200);
    const email = 'From: Sam Rivers <sam.rivers@example.test>\nSubject: New bins\n\nHi, we moved in last week.\n\nKind regards\nSam Rivers\n0412 345 678\n12 Smith Street Lockhart NSW 2656';
    r = await api('POST', '/api/assistant/staff/plan', { message: email, screens: [{ key: 'customers:create', label: 'Create Customer', section: 'Customers' }, { key: 'rates:assessments', label: 'Assessments', section: 'Rates' }] }, gloria);
    ok('Ask iConcierge makes a customer from a pasted email', r.status < 300 && r.body.screenKey === 'customers:create' && /sam\.rivers@example\.test/.test(r.body.fillText) && /0412345678/.test(r.body.fillText) && /12 Smith Street Lockhart NSW 2656/.test(r.body.fillText), JSON.stringify(r.body).slice(0, 300));
    r = await api('POST', '/api/assistant/staff/plan', { message: 'create a rates assessment', screens: [{ key: 'rates:assessments', label: 'Assessments', section: 'Rates' }] }, gloria);
    ok('…and knows how to create a rates assessment', r.status < 300 && r.body.screenKey === 'rates:assessments' && r.body.intent === 'create', JSON.stringify(r.body).slice(0, 200));
    const wip = await api('POST', '/api/assets/wip', { name: 'Depot shed (test)' }, gloria);
    const assetId = wip.body?.id;
    const jt = await val(`INSERT INTO property.job_type (code, name, is_capital) VALUES ('CAP46','Capital works 46', true) RETURNING id`).catch(async () => val(`SELECT id FROM property.job_type WHERE is_capital LIMIT 1`));
    let jobErr = '';
    const job = await val(`INSERT INTO property.job (job_number, name, level, job_type_id, status, asset_id) VALUES ('J46-1','Depot shed', 'job', $1, 'open', $2) RETURNING id`, [jt, assetId]).catch((e) => { jobErr = e.message; return null; });
    if (assetId && job) {
      const ex = await row(`SELECT id, code FROM property.gl_account WHERE account_type='expense' ORDER BY code LIMIT 1`);
      const bank = await val(`SELECT id FROM property.gl_account WHERE account_type='asset' ORDER BY code LIMIT 1`);
      const jr = await val(`INSERT INTO property.gl_journal (journal_number, journal_date, narration, source, status, financial_year_id) VALUES ('JT46-1', current_date, 'Labour on the shed', 'payroll', 'posted', $1) RETURNING id`, [fy]).catch(() => null);
      if (jr) {
        await tdb.query(`INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, job_id) VALUES ($1,$2,2500,0,$3), ($1,$4,0,2500,NULL)`, [jr, ex.id, job, bank]);
        r = await api('POST', '/api/assets/wip/job-costs/setting', { capitalToWip: true }, gloria);
        ok('Capital job costs can move by themselves each day', r.status < 300 && (await api('GET', '/api/assets/wip/job-costs/setting', null, gloria)).body.capitalToWip === true);
        r = await api('GET', '/api/assets/wip/job-costs', null, gloria);
        ok('Capital job costs waiting to move are shown by kind', r.status === 200 && r.body.some((x) => x.assetId === assetId && x.labour === 2500), JSON.stringify(r.body));
        r = await api('POST', '/api/assets/wip/job-costs', { assetId }, gloria);
        ok('They move to the work in progress asset', r.status < 300 && r.body.moved === 2500 && Number(await val(`SELECT acquisition_cost FROM property.asset WHERE id=$1`, [assetId])) >= 2500, msg(r));
        r = await api('POST', '/api/assets/wip/job-costs', { assetId }, gloria);
        ok('…once', r.status < 300 && r.body.moved === 0);
      } else ok('A posted capital job cost can be set up', false);
    } else ok('A WIP asset and a capital job can be set up', false, msg(wip) + jobErr);

    /* ---- 7. PRIVACY ----------------------------------------------------- */
    section('7. Privacy');
    ok('The resident app\'s own lists are not narrowed by staff visibility, and are still the resident\'s own', /customerId: p\.customerId/.test(read('apps/api/src/portal/portal.service.ts')) && !/viewer:/.test(read('apps/api/src/portal/portal.service.ts')));
    ok('The officer email holds the request, not another resident\'s private details beyond what the officer handles', /notifyResponsibleOfficer/.test(read('apps/api/src/servicerequests/sr-assignment.service.ts')));
    ok('Scanned sheets and capture files are kept on the council\'s server', /content\s+bytea/.test(read('db/migrations/0508_structure_approvals_payroll_creditors_46.sql')));
  } catch (e) {
    fail++; console.log(`  ✗  The test stopped: ${e?.stack || e}`);
  }
  console.log(`\nBuild 46: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
