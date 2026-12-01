/* =============================================================================
 * interestbytypetest.js: penalty interest whose treatment differs by charge
 * type (migration 0363; M06 WP01.11).
 *
 * Routes this suite names:
 *   POST /api/rates/charges
 *   POST /api/rates/settings
 *   GET  /api/rates/settings
 *   POST /api/rates/interest-run
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_interestbytypetest';
const PORT = 4271;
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
  console.log('LGERP interest by charge type self-test, building a throwaway test database…');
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
    const fy = (await tdb.query(`SELECT id, to_char(start_date,'YYYY-MM-DD') AS s FROM property.financial_year WHERE is_current`)).rows[0];
    await tdb.query(`UPDATE property.financial_year SET interest_rate_percent=10 WHERE id=$1`, [fy.id]);
    /* One overdue assessment, nothing else overdue: rates $1,000, ESL $300 and waste $400, no instalments, a year outstanding. */
    await tdb.query(`UPDATE property.rate_assessment SET balance=0`);
    const A = (await tdb.query(`SELECT id FROM property.rate_assessment WHERE status='active' ORDER BY assessment_number LIMIT 1`)).rows[0];
    const ch = async (code) => val(`SELECT id FROM property.rate_charge WHERE code=$1`, [code]);
    const ORD = await ch('ORD_GEN'), DWM = await ch('DWM');
    const ESL = await val(`INSERT INTO property.rate_charge (code, name, charge_kind, calc_method) VALUES ('ESL-T','Emergency Services Levy','esl','fixed') RETURNING id`);
    await tdb.query(`DELETE FROM property.assessment_charge WHERE assessment_id=$1`, [A.id]);
    await tdb.query(`DELETE FROM property.assessment_instalment WHERE assessment_id=$1`, [A.id]);
    await tdb.query(`DELETE FROM property.assessment_arrears WHERE assessment_id=$1`, [A.id]);
    await tdb.query(`DELETE FROM property.assessment_transaction WHERE assessment_id=$1`, [A.id]);
    for (const [c, amt] of [[ORD, 1000], [ESL, 300], [DWM, 400]]) await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, amount) VALUES ($1,$2,$3,$4)`, [A.id, fy.id, c, amt]);
    const from = fy.s;
    const asAt = new Date(Date.parse(from) + 365 * 86400000).toISOString().slice(0, 10);
    await tdb.query(`UPDATE property.rate_assessment SET balance=1700, interest_accrued_to=$2 WHERE id=$1`, [A.id, from]);
    const preview = async () => { const x = await api('POST', '/api/rates/interest-run', { asAt, preview: true }, gloria); return x.body?.details?.find((d) => d.assessmentId === A.id)?.interest; };

    section('1. As shipped, every charge at the year\'s rate');
    ok('A year on $1,700 at 10 per cent is $170, as it always was', near(await preview(), 170), String(await preview()));

    section('2. Waste exempt, the ESL at its own rate');
    r = await api('POST', '/api/rates/charges', { id: DWM, code: 'DWM', name: 'Domestic waste', chargeKind: 'waste', calcMethod: 'fixed', interestExempt: true }, gloria);
    ok('The waste charge is made exempt from penalty interest', r.status < 300 && (await val(`SELECT interest_exempt FROM property.rate_charge WHERE id=$1`, [DWM])) === true, msgOf(r));
    r = await api('POST', '/api/rates/charges', { id: ESL, code: 'ESL-T', name: 'Emergency Services Levy', chargeKind: 'esl', calcMethod: 'fixed', interestRatePercent: 40 }, gloria);
    ok('A charge\'s own rate above 30 per cent is refused', r.status === 400);
    await api('POST', '/api/rates/charges', { id: ESL, code: 'ESL-T', name: 'Emergency Services Levy', chargeKind: 'esl', calcMethod: 'fixed', interestRatePercent: 5 }, gloria);
    ok('The ESL at 5 per cent, the waste at nothing and the rates at 10: $100 + $15 + $0', near(await preview(), 115), String(await preview()));

    section('3. Legal fees and interest on interest');
    await tdb.query(`INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, reason, effective_date) VALUES ($1,$2,'legal_fee',200,'Final notice fee',$3), ($1,$2,'interest',50,'Earlier interest',$3)`, [A.id, fy.id, from]);
    await tdb.query(`UPDATE property.rate_assessment SET balance=1950 WHERE id=$1`, [A.id]);
    ok('With legal fees and interest charged interest, they add $25', near(await preview(), 140), String(await preview()));
    r = await api('POST', '/api/rates/settings', { interestMethod: 'daily', interestMinBalance: 1, interestGraceDays: 0, defaultInterestRate: 10, interestOnLegalFees: false, interestOnInterest: false }, gloria);
    ok('The council turns off interest on legal fees and on interest', r.status < 300 && (await api('GET', '/api/rates/settings', null, gloria)).body.interestOnLegalFees === false);
    ok('…and they then attract none', near(await preview(), 115), String(await preview()));

    section('4. Posting');
    r = await api('POST', '/api/rates/interest-run', { asAt }, gloria);
    ok('The run posts what the preview showed', r.status < 300 && near(await val(`SELECT amount FROM property.assessment_transaction WHERE assessment_id=$1 AND txn_type='interest' AND reason LIKE 'Overdue interest%'`, [A.id]), 115), msgOf(r));
    r = await api('POST', '/api/rates/interest-run', { asAt }, gloria);
    ok('…once for the date', Number(await val(`SELECT count(*) FROM property.assessment_transaction WHERE assessment_id=$1 AND reason LIKE 'Overdue interest%'`, [A.id])) === 1);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  INTEREST BY CHARGE TYPE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
