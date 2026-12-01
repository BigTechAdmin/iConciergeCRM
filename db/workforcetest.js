/* =============================================================================
 * workforcetest.js: crew entry with each worker confirming or disputing
 * (migration 0391; M12 WF-C4), recalculating prior periods after a rule
 * change (WF-F6) and the workforce dashboard (WF-G1).
 *
 * Routes this suite names:
 *   POST /api/time/crew-entries
 *   GET  /api/time/crew-entries
 *   POST /api/me/timesheet-entries/:id/crew-response
 *   GET  /api/me/crew-entries
 *   POST /api/payroll/recalculate
 *   POST /api/payroll/recalculate/commit
 *   GET  /api/payroll/reports/workforce-dashboard
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_workforcetest';
const PORT = 4297;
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
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.02;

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
  console.log('LGERP crew entry, recalculation and workforce dashboard self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });


  try {
    let r;
    const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const mk = async (username, name, perms) => { const role = (await api('POST', '/api/roles', { name, permissions: perms }, gloria)).body?.id; await api('POST', '/api/users', { username, password: 'copper-kettle-marigold-4', displayName: name, roleId: role, mustChangePassword: false }, gloria); return (await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token; };
    const lead = await mk('wf_lead', 'Leading hand', ['people.view', 'people.edit']);
    const second = await mk('wf_second', 'Second approver', ['people.view', 'people.edit', 'payroll.approve']);
    const w1t = await mk('wf_w1', 'Worker one', ['people.view']);
    const w2t = await mk('wf_w2', 'Worker two', ['people.view']);
    const gEmp = await val(`SELECT id FROM property.employee WHERE app_user_id=(SELECT id FROM platform.app_user WHERE username='gloria')`);
    const [W1, W2] = (await tdb.query(`SELECT id, employee_number FROM property.employee WHERE status<>'terminated' AND employee_number IS NOT NULL AND id IS DISTINCT FROM $1 AND app_user_id IS NULL ORDER BY employee_number LIMIT 2`, [gEmp])).rows;
    await tdb.query(`UPDATE property.employee SET app_user_id=(SELECT id FROM platform.app_user WHERE username='wf_w1') WHERE id=$1`, [W1.id]);
    await tdb.query(`UPDATE property.employee SET app_user_id=(SELECT id FROM platform.app_user WHERE username='wf_w2') WHERE id=$1`, [W2.id]);
    await api('PUT', '/api/payroll/groups', { code: 'XWF', name: 'Workforce test group', frequency: 'fortnightly' }, gloria);
    const grp = (await api('GET', '/api/payroll/groups', null, gloria)).body.find((g) => g.code === 'XWF').id;
    await tdb.query(`UPDATE property.employee SET pay_group_id=$1, pay_basis='timesheet', ordinary_days='mon-fri', is_first_aider=false WHERE id = ANY($2::uuid[])`, [grp, [W1.id, W2.id]]);
    await tdb.query(`UPDATE property.employee SET shift_worker=true WHERE id=$1`, [W1.id]);
    const annual = await val(`SELECT id FROM property.leave_type WHERE code='ANNUAL'`);
    await tdb.query(`INSERT INTO property.leave_request (employee_id, leave_type_id, start_date, end_date, hours, status) VALUES ($1,$2,'2026-11-04','2026-11-04',7.6,'approved')`, [W2.id, annual]);

    section('1. Crew entry (WF-C4)');
    ok('A crew is needed', (await api('POST', '/api/time/crew-entries', { workDate: '2026-11-03', startMin: 420, endMin: 930 }, lead)).status === 400);
    ok('The break must be shorter than the shift', (await api('POST', '/api/time/crew-entries', { employeeIds: [W1.id], workDate: '2026-11-03', startMin: 420, endMin: 480, breakMin: 60 }, lead)).status === 400);
    r = await api('POST', '/api/time/crew-entries', { employeeIds: [W1.id, W2.id], workDate: '2026-11-03', startMin: 420, endMin: 930, breakMin: 30, workType: 'Footpath repairs', location: 'Main Street' }, lead);
    ok('The leading hand enters one set of hours for the crew', r.status < 300 && r.body.entered.length === 2 && r.body.weekEnding === '2026-11-08', msgOf(r));
    r = await api('POST', '/api/time/crew-entries', { employeeIds: [W1.id, W2.id], workDate: '2026-11-04', startMin: 420, endMin: 930, breakMin: 30 }, lead);
    ok('A worker on approved leave that day is skipped, and says why', r.body.entered.length === 1 && r.body.skipped[0]?.employeeId === W2.id && /leave/.test(r.body.skipped[0].reason), JSON.stringify(r.body));
    const ts1 = await val(`SELECT id FROM property.timesheet WHERE employee_id=$1 AND week_ending='2026-11-08'`, [W1.id]);
    const ts2 = await val(`SELECT id FROM property.timesheet WHERE employee_id=$1 AND week_ending='2026-11-08'`, [W2.id]);
    r = await api('GET', `/api/time/timesheets/${ts1}`, null, gloria);
    ok('Each worker\'s own timesheet has the line, marked as a crew entry', (r.body.entries || []).filter((e) => e.crewEntryId).length === 2 && r.body.entries.some((e) => e.workType === 'Footpath repairs'));
    const e1 = await val(`SELECT id FROM property.timesheet_entry WHERE timesheet_id=$1 AND work_date='2026-11-03'`, [ts1]);
    const e2 = await val(`SELECT id FROM property.timesheet_entry WHERE timesheet_id=$1 AND work_date='2026-11-03'`, [ts2]);
    ok('A worker sees the hours entered for them', ((await api('GET', '/api/me/crew-entries', null, w1t)).body || []).some((x) => x.id === e1 && x.workType === 'Footpath repairs' && x.enteredBy === 'Leading hand'));
    ok('A worker confirms their hours', (await api('POST', `/api/me/timesheet-entries/${e1}/crew-response`, { response: 'confirmed' }, w1t)).status < 300);
    ok('A worker cannot answer for someone else', (await api('POST', `/api/me/timesheet-entries/${e2}/crew-response`, { response: 'confirmed' }, w1t)).status === 404);
    ok('Disputing needs a note', (await api('POST', `/api/me/timesheet-entries/${e2}/crew-response`, { response: 'disputed' }, w2t)).status === 400);
    ok('A worker disputes their hours', (await api('POST', `/api/me/timesheet-entries/${e2}/crew-response`, { response: 'disputed', note: 'Left at 2pm for the dentist' }, w2t)).status < 300);
    r = await api('POST', `/api/time/timesheets/${ts2}/submit`, null, gloria);
    ok('A timesheet with a disputed crew entry cannot be submitted', r.status === 400 && /disputed/.test(msgOf(r)), msgOf(r));
    r = await api('GET', '/api/time/crew-entries?from=2026-11-01', null, lead);
    ok('The crew entries show each worker\'s answer', (r.body || []).some((ce) => ce.workDate === '2026-11-03' && ce.crew.some((w) => w.response === 'confirmed') && ce.crew.some((w) => w.response === 'disputed' && w.note)));

    section('2. Recalculating after a rule change (WF-F6)');
    await tdb.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min) VALUES ($1,'2026-11-05',600,1170,30)`, [ts1]);
    await tdb.query(`UPDATE property.timesheet SET status='approved' WHERE id = ANY($1::uuid[])`, [[ts1, ts2]]);
    await tdb.query(`UPDATE property.timesheet_entry SET worker_response=NULL WHERE timesheet_id=$1`, [ts2]);
    const run = (await api('POST', '/api/payroll/runs', { periodStart: '2026-11-02', periodEnd: '2026-11-08', payGroupId: grp }, gloria)).body;
    r = await api('POST', `/api/payroll/runs/${run.id}/approve`, {}, gloria);
    ok('The period is paid', r.status < 300, msgOf(r));
    const slip = ((await api('GET', `/api/payroll/runs/${run.id}`, null, gloria)).body.payslips || []).find((p) => p.employeeId === W1.id);
    const base = Number(slip.baseRate);
    r = await api('POST', '/api/payroll/recalculate', { from: '2026-11-01', to: '2026-11-30', payGroupId: grp }, gloria);
    ok('With the rules unchanged, nothing is owed', r.status === 200 && r.body.employees.length === 0, JSON.stringify(r.body).slice(0, 300));
    r = await api('POST', '/api/payroll/engine/rule-sets', { effectiveFrom: '2026-11-01', title: 'Afternoon penalty increase', changes: [{ code: 'afternoon_penalty', value: 0.25 }] }, gloria);
    ok('A new rule set backdated to the period is made', r.status === 200, msgOf(r));
    await api('POST', '/api/payroll/engine/rule-sets/2026-11-01/submit', { testEvidence: 'Afternoon shift scenario recalculated by hand at the new rate.' }, gloria);
    ok('…and approved by a second officer', (await api('POST', '/api/payroll/engine/rule-sets/2026-11-01/decide', { approve: true }, second)).status === 200);
    r = await api('POST', '/api/payroll/recalculate', { from: '2026-11-01', to: '2026-11-30', payGroupId: grp }, gloria);
    const owe = (r.body.employees || []).find((e) => e.employeeId === W1.id);
    ok('Recalculating finds what the afternoon shift is now owed', !!owe && near(owe.amount, 9 * base * 0.125) && owe.runs[0].reference === run.reference, JSON.stringify(r.body).slice(0, 300));
    ok('Only an approver holds the difference for payment', (await api('POST', '/api/payroll/recalculate/commit', { from: '2026-11-01', to: '2026-11-30', payGroupId: grp }, lead)).status === 403);
    r = await api('POST', '/api/payroll/recalculate/commit', { from: '2026-11-01', to: '2026-11-30', payGroupId: grp }, gloria);
    ok('The difference is held as an adjustment for the next run', r.status === 200 && ((await api('GET', '/api/payroll/adjustments?status=pending', null, gloria)).body || []).some((a) => a.employeeId === W1.id && near(a.amount, owe.amount)), msgOf(r));

    section('3. The workforce dashboard (WF-G1)');
    ok('A span is needed', (await api('GET', '/api/payroll/reports/workforce-dashboard', null, gloria)).status === 400);
    r = await api('GET', '/api/payroll/reports/workforce-dashboard?from=2026-11-01&to=2026-11-30', null, gloria);
    ok('Overtime, allowances, leave, timesheets on time and approval turnaround are shown by unit', r.status === 200 && r.body.totals.timesheets >= 2 && r.body.totals.leaveHours >= 7.6 && r.body.rows.every((x) => 'submittedOnTimePct' in x && 'approvalHours' in x), JSON.stringify(r.body.totals));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  WORKFORCE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
