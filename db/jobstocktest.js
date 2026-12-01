/* =============================================================================
 * jobstocktest.js: supplier bill lines coded to a designated inventory account
 * become stock receipts, and the stock trial balance as at a date (migration
 * 0394; M15 WP11.01, WP11.02); jobs raised from requests, costed by request,
 * type, asset and officer, raised by an external CAR system, and photographs
 * with their location from the field (M16 WP12.01 to WP12.05).
 *
 * Routes this suite names:
 *   GET    /api/stores/account-rules
 *   POST   /api/stores/account-rules
 *   DELETE /api/stores/account-rules/:id
 *   GET    /api/stores/reports/trial-balance
 *   PUT    /api/jobs/jobs/:id/links
 *   POST   /api/jobs/from-request/:requestId
 *   GET    /api/jobs/coding-rules
 *   POST   /api/jobs/coding-rules
 *   GET    /api/jobs/coding-rules/suggest
 *   GET    /api/jobs/for-request/:requestId
 *   GET    /api/jobs/reports/cost-by
 *   POST   /api/jobs/car
 *   GET    /api/jobs/car/:system/:ref
 *   GET    /api/jobs/field/jobs
 *   GET    /api/jobs/jobs/:id/field-records
 *   POST   /api/jobs/jobs/:id/field-records
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_jobstocktest';
const PORT = 4300;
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
  console.log('LGERP stock from bills and jobs from requests self-test, building a throwaway test database…');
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
    const role = (await api('POST', '/api/roles', { name: 'Storeman', permissions: ['stores.view', 'stores.edit'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'js_store', password: 'copper-kettle-marigold-4', displayName: 'Storeman', roleId: role, mustChangePassword: false }, gloria);
    const store = (await api('POST', '/api/auth/login', { username: 'js_store', password: 'copper-kettle-marigold-4' })).body?.token;
    await tdb.query(`INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code) VALUES ('1355','Bulk fuel stock','asset','debit',false,27,'1000') ON CONFLICT (code) DO NOTHING`);
    let item = await val(`SELECT id FROM property.stock_item WHERE archived_at IS NULL AND is_active ORDER BY item_number LIMIT 1`);
    let loc = await val(`SELECT id FROM property.stock_location WHERE is_active ORDER BY code LIMIT 1`);
    if (!loc) loc = await val(`INSERT INTO property.stock_location (code, name) VALUES ('TANK1','Depot bulk tank') RETURNING id`);
    if (!item) { const unit = await val(`SELECT id FROM property.stock_unit ORDER BY code LIMIT 1`); item = await val(`INSERT INTO property.stock_item (item_number, name, unit_id) VALUES ('ST-DIESEL','Diesel',$1) RETURNING id`, [unit]); }
    ok('A stock item and location to receive into', !!item && !!loc);
    r = await api('POST', '/api/ap/creditors', { name: 'Bulk Fuels Pty Ltd', abn: '53 004 085 616', paymentMethod: 'eft', bankBsb: '062-000', bankAccount: '11112222', termsDays: 30 }, gloria);
    const cred = r.body.id;

    section('1. Bills coded to a stock account (WP11.01)');
    ok('Only stores configuration designates a stock account', (await api('POST', '/api/stores/account-rules', { accountCode: '1355', stockItemId: item, locationId: loc }, store)).status === 403);
    r = await api('POST', '/api/stores/account-rules', { accountCode: '1355', stockItemId: item, locationId: loc }, gloria);
    ok('The fuel stock account is designated to the diesel in the bulk tank', r.status < 300, msgOf(r));
    ok('…and listed', ((await api('GET', '/api/stores/account-rules', null, gloria)).body || []).some((x) => x.accountCode === '1355'));
    const extra = (await api('POST', '/api/stores/account-rules', { accountCode: '5400', stockItemId: item, locationId: loc }, gloria)).body.id;
    ok('A designation made in error is removed', (await api('DELETE', `/api/stores/account-rules/${extra}`, null, gloria)).status < 300 && !((await api('GET', '/api/stores/account-rules', null, gloria)).body || []).some((x) => x.accountCode === '5400'));
    const before = Number(await val(`SELECT COALESCE(on_hand,0) FROM property.stock_item_location WHERE stock_item_id=$1 AND location_id=$2`, [item, loc]) || 0);
    r = await api('POST', '/api/ap/bills', { creditorId: cred, supplierRef: 'BF-1', invoiceDate: '2026-11-01', lines: [{ description: 'Diesel delivery', amount: 1800, taxable: true, expenseAccountCode: '1355' }] }, gloria);
    ok('A line coded to the stock account needs the quantity', r.status === 400 && /quantity/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/ap/bills', { creditorId: cred, supplierRef: 'BF-1', invoiceDate: '2026-11-01', lines: [{ description: 'Diesel delivery', amount: 1800, taxable: true, expenseAccountCode: '1355', quantity: 1000 }] }, gloria);
    ok('The bill is entered', r.status < 300, msgOf(r));
    const bill = r.body.id;
    const mv = (await tdb.query(`SELECT quantity, unit_cost, source FROM property.stock_movement WHERE ap_invoice_id=$1`, [bill])).rows[0];
    ok('…and becomes a stock receipt of its quantity at its cost', !!mv && Number(mv.quantity) === 1000 && Number(mv.unit_cost) === 1.8 && mv.source === 'purchase', JSON.stringify(mv));
    ok('…so the tank holds a thousand litres more', Number(await val(`SELECT on_hand FROM property.stock_item_location WHERE stock_item_id=$1 AND location_id=$2`, [item, loc])) === before + 1000);

    section('2. The stock trial balance (WP11.02)');
    r = await api('GET', '/api/stores/reports/trial-balance?asAt=2026-11-01', null, gloria);
    const row = (r.body.rows || []).find((x) => x.id === item);
    ok('Quantity and value by item and location as at a date', !!row && row.quantity >= 1000 && row.value >= 1800, JSON.stringify(row));
    ok('…with the inventory account beside it', 'inventoryAccountBalance' in r.body && 'difference' in r.body);
    r = await api('GET', '/api/stores/reports/trial-balance?asAt=2026-10-31', null, gloria);
    ok('A date before the delivery does not include it', !((r.body.rows || []).find((x) => x.id === item)?.quantity >= before + 1000));

    section('3. Jobs from requests (WP12.04, WP12.01, WP12.02)');
    const sr = (await tdb.query(`SELECT sr.id, sr.reference_number, t.name AS type FROM property.service_request sr LEFT JOIN property.sr_request_type t ON t.id=sr.type_id WHERE sr.type_id IS NOT NULL ORDER BY sr.received_date LIMIT 1`)).rows[0];
    ok('A customer request to work from', !!sr);
    r = await api('POST', `/api/jobs/from-request/${sr.id}`, { responsibleOfficer: 'Works Supervisor North' }, gloria);
    ok('A works job is raised from the request', r.status === 200 && !!r.body.jobNumber, msgOf(r));
    const job = r.body.id;
    ok('…carrying the request type', (await val(`SELECT request_type_id FROM property.job WHERE id=$1`, [job])) === (await val(`SELECT type_id FROM property.service_request WHERE id=$1`, [sr.id])));
    await api('POST', '/api/ap/bills', { creditorId: cred, supplierRef: 'BF-2', invoiceDate: '2026-11-01', lines: [{ description: 'Kerb repair', amount: 500, taxable: true, expenseAccountCode: '5400', jobId: job }] }, gloria);
    r = await api('GET', `/api/jobs/for-request/${sr.id}`, null, gloria);
    ok('The request lists its jobs with what they cost', (r.body.jobs || []).some((j) => j.id === job && j.cost === 500) && r.body.totalCost >= 500, JSON.stringify(r.body));
    r = await api('GET', '/api/jobs/reports/cost-by?by=request_type', null, gloria);
    ok('Cost summarised by request type', (r.body.rows || []).some((g) => g.group === sr.type && g.cost >= 500), JSON.stringify(r.body.rows).slice(0, 300));
    r = await api('GET', '/api/jobs/reports/cost-by?by=request', null, gloria);
    ok('…by originating request', (r.body.rows || []).some((g) => g.group === sr.reference_number && g.cost >= 500));
    await api('PUT', `/api/jobs/jobs/${job}/links`, { responsibleOfficer: 'Works Coordinator' }, gloria);
    r = await api('GET', '/api/jobs/reports/cost-by?by=officer', null, gloria);
    ok('…and by responsible officer', (r.body.rows || []).some((g) => g.group === 'Works Coordinator' && g.cost >= 500));

    section('4. An external CAR system (WP12.05)');
    ok('A CAR needs its system and number', (await api('POST', '/api/jobs/car', { title: 'x' }, gloria)).status === 400);
    r = await api('POST', '/api/jobs/car', { system: 'CRM9', carNumber: 'CAR-77', title: 'Lifted kerb outside the library', location: 'Main Street', responsibleOfficer: 'Works Coordinator' }, gloria);
    ok('The CAR system raises a job under its own number', r.status === 200 && r.body.created === true, msgOf(r));
    const carJob = r.body.id;
    r = await api('POST', '/api/jobs/car', { system: 'CRM9', carNumber: 'CAR-77', title: 'Lifted kerb outside the library' }, gloria);
    ok('Sending it again does not raise a second job', r.body.created === false && r.body.id === carJob);
    r = await api('GET', '/api/jobs/car/CRM9/CAR-77', null, gloria);
    ok('The CAR system reads back the job, its status and cost', r.status === 200 && r.body.id === carJob && r.body.status && r.body.cost === 0);
    ok('An unknown CAR is not found', (await api('GET', '/api/jobs/car/CRM9/CAR-404', null, gloria)).status === 404);

    section('4b. Coding suggested from the request (WP12.10)');
    const srT = (await tdb.query(`SELECT type_id FROM property.service_request WHERE id=$1`, [sr.id])).rows[0].type_id;
    const cc = (await tdb.query(`SELECT id, code FROM property.gl_cost_centre ORDER BY code LIMIT 2`)).rows;
    const jt = (await tdb.query(`SELECT id FROM property.job_type WHERE is_active IS NOT FALSE ORDER BY code LIMIT 1`)).rows[0]?.id || null;
    ok('A rule needs to say when it applies', (await api('POST', '/api/jobs/coding-rules', { name: 'x', costCentreId: cc[0].id }, gloria)).status === 400);
    r = await api('POST', '/api/jobs/coding-rules', { name: 'Requests of this type', requestTypeId: srT, costCentreId: cc[0].id, jobTypeId: jt }, gloria);
    ok('A rule codes requests of a type to a cost centre and job type', r.status === 200, msgOf(r));
    r = await api('POST', '/api/jobs/coding-rules', { name: 'This type on Main Street', requestTypeId: srT, locality: 'MAIN STREET', costCentreId: cc[1]?.id || cc[0].id }, gloria);
    ok('…and a more specific rule for the same type in a locality', r.status === 200, msgOf(r));
    r = await api('GET', `/api/jobs/coding-rules/suggest?requestTypeId=${srT}`, null, gloria);
    ok('The request type alone suggests the first rule', r.body.matched === true && r.body.rule === 'Requests of this type', JSON.stringify(r.body));
    r = await api('GET', `/api/jobs/coding-rules/suggest?requestTypeId=${srT}&location=${encodeURIComponent('12 Main Street')}`, null, gloria);
    ok('…and the type with the locality suggests the more specific one', r.body.matched === true && r.body.rule === 'This type on Main Street', JSON.stringify(r.body));
    ok('Nothing matching suggests nothing', (await api('GET', '/api/jobs/coding-rules/suggest?location=Nowhere', null, gloria)).body.matched === false);
    r = await api('POST', `/api/jobs/from-request/${sr.id}`, {}, gloria);
    ok('A job raised from the request with no coding of its own is coded by the rule', r.status === 200 && !!r.body.codedBy && !!(await val(`SELECT cost_centre_id FROM property.job WHERE id=$1`, [r.body.id])), JSON.stringify(r.body));
    ok('The rules are listed', ((await api('GET', '/api/jobs/coding-rules', null, gloria)).body || []).length === 2);

    section('5. Photographs from the field (WP12.03)');
    ok('Open jobs are listed for the crew', ((await api('GET', '/api/jobs/field/jobs', null, gloria)).body || []).some((j) => j.id === job));
    ok('A photograph must be on the job\'s file first', (await api('POST', `/api/jobs/jobs/${job}/field-records`, { kind: 'photo' }, gloria)).status === 400);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]).toString('base64');
    r = await api('POST', '/api/attachments', { entityCode: 'job', recordId: job, fileName: 'kerb.jpg', contentType: 'image/jpeg', dataBase64: jpg, docType: 'Field photograph' }, gloria);
    ok('The photograph goes on the job\'s file', r.status < 300 && !!r.body.id, msgOf(r));
    const att = r.body.id;
    ok('A photograph from another job\'s file is refused', (await api('POST', `/api/jobs/jobs/${carJob}/field-records`, { kind: 'photo', attachmentId: att }, gloria)).status === 400);
    ok('A location outside the globe is refused', (await api('POST', `/api/jobs/jobs/${job}/field-records`, { kind: 'photo', attachmentId: att, latitude: 120, longitude: 151 }, gloria)).status === 400);
    r = await api('POST', `/api/jobs/jobs/${job}/field-records`, { kind: 'photo', attachmentId: att, caption: 'Kerb lifted by tree roots', latitude: -31.0905, longitude: 150.9306, accuracy: 6 }, gloria);
    ok('It is recorded with where it was taken', r.status === 200, msgOf(r));
    ok('A note needs its words', (await api('POST', `/api/jobs/jobs/${job}/field-records`, { kind: 'note' }, gloria)).status === 400);
    await api('POST', `/api/jobs/jobs/${job}/field-records`, { kind: 'note', caption: 'Cones placed, return Thursday' }, gloria);
    r = await api('GET', `/api/jobs/jobs/${job}/field-records`, null, gloria);
    ok('The job shows its photographs and notes with time and place', (r.body || []).length === 2 && r.body.some((x) => x.kind === 'photo' && Number(x.latitude) === -31.0905 && x.fileName === 'kerb.jpg'), JSON.stringify(r.body).slice(0, 300));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  STOCK AND JOBS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
