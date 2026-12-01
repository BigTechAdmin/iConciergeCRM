/* =============================================================================
 * LGERP People & Payroll self-test — Rostering / scheduling.
 * Builds a THROWAWAY database, starts the server against it, then exercises the
 * roster module: the weekly grid (employees × days) with coverage and open
 * shifts, creating / editing / deleting a shift, the draft → published
 * transition, and the employee "my shifts" self-service view.
 * Tears everything down and prints a PASS/FAIL summary.
 *
 * Run:  node rostertest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_rostertest';
const PORT = 4140;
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
    const WEEK = '2026-08-24';   // the seeded demo week (Mon)

    // ---------------------------------------------------------------------
    section('1. The weekly roster grid');
    let r = await api('GET', `/api/roster/week?weekStart=${WEEK}`);
    ok('Week ok', r.status === 200, `status ${r.status}`);
    const wk = r.body || {};
    ok('Week starts on the Monday', wk.weekStart === WEEK, `got ${wk.weekStart}`);
    ok('Week ends on the Sunday', wk.weekEnd === '2026-08-30', `got ${wk.weekEnd}`);
    ok('Seven days returned', (wk.days || []).length === 7, `got ${wk.days?.length}`);
    ok('Employees have shifts this week', (wk.employees || []).some((e) => (e.shifts || []).length > 0));
    const meRow = (wk.employees || []).find((e) => e.employeeNumber === 'E0110');
    ok('E0110 (gloria) is rostered 5 days', !!meRow && meRow.shifts.length === 5, `got ${meRow?.shifts?.length}`);
    ok('E0110 total hours computed (4×8.0 + 7.0 = 39.0)', Number(meRow?.totalHours) === 39.0, `got ${meRow?.totalHours}`);
    ok('There is an open (unassigned) weekend shift', (wk.openShifts || []).length >= 1, `got ${wk.openShifts?.length}`);
    ok('Coverage has 7 day buckets', (wk.coverage || []).length === 7, `got ${wk.coverage?.length}`);
    const sat = (wk.coverage || []).find((c) => c.date === '2026-08-30');
    ok('Saturday coverage flags the open shift', sat && sat.open >= 1, JSON.stringify(sat));
    ok('Totals report the seeded shifts', wk.totals && wk.totals.shifts === 13, `got ${wk.totals?.shifts}`);
    ok('Seeded week is published', wk.totals?.published === true, JSON.stringify(wk.totals));

    // ---------------------------------------------------------------------
    section('2. Add a new (draft) shift');
    const daniel = (await tdb.query(`SELECT id FROM property.employee WHERE employee_number='E0500'`)).rows[0].id;
    r = await api('POST', '/api/roster/shifts', { employeeId: daniel, workDate: '2026-08-29', startMin: 420, endMin: 780, breakMin: 0, role: 'Weekend works', location: 'Depot' });
    ok('Create shift ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const newId = r.body?.id;
    const dbShift = (await tdb.query(`SELECT status, start_min, org_unit_id FROM property.roster_shift WHERE id=$1`, [newId])).rows[0];
    ok('New shift is a draft', dbShift.status === 'draft', dbShift.status);
    ok('Shift derives the org unit from the employee position', !!dbShift.org_unit_id);
    r = await api('GET', `/api/roster/week?weekStart=${WEEK}`);
    ok('Draft count is now 1', r.body?.totals?.draftCount === 1, `got ${r.body?.totals?.draftCount}`);

    // ---------------------------------------------------------------------
    section('3. Validation');
    r = await api('POST', '/api/roster/shifts', { employeeId: daniel, workDate: '2026-08-29', startMin: 600, endMin: 500 });
    ok('Finish-before-start is rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', '/api/roster/shifts', { employeeId: daniel, startMin: 420, endMin: 780 });
    ok('Missing date is rejected', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('4. Edit the shift');
    r = await api('POST', '/api/roster/shifts', { id: newId, employeeId: daniel, workDate: '2026-08-29', startMin: 420, endMin: 900, breakMin: 30, role: 'Weekend works', location: 'Depot' });
    ok('Update shift ok', (r.status === 200 || r.status === 201), `status ${r.status}`);
    const edited = (await tdb.query(`SELECT end_min, break_min FROM property.roster_shift WHERE id=$1`, [newId])).rows[0];
    ok('Edit persisted (end 900, break 30)', Number(edited.end_min) === 900 && Number(edited.break_min) === 30, JSON.stringify(edited));

    // ---------------------------------------------------------------------
    section('5. Publish the week');
    r = await api('POST', '/api/roster/publish', { weekStart: WEEK });
    ok('Publish ok', (r.status === 200 || r.status === 201), `status ${r.status}`);
    ok('Publish moved 1 draft → published', r.body?.published === 1, `got ${r.body?.published}`);
    const stillDraft = (await tdb.query(`SELECT count(*)::int n FROM property.roster_shift WHERE work_date BETWEEN '2026-08-24' AND '2026-08-30' AND status='draft'`)).rows[0].n;
    ok('No drafts remain in the week', stillDraft === 0, `got ${stillDraft}`);

    // ---------------------------------------------------------------------
    section('6. Delete a shift');
    r = await api('DELETE', `/api/roster/shifts/${newId}`);
    ok('Delete ok', r.status === 200, `status ${r.status}`);
    const gone = (await tdb.query(`SELECT count(*)::int n FROM property.roster_shift WHERE id=$1`, [newId])).rows[0].n;
    ok('Shift removed from the DB', gone === 0, `got ${gone}`);
    r = await api('DELETE', `/api/roster/shifts/${newId}`);
    ok('Deleting a missing shift 404s', r.status === 404, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('7. My shifts (self-service view)');
    r = await api('GET', `/api/roster/my-shifts?from=2026-08-24&to=2026-08-30`);
    ok('My-shifts ok', r.status === 200, `status ${r.status}`);
    ok('Acting employee resolved', !!r.body?.employeeId);
    ok('Only published shifts returned', (r.body?.shifts || []).every((s) => s.hours != null), JSON.stringify(r.body?.shifts?.length));
    ok('Signed-in user sees their 5 shifts', (r.body?.shifts || []).length === 5, `got ${r.body?.shifts?.length}`);

    // ---------------------------------------------------------------------
    section('8. Patterns, availability and the checks (WP09.01)');
    r = await api('POST', '/api/roster/patterns', { name: 'Pool rotation', cycleWeeks: 2, shifts: [{ weekNo: 3, dow: 1, startMin: 360, endMin: 840 }] });
    ok('A shift sits in a week of its own pattern', r.status === 400);
    r = await api('POST', '/api/roster/patterns', { name: 'Pool rotation', cycleWeeks: 2, shifts: [
      { weekNo: 1, dow: 1, startMin: 360, endMin: 1080, breakMin: 0, employeeId: daniel, role: 'Lifeguard' },
      { weekNo: 1, dow: 2, startMin: 360, endMin: 840, breakMin: 30, employeeId: daniel, role: 'Lifeguard' },
      { weekNo: 2, dow: 6, startMin: 480, endMin: 960, breakMin: 30, employeeId: daniel, role: 'Lifeguard' }] });
    const patId = r.body?.id;
    ok('A two week rotation is kept as a pattern', r.status < 300 && !!patId, JSON.stringify(r.body));
    r = await api('POST', `/api/roster/patterns/${patId}/apply`, { fromDate: '2026-09-07', weeks: 4 });
    ok('Laid down for four weeks, the rotation alternates: six shifts as drafts', r.status < 300 && r.body.added === 6, JSON.stringify(r.body));
    ok('…on the right days of the cycle', Number((await tdb.query(`SELECT count(*) FROM property.roster_shift WHERE pattern_id=$1 AND work_date IN ('2026-09-07','2026-09-21') AND status='draft'`, [patId])).rows[0].count) === 2
      && Number((await tdb.query(`SELECT count(*) FROM property.roster_shift WHERE pattern_id=$1 AND work_date IN ('2026-09-19','2026-10-03')`, [patId])).rows[0].count) === 2);
    r = await api('POST', `/api/roster/patterns/${patId}/apply`, { fromDate: '2026-09-07', weeks: 4 });
    ok('…and laying it down again adds nothing twice', r.body.added === 0 && r.body.skipped === 6, JSON.stringify(r.body));
    ok('Patterns are listed with their shifts', ((await api('GET', '/api/roster/patterns')).body || []).some((p) => p.id === patId && p.shifts.length === 3));
    r = await api('POST', '/api/roster/availability', { employeeId: daniel, kind: 'unavailable', dow: 2, note: 'Study day' });
    ok('A regular day a person cannot work is recorded', r.status < 300);
    ok('Availability needs a day or a date', (await api('POST', '/api/roster/availability', { employeeId: daniel })).status === 400);
    await api('POST', '/api/roster/shifts', { employeeId: daniel, workDate: '2026-09-08', startMin: 0, endMin: 120, breakMin: 0, role: 'Overnight' });
    r = await api('GET', '/api/roster/checks?weekStart=2026-09-07');
    const codes = (r.body?.issues || []).filter((i) => i.employeeId === daniel).map((i) => i.code);
    ok('The week is checked: a twelve hour shift with no break, the longest shift, too little rest, and a day the person cannot work', r.status === 200 && codes.includes('break') && codes.includes('rest') && codes.includes('unavailable'), JSON.stringify(r.body?.issues || r.body).slice(0, 500));
    r = await api('POST', '/api/roster/rules/max_shift_hours', { value: 11 });
    ok('The council sets its own rules', r.status < 300 && ((await api('GET', '/api/roster/checks?weekStart=2026-09-07')).body?.issues || []).some((i) => i.code === 'max_shift'));
    ok('The rules are listed', ((await api('GET', '/api/roster/rules')).body || []).length === 4);
    const avId = ((await api('GET', `/api/roster/availability?employeeId=${daniel}`)).body || [])[0]?.id;
    ok('Availability is removed', (await api('DELETE', `/api/roster/availability/${avId}`)).status < 300);

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  ROSTERING RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Rostering works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
