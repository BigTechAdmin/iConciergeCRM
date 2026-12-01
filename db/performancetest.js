/* =============================================================================
 * LGERP People & Payroll self-test — Performance reviews.
 * Builds a THROWAWAY database, starts the server against it, then exercises the
 * performance-review module: the review list, review detail (goals +
 * capabilities), editing the manager comment, adding a goal, and the employee
 * sign-off that advances a review to 'signed'. Tears everything down and prints
 * a PASS/FAIL summary.
 *
 * Run:  node performancetest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_perftest';
const PORT = 4134;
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
    section('1. Reviews list');
    let r = await api('GET', '/api/performance/reviews');
    ok('Reviews list ok', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    const mai = (r.body || []).find((x) => x.employeeName === 'Mai Kaur');
    ok("Mai Kaur's review is listed", !!mai, JSON.stringify((r.body || []).map((x) => x.employeeName)));
    ok('Review status is manager', mai?.status === 'manager', mai?.status);
    ok('Overall rating is 4.1', Number(mai?.overallRating) === 4.1, `got ${mai?.overallRating}`);
    const reviewId = mai?.id;

    // ---------------------------------------------------------------------
    section('2. Review detail — goals + capabilities');
    r = await api('GET', `/api/performance/reviews/${reviewId}`);
    ok('Review detail ok', r.status === 200, `status ${r.status}`);
    const rev = r.body || {};
    ok('Employee name resolves', rev.employeeName === 'Mai Kaur', rev.employeeName);
    ok('Reviewer title resolves', !!rev.reviewerTitle, rev.reviewerTitle);
    ok('Has 3 goals', (rev.goals || []).length === 3, `got ${rev.goals?.length}`);
    ok('Has 4 capabilities', (rev.capabilities || []).length === 4, `got ${rev.capabilities?.length}`);
    ok('Goals are ordered', (rev.goals || []).map((g) => g.sortOrder).join(',') === '1,2,3', (rev.goals || []).map((g) => g.sortOrder).join(','));

    // ---------------------------------------------------------------------
    section('3. Editing the manager comment persists');
    const note = 'Reviewed at mid-year check-in — strong half.';
    r = await api('POST', `/api/performance/reviews/${reviewId}`, { managerComment: note });
    ok('Save review ok', r.status === 200 || r.status === 201, `status ${r.status}`);
    r = await api('GET', `/api/performance/reviews/${reviewId}`);
    ok('Manager comment persisted', r.body?.managerComment === note, r.body?.managerComment);

    // ---------------------------------------------------------------------
    section('4. Adding a goal increases the goal count');
    r = await api('POST', `/api/performance/reviews/${reviewId}/goals`, { title: 'Mentor a graduate', detail: 'Support the new AP trainee', progress: 10 });
    ok('Add goal ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    r = await api('GET', `/api/performance/reviews/${reviewId}`);
    ok('Now 4 goals', (r.body?.goals || []).length === 4, `got ${r.body?.goals?.length}`);

    // ---------------------------------------------------------------------
    section('5. Employee sign-off advances the review to signed');
    r = await api('POST', `/api/performance/reviews/${reviewId}/sign`, { who: 'employee' });
    ok('Sign ok', r.status === 200 || r.status === 201, `status ${r.status}`);
    r = await api('GET', `/api/performance/reviews/${reviewId}`);
    ok('Status is now signed', r.body?.status === 'signed', r.body?.status);
    const signed = (await tdb.query(`SELECT status, employee_signed_at FROM property.perf_review WHERE id=$1`, [reviewId])).rows[0];
    ok('DB records status signed', signed.status === 'signed', signed.status);
    ok('DB records employee_signed_at', !!signed.employee_signed_at, String(signed.employee_signed_at));

    // ---------------------------------------------------------------------
    section('5b. Create a cycle and a new review');
    r = await api('POST', '/api/performance/cycles', { name: 'FY28 annual review', kind: 'annual' });
    ok('Create cycle ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const cycleId = r.body.id;
    const someEmp = (await tdb.query(`SELECT id FROM property.employee WHERE status='active' AND position_id IS NOT NULL ORDER BY employee_number LIMIT 1`)).rows[0].id;
    r = await api('POST', '/api/performance/reviews', { employeeId: someEmp, cycleId });
    ok('Create review ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const newReview = r.body.id;
    r = await api('GET', `/api/performance/reviews/${newReview}`);
    ok('New review seeds capabilities', (r.body?.capabilities || []).length >= 3, `got ${r.body?.capabilities?.length}`);
    ok('New review is draft', r.body?.status === 'draft', r.body?.status);
    r = await api('POST', '/api/performance/reviews', { employeeId: someEmp, cycleId });
    ok('Duplicate review in a cycle is rejected', r.status === 400, `status ${r.status}`);
    const capId = (await api('GET', `/api/performance/reviews/${newReview}`)).body.capabilities[0].id;
    r = await api('POST', `/api/performance/reviews/${newReview}/capabilities`, { id: capId, rating: 4 });
    ok('Rate a capability ok', r.status === 200 || r.status === 201, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('6. Permission gating');
    const noAuth = await fetch(BASE + '/api/performance/reviews', { headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' } });
    ok('Reviews require authentication', noAuth.status === 401, `status ${noAuth.status}`);

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  PERFORMANCE REVIEWS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Performance reviews works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
