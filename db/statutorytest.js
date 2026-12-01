/* =============================================================================
 * LGERP statutory worked-examples self-test.
 *
 * Independently VALIDATES the NSW rating calculations against worked examples
 * whose expected figures are computed BY HAND (see STATUTORY-WORKED-EXAMPLES.md
 * for the calculation and the Local Government Act reference behind each one).
 * It sets up a controlled rate (2.000 cents in the $, $580 minimum, $400 fixed
 * waste charge, 4.0% rate peg, NSW pensioner concession) on a throwaway
 * database, runs the levy, and checks every figure to the cent.
 *
 * This is a maths check, not a legal opinion — it does not replace a rating
 * professional's review of how the Act is interpreted, but it proves the
 * arithmetic the system performs matches the documented rules.
 *
 * Run it with Test.bat (recommended) or:  node statutorytest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_statutorytest';
const PORT = 4106;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.01) => Math.abs(n(a) - n(b)) <= eps;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

// current-year charge line helper
function line(asmt, chargeCode) {
  const y = (asmt?.years || []).find((x) => x.isCurrent) || {};
  return (y.lines || []).find((l) => l.chargeCode === chargeCode) || null;
}
function yearTotal(asmt) { return n(((asmt?.years || []).find((x) => x.isCurrent) || {}).total); }
function yearNet(asmt) { const y = (asmt?.years || []).find((x) => x.isCurrent) || {}; return { total: n(y.total), rebate: n(y.rebate), net: n(y.net) }; }

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP statutory worked-examples self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const pool = quietPool({ connectionString: testUrl.toString() });
  const one = async (q, p = []) => (await pool.query(q, p)).rows[0];
  const val = async (q, p = []) => Object.values(await one(q, p) || {})[0];

  try {
    // ---- build a controlled statutory scenario --------------------------------
    const c = await pool.connect();
    let cur, prior, oldest, pensionRebateId;
    try {
      await c.query(`SET session_replication_role = replica`);
      cur = (await c.query(`SELECT id, start_date FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      // fix the rate peg at exactly 4.0% for a clean capping example
      await c.query(`UPDATE property.financial_year SET rate_peg_percent=4.0, interest_rate_percent=10.5 WHERE id=$1`, [cur.id]);
      prior = (await c.query(`SELECT id FROM property.financial_year WHERE start_date < $1 ORDER BY start_date DESC LIMIT 1`, [cur.start_date])).rows[0];
      oldest = (await c.query(`SELECT id FROM property.financial_year ORDER BY start_date ASC LIMIT 1`)).rows[0];
      pensionRebateId = await val(`SELECT id FROM property.rate_rebate WHERE calc_basis='percentage' AND max_amount=250 LIMIT 1`);

      // category + two charges (ad-valorem ordinary + fixed waste)
      const catId = await val(`INSERT INTO property.rating_category (code, name) VALUES ('WE_CAT','Worked-Example Category') RETURNING id`);
      const ordId = await val(`INSERT INTO property.rate_charge (code, name, charge_kind, calc_method) VALUES ('WE_ORD','WE Ordinary','general','ad_valorem') RETURNING id`);
      const wasteId = await val(`INSERT INTO property.rate_charge (code, name, charge_kind, calc_method) VALUES ('WE_WASTE','WE Waste','waste','fixed') RETURNING id`);
      // config: ordinary 2.000c in the $, min $580, capped, rebate-eligible; waste $400 fixed, rebate-eligible
      await c.query(`INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, ad_valorem, rate_in_dollar, base_amount, minimum_amount, cap_eligible, rebate_eligible) VALUES ($1,$2,$3,true,0.002,0,580,true,true)`, [cur.id, catId, ordId]);
      await c.query(`INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, ad_valorem, fixed_amount, cap_eligible, rebate_eligible) VALUES ($1,$2,$3,false,400,false,true)`, [cur.id, catId, wasteId]);

      // assessments
      const mk = async (num, value, extra = {}) => {
        return await val(
          `INSERT INTO property.rate_assessment (assessment_number, rating_category_id, rateable_value, status, effective_date, balance, rateable, service_count, rebate_id, exemption_scope, exemption_section, postponement_value)
           VALUES ($1,$2,$3,'active',current_date,0,$4,1,$5,$6,$7,$8) RETURNING id`,
          [num, catId, value, extra.rateable !== false, extra.rebateId || null, extra.scope || null, extra.section || null, extra.postVal || null]);
      };
      const A1 = await mk('WE1', 350000);
      const A2 = await mk('WE2', 200000);
      const A3 = await mk('WE3', 350000, { rebateId: pensionRebateId });
      const A4 = await mk('WE4', 600000);
      const A5 = await mk('WE5', 350000, { rateable: false, scope: 'all', section: 's555' });
      const A6 = await mk('WE6', 350000, { rateable: false, scope: 'ordinary', section: 's556' });
      const A7 = await mk('WE7', 800000, { postVal: 300000 });
      const A8 = await mk('WE8', 350000);
      // WE4 prior-year ordinary charge of $1,000 (so this year is capped to 1000×1.04 = 1040)
      await c.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, rating_category_id, amount) VALUES ($1,$2,$3,$4,1000)`, [A4, prior.id, ordId, catId]);
      // WE8 arrears 6 years old (so Section 721 flags it)
      await c.query(`INSERT INTO property.assessment_arrears (assessment_id, origin_financial_year_id, origin_year_code, due_date, amount) VALUES ($1,$2,'2019/20', current_date - interval '6 years', 900)`, [A8, oldest.id]);

      global.__ids = { A1, A2, A3, A4, A5, A6, A7, A8 };
    } finally { await c.query(`SET session_replication_role = DEFAULT`).catch(() => {}); c.release(); }

    // ---- start API, sign in, run the levy -------------------------------------
    const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
    apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
    if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
    const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
    const lb = await lr.json(); if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token;
    const yid = cur.id;
    const levy = await api('POST', '/api/rates/levy-run', { financialYearId: yid });
    if (levy.status >= 300) { console.error('Levy failed:', levy.body); }

    const get = async (id) => (await api('GET', `/api/rates/assessments/${id}`)).body;
    const { A1, A2, A3, A4, A5, A6, A7, A8 } = global.__ids;

    section('WE-1  Ad valorem rate, above the minimum (LG Act s.548, s.499)');
    // 350,000 × 0.002 = 700.00  (> $580 minimum) ; waste $400 ; total $1,100
    let a = await get(A1);
    ok('Ordinary rate = value × rate-in-$ = $700.00', near(line(a, 'WE_ORD')?.amount, 700), `${line(a, 'WE_ORD')?.amount}`);
    ok('Minimum NOT applied (charge exceeds it)', line(a, 'WE_ORD')?.minimumApplied === false);
    ok('Fixed waste charge = $400.00', near(line(a, 'WE_WASTE')?.amount, 400));
    ok('Year total = $1,100.00', near(yearTotal(a), 1100));

    section('WE-2  Minimum rate applies (LG Act s.548)');
    // 200,000 × 0.002 = 400.00 → below $580 → minimum $580.00 ; total $980
    a = await get(A2);
    ok('Ordinary rate lifted to the $580.00 minimum', near(line(a, 'WE_ORD')?.amount, 580));
    ok('Minimum flag set', line(a, 'WE_ORD')?.minimumApplied === true);
    ok('Year total = $980.00', near(yearTotal(a), 980));

    section('WE-3  Pensioner concession — 50%, $250 cap, 55% government (LG Act s.575; State grant)');
    // eligible = 700 + 400 = 1,100 ; 50% = 550 → capped at $250 ; gov 55% = 137.50 ; council 112.50 ; net 850
    a = await get(A3);
    const t3 = yearNet(a);
    ok('Rebate capped at $250.00', near(t3.rebate, 250), `${t3.rebate}`);
    ok('Net payable = $850.00 (1,100 − 250)', near(t3.net, 850));
    const claim = (await api('GET', `/api/rates/subsidy-claim?yearId=${yid}`)).body;
    const cl = (claim.lines || []).find((l) => l.assessmentNumber === 'WE3');
    ok('Government share = $137.50 (55% of $250)', near(cl?.government, 137.5), `${cl?.government}`);
    ok('Council share = $112.50 (45% of $250)', near(cl?.councilPortion, 112.5), `${cl?.councilPortion}`);

    section('WE-4  Rate-peg capping at 4.0% (LG Act s.506–508; IPART determination)');
    // prior ordinary $1,000 → cap = 1,000 × 1.04 = $1,040.00 ; uncapped 600,000 × 0.002 = $1,200
    a = await get(A4);
    const ord4 = line(a, 'WE_ORD');
    ok('Ordinary rate capped to $1,040.00', near(ord4?.amount, 1040), `${ord4?.amount}`);
    ok('Capped flag set', ord4?.capped === true);
    ok('Uncapped amount recorded as $1,200.00', near(ord4?.uncappedAmount, 1200), `${ord4?.uncappedAmount}`);

    section('WE-5  Full exemption — non-rateable land (LG Act s.555)');
    a = await get(A5);
    ok('No rates levied on s.555 exempt land ($0)', near(yearTotal(a), 0), `${yearTotal(a)}`);

    section('WE-6  Exempt from the ordinary rate only (LG Act s.556)');
    // ordinary $0 ; waste still $400
    a = await get(A6);
    ok('Ordinary rate not levied ($0)', line(a, 'WE_ORD') == null || near(line(a, 'WE_ORD')?.amount, 0));
    ok('Waste charge still levied ($400.00)', near(line(a, 'WE_WASTE')?.amount, 400));
    ok('Year total = $400.00', near(yearTotal(a), 400));

    section('WE-7  Postponed rates — payable + postponed = full (LG Act s.585–590)');
    // full ordinary 800,000 × 0.002 = 1,600 ; payable on 300,000 = 600 ; postponed = 1,000
    a = await get(A7);
    const ord7 = line(a, 'WE_ORD');
    ok('Payable ordinary rate = $600.00 (on the attributable value)', near(ord7?.amount, 600), `${ord7?.amount}`);
    ok('Postponed amount = $1,000.00', near(a?.postponedTotal, 1000), `${a?.postponedTotal}`);
    ok('Payable + postponed = full charge ($1,600.00)', near(n(ord7?.amount) + n(a?.postponedTotal), 1600));

    section('WE-8  Overdue rates > 5 years — Section 721 certificate register (LG Act s.721)');
    const s721 = (await api('GET', '/api/rates/section721?years=5')).body || [];
    const w8 = s721.find((x) => x.assessmentNumber === 'WE8');
    ok('Assessment with 6-year-old arrears is flagged', !!w8);
    ok('Outstanding arrears reported as $900.00', near(w8?.arrearsOutstanding, 900), `${w8?.arrearsOutstanding}`);

    section('Reference check — the configured concession matches the documented rule');
    const reb = await one(`SELECT percent, max_amount, government_share_percent FROM property.rate_rebate WHERE id=$1`, [pensionRebateId]);
    ok('Concession is 50% capped at $250, 55% government-funded', near(reb.percent, 50) && near(reb.max_amount, 250) && near(reb.government_share_percent, 55));
  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  } finally {
    await pool.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  STATUTORY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The statutory calculations match the worked examples.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Statutory self-test could not run:', e.message); process.exit(2); });
