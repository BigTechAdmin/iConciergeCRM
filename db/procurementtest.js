/* =============================================================================
 * LGERP Procurement & Purchasing self-test.
 *
 * Builds a throwaway database, then proves the spend-control chain end to end:
 *   • requisition → submit → approve → convert to a purchase order;
 *   • approving a PO RESERVES budget (a gl_commitment per line);
 *   • the requisition-required and dual-approval thresholds are enforced;
 *   • goods receipt records delivery; 3-way match refuses to invoice more than
 *     received and refuses a price beyond tolerance;
 *   • a valid match posts an AP bill (GL balances) and LIQUIDATES the commitment;
 *   • closing/cancelling a PO releases the remaining commitment;
 *   • open commitments can be carried forward to the next financial year.
 *
 * Run it with Test.bat (recommended) or:  node procurementtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_proctest';
const PORT = 4117;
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
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  console.log('LGERP Procurement self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const tdb = quietPool({ connectionString: testUrl.toString() });
  /* This suite approves requisitions directly in Procurement. Build 48 sends them
     through Approvals by default (tested in mlr46test and mlr48test). */
  await tdb.query(`UPDATE property.procurement_settings SET requisition_approval=false WHERE id=1`);
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  /* RAISING AND APPROVING ARE TWO PEOPLE (migration 0327), and the approver's
     delegation has to cover the value. Gloria raises; the Manager Finance on
     the demo chart (a $100,000 delegation) approves. db/approvalstest.js is
     where the refusals themselves are tested. */
  const apprRole = (await P('/api/roles', { name: 'Finance Manager (fixture)', permissions: ['procurement.view', 'procurement.edit', 'procurement.approve'] })).body?.id;
  await P('/api/users', { username: 'finmgr', password: 'finmgr234', displayName: 'Manager Finance', roleId: apprRole, mustChangePassword: false });
  await tdb.query(`UPDATE property.employee SET app_user_id=(SELECT id FROM platform.app_user WHERE username='finmgr') WHERE employee_number='E0100'`);
  const mgrTok = (await api('POST', '/api/auth/login', { username: 'finmgr', password: 'finmgr234' })).body?.token;
  const A = (p, b) => api('POST', p, b, mgrTok);
  const openCommit = async (poId) => Number((await tdb.query(`SELECT COALESCE(sum(amount),0) c FROM property.gl_commitment WHERE purchase_order_id=$1 AND status='open'`, [poId])).rows[0].c);

  try {
    section('1. Settings & reference data');
    const cfg = (await G('/api/procurement/settings')).body || {};
    ok('Procurement settings expose the control thresholds', 'requisitionRequiredOver' in cfg && 'dualApprovalOver' in cfg && 'matchTolerancePercent' in cfg);
    const creditors = (await G('/api/procurement/creditors')).body || [];
    const accounts = (await G('/api/procurement/accounts')).body || [];
    const creditorId = creditors[0]?.id;
    const acc = (code) => accounts.find((a) => a.code === code)?.id;
    ok('Suppliers and expense accounts are available to procurement', creditors.length >= 1 && accounts.length >= 1 && !!acc('5810'));

    section('2. Requisition → submit → approve → convert to a PO');
    let r = await P('/api/procurement/requisitions', { title: 'Depot consumables', lines: [{ description: 'Safety gloves', quantity: 10, unitPrice: 100, accountId: acc('5810') }] });
    const reqId = r.body?.id;
    ok('Create a requisition', !!reqId);
    ok('Requisition can be submitted', (await P(`/api/procurement/requisitions/${reqId}/submit`)).status < 300);
    ok('Requisition can be approved', (await A(`/api/procurement/requisitions/${reqId}/approve`)).status < 300);
    r = await P(`/api/procurement/requisitions/${reqId}/convert`, { creditorId });
    const convPoId = r.body?.id;
    ok('An approved requisition converts to a draft purchase order', !!convPoId);
    ok('The requisition is now marked converted', (await G(`/api/procurement/requisitions/${reqId}`)).body?.status === 'converted');

    section('3. Approving a PO reserves budget (commitment)');
    r = await P('/api/procurement/orders', { creditorId, lines: [{ description: 'Road base', quantity: 100, unitPrice: 40, accountId: acc('5810') }] });
    const poId = r.body?.id;   // net 4000, total 4400 (under the $5000 requisition threshold)
    ok('Create a draft purchase order', !!poId);
    ok('No commitment exists before approval', (await openCommit(poId)) === 0);
    ok('Approve the PO', (await A(`/api/procurement/orders/${poId}/approve`)).status < 300);
    let po = (await G(`/api/procurement/orders/${poId}`)).body;
    ok('Approved PO reserves a commitment for its line (net of GST)', po.status === 'approved' && near(po.lines[0].committed, 4000) && near(await openCommit(poId), 4000), `committed ${po.lines?.[0]?.committed}`);
    const budg = (await G('/api/procurement/budget-availability')).body || {};
    ok('Budget availability reflects the new commitment', (budg.accounts || []).some((a) => a.code === '5810' && n(a.committed) >= 4000));

    section('4. The requisition-required threshold is enforced');
    r = await P('/api/procurement/orders', { creditorId, lines: [{ description: 'Big spend', quantity: 60, unitPrice: 100, accountId: acc('5810') }] }); // total 6600 > 5000
    const bigNoReqId = r.body?.id;
    ok('A PO over the threshold without a requisition is refused approval', (await A(`/api/procurement/orders/${bigNoReqId}/approve`)).status >= 400);
    await P(`/api/procurement/orders/${bigNoReqId}/cancel`, { reason: 'test' });

    section('5. Dual approval above the threshold needs a second, different approver');
    // a requisition-sourced high-value PO (so the requisition rule passes)
    r = await P('/api/procurement/requisitions', { title: 'Fleet purchase', lines: [{ description: 'Tipper truck', quantity: 1, unitPrice: 60000, accountId: acc('5810') }] });
    const bigReq = r.body?.id;
    await P(`/api/procurement/requisitions/${bigReq}/submit`);
    await A(`/api/procurement/requisitions/${bigReq}/approve`);
    const bigPoId = (await P(`/api/procurement/requisitions/${bigReq}/convert`, { creditorId })).body?.id;   // total 66000 > 50000
    r = await A(`/api/procurement/orders/${bigPoId}/approve`);
    ok('First approval of a high-value PO parks it awaiting a second approval', r.body?.status === 'pending_second' && r.body?.needsSecondApproval === true);
    ok('The same approver cannot give the second approval', (await A(`/api/procurement/orders/${bigPoId}/approve`)).status >= 400);
    // a second officer with approval rights
    const roleId = (await P('/api/roles', { name: 'Procurement Approver', permissions: ['procurement.view', 'procurement.edit', 'procurement.approve'] })).body?.id;
    // See the note in srtest: a fixture that signs straight in opts out of the
    // forced first-password change, which is tested where it belongs.
    await P('/api/users', { username: 'buyer2', password: 'buyer234', displayName: 'Second Approver', roleId, mustChangePassword: false });
    const tok2 = (await api('POST', '/api/auth/login', { username: 'buyer2', password: 'buyer234' })).body?.token;
    const r2 = await api('POST', `/api/procurement/orders/${bigPoId}/approve`, {}, tok2);
    ok('A different approver completes the second approval', r2.status < 300 && r2.body?.status === 'approved');
    ok('The high-value PO now carries a $60,000 commitment', near(await openCommit(bigPoId), 60000));

    section('6. Goods receipt + 3-way match');
    const line0 = (await G(`/api/procurement/orders/${poId}`)).body.lines[0];   // the 100 @ $40 line
    ok('Receive part of the order', (await P(`/api/procurement/orders/${poId}/receive`, { lines: [{ poLineId: line0.id, quantity: 60 }], docketRef: 'DKT-1' })).status < 300);
    po = (await G(`/api/procurement/orders/${poId}`)).body;
    ok('Received quantity is recorded; PO is part-received', near(po.lines[0].quantityReceived, 60) && po.status === 'part_received');
    ok('Cannot invoice more than has been received', (await P(`/api/procurement/orders/${poId}/match`, { lines: [{ poLineId: line0.id, quantity: 80, unitPrice: 40 }] })).status >= 400);
    ok('Cannot invoice a price beyond the tolerance', (await P(`/api/procurement/orders/${poId}/match`, { lines: [{ poLineId: line0.id, quantity: 40, unitPrice: 60 }] })).status >= 400);
    const tbBefore = (await G('/api/finance/trial-balance')).body;
    r = await P(`/api/procurement/orders/${poId}/match`, { lines: [{ poLineId: line0.id, quantity: 60, unitPrice: 40 }], supplierRef: 'INV-778' });
    ok('A valid match posts an AP bill', r.status < 300 && !!r.body?.billNumber && near(r.body.total, 2640), `bill ${r.body?.billNumber} total ${r.body?.total}`);
    po = (await G(`/api/procurement/orders/${poId}`)).body;
    ok('The invoiced quantity is recorded; PO is part-invoiced', near(po.lines[0].quantityInvoiced, 60) && po.status === 'part_invoiced');
    ok('The commitment is liquidated by the invoiced value ($4000 − $2400 = $1600)', near(po.lines[0].committed, 1600) && near(await openCommit(poId), 1600));
    ok('The AP bill is linked back to the purchase order', (po.invoices || []).length === 1 && near(po.invoices[0].total, 2640));
    ok('GL still balances after the procurement bill', (await G('/api/finance/trial-balance')).body?.balanced === true && tbBefore?.balanced === true);

    section('7. Finish the order — receive & invoice the balance');
    await P(`/api/procurement/orders/${poId}/receive`, { lines: [{ poLineId: line0.id, quantity: 40 }] });
    await P(`/api/procurement/orders/${poId}/match`, { lines: [{ poLineId: line0.id, quantity: 40, unitPrice: 40 }] });
    po = (await G(`/api/procurement/orders/${poId}`)).body;
    ok('Fully invoiced PO liquidates its commitment entirely', near(await openCommit(poId), 0) && po.status === 'invoiced');

    section('8. Closing / cancelling releases the remaining commitment');
    ok('Closing the high-value PO releases its $60,000 commitment', (await P(`/api/procurement/orders/${bigPoId}/close`)).status < 300 && (await openCommit(bigPoId)) === 0);

    section('9. Year-end carry forward of open commitments');
    // give the demo (seeded) PO a fresh next year and carry its commitment forward
    const years = (await tdb.query(`SELECT id, is_current FROM property.financial_year ORDER BY start_date`)).rows;
    const curYear = years.find((y) => y.is_current)?.id;
    let nextYear = years.find((y) => !y.is_current && y.id !== curYear)?.id;
    if (!nextYear) {
      nextYear = (await tdb.query(`INSERT INTO property.financial_year (code, start_date, end_date, is_current) VALUES ('2099/00', '2099-07-01', '2100-06-30', false) RETURNING id`)).rows[0].id;
    }
    const seededPo = (await tdb.query(`SELECT id FROM property.purchase_order WHERE status='sent' ORDER BY created_at LIMIT 1`)).rows[0]?.id;
    const cf = await P('/api/procurement/carry-forward', { fromYearId: curYear, toYearId: nextYear });
    ok('Carry-forward moves open PO commitments into the next year', cf.status < 300 && n(cf.body?.carriedForward) >= 1, `moved ${cf.body?.carriedForward}`);
    if (seededPo) ok('A carried-forward PO is flagged and re-yeared', (await tdb.query(`SELECT carried_forward, financial_year_id FROM property.purchase_order WHERE id=$1`, [seededPo])).rows[0]?.carried_forward === true);

    section('9b. Tenders / quotes (LG Act s55) → contract register (GIPA)');
    const cred2 = creditors[1]?.id || creditorId;
    // a low-value quote — under the s55 threshold, quotes are fine
    let tq = await P('/api/procurement/tenders', { title: 'Minor works — footpath repair', method: 'quote', estimatedValue: 40000 });
    ok('Create a quotation under the s55 threshold', tq.status < 300 && tq.body?.s55Required === false && tq.body?.compliant === true, `s55 ${tq.body?.s55Required}`);
    // a high-value tender — at/above the threshold requires a formal tender
    tq = await P('/api/procurement/tenders', { title: 'Aquatic centre upgrade', method: 'open_tender', estimatedValue: 800000 });
    const tenderId = tq.body?.id;
    ok('A high-value item is flagged as requiring a formal tender (s55)', tq.body?.s55Required === true && tq.body?.compliant === true);
    ok('The new tender lists in the register', ((await G('/api/procurement/tenders')).body || []).some((t) => t.id === tenderId));
    // responses
    ok('Record a tender response', (await P(`/api/procurement/tenders/${tenderId}/responses`, { creditorId, amount: 780000 })).status < 300);
    const r2b = await P(`/api/procurement/tenders/${tenderId}/responses`, { creditorId: cred2, supplierName: 'Second Bidder', amount: 760000 });
    ok('Record a competing response', r2b.status < 300);
    const tfull = (await G(`/api/procurement/tenders/${tenderId}`)).body;
    ok('Both responses show against the tender', (tfull.responses || []).length === 2);
    // award the cheaper response → creates a contract (GIPA-publishable, ≥ 150k)
    const winner = (tfull.responses || []).sort((a, b) => Number(a.amount) - Number(b.amount))[0];
    const aw = await P(`/api/procurement/tenders/${tenderId}/award`, { responseId: winner.id, startDate: '2026-08-01', endDate: '2027-07-31' });
    ok('Award the tender to the recommended response', aw.status < 300 && !!aw.body?.contractNumber, `contract ${aw.body?.contractNumber}`);
    ok('The award creates a GIPA-publishable contract (≥ threshold)', aw.body?.gipaPublishable === true && aw.body?.compliant === true);
    ok('An awarded tender is locked (cannot re-award)', (await P(`/api/procurement/tenders/${tenderId}/award`, { responseId: winner.id })).status >= 400);
    const contracts = (await G('/api/procurement/contracts')).body || [];
    ok('The contract appears in the register with its contractor + value', contracts.some((k) => k.contractNumber === aw.body.contractNumber && near(k.value, winner.amount, 0.01)));
    ok('The GIPA register filters to publishable contracts (≥ threshold)', ((await G('/api/procurement/contracts?publishable=true')).body || []).some((k) => k.contractNumber === aw.body.contractNumber));
    // s55 compliance gate: awarding a >threshold value that was sourced as a quote is blocked
    const badTender = (await P('/api/procurement/tenders', { title: 'Big spend by quote', method: 'quote', estimatedValue: 90000 })).body;
    ok('A quote above the s55 threshold is flagged non-compliant', (await P('/api/procurement/tenders', { id: badTender.id, title: 'Big spend by quote', method: 'quote', estimatedValue: 300000 })).body?.compliant === false);
    ok('Awarding a >threshold value sourced by quote is blocked without override',
      (await P(`/api/procurement/tenders/${badTender.id}/award`, { creditorId, amount: 300000 })).status >= 400);
    ok('The block can be overridden with a recorded reason',
      (await P(`/api/procurement/tenders/${badTender.id}/award`, { creditorId, amount: 300000, override: true, overrideReason: 'Sole supplier — s55(3)(i) exemption' })).status < 300);
    // a legacy contract entered directly into the register
    const legacy = await P('/api/procurement/contracts', { title: 'Cleaning services (existing)', contractorCreditorId: creditorId, value: 200000, startDate: '2025-01-01', endDate: '2027-12-31' });
    ok('A legacy contract can be entered directly and is GIPA-flagged', legacy.status < 300 && legacy.body?.gipaPublishable === true);

    section('10. Access control');
    ok('Unauthenticated access is refused', (await api('GET', '/api/procurement/orders')).status === 401);
    ok('Tenders require procurement permission', (await api('GET', '/api/procurement/tenders')).status === 401);

    /* ---- THE EIGHT PROCUREMENT ROUTES NOTHING NAMED -------------------
       This module came through the sweep well: every delete already read its
       row count. The one fault was a REFUSAL THAT NAMED THE WRONG REASON. */
    section('Z. The eight procurement routes nothing named');
    const NOPEP = '00000000-0000-4000-8000-000000000000';
    let z = await G('/api/procurement/cost-centres');
    ok('The cost-centre list reads', z.status === 200 && Array.isArray(z.body), `status ${z.status}`);
    z = await G('/api/procurement/contracts/count');
    ok('The contract count reads a number', z.status === 200 && Number.isFinite(Number(z.body?.total ?? z.body?.count ?? z.body)), JSON.stringify(z.body));
    z = await G('/api/procurement/tenders/count');
    ok('The tender count reads a number', z.status === 200 && Number.isFinite(Number(z.body?.total ?? z.body?.count ?? z.body)), JSON.stringify(z.body));

    const anyContract = ((await G('/api/procurement/contracts')).body?.rows || (await G('/api/procurement/contracts')).body || [])[0];
    if (anyContract?.id) {
      ok('A contract reads back on its own', (await G(`/api/procurement/contracts/${anyContract.id}`)).status === 200);
    }
    ok('A contract id that does not exist is refused', (await G(`/api/procurement/contracts/${NOPEP}`)).status === 404);

    /* THE REFUSAL THAT NAMED THE WRONG REASON. One guarded UPDATE could not
       tell an awarded tender from a tender that is not there, and told the
       officer both were awarded. */
    const tStatus = await P(`/api/procurement/tenders/${NOPEP}/status`, { status: 'invited' });
    ok('Setting the status of a tender that does not exist is refused as NOT FOUND',
      tStatus.status === 404, `status ${tStatus.status} ${String(tStatus.text || '').slice(0, 160)}`);
    ok('…and does not claim the tender was awarded, which is what it used to say',
      !/awarded/i.test(String(tStatus.text || '')), String(tStatus.text || '').slice(0, 160));
    ok('An invalid tender status is still refused by name',
      (await P(`/api/procurement/tenders/${NOPEP}/status`, { status: 'nonsense' })).status === 400);

    ok('Removing a tender response that is not there is refused',
      (await P(`/api/procurement/responses/${NOPEP}/remove`, {})).status === 404);
    ok('Sending a purchase order that is not there is refused',
      (await P(`/api/procurement/orders/${NOPEP}/send`, {})).status === 404);
    ok('Cancelling a requisition that is not there is refused',
      (await P(`/api/procurement/requisitions/${NOPEP}/cancel`, {})).status === 404);

  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  PROCUREMENT RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Procurement works end to end and reconciles to the ledger.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  try { await tdb.end(); } catch {}
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
