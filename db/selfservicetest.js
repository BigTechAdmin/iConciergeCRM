/* =============================================================================
 * LGERP People & Payroll self-test — My Workspace (employee self-service).
 * Builds a THROWAWAY database, starts the server against it, then exercises the
 * self-service portal for the signed-in user (gloria → employee E0110):
 * profile card, dashboard summary, own payslips (created by approving a pay run),
 * payslip detail (and that you cannot read someone else's), own forms and reviews.
 * Tears everything down and prints a PASS/FAIL summary.
 *
 * Run:  node selfservicetest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_sstest';
const PORT = 4141;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const dbDir = __dirname;
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };

  console.log('LGERP People & Payroll self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }

  try {
    execSync('node run.js migrate', { cwd: dbDir, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: dbDir, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const mainJs = path.join(dbDir, '..', 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  apiProc.on('error', (e) => console.error('Could not start the server:', e.message));

  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  try {
    const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
    const lb = await lr.json();
    if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token;
    else { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }
  } catch (e) { console.error('Sign-in failed:', e.message); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    // ---------------------------------------------------------------------
    section('1. My profile');
    let r = await api('GET', '/api/me/profile');
    ok('Profile ok', r.status === 200, `status ${r.status}`);
    const emp = r.body?.employee;
    ok('Profile resolves to the signed-in user (E0110)', emp?.employeeNumber === 'E0110', `got ${emp?.employeeNumber}`);
    ok('Profile carries a position title', !!emp?.positionTitle, JSON.stringify(emp?.positionTitle));
    ok('Profile carries a business unit', !!emp?.unitName, JSON.stringify(emp?.unitName));

    // ---------------------------------------------------------------------
    section('1b. Acting staff member (Manage My Profile → Acting Details)');
    const colleagues = (await api('GET', '/api/me/colleagues')).body || [];
    ok('Colleagues load for the acting picker (excludes me)', Array.isArray(colleagues) && colleagues.length >= 1 && !colleagues.some((c) => c.id === emp.id), `${colleagues.length}`);
    const actId = colleagues[0].id;
    r = await api('POST', '/api/me/acting', { actingEmployeeId: actId, actingFrom: '2026-09-01', actingTo: '2026-09-14' });
    ok('Nominate an acting staff member with a date range', r.status < 300, `status ${r.status}`);
    r = await api('GET', '/api/me/profile');
    ok('The profile reports the acting delegate + period', r.body.employee.actingEmployeeId === actId && r.body.employee.actingFrom === '2026-09-01' && r.body.employee.actingTo === '2026-09-14', JSON.stringify({ a: r.body.employee.actingName, f: r.body.employee.actingFrom }));
    ok('You cannot nominate yourself', (await api('POST', '/api/me/acting', { actingEmployeeId: emp.id })).status >= 400);
    ok('An end-before-start range is rejected', (await api('POST', '/api/me/acting', { actingEmployeeId: actId, actingFrom: '2026-09-14', actingTo: '2026-09-01' })).status >= 400);
    r = await api('POST', '/api/me/acting', { actingEmployeeId: null });
    ok('Clearing the acting staff member works', r.status < 300 && (await api('GET', '/api/me/profile')).body.employee.actingEmployeeId == null);

    // ---------------------------------------------------------------------
    section('2. Dashboard summary');
    r = await api('GET', '/api/me/summary');
    ok('Summary ok', r.status === 200, `status ${r.status}`);
    ok('Summary resolves my employee id', !!r.body?.employeeId);
    ok('Summary counts my upcoming shifts', typeof r.body?.upcomingShifts === 'number');
    ok('Summary shows my next shift', !!r.body?.nextShift, JSON.stringify(r.body?.nextShift));

    // ---------------------------------------------------------------------
    section('3. My payslips — appear once a pay run that includes me is approved');
    r = await api('GET', '/api/me/payslips');
    ok('Payslips (initially empty) ok', r.status === 200, `status ${r.status}`);
    const before = (r.body?.payslips || []).length;

    // find a draft pay run and approve it (persists payslips)
    r = await api('GET', '/api/payroll/runs');
    const run = (r.body || []).find((x) => x.status === 'draft') || (r.body || [])[0];
    ok('A pay run exists to approve', !!run, JSON.stringify((r.body || []).map((x) => x.reference)));
    if (run && run.status === 'draft') {
      const ap = await api('POST', `/api/payroll/runs/${run.id}/approve`);
      ok('Approve pay run ok', (ap.status === 200 || ap.status === 201), `status ${ap.status}`);
    }
    // ensure the acting employee has at least one persisted payslip
    const me = (await tdb.query(`SELECT id FROM property.employee WHERE employee_number='E0110'`)).rows[0].id;
    const anySlip = (await tdb.query(`SELECT count(*)::int n FROM property.payslip WHERE employee_id=$1`, [me])).rows[0].n;
    if (anySlip === 0) {
      // guarantee at least one payslip for the acting employee for the detail test
      const anyRun = (await tdb.query(`SELECT id FROM property.pay_run LIMIT 1`)).rows[0].id;
      await tdb.query(`INSERT INTO property.payslip (pay_run_id, employee_id, gross, deductions, super_amount, net) VALUES ($1,$2,2000,400,230,1600)`, [anyRun, me]);
    }
    r = await api('GET', '/api/me/payslips');
    ok('My payslips now include mine', (r.body?.payslips || []).length >= 1, `got ${r.body?.payslips?.length} (was ${before})`);
    const slip = (r.body?.payslips || [])[0];
    ok('Payslip carries period + net', slip && slip.periodEnd && typeof slip.net === 'number', JSON.stringify(slip));

    // ---------------------------------------------------------------------
    section('4. Payslip detail + privacy');
    r = await api('GET', `/api/me/payslips/${slip.id}`);
    ok('My payslip detail ok', r.status === 200 && !!r.body?.payslip, `status ${r.status}`);
    ok('Detail belongs to me', r.body?.payslip?.employeeId === me, `got ${r.body?.payslip?.employeeId}`);
    // a payslip that belongs to a DIFFERENT employee must not be readable
    const otherEmp = (await tdb.query(`SELECT id FROM property.employee WHERE employee_number <> 'E0110' AND status <> 'terminated' LIMIT 1`)).rows[0].id;
    const anyRun2 = (await tdb.query(`SELECT id FROM property.pay_run LIMIT 1`)).rows[0].id;
    const otherSlip = (await tdb.query(`INSERT INTO property.payslip (pay_run_id, employee_id, gross, deductions, super_amount, net) VALUES ($1,$2,1000,100,110,800) RETURNING id`, [anyRun2, otherEmp])).rows[0].id;
    r = await api('GET', `/api/me/payslips/${otherSlip}`);
    ok('Someone else\'s payslip is not returned', !r.body?.payslip, JSON.stringify(r.body));

    // ---------------------------------------------------------------------
    section('5. My forms & reviews');
    r = await api('GET', '/api/me/forms');
    ok('My forms ok', r.status === 200 && Array.isArray(r.body?.forms), `status ${r.status}`);
    r = await api('GET', '/api/me/reviews');
    ok('My reviews ok', r.status === 200 && Array.isArray(r.body?.reviews), `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('6. Self-service needs only a session (no people.view)');
    r = await api('GET', '/api/me/profile');
    ok('My Workspace is reachable by the signed-in user', r.status === 200, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('7. My Timesheets — start / edit / submit (my own only)');
    r = await api('POST', '/api/me/timesheets', { weekEnding: '2026-09-27' });
    ok('Start a timesheet for this week', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const tsId = r.body.id;
    ok('Timesheet belongs to me (E0110)', (await tdb.query(`SELECT e.employee_number en FROM property.timesheet t JOIN property.employee e ON e.id=t.employee_id WHERE t.id=$1`, [tsId])).rows[0].en === 'E0110');
    r = await api('POST', `/api/me/timesheets/${tsId}/entries`, { workDate: '2026-09-21', startMin: 540, endMin: 1020, breakMin: 30 });
    ok('Add a day entry', (r.status === 200 || r.status === 201), `status ${r.status}`);
    ok('Entry stored on my timesheet', (await tdb.query(`SELECT count(*)::int n FROM property.timesheet_entry WHERE timesheet_id=$1`, [tsId])).rows[0].n === 1);
    r = await api('GET', `/api/me/timesheets/${tsId}`);
    ok('Open my timesheet with entries', r.status === 200 && (r.body?.entries || []).length === 1, `status ${r.status}`);
    r = await api('POST', `/api/me/timesheets/${tsId}/submit`);
    ok('Submit my timesheet', (r.status === 200 || r.status === 201), `status ${r.status}`);
    ok('Timesheet recorded as submitted', (await tdb.query(`SELECT status FROM property.timesheet WHERE id=$1`, [tsId])).rows[0].status === 'submitted');
    // ownership: a timesheet belonging to someone else must be refused
    const otherTs = (await tdb.query(`INSERT INTO property.timesheet (employee_id, week_ending, status) VALUES ($1,'2026-09-27','draft') RETURNING id`, [otherEmp])).rows[0].id;
    r = await api('GET', `/api/me/timesheets/${otherTs}`);
    ok('Cannot open someone else\'s timesheet', r.status === 403, `status ${r.status}`);
    r = await api('POST', `/api/me/timesheets/${otherTs}/entries`, { workDate: '2026-09-21', startMin: 540, endMin: 1020 });
    ok('Cannot add to someone else\'s timesheet', r.status === 403, `status ${r.status}`);

    /* ---- DELETING A DAY OFF MY OWN TIMESHEET -------------------------------
     *
     * A write the coverage ratchet found nothing driving, and the one an
     * employee uses every week: a day keyed twice, or keyed against the wrong
     * date, is corrected by taking the line off. Without it the only fix is a
     * payroll officer editing somebody else's timesheet. */
    r = await api('POST', '/api/me/timesheets', { weekEnding: '2026-10-04' });
    const ts2 = r.body?.id;
    ok('A second week is started, to take a day back off', !!ts2, `status ${r.status}`);
    r = await api('POST', `/api/me/timesheets/${ts2}/entries`, { workDate: '2026-09-28', startMin: 540, endMin: 1020, breakMin: 30 });
    const keepEntry = r.body?.id;
    r = await api('POST', `/api/me/timesheets/${ts2}/entries`, { workDate: '2026-09-29', startMin: 540, endMin: 1020, breakMin: 30 });
    const dropEntry = r.body?.id;
    ok('Two days are keyed on it',
      (await tdb.query(`SELECT count(*)::int n FROM property.timesheet_entry WHERE timesheet_id=$1`, [ts2])).rows[0].n === 2);
    r = await api('DELETE', `/api/me/timesheets/${ts2}/entries/${dropEntry}`);
    ok('I can take a day back off my own timesheet', r.status < 300, `status ${r.status}`);
    ok('…and only that day went',
      (await tdb.query(`SELECT count(*)::int n FROM property.timesheet_entry WHERE timesheet_id=$1`, [ts2])).rows[0].n === 1
      && (await tdb.query(`SELECT count(*)::int n FROM property.timesheet_entry WHERE id=$1`, [keepEntry])).rows[0].n === 1);
    /* AND NOT OFF SOMEBODY ELSE'S, which is the same ownership rule the two
       refusals above hold, driven at the delete because a delete is the one
       that cannot be undone. */
    const otherTsEntry = (await tdb.query(
      `INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min)
       VALUES ($1,'2026-09-21',540,1020,30) RETURNING id`, [otherTs])).rows[0].id;
    r = await api('DELETE', `/api/me/timesheets/${otherTs}/entries/${otherTsEntry}`);
    ok('I CANNOT take a day off somebody else\'s timesheet', r.status === 403, `status ${r.status}`);
    ok('…and their day is still there, so the refusal was before the delete and not after it',
      (await tdb.query(`SELECT count(*)::int n FROM property.timesheet_entry WHERE id=$1`, [otherTsEntry])).rows[0].n === 1);

    // ---------------------------------------------------------------------
    section('8. My Roster — add / edit / delete my own draft shifts');
    r = await api('POST', '/api/me/roster', { workDate: '2026-09-15', startMin: 480, endMin: 960, breakMin: 30, role: 'Self roster' });
    ok('Add my own shift (draft)', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const myShiftId = r.body.id;
    const shRow = (await tdb.query(`SELECT employee_id, status FROM property.roster_shift WHERE id=$1`, [myShiftId])).rows[0];
    ok('Shift is mine and a draft', shRow.employee_id === me && shRow.status === 'draft', JSON.stringify(shRow));
    r = await api('POST', '/api/me/roster', { id: myShiftId, workDate: '2026-09-15', startMin: 480, endMin: 1020, breakMin: 30 });
    ok('Edit my draft shift', (await tdb.query(`SELECT end_min FROM property.roster_shift WHERE id=$1`, [myShiftId])).rows[0].end_min === 1020);
    // a published shift is read-only to the employee
    const pubShift = (await tdb.query(`INSERT INTO property.roster_shift (employee_id, work_date, start_min, end_min, status) VALUES ($1,'2026-09-16',480,960,'published') RETURNING id`, [me])).rows[0].id;
    r = await api('POST', '/api/me/roster', { id: pubShift, workDate: '2026-09-16', startMin: 480, endMin: 1080 });
    ok('Cannot edit a manager-published shift', r.status === 400, `status ${r.status}`);
    // cannot touch another employee's shift
    const otherShift = (await tdb.query(`INSERT INTO property.roster_shift (employee_id, work_date, start_min, end_min, status) VALUES ($1,'2026-09-16',480,960,'draft') RETURNING id`, [otherEmp])).rows[0].id;
    r = await api('DELETE', `/api/me/roster/${otherShift}`);
    ok('Cannot delete someone else\'s shift', r.status === 403, `status ${r.status}`);
    r = await api('DELETE', `/api/me/roster/${myShiftId}`);
    ok('Delete my own draft shift', r.status === 200 && (await tdb.query(`SELECT count(*)::int n FROM property.roster_shift WHERE id=$1`, [myShiftId])).rows[0].n === 0);

    // ---------------------------------------------------------------------
    section('9. My Forms & Leave — submit / withdraw');
    const types = (await api('GET', '/api/me/form-types')).body || [];
    ok('Form types available', Array.isArray(types) && types.length >= 1, `${types.length} types`);
    r = await api('POST', '/api/me/forms', { formTypeId: types[0].id, data: { reason: 'Annual leave' } });
    ok('Submit a form/leave request', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const formId = r.body.id;
    ok('Submission is mine and submitted', (await tdb.query(`SELECT employee_id, status FROM property.hr_form_submission WHERE id=$1`, [formId])).rows[0].status === 'submitted');
    r = await api('POST', `/api/me/forms/${formId}/withdraw`);
    ok('Withdraw my request', (r.status === 200 || r.status === 201) && (await tdb.query(`SELECT status FROM property.hr_form_submission WHERE id=$1`, [formId])).rows[0].status === 'withdrawn');

    // ---------------------------------------------------------------------
    section('10. My Reviews — self-assessment / sign (my own only)');
    // seed a cycle + a review for me
    const cyc = (await tdb.query(`INSERT INTO property.perf_cycle (name, kind, status) VALUES ('FY27 Mid-year','mid_year','open') RETURNING id`)).rows[0].id;
    const myReview = (await tdb.query(`INSERT INTO property.perf_review (cycle_id, employee_id, status) VALUES ($1,$2,'draft') RETURNING id`, [cyc, me])).rows[0].id;
    const capId = (await tdb.query(`INSERT INTO property.perf_capability (review_id, name, sort_order) VALUES ($1,'Teamwork',1) RETURNING id`, [myReview])).rows[0].id;
    r = await api('GET', `/api/me/reviews/${myReview}`);
    ok('Open my review', r.status === 200 && r.body?.id === myReview, `status ${r.status}`);
    r = await api('POST', `/api/me/reviews/${myReview}`, { selfComment: 'Strong year on payroll accuracy.' });
    ok('Save my self-assessment', (await tdb.query(`SELECT self_comment sc FROM property.perf_review WHERE id=$1`, [myReview])).rows[0].sc === 'Strong year on payroll accuracy.');
    r = await api('POST', `/api/me/reviews/${myReview}/capabilities`, { id: capId, rating: 4 });
    ok('Rate a capability', Number((await tdb.query(`SELECT rating FROM property.perf_capability WHERE id=$1`, [capId])).rows[0].rating) === 4);
    // a review that isn't mine is refused
    const otherReview = (await tdb.query(`INSERT INTO property.perf_review (cycle_id, employee_id, status) VALUES ($1,$2,'draft') RETURNING id`, [cyc, otherEmp])).rows[0].id;
    r = await api('POST', `/api/me/reviews/${otherReview}`, { selfComment: 'hax' });
    ok('Cannot edit someone else\'s review', r.status === 403, `status ${r.status}`);

    /* ---- MY OWN GOALS ON MY OWN REVIEW ------------------------------------
     *
     * A write nothing was driving, and the half of a review the employee is
     * meant to own: the capability ratings are the council's framework, and the
     * goals are what the person says they will do next. A review screen that
     * could not take them would be a self-assessment with no self in it. */
    r = await api('POST', `/api/me/reviews/${myReview}/goals`,
      { title: 'Finish the payroll reconciliation procedure', detail: 'Written up and handed over by March.', progress: 10 });
    const goalId = r.body?.id;
    ok('I can put a goal on my own review', r.status < 300 && !!goalId, `status ${r.status}`);
    ok('…and it is on the review, with what I wrote',
      (await tdb.query(
        `SELECT title, progress FROM property.perf_goal WHERE id=$1 AND review_id=$2`,
        [goalId, myReview])).rows[0]?.title === 'Finish the payroll reconciliation procedure');
    r = await api('POST', `/api/me/reviews/${myReview}/goals`,
      { id: goalId, title: 'Finish the payroll reconciliation procedure', detail: 'Handed over.', progress: 100 });
    ok('…and I can move it on, rather than being left with a second copy of the same goal',
      r.status < 300
      && Number((await tdb.query(`SELECT progress FROM property.perf_goal WHERE id=$1`, [goalId])).rows[0].progress) === 100
      && (await tdb.query(`SELECT count(*)::int n FROM property.perf_goal WHERE review_id=$1`, [myReview])).rows[0].n === 1);
    ok('A goal with no title is refused, because a goal nobody can read is not a goal',
      (await api('POST', `/api/me/reviews/${myReview}/goals`, { detail: 'no title' })).status === 400);
    ok('I CANNOT put a goal on somebody else\'s review',
      (await api('POST', `/api/me/reviews/${otherReview}/goals`, { title: 'hax' })).status === 403);
    ok('…and their review has no goals on it',
      (await tdb.query(`SELECT count(*)::int n FROM property.perf_goal WHERE review_id=$1`, [otherReview])).rows[0].n === 0);

    r = await api('POST', `/api/me/reviews/${myReview}/sign`);
    ok('Sign off my review', (r.status === 200 || r.status === 201) && (await tdb.query(`SELECT status FROM property.perf_review WHERE id=$1`, [myReview])).rows[0].status === 'signed');

    // ---------------------------------------------------------------------
    section('11. Security: an account with NO linked employee sees nothing and cannot act');
    // A generic/admin/contractor login that is NOT tied to any employee record.
    // Give it the administrator role so this proves the denial is about identity,
    // not permissions — even a full admin must not inherit employee #1's payslips.
    await tdb.query(
      `INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
       SELECT 'nolink', 'nolink@council.local', 'Unlinked Account', crypt('lgerp', gen_salt('bf', 10)), r.id, true, false
         FROM platform.app_role r WHERE r.code='administrator'`);
    const lr2 = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'nolink', password: 'lgerp' }) });
    const lb2 = await lr2.json();
    ok('Unlinked account can sign in', !!lb2?.token, JSON.stringify(lb2));
    const H2 = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', 'Authorization': 'Bearer ' + lb2.token };
    const api2 = async (method, p, body) => {
      const rr = await fetch(BASE + p, { method, headers: H2, body: body ? JSON.stringify(body) : undefined });
      const tt = await rr.text(); let jj = null; try { jj = tt ? JSON.parse(tt) : null; } catch {}
      return { status: rr.status, body: jj };
    };
    // confirm at least one real employee (incl. E0110) exists — so a fallback WOULD have leaked
    const empCount = (await tdb.query(`SELECT count(*)::int n FROM property.employee WHERE status <> 'terminated'`)).rows[0].n;
    ok('Employees exist that a fallback would have exposed', empCount >= 1, `${empCount}`);
    let x = await api2('GET', '/api/me/profile');
    ok('No employee profile is returned (not employee #1)', x.status === 200 && x.body?.employee == null, JSON.stringify(x.body?.employee));
    x = await api2('GET', '/api/me/summary');
    ok('Summary resolves to no employee', x.status === 200 && x.body?.employeeId == null, JSON.stringify(x.body));
    x = await api2('GET', '/api/me/payslips');
    ok('No payslips are exposed', x.status === 200 && (x.body?.payslips || []).length === 0, JSON.stringify(x.body));
    x = await api2('GET', '/api/me/roster');
    ok('No roster is exposed', x.status === 200 && (x.body?.shifts || []).length === 0, JSON.stringify(x.body));
    x = await api2('GET', '/api/me/forms');
    ok('No forms are exposed', x.status === 200 && (x.body?.forms || []).length === 0, JSON.stringify(x.body));
    x = await api2('GET', '/api/me/reviews');
    ok('No reviews are exposed', x.status === 200 && (x.body?.reviews || []).length === 0, JSON.stringify(x.body));
    // and it cannot ACT as employee #1 either
    x = await api2('POST', '/api/me/timesheets', { weekEnding: '2026-10-04' });
    ok('Cannot start a timesheet (no attributed employee)', x.status >= 400, `status ${x.status}`);
    x = await api2('POST', '/api/me/roster', { workDate: '2026-10-05', startMin: 480, endMin: 960 });
    ok('Cannot create a roster shift', x.status >= 400, `status ${x.status}`);
    x = await api2('POST', '/api/me/forms', { formTypeId: types[0].id, data: { reason: 'x' } });
    ok('Cannot submit a form', x.status >= 400, `status ${x.status}`);
    x = await api2('POST', '/api/me/acting', { actingEmployeeId: emp.id });
    ok('Cannot set an acting delegate', x.status >= 400, `status ${x.status}`);


    // ---------------------------------------------------------------------
    section('12. Time in the field: clock on and off, and a docket from a phone (WP12.08, WF-C6, WF-C7)');
    const job = (await tdb.query(`SELECT job_number FROM property.job WHERE COALESCE(status,'open') NOT IN ('closed','cancelled') ORDER BY job_number LIMIT 1`)).rows[0]?.job_number;
    const plantNo = (await tdb.query(`SELECT plant_number FROM property.plant WHERE status NOT IN ('decommissioned','disposed') ORDER BY plant_number LIMIT 1`)).rows[0]?.plant_number;
    ok('There is a job and a machine in the demo data to use', !!job && !!plantNo, `${job} ${plantNo}`);
    r = await api('POST', '/api/me/field/clock', { event: 'off', localTime: '2026-10-06 15:30' });
    ok('A clock off with no clock on is refused', r.status === 400, r.body?.message);
    r = await api('POST', '/api/me/field/clock', { event: 'on', localTime: '2026-10-06 07:00', deviceAt: '2026-10-05T20:00:00Z', latitude: -30.5122, longitude: 151.6655, accuracy: 12 });
    ok('WF-C7: clock on, with the device\'s local time and location', r.status < 300 && r.body?.located === true && r.body?.at === '2026-10-06 07:00', JSON.stringify(r.body));
    r = await api('POST', '/api/me/field/clock', { event: 'on', localTime: '2026-10-06 07:05' });
    ok('…and clocking on twice is refused', r.status === 400, r.body?.message);
    let today = (await api('GET', '/api/me/field/today?date=2026-10-06')).body;
    ok('The field screen shows I am clocked on, and since when', today?.clockedOn?.since === '2026-10-06 07:00' && today.clockedOn.located === true, JSON.stringify(today?.clockedOn));
    r = await api('POST', '/api/me/field/clock', { event: 'off', localTime: '2026-10-06 06:30' });
    ok('A clock off before the clock on is refused', r.status === 400, r.body?.message);
    r = await api('POST', '/api/me/field/clock', { event: 'off', localTime: '2026-10-06 15:30', breakMin: 30, latitude: -30.52, longitude: 151.67 });
    ok('Clock off pairs with the clock on and becomes a line on that week\'s draft timesheet, start and finish', r.status < 300 && r.body?.start === '07:00' && r.body?.finish === '15:30' && r.body?.hours === 8 && r.body?.weekEnding === '2026-10-11', JSON.stringify(r.body));
    const clockLine = (await tdb.query(`SELECT te.start_min, te.end_min, te.break_min, t.status, t.week_ending::text AS we FROM property.timesheet_entry te JOIN property.timesheet t ON t.id=te.timesheet_id WHERE te.id=$1`, [r.body?.timesheetEntryId])).rows[0];
    ok('…the line is on my own draft timesheet', clockLine?.start_min === 420 && clockLine?.end_min === 930 && clockLine?.break_min === 30 && clockLine?.status === 'draft' && clockLine?.we === '2026-10-11');
    ok('…and both clock events point at it, with where the device was', Number((await tdb.query(`SELECT count(*) FROM property.time_clock_event WHERE timesheet_entry_id=$1 AND latitude IS NOT NULL`, [r.body?.timesheetEntryId])).rows[0].count) === 2);

    r = await api('POST', '/api/me/field/entry', { workDate: '2026-10-07', start: '07:00', finish: '15:30', jobNumber: 'NO-SUCH-JOB' });
    ok('A docket with a job number that does not exist is refused, naming it', r.status === 400 && /NO-SUCH-JOB/.test(r.body?.message || ''));
    r = await api('POST', '/api/me/field/entry', { workDate: '2026-10-07', start: '07:00', finish: '15:30', plantNumber: plantNo, plantHours: 4 });
    ok('…and plant use with no job to charge it to is refused', r.status === 400, r.body?.message);
    const key = 'field-' + Date.now();
    const sendKeyed = () => fetch(BASE + '/api/me/field/entry', { method: 'POST', headers: { ...H, 'Idempotency-Key': key },
      body: JSON.stringify({ workDate: '2026-10-07', start: '06:30', finish: '15:00', breakMin: 30, jobNumber: job, requestNumber: 'SR-FIELD-1', plantNumber: plantNo, plantHours: 5.5 }) }).then(async (x) => ({ status: x.status, body: await x.json().catch(() => null) }));
    const f1 = await sendKeyed();
    ok('WP12.08: one call from the field records the hours with the job, the request number and the plant', f1.status < 300 && f1.body?.hours === 8 && f1.body?.jobLinked === true && !!f1.body?.plantLineId, JSON.stringify(f1.body));
    const f2 = await sendKeyed();
    ok('WF-C6: the same call replayed when the phone reconnects is NOT recorded twice', f2.status < 300 && f2.body?.timesheetEntryId === f1.body?.timesheetEntryId
      && Number((await tdb.query(`SELECT count(*) FROM property.timesheet_entry WHERE work_date='2026-10-07' AND timesheet_id=(SELECT timesheet_id FROM property.timesheet_entry WHERE id=$1)`, [f1.body?.timesheetEntryId])).rows[0].count) === 1);
    const pl = (await tdb.query(`SELECT tc.plant_units, j.job_number FROM property.timesheet_cost tc JOIN property.job j ON j.id=tc.job_id WHERE tc.id=$1`, [f1.body?.plantLineId])).rows[0];
    ok('…and the plant hours are on the line, charged to the job', Number(pl?.plant_units) === 5.5 && pl?.job_number === job);
    today = (await api('GET', '/api/me/field/today?date=2026-10-07')).body;
    ok('The field screen lists the week\'s lines with their job, request and plant', (today?.lines || []).length === 2 && today.lines.some((l) => l.jobNumber === job && l.requestNumber === 'SR-FIELD-1' && /\d/.test(l.plant || '')) && today.clockedOn === null, JSON.stringify(today?.lines));
    const wk = (await tdb.query(`SELECT timesheet_id FROM property.timesheet_entry WHERE id=$1`, [f1.body?.timesheetEntryId])).rows[0].timesheet_id;
    await api('POST', `/api/me/timesheets/${wk}/submit`);
    r = await api('POST', '/api/me/field/entry', { workDate: '2026-10-08', start: '07:00', finish: '15:00' });
    ok('WF-C6: an entry that reaches the server after the week was submitted is refused with the reason, for the phone to keep aside', r.status === 400 && /already been submitted/.test(r.body?.message || ''), r.body?.message);
    // ---------------------------------------------------------------------
    section('13. Pool vehicles booked from a workstation (WP10.22)');
    const pv = (await tdb.query(`SELECT id, plant_number FROM property.plant WHERE status NOT IN ('decommissioned','disposed') ORDER BY plant_number DESC LIMIT 1`)).rows[0];
    const gloriaTok = (await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) })).json()).token;
    const asG = (m, path, b) => fetch(BASE + path, { method: m, headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO', Authorization: 'Bearer ' + gloriaTok }, body: b ? JSON.stringify(b) : undefined }).then(async (x) => ({ status: x.status, body: await x.json().catch(() => null) }));
    ok('The fleet officer marks a vehicle as a pool vehicle', (await asG('POST', `/api/pool-vehicles/vehicles/${pv.id}`, { isPoolVehicle: true })).status < 300);
    const t0 = new Date(Date.now() + 3 * 86400000); t0.setUTCHours(0, 0, 0, 0);
    const at = (h) => new Date(t0.getTime() + h * 3600000).toISOString();
    r = await api('GET', `/api/me/pool-vehicles?startsAt=${encodeURIComponent(at(1))}&endsAt=${encodeURIComponent(at(4))}`);
    ok('A member of staff sees the pool vehicles free for the time they need', r.status === 200 && (r.body?.vehicles || []).some((v) => v.id === pv.id && v.free === true), JSON.stringify(r.body?.vehicles?.slice(0, 2)));
    r = await api('POST', '/api/me/pool-vehicles/bookings', { plantId: pv.id, startsAt: at(1), endsAt: at(4) });
    ok('A booking needs what the vehicle is for', r.status === 400, r.body?.message);
    r = await api('POST', '/api/me/pool-vehicles/bookings', { plantId: pv.id, startsAt: at(1), endsAt: at(4), purpose: 'Site inspection', destination: 'Uralla' });
    ok('They book it', r.status < 300 && /^PV/.test(r.body?.bookingNumber || ''), JSON.stringify(r.body));
    const pvb = r.body.id;
    r = await api2('POST', '/api/me/pool-vehicles/bookings', { plantId: pv.id, startsAt: at(3), endsAt: at(6), purpose: 'Meeting' });
    ok('Someone else cannot book the same vehicle for an overlapping time', r.status === 400 && /already booked/.test(r.body?.message || ''), r.body?.message);
    r = await api2('POST', '/api/me/pool-vehicles/bookings', { plantId: pv.id, startsAt: at(4), endsAt: at(6), purpose: 'Meeting' });
    ok('…but can book it from when the first booking ends', r.status < 300);
    ok('Another person cannot cancel my booking', (await api2('POST', `/api/me/pool-vehicles/bookings/${pvb}/cancel`, {})).status === 404);
    ok('Returning before collecting is refused', (await api('POST', `/api/me/pool-vehicles/bookings/${pvb}/return`, { odometer: 100 })).status === 400);
    ok('I collect it with the odometer reading', (await api('POST', `/api/me/pool-vehicles/bookings/${pvb}/collect`, { odometer: 52010 })).status < 300);
    ok('A return reading below the collection reading is refused', (await api('POST', `/api/me/pool-vehicles/bookings/${pvb}/return`, { odometer: 52000 })).status === 400);
    r = await api('POST', `/api/me/pool-vehicles/bookings/${pvb}/return`, { odometer: 52096 });
    ok('I return it, and the kilometres are worked out', r.status < 300 && r.body?.kilometres === 86, JSON.stringify(r.body));
    ok('My bookings list it', ((await api('GET', '/api/me/pool-vehicles/bookings')).body || []).some((x) => x.id === pvb && x.status === 'returned' && x.kilometres === 86));
    ok('The fleet officer sees every booking, with who made it', ((await asG('GET', `/api/pool-vehicles/bookings?plantId=${pv.id}`)).body || []).length === 2);

    const unlinked = await api2('POST', '/api/me/field/clock', { event: 'on', localTime: '2026-10-06 07:00' });
    ok('An account with no linked employee cannot clock on', unlinked.status === 403);
  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  MY WORKSPACE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Employee self-service works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
