/* =============================================================================
 * procurelifetest.js: the procurement lifecycle (migration 0382; M09 WP05.04,
 * WP05.05, WP05.12 to WP05.14, WP05.17 to WP05.19, WP05.22, WP05.25 to
 * WP05.30).
 *
 * Routes this suite names:
 *   POST /api/procurement/match-invoice
 *   GET  /api/procurement/quote-bands
 *   PUT  /api/procurement/quote-bands
 *   GET  /api/procurement/panels
 *   PUT  /api/procurement/panels
 *   GET  /api/procurement/rfq/:id
 *   PUT  /api/procurement/rfq/:id
 *   POST /api/procurement/rfq/:id/invite
 *   GET  /api/procurement/rfq/:id/evaluation
 *   POST /api/procurement/rfq/responses/:id/score
 *   POST /api/procurement/rfq/:id/purchase-order
 *   GET  /api/procurement/contracts/:id/kpis
 *   PUT  /api/procurement/contracts/:id/kpis
 *   POST /api/procurement/kpis/:id/results
 *   GET  /api/procurement/reports/retrospective
 *   GET  /api/procurement/reports/variance
 *   GET  /api/procurement/reports/orders-with-invoices
 *   GET  /api/procurement/reports/open-orders
 *   GET  /api/procurement/reports/grni
 *   GET  /api/procurement/reports/by-project
 *   GET  /api/procurement/reports/conflicts-of-interest
 *   GET  /api/procurement/claims
 *   POST /api/procurement/claims/:id/reimburse
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_procurelifetest';
const PORT = 4288;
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
  console.log('LGERP procurement lifecycle self-test, building a throwaway test database…');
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
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const apprRole = (await api('POST', '/api/roles', { name: 'Finance Manager (fixture)', permissions: ['procurement.view', 'procurement.edit', 'procurement.approve'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'finmgr', password: 'copper-kettle-marigold-4', displayName: 'Manager Finance', roleId: apprRole, mustChangePassword: false }, gloria);
    await tdb.query(`UPDATE property.employee SET app_user_id=(SELECT id FROM platform.app_user WHERE username='finmgr') WHERE employee_number='E0100'`);
    const mgr = (await api('POST', '/api/auth/login', { username: 'finmgr', password: 'copper-kettle-marigold-4' })).body?.token;
    const buyRole = (await api('POST', '/api/roles', { name: 'Buyer (fixture)', permissions: ['procurement.view', 'procurement.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'buyer', password: 'copper-kettle-marigold-4', displayName: 'Buyer', roleId: buyRole, mustChangePassword: false }, gloria);
    const buyer = (await api('POST', '/api/auth/login', { username: 'buyer', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('An approver and a buyer sign in', !!mgr && !!buyer);
    const accId = async (code) => val(`SELECT id FROM property.gl_account WHERE code=$1`, [code]);
    const a5810 = await accId('5810');
    const mk = async (name, email) => (await api('POST', '/api/ap/creditors', { name, abn: '53004085616', email, paymentMethod: 'eft', bankBsb: '062-000', bankAccount: '12345678' }, gloria)).body.id;
    const S1 = await mk('Panel Supplier One', 'one@supplier.example'), S2 = await mk('Panel Supplier Two', null), S3 = await mk('Off Panel Supplier', 'three@supplier.example');

    section('1. Quote bands (WP05.13)');
    r = await api('GET', '/api/procurement/quote-bands', null, gloria);
    ok('The WA bands are seeded, with a tender at $250,000', (r.body || []).some((b) => Number(b.fromValue) === 250000 && b.tender) && (r.body || []).some((b) => Number(b.fromValue) === 5000 && b.minQuotes === 2));
    ok('Bands must start at $0', (await api('PUT', '/api/procurement/quote-bands', { bands: [{ fromValue: 100, minQuotes: 1, description: 'x' }] }, gloria)).status === 400);

    section('2. Panels and RFQs (WP05.29, WP05.12, WP05.13, WP05.30)');
    r = await api('PUT', '/api/procurement/panels', { name: 'Civil minor works panel', serviceType: 'Civil works', startsOn: '2026-07-01', endsOn: '2028-06-30', memberIds: [S1, S2] }, gloria);
    ok('A pre-qualified panel is set up with two members', r.status < 300, msgOf(r));
    const panel = r.body.id;
    ok('…and listed with its members', ((await api('GET', '/api/procurement/panels', null, gloria)).body || []).some((p) => p.id === panel && p.members.length === 2));
    r = await api('POST', '/api/procurement/tenders', { title: 'Footpath repairs, Smith St', method: 'quote', estimatedValue: 8000 }, gloria);
    const rfq = r.body.id;
    ok('An RFQ is raised for $8,000', !!rfq, msgOf(r));
    ok('Criteria weights must add to 100', (await api('PUT', `/api/procurement/rfq/${rfq}`, { criteria: [{ name: 'Price', weight: 50 }, { name: 'Capability', weight: 30 }] }, gloria)).status === 400);
    r = await api('PUT', `/api/procurement/rfq/${rfq}`, { lines: [{ description: 'Remove and replace slab', quantity: 20, unit: 'm2', accountCode: '5810' }, { description: 'Traffic control', quantity: 1, unit: 'day', accountCode: '5810' }], criteria: [{ name: 'Price', weight: 60 }, { name: 'Capability', weight: 40 }], panelId: panel }, gloria);
    ok('Items and weighted criteria are set', r.status < 300 && r.body.lines === 2 && r.body.criteria === 2, msgOf(r));
    r = await api('POST', `/api/procurement/rfq/${rfq}/invite`, { panelId: panel }, gloria);
    ok('Inviting the panel invites both members and emails the one with an address', r.status === 200 && r.body.invited === 2 && r.body.emailed.length === 1 && r.body.noEmail.includes('Panel Supplier Two'), JSON.stringify(r.body));
    r = await api('GET', `/api/procurement/rfq/${rfq}`, null, gloria);
    ok('The RFQ shows who was invited and when it was sent, and the policy band', r.body.invites.length === 2 && r.body.invites.some((i) => !!i.sentAt) && r.body.band?.minQuotes === 2 && r.body.status === 'invited');
    const resp1 = (await api('POST', `/api/procurement/tenders/${rfq}/responses`, { creditorId: S1, amount: 0 }, gloria)).body.id;
    ok('Scores run 0 to 10', (await api('POST', `/api/procurement/rfq/responses/${resp1}/score`, { scores: { Price: 11, Capability: 5 } }, gloria)).status === 400);
    r = await api('POST', `/api/procurement/rfq/responses/${resp1}/score`, { scores: { Price: 8, Capability: 6 }, linePrices: [300, 900] }, gloria);
    ok('The first quote is priced per item and scored', r.status === 200 && Number(r.body.weightedScore) === 72 && Number(r.body.amount) === 6900, JSON.stringify(r.body));
    r = await api('GET', `/api/procurement/rfq/${rfq}/evaluation`, null, gloria);
    ok('With one quote the evaluation says the policy is not met', r.body.policy?.meets === false && r.body.policy.quotesRequired === 2);
    ok('…so turning it into an order needs a reason', (await api('POST', `/api/procurement/rfq/${rfq}/purchase-order`, { responseId: resp1 }, gloria)).status === 400);
    const resp2 = (await api('POST', `/api/procurement/tenders/${rfq}/responses`, { creditorId: S3, amount: 0 }, gloria)).body.id;
    await api('POST', `/api/procurement/rfq/responses/${resp2}/score`, { scores: { Price: 9, Capability: 3 }, linePrices: [280, 800] }, gloria);
    r = await api('GET', `/api/procurement/rfq/${rfq}/evaluation`, null, gloria);
    ok('Two conforming quotes meet the policy and are ranked by weighted score', r.body.policy?.meets === true && r.body.responses[0].id === resp1 && r.body.responses[0].rank === 1, JSON.stringify(r.body.responses.map((x) => [x.supplier, x.weightedScore])));
    r = await api('POST', `/api/procurement/rfq/${rfq}/purchase-order`, { responseId: resp1 }, gloria);
    ok('The winning quote becomes a draft purchase order', r.status === 200 && !!r.body.poNumber && Number(r.body.total) === Math.round(6900 * 1.1 * 100) / 100, JSON.stringify(r.body));
    const poRfq = r.body.poId;
    ok('…with each item at the quoted price', Number(await val(`SELECT unit_price FROM property.purchase_order_line WHERE po_id=$1 AND line_no=1`, [poRfq])) === 300 && (await val(`SELECT tender_id FROM property.purchase_order WHERE id=$1`, [poRfq])) === rfq);
    ok('…and the RFQ is awarded with the order on it', (await val(`SELECT status FROM property.procurement_tender WHERE id=$1`, [rfq])) === 'awarded' && (await val(`SELECT po_id FROM property.procurement_tender WHERE id=$1`, [rfq])) === poRfq);

    section('3. Conflict of interest and the engagement check (WP05.28, WP05.25)');
    await api('POST', '/api/procurement/settings', { requireCoi: true }, gloria);
    r = await api('POST', '/api/procurement/orders', { creditorId: S1, lines: [{ description: 'Gravel', quantity: 10, unitPrice: 50, accountId: a5810 }] }, buyer);
    ok('With declarations required, an order without one is refused', r.status === 400 && /conflict of interest/i.test(msgOf(r)), msgOf(r));
    ok('A declared conflict needs the details', (await api('POST', '/api/procurement/orders', { creditorId: S1, coiDeclared: true, coiHasConflict: true, lines: [{ description: 'Gravel', quantity: 10, unitPrice: 50, accountId: a5810 }] }, buyer)).status === 400);
    r = await api('POST', '/api/procurement/orders', { creditorId: S1, coiDeclared: true, coiHasConflict: true, coiDetails: 'My brother-in-law works for the supplier', lines: [{ description: 'Gravel', quantity: 10, unitPrice: 50, accountId: a5810 }] }, buyer);
    ok('An order with a declared conflict is raised', r.status < 300, msgOf(r));
    const poC = r.body.id;
    r = await api('GET', `/api/procurement/reports/conflicts-of-interest?from=${today}&to=${today}`, null, gloria);
    ok('The declarations register shows it, conflicts first', (r.body || [])[0]?.hasConflict === true && /brother-in-law/.test(r.body[0].details) && r.body[0].declaredBy === 'Buyer');
    await tdb.query(`UPDATE property.contract_settings SET compliance_blocks_orders=true WHERE id=1`);
    await tdb.query(`INSERT INTO property.compliance_requirement (code, name, is_mandatory, is_active) VALUES ('PL20M','Public liability $20m',true,true) ON CONFLICT (code) DO UPDATE SET is_mandatory=true, is_active=true, applies_to_category=NULL`);
    r = await api('POST', `/api/procurement/orders/${poC}/approve`, {}, mgr);
    ok('An order against a supplier without its mandatory insurance is refused when compliance blocks orders', r.status === 400 && /not compliant/i.test(msgOf(r)), msgOf(r));
    r = await api('POST', `/api/procurement/orders/${poC}/approve`, { engagementOverrideReason: 'Certificate sighted by email, being loaded' }, mgr);
    ok('…and approved with an override reason, which is kept', r.status < 300 && /sighted/.test(await val(`SELECT engagement_override_reason FROM property.purchase_order WHERE id=$1`, [poC])), msgOf(r));
    await tdb.query(`UPDATE property.contract_settings SET compliance_blocks_orders=false WHERE id=1`);
    await api('POST', '/api/procurement/settings', { requireCoi: false }, gloria);

    section('4. One invoice, several orders, and recoding (WP05.04, WP05.05)');
    const jobId = await val(`SELECT id FROM property.job ORDER BY job_number LIMIT 1`);
    const assetAcct = await val(`SELECT id FROM property.gl_account WHERE account_type='asset' AND code NOT IN ('1100','1200','1210','1300') ORDER BY code LIMIT 1`);
    const poA = (await api('POST', '/api/procurement/orders', { creditorId: S2, lines: [{ description: 'Pipe', quantity: 10, unitPrice: 100, accountId: a5810, jobId }] }, gloria)).body.id;
    const poB = (await api('POST', '/api/procurement/orders', { creditorId: S2, lines: [{ description: 'Pump (capital)', quantity: 1, unitPrice: 2000, accountId: assetAcct }] }, gloria)).body.id;
    await api('POST', `/api/procurement/orders/${poA}/approve`, {}, mgr); await api('POST', `/api/procurement/orders/${poB}/approve`, {}, mgr);
    const lA = (await api('GET', `/api/procurement/orders/${poA}`, null, gloria)).body.lines[0], lB = (await api('GET', `/api/procurement/orders/${poB}`, null, gloria)).body.lines[0];
    await api('POST', `/api/procurement/orders/${poA}/receive`, { lines: [{ poLineId: lA.id, quantity: 10 }] }, gloria);
    await api('POST', `/api/procurement/orders/${poB}/receive`, { lines: [{ poLineId: lB.id, quantity: 1 }] }, gloria);
    r = await api('GET', '/api/procurement/reports/open-orders?kind=capital', null, gloria);
    ok('Open orders can be filtered to capital purchases', (r.body.rows || []).length >= 1 && r.body.rows.every((x) => x.kind === 'capital') && r.body.rows.some((x) => x.description === 'Pump (capital)'), JSON.stringify(r.body).slice(0, 200));
    r = await api('GET', '/api/procurement/reports/grni', null, gloria);
    ok('Goods received not invoiced shows both orders, against their commitments', (r.body.rows || []).filter((x) => [lA.description, lB.description].includes(x.description)).length === 2 && r.body.totalGrni >= 3000, JSON.stringify(r.body).slice(0, 200));
    r = await api('POST', '/api/procurement/match-invoice', { supplierRef: 'S2-77', invoiceDate: yesterday, lines: [{ poId: poA, poLineId: lA.id, quantity: 10, expenseAccountCode: '5400' }, { poId: poB, poLineId: lB.id, quantity: 1 }] }, gloria);
    ok('Changing the account carried from the order needs a reason', r.status === 400 && /reason/i.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/procurement/match-invoice', { supplierRef: 'S2-77', invoiceDate: yesterday, lines: [{ poId: poA, poLineId: lA.id, quantity: 10, expenseAccountCode: '5400' }, { poId: poB, poLineId: lB.id, quantity: 1 }] }, buyer);
    ok('…and an officer without recode authority cannot', r.status === 403, msgOf(r));
    r = await api('POST', '/api/procurement/match-invoice', { supplierRef: 'S2-77', invoiceDate: yesterday, recodeReason: 'Pipe is maintenance, not materials', lines: [{ poId: poA, poLineId: lA.id, quantity: 10, expenseAccountCode: '5400' }, { poId: poB, poLineId: lB.id, quantity: 1 }] }, gloria);
    ok('One invoice is matched to two orders, with the recoding kept', r.status === 200 && r.body.orders === 2 && r.body.overrides === 1 && Number(r.body.total) === 3300, msgOf(r) || JSON.stringify(r.body));
    const mb = r.body.id;
    ok('…the correction is recorded with who and why', (await val(`SELECT reason FROM property.ap_match_override WHERE invoice_id=$1 AND field='account'`, [mb])) === 'Pipe is maintenance, not materials');
    ok('…each bill line remembers its order', Number(await val(`SELECT count(DISTINCT purchase_order_id) FROM property.ap_invoice_line WHERE invoice_id=$1`, [mb])) === 2);
    ok('…and both orders are now invoiced', (await val(`SELECT status FROM property.purchase_order WHERE id=$1`, [poA])) === 'invoiced' && (await val(`SELECT status FROM property.purchase_order WHERE id=$1`, [poB])) === 'invoiced');
    ok('Two different suppliers cannot share one invoice', (await api('POST', '/api/procurement/match-invoice', { supplierRef: 'X', lines: [{ poId: poC, poLineId: (await api('GET', `/api/procurement/orders/${poC}`, null, gloria)).body.lines[0].id, quantity: 1 }, { poId: poA, poLineId: lA.id, quantity: 1 }] }, gloria)).status === 400);

    section('5. Compliance and order reports (WP05.14, WP05.17, WP05.27)');
    r = await api('GET', `/api/procurement/reports/retrospective?from=${today}&to=${today}`, null, gloria);
    ok('An invoice dated before its order shows as a retrospective order', (r.body.rows || []).some((x) => x.supplierRef === 'S2-77'), JSON.stringify(r.body).slice(0, 200));
    r = await api('GET', `/api/procurement/reports/variance?from=${today}&to=${today}`, null, gloria);
    ok('The variance report compares ordered, received and invoiced', (r.body.rows || []).some((x) => x.ordered === 1000 && x.invoiced === 1000 && x.variance === 0));
    r = await api('GET', `/api/procurement/reports/orders-with-invoices?from=${today}&to=${today}`, null, gloria);
    ok('Orders are listed with their invoices and the supplier', (r.body.rows || []).some((x) => x.supplier === 'Panel Supplier Two' && x.invoices.some((i) => i.supplierRef === 'S2-77')));
    r = await api('POST', `/api/procurement/orders/${poRfq}/approve`, {}, mgr);
    ok('An order made from an accepted quote needs no separate requisition', r.status < 300, msgOf(r));
    r = await api('GET', `/api/procurement/reports/by-project?from=${yesterday}&to=${today}`, null, gloria);
    ok('Orders and invoices are reported by job and by RFT', (r.body.jobs || []).some((x) => x.ordered >= 1000 && x.invoiced >= 1000) && (r.body.rfts || []).some((x) => x.ordered > 0), JSON.stringify(r.body).slice(0, 300));

    section('6. Contract KPIs (WP05.26)');
    const k = await val(`INSERT INTO property.procurement_contract (contract_number, title, contractor_creditor_id, contractor_name, value, status) VALUES ('C-KPI-1','Street sweeping',$1,'Panel Supplier One',120000,'active') RETURNING id`, [S1]);
    ok('A KPI needs a target', (await api('PUT', `/api/procurement/contracts/${k}/kpis`, { name: 'On time' }, gloria)).status === 400);
    const k1 = (await api('PUT', `/api/procurement/contracts/${k}/kpis`, { name: 'Streets swept on schedule', target: 95, unit: '%', weight: 2 }, gloria)).body.id;
    const k2 = (await api('PUT', `/api/procurement/contracts/${k}/kpis`, { name: 'Complaints', target: 5, unit: 'count', higherIsBetter: false, weight: 1 }, gloria)).body.id;
    ok('A period must be a month or quarter', (await api('POST', `/api/procurement/kpis/${k1}/results`, { period: 'October', actual: 97 }, gloria)).status === 400);
    await api('POST', `/api/procurement/kpis/${k1}/results`, { period: '2026-10', actual: 97 }, gloria);
    await api('POST', `/api/procurement/kpis/${k2}/results`, { period: '2026-10', actual: 8, note: 'Missed two streets' }, gloria);
    r = await api('GET', `/api/procurement/contracts/${k}/kpis`, null, gloria);
    ok('Each result is judged against its own target and the period is scored by weight', (r.body.results || []).find((x) => x.kpiId === k2)?.met === false && r.body.byPeriod[0].score === 66.67, JSON.stringify(r.body.byPeriod));

    section('7. An expense claim paid through AP (WP05.22)');
    const emp = await val(`SELECT id FROM property.employee WHERE employee_number='E0100'`);
    await tdb.query(`UPDATE property.employee SET bank_bsb='062-000', bank_account_number='99887766' WHERE id=$1`, [emp]);
    const ft = await val(`SELECT id FROM property.hr_form_type WHERE code='reimbursement'`);
    const sub = await val(`INSERT INTO property.hr_form_submission (reference, form_type_id, employee_id, data, status) VALUES ('HRF-TEST-1',$1,$2,'{"amount": 86.40, "detail": "Taxi to the Perth training day"}','approved') RETURNING id`, [ft, emp]);
    ok('The approved claim is listed as waiting to be paid', ((await api('GET', '/api/procurement/claims', null, gloria)).body || []).some((x) => x.id === sub && !x.billNumber));
    r = await api('POST', `/api/procurement/claims/${sub}/reimburse`, {}, gloria);
    ok('An approved claim becomes a bill to the staff member', r.status === 200 && Number(r.body.total) === 86.4, msgOf(r));
    ok('…the staff payee carries their bank details and is not TPAR reportable', (await val(`SELECT bank_account FROM property.ap_creditor WHERE id=$1`, [r.body.creditorId])) === '99887766' && (await val(`SELECT tpar_reportable FROM property.ap_creditor WHERE id=$1`, [r.body.creditorId])) === false);
    ok('…and the same claim cannot be paid twice', (await api('POST', `/api/procurement/claims/${sub}/reimburse`, {}, gloria)).status === 400);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  PROCUREMENT LIFECYCLE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
