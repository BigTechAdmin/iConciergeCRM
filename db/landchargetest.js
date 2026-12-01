/* =============================================================================
 * landchargetest.js: one-off land charges raised onto a rate assessment, each
 * type with its own fee, income account and interest treatment (migration
 * 0365; M06 WP01.13).
 *
 * Routes this suite names:
 *   GET  /api/rates/land-charges/types
 *   PUT  /api/rates/land-charges/types
 *   GET  /api/rates/land-charges
 *   POST /api/rates/land-charges
 *   POST /api/rates/land-charges/:id/reverse
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_landchargetest';
const PORT = 4273;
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
  console.log('LGERP one-off land charges self-test, building a throwaway test database…');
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
    await tdb.query(`UPDATE property.rate_assessment SET balance=0`);
    const A = (await tdb.query(`SELECT id, assessment_number AS n FROM property.rate_assessment WHERE status='active' ORDER BY assessment_number LIMIT 1`)).rows[0];
    for (const t of ['assessment_charge', 'assessment_instalment', 'assessment_arrears', 'assessment_transaction']) await tdb.query(`DELETE FROM property.${t} WHERE assessment_id=$1`, [A.id]);
    const ORD = await val(`SELECT id FROM property.rate_charge WHERE code='ORD_GEN'`);
    await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, amount) VALUES ($1,$2,$3,1000)`, [A.id, fy.id, ORD]);
    await tdb.query(`UPDATE property.rate_assessment SET balance=1000, interest_accrued_to=$2 WHERE id=$1`, [A.id, fy.s]);
    const asAt = new Date(Date.parse(fy.s) + 365 * 86400000).toISOString().slice(0, 10);
    const preview = async () => (await api('POST', '/api/rates/interest-run', { asAt, preview: true }, gloria)).body?.details?.find((d) => d.assessmentId === A.id)?.interest;
    const acct = await val(`INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order) VALUES ('4450','Fire mitigation recoveries','income','credit',false,95) RETURNING id`);

    section('1. The catalogue');
    r = await api('GET', '/api/rates/land-charges/types', null, gloria);
    const hr = r.body.find((t) => t.code === 'HRBURN');
    ok('A hazard reduction burn and firebreak works ship, inactive', hr && !hr.isActive && r.body.some((t) => t.code === 'FIREBREAK' && !t.isActive));
    r = await api('POST', '/api/rates/land-charges', { assessmentId: A.id, typeId: hr.id, amount: 500 }, gloria);
    ok('An inactive charge cannot be raised', r.status === 400, msgOf(r));
    r = await api('PUT', '/api/rates/land-charges/types', { id: hr.id, code: 'HRBURN', name: 'Hazard reduction burn', defaultAmount: 850, isActive: true }, gloria);
    ok('A type cannot be made active without its income account', r.status === 400);
    r = await api('PUT', '/api/rates/land-charges/types', { id: hr.id, code: 'HRBURN', name: 'Hazard reduction burn', defaultAmount: 850, incomeAccountCode: '4450', interestRatePercent: 45, isActive: true }, gloria);
    ok('An interest rate over 30 per cent is refused', r.status === 400);
    r = await api('PUT', '/api/rates/land-charges/types', { id: hr.id, code: 'HRBURN', name: 'Hazard reduction burn', defaultAmount: 850, incomeAccountCode: '4450', interestExempt: true, isActive: true }, gloria);
    ok('The burn is set at $850, to account 4450, exempt from interest', r.status < 300 && (await val(`SELECT income_account_id FROM property.land_charge_type WHERE id=$1`, [hr.id])) === acct, msgOf(r));
    r = await api('PUT', '/api/rates/land-charges/types', { code: 'SLASH', name: 'Slashing', defaultAmount: 200, incomeAccountCode: '4450', interestRatePercent: 5, isActive: true }, gloria);
    ok('A council adds its own type, slashing at $200 with interest at 5 per cent', r.status < 300 && !!r.body.id, msgOf(r));
    const slash = r.body.id;
    r = await api('PUT', '/api/rates/land-charges/types', { code: 'SLASH', name: 'Slashing again', incomeAccountCode: '4450' }, gloria);
    ok('Codes are unique', r.status === 400);

    section('2. Raising');
    const role = (await api('POST', '/api/roles', { name: 'Land charge reader', permissions: ['rates.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'lcreader', password: 'copper-kettle-marigold-4', displayName: 'lcreader', roleId: role, mustChangePassword: false }, gloria);
    const reader = (await api('POST', '/api/auth/login', { username: 'lcreader', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('Raising a charge needs rates edit', (await api('POST', '/api/rates/land-charges', { assessmentId: A.id, typeId: hr.id }, reader)).status === 403);
    r = await api('POST', '/api/rates/land-charges', { assessmentNumber: A.n, typeId: hr.id, description: 'Burn on the eastern boundary' }, gloria);
    ok('The burn is raised at its fee, found by assessment number', r.status < 300 && near(r.body.amount, 850), msgOf(r));
    const burnTxn = r.body.id;
    r = await api('POST', '/api/rates/land-charges', { assessmentId: A.id, typeId: slash, amount: 240 }, gloria);
    ok('Slashing is raised at an amount the officer set', r.status < 300 && near(r.body.amount, 240));
    ok('Both are in the balance', near(await val(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [A.id]), 2090));
    r = await api('GET', `/api/rates/assessments/${A.id}`, null, gloria);
    const land = (r.body?.balanceBreakdown?.buckets || []).find((b) => b.key === 'land');
    ok('The breakdown shows them as one-off land charges', land && near(land.gross, 1090) && land.label === 'One-off land charges', JSON.stringify(land));
    r = await api('GET', `/api/rates/land-charges?assessmentId=${A.id}`, null, reader);
    ok('Anyone who can read rates sees what was raised', r.status === 200 && r.body.length === 2 && r.body.some((x) => x.typeCode === 'HRBURN' && x.reason === 'Burn on the eastern boundary'));

    section('3. Interest by the charge\'s own treatment');
    ok('A year at 10 per cent on the rates, nothing on the burn, 5 per cent on the slashing: $100 + $0 + $12', near(await preview(), 112), String(await preview()));

    section('4. The general ledger');
    r = await api('POST', '/api/rates/gl/post', { financialYearId: fy.id, preview: true }, gloria);
    const lines = r.body?.lines || [];
    ok('The rates GL run credits the type\'s own income account', lines.some((l) => /^4450/.test(l.account) && near(l.credit, 1090)), JSON.stringify(lines.filter((l) => /land/.test(l.narration))));
    ok('…against the rates debtors', lines.some((l) => /^1200/.test(l.account) && near(l.debit, 1090) && /land charge/.test(l.narration)));
    ok('…and the journal balances', near(r.body.totalDebit, r.body.totalCredit));

    section('5. Reversing');
    r = await api('POST', `/api/rates/land-charges/${burnTxn}/reverse`, {}, gloria);
    ok('A reversal needs a reason', r.status === 400);
    ok('Reversing needs the write-off permission', (await api('POST', `/api/rates/land-charges/${burnTxn}/reverse`, { reason: 'x' }, reader)).status === 403);
    r = await api('POST', `/api/rates/land-charges/${burnTxn}/reverse`, { reason: 'Burn was on the neighbouring lot' }, gloria);
    ok('The burn is reversed by an equal and opposite charge', r.status < 300 && near(await val(`SELECT amount FROM property.assessment_transaction WHERE reverses_id=$1`, [burnTxn]), -850), msgOf(r));
    ok('…the balance falls back', near(await val(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [A.id]), 1240));
    r = await api('POST', `/api/rates/land-charges/${burnTxn}/reverse`, { reason: 'again' }, gloria);
    ok('…and it cannot be reversed twice', r.status === 400);
    r = await api('POST', '/api/rates/gl/post', { financialYearId: fy.id, preview: true }, gloria);
    ok('The GL run now credits 4450 with what is left, $240', (r.body?.lines || []).some((l) => /^4450/.test(l.account) && near(l.credit, 240)));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  ONE-OFF LAND CHARGES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
