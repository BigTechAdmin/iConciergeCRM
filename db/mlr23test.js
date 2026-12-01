/* =============================================================================
 * LGERP build 23: works scheduling and the field map, in Job Costing.
 *
 *   1. Crews: set up with a leader and members (jobs.config).
 *   2. Scheduling: a visit on an open job, for an officer, a crew or both; the
 *      refusals (a closed job, a cost activity, nobody, the past, a bad time);
 *      the board, the open work with nothing scheduled, and the warning when an
 *      officer is booked twice; moving, reassigning and cancelling.
 *   3. Where: a visit placed from its own point, or the job's asset, request
 *      or property; the day map.
 *   4. My Jobs: an officer sees their own visits and their crew's, carried over
 *      when unfinished, and nobody else's; moves each through the day; time on
 *      site adds up across a pause; completion writes a field-record note;
 *      someone else's visit is refused; a supervisor can move any.
 *   5. The menu, permissions, security, the stamp and the wording.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr23-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr23test';
const PORT = 4430;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const API = path.join(ROOT, 'apps', 'api', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 23 self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false' }, stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    async function staffWith(username, perms) {
      const role = (await one(`INSERT INTO platform.app_role (code, name, permissions) VALUES ($1::text,$1::text,$2) ON CONFLICT (code) DO UPDATE SET permissions=EXCLUDED.permissions RETURNING id`, ['role_' + username, perms])).id;
      await tdb.query(`INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
                       VALUES ($1::text, $1::text || '@council.example', initcap($1::text), crypt('Test-pass-2026!', gen_salt('bf', 8)), $2, true, false)
                       ON CONFLICT (username) DO UPDATE SET role_id=EXCLUDED.role_id`, [username, role]);
      return { token: await login(username, 'Test-pass-2026!'), id: (await one(`SELECT id FROM platform.app_user WHERE username=$1`, [username])).id };
    }
    const field1 = await staffWith('fieldone', ['jobs.view']);
    const field2 = await staffWith('fieldtwo', ['jobs.view']);
    const field3 = await staffWith('fieldthree', ['jobs.view']);
    const nojobs = await staffWith('nojobsofficer', ['rates.view']);
    ok('Three field officers with only jobs.view, and an officer with no Job Costing at all, sign in', !!field1.token && !!field2.token && !!field3.token && !!nojobs.token);

    // Work to schedule: two open jobs, one with an asset that has a location.
    const jobs = (await tdb.query(`SELECT id, job_number FROM property.job WHERE status='open' AND level IN ('job','work_order') ORDER BY job_number LIMIT 2`)).rows;
    let [jobA, jobB] = jobs;
    if (!jobB) {
      const tmpl = await one(`SELECT * FROM property.job WHERE level IN ('job','work_order') ORDER BY job_number LIMIT 1`);
      ok('The sample data has a job to copy', !!tmpl);
    }
    ok('The sample data has two open jobs', !!jobA && !!jobB);
    const asset = await one(`SELECT id FROM property.asset ORDER BY asset_number LIMIT 1`);
    await tdb.query(`UPDATE property.asset SET latitude=-33.880000, longitude=151.210000 WHERE id=$1`, [asset.id]);
    await tdb.query(`UPDATE property.job SET asset_id=$2 WHERE id=$1`, [jobA.id, asset.id]);
    await tdb.query(`UPDATE property.job SET asset_id=NULL, property_id=NULL, service_request_id=NULL WHERE id=$1`, [jobB.id]);
    const closed = await one(`SELECT id FROM property.job WHERE status IN ('complete','cancelled') LIMIT 1`)
      || await one(`UPDATE property.job SET status='complete' WHERE id=(SELECT id FROM property.job WHERE status='open' AND id NOT IN ($1,$2) LIMIT 1) RETURNING id`, [jobA.id, jobB.id]);
    const activity = await one(`SELECT id FROM property.job WHERE level='activity' AND status='open' LIMIT 1`);

    /* ===================================================================== */
    section('1. Crews');
    const crewSave = await P('/api/jobs/schedule/crews', { name: 'Roads North', leaderUserId: field2.id, memberIds: [field3.id] });
    const crew = (crewSave.body || []).find((c) => c.name === 'Roads North');
    ok('A crew is set up with a leader and a member, and the leader is a member too', crewSave.status < 300 && !!crew && crew.members.length === 2 && crew.members.some((m) => m.id === field2.id), msgOf(crewSave));
    ok('A crew without a name is refused', (await P('/api/jobs/schedule/crews', { name: ' ' })).status === 400);
    ok('A field officer cannot set up crews (jobs.config)', (await P('/api/jobs/schedule/crews', { name: 'Rogue crew' }, field1.token)).status === 403);
    ok('Officers and crews are listed for the scheduler', (await G('/api/jobs/schedule/users')).body.some((u) => u.id === field1.id) && (await G('/api/jobs/schedule/crews')).body.length >= 1);

    /* ===================================================================== */
    section('2. Scheduling, the board and the clash warning');
    const today = plusDays(0), tomorrow = plusDays(1);
    const unsched0 = (await G('/api/jobs/schedule/unscheduled')).body;
    ok('Both open jobs are in the open work with nothing scheduled', [jobA.id, jobB.id].every((id) => unsched0.some((j) => j.id === id)));
    ok('A visit needs someone to go', msgOf(await P('/api/jobs/schedule/visits', { jobId: jobA.id, scheduledDate: today })).includes('officer, the crew'));
    ok('A visit is not scheduled in the past', (await P('/api/jobs/schedule/visits', { jobId: jobA.id, assignedUserId: field1.id, scheduledDate: plusDays(-1) })).status === 400);
    ok('A start time has to be a time', (await P('/api/jobs/schedule/visits', { jobId: jobA.id, assignedUserId: field1.id, scheduledDate: today, startTime: '25:00' })).status === 400);
    ok('A finished job is not scheduled', !closed || (await P('/api/jobs/schedule/visits', { jobId: closed.id, assignedUserId: field1.id, scheduledDate: today })).status === 400);
    ok('A cost activity is not scheduled; its job is', !activity || msgOf(await P('/api/jobs/schedule/visits', { jobId: activity.id, assignedUserId: field1.id, scheduledDate: today })).includes('cost activities'));
    ok('A field officer cannot schedule (jobs.edit)', (await P('/api/jobs/schedule/visits', { jobId: jobA.id, assignedUserId: field1.id, scheduledDate: today }, field1.token)).status === 403);
    const v1 = await P('/api/jobs/schedule/visits', { jobId: jobA.id, assignedUserId: field1.id, scheduledDate: today, startTime: '08:00', durationMinutes: 90, priority: 'high', instructions: 'Cone off the lane first.' });
    ok('A visit is scheduled for an officer, numbered, with no clash', v1.status < 300 && /^V\d+/.test(v1.body?.visitNumber || '') && v1.body.status === 'scheduled' && v1.body.clashes.length === 0, msgOf(v1));
    ok('…placed from the job\'s asset', v1.body?.pointFrom === 'asset' && Math.abs(v1.body.lat + 33.88) < 1e-6 && Math.abs(v1.body.lng - 151.21) < 1e-6);
    const v2 = await P('/api/jobs/schedule/visits', { jobId: jobB.id, assignedUserId: field1.id, scheduledDate: today, startTime: '09:00', durationMinutes: 30 });
    ok('A second visit overlapping the first is scheduled, with the clash named', v2.status < 300 && v2.body.clashes.length === 1 && v2.body.clashes[0].visits.includes(v1.body.visitNumber), msgOf(v2));
    const board = (await G(`/api/jobs/schedule/board?from=${today}&to=${plusDays(6)}`)).body;
    ok('The board shows both visits and the clash', board.visits.length >= 2 && board.clashes.some((c) => c.assignedTo === 'Fieldone'));
    ok('The board refuses an end before its start', (await G(`/api/jobs/schedule/board?from=${tomorrow}&to=${today}`)).status === 400);
    ok('Scheduled jobs leave the open work list', !(await G('/api/jobs/schedule/unscheduled')).body.some((j) => j.id === jobA.id || j.id === jobB.id));
    const mv = await P(`/api/jobs/schedule/visits/${v2.body.id}`, { startTime: '10:00' });
    ok('Moving the second visit to 10:00 clears the clash', mv.status < 300 && mv.body.startTime === '10:00' && mv.body.clashes.length === 0 && (await G(`/api/jobs/schedule/board?from=${today}&to=${today}`)).body.clashes.length === 0, msgOf(mv));
    ok('…and it has no location yet (the job has none)', mv.body.lat == null && mv.body.pointFrom == null);
    const pt = await P(`/api/jobs/schedule/visits/${v2.body.id}`, { latitude: -33.9, longitude: 151.25 });
    ok('A point set on the visit places it', pt.status < 300 && pt.body.pointFrom === 'visit' && pt.body.lat === -33.9, msgOf(pt));
    ok('Half a point is refused', (await P(`/api/jobs/schedule/visits/${v2.body.id}`, { latitude: -33.9, longitude: '' })).status === 400);
    const vCrew = await P('/api/jobs/schedule/visits', { jobId: jobB.id, crewId: crew.id, scheduledDate: tomorrow, startTime: '07:30', durationMinutes: 240 });
    ok('A visit is scheduled for a crew alone', vCrew.status < 300 && vCrew.body.crewName === 'Roads North' && vCrew.body.assignedUserId == null, msgOf(vCrew));
    const vCancel = await P('/api/jobs/schedule/visits', { jobId: jobB.id, assignedUserId: field1.id, scheduledDate: tomorrow });
    ok('A cancel needs a reason', (await P(`/api/jobs/schedule/visits/${vCancel.body.id}/cancel`, {})).status === 400);
    const cx = await P(`/api/jobs/schedule/visits/${vCancel.body.id}/cancel`, { note: 'Rain, rebooked.' });
    ok('…and with one the visit is cancelled and leaves the board', cx.body?.status === 'cancelled' && !(await G(`/api/jobs/schedule/board?from=${tomorrow}&to=${tomorrow}`)).body.visits.some((v) => v.id === vCancel.body.id));
    ok('A cancelled visit is not cancelled twice', (await P(`/api/jobs/schedule/visits/${vCancel.body.id}/cancel`, { note: 'again' })).status === 400);

    /* ===================================================================== */
    section('3. The day map');
    const dm = (await G(`/api/jobs/schedule/day-map?date=${today}`)).body;
    ok('The day map has today\'s visits with their points', dm.visits.length === 2 && dm.located === 2 && dm.visits.every((v) => typeof v.lat === 'number'));

    /* ===================================================================== */
    section('4. My Jobs, through the day');
    const my1 = (await G(`/api/jobs/schedule/my?date=${today}`, field1.token)).body;
    ok('The officer sees their own two visits for today, in time order', my1.visits.length === 2 && my1.visits[0].startTime === '08:00' && my1.visits[1].startTime === '10:00');
    ok('…not the crew\'s visit they are not on', !(await G(`/api/jobs/schedule/my?date=${tomorrow}`, field1.token)).body.visits.some((v) => v.id === vCrew.body.id));
    ok('A crew member sees the crew\'s visit', (await G(`/api/jobs/schedule/my?date=${tomorrow}`, field3.token)).body.visits.some((v) => v.id === vCrew.body.id));
    ok('An officer with no Job Costing cannot open My Jobs', (await G(`/api/jobs/schedule/my?date=${today}`, nojobs.token)).status === 403);
    const S = (id, b, t) => P(`/api/jobs/schedule/visits/${id}/status`, b, t);
    ok('Someone else\'s visit is refused', (await S(v1.body.id, { action: 'en_route' }, field2.token)).status === 403);
    ok('A visit cannot be completed before arriving', (await S(v1.body.id, { action: 'complete', note: 'x' }, field1.token)).status === 400);
    ok('An unknown action is refused', (await S(v1.body.id, { action: 'teleport' }, field1.token)).status === 400);
    ok('On the way', (await S(v1.body.id, { action: 'en_route' }, field1.token)).body?.status === 'en_route');
    const arr = await S(v1.body.id, { action: 'arrive' }, field1.token);
    ok('Arrived: on site', arr.body?.status === 'on_site' && !!arr.body.arrivedAt);
    // twenty minutes on site, then a pause
    await tdb.query(`UPDATE property.job_visit SET arrived_at = now() - interval '20 minutes' WHERE id=$1`, [v1.body.id]);
    const pz = await S(v1.body.id, { action: 'pause' }, field1.token);
    ok('Paused, with twenty minutes on site counted', pz.body?.status === 'paused' && pz.body.minutesOnSite === 20, String(pz.body?.minutesOnSite));
    await S(v1.body.id, { action: 'arrive' }, field1.token);
    await tdb.query(`UPDATE property.job_visit SET arrived_at = now() - interval '15 minutes' WHERE id=$1`, [v1.body.id]);
    const before = Number((await one(`SELECT count(*) n FROM property.job_field_record WHERE job_id=$1 AND kind='note'`, [jobA.id])).n);
    const done = await S(v1.body.id, { action: 'complete', note: 'Pothole filled and rolled.', latitude: -33.8801, longitude: 151.2101 }, field1.token);
    ok('Completed, with time on site added up across the pause', done.body?.status === 'completed' && done.body.minutesOnSite === 35 && done.body.outcomeNote === 'Pothole filled and rolled.', String(done.body?.minutesOnSite));
    const rec = await one(`SELECT caption, latitude, recorded_by FROM property.job_field_record WHERE job_id=$1 AND kind='note' ORDER BY taken_at DESC LIMIT 1`, [jobA.id]);
    ok('…and the note is on the job\'s field records, by the officer, where it was written', Number((await one(`SELECT count(*) n FROM property.job_field_record WHERE job_id=$1 AND kind='note'`, [jobA.id])).n) === before + 1 && rec.caption.includes('completed: Pothole filled') && rec.recorded_by === field1.id && Number(rec.latitude) === -33.8801);
    ok('A completed visit is not moved again', (await S(v1.body.id, { action: 'arrive' }, field1.token)).status === 400 && (await P(`/api/jobs/schedule/visits/${v1.body.id}`, { startTime: '11:00' })).status === 400);
    ok('Could not do it needs the reason', (await S(v2.body.id, { action: 'unable' }, field1.token)).status === 400);
    // the second visit is left unfinished; tomorrow it is carried over
    const carried = (await G(`/api/jobs/schedule/my?date=${tomorrow}`, field1.token)).body.visits;
    ok('An unfinished visit is carried over to the next day, marked so; a finished one is not', carried.some((v) => v.id === v2.body.id && v.carriedOver) && !carried.some((v) => v.id === v1.body.id));
    ok('A crew member moves the crew\'s visit', (await S(vCrew.body.id, { action: 'en_route' }, field3.token)).body?.status === 'en_route');
    ok('The crew leader moves it too', (await S(vCrew.body.id, { action: 'arrive' }, field2.token)).body?.status === 'on_site');
    const un = await S(vCrew.body.id, { action: 'unable', note: 'Gas main marked, needs the gas company first.' }, field2.token);
    ok('Could not be done, with the reason, on the field records', un.body?.status === 'unable' && (await one(`SELECT 1 x FROM property.job_field_record WHERE job_id=$1 AND caption LIKE '%could not be done: Gas main%'`, [jobB.id])) != null);
    ok('A supervisor moves anyone\'s visit', (await S(v2.body.id, { action: 'arrive' })).body?.status === 'on_site');
    ok('The visit and its status are audited with who did it', Number((await one(`SELECT count(*) n FROM audit.audit_log WHERE entity_table='job_visit' AND record_id=$1 AND changed_by=$2`, [v1.body.id, field1.id])).n) >= 4);

    /* ===================================================================== */
    section('5. The menu, permissions, security, the stamp and the wording');
    const ctl = read(path.join(API, 'works-schedule', 'works-schedule.controller.ts'));
    ok('It lives in Job Costing: the jobs permission module', /@Controller\('api\/jobs\/schedule'\)\n@PermModule\('jobs'\)/.test(ctl));
    ok('Crews need jobs.config; moving a visit through the day needs only jobs.view', /@RequirePermission\('jobs\.config'\) @Post\('crews'\)/.test(ctl) && /@RequirePermission\('jobs\.view'\) @Post\('visits\/:id\/status'\)/.test(ctl));
    const jw = read(path.join(WEB, 'JobCostingWorkspace.tsx'));
    ok('No new menu heading: two tabs of Job Costing', /key: 'scheduling', label: 'Works Scheduling'/.test(jw) && /key: 'myjobs', label: 'My Jobs'/.test(jw));
    const menuRows = JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json')));
    ok('…and the menu record knows them', ['jobs:scheduling', 'jobs:myjobs'].every((k) => menuRows.some((r) => r.key === k && ['Job Costing', 'Field Work'].includes(r.section))));
    const ws = read(path.join(WEB, 'WorksScheduling.tsx'));
    ok('The map falls back to a plain plan when the internet map cannot be reached', /ensureLeaflet\(\)/.test(ws) && /\.catch\(\(\) => \{ if \(!cancelled\) setFailed\(true\); \}\)/.test(ws) && /function PlainPlan/.test(ws));
    const erasure = read(path.join(API, 'privacy', 'erasure.plan.ts'));
    ok('The erasure plan classifies the new tables', ['job_visit', 'work_crew', 'work_crew_member'].every((t2) => erasure.includes(`'property.${t2}': {`)));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-23', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('build crm-2026-11-23'));
    const words = [ws, read(path.join(API, 'works-schedule', 'works-schedule.service.ts')), ctl, read(path.join(__dirname, 'migrations', '0488_works_scheduling_23.sql')), wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
