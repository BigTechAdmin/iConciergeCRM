/* =============================================================================
 * LGERP People & Payroll self-test — Time & Attendance (award interpretation).
 * Builds a THROWAWAY database, starts the server against it, then exercises the
 * timesheet award engine (ordinary / overtime / weekend penalties), timesheet
 * entry upsert, submit-for-approval routing, and medical-certificate upload.
 * Tears everything down and prints a PASS/FAIL summary.
 *
 * Run:  node timetest.js   (needs DATABASE_URL, like the other suites)
 *
 * NB: Daniel Cross's seeded timesheet (week ending 2026-07-05) runs
 * Tue 2026-06-30 → Sun 2026-07-05 by the real 2026 calendar (the seed's Mon–Sat
 * comments are two days out). The award engine reads the true day-of-week of
 * each work_date, so 2026-07-04 is the Saturday (x1.5) and 2026-07-05 is the
 * Sunday (x2). Overtime is exercised by adding a weekday entry that pushes the
 * week past 38 ordinary hours.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_timetest';
const PORT = 4137;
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
    // Daniel Cross's seeded submitted timesheet, week ending 2026-07-05.
    const tsId = (await tdb.query(
      `SELECT t.id FROM property.timesheet t JOIN property.employee e ON e.id=t.employee_id
        WHERE e.employee_number='E0500' AND t.week_ending=DATE '2026-07-05'`)).rows[0].id;

    // ---------------------------------------------------------------------
    section('1. Timesheet list');
    let r = await api('GET', '/api/time/timesheets');
    ok('List ok', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    const dan = (r.body || []).find((t) => t.id === tsId);
    ok("Daniel Cross's timesheet is listed", dan?.employeeName === 'Daniel Cross', dan?.employeeName);
    ok('List reports its week total hours', Number(dan?.totalHours) > 40, `got ${dan?.totalHours}`);
    r = await api('GET', '/api/time/timesheets?scope=mine');
    ok('Scoped (mine) list ok', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('2. Timesheet detail + award interpretation');
    r = await api('GET', `/api/time/timesheets/${tsId}`);
    ok('Detail ok', r.status === 200, `status ${r.status}`);
    const sheet = r.body || {};
    ok('Employee name resolves', sheet.employeeName === 'Daniel Cross', sheet.employeeName);
    ok('Returns the 6 seeded entries', (sheet.entries || []).length === 6, `got ${sheet.entries?.length}`);
    const byDate = (d) => (sheet.entries || []).find((e) => e.workDate === d);

    // Saturday 2026-07-04 → x1.5 penalty (~7.1h)
    const sat = byDate('2026-07-04');
    ok('Saturday 2026-07-04 is a penalty', sat?.kind === 'penalty', JSON.stringify(sat));
    ok('Saturday penalty is x1.5', Number(sat?.multiplier) === 1.5, `got ${sat?.multiplier}`);
    ok('Saturday flag reads "Saturday overtime · 1.5→2x"', sat?.flag === 'Saturday overtime · 1.5→2x', sat?.flag);
    ok('Saturday hours ≈ 7.1', Math.abs(Number(sat?.hours) - 7.1) < 0.02, `got ${sat?.hours}`);

    // Sunday 2026-07-05 → x2 penalty (~6h)
    const sun = byDate('2026-07-05');
    ok('Sunday 2026-07-05 is a penalty', sun?.kind === 'penalty', JSON.stringify(sun));
    ok('Sunday penalty is x2', Number(sun?.multiplier) === 2.0, `got ${sun?.multiplier}`);
    ok('Sunday flag reads "Sunday overtime · x2"', sun?.flag === 'Sunday overtime · x2', sun?.flag);
    ok('Sunday hours ≈ 6', Math.abs(Number(sun?.hours) - 6) < 0.02, `got ${sun?.hours}`);

    // The long day 2026-07-03 (10.25h) — under 38h cumulative it is ordinary.
    const longDay = byDate('2026-07-03');
    ok('Long day 2026-07-03 has ~10.25h', Math.abs(Number(longDay?.hours) - 10.25) < 0.02, `got ${longDay?.hours}`);
    ok('Long day is ordinary before the week passes 38h', longDay?.kind === 'ordinary', longDay?.kind);

    // Weekly summary — weekend penalties total Saturday + Sunday.
    ok('summary.penaltyHours ≈ 13.1 (Sat 7.1 + Sun 6)', Math.abs(Number(sheet.summary?.penaltyHours) - 13.1) < 0.03, `got ${sheet.summary?.penaltyHours}`);
    ok('summary.ordinaryHours ≈ 32.96 (four weekdays, all ordinary)', Math.abs(Number(sheet.summary?.ordinaryHours) - 32.96) < 0.03, `got ${sheet.summary?.ordinaryHours}`);
    ok('No overtime yet (week under 38h ordinary)', Number(sheet.summary?.overtimeHours) === 0, `got ${sheet.summary?.overtimeHours}`);

    // ---------------------------------------------------------------------
    section('3. Add an entry → overtime kicks in past 38h');
    // Add Monday 2026-06-29, 8:00–16:30 less 30m break = 8.0h. Weekday ordinary
    // then totals 40.96h, so the long day 2026-07-03 tips into overtime.
    r = await api('POST', `/api/time/timesheets/${tsId}/entries`, { workDate: '2026-06-29', startMin: 480, endMin: 990, breakMin: 30 });
    ok('Create a new entry works', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    r = await api('GET', `/api/time/timesheets/${tsId}`);
    const sheet2 = r.body || {};
    ok('Now 7 entries', (sheet2.entries || []).length === 7, `got ${sheet2.entries?.length}`);
    const mon = (sheet2.entries || []).find((e) => e.workDate === '2026-06-29');
    ok('Added Monday is 8.0h', Math.abs(Number(mon?.hours) - 8) < 0.02, `got ${mon?.hours}`);
    ok('Added Monday day name is Monday', mon?.dayName === 'Monday', mon?.dayName);
    const long2 = (sheet2.entries || []).find((e) => e.workDate === '2026-07-03');
    ok('Long day now produces overtime (kind overtime)', long2?.kind === 'overtime', long2?.kind);
    ok('Overtime multiplier is x1.5 (first tier)', Number(long2?.multiplier) === 1.5, `got ${long2?.multiplier}`);
    ok('summary.overtimeHours ≈ 2.96', Math.abs(Number(sheet2.summary?.overtimeHours) - 2.96) < 0.03, `got ${sheet2.summary?.overtimeHours}`);
    ok('summary.ordinaryHours caps at 38', Math.abs(Number(sheet2.summary?.ordinaryHours) - 38) < 0.03, `got ${sheet2.summary?.ordinaryHours}`);

    // ---------------------------------------------------------------------
    section('4. Submit for approval → routes to the manager');
    r = await api('POST', `/api/time/timesheets/${tsId}/submit`);
    ok('Submit ok', (r.status === 200 || r.status === 201) && r.body?.status === 'submitted', `status ${r.status} ${JSON.stringify(r.body)}`);
    const dbRow = (await tdb.query(`SELECT status, submitted_at, approval_id FROM property.timesheet WHERE id=$1`, [tsId])).rows[0];
    ok('Status is submitted in the DB', dbRow.status === 'submitted', dbRow.status);
    ok('submitted_at is set', !!dbRow.submitted_at);
    ok('approval_id is stored', !!dbRow.approval_id, `got ${dbRow.approval_id}`);
    const appr = (await tdb.query(`SELECT kind, title, status, approver_position_id FROM property.approval_request WHERE id=$1`, [dbRow.approval_id])).rows[0];
    ok('Approval request is a timesheet', appr?.kind === 'timesheet', appr?.kind);
    ok('Approval title names the week ending', /Timesheet — week ending 2026-07-05/.test(appr?.title || ''), appr?.title);
    ok('Approval routed to a position (the manager)', !!appr?.approver_position_id, appr?.approver_position_id);
    // routes to Daniel's position (P0500)'s reports_to (P0020)
    const mgr = (await tdb.query(
      `SELECT (a.approver_position_id = pos.reports_to_id) AS matches
         FROM property.approval_request a
         JOIN property.timesheet t ON t.approval_id=a.id
         JOIN property.employee e ON e.id=t.employee_id
         JOIN property.position pos ON pos.id=e.position_id
        WHERE a.id=$1`, [dbRow.approval_id])).rows[0];
    ok('Routed to the employee\'s reports_to position', mgr?.matches === true);
    r = await api('POST', `/api/time/timesheets/${tsId}/submit`);
    ok('Re-submitting an already-submitted sheet fails', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('5. Attach a medical certificate');
    const b64 = Buffer.from('%PDF-1.4 medical certificate for Daniel Cross').toString('base64');
    r = await api('POST', `/api/time/timesheets/${tsId}/documents`, { filename: 'med-cert.pdf', contentType: 'application/pdf', dataBase64: b64, docType: 'medical_certificate' });
    ok('Upload certificate ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const docId = r.body?.id;
    r = await api('GET', `/api/time/timesheets/${tsId}`);
    ok('Detail now lists a document', (r.body?.documents || []).length === 1, `got ${r.body?.documents?.length}`);
    const doc = (r.body?.documents || [])[0];
    ok('Document is the uploaded certificate', doc?.id === docId && doc?.filename === 'med-cert.pdf', JSON.stringify(doc));
    ok('Document reports a stored file', doc?.hasFile === true);
    // download it back through the existing org documents endpoint
    const dl = await fetch(BASE + `/api/org/documents/${docId}`, { headers: H });
    const dlText = await dl.text();
    ok('Certificate downloads via /api/org/documents/:id', dl.status === 200 && dlText.includes('medical certificate'), `status ${dl.status}`);
    r = await api('POST', `/api/time/timesheets/${tsId}/documents`, { filename: 'bad.exe', contentType: 'application/x-msdownload', dataBase64: b64 });
    ok('Disallowed file type is rejected', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('5b. Create a new week and add/delete an entry');
    r = await api('POST', '/api/time/timesheets', { weekEnding: '2026-07-12' });
    ok('Create a new timesheet ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const newTs = r.body.id;
    r = await api('POST', `/api/time/timesheets/${newTs}/entries`, { workDate: '2026-07-08', startMin: 480, endMin: 960, breakMin: 30 });
    ok('Add an entry ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const entryId = r.body.id;
    r = await api('GET', `/api/time/timesheets/${newTs}`);
    ok('Entry appears with computed hours', (r.body?.entries || []).length === 1 && Math.abs(Number(r.body.entries[0].hours) - 7.5) < 0.02, JSON.stringify(r.body?.entries?.[0]));
    r = await api('DELETE', `/api/time/timesheets/${newTs}/entries/${entryId}`);
    ok('Delete an entry ok', r.status < 300, `status ${r.status}`);
    r = await api('GET', `/api/time/timesheets/${newTs}`);
    ok('Entry is gone after delete', (r.body?.entries || []).length === 0, `got ${r.body?.entries?.length}`);
    // mark a day "not in" with a comment
    r = await api('POST', `/api/time/timesheets/${newTs}/entries`, { workDate: '2026-07-09', isAbsent: true, note: 'Sick — medical certificate to follow' });
    ok('Mark a day away ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    r = await api('GET', `/api/time/timesheets/${newTs}`);
    const awayDay = (r.body?.entries || []).find((e) => e.workDate === '2026-07-09');
    ok('Away day recorded with 0 hours and its comment', awayDay?.isAbsent === true && Number(awayDay?.hours) === 0 && /Sick/.test(awayDay?.note || ''), JSON.stringify(awayDay));
    ok('Away day flag reads the reason', /Away/.test(awayDay?.flag || ''), awayDay?.flag);

    // ---------------------------------------------------------------------
    section('5c. Filling a timesheet from the previous week, a standard week and the roster (WF-C3, WF-C10)');
    await api('POST', `/api/time/timesheets/${newTs}/entries`, { workDate: '2026-07-06', startMin: 450, endMin: 960, breakMin: 30, workType: 'Office' });
    await api('POST', `/api/time/timesheets/${newTs}/entries`, { workDate: '2026-07-07', startMin: 450, endMin: 960, breakMin: 30, workType: 'Office' });
    const wk2 = (await api('POST', '/api/time/timesheets', { weekEnding: '2026-07-19' })).body.id;
    r = await api('POST', `/api/time/timesheets/${wk2}/prefill`, { from: 'previous' });
    ok('A timesheet is filled from the previous one, moved on a week, without the day away', r.status < 300 && r.body.added === 2 && r.body.days.join(',') === '2026-07-13,2026-07-14', JSON.stringify(r.body));
    r = await api('POST', `/api/time/timesheets/${wk2}/prefill`, { from: 'previous' });
    ok('…and filling it again leaves the days already entered alone', r.body.added === 0 && r.body.skipped.every((x) => x.why === 'already entered'));
    ok('Something to fill from is needed', (await api('POST', `/api/time/timesheets/${wk2}/prefill`, { from: 'guess' })).status === 400);
    r = await api('POST', `/api/time/timesheets/${newTs}/save-template`, {});
    ok('A timesheet\'s worked days are saved as the person\'s standard week', r.status < 300 && r.body.days === 2, JSON.stringify(r.body));
    const wk3 = (await api('POST', '/api/time/timesheets', { weekEnding: '2026-07-26' })).body.id;
    r = await api('POST', `/api/time/timesheets/${wk3}/prefill`, { from: 'template' });
    ok('A new week is filled from the standard week, Monday and Tuesday', r.status < 300 && r.body.days.join(',') === '2026-07-20,2026-07-21', JSON.stringify(r.body));
    const myEmp = (await tdb.query(`SELECT employee_id FROM property.timesheet WHERE id=$1`, [wk3])).rows[0].employee_id;
    await tdb.query(`INSERT INTO property.roster_shift (employee_id, work_date, start_min, end_min, break_min, role, status) VALUES ($1,'2026-07-24',360,840,30,'Depot','published'),($1,'2026-07-23',360,840,30,'Draft shift','draft')`, [myEmp]);
    r = await api('POST', `/api/time/timesheets/${wk3}/prefill`, { from: 'roster' });
    ok('…and from the published roster, so only exceptions are recorded; a draft shift is not used', r.status < 300 && r.body.days.join(',') === '2026-07-24', JSON.stringify(r.body));
    r = await api('GET', `/api/time/timesheets/${wk3}`);
    ok('The rostered day comes in with its hours and where it came from', (r.body?.entries || []).some((e) => e.workDate === '2026-07-24' && Math.abs(Number(e.hours) - 7.5) < 0.02 && /Rostered: Depot/.test(e.note || '')));

    // ---------------------------------------------------------------------
    section('5d. The checks the council sets (WF-B13)');
    r = await api('GET', '/api/time/checks');
    ok('The council\'s timesheet checks are listed with their figures', r.status === 200 && ['break_after_hours', 'max_daily_hours', 'min_rest_hours', 'overlap', 'cost_code_required', 'higher_duties_approved'].every((k) => (r.body || []).some((x) => x.code === k)));
    ok('A check is either a stop or a warning', (await api('PUT', '/api/time/checks/overlap', { severity: 'maybe' })).status === 400);
    const wk4 = (await api('POST', '/api/time/timesheets', { weekEnding: '2026-08-02' })).body.id;
    await api('POST', `/api/time/timesheets/${wk4}/entries`, { workDate: '2026-07-27', startMin: 360, endMin: 1200, breakMin: 0 });
    await api('POST', `/api/time/timesheets/${wk4}/entries`, { workDate: '2026-07-28', startMin: 300, endMin: 600, breakMin: 0 });
    await api('POST', `/api/time/timesheets/${wk4}/entries`, { workDate: '2026-07-28', startMin: 540, endMin: 720, breakMin: 0 });
    r = await api('GET', `/api/time/timesheets/${wk4}/checks`);
    const probs = [...(r.body?.blocks || []), ...(r.body?.warnings || [])].map((x) => x.code);
    ok('A long day with no break, too many hours, too little rest and overlapping lines are all found', ['break_after_hours', 'max_daily_hours', 'min_rest_hours', 'overlap'].every((k) => probs.includes(k)), JSON.stringify(r.body).slice(0, 400));
    r = await api('PUT', '/api/time/checks/overlap', { severity: 'block' });
    ok('The council makes overlapping lines a stop', r.status < 300);
    r = await api('POST', `/api/time/timesheets/${wk4}/submit`);
    ok('…and the timesheet cannot be submitted, saying why', r.status === 400 && /starts before the line ending/.test(r.body?.message || ''), JSON.stringify(r.body).slice(0, 300));
    const lines4 = (await api('GET', `/api/time/timesheets/${wk4}`)).body.entries.filter((e) => e.workDate === '2026-07-28');
    await api('DELETE', `/api/time/timesheets/${wk4}/entries/${lines4.find((e) => e.startMin === 540).id}`);
    r = await api('POST', `/api/time/timesheets/${wk4}/submit`);
    ok('Fixed, it is submitted, with the warnings that remain', r.status < 300 && (r.body?.warnings || []).some((x) => x.code === 'max_daily_hours'), JSON.stringify(r.body).slice(0, 300));
    await api('PUT', '/api/time/checks/overlap', { severity: 'warn' });

    // ---------------------------------------------------------------------
    section('5e. A docket or photo on the line it supports (WF-C9)');
    const l3 = ((await api('GET', `/api/time/timesheets/${wk3}`)).body.entries || []).find((e) => e.workDate === '2026-07-24');
    const pngB64 = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    r = await api('POST', `/api/time/timesheets/${wk3}/documents`, { filename: 'docket.png', contentType: 'image/png', dataBase64: pngB64, docType: 'docket', entryId: l3.id });
    ok('A docket is attached to the line it supports', r.status < 300 && r.body?.entryId === l3.id, JSON.stringify(r.body));
    ok('…the line shows it has a file', ((await api('GET', `/api/time/timesheets/${wk3}`)).body.entries || []).find((e) => e.id === l3.id)?.documentCount === 1);
    ok('…and the timesheet\'s files say which line each is for', ((await api('GET', `/api/time/timesheets/${wk3}`)).body.documents || []).some((d) => d.entryId === l3.id && d.docType === 'docket'));
    ok('A line from another timesheet is refused', (await api('POST', `/api/time/timesheets/${newTs}/documents`, { filename: 'x.png', contentType: 'image/png', dataBase64: pngB64, docType: 'photo', entryId: l3.id })).status === 400);
    ok('A file is one of the kinds a timesheet keeps', (await api('POST', `/api/time/timesheets/${wk3}/documents`, { filename: 'x.png', contentType: 'image/png', dataBase64: pngB64, docType: 'selfie' })).status === 400);

    // ---------------------------------------------------------------------
    section('5f. The request a line was for (WP12.14)');
    const srNo = (await tdb.query(`SELECT reference_number FROM property.service_request ORDER BY created_at LIMIT 1`)).rows[0]?.reference_number;
    const l3b = ((await api('GET', `/api/time/timesheets/${wk3}`)).body.entries || []).find((e) => e.workDate === '2026-07-24');
    r = await api('POST', `/api/time/timesheets/${wk3}/entries`, { id: l3b.id, workDate: '2026-07-24', startMin: l3b.startMin, endMin: l3b.endMin, breakMin: l3b.breakMin, note: l3b.note, requestNumber: srNo || 'CAR-12345' });
    const l3c = ((await api('GET', `/api/time/timesheets/${wk3}`)).body.entries || []).find((e) => e.id === l3b.id);
    ok('A line carries the request it was for, by number, linked to the service request where there is one', r.status < 300 && l3c?.requestNumber === (srNo || 'CAR-12345') && (!srNo || !!l3c?.serviceRequestId), JSON.stringify(l3c || {}).slice(0, 200));
    r = await api('POST', `/api/time/timesheets/${wk3}/entries`, { id: l3b.id, workDate: '2026-07-24', startMin: l3b.startMin, endMin: l3b.endMin, breakMin: l3b.breakMin, note: l3b.note });
    ok('…and editing the line without saying leaves the request number on it', ((await api('GET', `/api/time/timesheets/${wk3}`)).body.entries || []).find((e) => e.id === l3b.id)?.requestNumber === (srNo || 'CAR-12345'));

    // ---------------------------------------------------------------------
    section('6. Permission gating');
    const noAuth = await fetch(BASE + '/api/time/timesheets', { headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' } });
    ok('Timesheets require authentication', noAuth.status === 401, `status ${noAuth.status}`);

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  TIME & ATTENDANCE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Timesheets & award interpretation works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
