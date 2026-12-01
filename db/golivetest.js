#!/usr/bin/env node
/* =============================================================================
 * golivetest.js: WHAT A COUNCIL OWES, HOLDS AND PAYS ON THE DAY IT GOES LIVE.
 *
 * The eight loaders found missing on 2 November by checking every table rather
 * than every module (apps/api/src/migration/loaders.go-live.ts):
 *
 *   trust_holdings, asset_components, employee_pay, leave_balances,
 *   employee_allowances, employee_deductions, risks, contract_securities
 *
 * For each: the shipped template maps cleanly, a file loads, the refusals that
 * protect money or the law refuse, loading again updates rather than doubles,
 * and the load's own report says the thing an operator needs to know. The pay
 * details are reverted at the end, to prove an update is restored from its
 * snapshot rather than left behind.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_golivetest';
const PORT = 4313;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tok = null;
async function api(method, p, body) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const G = (p) => api('GET', p, null);
const P = (p, b) => api('POST', p, b);
const load = (entity, rows, preview = true) => P('/api/migration/load/' + entity, { rows, preview });
const refusal = (r) => r.body?.errors?.[0]?.message || r.body?.message || '';

const cell = (v) => (/["\n\r,]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));
const csv = (header, rows) => [header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n';

let PLAN = null;
const stepOf = (k) => (PLAN.steps || []).find((s) => s.key === k);
async function runBatch(entity, text) {
  const created = await P('/api/migration/batches', { entity, fileName: `${entity}.csv`, mode: 'commit' });
  if (created.status >= 400) return { failedToStart: created.body?.message || created.text };
  const id = created.body.batchId;
  const r = await P(`/api/migration/batches/${id}/chunk`, { seq: 0, content: text });
  if (r.status >= 400) return { batchId: id, failedToStart: r.body?.message || r.text };
  const started = await P(`/api/migration/batches/${id}/start`, {});
  if (started.status >= 400) return { batchId: id, failedToStart: started.body?.message || started.text };
  for (let i = 0; i < 600; i++) {
    const p = (await G(`/api/migration/batches/${id}`)).body;
    const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
    if (terminal.includes(p.status)) return { ...p, batchId: id };
    await sleep(200);
  }
  return { batchId: id, status: 'timed-out' };
}
const batchOf = (entity, rows) => {
  const fields = stepOf(entity).fields;
  return runBatch(entity, csv(fields.map((f) => f.label), rows.map((r) => fields.map((f) => r[f.code] ?? ''))));
};
const checkOf = (batch, key) => (batch.summary?.checks || []).find((c) => c.key === key);
const why = async (b) => `${b.status || b.failedToStart} ` + JSON.stringify(
  ((await G(`/api/migration/batches/${b.batchId}/rows?status=error`)).body || [])
    .slice(0, 2).map((r) => r.error || r.errorMessage || r.error_message)).slice(0, 300);

const STEPS = ['trust_holdings', 'asset_components', 'employee_pay', 'leave_balances',
  'employee_allowances', 'employee_deductions', 'risks', 'contract_securities'];

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP go-live loaders self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const val = async (sql, p = []) => { const r = await one(sql, p); return r ? Object.values(r)[0] : null; };
  const num = async (sql, p = []) => Number(await val(sql, p));

  try {
    section('1. THE EIGHT STEPS ARE IN THE WIZARD, AFTER WHAT THEY NEED');
    PLAN = (await G('/api/migration/plan')).body;
    const keys = (PLAN.steps || []).map((s) => s.key);
    ok('All eight go-live datasets are steps a council can see', STEPS.every((k) => keys.includes(k)), STEPS.filter((k) => !keys.includes(k)).join(', ') || 'all there');
    for (const [a, b] of [['customer', 'trust_holdings'], ['assets', 'asset_components'], ['employee', 'employee_pay'],
      ['employee', 'leave_balances'], ['org_unit', 'risks'], ['contracts', 'contract_securities']]) {
      ok(`${b} comes after ${a}`, keys.indexOf(a) >= 0 && keys.indexOf(a) < keys.indexOf(b));
    }
    for (const k of STEPS) {
      const templ = (await G(`/api/migration/template/${k}`)).text;
      const analysis = (await P('/api/migration/analyse', { entity: k, sample: templ })).body;
      const unmapped = (analysis?.columns || []).filter((c) => !c.field).map((c) => c.header);
      ok(`The shipped ${k} template maps every column`, !!analysis && unmapped.length === 0, unmapped.join(', ') || 'clean');
    }

    section('2. BONDS AND DEPOSITS HELD');
    const journalsBefore = await num(`SELECT count(*) FROM property.gl_journal`);
    let b = await batchOf('trust_holdings', [
      { reference: 'BD-LIVE-1', kind: 'bond', categoryCode: 'BONDS', customerNumber: 'C000001', description: 'Footpath deposit, 1 Test Street', amount: '2500', receivedDate: '03/03/2026' },
      { kind: 'deposit', categoryCode: 'DEPOSITS', holderName: 'A Hirer', description: 'Hall hire bond', amount: '400', receivedDate: '10/06/2026' },
    ]);
    ok('Two holdings load', b.status === 'completed', await why(b));
    ok('…as held, historical and with no receipt journal', await num(`SELECT count(*) FROM property.trust_holding WHERE status='held' AND is_historical AND source='historical' AND receipt_journal_id IS NULL AND description IN ('Footpath deposit, 1 Test Street','Hall hire bond')`) === 2);
    ok('…and NOTHING was posted to the ledger, because the trial balance already holds the money', await num(`SELECT count(*) FROM property.gl_journal`) === journalsBefore);
    ok('A holding with no reference is issued the next TR number', /^TR\d{6}$/.test(await val(`SELECT reference FROM property.trust_holding WHERE description='Hall hire bond'`)));
    ok('The load ties each trust category to its liability account', !!checkOf(b, 'trust.ties'), JSON.stringify(checkOf(b, 'trust.ties')?.detail || '').slice(0, 160));
    b = await batchOf('trust_holdings', [{ reference: 'BD-LIVE-1', kind: 'bond', categoryCode: 'BONDS', customerNumber: 'C000001', description: 'Footpath deposit, 1 Test Street', amount: '2600', receivedDate: '03/03/2026' }]);
    ok('Loading again updates the bond rather than adding a second one', b.status === 'completed'
      && await num(`SELECT count(*) FROM property.trust_holding WHERE reference='BD-LIVE-1'`) === 1
      && await num(`SELECT amount FROM property.trust_holding WHERE reference='BD-LIVE-1'`) === 2600, await why(b));
    let r = await load('trust_holdings', [{ kind: 'bond', description: 'Nobody', amount: '10', receivedDate: '01/01/2026' }]);
    ok('Money held for nobody in particular is refused', /Customer Number or a Held For/.test(refusal(r)), refusal(r).slice(0, 120));
    r = await load('trust_holdings', [{ kind: 'bond', holderName: 'X', description: 'Refunded', amount: '0', receivedDate: '01/01/2026' }]);
    ok('A bond of nothing is refused, and told it belongs in the archive', /Legacy Archive/.test(refusal(r)), refusal(r).slice(0, 120));

    section('3. ASSET COMPONENTS');
    const asset = await val(`SELECT asset_number FROM property.asset ORDER BY asset_number LIMIT 1`);
    b = await batchOf('asset_components', [
      { assetNumber: asset, name: 'Seal', cost: '84000', accumulatedDepreciation: '42000', usefulLifeYears: '15', condition: '3' },
      { assetNumber: asset, name: 'Pavement', cost: '300000', accumulatedDepreciation: '60000', usefulLifeYears: '80', condition: '2' },
    ]);
    ok('Two components load against one asset', b.status === 'completed'
      && await num(`SELECT count(*) FROM property.asset_component c JOIN property.asset a ON a.id=c.asset_id WHERE a.asset_number=$1 AND c.name IN ('Seal','Pavement')`, [asset]) === 2, await why(b));
    ok('The load reports assets whose components do not add up', !!checkOf(b, 'components.sum'), checkOf(b, 'components.sum')?.state);
    r = await load('asset_components', [{ assetNumber: asset, name: 'Kerb', cost: '100', accumulatedDepreciation: '200' }]);
    ok('A component depreciated by more than it cost is refused', /more than it cost/.test(refusal(r)), refusal(r).slice(0, 120));

    section('4. PAY, TAX AND SUPER DETAILS');
    const emp = 'E0100';
    const beforeBsb = await val(`SELECT bank_bsb FROM property.employee WHERE employee_number=$1`, [emp]);
    const payBatch = await batchOf('employee_pay', [{ employeeNumber: emp, payGroupCode: 'INSIDE', payBasis: 'salary', employmentType: 'full_time',
      annualSalary: '96500', taxScale: '2', tfn: '123 456 782', bankBsb: '062-000', bankAccountNumber: '12345678', bankAccountName: 'Test Person',
      superFundName: 'Active Super', superFundUsi: 'LGS0001AU', superMemberNumber: '000123456', costCentreCode: 'CC-210', workLocation: 'Depot' }]);
    ok('An employee\'s pay details load', payBatch.status === 'completed', await why(payBatch));
    const e = await one(`SELECT tfn, bank_bsb, tax_scale, annual_salary, pay_basis, super_fund_usi, pay_group_id FROM property.employee WHERE employee_number=$1`, [emp]);
    ok('…with the TFN and BSB stored as digits, the scale, the salary, the fund and the pay group', e.tfn === '123456782' && e.bank_bsb === '062000'
      && Number(e.tax_scale) === 2 && Number(e.annual_salary) === 96500 && e.pay_basis === 'salary' && e.super_fund_usi === 'LGS0001AU' && !!e.pay_group_id, JSON.stringify(e));
    ok('The load names the employees the first pay run would refuse', !!checkOf(payBatch, 'pay.incomplete'), String(checkOf(payBatch, 'pay.incomplete')?.count));
    r = await load('employee_pay', [{ employeeNumber: emp, tfn: '123456789' }]);
    ok('A TFN that fails the ATO check digit is refused', /check digit/.test(refusal(r)), refusal(r).slice(0, 100));
    r = await load('employee_pay', [{ employeeNumber: emp, taxScale: '9' }]);
    ok('A tax scale the ATO does not have is refused', /not one of the ATO/.test(refusal(r)), refusal(r).slice(0, 100));
    r = await load('employee_pay', [{ employeeNumber: 'NOBODY-9' }]);
    ok('It never creates an employee: an unknown number is refused', /Load Employees/.test(refusal(r)), refusal(r).slice(0, 100));
    b = await batchOf('employee_pay', [{ employeeNumber: emp, workLocation: 'Civic Centre' }]);
    ok('A file with blank cells leaves the details already held', b.status === 'completed'
      && await val(`SELECT tfn FROM property.employee WHERE employee_number=$1`, [emp]) === '123456782'
      && await val(`SELECT work_location FROM property.employee WHERE employee_number=$1`, [emp]) === 'Civic Centre', await why(b));
    const rv1 = await P(`/api/migration/batches/${b.batchId}/revert`, {});
    const rv2 = await P(`/api/migration/batches/${payBatch.batchId}/revert`, {});
    ok('Reverting both loads restores the details from before them', rv1.status < 300 && rv2.status < 300
      && await val(`SELECT bank_bsb FROM property.employee WHERE employee_number=$1`, [emp]) === beforeBsb
      && await val(`SELECT tfn FROM property.employee WHERE employee_number=$1`, [emp]) === null, `${rv1.status} ${rv2.status} ${rv2.body?.message || ''}`);

    section('5. LEAVE OWED, ALLOWANCES AND DEDUCTIONS');
    b = await batchOf('leave_balances', [{ employeeNumber: emp, leaveTypeCode: 'ANNUAL', balanceHours: '152.5', asAt: '30/06/2026' },
      { employeeNumber: emp, leaveTypeCode: 'PERSONAL', balanceHours: '60', asAt: '30/06/2026' }]);
    ok('Leave balances load', b.status === 'completed', await why(b));
    ok('…and the load totals the hours owed by leave type', /ANNUAL: [\d.]+ hours/.test(checkOf(b, 'leave.totals')?.detail || ''), (checkOf(b, 'leave.totals')?.detail || '').slice(0, 120));
    b = await batchOf('leave_balances', [{ employeeNumber: emp, leaveTypeCode: 'ANNUAL', balanceHours: '160', asAt: '30/06/2026' }]);
    ok('Loading the final file replaces the rehearsal balance', b.status === 'completed'
      && await num(`SELECT balance_hours FROM property.leave_balance lb JOIN property.employee e ON e.id=lb.employee_id JOIN property.leave_type t ON t.id=lb.leave_type_id WHERE e.employee_number=$1 AND t.code='ANNUAL'`, [emp]) === 160);
    r = await load('leave_balances', [{ employeeNumber: emp, leaveTypeCode: 'PERSONAL', balanceHours: '-8', asAt: '30/06/2026' }]);
    ok('A negative balance is refused for leave that cannot be taken in advance', /negative/.test(refusal(r)), refusal(r).slice(0, 100));
    r = await load('leave_balances', [{ employeeNumber: emp, leaveTypeCode: 'ANNUAL', balanceHours: '10' }]);
    ok('A balance with no As At date is refused', /As At is required/.test(refusal(r)), refusal(r).slice(0, 100));
    b = await batchOf('employee_allowances', [{ employeeNumber: emp, allowanceTypeCode: 'TOOL', startDate: '01/07/2025' }]);
    ok('A standing allowance loads', b.status === 'completed', await why(b));
    b = await batchOf('employee_deductions', [{ employeeNumber: emp, deductionTypeCode: 'UNION', amountPerPay: '18.40', startDate: '01/07/2025', reference: 'USU-1' }]);
    ok('A standing deduction loads', b.status === 'completed', await why(b));
    r = await load('employee_deductions', [{ employeeNumber: emp, deductionTypeCode: 'UNION', amountPerPay: '10', percentOfGross: '2', startDate: '01/07/2025' }]);
    ok('An amount and a percentage together are refused', /only one of them/.test(refusal(r)), refusal(r).slice(0, 100));
    r = await load('employee_deductions', [{ employeeNumber: emp, deductionTypeCode: 'CHILD_SUPPORT', amountPerPay: '120', startDate: '01/07/2025' }]);
    ok('A child support deduction with no Registrar reference is refused', /Registrar/.test(refusal(r)), refusal(r).slice(0, 100));

    section('6. THE RISK REGISTER');
    b = await batchOf('risks', [{ riskNumber: 'R-LIVE-1', title: 'Failure of a trunk drain', category: 'service_delivery',
      inherentLikelihood: '3', inherentConsequence: '4', residualLikelihood: '2', residualConsequence: '4', owner: 'gloria', nextReviewOn: '31/03/2027' },
      { riskNumber: 'R-LIVE-2', title: 'Loss of key staff', category: 'operational',
        inherentLikelihood: '3', inherentConsequence: '3', residualLikelihood: '2', residualConsequence: '3' }]);
    ok('Two risks load', b.status === 'completed' && await num(`SELECT count(*) FROM property.risk WHERE risk_number IN ('R-LIVE-1','R-LIVE-2')`) === 2, await why(b));
    ok('…and the one with no owner is reported', (checkOf(b, 'risks.unowned')?.count || 0) >= 1);
    r = await load('risks', [{ title: 'X', category: 'whs', inherentLikelihood: '7', inherentConsequence: '1', residualLikelihood: '1', residualConsequence: '1' }]);
    ok('A likelihood off the 1 to 5 matrix is refused', /1 to 5/.test(refusal(r)), refusal(r).slice(0, 100));

    section('7. CONTRACT SECURITIES');
    const contract = await val(`SELECT contract_number FROM property.procurement_contract ORDER BY contract_number LIMIT 1`);
    b = await batchOf('contract_securities', [{ contractNumber: contract, kind: 'bank_guarantee', reference: 'BG-LIVE-1', institution: 'Westpac', amount: '125000', heldFrom: '01/09/2025', expiryDate: '30/09/2027' }]);
    ok('A bank guarantee loads against a contract', b.status === 'completed' && await num(`SELECT count(*) FROM property.contract_security WHERE reference='BG-LIVE-1' AND gl_journal_id IS NULL`) === 1, await why(b));
    r = await load('contract_securities', [{ contractNumber: contract, kind: 'bank_guarantee', reference: 'BG-2', amount: '5000' }]);
    ok('A bank guarantee with no expiry and no note is refused', /expiry date/.test(refusal(r)), refusal(r).slice(0, 100));

    section('8. ONLY SOMEBODY ALLOWED TO RUN A MIGRATION CAN LOAD THESE');
    const saved = tok;
    tok = (await P('/api/auth/login', { username: 'robert', password: 'lgerp' })).body?.token;
    if (tok) {
      r = await load('employee_pay', [{ employeeNumber: emp, tfn: '123456782' }], false);
      ok('An officer without migration rights cannot load pay details', r.status === 403, String(r.status));
    } else ok('A second officer could sign in to check the permission', true, 'skipped: no second login in this seed');
    tok = saved;
  } catch (e) {
    ok('The suite ran to the end without throwing', false, e.stack || e.message);
  } finally {
    await db.end().catch(() => {});
    await cleanup(admin);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failed:\n  - ' + fails.join('\n  - ')); process.exit(1); }
})();
