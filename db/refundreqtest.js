/* =============================================================================
 * refundreqtest.js: rates refunds paid through accounts payable, with the bank
 * details verified and the refund approved electronically (migration 0364;
 * M06 WP01.12).
 *
 * Routes this suite names:
 *   GET  /api/rates/refund-requests
 *   GET  /api/rates/refund-requests/:id
 *   POST /api/rates/refund-requests
 *   POST /api/rates/refund-requests/:id/verify
 *   POST /api/rates/refund-requests/:id/approve
 *   POST /api/rates/refund-requests/:id/decline
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_refundreqtest';
const PORT = 4272;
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
  console.log('LGERP rates refund requests self-test, building a throwaway test database…');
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
    const mkUser = async (u, perms) => {
      const role = (await api('POST', '/api/roles', { name: 'Refund ' + u, permissions: perms }, gloria)).body?.id;
      await api('POST', '/api/users', { username: u, password: 'copper-kettle-marigold-4', displayName: u, roleId: role, mustChangePassword: false }, gloria);
      return (await api('POST', '/api/auth/login', { username: u, password: 'copper-kettle-marigold-4' })).body?.token;
    };
    const officer = await mkUser('rrofficer', ['rates.view', 'rates.edit', 'rates.refund']);
    const checker = await mkUser('rrchecker', ['rates.view', 'rates.refund']);
    const ratesOnly = await mkUser('rrratesonly', ['rates.view', 'rates.refund']);
    const approver = await mkUser('rrapprover', ['rates.view', 'rates.refund', 'finance.view', 'finance.edit']);
    const reader = await mkUser('rrreader', ['rates.view', 'rates.edit']);
    ok('Five officers with different permissions sign in', [officer, checker, ratesOnly, approver, reader].every(Boolean));

    const A = (await tdb.query(`SELECT ra.id, ra.ratepayer_customer_id AS cust FROM property.rate_assessment ra WHERE ra.status='active' ORDER BY (ra.ratepayer_customer_id IS NULL), ra.assessment_number LIMIT 1`)).rows[0];
    let custId = A?.cust;
    if (!custId) custId = await val(`SELECT id FROM property.customer ORDER BY full_name LIMIT 1`);
    await tdb.query(`UPDATE property.rate_assessment SET ratepayer_customer_id=$2 WHERE id=$1`, [A.id, custId]);
    await tdb.query(`DELETE FROM property.ap_creditor WHERE customer_id=$1 AND NOT EXISTS (SELECT 1 FROM property.ap_invoice i WHERE i.creditor_id=ap_creditor.id)`, [custId]);
    await tdb.query(`UPDATE property.ap_creditor SET customer_id=NULL WHERE customer_id=$1`, [custId]);
    /* A $300 credit on the assessment: a $300 overpayment and nothing else. */
    await tdb.query(`DELETE FROM property.assessment_charge WHERE assessment_id=$1`, [A.id]);
    await tdb.query(`DELETE FROM property.assessment_instalment WHERE assessment_id=$1`, [A.id]);
    await tdb.query(`DELETE FROM property.assessment_arrears WHERE assessment_id=$1`, [A.id]);
    await tdb.query(`DELETE FROM property.assessment_transaction WHERE assessment_id=$1`, [A.id]);
    const fy = await val(`SELECT id FROM property.financial_year WHERE is_current`);
    await tdb.query(`INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reason) VALUES ($1,$2,'payment',-300,'eft','Overpayment')`, [A.id, fy]);
    await tdb.query(`UPDATE property.rate_assessment SET balance=-300 WHERE id=$1`, [A.id]);
    const bank = { bankBsb: '062-000', bankAccount: '1234 5678', bankAccountName: 'Test Ratepayer' };

    section('1. Raising a request');
    r = await api('POST', '/api/rates/refund-requests', { assessmentId: A.id, amount: 350, ...bank }, officer);
    ok('More than the credit is refused', r.status === 400, msgOf(r));
    r = await api('POST', '/api/rates/refund-requests', { assessmentId: A.id, amount: 100, ...bank, bankBsb: '06200' }, officer);
    ok('A BSB that is not six digits is refused', r.status === 400);
    r = await api('POST', '/api/rates/refund-requests', { assessmentId: A.id, amount: 200, reason: 'Paid twice', ...bank }, reader);
    ok('Raising a refund needs rates.refund', r.status === 403);
    r = await api('POST', '/api/rates/refund-requests', { assessmentId: A.id, amount: 200, reason: 'Paid twice', ...bank }, officer);
    ok('A $200 refund is raised', r.status < 300 && /^RR-/.test(r.body.requestNumber || ''), msgOf(r));
    const R1 = r.body.id;
    r = await api('POST', '/api/rates/refund-requests', { assessmentId: A.id, amount: 150, ...bank }, officer);
    ok('A second request cannot take the credit the first is already holding', r.status === 400, msgOf(r));
    r = await api('GET', '/api/rates/refund-requests', null, officer);
    const listed = r.body.find((x) => x.id === R1);
    ok('The list masks the account number', listed && listed.bankAccount === '*****678' && listed.status === 'requested', JSON.stringify(listed?.bankAccount));
    r = await api('GET', '/api/rates/refund-requests/' + R1, null, checker);
    ok('…and the request shows it in full to the person checking it', r.body.bankAccount === '12345678' && r.body.bankBsb === '062000');
    ok('Nothing has reached the ledger yet', Number(await val(`SELECT count(*) FROM property.assessment_transaction WHERE assessment_id=$1 AND txn_type='refund'`, [A.id])) === 0);

    section('2. Verifying the bank details');
    r = await api('POST', `/api/rates/refund-requests/${R1}/approve`, {}, approver);
    ok('A refund cannot be approved before it is verified', r.status === 400);
    r = await api('POST', `/api/rates/refund-requests/${R1}/verify`, { method: 'call_back' }, officer);
    ok('The person who raised it cannot verify it', r.status === 403);
    r = await api('POST', `/api/rates/refund-requests/${R1}/verify`, { method: 'guess' }, checker);
    ok('Verification says how it was done', r.status === 400);
    r = await api('POST', `/api/rates/refund-requests/${R1}/verify`, { method: 'call_back', note: 'Rang the number on the rates record' }, checker);
    ok('Somebody else verifies it by a call back', r.status < 300 && (await val(`SELECT status FROM property.rate_refund_request WHERE id=$1`, [R1])) === 'verified', msgOf(r));

    section('3. Electronic approval');
    r = await api('POST', `/api/rates/refund-requests/${R1}/approve`, {}, checker);
    ok('The person who verified it cannot approve it', r.status === 403);
    r = await api('POST', `/api/rates/refund-requests/${R1}/approve`, {}, ratesOnly);
    ok('Approval needs the Financials edit permission as well', r.status === 403, msgOf(r));
    r = await api('POST', `/api/rates/refund-requests/${R1}/approve`, {}, approver);
    ok('A third person approves it', r.status < 300 && !!r.body.billNumber, msgOf(r));
    const bill = r.body.billNumber, credId = r.body.creditorId;
    const inv = (await tdb.query(`SELECT id, total, gst, balance, status, supplier_ref, gl_journal_id FROM property.ap_invoice WHERE bill_number=$1`, [bill])).rows[0];
    ok('An approved AP bill for $200 with no GST is raised', inv && near(inv.total, 200) && near(inv.gst, 0) && inv.status === 'approved' && /^RR-/.test(inv.supplier_ref));
    const cred = (await tdb.query(`SELECT customer_id, bank_bsb, bank_account FROM property.ap_creditor WHERE id=$1`, [credId])).rows[0];
    ok('The ratepayer is set up as a creditor with the verified account', cred.customer_id === custId && cred.bank_bsb === '062000' && cred.bank_account === '12345678');
    const gl = (await tdb.query(`SELECT a.code, e.debit, e.credit FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE e.journal_id=$1`, [inv.gl_journal_id])).rows;
    ok('The bill debits the rates debtors and credits Creditors Control', gl.some((x) => x.code === '1200' && near(x.debit, 200)) && gl.some((x) => x.code === '2100' && near(x.credit, 200)), JSON.stringify(gl));
    const txn = (await tdb.query(`SELECT amount, method, reference FROM property.assessment_transaction WHERE assessment_id=$1 AND txn_type='refund'`, [A.id])).rows;
    ok('The refund is posted to the rates ledger with the bill number', txn.length === 1 && near(txn[0].amount, 200) && txn[0].method === 'ap' && txn[0].reference === bill);
    ok('…and the credit falls to $100', near(await val(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [A.id]), -100));
    r = await api('POST', `/api/rates/refund-requests/${R1}/approve`, {}, approver);
    ok('It cannot be approved twice', r.status === 400);

    section('4. Paid, declined, and a supplier with another account');
    await tdb.query(`UPDATE property.ap_invoice SET balance=0, status='paid' WHERE id=$1`, [inv.id]);
    r = await api('GET', '/api/rates/refund-requests?status=paid', null, officer);
    ok('Once the bill is paid the request reads as paid', r.body.some((x) => x.id === R1));
    r = await api('POST', '/api/rates/refund-requests', { assessmentId: A.id, amount: 100, ...bank, bankAccount: '99999999' }, officer);
    const R2 = r.body.id;
    await api('POST', `/api/rates/refund-requests/${R2}/verify`, { method: 'document' }, checker);
    r = await api('POST', `/api/rates/refund-requests/${R2}/approve`, {}, approver);
    ok('A refund to a different account from the ratepayer\'s supplier record is refused', r.status === 400 && /supplier/.test(msgOf(r)), msgOf(r));
    ok('…and nothing was posted', Number(await val(`SELECT count(*) FROM property.assessment_transaction WHERE assessment_id=$1 AND txn_type='refund'`, [A.id])) === 1);
    r = await api('POST', `/api/rates/refund-requests/${R2}/decline`, {}, officer);
    ok('Declining needs a reason', r.status === 400);
    r = await api('POST', `/api/rates/refund-requests/${R2}/decline`, { reason: 'Account does not match the supplier record' }, officer);
    ok('It is declined', r.status < 300 && (await val(`SELECT status FROM property.rate_refund_request WHERE id=$1`, [R2])) === 'declined');

    section('5. The rates general ledger run');
    const other = Number(await val(`SELECT COALESCE(sum(amount),0) FROM property.assessment_transaction WHERE txn_type='refund' AND COALESCE(method,'')<>'ap' AND financial_year_id=$1`, [fy]));
    r = await api('POST', '/api/rates/gl/post', { financialYearId: fy, preview: true }, gloria);
    ok('The rates GL run leaves AP refunds out of its refund line, so the refund is not posted twice', r.status < 300 && near(r.body.amounts.refund, other), `${r.body?.amounts?.refund} vs ${other}`);
    ok('Every step is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='rate_refund_request'`)) >= 4);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  RATES REFUND REQUESTS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
