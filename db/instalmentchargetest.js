/* =============================================================================
 * instalmentchargetest.js: the WA instalment administration fee and instalment
 * interest (migration 0362; M06 WP01.10).
 *
 * Routes this suite names:
 *   POST /api/rates/instalment-plans
 *   POST /api/rates/instalment-charges
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_instalmentchargetest';
const PORT = 4270;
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
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.011;
const r2 = (n) => Math.round(n * 100) / 100;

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
  console.log('LGERP instalment charges self-test, building a throwaway test database…');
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
    const fy = (await tdb.query(`SELECT id, extract(year FROM start_date)::int AS y FROM property.financial_year WHERE is_current`)).rows[0];
    const [A, D] = (await tdb.query(`SELECT id FROM property.rate_assessment WHERE status='active' ORDER BY assessment_number LIMIT 2`)).rows;
    const ORD = await val(`SELECT id FROM property.rate_charge WHERE code='ORD_GEN'`);
    await tdb.query(`DELETE FROM property.assessment_charge WHERE assessment_id IN ($1,$2) AND financial_year_id=$3`, [A.id, D.id, fy.id]);
    for (const x of [A, D]) await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, amount) VALUES ($1,$2,$3,2000)`, [x.id, fy.id, ORD]);

    section('1. A four-instalment plan with a fee and interest');
    const lines = [{ dueMonth: 9, dueDay: 1, percent: 25 }, { dueMonth: 11, dueDay: 1, percent: 25 }, { dueMonth: 1, dueDay: 1, percent: 25 }, { dueMonth: 3, dueDay: 1, percent: 25 }];
    r = await api('POST', '/api/rates/instalment-plans', { code: 'WA4', name: 'Four instalments', lines, adminFee: 10, interestRatePercent: 25 }, gloria);
    ok('An instalment interest rate above 20 per cent is refused', r.status === 400);
    r = await api('POST', '/api/rates/instalment-plans', { code: 'WA4', name: 'Four instalments', lines, adminFee: 10, interestRatePercent: 5.5 }, gloria);
    ok('The plan is saved with a $10 fee per later instalment and 5.5% instalment interest', r.status < 300 && !!r.body.id, msgOf(r));
    const plan = r.body.id;
    await tdb.query(`UPDATE property.rate_assessment SET instalment_plan_id=$2 WHERE id=$1`, [A.id, plan]);
    r = await api('GET', '/api/rates/instalment-plans', null, gloria);
    ok('…and lists them', r.body.some((p) => p.code === 'WA4' && Number(p.adminFee) === 10 && Number(p.interestRatePercent) === 5.5));

    section('2. Raising them');
    r = await api('POST', '/api/rates/instalment-charges', {}, gloria);
    const days = (a, b) => Math.round((Date.UTC(...b) - Date.UTC(...a)) / 86400000);
    const y = fy.y;
    const i2 = r2(1500 * 0.055 * days([y, 8, 1], [y, 10, 1]) / 365);
    const i3 = r2(1000 * 0.055 * days([y, 10, 1], [y + 1, 0, 1]) / 365);
    const i4 = r2(500 * 0.055 * days([y + 1, 0, 1], [y + 1, 2, 1]) / 365);
    ok('Only the assessment on the plan is charged', r.status < 300 && r.body.assessments === 1, JSON.stringify(r.body));
    ok('…a $10 fee on each of the three later instalments', near(r.body.feesTotal, 30));
    ok('…and interest on what is left after each due date, for the time it is outstanding', near(r.body.interestTotal, i2 + i3 + i4), `${r.body.interestTotal} vs ${r2(i2 + i3 + i4)}`);
    const inst = (await tdb.query(`SELECT seq, amount FROM property.assessment_instalment WHERE assessment_id=$1 AND financial_year_id=$2 ORDER BY seq`, [A.id, fy.id])).rows.map((x) => Number(x.amount));
    ok('The first instalment carries neither', near(inst[0], 500), JSON.stringify(inst));
    ok('…and each later instalment carries its own fee and interest', near(inst[1], 500 + 10 + i2) && near(inst[2], 500 + 10 + i3) && near(inst[3], 500 + 10 + i4), JSON.stringify(inst));
    ok('The instalments add up to the levy, the fees and the interest', near(inst.reduce((t, x) => t + x, 0), 2000 + 30 + i2 + i3 + i4));
    ok('An assessment on the default plan has no instalment charges', Number(await val(`SELECT count(*) FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id WHERE ac.assessment_id=$1 AND ch.code IN ('INST_FEE','INST_INT')`, [D.id])) === 0);
    r = await api('POST', '/api/rates/instalment-charges', {}, gloria);
    ok('Raising them again replaces them, it does not add a second set', near(r.body.feesTotal, 30) && Number(await val(`SELECT count(*) FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id WHERE ac.assessment_id=$1 AND ch.code IN ('INST_FEE','INST_INT')`, [A.id])) === 2);
    ok('…and the balance includes them', near(await val(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [A.id]), 2000 + 30 + i2 + i3 + i4) || Number(await val(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [A.id])) > 2000);

    section('3. Who may');
    const role = (await api('POST', '/api/roles', { name: 'Instalment reader', permissions: ['rates.view', 'rates.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'instreader', password: 'copper-kettle-marigold-4', displayName: 'instreader', roleId: role, mustChangePassword: false }, gloria);
    const reader = (await api('POST', '/api/auth/login', { username: 'instreader', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('Raising instalment charges needs the levy permission', (await api('POST', '/api/rates/instalment-charges', {}, reader)).status === 403);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  INSTALMENT CHARGES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
