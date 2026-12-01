/* =============================================================================
 * LGERP People & Payroll self-test — Salary reviews.
 * Builds a THROWAWAY database, starts the server against it, then exercises the
 * salary review module: the round list with budget usage, the round detail with
 * lines joined to employees, inline line edits that move the budget, and the
 * submit-for-approval transition (including that it can only happen once).
 * Tears everything down and prints a PASS/FAIL summary.
 *
 * Run:  node salarytest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_saltest';
const PORT = 4135;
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
    section('1. Salary review rounds');
    let r = await api('GET', '/api/salary/rounds');
    ok('Rounds list ok', r.status === 200 && Array.isArray(r.body), `status ${r.status}`);
    const round = (r.body || []).find((x) => x.name === 'FY27 Finance salary review');
    ok('FY27 Finance salary review present', !!round);
    ok('Round has 3 lines', round?.lineCount === 3, `got ${round?.lineCount}`);
    ok('Budget used is 5800 (3200+2600+0)', Number(round?.budgetUsed) === 5800, `got ${round?.budgetUsed}`);
    ok('Budget pool is 84000', Number(round?.budgetPool) === 84000, `got ${round?.budgetPool}`);
    const roundId = round?.id;

    // ---------------------------------------------------------------------
    section('2. Round detail with lines');
    r = await api('GET', `/api/salary/rounds/${roundId}`);
    ok('Round detail ok', r.status === 200, `status ${r.status}`);
    const detail = r.body || {};
    ok('Detail returns 3 lines', (detail.lines || []).length === 3, `got ${detail.lines?.length}`);
    ok('Every line has an employee name', (detail.lines || []).every((l) => !!l.employeeName), JSON.stringify((detail.lines || []).map((l) => l.employeeName)));
    ok('Detail budgetUsed is 5800', Number(detail.budgetUsed) === 5800, `got ${detail.budgetUsed}`);
    ok('Detail remaining is 78200', Number(detail.remaining) === 78200, `got ${detail.remaining}`);
    const award = (detail.lines || []).find((l) => l.reason === 'award_step');
    ok('An award-step line has increase 3200', Number(award?.increase) === 3200, `got ${award?.increase}`);

    // ---------------------------------------------------------------------
    section('3. Editing a line moves the budget');
    r = await api('POST', `/api/salary/rounds/${roundId}/lines/${award.id}`, { increase: 4000 });
    ok('Update line ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    r = await api('GET', `/api/salary/rounds/${roundId}`);
    const updated = (r.body.lines || []).find((l) => l.id === award.id);
    ok('Line increase persisted as 4000', Number(updated?.increase) === 4000, `got ${updated?.increase}`);
    ok('Budget used moved to 6600 (4000+2600+0)', Number(r.body.budgetUsed) === 6600, `got ${r.body.budgetUsed}`);
    const dbLine = (await tdb.query(`SELECT increase FROM property.salary_line WHERE id=$1`, [award.id])).rows[0];
    ok('Line increase stored in the DB', Number(dbLine.increase) === 4000, `got ${dbLine.increase}`);

    // ---------------------------------------------------------------------
    section('4. Submit the round for approval');
    r = await api('POST', `/api/salary/rounds/${roundId}/submit`);
    ok('Submit ok', (r.status === 200 || r.status === 201), `status ${r.status}`);
    const dbRound = (await tdb.query(`SELECT status FROM property.salary_round WHERE id=$1`, [roundId])).rows[0];
    ok('Round recorded as submitted in the DB', dbRound.status === 'submitted', dbRound.status);
    r = await api('POST', `/api/salary/rounds/${roundId}/submit`);
    ok('Submitting a non-draft round is rejected', r.status === 400, `status ${r.status}`);

    // ---------------------------------------------------------------------
    section('5. Create a new round — seeds a line per active employee');
    const activeCount = (await tdb.query(`SELECT count(*)::int n FROM property.employee WHERE status='active' AND position_id IS NOT NULL`)).rows[0].n;
    r = await api('POST', '/api/salary/rounds', { name: 'FY28 salary review', effectiveOn: '2027-07-01', budgetPool: 200000 });
    ok('Create round ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const newRound = r.body.id;
    r = await api('GET', `/api/salary/rounds/${newRound}`);
    ok('New round seeds a line per active placed employee', (r.body?.lines || []).length === activeCount, `${r.body?.lines?.length} vs ${activeCount}`);
    ok('Seeded lines carry a current salary', (r.body?.lines || []).some((l) => Number(l.currentSalary) > 0));
    r = await api('POST', '/api/salary/rounds', {});
    ok('Round without a name is rejected', r.status === 400, `status ${r.status}`);

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  SALARY REVIEWS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Salary reviews works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
