/* =============================================================================
 * heldchangestest.js: changes held for approval before they are made
 * (migration 0329; WP04.08 payroll master data, WP04.09 positions, WP04.11
 * capitalisation, WP04.20 write-offs, WP04.21 supplier bank details).
 *
 * Routes this suite names:
 *   GET   /api/approvals/settings
 *   PATCH /api/approvals/settings
 *   GET   /api/approvals/inbox
 *   POST  /api/approvals/:id/approve
 *   POST  /api/approvals/:id/decline
 *   POST  /api/approvals/:id/return
 *   POST  /api/approvals/:id/withdraw
 *   GET   /api/approvals/held/:kind/:recordId
 *   POST  /api/org/employees
 *   GET   /api/org/employees/:id
 *   POST  /api/org/positions
 *   POST  /api/ap/creditors
 *   POST  /api/ar/debtors
 *   POST  /api/ar/invoices
 *   POST  /api/ar/invoices/:id/writeoff
 *   GET   /api/assets/classes
 *   POST  /api/assets/wip
 *   POST  /api/assets/:id/wip-cost
 *   POST  /api/assets/:id/capitalise
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_heldchangestest';
const PORT = 4179;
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
  console.log('LGERP held changes self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' },
      stdio: process.env.HC_API_LOG ? ['ignore', require('fs').openSync(process.env.HC_API_LOG, 'w'), require('fs').openSync(process.env.HC_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);

    const role = (await api('POST', '/api/roles', { name: 'HC officer', permissions: ['people.view', 'people.edit', 'finance.view', 'finance.edit', 'assets.view', 'assets.edit'] }, gloria)).body?.id;
    async function officer(username, employeeNumber) {
      await api('POST', '/api/users', { username, password: 'copper-kettle-marigold-4', displayName: username, roleId: role, mustChangePassword: false }, gloria);
      const uid = await val(`SELECT id::text FROM platform.app_user WHERE username=$1`, [username]);
      if (employeeNumber) await tdb.query(`UPDATE property.employee SET app_user_id=$1 WHERE employee_number=$2`, [uid, employeeNumber]);
      return (await api('POST', '/api/auth/login', { username, password: 'copper-kettle-marigold-4' })).body?.token || null;
    }
    const sam = await officer('hc_sam', 'E0113');        // Finance Systems Officer, reports to Manager Finance
    const angela = await officer('hc_angela', 'E0100');  // Manager Finance
    const nobody = await officer('hc_nobody', null);     // no staff profile
    ok('Three officers sign in', !!(sam && angela && nobody));
    const MAI = await val(`SELECT id::text FROM property.employee WHERE employee_number='E0112'`);
    const P_MGR_FIN = await val(`SELECT id::text FROM property.position WHERE position_number='P0100'`);

    // ---------------------------------------------------------------------
    section('1. Every control ships off, and only the paths permission turns one on');
    let st = (await api('GET', '/api/approvals/settings', null, gloria)).body;
    ok('Nothing is held by default', st?.hold && !st.hold.payrollChange && !st.hold.positionChange && !st.hold.supplierBank && !st.hold.capitalisation && st.hold.writeOffOver === null, JSON.stringify(st?.hold));
    ok('An officer without the paths permission cannot switch one on', (await api('PATCH', '/api/approvals/settings', { hold: { payrollChange: true } }, sam)).status === 403);
    ok('A negative write-off amount is refused', (await api('PATCH', '/api/approvals/settings', { hold: { writeOffOver: -5 } }, gloria)).status === 400);
    let r = await api('POST', '/api/org/employees', { id: MAI, firstName: 'Mai', lastName: 'Nguyen', bankBsb: '062-001', bankAccountNumber: '11112222', bankAccountName: 'M NGUYEN' }, sam);
    ok('Switched off, a bank change is written straight away', r.status < 300 && !r.body?.held, msgOf(r));
    st = (await api('PATCH', '/api/approvals/settings', { hold: { payrollChange: true, positionChange: true, supplierBank: true, capitalisation: true, writeOffOver: 500 } }, gloria)).body;
    ok('The administrator switches all five on', st?.hold?.payrollChange && st.hold.positionChange && st.hold.supplierBank && st.hold.capitalisation && st.hold.writeOffOver === 500, JSON.stringify(st?.hold));
    st = (await api('PATCH', '/api/approvals/settings', { hold: { capitalisation: true } }, gloria)).body;
    ok('Changing one leaves the others as they were', st?.hold?.payrollChange && st.hold.writeOffOver === 500);

    // ---------------------------------------------------------------------
    section('2. Payroll master data (WP04.08)');
    r = await api('POST', '/api/org/employees', { id: MAI, firstName: 'Mai', lastName: 'Nguyen-Smith', bankBsb: '062-999', bankAccountNumber: '99998888', bankAccountName: 'M NGUYEN' }, sam);
    ok('A bank change is held, and says under which request', r.status < 300 && /^APR-/.test(r.body?.held?.reference || '') && r.body.held.changed.includes('bankAccountNumber'), msgOf(r) || JSON.stringify(r.body));
    const payHeld = r.body?.held;
    let emp = await one(`SELECT last_name, bank_bsb, bank_account_number FROM property.employee WHERE id=$1`, [MAI]);
    ok('…the bank details are unchanged until it is approved', emp.bank_bsb === '062-001' && emp.bank_account_number === '11112222', JSON.stringify(emp));
    ok('…while the rest of the save (the name) is written', emp.last_name === 'Nguyen-Smith');
    ok('The name was not in the change; only the bank number and BSB were', !payHeld?.changed?.includes('bankAccountName') && payHeld?.changed?.includes('bankBsb'), JSON.stringify(payHeld?.changed));
    const reqRow = await one(`SELECT kind, approver_position_id::text AS p FROM property.approval_request WHERE id=$1`, [payHeld?.approvalId]);
    ok('It goes to the raiser\'s manager as a payroll details change', reqRow?.kind === 'payroll_change' && reqRow?.p === P_MGR_FIN, JSON.stringify(reqRow));
    const inbox = (await api('GET', '/api/approvals/inbox?scope=mine', null, angela)).body || [];
    const item = inbox.find((a) => a.id === payHeld?.approvalId);
    ok('The approver sees what changes, now and would be', !!item?.change && 'bankBsb' in item.change.before && 'bankBsb' in item.change.after, JSON.stringify(item?.change));
    ok('…with account numbers masked to their last three digits', item?.change?.before?.bankAccountNumber === '•••222' && item?.change?.after?.bankAccountNumber === '•••888', JSON.stringify(item?.change));
    ok('The record says a change is waiting', ((await api('GET', `/api/approvals/held/payroll_change/${MAI}`, null, sam)).body || {}).reference === payHeld?.reference);
    r = await api('POST', '/api/org/employees', { id: MAI, firstName: 'Mai', lastName: 'Nguyen-Smith', annualSalary: 90000, payBasis: 'salary' }, sam);
    ok('A second payroll change to the same person is refused while one waits, naming it', r.status === 400 && r.text.includes(payHeld?.reference), msgOf(r));
    ok('The raiser cannot approve it', (await api('POST', `/api/approvals/${payHeld?.approvalId}/approve`, {}, sam)).status === 403);
    r = await api('POST', `/api/approvals/${payHeld?.approvalId}/return`, { note: 'Check the BSB' }, angela);
    ok('A held change cannot be returned to be edited', r.status === 400, msgOf(r));
    r = await api('POST', `/api/approvals/${payHeld?.approvalId}/approve`, {}, angela);
    ok('The manager approves it', r.status < 300 && r.body?.changesApplied === 1, msgOf(r) || JSON.stringify(r.body));
    emp = await one(`SELECT bank_bsb, bank_account_number FROM property.employee WHERE id=$1`, [MAI]);
    ok('…and the new bank details are in force', emp.bank_bsb === '062-999' && emp.bank_account_number === '99998888', JSON.stringify(emp));
    ok('…and the held change is marked applied, by whom', (await val(`SELECT status FROM property.held_change WHERE approval_id=$1`, [payHeld?.approvalId])) === 'applied');
    r = await api('POST', '/api/org/employees', { id: MAI, firstName: 'Mai', lastName: 'Nguyen-Smith', bankBsb: '062-999', bankAccountNumber: '99998888', bankAccountName: 'M NGUYEN' }, sam);
    ok('A save that changes no pay details is not held', r.status < 300 && !r.body?.held, JSON.stringify(r.body));
    r = await api('POST', '/api/org/employees', { id: MAI, firstName: 'Mai', lastName: 'Nguyen-Smith', bankBsb: '062-000' }, nobody);
    ok('An officer with no staff profile is told the change has nowhere to go, and nothing is written', r.status === 400 && /staff profile/.test(msgOf(r))
      && (await val(`SELECT bank_bsb FROM property.employee WHERE id=$1`, [MAI])) === '062-999', msgOf(r));

    // ---------------------------------------------------------------------
    section('3. Position changes (WP04.09)');
    const p112 = await one(`SELECT id::text, title, fte, grade, step, purchase_limit, reports_to_id::text AS reports FROM property.position WHERE position_number='P0112'`);
    const posDto = { id: p112.id, title: p112.title, grade: p112.grade, step: p112.step, purchaseLimit: Number(p112.purchase_limit), reportsToId: p112.reports };
    r = await api('POST', '/api/org/positions', { ...posDto, fte: 0.6 }, sam);
    ok('Changing an FTE is held', r.status < 300 && r.body?.held?.changed?.includes('FTE'), msgOf(r) || JSON.stringify(r.body));
    const posHeld = r.body?.held;
    ok('…and only the FTE is reported as changing', JSON.stringify(posHeld?.changed) === JSON.stringify(['FTE']), JSON.stringify(posHeld?.changed));
    ok('…the position is unchanged meanwhile', Number(await val(`SELECT fte FROM property.position WHERE id=$1`, [p112.id])) === Number(p112.fte));
    r = await api('POST', `/api/approvals/${posHeld?.approvalId}/decline`, { note: 'Not funded' }, angela);
    ok('Declined', r.status < 300, msgOf(r));
    ok('…it never applies', Number(await val(`SELECT fte FROM property.position WHERE id=$1`, [p112.id])) === Number(p112.fte)
      && (await val(`SELECT status FROM property.held_change WHERE approval_id=$1`, [posHeld?.approvalId])) === 'declined');
    r = await api('POST', '/api/org/positions', { ...posDto }, sam);
    ok('A save that changes nothing is saved, not held', r.status < 300 && !r.body?.held, JSON.stringify(r.body));
    r = await api('POST', '/api/org/positions', { ...posDto, purchaseLimit: 25000 }, sam);
    ok('Raising a financial delegation is held', !!r.body?.held && r.body.held.changed.includes('Financial delegation'), JSON.stringify(r.body));
    r = await api('POST', `/api/approvals/${r.body?.held?.approvalId}/approve`, {}, angela);
    ok('…and applied on approval', r.status < 300 && Number(await val(`SELECT purchase_limit FROM property.position WHERE id=$1`, [p112.id])) === 25000, msgOf(r));
    r = await api('POST', '/api/org/positions', { title: 'HC new position', reportsToId: P_MGR_FIN }, sam);
    ok('Creating a new position is not held (only changes to existing ones are)', r.status < 300 && !r.body?.held, JSON.stringify(r.body));

    // ---------------------------------------------------------------------
    section('4. Supplier bank details, a second person (WP04.21)');
    r = await api('POST', '/api/ap/creditors', { name: 'HC Plumbing', categoryCode: 'CONTRACTOR', termsDays: 30, paymentMethod: 'eft', bankBsb: '062-000', bankAccount: '12345678', bankAccountName: 'HC PLUMBING' }, sam);
    const credId = r.body?.id;
    ok('A new supplier with bank details is created as usual', r.status < 300 && !!credId, msgOf(r));
    r = await api('POST', '/api/ap/creditors', { id: credId, name: 'HC Plumbing Pty Ltd', categoryCode: 'CONTRACTOR', termsDays: 30, paymentMethod: 'eft', bankBsb: '033-000', bankAccount: '87654321', bankAccountName: 'HC PLUMBING' }, sam);
    ok('Changing its bank account is held', r.status < 300 && !!r.body?.held, msgOf(r) || JSON.stringify(r.body));
    const bankHeld = r.body?.held;
    let cred = await one(`SELECT name, bank_bsb, bank_account FROM property.ap_creditor WHERE id=$1`, [credId]);
    ok('…payments keep going to the account on file', cred.bank_bsb === '062-000' && cred.bank_account === '12345678', JSON.stringify(cred));
    ok('…while the new name is saved', cred.name === 'HC Plumbing Pty Ltd');
    ok('Withdrawing needs a reason', (await api('POST', `/api/approvals/${bankHeld?.approvalId}/withdraw`, {}, sam)).status === 400);
    ok('Somebody else cannot withdraw it', (await api('POST', `/api/approvals/${bankHeld?.approvalId}/withdraw`, { reason: 'x' }, angela)).status === 403);
    r = await api('POST', `/api/approvals/${bankHeld?.approvalId}/withdraw`, { reason: 'Supplier rang back: the email asking for this was not from them' }, sam);
    ok('The raiser withdraws it', r.status < 300, msgOf(r));
    ok('…it is withdrawn, and never applied', (await val(`SELECT status FROM property.held_change WHERE approval_id=$1`, [bankHeld?.approvalId])) === 'withdrawn'
      && (await val(`SELECT bank_account FROM property.ap_creditor WHERE id=$1`, [credId])) === '12345678');
    r = await api('POST', '/api/ap/creditors', { id: credId, name: 'HC Plumbing Pty Ltd', categoryCode: 'CONTRACTOR', termsDays: 30, paymentMethod: 'eft', bankBsb: '033-000', bankAccount: '87654321', bankAccountName: 'HC PLUMBING' }, sam);
    r = await api('POST', `/api/approvals/${r.body?.held?.approvalId}/approve`, {}, angela);
    ok('Raised again and approved by a second person, it applies', r.status < 300 && (await val(`SELECT bank_account FROM property.ap_creditor WHERE id=$1`, [credId])) === '87654321', msgOf(r));

    // ---------------------------------------------------------------------
    section('5. Write-offs at or over an amount (WP04.20)');
    const debtorId = (await api('POST', '/api/ar/debtors', { name: 'HC Sporting Club', categoryCode: 'HIRE', termsDays: 14 }, gloria)).body?.id;
    const inv = (await api('POST', '/api/ar/invoices', { debtorId, description: 'Facility hire', lines: [{ description: 'Hall hire', quantity: 1, unitPrice: 1200, taxable: false }] }, gloria)).body;
    ok('An invoice of $1,200 to write off', !!inv?.id, JSON.stringify(inv).slice(0, 120));
    r = await api('POST', `/api/ar/invoices/${inv.id}/writeoff`, { amount: 100 }, gloria);
    ok('Under the amount, a write-off posts straight away', r.status < 300 && Number(r.body?.writtenOff) === 100 && !r.body?.held, msgOf(r) || JSON.stringify(r.body));
    r = await api('POST', `/api/ar/invoices/${inv.id}/writeoff`, { amount: 800, reason: 'Club wound up' }, sam);
    ok('At or over it, the write-off is held at its amount', r.status < 300 && !!r.body?.held && Number(r.body?.toWriteOff) === 800, msgOf(r) || JSON.stringify(r.body));
    const woHeld = r.body?.held;
    ok('…the invoice is unchanged meanwhile', Number(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [inv.id])) === 1100);
    ok('…and it is routed by value, as a write-off', (await val(`SELECT kind FROM property.approval_request WHERE id=$1`, [woHeld?.approvalId])) === 'write_off'
      && Number(await val(`SELECT amount FROM property.approval_request WHERE id=$1`, [woHeld?.approvalId])) === 800);
    r = await api('POST', `/api/approvals/${woHeld?.approvalId}/approve`, {}, angela);
    ok('Approved, it posts', r.status < 300 && Number(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [inv.id])) === 300, msgOf(r));
    ok('…with its journal', Number(await val(`SELECT count(*)::int FROM property.ar_transaction WHERE invoice_id=$1 AND txn_type='adjustment'`, [inv.id])) === 2);

    // ---------------------------------------------------------------------
    section('6. Capitalisation as a reviewed step (WP04.11)');
    const classes = (await api('GET', '/api/assets/classes', null, gloria)).body || [];
    const cls = classes.find((x) => x.isDepreciable) || classes[0];
    const wip = (await api('POST', '/api/assets/wip', { name: 'HC Depot Rebuild (WIP)', classId: cls?.classId || cls?.id, description: 'Under construction' }, gloria)).body;
    ok('A work-in-progress asset', !!wip?.id, JSON.stringify(wip).slice(0, 120));
    await api('POST', `/api/assets/${wip.id}/wip-cost`, { amount: 40000, description: 'Progress claim 1' }, gloria);
    r = await api('POST', `/api/assets/${wip.id}/capitalise`, {}, sam);
    ok('Capitalising is proposed, at the cost to date', r.status < 300 && !!r.body?.held && Number(r.body?.proposed) === 40000, msgOf(r) || JSON.stringify(r.body));
    const capHeld = r.body?.held;
    ok('…and nothing posts yet', (await val(`SELECT status FROM property.asset WHERE id=$1`, [wip.id])) === 'under_construction');
    await api('POST', `/api/assets/${wip.id}/wip-cost`, { amount: 5000, description: 'Progress claim 2' }, gloria);
    r = await api('POST', `/api/approvals/${capHeld?.approvalId}/approve`, {}, angela);
    ok('Cost added after the review: approving it is refused, saying why', r.status === 400 && /cost has changed/.test(msgOf(r)), msgOf(r));
    ok('…and nothing was approved', (await val(`SELECT status FROM property.approval_request WHERE id=$1`, [capHeld?.approvalId])) === 'pending');
    await api('POST', `/api/approvals/${capHeld?.approvalId}/decline`, { note: 'Propose again at the new cost' }, angela);
    r = await api('POST', `/api/assets/${wip.id}/capitalise`, {}, sam);
    ok('Proposed again at the current cost', !!r.body?.held && Number(r.body?.proposed) === 45000, JSON.stringify(r.body));
    r = await api('POST', `/api/approvals/${r.body?.held?.approvalId}/approve`, {}, angela);
    ok('Approved, it capitalises', r.status < 300 && (await val(`SELECT status FROM property.asset WHERE id=$1`, [wip.id])) === 'active', msgOf(r));

    // ---------------------------------------------------------------------
    section('7. The trail');
    ok('Every held change is in the audit trail', Number(await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_table='held_change'`)) >= 8);
    st = (await api('PATCH', '/api/approvals/settings', { hold: { payrollChange: false, positionChange: false, supplierBank: false, capitalisation: false, writeOffOver: null } }, gloria)).body;
    r = await api('POST', '/api/org/employees', { id: MAI, firstName: 'Mai', lastName: 'Nguyen-Smith', bankBsb: '062-123' }, sam);
    ok('Switched off again, changes are written as they always were', r.status < 300 && !r.body?.held && (await val(`SELECT bank_bsb FROM property.employee WHERE id=$1`, [MAI])) === '062-123', msgOf(r));
  } catch (e) {
    ok('The suite ran to the end without an exception', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e));
  } finally {
    console.log('\n==================================================');
    console.log(`  HELD CHANGES RESULT:  ${pass} passed,  ${fail} failed`);
    if (fails.length) for (const f of fails) console.log('  ❗ ' + f);
    console.log('==================================================');
    await cleanup(admin);
    process.exit(fail ? 1 : 0);
  }
})();
