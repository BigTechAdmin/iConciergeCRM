/* =============================================================================
 * ratescenariotest.js: rating scenarios, sensitivity, the long-term projection
 * and applying a scenario to billing (migration 0358; M06 WP01.05, WP01.06).
 *
 * Every figure is checked against the assessments themselves, worked out here
 * the way the levy works them: per assessment, the minimum where it is higher.
 *
 * Routes this suite names:
 *   GET   /api/rates/scenarios
 *   POST  /api/rates/scenarios
 *   GET   /api/rates/scenarios/:id
 *   PATCH /api/rates/scenarios/:id
 *   GET   /api/rates/scenarios/:id/results
 *   GET   /api/rates/scenarios/:id/sensitivity
 *   GET   /api/rates/scenarios/:id/projection
 *   GET   /api/rates/scenarios/compare
 *   POST  /api/rates/scenarios/:id/apply
 *   POST  /api/rates/scenarios/:id/archive
 *   POST  /api/rates/assessments/:id/raise
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_ratescenariotest';
const PORT = 4266;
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
const near = (a, b, tol = 0.02) => Math.abs(Number(a) - Number(b)) <= tol;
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
  console.log('LGERP rating scenario self-test, building a throwaway test database…');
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
    const cy = await val(`SELECT id FROM property.financial_year WHERE is_current`);
    /* Two residential assessments, values the suite controls, and no zones. */
    await tdb.query(`UPDATE property.rate_assessment SET rating_zone_id=NULL`);
    await tdb.query(`DELETE FROM property.rate_config WHERE rating_zone_id IS NOT NULL`);
    const res = (await tdb.query(`SELECT ra.id, ra.property_id FROM property.rate_assessment ra JOIN property.rating_category c ON c.id=ra.rating_category_id
                                  WHERE c.code='RESIDENTIAL' AND ra.status='active' ORDER BY ra.assessment_number`)).rows;
    await tdb.query(`UPDATE property.rate_assessment SET rateable_value=CASE WHEN id=$1 THEN 900000 ELSE 235000 END, rateable=true WHERE id IN ($1,$2)`, [res[0].id, res[1].id]);
    /* What the levy would raise on residential ordinary rates: rate 0.00184, minimum $1,160. */
    const ordRes = (v, rate = 0.00184, min = 1160) => Math.max(v * rate, min);
    const baseRes = r2(ordRes(900000) + ordRes(235000));

    section('1. A scenario starts as the year\'s configuration');
    r = await api('POST', '/api/rates/scenarios', { name: 'Steady', financialYearId: cy }, gloria);
    ok('A scenario is made from the year\'s rating configuration', r.status < 300 && !!r.body.id, msgOf(r));
    const s1 = r.body.id;
    r = await api('GET', `/api/rates/scenarios/${s1}/results`, null, gloria);
    const resRow = (x) => x.body.rows.find((g) => g.categoryCode === 'RESIDENTIAL' && g.chargeCode === 'ORD_GEN');
    ok('Unchanged, it yields exactly what the configuration does', r.status === 200 && near(r.body.change, 0) && r.body.distribution.same === r.body.assessments, JSON.stringify(r.body.distribution));
    ok('…worked assessment by assessment: one residential assessment is held at the minimum', near(resRow(r).currentYield, baseRes) && resRow(r).atMinimum === 1, `${resRow(r).currentYield} vs ${baseRes}`);

    section('2. Changing the rate, the minimum and a service charge');
    let detail = (await api('GET', `/api/rates/scenarios/${s1}`, null, gloria)).body;
    const lineOf = (d, cat, chg) => d.lines.find((l) => l.categoryCode === cat && l.chargeCode === chg);
    r = await api('PATCH', `/api/rates/scenarios/${s1}`, { lines: [{ id: lineOf(detail, 'RESIDENTIAL', 'ORD_GEN').id, rateInDollar: -1 }] }, gloria);
    ok('A negative rate is refused', r.status === 400);
    r = await api('PATCH', `/api/rates/scenarios/${s1}`, { name: 'Residential up', lines: [
      { id: lineOf(detail, 'RESIDENTIAL', 'ORD_GEN').id, rateInDollar: 0.002, minimumAmount: 1250 },
      { id: lineOf(detail, 'RESIDENTIAL', 'DWM').id, fixedAmount: 520 },
    ] }, gloria);
    ok('The residential rate, minimum and waste charge are changed in the scenario only', r.status === 200 && Number(lineOf(r.body, 'RESIDENTIAL', 'ORD_GEN').rateInDollar) === 0.002
      && Number(await val(`SELECT rate_in_dollar FROM property.rate_config rc JOIN property.rating_category c ON c.id=rc.rating_category_id JOIN property.rate_charge ch ON ch.id=rc.rate_charge_id WHERE c.code='RESIDENTIAL' AND ch.code='ORD_GEN' AND rc.financial_year_id=$1`, [cy])) === 0.00184);
    r = await api('GET', `/api/rates/scenarios/${s1}/results`, null, gloria);
    const modRes = r2(ordRes(900000, 0.002, 1250) + ordRes(235000, 0.002, 1250));
    ok('The modelled residential yield is the new rate with the new minimum, per assessment', near(resRow(r).modelledYield, modRes), `${resRow(r).modelledYield} vs ${modRes}`);
    const dwm = r.body.rows.find((g) => g.categoryCode === 'RESIDENTIAL' && g.chargeCode === 'DWM');
    ok('…the waste charge rises by $40 on each assessment', near(dwm.change, 40 * dwm.assessments));
    ok('…and the overall change and its percentage are given', near(r.body.change, (modRes - baseRes) + 40 * dwm.assessments) && r.body.changePct > 0);
    ok('Each ratepayer is counted by how much their rates move', r.body.distribution.upTo10 + r.body.distribution.over10 + r.body.distribution.upTo5 === 2 && r.body.distribution.same === r.body.assessments - 2, JSON.stringify(r.body.distribution));

    section('3. GRV and UV');
    await tdb.query(`INSERT INTO property.valuation (property_id, valuation_type, land_value, annual_value, effective_date, is_current) VALUES ($1,'GRV',300000,30000,'2026-07-01',true), ($2,'GRV',150000,18000,'2026-07-01',true)`, [res[0].property_id, res[1].property_id]);
    detail = (await api('GET', `/api/rates/scenarios/${s1}`, null, gloria)).body;
    r = await api('PATCH', `/api/rates/scenarios/${s1}`, { lines: [{ id: lineOf(detail, 'RESIDENTIAL', 'ORD_GEN').id, valueBasis: 'grv', rateInDollar: 0.075, minimumAmount: 1250 }] }, gloria);
    r = await api('GET', `/api/rates/scenarios/${s1}/results`, null, gloria);
    const grvRes = r2(Math.max(30000 * 0.075, 1250) + Math.max(18000 * 0.075, 1250));
    ok('On a GRV basis the rate is applied to each property\'s gross rental value', near(resRow(r).modelledYield, grvRes) && resRow(r).atMinimum === 0, `${resRow(r).modelledYield} vs ${grvRes}`);
    await api('PATCH', `/api/rates/scenarios/${s1}`, { valuationGrowthPct: 10 }, gloria);
    r = await api('GET', `/api/rates/scenarios/${s1}/results`, null, gloria);
    ok('…and a valuation growth assumption raises it accordingly', near(resRow(r).modelledYield, r2(Math.max(33000 * 0.075, 1250) + Math.max(19800 * 0.075, 1250))));

    section('4. Sensitivity and the long-term projection');
    r = await api('GET', `/api/rates/scenarios/${s1}/sensitivity?variable=rate&steps=-10,0,10`, null, gloria);
    ok('Moving the rate in the dollar moves the yield, and the middle step is the scenario itself', r.status === 200 && r.body.steps.length === 3 && r.body.steps[0].yield < r.body.steps[1].yield && r.body.steps[1].yield < r.body.steps[2].yield && r.body.steps[1].change === 0, JSON.stringify(r.body.steps));
    r = await api('GET', `/api/rates/scenarios/${s1}/sensitivity?variable=minimum&steps=0,150`, null, gloria);
    ok('Raising every minimum by 150 per cent puts more assessments on the minimum', r.body.steps[1].atMinimum > r.body.steps[0].atMinimum);
    ok('An unknown variable is refused', (await api('GET', `/api/rates/scenarios/${s1}/sensitivity?variable=weather`, null, gloria)).status === 400);
    await api('PATCH', `/api/rates/scenarios/${s1}`, { yearlyIncreasePct: 4, assessmentGrowthPct: 1, projectionYears: 3 }, gloria);
    const y1 = (await api('GET', `/api/rates/scenarios/${s1}/results`, null, gloria)).body.modelledTotal;
    r = await api('GET', `/api/rates/scenarios/${s1}/projection`, null, gloria);
    ok('The projection runs the yield forward on the scenario\'s increase and growth, for the long-term plan', r.status === 200 && r.body.years.length === 3 && near(r.body.years[0].yield, y1) && near(r.body.years[2].yield, y1 * Math.pow(1.04 * 1.01, 2), 0.05) && r.body.years[0].year === '2026-27', JSON.stringify(r.body.years));

    section('5. Several scenarios, compared');
    r = await api('POST', '/api/rates/scenarios', { name: 'Copy of residential up', copyOf: s1 }, gloria);
    const s2 = r.body.id;
    r = await api('POST', '/api/rates/scenarios', { name: 'Steady again', financialYearId: cy }, gloria);
    const s3 = r.body.id;
    r = await api('GET', `/api/rates/scenarios/compare?ids=${s1},${s2},${s3}`, null, gloria);
    ok('Scenarios are compared side by side, a copy carrying its assumptions with it', r.status === 200 && r.body.length === 3 && near(r.body[0].modelledTotal, r.body[1].modelledTotal) && near(r.body[2].change, 0), JSON.stringify(r.body.map((x) => x.modelledTotal)));
    r = await api('GET', '/api/rates/scenarios', null, gloria);
    ok('…and listed', r.status === 200 && r.body.length === 3);
    await api('POST', `/api/rates/scenarios/${s3}/archive`, {}, gloria);
    ok('A scenario no longer wanted is put away', (await api('GET', '/api/rates/scenarios', null, gloria)).body.length === 2);

    section('6. Applying a scenario to billing');
    ok('(The current year has been levied in the sample data)', Number(await val(`SELECT count(*) FROM property.assessment_charge WHERE financial_year_id=$1`, [cy])) > 0);
    r = await api('POST', `/api/rates/scenarios/${s1}/apply`, {}, gloria);
    ok('A scenario cannot be applied to a year already levied', r.status === 400 && /already been levied/.test(msgOf(r)), msgOf(r));
    const ny = await val(`INSERT INTO property.financial_year (code, label, start_date, end_date, is_current) VALUES ('2027/28','2027-28','2027-07-01','2028-06-30',false) RETURNING id`);
    r = await api('POST', '/api/rates/scenarios', { name: 'Next year', financialYearId: ny, fromYearId: cy }, gloria);
    const s4 = r.body.id;
    detail = (await api('GET', `/api/rates/scenarios/${s4}`, null, gloria)).body;
    await api('PATCH', `/api/rates/scenarios/${s4}`, { lines: [{ id: lineOf(detail, 'RESIDENTIAL', 'ORD_GEN').id, valueBasis: 'grv', rateInDollar: 0.075, minimumAmount: 1250 }] }, gloria);
    const role = (await api('POST', '/api/roles', { name: 'Rates modeller', permissions: ['rates.view', 'rates.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'modeller', password: 'copper-kettle-marigold-4', displayName: 'modeller', roleId: role, mustChangePassword: false }, gloria);
    const modeller = (await api('POST', '/api/auth/login', { username: 'modeller', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('A rates officer can model', (await api('GET', `/api/rates/scenarios/${s4}/results`, null, modeller)).status === 200);
    ok('…but applying a scenario to billing needs rates configuration', (await api('POST', `/api/rates/scenarios/${s4}/apply`, {}, modeller)).status === 403);
    r = await api('POST', `/api/rates/scenarios/${s4}/apply`, {}, gloria);
    ok('The chosen scenario becomes next year\'s rating configuration', r.status === 200 && r.body.applied === detail.lines.length
      && (await val(`SELECT rc.value_basis||'/'||rc.rate_in_dollar FROM property.rate_config rc JOIN property.rating_category c ON c.id=rc.rating_category_id JOIN property.rate_charge ch ON ch.id=rc.rate_charge_id WHERE c.code='RESIDENTIAL' AND ch.code='ORD_GEN' AND rc.financial_year_id=$1`, [ny])) === 'grv/0.075', msgOf(r));
    ok('…and once applied it is not changed in place', (await api('PATCH', `/api/rates/scenarios/${s4}`, { name: 'x' }, gloria)).status === 400);
    r = await api('POST', `/api/rates/assessments/${res[0].id}/raise`, { financialYearId: ny }, gloria);
    const raised = Number(await val(`SELECT ac.amount FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id WHERE ac.assessment_id=$1 AND ac.financial_year_id=$2 AND ch.code='ORD_GEN'`, [res[0].id, ny]));
    ok('The levy then rates on GRV, exactly as the scenario modelled it', r.status < 300 && near(raised, Math.max(30000 * 0.075, 1250)), `${raised} ${msgOf(r)}`);
    ok('Every scenario change is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='rate_scenario_line'`)) >= 5);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  RATING SCENARIO RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
