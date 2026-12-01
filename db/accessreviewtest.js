/* =============================================================================
 * accessreviewtest.js: pay runs approved by delegation, access reviews on a
 * schedule and on a change of role or position, the access review report,
 * and reminders to staff who have not submitted a timesheet (migration 0330;
 * WP04.23, WP04.19, WP04.22, WF-E2).
 *
 * Routes this suite names:
 *   PATCH /api/approvals/settings
 *   POST  /api/approvals/kinds
 *   POST  /api/approvals/sweep
 *   GET   /api/approvals/inbox
 *   POST  /api/approvals/:id/approve
 *   POST  /api/approvals/:id/decline
 *   POST  /api/payroll/runs
 *   POST  /api/payroll/runs/:id/approve
 *   GET   /api/access-reviews
 *   GET   /api/access-reviews/report
 *   POST  /api/access-reviews/run
 *   POST  /api/access-reviews/:id/action
 *   POST  /api/users
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_accessreviewtest';
const PORT = 4180;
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
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);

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
  console.log('LGERP access reviews self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' },
      stdio: process.env.AR_API_LOG ? ['ignore', require('fs').openSync(process.env.AR_API_LOG, 'w'), require('fs').openSync(process.env.AR_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const payRole = (await api('POST', '/api/roles', { name: 'AR payroll officer', permissions: ['people.view', 'people.edit', 'payroll.approve'] }, gloria)).body?.id;
    const plainRole = (await api('POST', '/api/roles', { name: 'AR plain officer', permissions: ['people.view'] }, gloria)).body?.id;
    async function officer(username, roleId, employeeNumber) {
      await api('POST', '/api/users', { username, password: 'copper-kettle-marigold-4', displayName: username, roleId, mustChangePassword: false }, gloria);
      const uid = await val(`SELECT id::text FROM platform.app_user WHERE username=$1`, [username]);
      if (employeeNumber) await tdb.query(`UPDATE property.employee SET app_user_id=$1 WHERE employee_number=$2`, [uid, employeeNumber]);
      return { uid, tok: (await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token || null };
    }
    const mai = await officer('ar_mai', payRole, 'E0112');       // AP Officer, prepares the run
    const sam = await officer('ar_sam', payRole, 'E0113');       // Finance Systems Officer
    const angela = await officer('ar_angela', payRole, 'E0100'); // Manager Finance
    const loose = await officer('ar_loose', plainRole, null);    // no staff profile
    ok('Four officers sign in', !!(mai.tok && sam.tok && angela.tok && loose.tok));
    const P_MGR_FIN = await val(`SELECT id::text FROM property.position WHERE position_number='P0100'`);

    // ---------------------------------------------------------------------
    section('1. Pay runs approved by delegation (WP04.23)');
    let r = await api('POST', '/api/payroll/runs', { periodStart: '2026-08-03', periodEnd: '2026-08-09' }, mai.tok);
    const run1 = r.body?.id;
    ok('An officer prepares a pay run', r.status < 300 && !!run1, msgOf(r));
    r = await api('POST', '/api/payroll/runs', { periodStart: '2026-08-10', periodEnd: '2026-08-16' }, mai.tok);
    const run2 = r.body?.id;
    r = await api('POST', `/api/payroll/runs/${run1}/approve`, {}, sam.tok);
    ok('Switched off, the pay run permission alone approves it, as before', r.status < 300 && !r.body?.approvedVia, msgOf(r));
    await api('PATCH', '/api/approvals/settings', { payRunDelegation: true }, gloria);
    r = await api('POST', '/api/approvals/kinds', { code: 'pay_run', label: 'Pay run', routeRule: 'position', routePositionId: P_MGR_FIN, dueDays: 1 }, gloria);
    ok('The council names the position that approves pay runs', r.status < 300, msgOf(r));
    r = await api('POST', `/api/payroll/runs/${run2}/approve`, {}, mai.tok);
    ok('Switched on, the officer who prepared the run cannot approve it', r.status === 403 && /prepared this pay run/.test(msgOf(r)), msgOf(r));
    r = await api('POST', `/api/payroll/runs/${run2}/approve`, {}, sam.tok);
    ok('…and holding the pay run permission is not enough without the seat', r.status === 403 && /do not hold that position/.test(msgOf(r)), msgOf(r));
    r = await api('POST', `/api/payroll/runs/${run2}/approve`, {}, angela.tok);
    ok('The Manager Finance, in the named position, approves it', r.status < 300 && r.body?.approvedVia === 'self', msgOf(r) || JSON.stringify(r.body));
    ok('…and the run records by what right', (await val(`SELECT approved_position FROM property.pay_run WHERE id=$1`, [run2])) === (await val(`SELECT title FROM property.position WHERE id=$1`, [P_MGR_FIN])));
    r = await api('POST', '/api/payroll/runs', { periodStart: '2026-08-17', periodEnd: '2026-08-23' }, mai.tok);
    const run3 = r.body?.id;
    r = await api('POST', `/api/payroll/runs/${run3}/approve`, {}, gloria);
    ok('An administrator outside the path needs a reason to override', r.status === 403 && /reason/.test(msgOf(r)), msgOf(r));
    r = await api('POST', `/api/payroll/runs/${run3}/approve`, { reason: 'Manager Finance on leave and the acting arrangement was not entered' }, gloria);
    ok('…and with one, it is approved as an override, with the reason kept', r.status < 300 && r.body?.approvedVia === 'override'
      && /on leave/.test(await val(`SELECT approval_reason FROM property.pay_run WHERE id=$1`, [run3]) || ''), msgOf(r));
    await api('PATCH', '/api/approvals/settings', { payRunDelegation: false }, gloria);

    // ---------------------------------------------------------------------
    section('2. A change of role is reviewed straight away (WP04.22)');
    await tdb.query(`DELETE FROM property.access_review_queue`);
    r = await api('POST', '/api/users', { id: sam.uid, username: 'ar_sam', displayName: 'ar_sam', roleId: plainRole }, gloria);
    ok('An administrator changes Sam\'s role', r.status < 300, msgOf(r));
    const q = await one(`SELECT reason, detail FROM property.access_review_queue WHERE user_id=$1 AND processed_at IS NULL`, [sam.uid]);
    ok('The database queues a review the moment the role changes, saying from what to what', q?.reason === 'role_change' && /AR payroll officer to AR plain officer/.test(q?.detail || ''), JSON.stringify(q));
    r = await api('POST', '/api/access-reviews/run', {}, loose.tok);
    ok('Only a user administrator can run reviews', r.status === 403);
    await api('PATCH', '/api/approvals/settings', { accessReviewEveryDays: null }, gloria);
    r = await api('POST', '/api/access-reviews/run', {}, gloria);
    ok('Running reviews raises it', r.status < 300 && r.body?.fromChanges >= 1, msgOf(r) || JSON.stringify(r.body));
    const rev = await one(`SELECT ar.id, ar.approval_id::text AS approval, a.approver_position_id::text AS p, a.kind FROM property.access_review ar JOIN property.approval_request a ON a.id = ar.approval_id WHERE ar.user_id=$1 ORDER BY ar.created_at DESC LIMIT 1`, [sam.uid]);
    ok('…as an access review routed to Sam\'s manager', rev?.kind === 'access_review' && rev?.p === P_MGR_FIN, JSON.stringify(rev));
    const inbox = (await api('GET', '/api/approvals/inbox?scope=mine', null, angela.tok)).body || [];
    const item = inbox.find((a) => a.id === rev?.approval);
    ok('The manager reads what Sam can now do, in words', /role changed|Their role has changed/i.test(item?.detail || '') && /AR plain officer/.test(item?.detail || ''), (item?.detail || '').slice(0, 160));
    ok('Sam cannot confirm his own access', (await api('POST', `/api/approvals/${rev?.approval}/approve`, {}, sam.tok)).status === 403);
    r = await api('POST', `/api/approvals/${rev?.approval}/decline`, { note: 'Still needs to approve pay runs until December' }, angela.tok);
    ok('The manager says the access needs to change', r.status < 300, msgOf(r));
    ok('…recorded on the review', (await val(`SELECT status FROM property.access_review WHERE id=$1`, [rev?.id])) === 'change_needed');
    let todo = (await api('GET', '/api/access-reviews', null, gloria)).body || [];
    ok('It is listed for a user administrator to act on, with what the manager said', todo.some((t) => t.id === rev?.id && /December/.test(t.note || '')));
    ok('Recording what was done needs words', (await api('POST', `/api/access-reviews/${rev?.id}/action`, {}, gloria)).status === 400);
    r = await api('POST', `/api/access-reviews/${rev?.id}/action`, { note: 'Lent AR payroll officer until 31 December' }, gloria);
    ok('The administrator records what was done', r.status < 300, msgOf(r));
    todo = (await api('GET', '/api/access-reviews', null, gloria)).body || [];
    ok('…and it leaves the list', !todo.some((t) => t.id === rev?.id));

    // ---------------------------------------------------------------------
    section('3. A move of position is reviewed by the new manager (WP04.22)');
    const P_DIR = await val(`SELECT id::text FROM property.position WHERE position_number='P0010'`);
    const P_GM = await val(`SELECT id::text FROM property.position WHERE position_number='P0001'`);
    const maiEmp = await val(`SELECT id::text FROM property.employee WHERE employee_number='E0112'`);
    await tdb.query(`UPDATE property.employee SET position_id=$1 WHERE id=$2`, [P_DIR, maiEmp]);
    ok('Moving the employee behind a sign-in queues a review', (await val(`SELECT reason FROM property.access_review_queue WHERE user_id=$1 AND processed_at IS NULL`, [mai.uid])) === 'position_change');
    await api('POST', '/api/access-reviews/run', {}, gloria);
    const rev2 = await one(`SELECT a.approver_position_id::text AS p FROM property.access_review ar JOIN property.approval_request a ON a.id = ar.approval_id WHERE ar.user_id=$1 AND ar.reason='position_change'`, [mai.uid]);
    ok('…routed to the manager of the position she moved to', rev2?.p === P_GM, JSON.stringify(rev2));

    // ---------------------------------------------------------------------
    section('4. Periodic reviews (WP04.19)');
    ok('A review period under a week is refused', (await api('PATCH', '/api/approvals/settings', { accessReviewEveryDays: 3 }, gloria)).status === 400);
    await api('PATCH', '/api/approvals/settings', { accessReviewEveryDays: 90 }, gloria);
    const before = Number(await val(`SELECT count(*)::int FROM property.access_review`));
    r = await api('POST', '/api/access-reviews/run', {}, gloria);
    const active = Number(await val(`SELECT count(*)::int FROM platform.app_user WHERE is_active AND NOT is_service_account`));
    ok('With a period set and no round ever run, the next run raises one for every active person without one waiting', r.status < 300 && r.body?.periodic >= 1 && r.body.periodic + r.body.skipped >= active - 1, JSON.stringify(r.body));
    ok('…and records when it ran', !!(await val(`SELECT settings->'approvals'->>'lastAccessReviewAt' FROM platform.council LIMIT 1`)));
    r = await api('POST', '/api/access-reviews/run', { round: true }, gloria);
    ok('Running another round raises nothing twice: everybody already has one waiting', r.status < 300 && r.body?.periodic === 0, JSON.stringify(r.body));
    const maiEmp2 = await val(`SELECT id::text FROM property.employee WHERE employee_number='E0112'`);
    const oldReview = await val(`SELECT approval_id::text FROM property.access_review WHERE user_id=$1 AND status='pending'`, [mai.uid]);
    await tdb.query(`UPDATE property.employee SET position_id=(SELECT id FROM property.position WHERE position_number='P0112') WHERE id=$1`, [maiEmp2]);
    await api('POST', '/api/access-reviews/run', {}, gloria);
    ok('A move while a round\'s review is waiting withdraws that one, saying why', (await val(`SELECT status FROM property.approval_request WHERE id=$1`, [oldReview])) === 'withdrawn');
    const newRoute = await val(`SELECT a.approver_position_id::text FROM property.access_review ar JOIN property.approval_request a ON a.id = ar.approval_id WHERE ar.user_id=$1 AND ar.status='pending'`, [mai.uid]);
    const expected = await val(`SELECT reports_to_id::text FROM property.position WHERE position_number='P0112'`);
    ok('…and raises a new one to the manager of the position she is in now', !!newRoute && newRoute === expected, `${newRoute} (expected ${expected})`);
    ok('Somebody with no staff profile has no manager to ask, so is listed for an administrator', ((await api('GET', '/api/access-reviews', null, gloria)).body || []).some((t) => t.userId === loose.uid && t.noManager));
    ok('Reviews are in the audit trail', Number(await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_table='access_review'`)) > before);

    // ---------------------------------------------------------------------
    section('5. The access review report (WP04.22)');
    const rep = (await api('GET', '/api/access-reviews/report', null, gloria)).body || [];
    ok('Every active sign-in is on it', rep.length === active, `${rep.length} of ${active}`);
    const g = rep.find((x) => x.username === 'gloria');
    ok('Full access is flagged', g?.flags?.includes('Can do everything'));
    ok('No staff profile is flagged', rep.find((x) => x.id === loose.uid)?.flags?.some((f) => /No staff profile/.test(f)));
    ok('Permissions are counted, not listed', rep.every((x) => x.permissions === undefined && typeof x.permissionCount === 'number'));

    // ---------------------------------------------------------------------
    section('6. Timesheet reminders (WF-E2)');
    const dow = Number(await val(`SELECT extract(dow FROM current_date)::int`));
    ok('A reminder needs a real day of the week', (await api('PATCH', '/api/approvals/settings', { timesheetReminder: { weekEndsOn: 9, hoursBefore: 24 } }, gloria)).status === 400);
    await api('PATCH', '/api/approvals/settings', { timesheetReminder: { weekEndsOn: dow, hoursBefore: 168 } }, gloria);
    const wk = await val(`SELECT current_date::text`);
    const submitted = await val(`SELECT id::text FROM property.employee WHERE status='active' AND coalesce(pay_basis,'timesheet')='timesheet' AND email IS NOT NULL ORDER BY employee_number LIMIT 1`);
    await tdb.query(`INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,$2,'submitted') ON CONFLICT (employee_id, week_ending) DO UPDATE SET status='submitted'`, [submitted, wk]);
    r = await api('POST', '/api/approvals/sweep', {}, gloria);
    ok('Inside the reminder window, staff who have not submitted are reminded', r.status < 300 && r.body?.timesheetReminders >= 1, JSON.stringify(r.body));
    ok('…but not somebody who has submitted', Number(await val(`SELECT count(*)::int FROM property.timesheet_reminder WHERE employee_id=$1`, [submitted])) === 0);
    ok('…and nobody paid on a salary', Number(await val(`SELECT count(*)::int FROM property.timesheet_reminder r JOIN property.employee e ON e.id = r.employee_id WHERE e.pay_basis = 'salary'`)) === 0);
    r = await api('POST', '/api/approvals/sweep', {}, gloria);
    ok('A second sweep does not remind anybody again', r.body?.timesheetReminders === 0, JSON.stringify(r.body));

    /* WHOSE MY WORKSPACE A SIGN-IN OPENS (crm-2026-11-05c). Gloria's own
       sign-in opened somebody else's staff record, so the link is now chosen in
       user administration. It needs admin.users, it never quietly takes a
       record another sign-in holds, it refuses a terminated employee, and a
       sign-in holds one record at most. */
    section('Linking a sign-in to its staff record');
    r = await api('GET', '/api/staff-records?q=E01', null, loose.tok);
    ok('Somebody without admin.users cannot list the staff records', r.status === 403, `HTTP ${r.status}`);
    r = await api('POST', `/api/users/${loose.uid}/staff-record`, { employeeId: null }, loose.tok);
    ok('…nor link one, not even to their own sign-in', r.status === 403, `HTTP ${r.status}`);
    r = await api('GET', '/api/staff-records?q=E0112', null, gloria);
    const maiRec = (r.body || []).find((x) => x.employeeNumber === 'E0112');
    ok('The administrator finds the record, and sees which sign-in already holds it', r.status === 200 && !!maiRec && maiRec.linkedUserId === mai.uid, JSON.stringify(maiRec || r.body).slice(0, 200));
    r = await api('POST', `/api/users/${loose.uid}/staff-record`, { employeeId: maiRec?.id }, gloria);
    ok('A record held by another sign-in is not taken without saying so', r.status === 409 || r.status === 400, `HTTP ${r.status} ${msgOf(r)}`);
    ok('…and it is still theirs', (await val(`SELECT app_user_id::text FROM property.employee WHERE employee_number='E0112'`)) === mai.uid);
    r = await api('POST', `/api/users/${loose.uid}/staff-record`, { employeeId: maiRec?.id, replace: true }, gloria);
    ok('Moved on purpose, it moves', r.status < 300 && (await val(`SELECT app_user_id::text FROM property.employee WHERE employee_number='E0112'`)) === loose.uid, `HTTP ${r.status} ${msgOf(r)}`);
    const other = await val(`SELECT id::text FROM property.employee WHERE status <> 'terminated' AND app_user_id IS NULL ORDER BY employee_number LIMIT 1`);
    r = await api('POST', `/api/users/${loose.uid}/staff-record`, { employeeId: other }, gloria);
    ok('A sign-in holds one staff record at most: linking another releases the first', r.status < 300
      && Number(await val(`SELECT count(*)::int FROM property.employee WHERE app_user_id = $1`, [loose.uid])) === 1
      && (await val(`SELECT app_user_id::text FROM property.employee WHERE id = $1`, [other])) === loose.uid, `HTTP ${r.status} ${msgOf(r)}`);
    const gone = await val(`SELECT id::text FROM property.employee WHERE status = 'terminated' LIMIT 1`);
    if (gone) {
      r = await api('POST', `/api/users/${loose.uid}/staff-record`, { employeeId: gone }, gloria);
      ok('A terminated employee cannot be linked', r.status === 400 || r.status === 409, `HTTP ${r.status}`);
    }
    r = await api('POST', `/api/users/${loose.uid}/staff-record`, { employeeId: null }, gloria);
    ok('Unlinking leaves the sign-in with no staff record', r.status < 300 && Number(await val(`SELECT count(*)::int FROM property.employee WHERE app_user_id = $1`, [loose.uid])) === 0, `HTTP ${r.status}`);
    r = await api('POST', `/api/users/${loose.uid}/staff-record`, { employeeId: 'not-a-uuid' }, gloria);
    ok('A malformed id is refused, not passed to the database', r.status === 400 || r.status === 404, `HTTP ${r.status}`);
  } catch (e) {
    ok('The suite ran to the end without an exception', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e));
  } finally {
    console.log('\n==================================================');
    console.log(`  ACCESS REVIEWS RESULT:  ${pass} passed,  ${fail} failed`);
    if (fails.length) for (const f of fails) console.log('  ❗ ' + f);
    console.log('==================================================');
    await cleanup(admin);
    process.exit(fail ? 1 : 0);
  }
})();
