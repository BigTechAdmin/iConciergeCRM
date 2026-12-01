/* =============================================================================
 * wadefertest.js: WA pensioner deferments, an interest-free deferred balance
 * against the land, claimed from the State and reconciled (migration 0360;
 * M06 WP01.08, WP01.18, WP01.22, WP01.23, WP01.28).
 *
 * Routes this suite names:
 *   GET  /api/rates/wa-rebates/deferments/:assessmentId
 *   POST /api/rates/wa-rebates/deferments/:assessmentId/defer
 *   POST /api/rates/wa-rebates/deferments/:assessmentId/reinstate
 *   GET  /api/rates/wa-rebates/deferments/report
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_wadefertest';
const PORT = 4268;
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
  console.log('LGERP WA deferment self-test, building a throwaway test database…');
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
    const fy = (await tdb.query(`SELECT id, code, to_char(start_date,'YYYY-MM-DD') AS s FROM property.financial_year WHERE is_current`)).rows[0];
    const [P, Sn] = (await tdb.query(`SELECT id, assessment_number AS n FROM property.rate_assessment WHERE status='active' ORDER BY assessment_number LIMIT 2`)).rows;
    const gen = await val(`SELECT id FROM property.rate_charge WHERE code='ORD_GEN'`);
    await tdb.query(`DELETE FROM property.assessment_charge WHERE assessment_id IN ($1,$2) AND financial_year_id=$3`, [P.id, Sn.id, fy.id]);
    await tdb.query(`DELETE FROM property.assessment_arrears WHERE assessment_id IN ($1,$2)`, [P.id, Sn.id]);
    for (const a of [P, Sn]) await tdb.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, amount, rebate_eligible) VALUES ($1,$2,$3,1600,true)`, [a.id, fy.id, gen]);
    await tdb.query(`UPDATE property.rate_rebate SET is_active=true, max_amount=750, esl_max_amount=100 WHERE code IN ('WA-PEN','WA-SEN')`);
    await api('PUT', `/api/rates/wa-rebates/concessions/${P.id}`, { rebateCode: 'WA-PEN', holder: 'Pat Pensioner', cardType: 'pensioner_concession', cardNumber: '123456789A', from: fy.s }, gloria);
    await api('PUT', `/api/rates/wa-rebates/concessions/${Sn.id}`, { rebateCode: 'WA-SEN', holder: 'Sam Senior', cardType: 'seniors', cardNumber: 'S9988776', from: fy.s }, gloria);

    section('1. Who may defer, and how much');
    r = await api('GET', `/api/rates/wa-rebates/deferments/${Sn.id}`, null, gloria);
    ok('A seniors card holder is not eligible to defer', r.status === 200 && r.body.eligible === false && r.body.canDeferUpTo === 0);
    ok('…and is refused if they try', (await api('POST', `/api/rates/wa-rebates/deferments/${Sn.id}/defer`, {}, gloria)).status === 400);
    r = await api('GET', `/api/rates/wa-rebates/deferments/${P.id}`, null, gloria);
    const bal0 = r.body.accountBalance;
    ok('A pensioner may defer this year\'s rates after their rebate: $1,600 less the $750 rebate', r.body.eligible === true && near(r.body.netLevy, 850) && near(r.body.canDeferUpTo, Math.min(850, bal0)), JSON.stringify(r.body));
    r = await api('POST', `/api/rates/wa-rebates/deferments/${P.id}/defer`, { amount: 5000 }, gloria);
    ok('More than that is refused', r.status === 400 && /At most/.test(msgOf(r)));

    section('2. Deferring takes it off the rates account');
    r = await api('POST', `/api/rates/wa-rebates/deferments/${P.id}/defer`, { amount: 600 }, gloria);
    ok('$600 is deferred', r.status === 200 && near(r.body.deferredBalance, 600) && near(r.body.deferredThisYear, 600), msgOf(r));
    ok('…the rates account drops by $600, so no interest or recovery reaches it', near(r.body.accountBalance, bal0 - 600));
    ok('…by a credit adjustment that says why', (await val(`SELECT reason FROM property.assessment_transaction WHERE assessment_id=$1 AND reference='DEFERMENT'`, [P.id])) === 'Deferred under the Rates and Charges (Rebates and Deferments) Act 1992');
    ok('…and only what is left can be deferred again', near(r.body.canDeferUpTo, Math.min(250, bal0 - 600)));

    section('3. Claiming it from the State');
    r = await api('POST', '/api/rates/wa-rebates/claims', { financialYearId: fy.id }, gloria);
    ok('The State claim carries the deferred rates as well as the rebates', r.status < 300 && near(r.body.deferredTotal, 600), msgOf(r));
    const claimId = r.body.claimId;
    r = await api('POST', `/api/rates/wa-rebates/claims/${claimId}/lodge`, {}, gloria);
    const lines = r.body.content.trim().split('\r\n'); const head = lines[0].split(',');
    const splitCsv = (x) => { const out = []; let f = '', q = false; for (let i = 0; i < x.length; i++) { const c = x[i]; if (q) { if (c === '"') { if (x[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; } else if (c === '"') q = true; else if (c === ',') { out.push(f); f = ''; } else f += c; } out.push(f); return out; };
    const patRow = splitCsv(lines.find((x) => x.includes(P.n)));
    ok('…in its own column of the claim file', head.includes('rates_deferred') && near(patRow[head.indexOf('rates_deferred')], 600) && near(patRow[head.indexOf('total_claimed')], 750 + 600));

    section('4. Bringing it back, and the reconciliation');
    r = await api('POST', `/api/rates/wa-rebates/deferments/${P.id}/reinstate`, { amount: 200 }, gloria);
    ok('Deferred rates are not brought back without a reason', r.status === 400 && /why/.test(msgOf(r)));
    r = await api('POST', `/api/rates/wa-rebates/deferments/${P.id}/reinstate`, { amount: 200, reason: 'Sale of the land, settlement 12 March' }, gloria);
    ok('$200 is brought back onto the rates account on the sale of the land', r.status === 200 && near(r.body.deferredBalance, 400) && near(r.body.accountBalance, bal0 - 400), msgOf(r));
    r = await api('POST', `/api/rates/wa-rebates/deferments/${P.id}/reinstate`, { amount: 100, reason: 'Waived by the State', writeOff: true }, gloria);
    ok('$100 is written off without touching the rates account', r.status === 200 && near(r.body.deferredBalance, 300) && near(r.body.accountBalance, bal0 - 400));
    r = await api('POST', `/api/rates/wa-rebates/deferments/${P.id}/reinstate`, { amount: 999, reason: 'x' }, gloria);
    ok('More than the deferred balance cannot be brought back', r.status === 400);
    r = await api('GET', '/api/rates/wa-rebates/deferments/report', null, gloria);
    const row = r.body.rows.find((x) => x.id === P.id);
    ok('The deferred rates report lists the pensioner: opening, deferred, brought back, written off and closing', r.status === 200 && near(row.opening, 0) && near(row.deferred, 600) && near(row.reinstated, 200) && near(row.writtenOff, 100) && near(row.closing, 300), JSON.stringify(row));
    ok('…the movement reconciles to the closing balance', r.body.reconciliation.movementBalances === true && near(r.body.totals.closing, 300));
    ok('…and against the State claim: everything deferred this year has been claimed', near(r.body.reconciliation.claimedFromState, 600) && near(r.body.reconciliation.notYetClaimed, 0), JSON.stringify(r.body.reconciliation));
    r = await api('GET', `/api/rates/wa-rebates/deferments/${P.id}`, null, gloria);
    ok('The assessment\'s deferred ledger shows every line, dated', r.body.lines.length === 3 && r.body.lines.map((l) => l.kind).join() === 'deferred,reinstated,written_off');

    section('5. Who may');
    const role = (await api('POST', '/api/roles', { name: 'Deferment reader', permissions: ['rates.view', 'rates.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'deferreader', password: 'copper-kettle-marigold-4', displayName: 'deferreader', roleId: role, mustChangePassword: false }, gloria);
    const reader = (await api('POST', '/api/auth/login', { username: 'deferreader', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('A rates officer can read the report', (await api('GET', '/api/rates/wa-rebates/deferments/report', null, reader)).status === 200);
    ok('…but deferring, which moves money off an account, needs rates configuration', (await api('POST', `/api/rates/wa-rebates/deferments/${P.id}/defer`, { amount: 1 }, reader)).status === 403);
    ok('Every deferment line is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='rate_deferment'`)) === 3);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  WA DEFERMENT RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
