/* =============================================================================
 * approvalstest.js: who may decide an approval, by what right, and what
 * happens when they do not (migration 0327; WP04.06, WP04.07, WP04.10,
 * WP04.12, WP04.17, WF-E1 to WF-E7).
 *
 * Routes this suite names:
 *   GET   /api/approvals/inbox
 *   GET   /api/approvals/summary
 *   GET   /api/approvals/kinds
 *   POST  /api/approvals/kinds
 *   GET   /api/approvals/settings
 *   PATCH /api/approvals/settings
 *   GET   /api/approvals/delegations
 *   POST  /api/approvals/delegations
 *   POST  /api/approvals/delegations/:id/revoke
 *   POST  /api/approvals/bulk-approve
 *   POST  /api/approvals/sweep
 *   POST  /api/approvals
 *   GET   /api/approvals/:id/history
 *   POST  /api/approvals/:id/approve
 *   POST  /api/approvals/:id/decline
 *   POST  /api/approvals/:id/return
 *   POST  /api/approvals/:id/resubmit
 *   POST  /api/procurement/requisitions/:id/approve
 *   POST  /api/procurement/orders/:id/approve
 *   POST  /api/time/timesheets/:id/submit
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_approvalstest';
const PORT = 4172;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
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
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 220);
const sydneyDate = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.toLocaleString('en-CA', { timeZone: 'Australia/Sydney' }).slice(0, 10);
};

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP approvals engine self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  /* This suite tests approving a requisition directly in Procurement on authority.
     Build 48 sends requisitions through Approvals by default; that route is
     tested in mlr46test and mlr48test, so here the setting is put back to direct. */
  await tdb.query(`UPDATE property.procurement_settings SET requisition_approval=false WHERE id=1`);

  try {
    const G = await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' });
    const gloria = G.body?.token;
    ok('The administrator signs in (linked to Tomas Leung, Coordinator Payroll)', !!gloria);
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };

    /* Officers, each signed in and linked to a staff profile on the demo chart. */
    const role = await api('POST', '/api/roles', { name: 'Approvals test officer', permissions: ['people.view', 'people.edit', 'procurement.view', 'procurement.edit', 'procurement.approve'] }, gloria);
    ok('A plain officer role (no override, no configure)', !!role.body?.id, msgOf(role));
    async function officer(username, employeeNumber) {
      const made = await api('POST', '/api/users', { username, password: 'copper-kettle-marigold-4', displayName: username, roleId: role.body.id, mustChangePassword: false }, gloria);
      if (made.status >= 300) return null;
      const uid = await val(`SELECT id FROM platform.app_user WHERE username=$1`, [username]);
      if (employeeNumber) await tdb.query(`UPDATE property.employee SET app_user_id=$1 WHERE employee_number=$2`, [uid, employeeNumber]);
      return (await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token || null;
    }
    const angela = await officer('apr_angela', 'E0100');   // Manager Finance, $100,000
    const director = await officer('apr_director', 'E0010'); // Director Corporate Services, $200,000
    const mai = await officer('apr_mai', 'E0112');          // Accounts Payable Officer, $5,000
    const sam = await officer('apr_sam', 'E0113');          // Finance Systems Officer, reports to Manager Finance
    const nobody = await officer('apr_nobody', null);       // no staff profile at all
    ok('Five officers sign in', !!(angela && director && mai && sam && nobody));
    const emp = async (n) => val(`SELECT id::text FROM property.employee WHERE employee_number=$1`, [n]);
    const pos = async (n) => val(`SELECT id::text FROM property.position WHERE position_number=$1`, [n]);
    const SAM = await emp('E0113'); const ANGELA = await emp('E0100'); const MAI = await emp('E0112');
    const P_MGR_FIN = await pos('P0100'); const P_DIR = await pos('P0010'); const P_GM = await pos('P0001');

    // ---------------------------------------------------------------------
    section('1. Kinds are the council\'s, with their paths (WP04.12, WF-E1)');
    const kinds = (await api('GET', '/api/approvals/kinds', null, angela)).body || [];
    ok('The kinds that used to be a check constraint are rows', ['leave', 'timesheet', 'purchase', 'variation', 'other'].every((k) => kinds.some((x) => x.code === k)), kinds.map((k) => k.code).join(','));
    ok('An officer without the paths permission cannot add one', (await api('POST', '/api/approvals/kinds', { code: 'plant_requisition', label: 'Plant requisition' }, angela)).status === 403);
    const saved = await api('POST', '/api/approvals/kinds', {
      code: 'plant_requisition', label: 'Plant requisition', routeRule: 'position', routePositionId: P_MGR_FIN,
      secondOver: 10000, secondRule: 'next_level', dueDays: 2, remindBeforeHours: 24, escalateAfterDays: 1 }, gloria);
    ok('An administrator adds "Plant requisition", routed to Manager Finance with a second approval over $10,000', saved.status < 300 && saved.body?.routePositionTitle === 'Manager Finance', msgOf(saved));
    ok('A malformed code is refused with a sentence', (await api('POST', '/api/approvals/kinds', { code: 'Plant Req!', label: 'x' }, gloria)).status === 400);
    ok('A kind routed to a position must name it', (await api('POST', '/api/approvals/kinds', { code: 'x_kind', label: 'X', routeRule: 'position' }, gloria)).status === 400);
    ok('An unknown kind cannot be raised', (await api('POST', '/api/approvals', { kind: 'nonsense', title: 'x' }, gloria)).status === 400);
    const st = (await api('GET', '/api/approvals/settings', null, angela)).body;
    ok('Settings default to two people, enforced limits and email on', st?.raiseAndApprove === 'separate' && st?.delegationLimits === 'enforce' && st?.notifyByEmail === true, JSON.stringify(st));
    ok('Settings cannot be changed without the paths permission', (await api('PATCH', '/api/approvals/settings', { raiseAndApprove: 'with_reason' }, angela)).status === 403);

    // ---------------------------------------------------------------------
    section('2. Only the routed approver decides');
    const lv = await api('POST', '/api/approvals', { kind: 'leave', title: 'Annual leave, Sam', requesterEmployeeId: SAM }, gloria);
    ok('Leave for Sam routes to his manager, Manager Finance', lv.body?.approverPositionId === P_MGR_FIN, msgOf(lv));
    const angelaInbox = (await api('GET', '/api/approvals/inbox?scope=mine', null, angela)).body || [];
    ok('…and is in Angela\'s inbox', angelaInbox.some((a) => a.id === lv.body.id));
    ok('…and not in Mai\'s', !((await api('GET', '/api/approvals/inbox?scope=mine', null, mai)).body || []).some((a) => a.id === lv.body.id));
    const maiTry = await api('POST', `/api/approvals/${lv.body.id}/approve`, {}, mai);
    ok('Mai cannot approve it, and is told where it is routed', maiTry.status === 403 && /Manager Finance/.test(msgOf(maiTry)), msgOf(maiTry));
    const noProfile = await api('POST', `/api/approvals/${lv.body.id}/approve`, {}, nobody);
    ok('A sign-in with no staff profile is told why', noProfile.status === 403 && /staff profile/.test(msgOf(noProfile)), msgOf(noProfile));
    const ovNoReason = await api('POST', `/api/approvals/${lv.body.id}/approve`, {}, gloria);
    ok('An administrator outside the route is asked for a reason to override', ovNoReason.status === 403 && /reason/.test(msgOf(ovNoReason)), msgOf(ovNoReason));
    const ap1 = await api('POST', `/api/approvals/${lv.body.id}/approve`, { note: 'Enjoy it.' }, angela);
    ok('Angela approves it as the position holder', ap1.status < 300 && ap1.body?.via === 'self', JSON.stringify(ap1.body));
    ok('…and the decision records by what right', (await val(`SELECT decided_via FROM property.approval_request WHERE id=$1`, [lv.body.id])) === 'self');
    const adminOwn = await api('POST', '/api/approvals', { kind: 'leave', title: 'Leave raised by the administrator, Sam', requesterEmployeeId: SAM }, gloria);
    const ownOv = await api('POST', `/api/approvals/${adminOwn.body.id}/approve`, { note: 'I raised it, but I have the override.' }, gloria);
    ok('The override permission does not let the officer who raised a request approve it', ownOv.status === 403 && /You raised this request/.test(ownOv.body?.message || ''), JSON.stringify(ownOv.body));
    const lv2 = await api('POST', '/api/approvals', { kind: 'leave', title: 'Another leave, Sam', requesterEmployeeId: SAM }, mai);
    ok('Another officer raises a second request for Sam', lv2.status < 300 && lv2.body?.id, JSON.stringify(lv2.body));
    const ov = await api('POST', `/api/approvals/${lv2.body.id}/approve`, { note: 'Angela is unreachable and payroll closes today.' }, gloria);
    ok('With a reason, the administrator decides it as an override', ov.status < 300 && ov.body?.via === 'override', JSON.stringify(ov.body));
    const hist = (await api('GET', `/api/approvals/${lv2.body.id}/history`, null, angela)).body;
    ok('The history says it was raised and then approved as an override, with the reason',
      hist?.events?.[0]?.action === 'raised' && hist.events.some((e) => e.action === 'approved' && e.via === 'override' && /unreachable/.test(e.note || '')),
      JSON.stringify((hist?.events || []).map((e) => e.action)));
    ok('…and that the approver was emailed when it was raised', hist?.events?.some((e) => e.action === 'notified'));
    const queued = await val(`SELECT count(*)::int FROM platform.job WHERE queue='email' AND payload->'msg'->>'to' = 'angela.rowe@demo.nsw.gov.au'`);
    ok('…and that email is on the queue, addressed to Angela', Number(queued) >= 1, String(queued));

    // ---------------------------------------------------------------------
    section('3. Raising and approving are two people (WP04.10)');
    const own = await api('POST', '/api/approvals', { kind: 'other', title: 'Angela raises one routed to herself', approverPositionId: P_MGR_FIN }, angela);
    const ownTry = await api('POST', `/api/approvals/${own.body.id}/approve`, {}, angela);
    ok('The officer who raised it cannot approve it', ownTry.status === 403 && /raised/.test(msgOf(ownTry)), msgOf(ownTry));
    ok('A council with one officer can allow it', (await api('PATCH', '/api/approvals/settings', { raiseAndApprove: 'with_reason' }, gloria)).body?.raiseAndApprove === 'with_reason');
    ok('…but not without a reason', (await api('POST', `/api/approvals/${own.body.id}/approve`, {}, angela)).status === 403);
    const ownOk = await api('POST', `/api/approvals/${own.body.id}/approve`, { note: 'Only finance officer on site this week.' }, angela);
    ok('…and with one, it is approved and marked as the raiser\'s own', ownOk.status < 300 && ownOk.body?.decidedAs === 'raiser', JSON.stringify(ownOk.body));
    await api('PATCH', '/api/approvals/settings', { raiseAndApprove: 'separate' }, gloria);
    const ownDecl = await api('POST', '/api/approvals', { kind: 'other', title: 'Withdrawn by declining', approverPositionId: P_MGR_FIN }, angela);
    ok('Declining your own request is allowed, because it is withdrawing it', (await api('POST', `/api/approvals/${ownDecl.body.id}/decline`, { note: 'Not needed after all.' }, angela)).status < 300);

    // ---------------------------------------------------------------------
    section('4. Acting arrangements count (WP04.07)');
    const act1 = await api('POST', '/api/approvals', { kind: 'other', title: 'While Angela is away', requesterEmployeeId: MAI, approverPositionId: P_MGR_FIN }, gloria);
    ok('Sam cannot decide Manager Finance\'s approvals on an ordinary day', (await api('POST', `/api/approvals/${act1.body.id}/approve`, {}, sam)).status === 403);
    await tdb.query(`UPDATE property.employee SET acting_employee_id=$1, acting_from=CURRENT_DATE, acting_to=CURRENT_DATE + 3 WHERE id=$2`, [SAM, ANGELA]);
    ok('When Angela names Sam as acting staff member, the request is in Sam\'s inbox', ((await api('GET', '/api/approvals/inbox?scope=mine', null, sam)).body || []).some((a) => a.id === act1.body.id));
    const actOk = await api('POST', `/api/approvals/${act1.body.id}/approve`, {}, sam);
    ok('…and he decides it, recorded as acting', actOk.status < 300 && actOk.body?.via === 'acting_delegate', JSON.stringify(actOk.body));
    await tdb.query(`UPDATE property.employee SET acting_employee_id=NULL, acting_from=NULL, acting_to=NULL WHERE id=$1`, [ANGELA]);

    // ---------------------------------------------------------------------
    section('5. Planned delegations (WF-E5)');
    ok('A delegation to yourself is refused', (await api('POST', '/api/approvals/delegations', { toEmployeeId: ANGELA, startsOn: sydneyDate(), endsOn: sydneyDate(3) }, angela)).status === 400);
    ok('A last day before the first is refused', (await api('POST', '/api/approvals/delegations', { toEmployeeId: MAI, startsOn: sydneyDate(3), endsOn: sydneyDate() }, angela)).status === 400);
    ok('A delegation longer than a year is refused', (await api('POST', '/api/approvals/delegations', { toEmployeeId: MAI, startsOn: sydneyDate(), endsOn: sydneyDate(400) }, angela)).status === 400);
    ok('Mai cannot set up a delegation for Angela', (await api('POST', '/api/approvals/delegations', { fromEmployeeId: ANGELA, toEmployeeId: MAI, startsOn: sydneyDate(), endsOn: sydneyDate(3) }, mai)).status === 403);
    const dg = await api('POST', '/api/approvals/delegations', { toEmployeeId: MAI, startsOn: sydneyDate(-1), endsOn: sydneyDate(5), kinds: ['leave'], reason: 'Conference' }, angela);
    ok('Angela delegates her leave approvals to Mai for a week', dg.status < 300 && !!dg.body?.id, msgOf(dg));
    const dlist = (await api('GET', '/api/approvals/delegations', null, mai)).body || [];
    ok('…and both of them see it, in force', dlist.some((d) => d.id === dg.body.id && d.state === 'in_force'));
    const dLeave = await api('POST', '/api/approvals', { kind: 'leave', title: 'Leave while Angela is away', requesterEmployeeId: SAM }, gloria);
    const dPurch = await api('POST', '/api/approvals', { kind: 'other', title: 'Not leave', requesterEmployeeId: SAM, approverPositionId: P_MGR_FIN }, gloria);
    const maiMine = (await api('GET', '/api/approvals/inbox?scope=mine', null, mai)).body || [];
    ok('Mai now sees Manager Finance\'s requests in her inbox', maiMine.some((a) => a.id === dLeave.body.id));
    const dOk = await api('POST', `/api/approvals/${dLeave.body.id}/approve`, {}, mai);
    ok('…and decides the leave, under the planned delegation', dOk.status < 300 && dOk.body?.via === 'planned_delegation', JSON.stringify(dOk.body));
    ok('…but not a kind the delegation does not cover', (await api('POST', `/api/approvals/${dPurch.body.id}/approve`, {}, mai)).status === 403);
    ok('Mai cannot end Angela\'s delegation', (await api('POST', `/api/approvals/delegations/${dg.body.id}/revoke`, {}, mai)).status === 403);
    ok('Angela ends it early', (await api('POST', `/api/approvals/delegations/${dg.body.id}/revoke`, {}, angela)).status < 300);
    const dLeave2 = await api('POST', '/api/approvals', { kind: 'leave', title: 'After the delegation ended', requesterEmployeeId: SAM }, gloria);
    ok('…and from then Mai cannot decide them', (await api('POST', `/api/approvals/${dLeave2.body.id}/approve`, {}, mai)).status === 403);
    ok('An administrator sees everybody\'s delegations', ((await api('GET', '/api/approvals/delegations?scope=all', null, gloria)).body || []).some((d) => d.id === dg.body.id));

    // ---------------------------------------------------------------------
    section('6. A second person by rule (WF-E1, WP04.17)');
    const two = await api('POST', '/api/approvals', { kind: 'plant_requisition', title: 'Hire a 20 tonne excavator', amount: 25000, requesterEmployeeId: SAM }, gloria);
    ok('Over $10,000 the plant requisition has two steps, the second to the next level up', two.body?.steps === 2 && two.body?.secondPositionId === P_DIR, JSON.stringify(two.body));
    const first = await api('POST', `/api/approvals/${two.body.id}/approve`, {}, angela);
    ok('Angela gives the first approval and it moves on to the Director', first.status < 300 && first.body?.status === 'pending' && first.body?.nextApprover === 'Director Corporate Services', JSON.stringify(first.body));
    const again = await api('POST', `/api/approvals/${two.body.id}/approve`, {}, angela);
    ok('Angela cannot give the second approval too', again.status === 403, msgOf(again));
    const second = await api('POST', `/api/approvals/${two.body.id}/approve`, {}, director);
    ok('The Director gives the second, and it is approved', second.status < 300 && second.body?.status === 'approved', JSON.stringify(second.body));
    const two2 = await api('POST', '/api/approvals', { kind: 'plant_requisition', title: 'A small hire', amount: 900, requesterEmployeeId: SAM }, gloria);
    ok('Under the threshold it has one step', two2.body?.steps === 1);

    // ---------------------------------------------------------------------
    section('7. Returned for correction, fixed, resubmitted (WF-E4)');
    const ret = await api('POST', '/api/approvals', { kind: 'other', title: 'Training course', detail: 'Two days', requesterEmployeeId: SAM }, sam);
    ok('Returning needs a reason', (await api('POST', `/api/approvals/${ret.body.id}/return`, {}, angela)).status === 400);
    const r1 = await api('POST', `/api/approvals/${ret.body.id}/return`, { note: 'Attach the quote, please.' }, angela);
    ok('Angela returns it with what needs correcting', r1.status < 300 && r1.body?.status === 'returned', JSON.stringify(r1.body));
    ok('…it cannot be approved while it is with Sam', (await api('POST', `/api/approvals/${ret.body.id}/approve`, {}, angela)).status === 400);
    const samRaised = (await api('GET', '/api/approvals/inbox?scope=raised&status=all', null, sam)).body || [];
    ok('Sam sees it under Raised by me, with the reason', samRaised.some((a) => a.id === ret.body.id && a.status === 'returned' && /quote/.test(a.returnReason || '')));
    const sumSam = (await api('GET', '/api/approvals/summary?scope=mine', null, sam)).body;
    ok('…and his summary counts it as returned to him', Number(sumSam?.returnedToMe) >= 1, JSON.stringify(sumSam));
    ok('Mai cannot resubmit Sam\'s request', (await api('POST', `/api/approvals/${ret.body.id}/resubmit`, {}, mai)).status === 403);
    const rs = await api('POST', `/api/approvals/${ret.body.id}/resubmit`, { note: 'Quote attached.' }, sam);
    ok('Sam resubmits it and it goes back to Angela', rs.status < 300 && (await val(`SELECT approver_position_id::text FROM property.approval_request WHERE id=$1`, [ret.body.id])) === P_MGR_FIN);
    const rh = (await api('GET', `/api/approvals/${ret.body.id}/history`, null, sam)).body;
    ok('The history keeps both: returned, then resubmitted', ['returned', 'resubmitted'].every((a) => (rh?.events || []).some((e) => e.action === a)));

    /* A timesheet goes back to draft, and coming back reuses the same request. */
    const weekEnding = (await one(`SELECT (date_trunc('week', CURRENT_DATE)::date + 6 - 14)::text AS d`)).d;
    const ts = await api('POST', '/api/time/timesheets', { weekEnding, employeeId: SAM }, sam);
    const monday = (await one(`SELECT ($1::date - 6)::text AS d`, [weekEnding])).d;
    await api('POST', `/api/time/timesheets/${ts.body.id}/entries`, { workDate: monday, startMin: 480, endMin: 1000, breakMin: 30 }, sam);
    const sub = await api('POST', `/api/time/timesheets/${ts.body.id}/submit`, {}, sam);
    ok('Sam submits a timesheet', sub.status < 300 && !!sub.body?.approvalId, msgOf(sub));
    const tr = await api('POST', `/api/approvals/${sub.body.approvalId}/return`, { note: 'Monday finish time looks wrong.' }, angela);
    ok('Angela returns it', tr.status < 300 && tr.body?.timesheetsReturned === 1, JSON.stringify(tr.body));
    const tsRow = await one(`SELECT status, returned_reason FROM property.timesheet WHERE id=$1`, [ts.body.id]);
    ok('…and the timesheet is back to draft with the reason on it, so Sam can edit it', tsRow?.status === 'draft' && /finish time/.test(tsRow?.returned_reason || ''), JSON.stringify(tsRow));
    ok('A timesheet is resubmitted from the timesheet, not from the inbox', (await api('POST', `/api/approvals/${sub.body.approvalId}/resubmit`, {}, sam)).status === 400);
    const sub2 = await api('POST', `/api/time/timesheets/${ts.body.id}/submit`, {}, sam);
    ok('Submitting it again reopens the SAME request', sub2.status < 300 && sub2.body?.approvalId === sub.body.approvalId && sub2.body?.resubmitted === true, JSON.stringify(sub2.body));
    ok('…pending with Angela again', (await val(`SELECT status FROM property.approval_request WHERE id=$1`, [sub.body.approvalId])) === 'pending');

    // ---------------------------------------------------------------------
    section('8. Bulk approval, with the exceptions held back (WF-E6)');
    await api('POST', '/api/approvals/kinds', { code: 'other', label: 'Other', routeRule: 'manager', bulkHoldOver: 1000 }, gloria);
    const b1 = await api('POST', '/api/approvals', { kind: 'leave', title: 'Clean one', requesterEmployeeId: SAM }, gloria);
    const b2 = await api('POST', '/api/approvals', { kind: 'other', title: 'Clean small', amount: 200, requesterEmployeeId: SAM }, gloria);
    const b3 = await api('POST', '/api/approvals', { kind: 'other', title: 'Big one', amount: 5000, requesterEmployeeId: SAM }, gloria);
    const b4 = await api('POST', '/api/approvals', { kind: 'other', title: 'Routed to the GM', approverPositionId: P_GM }, gloria);
    const wkEnd2 = (await one(`SELECT (date_trunc('week', CURRENT_DATE)::date + 6 - 21)::text AS d`)).d;
    const tsW = await api('POST', '/api/time/timesheets', { weekEnding: wkEnd2, employeeId: SAM }, sam);
    await api('POST', `/api/time/timesheets/${tsW.body.id}/entries`, { workDate: wkEnd2, startMin: 480, endMin: 720, breakMin: 0 }, sam);
    const subW = await api('POST', `/api/time/timesheets/${tsW.body.id}/submit`, {}, sam);
    const bulk = await api('POST', '/api/approvals/bulk-approve', { ids: [b1.body.id, b2.body.id, b3.body.id, b4.body.id, subW.body.approvalId, ret.body.id] }, angela);
    const appr = (bulk.body?.approved || []).map((x) => x.id); const held = bulk.body?.held || [];
    ok('The clean ones are approved together', appr.includes(b1.body.id) && appr.includes(b2.body.id), JSON.stringify(bulk.body?.approved?.map((x) => x.reference)));
    ok('One over the council\'s bulk limit is held back', held.some((h) => h.id === b3.body.id && /one at a time/.test(h.reason)));
    ok('One routed to somebody else is held back, with why', held.some((h) => h.id === b4.body.id && /routed/.test(h.reason)));
    ok('A timesheet with weekend hours is held back', held.some((h) => h.id === subW.body.approvalId && /weekend/.test(h.reason)), JSON.stringify(held.map((h) => h.reason)));
    ok('One that was returned before is held back to check the correction', held.some((h) => h.id === ret.body.id && /returned/.test(h.reason)));
    ok('Nothing held back was approved', (await val(`SELECT count(*)::int FROM property.approval_request WHERE id = ANY($1::uuid[]) AND status='approved'`, [[b3.body.id, b4.body.id, subW.body.approvalId, ret.body.id]])) === 0);

    // ---------------------------------------------------------------------
    section('9. Reminders and escalation (WF-E2, WF-E3)');
    const late = await api('POST', '/api/approvals', { kind: 'plant_requisition', title: 'Nobody looked at this', amount: 500, requesterEmployeeId: SAM }, gloria);
    const soon = await api('POST', '/api/approvals', { kind: 'leave', title: 'Due tomorrow', requesterEmployeeId: SAM }, gloria);
    await tdb.query(`UPDATE property.approval_request SET due_at = now() - interval '2 days' WHERE id=$1`, [late.body.id]);
    await tdb.query(`UPDATE property.approval_request SET due_at = now() + interval '6 hours' WHERE id=$1`, [soon.body.id]);
    // One that was already waiting when the engine was installed (the upgrade
    // marks the backlog not to be chased, so nobody is flooded on day one).
    const backlog = await api('POST', '/api/approvals', { kind: 'plant_requisition', title: 'Waiting since before the upgrade', amount: 300, requesterEmployeeId: SAM }, gloria);
    await tdb.query(`UPDATE property.approval_request SET due_at = now() - interval '9 days', auto_chase = false WHERE id=$1`, [backlog.body.id]);
    ok('Running the sweep needs the paths permission', (await api('POST', '/api/approvals/sweep', {}, angela)).status === 403);
    const sw = await api('POST', '/api/approvals/sweep', {}, gloria);
    ok('The sweep runs', sw.status < 300 && Number(sw.body?.escalated) >= 1 && Number(sw.body?.reminded) >= 1, JSON.stringify(sw.body));
    const lateRow = await one(`SELECT approver_position_id::text AS p, escalated_from_position_id::text AS f FROM property.approval_request WHERE id=$1`, [late.body.id]);
    ok('An overdue request past its escalation date goes to the next level up', lateRow?.p === P_DIR && lateRow?.f === P_MGR_FIN, JSON.stringify(lateRow));
    ok('…and is now in the Director\'s inbox, marked as escalated', ((await api('GET', '/api/approvals/inbox?scope=mine', null, director)).body || []).some((a) => a.id === late.body.id && a.escalatedAt));
    ok('…and Angela can no longer decide it', (await api('POST', `/api/approvals/${late.body.id}/approve`, {}, angela)).status === 403);
    ok('One due within the reminder window is reminded, once', !!(await val(`SELECT reminded_at FROM property.approval_request WHERE id=$1`, [soon.body.id])));
    const blRow = await one(`SELECT approver_position_id::text AS p, escalated_at, reminded_at FROM property.approval_request WHERE id=$1`, [backlog.body.id]);
    ok('A request already waiting at the upgrade is neither reminded nor escalated, so the backlog does not flood anybody', blRow?.p === P_MGR_FIN && !blRow.escalated_at && !blRow.reminded_at, JSON.stringify(blRow));
    ok('…and it still shows as overdue in its approver\'s inbox', ((await api('GET', '/api/approvals/inbox?scope=mine', null, angela)).body || []).some((a) => a.id === backlog.body.id && a.overdue));
    const sw2 = await api('POST', '/api/approvals/sweep', {}, gloria);
    ok('…and a second sweep does not remind it again', Number(await val(`SELECT count(*)::int FROM property.approval_event WHERE approval_id=$1 AND action='reminded'`, [soon.body.id])) === 1, JSON.stringify(sw2.body));

    // ---------------------------------------------------------------------
    section('10. Purchasing: raise and approve, and the delegation limit (WP04.06, WP04.10)');
    const accounts = (await api('GET', '/api/procurement/accounts', null, gloria)).body || [];
    const creditors = (await api('GET', '/api/procurement/creditors', null, gloria)).body || [];
    const acc = accounts.find((a) => a.code === '5810')?.id; const creditorId = creditors[0]?.id;
    const rq = await api('POST', '/api/procurement/requisitions', { title: 'Depot gloves', lines: [{ description: 'Gloves', quantity: 10, unitPrice: 100, accountId: acc }] }, gloria);
    await api('POST', `/api/procurement/requisitions/${rq.body.id}/submit`, {}, gloria);
    const rqOwn = await api('POST', `/api/procurement/requisitions/${rq.body.id}/approve`, {}, gloria);
    ok('The officer who raised a requisition cannot approve it', rqOwn.status === 403 && /raised/.test(msgOf(rqOwn)), msgOf(rqOwn));
    const rqMai = await api('POST', `/api/procurement/requisitions/${rq.body.id}/approve`, {}, mai);
    ok('Mai approves it within her $5,000 delegation', rqMai.status < 300 && rqMai.body?.approvedVia === 'self', JSON.stringify(rqMai.body));
    ok('…and the requisition records her position', (await val(`SELECT approved_position FROM property.purchase_requisition WHERE id=$1`, [rq.body.id])) === 'Accounts Payable Officer');

    const rq2 = await api('POST', '/api/procurement/requisitions', { title: 'Shelving', lines: [{ description: 'Shelving', quantity: 1, unitPrice: 8000, accountId: acc }] }, gloria);
    await api('POST', `/api/procurement/requisitions/${rq2.body.id}/submit`, {}, gloria);
    const rq2Mai = await api('POST', `/api/procurement/requisitions/${rq2.body.id}/approve`, {}, mai);
    ok('Mai cannot approve $8,000, and is told whose limit covers it', rq2Mai.status === 403 && /\$5,000/.test(msgOf(rq2Mai)) && /needs/.test(msgOf(rq2Mai)), msgOf(rq2Mai));
    ok('Angela can', (await api('POST', `/api/procurement/requisitions/${rq2.body.id}/approve`, {}, angela)).status < 300);
    const po = await api('POST', `/api/procurement/requisitions/${rq2.body.id}/convert`, { creditorId }, gloria);
    const poMai = await api('POST', `/api/procurement/orders/${po.body.id}/approve`, {}, mai);
    ok('Mai cannot approve the $8,800 purchase order either', poMai.status === 403, msgOf(poMai));
    ok('The officer who raised the order cannot approve it', (await api('POST', `/api/procurement/orders/${po.body.id}/approve`, {}, gloria)).status === 403);
    const poAng = await api('POST', `/api/procurement/orders/${po.body.id}/approve`, {}, angela);
    ok('Angela approves it as Manager Finance', poAng.status < 300 && poAng.body?.status === 'approved' && poAng.body?.approvedVia === 'self', JSON.stringify(poAng.body));
    ok('…and the order records the position she approved it in', (await val(`SELECT first_approved_position FROM property.purchase_order WHERE id=$1`, [po.body.id])) === 'Manager Finance');

    await api('PATCH', '/api/approvals/settings', { delegationLimits: 'warn' }, gloria);
    const po2 = await api('POST', '/api/procurement/orders', { creditorId, lines: [{ description: 'Road base', quantity: 100, unitPrice: 40, accountId: acc }] }, angela);
    const po2Mai = await api('POST', '/api/procurement/orders/' + po2.body.id + '/approve', {}, mai);
    ok('Set to warn, Mai approves $4,400, within her limit, with no warning', po2Mai.status < 300 && !po2Mai.body?.warning, JSON.stringify(po2Mai.body));
    const rq3 = await api('POST', '/api/procurement/requisitions', { title: 'More shelving', lines: [{ description: 'Shelving', quantity: 1, unitPrice: 7000, accountId: acc }] }, angela);
    await api('POST', `/api/procurement/requisitions/${rq3.body.id}/submit`, {}, angela);
    const rq3Mai = await api('POST', `/api/procurement/requisitions/${rq3.body.id}/approve`, {}, mai);
    ok('…and over her limit approves it with the warning recorded', rq3Mai.status < 300 && /warns rather than refuses/.test(rq3Mai.body?.warning || ''), JSON.stringify(rq3Mai.body));
    await api('PATCH', '/api/approvals/settings', { delegationLimits: 'enforce' }, gloria);

    const rqBig = await api('POST', '/api/procurement/requisitions', { title: 'Tipper truck', lines: [{ description: 'Tipper', quantity: 1, unitPrice: 60000, accountId: acc }] }, gloria);
    await api('POST', `/api/procurement/requisitions/${rqBig.body.id}/submit`, {}, gloria);
    ok('A Director approves a $60,000 requisition', (await api('POST', `/api/procurement/requisitions/${rqBig.body.id}/approve`, {}, director)).status < 300);
    const poBig = await api('POST', `/api/procurement/requisitions/${rqBig.body.id}/convert`, { creditorId }, gloria);
    const big1 = await api('POST', `/api/procurement/orders/${poBig.body.id}/approve`, {}, director);
    ok('…and gives the first of two approvals on the $66,000 order', big1.body?.status === 'pending_second', JSON.stringify(big1.body));
    const bigRaiser = await api('POST', `/api/procurement/orders/${poBig.body.id}/approve`, {}, gloria);
    ok('The officer who raised it cannot give the second', bigRaiser.status === 403, msgOf(bigRaiser));
    ok('Angela gives the second', (await api('POST', `/api/procurement/orders/${poBig.body.id}/approve`, {}, angela)).body?.status === 'approved');

    // ---------------------------------------------------------------------
    section('11. Nobody approves their own leave');
    const lt = await val(`SELECT id::text FROM property.leave_type WHERE code='ANNUAL'`);
    const ownLeave = await api('POST', '/api/people/leave/requests', { employeeId: ANGELA, leaveTypeId: lt, startDate: '2026-12-21', endDate: '2026-12-22', hours: 15.2, reason: 'Christmas' }, gloria);
    const ownLeaveTry = await api('POST', `/api/people/leave/requests/${ownLeave.body?.id}/decide`, { approve: true }, angela);
    ok('Angela cannot approve her own leave', ownLeaveTry.status === 403 && /your own leave/.test(msgOf(ownLeaveTry)), msgOf(ownLeaveTry));

    // ---------------------------------------------------------------------
    section('12. Recorded and audited');
    ok('Kinds and delegations are on the audit trail', Number(await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_table IN ('approval_kind','approval_delegation')`)) >= 2);
    ok('Every decision in this suite has a route recorded',
      Number(await val(`SELECT count(*)::int FROM property.approval_request WHERE status IN ('approved','declined') AND decided_at > now() - interval '1 hour' AND decided_via IS NULL`)) === 0);
  } catch (e) {
    fail++; fails.push('crashed: ' + (e?.stack || e));
    console.log('  ✗  The suite crashed: ' + (e?.stack || e));
  }

  console.log('\n==================================================');
  console.log(`  APPROVALS RESULT: ${String(pass).padStart(3)} passed, ${String(fail).padStart(2)} failed`);
  if (fails.length) { console.log('  ❗ ' + fails.join('\n  ❗ ')); }
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
