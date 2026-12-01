/* =============================================================================
 * esltest.js: the WA Emergency Services Levy, its concession, the levy report
 * and the quarterly remittance to DFES (migration 0359; M06 WP01.07, WP01.19,
 * WP01.25).
 *
 * Four properties: a GRV home held at the category maximum, a GRV home lifted
 * to the minimum, a UV farm in the mining class, and one with no category.
 * The levy raises the ESL on each as DFES's figures say; the pensioner's
 * concession comes off it; the report and the remittance add up.
 *
 * Routes this suite names:
 *   GET  /api/rates/esl/categories
 *   PUT  /api/rates/esl/categories
 *   POST /api/rates/esl/assign
 *   GET  /api/rates/esl/levy-report
 *   GET  /api/rates/esl/remittances
 *   POST /api/rates/esl/remittances
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_esltest';
const PORT = 4267;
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
  console.log('LGERP Emergency Services Levy self-test, building a throwaway test database…');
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

    /* Next year, configured: residential rated on GRV, farmland on UV, and the ESL charge on both. */
    const cy = await val(`SELECT id FROM property.financial_year WHERE is_current`);
    const ny = await val(`INSERT INTO property.financial_year (code, label, start_date, end_date, is_current) VALUES ('2027/28','2027-28','2027-07-01','2028-06-30',false) RETURNING id`);
    await tdb.query(`UPDATE property.rate_charge SET is_active=true WHERE code='ESL'`);
    await tdb.query(`INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, ad_valorem, rate_in_dollar, minimum_amount, value_basis, rebate_eligible)
                     SELECT $1, rating_category_id, rate_charge_id, ad_valorem, rate_in_dollar, minimum_amount,
                            CASE WHEN c.code='FARMLAND' THEN 'uv' ELSE 'grv' END, true
                       FROM property.rate_config rc JOIN property.rating_category c ON c.id=rc.rating_category_id
                      WHERE rc.financial_year_id=$2 AND rc.rating_zone_id IS NULL AND rc.rate_charge_id=(SELECT id FROM property.rate_charge WHERE code='ORD_GEN')
                        AND c.code IN ('RESIDENTIAL','FARMLAND')`, [ny, cy]);
    await tdb.query(`INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, ad_valorem)
                     SELECT $1, id, (SELECT id FROM property.rate_charge WHERE code='ESL'), false FROM property.rating_category WHERE code IN ('RESIDENTIAL','FARMLAND')`, [ny]);
    const asm = (await tdb.query(`SELECT ra.id, ra.assessment_number AS n, ra.property_id AS p, c.code AS cat FROM property.rate_assessment ra JOIN property.rating_category c ON c.id=ra.rating_category_id
                                  WHERE ra.status='active' AND c.code IN ('RESIDENTIAL','FARMLAND') ORDER BY c.code DESC, ra.assessment_number`)).rows;
    const [A, B] = asm.filter((x) => x.cat === 'RESIDENTIAL'); const F = asm.find((x) => x.cat === 'FARMLAND');
    await tdb.query(`UPDATE property.rate_assessment SET rating_zone_id=NULL, rateable=true WHERE id IN ($1,$2,$3)`, [A.id, B.id, F.id]);
    for (const [x, grv, uv] of [[A, 30000, 400000], [B, 4000, 200000], [F, 0, 650000]]) {
      await tdb.query(`UPDATE property.valuation SET is_current=false WHERE property_id=$1`, [x.p]);
      await tdb.query(`INSERT INTO property.valuation (property_id, valuation_type, land_value, annual_value, effective_date, is_current) VALUES ($1,'WA',$2,$3,'2027-07-01',true)`, [x.p, uv, grv]);
    }

    section('1. The categories, as DFES publishes them');
    r = await api('PUT', '/api/rates/esl/categories', { financialYearId: ny, code: '1', name: 'Category 1 (Perth metropolitan)', grvRate: 0.0146, grvMinimum: 120, grvMaximum: 420 }, gloria);
    ok('Category 1 is set: a rate on GRV between a minimum and a maximum', r.status === 200 && r.body.categories.length === 1, msgOf(r));
    r = await api('PUT', '/api/rates/esl/categories', { financialYearId: ny, code: '3', name: 'Category 3', grvRate: 0.01, grvMinimum: 90, grvMaximum: 300, uvFixed: 90, uvMiningFixed: 360 }, gloria);
    ok('Category 3 is set, with fixed UV charges for rural and mining land', r.status === 200 && r.body.categories.length === 2);
    r = await api('PUT', '/api/rates/esl/categories', { financialYearId: ny, code: '4', grvMinimum: 300, grvMaximum: 100 }, gloria);
    ok('A maximum below the minimum is refused', r.status === 400);
    r = await api('POST', '/api/rates/esl/assign', { items: [{ assessmentNumber: A.n, category: '1' }, { assessmentNumber: B.n, category: '1' }, { assessmentNumber: F.n, category: '3', uvClass: 'mining' }, { assessmentNumber: 'NOPE', category: '1' }] }, gloria);
    ok('Assessments are put in their categories by number, and an unknown number is named', r.status === 200 && r.body.updated === 3 && r.body.unknown[0] === 'NOPE');
    r = await api('GET', `/api/rates/esl/categories?yearId=${ny}`, null, gloria);
    ok('The list says how many properties each category holds, and how many have none', r.body.categories.find((c) => c.code === '1').assessments === 2 && r.body.withoutCategory >= 1);

    section('2. The levy raises it');
    for (const x of [A, B, F]) {
      r = await api('POST', `/api/rates/assessments/${x.id}/raise`, { financialYearId: ny }, gloria);
      ok(`${x.n} is levied`, r.status < 300, msgOf(r));
    }
    const eslOf = async (x) => (await tdb.query(`SELECT ac.amount, ac.minimum_applied, ac.value_used, ac.calc_detail FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id
                                                  WHERE ac.assessment_id=$1 AND ac.financial_year_id=$2 AND ch.code='ESL'`, [x.id, ny])).rows[0];
    let e = await eslOf(A);
    ok('A home worth $30,000 a year in rent pays the category maximum of $420, not 1.46 per cent of it', e && near(e.amount, 420) && near(e.value_used, 30000) && e.calc_detail.basis === 'grv', JSON.stringify(e));
    e = await eslOf(B);
    ok('A home worth $4,000 a year is lifted to the $120 minimum, and says so', e && near(e.amount, 120) && e.minimum_applied === true);
    e = await eslOf(F);
    ok('A farm rated on UV in the mining class pays the fixed mining charge', e && near(e.amount, 360) && e.calc_detail.basis === 'uv' && e.calc_detail.uvClass === 'mining', JSON.stringify(e));
    await tdb.query(`UPDATE property.rate_assessment SET esl_uv_class='rural' WHERE id=$1`, [F.id]);
    await tdb.query(`DELETE FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2`, [F.id, ny]);
    await api('POST', `/api/rates/assessments/${F.id}/raise`, { financialYearId: ny }, gloria);
    ok('…and the rural charge once it is in the rural class', near((await eslOf(F)).amount, 90));
    const ord = Number(await val(`SELECT ac.amount FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id WHERE ac.assessment_id=$1 AND ac.financial_year_id=$2 AND ch.code='ORD_GEN'`, [F.id, ny]));
    ok('The farm\'s ordinary rate is on its UV, the land value', ord >= 650000 * 0.00142 - 0.01, String(ord));

    section('3. The concession, the report and the remittance');
    await tdb.query(`UPDATE property.rate_rebate SET is_active=true, max_amount=750, esl_max_amount=100 WHERE code='WA-PEN'`);
    await tdb.query(`UPDATE property.financial_year SET is_current=(id=$1)`, [ny]);
    r = await api('PUT', `/api/rates/wa-rebates/concessions/${A.id}`, { rebateCode: 'WA-PEN', holder: 'Pat Pensioner', cardType: 'pensioner_concession', cardNumber: '123456789A', from: '2027-07-01' }, gloria);
    ok('A\'s pensioner concession takes half the ESL, up to its $100 cap', r.status === 200 && near(r.body.eslRebate, 100), msgOf(r));
    r = await api('GET', `/api/rates/esl/levy-report?yearId=${ny}`, null, gloria);
    const c1 = r.body.rows.find((x) => x.category === '1' && x.basis === 'grv');
    ok('The levy report gives each category: assessments, GRV, those at the minimum and maximum, raised and concessions', r.status === 200 && c1.assessments === 2 && near(c1.grvTotal, 34000) && c1.atMinimum === 1 && c1.atMaximum === 1 && near(c1.raised, 540) && near(c1.concessions, 100), JSON.stringify(c1));
    ok('…and the totals, net of concessions', near(r.body.totals.raised, 630) && near(r.body.totals.net, 530), JSON.stringify(r.body.totals));
    r = await api('GET', `/api/rates/esl/remittances?yearId=${ny}`, null, gloria);
    ok('A levy raised before the year begins belongs to its first quarter', r.status === 200 && near(r.body.quarters[0].raised, 630) && near(r.body.quarters[0].payable, 530) && near(r.body.eslPayable, 530), JSON.stringify(r.body.quarters[0]));
    r = await api('POST', '/api/rates/esl/remittances', { financialYearId: ny, quarter: 1, reference: 'DFES-Q1' }, gloria);
    ok('A quarter cannot be remitted before it ends, unless the officer says so', r.status === 400 && /does not end/.test(msgOf(r)));
    r = await api('POST', '/api/rates/esl/remittances', { financialYearId: ny, quarter: 1, reference: 'DFES-Q1', early: true }, gloria);
    ok('Quarter 1 is remitted to DFES at what it shows as payable', r.status === 200 && near(r.body.quarters[0].remitted, 530) && r.body.quarters[0].reference === 'DFES-Q1' && near(r.body.eslPayable, 0), JSON.stringify(r.body.quarters[0]));
    r = await api('POST', '/api/rates/esl/remittances', { financialYearId: ny, quarter: 1, early: true }, gloria);
    ok('…once', r.status === 400 && /was remitted/.test(msgOf(r)));
    await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, amount, is_supplementary, raised_at) VALUES ($1,$2,(SELECT id FROM property.rate_charge WHERE code='ESL'),55,true,'2027-10-15')`, [B.id, ny]);
    r = await api('GET', `/api/rates/esl/remittances?yearId=${ny}`, null, gloria);
    ok('An interim ESL raised in October falls in quarter 2 and is payable', near(r.body.quarters[1].raised, 55) && near(r.body.eslPayable, 55));

    section('4. Who may');
    const role = (await api('POST', '/api/roles', { name: 'ESL reader', permissions: ['rates.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'eslreader', password: 'copper-kettle-marigold-4', displayName: 'eslreader', roleId: role, mustChangePassword: false }, gloria);
    const reader = (await api('POST', '/api/auth/login', { username: 'eslreader', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('The reports need only rates.view', (await api('GET', `/api/rates/esl/levy-report?yearId=${ny}`, null, reader)).status === 200);
    ok('…changing the figures needs rates configuration', (await api('PUT', '/api/rates/esl/categories', { financialYearId: ny, code: '1', grvRate: 1 }, reader)).status === 403);
    ok('…and recording a payment to DFES needs receipting', (await api('POST', '/api/rates/esl/remittances', { financialYearId: ny, quarter: 2, early: true }, reader)).status === 403);
    ok('Every change to the figures is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='esl_category'`)) >= 2);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  EMERGENCY SERVICES LEVY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
