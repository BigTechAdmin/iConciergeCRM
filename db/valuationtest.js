/* =============================================================================
 * valuationtest.js: the Landgate valuation roll, reconciled and applied, the
 * interim rate from a new valuation, back-rating into an earlier year, and a
 * valuation review from UV to GRV (migration 0361; M06 WP01.15, WP01.24,
 * WP01.16, WP01.09).
 *
 * Routes this suite names:
 *   POST /api/rates/valuations/imports
 *   GET  /api/rates/valuations/imports
 *   GET  /api/rates/valuations/imports/:id
 *   POST /api/rates/valuations/imports/:id/apply
 *   POST /api/rates/valuations/imports/:id/discard
 *   POST /api/rates/valuations/reviews/:assessmentId
 *   GET  /api/rates/valuations/reviews
 *   POST /api/rates/assessments/:id/interim
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_valuationtest';
const PORT = 4269;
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
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.021;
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
  console.log('LGERP valuation roll self-test, building a throwaway test database…');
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
    const cy = (await tdb.query(`SELECT id, code FROM property.financial_year WHERE is_current`)).rows[0];
    const py = (await tdb.query(`SELECT id, code FROM property.financial_year WHERE end_date < (SELECT start_date FROM property.financial_year WHERE is_current) ORDER BY end_date DESC LIMIT 1`)).rows[0];
    const ORD = await val(`SELECT id FROM property.rate_charge WHERE code='ORD_GEN'`);
    const catId = async (code) => val(`SELECT id FROM property.rating_category WHERE code=$1`, [code]);
    const RES = await catId('RESIDENTIAL'), FARM = await catId('FARMLAND');
    /* Residential on GRV at 7.5 cents with a $1,250 minimum, this year and last; farmland on UV. No zones. */
    await tdb.query(`UPDATE property.rate_assessment SET rating_zone_id=NULL`);
    await tdb.query(`DELETE FROM property.rate_config WHERE rating_zone_id IS NOT NULL`);
    await tdb.query(`UPDATE property.rate_config SET value_basis='grv', rate_in_dollar=0.075, minimum_amount=1250, base_amount=0 WHERE rating_category_id=$1 AND rate_charge_id=$2 AND financial_year_id IN ($3,$4)`, [RES, ORD, cy.id, py.id]);
    await tdb.query(`DELETE FROM property.rate_config WHERE rating_category_id=$1 AND financial_year_id=$2 AND rate_charge_id<>$3`, [RES, py.id, ORD]);
    await tdb.query(`UPDATE property.rate_config SET value_basis='uv', rate_in_dollar=0.00142, minimum_amount=1160, base_amount=0 WHERE rating_category_id=$1 AND rate_charge_id=$2 AND financial_year_id=$3`, [FARM, ORD, cy.id]);
    const asm = (await tdb.query(`SELECT ra.id, ra.assessment_number AS n, ra.property_id AS p, ra.rating_category_id AS cat FROM property.rate_assessment ra WHERE ra.status='active' AND ra.rating_category_id IN ($1,$2) ORDER BY ra.rating_category_id=$2, ra.assessment_number`, [RES, FARM])).rows;
    const [A, B] = asm.filter((x) => x.cat === RES); const F = asm.find((x) => x.cat === FARM);
    for (const [x, grv, uv, lg] of [[A, 20000, 300000, 'LG-1001'], [B, 15000, 200000, 'LG-1002'], [F, 0, 650000, 'LG-2001']]) {
      await tdb.query(`UPDATE property.property SET landgate_valuation_number=$2 WHERE id=$1`, [x.p, lg]);
      await tdb.query(`UPDATE property.valuation SET is_current=false WHERE property_id=$1`, [x.p]);
      await tdb.query(`INSERT INTO property.valuation (property_id, valuation_type, land_value, annual_value, effective_date, is_current) VALUES ($1,'WA',$2,$3,'2025-07-01',true)`, [x.p, uv, grv || null]);
      await tdb.query(`DELETE FROM property.assessment_charge WHERE assessment_id=$1`, [x.id]);
      await tdb.query(`UPDATE property.rate_assessment SET rateable=true WHERE id=$1`, [x.id]);
      r = await api('POST', `/api/rates/assessments/${x.id}/raise`, { financialYearId: cy.id }, gloria);
    }
    const ordOf = async (x) => Number(await val(`SELECT amount FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2 AND rate_charge_id=$3 AND NOT is_supplementary`, [x.id, cy.id, ORD]));
    ok('This year\'s levy rates the homes on GRV and the farm on UV', near(await ordOf(A), 1500) && near(await ordOf(B), 1250) && near(await ordOf(F), 1160), `${await ordOf(A)} ${await ordOf(B)} ${await ordOf(F)}`);
    /* Last year B was levied at the minimum. */
    await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, amount, rating_category_id) VALUES ($1,$2,$3,1250,$4)`, [B.id, py.id, ORD, RES]);

    section('1. Staging the Landgate roll');
    const roll = `Valuation No,Assessment,Address,GRV,UV\r\nLG-1001,,"1 Example St, Narrogin",24000,\r\nLG-1002,,2 Example St,15000,\r\nLG-9999,,9 Nowhere Rd,30000,\r\n,${F.n},Farm,,700000\r\n`;
    r = await api('POST', '/api/rates/valuations/imports', { fileName: 'landgate-2027.csv', effectiveDate: '2027-01-01', content: 'name,value\nx,1' }, gloria);
    ok('A file without a valuation number or GRV and UV columns is refused', r.status === 400);
    r = await api('POST', '/api/rates/valuations/imports', { fileName: 'landgate-2027.csv', effectiveDate: '2027-01-01', content: roll }, gloria);
    ok('The roll is staged and every line is matched and compared', r.status < 300 && r.body.rows === 4 && r.body.changed === 2 && r.body.unchanged === 1 && r.body.unmatched === 1, JSON.stringify(r.body));
    const imp = r.body.importId;
    ok('…and nothing has changed yet', Number(await val(`SELECT annual_value FROM property.valuation WHERE property_id=$1 AND is_current`, [A.p])) === 20000);
    r = await api('GET', `/api/rates/valuations/imports/${imp}?threshold=10`, null, gloria);
    const a1 = r.body.lines.find((l) => l.valuationNumber === 'LG-1001');
    ok('The change report shows the old and new value and the change, largest first', r.status === 200 && Number(a1.oldValue) === 20000 && Number(a1.newValue) === 24000 && Number(a1.changePct) === 20 && r.body.lines[0].valuationNumber === 'LG-1001', JSON.stringify(a1));
    ok('…a property matched by assessment number where the roll has no valuation number', r.body.lines.some((l) => l.assessmentNumber === F.n && l.basis === 'uv' && l.status === 'changed'));
    ok('…the line Landgate has and LGERP does not is listed as unmatched', r.body.lines.some((l) => l.valuationNumber === 'LG-9999' && l.status === 'unmatched'));
    ok('…and the summary by rating category flags changes over the threshold', r.body.byCategory.some((c) => c.category === 'Residential' && c.basis === 'grv' && c.overThreshold === 1) || r.body.byCategory.some((c) => c.overThreshold >= 1), JSON.stringify(r.body.byCategory));
    r = await api('GET', `/api/rates/valuations/imports/${imp}?status=unmatched`, null, gloria);
    ok('The lines can be read by status', r.body.lines.length === 1);

    section('2. Applying it, with the interim rates');
    r = await api('POST', `/api/rates/valuations/imports/${imp}/apply`, { raiseInterims: true, issueNotices: true }, gloria);
    const expA = r2((1800 - 1500) * 181 / 365);
    const expF = r2((Math.max(700000 * 0.00142, 1160) - 1160) * 181 / 365);
    ok('The new valuations are recorded from 1 January', r.status === 200 && r.body.valuationsRecorded === 2 && Number(await val(`SELECT annual_value FROM property.valuation WHERE property_id=$1 AND is_current`, [A.p])) === 24000, msgOf(r));
    const supA = Number(await val(`SELECT sum(amount) FROM property.assessment_charge WHERE assessment_id=$1 AND is_supplementary`, [A.id]));
    ok('A\'s interim is the extra rate on the new GRV for the 181 days left in the year', near(supA, expA), `${supA} vs ${expA}`);
    ok('The farm\'s new UV still sits under the minimum, so it raises nothing', near(Number(await val(`SELECT COALESCE(sum(amount),0) FROM property.assessment_charge WHERE assessment_id=$1 AND is_supplementary`, [F.id])), expF));
    ok('An interim notice is issued for A', Number(await val(`SELECT count(*) FROM property.rate_notice WHERE assessment_id=$1 AND notice_type='supplementary'`, [A.id])) === 1);
    ok('The import records what each interim came to', near(await val(`SELECT interim_amount FROM property.valuation_roll_line WHERE import_id=$1 AND valuation_number='LG-1001'`, [imp]), expA));
    r = await api('POST', `/api/rates/valuations/imports/${imp}/apply`, {}, gloria);
    ok('A roll is applied once', r.status === 400);
    r = await api('POST', `/api/rates/assessments/${A.id}/interim`, { effectiveDate: '2027-01-01', preview: true }, gloria);
    ok('Working A\'s interim out again finds nothing left to raise', r.status < 300 && r.body.lines.length === 0, JSON.stringify(r.body));

    section('3. Back-rating into last year');
    r = await api('POST', `/api/rates/valuations/reviews/${B.id}`, { effectiveDate: '2026-01-01', basis: 'grv', value: 18000, reason: 'Objection upheld: GRV understated since January', issueNotice: false }, gloria);
    const back = r.body?.lines?.find((l) => l.backRated);
    const now = r.body?.lines?.find((l) => !l.backRated);
    ok('A review dated last January back-rates last year from that date', r.status === 200 && back && back.yearCode === py.code && near(back.amount, r2(100 * 181 / 365)), JSON.stringify(r.body));
    ok('…and rates this whole year on the new value', now && near(now.amount, 100));
    ok('…raised now, in this year, saying which year it is for', (await val(`SELECT calc_detail->>'forYear' FROM property.assessment_charge WHERE assessment_id=$1 AND is_supplementary AND financial_year_id=$2 AND calc_detail ? 'forYear'`, [B.id, cy.id])) === py.code);
    ok('…and last year\'s own ledger is not written into', Number(await val(`SELECT count(*) FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2`, [B.id, py.id])) === 1);
    r = await api('POST', `/api/rates/assessments/${B.id}/interim`, { effectiveDate: '2026-01-01', preview: true }, gloria);
    ok('…and working it out again finds nothing more, either year', r.body.lines.length === 0, JSON.stringify(r.body.lines));

    section('4. A valuation review from UV to GRV');
    r = await api('POST', `/api/rates/valuations/reviews/${F.id}`, { effectiveDate: '2027-01-01', basis: 'grv', value: 26000, ratingCategoryId: RES, reason: 'Subdivided: now residential lots' }, gloria);
    const expOrd = r2((1950 - 1160) * 181 / 365), expDwm = r2(480 * 181 / 365);
    const ordLine = r.body?.lines?.find((l) => l.rateChargeId === ORD);
    ok('The farm, now residential on GRV, pays the difference in the ordinary rate from the review date', r.status === 200 && ordLine && near(ordLine.amount, expOrd), JSON.stringify(r.body?.lines));
    ok('…and the residential waste charge it did not pay before, for the same days', r.body.lines.some((l) => near(l.amount, expDwm)));
    ok('…with an interim notice', !!r.body.noticeId);
    r = await api('GET', '/api/rates/valuations/reviews', null, gloria);
    ok('The reviews report lists each review and counts those from UV to GRV', r.status === 200 && r.body.rows.length === 2 && r.body.uvToGrv === 1, JSON.stringify(r.body.rows.map((x) => [x.fromBasis, x.toBasis])));

    section('5. Discarding, and who may');
    r = await api('POST', '/api/rates/valuations/imports', { effectiveDate: '2027-02-01', content: roll }, gloria);
    const imp2 = r.body.importId;
    ok('A staged roll can be discarded', (await api('POST', `/api/rates/valuations/imports/${imp2}/discard`, {}, gloria)).status === 200);
    ok('…and is then not applied', (await api('POST', `/api/rates/valuations/imports/${imp2}/apply`, {}, gloria)).status === 400);
    const role = (await api('POST', '/api/roles', { name: 'Valuations clerk', permissions: ['rates.view', 'rates.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'valclerk', password: 'copper-kettle-marigold-4', displayName: 'valclerk', roleId: role, mustChangePassword: false }, gloria);
    const clerk = (await api('POST', '/api/auth/login', { username: 'valclerk', password: 'copper-kettle-marigold-4' })).body?.token;
    r = await api('POST', '/api/rates/valuations/imports', { effectiveDate: '2027-03-01', content: roll }, clerk);
    ok('A rates clerk can stage a roll and read its reconciliation', r.status < 300 && (await api('GET', `/api/rates/valuations/imports/${r.body.importId}`, null, clerk)).status === 200);
    ok('…but applying it, which changes valuations and charges, needs rates configuration', (await api('POST', `/api/rates/valuations/imports/${r.body.importId}/apply`, {}, clerk)).status === 403);
    ok('…and so does a review', (await api('POST', `/api/rates/valuations/reviews/${A.id}`, { effectiveDate: '2027-01-01', value: 1 }, clerk)).status === 403);
    r = await api('GET', '/api/rates/valuations/imports', null, gloria);
    ok('Every import is listed with its status', r.status === 200 && r.body.length === 3 && r.body.some((x) => x.status === 'discarded') && r.body.some((x) => x.status === 'applied'));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  VALUATION ROLL RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
