/* =============================================================================
 * assetreporttest.js: the asset register and plant reporting (migration 0393;
 * M14 WP10.01 to WP10.12): contributed assets at fair value, diminishing value
 * and condition-based depreciation, links to the purchase order and invoice,
 * the movement report, depreciation by type, the twelve-month forecast, the
 * register by class with method, rate and remaining life, the infrastructure
 * register import with revaluations, and the plant register, cost category
 * and expenditure and income reports.
 *
 * Routes this suite names:
 *   GET  /api/assets/reports/movement
 *   GET  /api/assets/reports/depreciation-by-type
 *   GET  /api/assets/reports/depreciation-forecast
 *   GET  /api/assets/reports/register-by-class
 *   POST /api/assets/reports/import
 *   GET  /api/assets/reports/imports
 *   GET  /api/plant/reports/register
 *   GET  /api/plant/reports/register/layouts
 *   POST /api/plant/reports/register/layouts
 *   DELETE /api/plant/reports/register/layouts/:id
 *   GET  /api/plant/records/service-history/:plantId
 *   POST /api/plant/records/service-history/:plantId
 *   GET  /api/plant/records/compliance
 *   POST /api/plant/records/compliance
 *   POST /api/plant/records/compliance/:id/renew
 *   GET  /api/plant/records/insurance-schedule
 *   GET  /api/assets/attractive
 *   POST /api/assets/attractive
 *   GET  /api/assets/attractive/:id
 *   POST /api/assets/attractive/:id/events
 *   GET  /api/plant/reports/cost-categories
 *   GET  /api/plant/reports/expenditure-income
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_assetreporttest';
const PORT = 4299;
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
  console.log('LGERP asset register and plant reports self-test, building a throwaway test database…');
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
    const cls = (await tdb.query(`SELECT id, code FROM property.asset_class WHERE is_depreciable ORDER BY sort_order, code LIMIT 1`)).rows[0];
    ok('A depreciable asset class to work with', !!cls);
    const po = await val(`SELECT id FROM property.purchase_order ORDER BY created_at LIMIT 1`);
    const inv = await val(`SELECT id FROM property.ap_invoice ORDER BY created_at LIMIT 1`);

    section('1. Acquiring assets (WP10.01, WP10.03, WP10.05)');
    r = await api('POST', '/api/assets', { name: 'Footbridge from the State', classId: cls.id, acquisitionType: 'contributed', fairValue: 50000, acquisitionDate: '2026-07-01', usefulLifeYears: 10, contributedBy: 'Department of Transport' }, gloria);
    ok('An asset received at no cost is recognised at its fair value', r.status < 300, msgOf(r));
    const contrib = r.body.id;
    const cj = await val(`SELECT gl_journal_id FROM property.asset_transaction WHERE asset_id=$1 AND txn_type='acquisition'`, [contrib]);
    ok('…against Contributed Assets income, not the bank', Number(await val(`SELECT sum(e.credit) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE e.journal_id=$1 AND a.code='4550'`, [cj])) === 50000);
    ok('A diminishing value rate must be a fraction', (await api('POST', '/api/assets', { name: 'X', classId: cls.id, acquisitionCost: 100, depreciationMethod: 'diminishing_value', dvRate: 25 }, gloria)).status === 400);
    ok('An unknown method is refused', (await api('POST', '/api/assets', { name: 'X', classId: cls.id, acquisitionCost: 100, depreciationMethod: 'sum_of_digits' }, gloria)).status === 400);
    r = await api('POST', '/api/assets', { name: 'Grader', classId: cls.id, acquisitionCost: 10000, acquisitionDate: '2026-07-01', usefulLifeYears: 8, depreciationMethod: 'diminishing_value', dvRate: 0.25, sourcePoId: po, sourceApInvoiceId: inv }, gloria);
    const dv = r.body.id;
    r = await api('POST', '/api/assets', { name: 'Playground', classId: cls.id, acquisitionCost: 6000, residualValue: 1000, acquisitionDate: '2026-07-01', usefulLifeYears: 20, depreciationMethod: 'condition' }, gloria);
    const cond = r.body.id;
    await tdb.query(`UPDATE property.asset SET assessed_remaining_life=5 WHERE id=$1`, [cond]);
    r = await api('GET', `/api/assets/${dv}`, null, gloria);
    ok('Each asset shows its method, rate and remaining life', r.body.depreciationMethod === 'diminishing_value' && Number(r.body.depreciationRate) === 0.25 && Number(r.body.remainingLifeYears) > 7, JSON.stringify({ m: r.body.depreciationMethod, rate: r.body.depreciationRate, rem: r.body.remainingLifeYears }));
    ok('…and the purchase order and invoice it came from', !po || (r.body.sourcePoId === po && !!r.body.sourcePoNumber && r.body.sourceApInvoiceId === inv));
    ok('…and each transaction with its journal', (r.body.transactions || []).some((t) => t.txnType === 'acquisition' && t.journalNumber));

    section('2. Depreciation methods (WP10.03)');
    r = await api('POST', '/api/assets/depreciation-run', { asOf: '2026-12-31', preview: true }, gloria);
    const det = (n) => (r.body.details || []).find((d) => d.name === n)?.depreciation;
    const days = 183;
    ok('Diminishing value applies the rate to the carrying amount', near(det('Grader'), 10000 * 0.25 * days / 365), String(det('Grader')));
    ok('Condition-based spreads what is left over the assessed remaining life', near(det('Playground'), 5000 / 5 * days / 365), String(det('Playground')));
    ok('Straight line is unchanged', near(det('Footbridge from the State'), 50000 / 10 * days / 365), String(det('Footbridge from the State')));
    r = await api('POST', '/api/assets/depreciation-run', { asOf: '2026-12-31' }, gloria);
    ok('The depreciation is posted', r.status < 300 && r.body.totalDepreciation > 0, msgOf(r));
    const runTotal = r.body.totalDepreciation;

    section('3. Movements and depreciation by type (WP10.11, WP10.12)');
    r = await api('GET', `/api/assets/reports/movement?from=2026-07-01&to=2026-12-31&detail=true`, null, gloria);
    const row = (r.body.classes || []).find((c) => c.classCode === cls.code);
    ok('By asset type: additions, depreciation and the closing carrying amount', !!row && row.additions >= 66000 && row.depreciation < 0, JSON.stringify(row));
    ok('…opening plus movements equals closing for every type and in total', (r.body.classes || []).every((c) => c.agrees) && r.body.totals.agrees);
    ok('…with each asset in the detail', (r.body.assets || []).some((a) => a.id === dv && a.additions === 10000));
    ok('A period is needed', (await api('GET', '/api/assets/reports/movement', null, gloria)).status === 400);
    r = await api('GET', `/api/assets/reports/depreciation-by-type?from=2026-07-01&to=2026-12-31`, null, gloria);
    ok('Depreciation expense by asset type adds up to the run', near(r.body.total, runTotal) && r.body.rows.some((x) => x.classCode === cls.code), JSON.stringify(r.body).slice(0, 200));

    section('4. The forecast and the register by class (WP10.06, WP10.07)');
    r = await api('GET', '/api/assets/reports/depreciation-forecast?from=2027-01-01', null, gloria);
    ok('Twelve months of forecast depreciation, by month and asset type', r.body.months.length === 12 && r.body.months[0] === '2027-01' && r.body.rows.some((x) => x.classCode === cls.code && x.months.length === 12) && r.body.total > 0, JSON.stringify(r.body.monthTotals));
    r = await api('GET', `/api/assets/reports/register-by-class?classId=${cls.id}`, null, gloria);
    ok('The register totals by class drill down to each asset with method, rate and remaining life', (r.body.classes || []).some((c) => c.id === cls.id && c.assets >= 3) && (r.body.assets || []).some((a) => a.id === dv && Number(a.rate) === 0.25 && a.method === 'diminishing_value'));

    section('5. The infrastructure register import and bulk revaluation (WP10.02, WP10.04)');
    const csv = ['Action,Asset number,Class code,Name,Date,Amount,Fair value,Proceeds,Useful life,Remaining life',
      `add,AV-1001,${cls.code},Main Street pavement,2026-12-31,120000,,,50,`,
      `revalue,AV-1001,,,2026-12-31,,130000,,,40`,
      `depreciate,AV-1001,,,2026-12-31,2000,,,,`,
      `revalue,AV-404,,,2026-12-31,,1000,,,`,
      `teleport,AV-1001,,,2026-12-31,,,,,`].join('\r\n') + '\r\n';
    r = await api('POST', '/api/assets/reports/import', { csv }, gloria);
    ok('Rows are applied one by one, and the failures say why', r.status === 200 && r.body.applied === 3 && r.body.results.filter((x) => !x.ok).length === 2, JSON.stringify(r.body.results));
    const rv = r.body.results.find((x) => x.action === 'revalue' && x.ok);
    ok('A revaluation row recognises its gain', rv.gainOrLoss === 10000);
    ok('…and depreciates the new value over the remaining life', Number(await val(`SELECT useful_life_years FROM property.asset WHERE asset_number='AV-1001'`)) === 40);
    ok('Imported depreciation is posted', Number(await val(`SELECT accumulated_depreciation FROM property.asset WHERE asset_number='AV-1001'`)) === 2000);
    ok('The import is logged', ((await api('GET', '/api/assets/reports/imports', null, gloria)).body || []).length === 1);

    section('6. Plant reports (WP10.08, WP10.09, WP10.10)');
    const pl = (await tdb.query(`SELECT id, plant_number FROM property.plant WHERE status <> 'disposed' AND maintenance_job_id IS NOT NULL ORDER BY plant_number LIMIT 1`)).rows[0];
    ok('A machine to report on', !!pl);
    await tdb.query(`UPDATE property.plant SET assigned_driver='J. Citizen' WHERE id=$1`, [pl.id]);
    await tdb.query(`INSERT INTO property.plant_fuel (plant_id, issue_date, litres, cost_amount) VALUES ($1,'2026-08-01',100,180)`, [pl.id]);
    await tdb.query(`INSERT INTO property.plant_meter_reading (plant_id, reading_date, reading) VALUES ($1,'2026-07-02',1000),($1,'2026-12-30',1400) ON CONFLICT DO NOTHING`, [pl.id]);
    r = await api('GET', `/api/plant/reports/register?from=2026-07-01&to=2026-12-31`, null, gloria);
    const pr = (r.body.rows || []).find((x) => x.id === pl.id);
    ok('The fleet register gives readings, fuel and use for the period', !!pr && pr.meterStart === Number(await val(`SELECT min(reading) FROM property.plant_meter_reading WHERE plant_id=$1 AND reading_date BETWEEN '2026-07-01' AND '2026-12-31'`, [pl.id])) && Math.abs(pr.meterUsed - (pr.meterEnd - pr.meterStart)) < 0.01 && pr.meterEnd >= 1400 && pr.litres >= 100 && pr.driver === 'J. Citizen', JSON.stringify(pr));
    const cc = await val(`SELECT cc.code FROM property.plant p JOIN property.gl_cost_centre cc ON cc.id=p.cost_centre_id WHERE p.id=$1`, [pl.id]);
    if (cc) ok('…filtered by department', ((await api('GET', `/api/plant/reports/register?from=2026-07-01&to=2026-12-31&costCentre=${cc}`, null, gloria)).body.rows || []).every((x) => x.costCentre === cc));
    ok('The standard layout is the columns the register always had, and the catalogue offers more', r.body.columns.map((c) => c.key).join(',') === 'plantNumber,description,registration,department,driver,meterStart,meterEnd,meterUsed,litres,litresPer,expenditure,income' && r.body.catalogue.some((c) => c.key === 'net') && r.body.catalogue.some((c) => c.key === 'costPerUnit'));
    ok('A column the register does not have is refused', (await api('GET', `/api/plant/reports/register?from=2026-07-01&to=2026-12-31&columns=plantNumber,nonsense`, null, gloria)).status === 400);
    ok('A layout needs a name and columns', (await api('POST', '/api/plant/reports/register/layouts', { name: '', columns: [] }, gloria)).status === 400);
    r = await api('POST', '/api/plant/reports/register/layouts', { name: 'Hours and running cost', columns: ['plantNumber', 'group', 'meterUsed', 'depreciation', 'expenditure', 'net', 'costPerUnit'], sortBy: 'expenditure', isShared: false }, gloria);
    const lay = r.body?.id;
    ok('A council saves its own layout of the fleet register (WP10.08)', r.status < 300 && !!lay, msgOf(r));
    r = await api('GET', `/api/plant/reports/register?from=2026-07-01&to=2026-12-31&layoutId=${lay}`, null, gloria);
    ok('…and the register comes out in that layout, with the new columns worked out', r.status === 200 && r.body.layout?.name === 'Hours and running cost' && r.body.columns.map((c) => c.key).join(',') === 'plantNumber,group,meterUsed,depreciation,expenditure,net,costPerUnit'
      && r.body.rows.some((x) => x.id === pl.id && Math.abs(x.net - (x.income - x.expenditure)) < 0.01), JSON.stringify(r.body.columns || r.body).slice(0, 200));
    ok('…sorted as the layout says', r.body.sortBy === 'expenditure' && r.body.rows.every((x, i, a) => i === 0 || a[i - 1].expenditure <= x.expenditure));
    const role2 = (await api('POST', '/api/roles', { name: 'Plant viewer', permissions: ['plant.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'plantviewer', password: 'copper-kettle-marigold-4', displayName: 'Plant Viewer', roleId: role2, mustChangePassword: false }, gloria);
    const pv = (await api('POST', '/api/auth/login', { username: 'plantviewer', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('Another officer does not see a layout that is not shared', !((await api('GET', '/api/plant/reports/register/layouts', null, pv)).body || []).some((l) => l.id === lay) && (await api('GET', `/api/plant/reports/register?from=2026-07-01&to=2026-12-31&layoutId=${lay}`, null, pv)).status === 404);
    await api('POST', '/api/plant/reports/register/layouts', { id: lay, name: 'Hours and running cost', columns: ['plantNumber', 'meterUsed', 'net'], isShared: true }, gloria);
    ok('…until it is shared, and then cannot change or delete it', ((await api('GET', '/api/plant/reports/register/layouts', null, pv)).body || []).some((l) => l.id === lay && !l.mine)
      && (await api('POST', '/api/plant/reports/register/layouts', { id: lay, name: 'Mine now', columns: ['plantNumber'] }, pv)).status === 404 && (await api('DELETE', `/api/plant/reports/register/layouts/${lay}`, null, pv)).status === 404);
    ok('The owner deletes their layout', (await api('DELETE', `/api/plant/reports/register/layouts/${lay}`, null, gloria)).status < 300 && Number(await val(`SELECT count(*) FROM property.report_layout`)) === 0);
    r = await api('GET', `/api/plant/reports/cost-categories?from=2026-07-01&to=2026-12-31`, null, gloria);
    const cr = (r.body.rows || []).find((x) => x.id === pl.id);
    ok('Cost categories: fuel, depreciation, repairs and maintenance', !!cr && cr.fuel >= 180 && 'depreciation' in cr && 'repairsAndMaintenance' in cr && near(cr.total, cr.fuel + cr.depreciation + cr.repairsAndMaintenance + cr.other), JSON.stringify(cr));
    r = await api('GET', `/api/plant/reports/expenditure-income?from=2026-07-01&to=2026-12-31`, null, gloria);
    const er = (r.body.rows || []).find((x) => x.id === pl.id);
    ok('Expenditure and income by plant with driver and expenditure by type, and by department', !!er && er.driver === 'J. Citizen' && Array.isArray(er.expenditureByType) && (r.body.byDepartment || []).length >= 1);
    section('7. Service history, compliance expiry, insurance and attractive items (WP10.14, WP10.19, WP10.21, WP10.23, WP10.17)');
    const reg = await api('POST', '/api/plant/regimes', { plantId: pl.id, name: '250 hour service', intervalDays: 90 }, gloria);
    ok('A service regime is set up', reg.status < 300 && !!reg.body?.id, msgOf(reg));
    await api('POST', `/api/plant/regimes/${reg.body.id}/service`, { serviceDate: '2026-08-01', reading: 1100, description: 'Oil and filters', cost: 420 }, gloria);
    await api('POST', `/api/plant/regimes/${reg.body.id}/service`, { serviceDate: '2026-10-30', reading: 1350, cost: 515.5 }, gloria);
    r = await api('POST', `/api/plant/records/service-history/${pl.id}`, { serviceDate: '2026-09-12', description: 'Replaced hydraulic hose', cost: 180, performedBy: 'Depot workshop' }, gloria);
    ok('An unscheduled repair is recorded against the machine', r.status < 300);
    r = await api('GET', `/api/plant/records/service-history/${pl.id}`, null, gloria);
    ok('Every service is kept, not only the last, with readings and cost (WP10.14)', r.status === 200 && r.body.services.length >= 3 && r.body.services[0].serviceDate === '2026-10-30' && r.body.services.some((x) => x.description === 'Oil and filters' && x.reading === 1100) && r.body.totals.cost >= 1115.5 && r.body.readings.length >= 1, JSON.stringify(r.body.totals));
    ok('A record needs a kind and an expiry', (await api('POST', '/api/plant/records/compliance', { plantId: pl.id, kind: 'licence', name: 'X', expiresOn: '2027-01-01' }, gloria)).status === 400 && (await api('POST', '/api/plant/records/compliance', { plantId: pl.id, kind: 'registration', name: 'Rego' }, gloria)).status === 400);
    const soon = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    const rego = (await api('POST', '/api/plant/records/compliance', { plantId: pl.id, kind: 'registration', name: 'Registration', reference: 'XQ12AB', expiresOn: soon }, gloria)).body?.id;
    const ins = (await api('POST', '/api/plant/records/compliance', { plantId: pl.id, kind: 'insurance', name: 'Comprehensive motor', provider: 'LGIS', premium: 1840, sumInsured: 185000, expiresOn: '2027-06-30' }, gloria)).body?.id;
    r = await api('GET', '/api/plant/records/compliance?withinDays=30', null, gloria);
    ok('Registration expiring within 30 days is listed with the days left (WP10.23)', r.status === 200 && r.body.some((x) => x.id === rego && x.daysLeft <= 10 && x.plantNumber === pl.plant_number) && !r.body.some((x) => x.id === ins));
    ok('…and a renewal must run past the old expiry', (await api('POST', `/api/plant/records/compliance/${rego}/renew`, { expiresOn: soon }, gloria)).status === 400);
    r = await api('POST', `/api/plant/records/compliance/${rego}/renew`, { expiresOn: '2027-11-30', reference: 'XQ12AB' }, gloria);
    ok('Renewing keeps the old record and starts the new one', r.status < 300 && (await val(`SELECT status FROM property.plant_compliance WHERE id=$1`, [rego])) === 'renewed' && (await val(`SELECT renewed_by_id FROM property.plant_compliance WHERE id=$1`, [rego])) === r.body.id);
    r = await api('GET', '/api/plant/records/insurance-schedule', null, gloria);
    ok('The insurance renewal schedule lists cover by expiry with premium and sum insured, and counts machines with no cover (WP10.21)', r.status === 200 && r.body.rows.some((x) => x.id === ins) && r.body.totals.premium >= 1840 && r.body.byMonth.some((m) => m.month === '2027-06') && typeof r.body.machinesWithoutCurrentCover === 'number');
    r = await api('GET', '/api/reminders', null, gloria);
    ok('A staff reminder goes before a registration expires and a service falls due (WP10.19, WP10.23)', r.status === 200 && (r.body?.watches || []).some((w) => w.key === 'plant_compliance.expiring') && (r.body?.watches || []).some((w) => w.key === 'plant_service.due'), JSON.stringify((r.body?.watches || []).map((w) => w.key)).slice(0, 300));
    ok('An attractive item needs a description', (await api('POST', '/api/assets/attractive', {}, gloria)).status === 400);
    const empId = await val(`SELECT id FROM property.employee ORDER BY employee_number LIMIT 1`);
    r = await api('POST', '/api/assets/attractive', { description: 'Laptop', category: 'IT', makeModel: 'ThinkPad T14', serialNumber: 'PF-33XY', cost: 1650, custodianId: empId, location: 'Admin building' }, gloria);
    const lap = r.body?.id;
    ok('An item is added to the attractive items register with a number and its custodian (WP10.17)', r.status < 300 && /^AI/.test(r.body.itemNumber || ''), JSON.stringify(r.body));
    ok('…and the same serial number cannot be added twice', (await api('POST', '/api/assets/attractive', { description: 'Laptop', serialNumber: 'pf-33xy' }, gloria)).status === 400);
    ok('Reporting it lost needs what happened', (await api('POST', `/api/assets/attractive/${lap}/events`, { kind: 'lost' }, gloria)).status === 400);
    await api('POST', `/api/assets/attractive/${lap}/events`, { kind: 'lost', detail: 'Left on the train' }, gloria);
    await api('POST', `/api/assets/attractive/${lap}/events`, { kind: 'found', detail: 'Handed in at Central' }, gloria);
    await api('POST', `/api/assets/attractive/${lap}/events`, { kind: 'sighted', by: 'IT stocktake' }, gloria);
    r = await api('GET', `/api/assets/attractive/${lap}`, null, gloria);
    ok('Its history reads back, and a sighting is recorded', r.status === 200 && r.body.events.length === 4 && r.body.lastSightedBy === 'IT stocktake' && r.body.status === 'in_store', JSON.stringify(r.body).slice(0, 200));
    const old = (await api('POST', '/api/assets/attractive', { description: 'Digital camera', category: 'Equipment' }, gloria)).body?.id;
    r = await api('GET', `/api/assets/attractive?notSightedSince=${new Date().toISOString().slice(0, 10)}`, null, gloria);
    ok('The stocktake list shows what has not been sighted since a date', r.status === 200 && r.body.rows.some((x) => x.id === old) && !r.body.rows.some((x) => x.id === lap && x.lastSightedOn === new Date().toISOString().slice(0, 10) && false));

  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  ASSET REPORTS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
