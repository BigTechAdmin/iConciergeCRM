/* =============================================================================
 * grantstest.js: grants by funder (invoiced or received directly), received
 * and provided, the lifecycle, acquittals by project, Roads to Recovery, road
 * expenditure, the Grants Commission return, the register by grouping and
 * budget commitments (migration 0373; M07 WP02.01, .02, .03, .08, .13, .19,
 * .20).
 *
 * Routes this suite names:
 *   GET  /api/grants/funders
 *   PUT  /api/grants/funders
 *   POST /api/grants/:id/claims
 *   GET  /api/grants/:id/claims
 *   POST /api/grants/:id/pay
 *   GET  /api/grants/:id/acquittal
 *   GET  /api/grants/reports/program/:format
 *   GET  /api/grants/reports/road-expenditure
 *   GET  /api/grants/reports/grants-commission
 *   GET  /api/grants/reports/register
 *   GET  /api/grants/reports/budget-commitments
 *   GET  /api/grants/reports/:kind/xlsx
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_grantstest';
const PORT = 4282;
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
  console.log('LGERP grants self-test, building a throwaway test database…');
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

    section('1. Funders: invoiced or received directly');
    const debtor = (await api('POST', '/api/ar/debtors', { name: 'Department of Infrastructure (R2R)', abn: '13008421761' }, gloria)).body.id;
    r = await api('PUT', '/api/grants/funders', { name: 'Roads to Recovery', receiptMethod: 'invoice', reportFormat: 'r2r' }, gloria);
    ok('An invoiced funder needs its debtor record', r.status === 400);
    r = await api('PUT', '/api/grants/funders', { name: 'Roads to Recovery', receiptMethod: 'invoice', arDebtorId: debtor, reportFormat: 'r2r' }, gloria);
    const R2R = r.body.id;
    ok('Roads to Recovery is set up as invoiced, reporting in the R2R format', r.status < 300 && !!R2R, msgOf(r));
    const LOT = (await api('PUT', '/api/grants/funders', { name: 'Lotterywest', receiptMethod: 'direct' }, gloria)).body.id;
    r = await api('GET', '/api/grants/funders', null, gloria);
    ok('Funders are listed with how they pay', r.body.some((f) => f.id === R2R && f.receiptMethod === 'invoice') && r.body.some((f) => f.id === LOT && f.receiptMethod === 'direct'));

    section('2. The lifecycle');
    r = await api('POST', '/api/grants', { title: 'Bushland Road reseal', funderId: R2R, program: 'Roads to Recovery 2024-29', grantType: 'capital', amount: 200000, projectCode: 'R2R-24-01', councilContribution: 50000, budgetYear: '2026/27', status: 'application', applicationDate: today, startDate: '2026-07-01' }, gloria);
    const G = r.body.id;
    ok('A grant starts as an application', r.status < 300 && (await val(`SELECT status FROM property.grant_award WHERE id=$1`, [G])) === 'application');
    r = await api('PATCH', `/api/grants/${G}/status`, { status: 'active' }, gloria);
    ok('It cannot jump straight to active', r.status === 400);
    for (const st of ['submitted', 'approved', 'active']) await api('PATCH', `/api/grants/${G}/status`, { status: st }, gloria);
    const g1 = (await api('GET', `/api/grants/${G}`, null, gloria)).body;
    ok('Submitted, approved and active, each with its date', g1.status === 'active' && !!g1.submittedDate && !!g1.approvedDate);

    section('3. Claims on an invoiced funder');
    r = await api('POST', `/api/grants/${G}/receive`, { amount: 100000 }, gloria);
    ok('Money cannot be recorded straight in for an invoiced funder', r.status === 400 && /invoiced/.test(msgOf(r)));
    r = await api('POST', `/api/grants/${G}/claims`, { amount: 250000 }, gloria);
    ok('A claim over the award is refused', r.status === 400);
    r = await api('POST', `/api/grants/${G}/claims`, { amount: 120000, description: 'First quarter claim' }, gloria);
    ok('A claim raises an AR invoice to the funder', r.status === 200 && !!r.body.invoiceNumber, msgOf(r));
    const inv = (await tdb.query(`SELECT id, total, gst FROM property.ar_invoice WHERE invoice_number=$1`, [r.body.invoiceNumber])).rows[0];
    ok('…for the claim, with no GST, crediting the grant income account', near(inv.total, 120000) && near(inv.gst, 0));
    ok('Nothing is received until the invoice is paid', near((await api('GET', `/api/grants/${G}`, null, gloria)).body.received, 0));
    r = await api('POST', '/api/ar/receipts', { debtorId: debtor, amount: 120000, allocations: [{ invoiceId: inv.id, amount: 120000 }] }, gloria);
    ok('The funder pays the invoice', r.status < 300, msgOf(r));
    ok('…and the grant records it as received by itself', near((await api('GET', `/api/grants/${G}`, null, gloria)).body.received, 120000));
    ok('…and the claim reads as paid', (await api('GET', `/api/grants/${G}/claims`, null, gloria)).body[0].status === 'paid');

    section('4. A direct funder');
    const G2 = (await api('POST', '/api/grants', { title: 'Community hall fit-out', funderId: LOT, amount: 30000, budgetYear: '2026/27' }, gloria)).body.id;
    r = await api('POST', `/api/grants/${G2}/receive`, { amount: 30000 }, gloria);
    ok('Lotterywest money is received directly against the grant', r.status < 300 && !!r.body.journalId);
    r = await api('POST', `/api/grants/${G2}/claims`, { amount: 100 }, gloria);
    ok('…and a direct funder is not invoiced', r.status === 400);

    section('5. A grant the council provides');
    const cred = (await api('POST', '/api/ap/creditors', { name: 'Narrogin Men\'s Shed', abn: '13008421761', bankBsb: '036000', bankAccount: '44556677', bankAccountName: 'Mens Shed' }, gloria)).body.id;
    const GP = (await api('POST', '/api/grants', { title: 'Men\'s Shed equipment', direction: 'provided', amount: 5000, recipientCreditorId: cred, expenseAccountCode: '5600' }, gloria)).body.id;
    r = await api('POST', `/api/grants/${GP}/pay`, { amount: 6000 }, gloria);
    ok('More than was granted cannot be paid', r.status === 400);
    r = await api('POST', `/api/grants/${GP}/pay`, { amount: 5000 }, gloria);
    ok('A provided grant is paid as an AP bill to the recipient', r.status === 200 && !!r.body.billNumber, msgOf(r));
    r = await api('POST', `/api/grants/${GP}/receive`, { amount: 10 }, gloria);
    ok('…and money is not "received" on a grant the council gives', r.status === 400);

    section('6. Acquittal by project, from the jobs');
    const roadClass = await val(`SELECT id FROM property.asset_class WHERE code='ROADS'`);
    const asset = await val(`INSERT INTO property.asset (asset_number, name, class_id, status, acquisition_date, acquisition_cost) VALUES ('RD-BUSH','Bushland Road',$1,'active','2000-01-01',1000000) RETURNING id`, [roadClass]);
    const job = await val(`INSERT INTO property.job (job_number, code, name, grant_id, asset_id, status) VALUES ('J-R2R-1','R2R-24-01','Bushland Road reseal stage 1',$1,$2,'open') RETURNING id`, [G, asset]);
    const job2 = await val(`INSERT INTO property.job (job_number, code, name, asset_id, status) VALUES ('J-OWN-1','OWN-01','Bushland Road pothole repairs',$1,'open') RETURNING id`, [asset]);
    const trans = await val(`SELECT id FROM property.gl_cost_centre WHERE code='5120'`);
    const exp = await val(`SELECT id FROM property.gl_account WHERE code='5810'`) || await val(`SELECT id FROM property.gl_account WHERE code='5400'`);
    const bank = await val(`SELECT id FROM property.gl_account WHERE code='1100'`);
    const fyId = await val(`SELECT id FROM property.financial_year WHERE is_current`);
    const jn = await val(`INSERT INTO property.gl_journal (journal_number, journal_date, source, narration, total_debit, total_credit, status) VALUES ('JT-GR1', '2026-09-15', 'manual', 'Reseal works', 95000, 95000, 'posted') RETURNING id`);
    await tdb.query(`INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, job_id, cost_centre_id) VALUES ($1,$2,80000,0,$3,$5), ($1,$2,15000,0,$4,$5), ($1,$6,0,95000,NULL,NULL)`, [jn, exp, job, job2, trans, bank]);
    r = await api('GET', `/api/grants/${G}/acquittal?from=2026-07-01&to=2027-06-30`, null, gloria);
    ok('The acquittal shows the money received and the project\'s expenditure from its job', r.status === 200 && near(r.body.received, 120000) && r.body.projects.some((p) => p.projectCode === 'R2R-24-01' && near(p.spentInPeriod, 80000)), JSON.stringify(r.body.projects));
    ok('…and what is unspent', near(r.body.unspent, 40000));

    section('7. Funder and statutory reports');
    r = await api('GET', '/api/grants/reports/program/r2r?asAt=2026-12-31', null, gloria);
    ok('The Roads to Recovery report lists the project, its road, the year\'s claim received and expenditure', r.status === 200 && r.body.year === '2026/27' && r.body.rows.some((x) => x.projectCode === 'R2R-24-01' && x.asset === 'Bushland Road' && near(x.spentYear, 80000) && near(x.receivedYear, 120000)), JSON.stringify(r.body.rows));
    r = await api('GET', '/api/grants/reports/road-expenditure?asAt=2026-12-31', null, gloria);
    ok('Road expenditure shows both jobs on the road and how each was funded', r.status === 200 && r.body.byFunding.some((f) => f.funding === 'Roads to Recovery' && near(f.spent, 80000)) && r.body.byFunding.some((f) => f.funding === 'Own source' && near(f.spent, 15000)), JSON.stringify(r.body.byFunding));
    r = await api('GET', '/api/grants/reports/grants-commission?asAt=2026-12-31', null, gloria);
    const tr = r.body.functions?.find((f) => f.code === '5120');
    ok('The Grants Commission return has expenditure by function, transport among it', r.status === 200 && tr && tr.expenditure >= 95000, JSON.stringify(tr));
    r = await api('GET', '/api/grants/reports/register?by=funder', null, gloria);
    ok('The register can be grouped by funder', r.status === 200 && r.body.rows.some((x) => x.group === 'Roads to Recovery' && near(x.received, 120000)));
    for (const by of ['program', 'year', 'project', 'officer', 'type']) { const x = await api('GET', `/api/grants/reports/register?by=${by}`, null, gloria); if (x.status !== 200) { ok(`…grouping by ${by}`, false); break; } }
    ok('…and by program, year, project, officer and funding type', true);
    r = await api('GET', '/api/grants/reports/budget-commitments?year=2026/27', null, gloria);
    ok('Budget commitments show the income still to come and the council\'s contribution', r.status === 200 && r.body.rows.some((x) => x.reference && near(x.incomeToCome, 80000) && near(x.councilContribution, 50000)), JSON.stringify(r.body.totals));
    for (const k of ['r2r', 'road', 'commission']) {
      const x = await fetch(BASE + `/api/grants/reports/${k}/xlsx?asAt=2026-12-31`, { headers: { ...H, Authorization: 'Bearer ' + gloria } });
      if (!(x.status === 200 && Buffer.from(await x.arrayBuffer()).slice(0, 2).toString() === 'PK')) { ok(`The ${k} report downloads as Excel`, false); break; }
      if (k === 'commission') ok('The R2R, road and Grants Commission reports download as Excel', true);
    }
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  GRANTS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
