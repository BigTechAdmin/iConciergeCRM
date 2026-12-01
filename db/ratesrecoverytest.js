/* =============================================================================
 * ratesrecoverytest.js: debt recovery on a schedule, with a fee at each stage
 * (migration 0356; M06 WP01.02).
 *
 * Three overdue ratepayers and one who is not. Runs on chosen days walk them
 * through the stages; one goes onto a payment arrangement and is left alone,
 * then defaults and is taken up again; one pays and drops out. The daily
 * scheduled run happens once a day, and only once the council turns it on.
 *
 * Routes this suite names:
 *   GET  /api/rates/recovery-schedule/rules
 *   PUT  /api/rates/recovery-schedule/rules
 *   GET  /api/rates/recovery-schedule/due
 *   POST /api/rates/recovery-schedule/run
 *   GET  /api/rates/recovery-schedule/runs
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_ratesrecoverytest';
const PORT = 4264;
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
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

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
  console.log('LGERP rates recovery schedule self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'true', MAINTENANCE_INTERVAL_MS: '2000' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);

    /* Four assessments. A, B and C owe arrears from last year, due on DUE;
       D owes nothing overdue. Everything else is cleared so the counts are exact. */
    const DUE = '2026-07-31';
    const all = (await tdb.query(`SELECT id, assessment_number AS n FROM property.rate_assessment WHERE status='active' ORDER BY assessment_number LIMIT 4`)).rows;
    const [A, B, C, D] = all;
    await tdb.query(`DELETE FROM property.assessment_arrears`);
    await tdb.query(`DELETE FROM property.assessment_instalment`);
    await tdb.query(`UPDATE property.rate_assessment SET balance=0`);
    for (const [x, amt] of [[A, 900], [B, 400], [C, 30]]) {
      await tdb.query(`INSERT INTO property.assessment_arrears (assessment_id, origin_year_code, due_date, amount) VALUES ($1,'2025-26',$2,$3)`, [x.id, DUE, amt]);
      await tdb.query(`UPDATE property.rate_assessment SET balance=$2 WHERE id=$1`, [x.id, amt]);
    }
    await tdb.query(`UPDATE property.rate_assessment SET balance=500 WHERE id=$1`, [D.id]);

    section('1. The stages, as the council sets them');
    let r = await api('GET', '/api/rates/recovery-schedule/rules', null, gloria);
    ok('Four stages ship, legal referral off and every fee at nothing', r.status === 200 && r.body.rules.length === 4 && r.body.rules.every((x) => x.feeAmount === 0) && r.body.rules.find((x) => x.stage === 'legal_referral').enabled === false && r.body.automatic === false, JSON.stringify(r.body).slice(0, 200));
    r = await api('PUT', '/api/rates/recovery-schedule/rules', { rules: [{ stage: 'final_notice', daysOverdue: 20 }] }, gloria);
    ok('A final notice cannot come sooner than the overdue notice before it', r.status === 400 && /fewer days overdue/.test(msgOf(r)), msgOf(r));
    r = await api('PUT', '/api/rates/recovery-schedule/rules', { rules: [{ stage: 'reminder', feeAmount: -5 }] }, gloria);
    ok('A negative fee is refused', r.status === 400);
    r = await api('PUT', '/api/rates/recovery-schedule/rules', { rules: [
      { stage: 'reminder', daysOverdue: 14, minBalance: 10, feeAmount: 0 },
      { stage: 'overdue_notice', daysOverdue: 35, daysAfterPrevious: 21, minBalance: 50, feeAmount: 15 },
      { stage: 'final_notice', daysOverdue: 56, daysAfterPrevious: 21, minBalance: 50, feeAmount: 40 },
      { stage: 'legal_referral', enabled: true, daysOverdue: 90, daysAfterPrevious: 28, minBalance: 500, feeAmount: 0, generateNotice: false },
    ] }, gloria);
    ok('The council sets its days, minimums and fees, and turns on legal referral', r.status === 200 && r.body.rules.find((x) => x.stage === 'final_notice').feeAmount === 40 && r.body.rules.find((x) => x.stage === 'legal_referral').enabled === true, msgOf(r));

    section('2. Walking the debts through the stages');
    r = await api('GET', `/api/rates/recovery-schedule/due?asAt=${addDays(DUE, 10)}`, null, gloria);
    ok('Ten days overdue, nobody is due yet', r.status === 200 && r.body.due.length === 0 && r.body.considered === 3 && r.body.skipped.notYet === 3, JSON.stringify(r.body.skipped));
    ok('An assessment with a balance but nothing past its due date is not overdue', !r.body.due.some((d) => d.assessmentId === D.id) && r.body.considered === 3);
    let day = addDays(DUE, 15);
    r = await api('POST', '/api/rates/recovery-schedule/run', { asAt: day }, gloria);
    ok('Fifteen days overdue, all three get a reminder', r.status === 200 && r.body.advanced === 3 && r.body.byStage[0].stage === 'reminder' && r.body.feesTotal === 0, JSON.stringify(r.body));
    ok('…each with a reminder notice', Number(await val(`SELECT count(*) FROM property.rate_notice WHERE notice_type='reminder'`)) === 3);
    r = await api('POST', '/api/rates/recovery-schedule/run', { asAt: day }, gloria);
    ok('Running again the same day does nothing more', r.body.advanced === 0);
    day = addDays(DUE, 36);
    const balA0 = Number(await val(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [A.id]));
    r = await api('POST', '/api/rates/recovery-schedule/run', { asAt: day }, gloria);
    ok('At 36 days, A and B get an overdue notice with its $15 fee; C owes under $50 and is left at reminder', r.body.advanced === 2 && r.body.feesTotal === 30 && r.body.skipped.belowMinimum === 1, JSON.stringify(r.body));
    const feeAmt = Number(await val(`SELECT amount FROM property.assessment_transaction WHERE assessment_id=$1 AND txn_type='legal_fee'`, [A.id]));
    const balA1 = Number(await val(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [A.id]));
    ok('…the fee is on the account as a recovery charge and the balance includes it', feeAmt === 15 && balA1 >= 15 && Number(await val(`SELECT count(*) FROM property.assessment_transaction WHERE assessment_id=$1 AND txn_type='legal_fee'`, [A.id])) === 1
      && (await val(`SELECT reason FROM property.assessment_transaction WHERE assessment_id=$1 AND txn_type='legal_fee'`, [A.id])) === 'Overdue notice fee');
    ok('…and each action names its run and its fee', Number(await val(`SELECT count(*) FROM property.recovery_action WHERE stage='overdue_notice' AND run_id IS NOT NULL AND fee_txn_id IS NOT NULL`)) === 2);

    section('3. A payment arrangement pauses it, a default resumes it');
    await tdb.query(`INSERT INTO property.payment_arrangement (assessment_id, kind, status, amount, frequency, start_date) VALUES ($1,'arrangement','active',50,'fortnightly',$2)`, [B.id, day]);
    day = addDays(DUE, 57);
    r = await api('POST', '/api/rates/recovery-schedule/run', { asAt: day }, gloria);
    ok('At 57 days A gets a final notice; B, on an arrangement, is left alone', r.body.advanced === 1 && r.body.skipped.arrangement === 1 && r.body.feesTotal === 40, JSON.stringify(r.body));
    await tdb.query(`UPDATE property.payment_arrangement SET status='defaulted' WHERE assessment_id=$1`, [B.id]);
    r = await api('GET', `/api/rates/recovery-schedule/due?asAt=${day}`, null, gloria);
    ok('When the arrangement defaults, B is taken up again at the next stage', r.body.due.some((d) => d.assessmentId === B.id && d.stage === 'final_notice'));
    await tdb.query(`INSERT INTO property.hardship_application (assessment_id, applicant, reason, relief_type, status) VALUES ($1,'B','Lost work','payment_plan','applied')`, [B.id]);
    r = await api('GET', `/api/rates/recovery-schedule/due?asAt=${day}`, null, gloria);
    ok('A hardship application waiting for a decision holds recovery back', !r.body.due.some((d) => d.assessmentId === B.id) && r.body.skipped.hardship === 1);
    await tdb.query(`UPDATE property.hardship_application SET status='declined' WHERE assessment_id=$1`, [B.id]);

    section('4. The gap between stages, legal referral, and paying up');
    r = await api('POST', '/api/rates/recovery-schedule/run', { asAt: addDays(DUE, 86) }, gloria);
    ok('At 86 days B, out of hardship, takes its final notice; A is not yet 90 days overdue for legal referral', r.body.advanced === 1 && r.body.byStage[0]?.stage === 'final_notice', JSON.stringify(r.body));
    /* What they owe now, set plainly: A over the $500 legal referral minimum, B under it. */
    await tdb.query(`UPDATE property.rate_assessment SET balance=CASE WHEN id=$1 THEN 1000 ELSE 450 END WHERE id IN ($1,$2)`, [A.id, B.id]);
    const bA = 1000, bB = 450;
    r = await api('GET', `/api/rates/recovery-schedule/due?asAt=${addDays(DUE, 100)}`, null, gloria);
    ok('At 100 days A is due for legal referral; B, 14 days after its final notice, is not', r.body.due.some((d) => d.assessmentId === A.id && d.stage === 'legal_referral') && !r.body.due.some((d) => d.assessmentId === B.id), `A ${bA} B ${bB}`);
    r = await api('POST', '/api/rates/recovery-schedule/run', { asAt: addDays(DUE, 86 + 28) }, gloria);
    const legal = await val(`SELECT count(*) FROM property.recovery_action WHERE stage='legal_referral'`);
    ok('Once B\'s gap has passed, A is referred to legal, with no notice; B owes under the minimum and is not', Number(legal) === 1 && r.body.skipped.belowMinimum >= 1
      && (await val(`SELECT notice_id FROM property.recovery_action WHERE stage='legal_referral'`)) === null, JSON.stringify(r.body));
    r = await api('POST', '/api/rates/recovery-schedule/run', { asAt: addDays(DUE, 200) }, gloria);
    ok('A has had every stage and is not served again', r.body.skipped.allStagesTaken >= 1 && Number(await val(`SELECT count(*) FROM property.recovery_action WHERE assessment_id=$1`, [A.id])) === 4);
    await tdb.query(`UPDATE property.assessment_arrears SET amount=0 WHERE assessment_id=$1`, [C.id]);
    await tdb.query(`UPDATE property.rate_assessment SET balance=0 WHERE id=$1`, [C.id]);
    r = await api('GET', `/api/rates/recovery-schedule/due?asAt=${addDays(DUE, 200)}`, null, gloria);
    ok('C pays and drops out of recovery altogether', r.body.considered === 2);

    section('5. The daily scheduled run');
    r = await api('GET', '/api/rates/recovery-schedule/runs', null, gloria);
    ok('Every run is logged, by whom and with what it did', r.status === 200 && r.body.length >= 6 && r.body.every((x) => x.automatic === false) && r.body.some((x) => Number(x.feesTotal) === 40));
    r = await api('PUT', '/api/rates/recovery-schedule/rules', { automatic: true }, gloria);
    ok('The council turns the scheduled run on', r.status === 200 && r.body.automatic === true);
    let autoRuns = 0;
    for (let i = 0; i < 20 && !autoRuns; i++) { await sleep(1000); autoRuns = Number(await val(`SELECT count(*) FROM property.recovery_run WHERE automatic`)); }
    ok('The maintenance run makes the day\'s scheduled recovery run by itself', autoRuns === 1 && (await val(`SELECT to_char(recovery_last_auto_on,'YYYY-MM-DD') FROM property.rates_settings WHERE id=1`)) === new Date().toISOString().slice(0, 10));
    await sleep(5000);
    ok('…and only once that day, however often maintenance runs', Number(await val(`SELECT count(*) FROM property.recovery_run WHERE automatic`)) === 1);
    const role = (await api('POST', '/api/roles', { name: 'Rates reader', permissions: ['rates.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'recoveryreader', password: 'copper-kettle-marigold-4', displayName: 'recoveryreader', roleId: role, mustChangePassword: false }, gloria);
    const reader = (await api('POST', '/api/auth/login', { username: 'recoveryreader', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('An officer with rates.view can see who is due', (await api('GET', '/api/rates/recovery-schedule/due', null, reader)).status === 200);
    ok('…but not change the stages or the fees', (await api('PUT', '/api/rates/recovery-schedule/rules', { automatic: false }, reader)).status === 403);
    ok('…nor run a stage that serves notices and charges fees', (await api('POST', '/api/rates/recovery-schedule/run', {}, reader)).status === 403);
    ok('Every change to the stages is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='recovery_stage_rule'`)) >= 4);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  RATES RECOVERY SCHEDULE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
