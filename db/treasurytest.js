/* =============================================================================
 * treasurytest.js: reserves (transfers posted, reserve to reserve, interest,
 * budget, the WA cash-backed reserves statement), AP payments from a chosen
 * bank account, and retentions paid back through AP (migrations 0374, 0375;
 * M07 WP02.14, WP02.17, WP02.18).
 *
 * Routes this suite names:
 *   POST /api/reserves/transfer-between
 *   PUT  /api/reserves/budget
 *   GET  /api/reserves/statement
 *   GET  /api/reserves/statement.xlsx
 *   POST /api/reserves/:id/interest
 *   POST /api/reserves/:id/transfer
 *   POST /api/contracts/securities/:id/release
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_treasurytest';
const PORT = 4283;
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
  console.log('LGERP treasury self-test, building a throwaway test database…');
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
    const glBal = async (code) => Number(await val(`SELECT COALESCE(sum(e.credit - e.debit),0) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' WHERE a.code=$1`, [code]));
    await tdb.query(`INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order) VALUES ('1160','Reserve Investments','asset','debit',false,22), ('1120','Trust Bank Account','asset','debit',false,21) ON CONFLICT (code) DO NOTHING`);

    section('1. Reserves: transfers posted to the ledger');
    const mk = async (name, type, cash) => (await api('POST', '/api/reserves', { name, reserveType: type, openingBalance: 0, purpose: `${name} purpose`, cashAccountCode: cash, ltfpReference: 'LTFP-2027' }, gloria)).body.id;
    const PLANT = await mk('Plant replacement reserve', 'internal', '1160');
    const BUILD = await mk('Building reserve', 'internal', null);
    const g3300 = await glBal('3300'), g1160 = -(await glBal('1160'));
    r = await api('POST', `/api/reserves/${PLANT}/transfer`, { movementType: 'transfer_to', amount: 100000, reason: 'Budget transfer' }, gloria);
    ok('A transfer to a reserve posts its appropriation', r.status < 300 && !!r.body.journalId && near((await glBal('3300')) - g3300, 100000), msgOf(r));
    ok('…and moves the cash into the reserve\'s own investment account', near(-(await glBal('1160')) - g1160, 100000));
    r = await api('POST', `/api/reserves/${BUILD}/transfer`, { movementType: 'transfer_from', amount: 10 }, gloria);
    ok('A reserve cannot be drawn below nothing', r.status === 400);

    section('2. Reserve to reserve');
    r = await api('POST', '/api/reserves/transfer-between', { fromId: PLANT, toId: BUILD, amount: 30000 }, gloria);
    ok('A transfer between reserves needs its reason', r.status === 400);
    r = await api('POST', '/api/reserves/transfer-between', { fromId: PLANT, toId: BUILD, amount: 500000, reason: 'Too much' }, gloria);
    ok('…and cannot take more than the reserve holds', r.status === 400);
    r = await api('POST', '/api/reserves/transfer-between', { fromId: PLANT, toId: BUILD, amount: 30000, reason: 'Council resolution 2026/114' }, gloria);
    ok('Money moves straight from one reserve to the other, with one journal', r.status === 200 && !!r.body.journalId, msgOf(r));
    ok('…both movements carry the journal', Number(await val(`SELECT count(*) FROM property.reserve_movement WHERE journal_id=$1`, [r.body.journalId])) === 2);
    ok('…and the cash leaves the plant reserve\'s investment account', near(-(await glBal('1160')) - g1160, 70000));

    section('3. Interest, budget and the statement');
    r = await api('POST', `/api/reserves/${PLANT}/interest`, { amount: 2100 }, gloria);
    ok('Interest is allocated to a reserve', r.status === 200 && !!r.body.journalId);
    const fy = await val(`SELECT id FROM property.financial_year WHERE is_current`);
    r = await api('PUT', '/api/reserves/budget', { yearId: fy, lines: [{ reserveId: PLANT, transfersTo: 120000, transfersFrom: 20000, interest: 2500 }] }, gloria);
    ok('The year\'s budgeted transfers and interest are set', r.status < 300);
    r = await api('GET', `/api/reserves/statement?yearId=${fy}`, null, gloria);
    const p = r.body.rows?.find((x) => x.name === 'Plant replacement reserve');
    ok('The cash-backed reserves statement has budget against actual for each movement', p && near(p.budgetTo, 120000) && near(p.actualTo, 100000) && near(p.budgetFrom, 20000) && near(p.actualFrom, 30000) && near(p.actualInterest, 2100), JSON.stringify(p));
    ok('…the closing balance budget against actual, and the prior year column', p && near(p.budgetClosing, 102500) && near(p.actualClosing, 72100) && 'priorYearClosing' in p && p.cashBacked === true && /LTFP-2027/.test(p.links));
    const x = await fetch(BASE + `/api/reserves/statement.xlsx?yearId=${fy}`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
    ok('…and downloads as Excel', x.status === 200 && Buffer.from(await x.arrayBuffer()).slice(0, 2).toString() === 'PK');
    r = await api('GET', '/api/reserves/reconciliation', null, gloria);
    ok('The reserves still reconcile in the same way', r.status === 200 && 'internal' in r.body);

    section('4. Paying from a chosen bank account');
    const cred = (await api('POST', '/api/ap/creditors', { name: 'Bond Refund Payee', abn: '13008421761', bankBsb: '036000', bankAccount: '11112222', bankAccountName: 'Payee' }, gloria)).body.id;
    const bill = (await api('POST', '/api/ap/bills', { creditorId: cred, lines: [{ description: 'Bond refund', amount: 500, taxable: false, expenseAccountCode: '2500' }] }, gloria)).body;
    r = await api('POST', '/api/ap/payments', { creditorId: cred, amount: 500, bankAccountCode: '4100' }, gloria);
    ok('A payment cannot be made from an account that is not a bank or cash account', r.status === 400);
    const t0 = await glBal('1120'), b0 = await glBal('1100');
    r = await api('POST', '/api/ap/payments', { creditorId: cred, amount: 500, bankAccountCode: '1120', allocations: [{ invoiceId: bill.id, amount: 500 }] }, gloria);
    ok('A bond refund is paid from the trust bank account', r.status < 300 && near((await glBal('1120')) - t0, 500) && near((await glBal('1100')) - b0, 0), msgOf(r));
    ok('…and the payment records the account', (await val(`SELECT bank_account_code FROM property.ap_payment WHERE creditor_id=$1 ORDER BY created_at DESC LIMIT 1`, [cred])) === '1120');

    section('5. Retentions paid back through AP');
    const contractor = (await api('POST', '/api/ap/creditors', { name: 'Civil Works Pty Ltd', abn: '51824753556', bankBsb: '036000', bankAccount: '33334444', bankAccountName: 'Civil' }, gloria)).body.id;
    const k = await val(`INSERT INTO property.procurement_contract (contract_number, title, contractor_creditor_id, contractor_name, value, status) VALUES ('C-RET-1','Drainage upgrade',$1,'Civil Works Pty Ltd',200000,'active') RETURNING id`, [contractor]);
    const sec = (await api('POST', '/api/contracts/securities-save', { contractId: k, kind: 'retention', amount: 10000, heldAccountCode: '2500' }, gloria)).body.id;
    const gb = (await api('POST', '/api/contracts/securities-save', { contractId: k, kind: 'bank_guarantee', amount: 5000 }, gloria)).body.id;
    r = await api('POST', `/api/contracts/securities/${gb}/release`, { payThroughAp: true }, gloria);
    ok('A bank guarantee is returned, not paid', r.status === 400);
    r = await api('POST', `/api/contracts/securities/${sec}/release`, { amount: 5000, payThroughAp: true, note: 'Half at practical completion' }, gloria);
    ok('Half the retention is released and paid back as an AP bill to the contractor', r.status < 300 && r.body.partial === true && !!r.body.billNumber, msgOf(r));
    const rb = (await tdb.query(`SELECT i.total, l.expense_account_id FROM property.ap_invoice i JOIN property.ap_invoice_line l ON l.invoice_id=i.id WHERE i.bill_number=$1`, [r.body.billNumber])).rows[0];
    ok('…for $5,000 against the account the retention was held in', near(rb.total, 5000) && rb.expense_account_id === await val(`SELECT id FROM property.gl_account WHERE code='2500'`));
    ok('…and the rest is still held', near(await val(`SELECT amount FROM property.contract_security WHERE id=$1`, [sec]), 5000));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  TREASURY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
