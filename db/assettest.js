/* =============================================================================
 * LGERP fixed-assets self-test — verifies the asset register (AASB 116).
 *
 * Builds a throwaway database, starts the server, then proves the register is
 * correct and stays reconciled to the general ledger at every step:
 *   • acquisition posts Dr PP&E / Cr bank and the register reconciles to the GL;
 *   • straight-line depreciation computes correctly, posts by function, and is
 *     idempotent (re-running to the same date does nothing);
 *   • revaluation moves the increment to the asset revaluation reserve;
 *   • disposal removes cost + accumulated depreciation and books the gain/loss;
 *   • GL cost (PP&E) − accumulated depreciation always equals Σ carrying amounts.
 *
 * Run it with Test.bat (recommended) or:  node assettest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_assettest';
const PORT = 4110;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

/* ---- The years these tests post into --------------------------------------
 * These dates used to be literals in 2025/26, the current financial year when
 * this suite was written. db/seed/0013 now generates the seven financial years
 * RELATIVE to the day the seed runs — a demo that goes stale sitting on a shelf
 * was the bug being fixed — so a hard-coded 2025 falls into a CLOSED year the
 * first time the calendar passes a 30 June, and every posting here is refused.
 * Y is the year the current NSW financial year starts in (1 July – 30 June);
 * Y1 is the one it ends in. Only the year moves — months and days are unchanged,
 * because the order and the period boundaries between them are load-bearing. */
const FY_NOW = new Date();
const Y = FY_NOW.getMonth() >= 6 ? FY_NOW.getFullYear() : FY_NOW.getFullYear() - 1;
const Y1 = Y + 1;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.01) => Math.abs(n(a) - n(b)) <= eps;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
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
  console.log('LGERP fixed-assets self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, ALLOW_PRIVATE_URL_FETCH: 'true' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  const tbBalanced = async () => (await G('/api/finance/trial-balance')).body?.balanced === true;

  try {
    section('1. Asset classes & opening reconciliation');
    const classes = (await G('/api/assets/classes')).body || [];
    ok('NSW asset classes are seeded with GL accounts', classes.length >= 8 && classes.every((cl) => cl.assetAccountCode && cl.accumDepAccountCode));
    ok('A depreciable class carries a reporting function', classes.some((cl) => cl.isDepreciable && cl.costCentreCode));
    let recon = (await G('/api/assets/reconcile')).body;
    ok('The seeded register reconciles to the ledger at opening', recon.matched === true && near(recon.glCarrying, recon.registerCarrying), `GL ${recon.glCarrying} = reg ${recon.registerCarrying}`);
    ok('Opening trial balance still balances', await tbBalanced());

    section('2. Acquisition posts to the ledger');
    const plant = classes.find((cl) => cl.code === 'PLANT');
    const carryBefore = n(recon.registerCarrying);
    let r = await P('/api/assets', { name: 'Test Tractor', classId: plant.id, acquisitionDate: `${Y}-07-01`, acquisitionCost: 100000, residualValue: 0, usefulLifeYears: 10 });
    const assetId = r.body?.id;
    ok('Create an asset (auto number, acquisition posted)', !!assetId && !!r.body?.assetNumber, r.body?.assetNumber);
    recon = (await G('/api/assets/reconcile')).body;
    ok('Register carrying rose by the $100,000 cost', near(recon.registerCarrying, carryBefore + 100000));
    ok('Still reconciled to the ledger after acquisition', recon.matched === true);
    ok('GL still balances after acquisition', await tbBalanced());

    section('3. Straight-line depreciation posts by function');
    // depreciate to the end of the current financial year (an open period), so the
    // charge is attributed to the year and shows in the by-function report.
    const DEP_TO = `${Y1}-06-30`;
    const days = Math.round((new Date(DEP_TO) - new Date(`${Y}-07-01`)) / 86400000);
    const expDep = Math.round((10000 * days / 365) * 100) / 100;   // straight-line pro-rata
    const cc = (await G('/api/finance/by-function')).body;
    const transBefore = n(cc.functions.find((f) => f.code === '5120')?.expenses);
    r = await P('/api/assets/depreciation-run', { asOf: DEP_TO, preview: true });
    ok('Depreciation preview computes without posting', r.body?.preview === true && n(r.body?.totalDepreciation) > 0, `total ${r.body?.totalDepreciation}`);
    r = await P('/api/assets/depreciation-run', { asOf: DEP_TO });
    ok('Depreciation run posts a journal', r.status < 300 && !!r.body?.journalNumber, `total ${r.body?.totalDepreciation}`);
    let asset = (await G(`/api/assets/${assetId}`)).body;
    ok('The tractor depreciated straight-line pro-rata (100k / 10yrs)', near(asset.accumulatedDepreciation, expDep) && near(asset.carrying, 100000 - expDep), `accum ${asset.accumulatedDepreciation} (exp ${expDep})`);
    const ccAfter = (await G('/api/finance/by-function')).body;
    const transAfter = n(ccAfter.functions.find((f) => f.code === '5120')?.expenses);
    ok('Depreciation expense landed under the Transport function', transAfter > transBefore, `${transBefore} → ${transAfter}`);
    ok('Still reconciled after depreciation', (await G('/api/assets/reconcile')).body.matched === true);
    ok('GL still balances after depreciation', await tbBalanced());
    r = await P('/api/assets/depreciation-run', { asOf: DEP_TO });
    ok('Depreciation is idempotent (same date → nothing)', n(r.body?.totalDepreciation) === 0 || r.body?.assets === 0);

    section('4. Revaluation moves the increment to the reserve');
    const carryPreReval = Math.round((100000 - expDep) * 100) / 100;
    const expIncrement = Math.round((120000 - carryPreReval) * 100) / 100;
    r = await P(`/api/assets/${assetId}/revalue`, { fairValue: 120000, date: DEP_TO });
    ok('Revaluation increment = fair value − carrying', near(r.body?.increment, expIncrement) && near(r.body?.newFairValue, 120000), `inc ${r.body?.increment} (exp ${expIncrement})`);
    asset = (await G(`/api/assets/${assetId}`)).body;
    ok('Net method: cost → fair value, accumulated depreciation reset', near(asset.cost, 120000) && near(asset.accumulatedDepreciation, 0) && near(asset.carrying, 120000));
    const tb = (await G('/api/finance/trial-balance')).body;
    ok('Revaluation reserve (3400) holds the increment', near(n(tb.accounts.find((a) => a.code === '3400')?.credit), expIncrement));
    ok('Still reconciled after revaluation', (await G('/api/assets/reconcile')).body.matched === true);
    ok('GL still balances after revaluation', tb.balanced === true);

    section('5. Disposal books the gain and removes the asset');
    const carryPreDisposal = n((await G('/api/assets/reconcile')).body.registerCarrying);
    r = await P(`/api/assets/${assetId}/dispose`, { proceeds: 130000, date: DEP_TO });
    ok('Disposal gain = proceeds − carrying ($130k − $120k)', near(r.body?.gain, 10000), `gain ${r.body?.gain}`);
    asset = (await G(`/api/assets/${assetId}`)).body;
    ok('The asset is marked disposed', asset.status === 'disposed');
    recon = (await G('/api/assets/reconcile')).body;
    ok('Carrying fell by the $120,000 disposed asset', near(recon.registerCarrying, carryPreDisposal - 120000));
    ok('Still reconciled after disposal', recon.matched === true);
    ok('GL still balances after disposal', await tbBalanced());

    section('6. Special Schedule 7 (condition & replacement cost)');
    const ss7 = (await G('/api/assets/special-schedule-7')).body;
    ok('Special Schedule 7 groups assets by class with carrying + replacement cost', ss7.classes.length >= 3 && n(ss7.totals.carrying) > 0 && n(ss7.totals.replacementCost) > 0);
    ok('Special Schedule 7 rows carry a classId for drill-down', ss7.classes.every((cl) => !!cl.classId));
    // drill into a class and update an asset's condition + replacement cost inline
    const bldgClass = ss7.classes.find((cl) => cl.class === 'Buildings');
    const inClass = (await G(`/api/assets/list?classId=${bldgClass.classId}`)).body || [];
    ok('Drill-down lists the assets in a class', inClass.length >= 1);
    r = await P(`/api/assets/${inClass[0].id}/condition`, { condition: 4, replacementCost: 9999999 });
    ok('Condition + replacement cost update saves', r.status < 300 && r.body?.condition === 4);
    const after = (await G(`/api/assets/${inClass[0].id}`)).body;
    ok('The update is reflected on the asset (cost/carrying untouched)', after.condition === 4 && near(after.replacementCost, 9999999) && near(after.cost, inClass[0].cost));

    section('7. Strategic asset management — SS7 backlog, maintenance & IP&R ratios');
    const ss7b = (await G('/api/assets/special-schedule-7')).body;
    ok('SS7 reports the backlog (cost to satisfactory) and maintenance by class', 'costToSatisfactory' in ss7b.totals && 'requiredMaintenance' in ss7b.totals && n(ss7b.totals.costToSatisfactory) > 0);
    ok('SS7 flags buildings & infrastructure classes', ss7b.classes.some((cl) => cl.isInfrastructure === true) && ss7b.classes.some((cl) => cl.isInfrastructure === false));
    const rr = ss7b.ratios;
    ok('The infrastructure backlog ratio is computed (backlog ÷ infra carrying)', rr && near(rr.infrastructureBacklogRatio, (n(rr.backlog) / n(rr.infraCarrying)) * 100, 0.1), `${rr && rr.infrastructureBacklogRatio}%`);
    ok('The asset maintenance ratio is computed (actual ÷ required)', rr && rr.assetMaintenanceRatio != null && near(rr.assetMaintenanceRatio, (n(rr.actualMaintenance) / n(rr.requiredMaintenance)) * 100, 0.1), `${rr && rr.assetMaintenanceRatio}%`);
    ok('The asset renewals ratio is computed (renewals ÷ depreciation)', rr && rr.assetRenewalsRatio != null, `${rr && rr.assetRenewalsRatio}%`);

    section('8. Condition assessments (deterioration history)');
    const bridge = ((await G('/api/assets/list?q=Bridge')).body || [])[0];
    ok('The demo bridge has an assessment history', bridge && ((await G(`/api/assets/${bridge.id}`)).body.assessments || []).length >= 2);
    r = await P(`/api/assets/${bridge.id}/assessments`, { assessmentDate: `${Y1}-06-01`, condition: 4, method: 'detailed', assessor: 'Test Engineer', remainingLifeYears: 30, costToSatisfactory: 260000, notes: 'Further deterioration' });
    ok('Record a new condition assessment', r.status < 300);
    const bAfter = (await G(`/api/assets/${bridge.id}`)).body;
    ok('The latest assessment rolls onto the asset (condition, backlog, remaining life)', bAfter.condition === 4 && near(bAfter.costToSatisfactory, 260000) && bAfter.assessedRemainingLife === 30);

    // Removing an assessment has to recompute the same four fields that adding one
    // computes. Without that, the asset goes on advertising a condition, a backlog
    // and a remaining life derived from a row that is gone — and those four are
    // what the deterioration model, the renewal forecast and Special Schedule 7
    // are built on, which is what a council's asset management plan is judged by.
    const hist = (await G(`/api/assets/${bridge.id}`)).body.assessments || [];   // newest first
    const prior = hist[1];
    ok('Remove the latest assessment', (await P(`/api/assets/assessments/${hist[0].id}/remove`, {})).status < 300);
    const rolled = (await G(`/api/assets/${bridge.id}`)).body;
    ok('The asset falls back to the assessment before it, exactly',
      rolled.condition === prior.condition && near(rolled.costToSatisfactory, prior.costToSatisfactory)
      && rolled.assessedRemainingLife === prior.remainingLifeYears
      && String(rolled.lastAssessedDate).slice(0, 10) === String(prior.assessmentDate).slice(0, 10),
      `condition ${rolled.condition}/${prior.condition}, backlog ${rolled.costToSatisfactory}/${prior.costToSatisfactory}, life ${rolled.assessedRemainingLife}/${prior.remainingLifeYears}`);

    // And with nothing left the asset must read as NEVER assessed rather than as
    // assessed at zero. On an asset of its own, so the bridge keeps the history the
    // deterioration model needs further down.
    const solo = (await P('/api/assets', { name: 'Test Culvert', classId: plant.id, acquisitionDate: `${Y}-07-01`, acquisitionCost: 50000, residualValue: 0, usefulLifeYears: 20 })).body?.id;
    const soloAssessment = (await P(`/api/assets/${solo}/assessments`, { assessmentDate: `${Y}-08-01`, condition: 3, method: 'visual', remainingLifeYears: 12, costToSatisfactory: 40000 })).body?.id;
    const soloOn = (await G(`/api/assets/${solo}`)).body;
    ok('A first assessment sets all four fields on a previously unassessed asset',
      soloOn.condition === 3 && near(soloOn.costToSatisfactory, 40000) && soloOn.assessedRemainingLife === 12 && !!soloOn.lastAssessedDate);
    ok('Remove the only assessment', (await P(`/api/assets/assessments/${soloAssessment}/remove`, {})).status < 300);
    const soloOff = (await G(`/api/assets/${solo}`)).body;
    ok('With none left the asset reads as never assessed, not as assessed at zero',
      soloOff.condition == null && soloOff.assessedRemainingLife == null && soloOff.lastAssessedDate == null && n(soloOff.costToSatisfactory) === 0,
      `condition ${soloOff.condition}, remaining life ${soloOff.assessedRemainingLife}, last assessed ${soloOff.lastAssessedDate}, backlog ${soloOff.costToSatisfactory}`);
    ok('Removing an assessment that is not there is refused, not a silent success',
      (await P(`/api/assets/assessments/${soloAssessment}/remove`, {})).status === 404);

    section('9. Renewal forecast');
    const fc = (await G('/api/assets/renewal-forecast?horizon=10')).body;
    ok('The renewal forecast returns a per-year demand profile', Array.isArray(fc.profile) && fc.profile.length === 10 && 'totalForecast' in fc);
    ok('Each asset gets a remaining life and renewal year', (fc.assets || []).length >= 1 && fc.assets.every((a) => 'remainingLife' in a));

    section('10. Forward works program');
    r = await P('/api/assets/works', { title: 'Test footpath renewal', workType: 'renewal', plannedYear: 2028, estimatedCost: 60000, fundingSource: 'unfunded', status: 'proposed', priority: 2 });
    const workId = r.body?.id;
    ok('Add a works-program item', !!workId);
    const ws = (await G('/api/assets/works-summary')).body;
    ok('The works summary reports funded vs unfunded totals', 'funded' in ws && 'unfunded' in ws && n(ws.unfunded) >= 60000);
    ok('Update the work item to funded', (await P('/api/assets/works', { id: workId, title: 'Test footpath renewal', workType: 'renewal', plannedYear: 2028, estimatedCost: 60000, fundingSource: 'grant', status: 'funded', priority: 2 })).status < 300);
    ok('Remove the work item', (await P(`/api/assets/works/${workId}/remove`, {})).status < 300);

    section('11. Levels of service & Asset Management Plans');
    const sls = (await G('/api/assets/service-levels')).body || [];
    ok('Levels of service are seeded per class', sls.length >= 3 && sls.some((s) => s.class && s.measure));
    const plans = (await G('/api/assets/plans')).body || [];
    ok('Asset Management Plans are seeded per class', plans.length >= 2 && plans.some((p) => p.status === 'adopted'));
    r = await P('/api/assets/plans', { name: 'Test Stormwater AMP', horizonYears: 10, status: 'draft' });
    ok('Create an Asset Management Plan', !!r.body?.id);

    section('12. Asset Management Plan — IP&R narrative');
    const seededPlan = ((await G('/api/assets/plans')).body || []).find((p) => p.status === 'adopted');
    ok('Seeded AMPs carry the full IP&R narrative (lifecycle, demand, risk, financial)', !!seededPlan && !!seededPlan.lifecycleStrategy && !!seededPlan.demandForecast && !!seededPlan.riskSummary && !!seededPlan.financialSummary);
    r = await P('/api/assets/plans', { name: 'Test Narrative AMP', horizonYears: 10, status: 'draft', lifecycleStrategy: 'Renew at end of life.', demandForecast: 'Stable demand.', riskSummary: 'Low risk.', financialSummary: 'Funded.', improvementPlan: 'Improve data.', keyAssumptions: '60-year life.', dataConfidence: 'B' });
    const narrPlanId = r.body?.id;
    ok('Create an AMP with IP&R narrative fields', !!narrPlanId);
    const narrPlan = ((await G('/api/assets/plans')).body || []).find((p) => p.id === narrPlanId);
    ok('The narrative round-trips (lifecycle strategy + data confidence)', narrPlan && narrPlan.lifecycleStrategy === 'Renew at end of life.' && narrPlan.dataConfidence === 'B');

    section('13. Predictive deterioration modelling');
    const detm = (await G('/api/assets/deterioration-models')).body || [];
    ok('Class deterioration models are seeded (intervention condition)', detm.length >= 2 && detm.every((m) => 'interventionCondition' in m));
    // every depreciable class is listed (not just the seeded ones) so any can be configured
    ok('All depreciable classes are listed for configuration', detm.some((m) => m.configured === true) && detm.some((m) => m.configured === false));
    const unconfigured = detm.find((m) => m.configured === false);
    if (unconfigured) {
      ok('Configure a deterioration model for a class that had none', (await P('/api/assets/deterioration-models', { classId: unconfigured.classId, interventionCondition: 3, annualRate: 0.2 })).status < 300);
      const detm2 = (await G('/api/assets/deterioration-models')).body || [];
      ok('The newly configured class now carries its model', detm2.find((m) => m.classId === unconfigured.classId)?.configured === true && near(detm2.find((m) => m.classId === unconfigured.classId)?.annualRate, 0.2));
    }
    const det = (await G('/api/assets/deterioration-forecast?horizon=10')).body;
    ok('The forecast projects a per-year network condition profile', Array.isArray(det.network) && det.network.length === 11 && [1,2,3,4,5].every((b) => b in det.network[0]));
    ok('Each modelled asset gets an annual decline rate + basis', (det.assets || []).length >= 1 && det.assets.every((a) => 'annualRate' in a && 'rateSource' in a));
    ok('Assets with assessment history derive their rate from history', det.assets.some((a) => a.rateSource === 'history'));
    ok('The forecast totals the assets reaching intervention within the horizon', det.interventionWithinHorizon && 'count' in det.interventionWithinHorizon && 'cost' in det.interventionWithinHorizon);

    section('14. Work-order maintenance management');
    const woSeed = (await G('/api/assets/work-orders')).body || [];
    ok('Work orders are seeded (reactive + planned)', woSeed.length >= 2 && woSeed.some((w) => w.woType === 'reactive') && woSeed.some((w) => w.woType === 'planned'));
    const woAsset = ((await G('/api/assets/list?q=Bridge')).body || [])[0];
    r = await P('/api/assets/work-orders', { assetId: woAsset.id, woType: 'inspection', description: 'Test structural inspection', priority: 3, status: 'raised', estimatedCost: 2500 });
    const woId = r.body?.id;
    ok('Raise a work order (auto WO number)', !!woId && !!r.body?.woNumber);
    ok('Update a work order to complete with actual cost', (await P('/api/assets/work-orders', { id: woId, assetId: woAsset.id, woType: 'inspection', description: 'Test structural inspection', priority: 3, status: 'complete', estimatedCost: 2500, actualCost: 2300, completedDate: DEP_TO })).status < 300);
    /* WP10.25: the condition the asset was left in, from the work order. */
    r = await P('/api/assets/work-orders', { id: woId, assetId: woAsset.id, woType: 'inspection', description: 'Test structural inspection', priority: 3, status: 'complete', estimatedCost: 2500, actualCost: 2300, completedDate: '2099-01-15', conditionAfter: 9 });
    ok('The condition an asset was left in is a rating from 1 to 5', r.status === 400);
    r = await P('/api/assets/work-orders', { id: woId, assetId: woAsset.id, woType: 'inspection', description: 'Test structural inspection', priority: 3, status: 'complete', estimatedCost: 2500, actualCost: 2300, completedDate: '2099-01-15', conditionAfter: 2, remainingLifeYears: 40 });
    ok('Completing a work order records the condition the asset was left in as an assessment (WP10.25)', r.status < 300 && !!r.body?.assessmentId, JSON.stringify(r.body));
    const woA = ((await G(`/api/assets/${woAsset.id}`)).body) || {};
    ok('…which rolls onto the asset as its current condition and remaining life', Number(woA.condition) === 2 && Number(woA.assessedRemainingLife ?? woA.assessed_remaining_life) === 40, JSON.stringify({ c: woA.condition, l: woA.assessedRemainingLife }));
    r = await P('/api/assets/work-orders', { id: woId, assetId: woAsset.id, woType: 'inspection', description: 'Test structural inspection', priority: 3, status: 'complete', estimatedCost: 2500, actualCost: 2300, completedDate: '2099-01-15', conditionAfter: 3 });
    ok('…and correcting it corrects the same assessment rather than adding another', r.body?.assessmentId && Number(((await G(`/api/assets/${woAsset.id}`)).body || {}).condition) === 3
      && (((await G(`/api/assets/${woAsset.id}`)).body || {}).assessments || []).filter((x) => x.method === "work_order").length === 1);
    const woSum = (await G('/api/assets/work-order-summary')).body;
    ok('The work-order summary reports counts by status', woSum && ('open' in woSum || 'byStatus' in woSum || 'raised' in woSum));
    ok('Remove the test work order', (await P(`/api/assets/work-orders/${woId}/remove`, {})).status < 300);

    section('15. Work-in-progress capitalisation');
    const wipList = (await G('/api/assets/wip')).body || [];
    ok('A seeded WIP asset sits in the register (under construction)', wipList.some((w) => (w.name || '').includes('Library')));
    let reconWip = (await G('/api/assets/reconcile')).body;
    ok('The register reconciles with WIP included in the GL cost base', reconWip.matched === true);
    r = await P('/api/assets/wip', { name: 'Test Depot Rebuild (WIP)', classId: bldgClass.classId, description: 'Under construction' });
    const wipId = r.body?.id;
    ok('Create a new WIP asset', !!wipId);
    ok('Add construction cost to WIP (Dr 1450 / Cr bank)', (await P(`/api/assets/${wipId}/wip-cost`, { amount: 50000, date: DEP_TO, description: 'Progress claim 1' })).status < 300);
    ok('GL still balances after WIP expenditure', await tbBalanced());
    reconWip = (await G('/api/assets/reconcile')).body;
    ok('Still reconciled after WIP cost added', reconWip.matched === true);
    r = await P(`/api/assets/${wipId}/capitalise`, { date: DEP_TO });
    ok('Capitalise WIP into the asset (Dr PP&E / Cr 1450)', r.status < 300);
    const wipAsset = (await G(`/api/assets/${wipId}`)).body;
    ok('The capitalised asset becomes active with $50k cost', wipAsset.status === 'active' && near(wipAsset.cost, 50000));
    ok('Still reconciled after capitalisation', (await G('/api/assets/reconcile')).body.matched === true);
    ok('GL still balances after capitalisation', await tbBalanced());

    section('16. Asset impairment (AASB 136)');
    const impAsset = ((await G('/api/assets/list?status=active')).body || []).find((a) => n(a.cost) > 60000);
    const impBefore = (await G(`/api/assets/${impAsset.id}`)).body;
    const carryPreImp = n(impBefore.carryingAmount ?? impBefore.carrying);
    r = await P(`/api/assets/${impAsset.id}/impair`, { recoverableAmount: Math.max(0, carryPreImp - 10000), date: DEP_TO, reason: 'Flood damage' });
    ok('Impair an asset down to its recoverable amount (Dr 5900 / Cr 1490)', r.status < 300);
    const impAfter = (await G(`/api/assets/${impAsset.id}`)).body;
    ok('The carrying amount falls by the impairment (~$10k)', near(n(impAfter.carryingAmount ?? impAfter.carrying), carryPreImp - 10000, 1));
    ok('Still reconciled after impairment', (await G('/api/assets/reconcile')).body.matched === true);
    ok('GL still balances after impairment', await tbBalanced());

    section('17. Spatial location & custom fields');
    const geoAsset = ((await G('/api/assets/list?q=Administration')).body || [])[0];
    const geo = (await G(`/api/assets/${geoAsset.id}`)).body;
    ok('Assets carry latitude/longitude for GIS mapping', geo.latitude != null && geo.longitude != null);
    ok('The asset entity exposes configurable custom fields', ((await G('/api/metadata/entities/asset/fields')).body?.fields || []).length >= 1);
    r = await P(`/api/assets/${geoAsset.id}/custom-fields`, { customData: { warranty_expiry: '2030-01-01', insured: true } });
    ok('Save custom-field values on an asset', r.status < 300);
    const geoAfter = (await G(`/api/assets/${geoAsset.id}`)).body;
    ok('Custom-field values round-trip on the asset', geoAfter.customData && geoAfter.customData.warranty_expiry === '2030-01-01' && geoAfter.customData.insured === true);

    section('18. Access control');
    ok('Unauthenticated asset creation is refused', (await api('POST', '/api/assets', { name: 'x' })).status === 401);

    /* ---- THE SIX ASSET ROUTES NOTHING NAMED ---------------------------
       Two reads, three writes and one delete. The delete was the sixteenth
       write in this pass to report success for a row that was not there, and
       the one in this module with the most expensive consequence: a component
       carries a cost and a useful life that the depreciation run reads, so an
       officer told a duplicate was removed when it was not leaves the asset
       depreciating twice over the same money. */
    section('19. Asset Vision lifecycle data and forecasts, the map, and the plan (WP10.15, WP10.16)');
    const roads = classes.find((cl) => cl.code === 'ROADS');
    const avRoad = (await P('/api/assets', { name: 'AV Test Road', classId: roads.id, acquisitionDate: `${Y}-07-01`, acquisitionCost: 250000, residualValue: 0, usefulLifeYears: 40, latitude: -30.51, longitude: 151.66 })).body;
    ok('An Asset Vision identifier is recorded against an asset',
      (await P(`/api/assets/${avRoad.id}/external-ref`, { externalRef: 'AV-RD-0001' })).status < 300);
    ok('…and the same identifier cannot be recorded against a second asset',
      (await P(`/api/assets/${assetId}/external-ref`, { externalRef: 'av-rd-0001' })).status === 400);
    ok('A lifecycle file with no condition column is refused, naming what is missing',
      (await P('/api/assets/asset-vision/lifecycle', { text: 'Asset ID,Remaining Life\nAV-RD-0001,12' })).status === 400);
    const life = await P('/api/assets/asset-vision/lifecycle', {
      fileName: 'av-lifecycle.csv', asAt: `${Y1}-03-31`,
      text: ['Asset ID,Condition,Remaining Life,Replacement Cost,Cost to Satisfactory,Assessment Date',
        `AV-RD-0001,4,6,310000,42000,${Y1}-03-15`,
        'AV-NOT-HERE,2,30,1000,0,',
        'AV-RD-0001,3,8,310000,0,'].join('\n'),
    });
    ok('A lifecycle file is read; a row for an asset LGERP holds becomes a condition assessment',
      life.status < 300 && n(life.body.rows) === 3 && n(life.body.applied) === 1 && n(life.body.unmatched) === 2, JSON.stringify(life.body));
    const roadNow = (await G(`/api/assets/${avRoad.id}`)).body;
    ok('…and it rolls onto the asset as any assessment does: condition, remaining life, backlog and replacement cost',
      n(roadNow.condition) === 4 && n(roadNow.assessedRemainingLife) === 6 && near(roadNow.costToSatisfactory, 42000) && near(roadNow.replacementCost, 310000),
      `condition ${roadNow.condition}, life ${roadNow.assessedRemainingLife}, backlog ${roadNow.costToSatisfactory}, replacement ${roadNow.replacementCost}`);
    ok('…and the assessment says where it came from',
      ((await G(`/api/assets/${avRoad.id}`)).body.assessments || []).some((a) => a.method === 'asset_vision'));
    const lifeRead = (await G(`/api/assets/asset-vision/imports/${life.body.id}`)).body;
    ok('An identifier LGERP does not hold is kept and NAMED, not guessed onto another asset, and the same asset twice in one file is not applied twice',
      (lifeRead.rows || []).filter((r) => r.state === 'unmatched').length === 2
      && (lifeRead.rows || []).some((r) => /AV-NOT-HERE/.test(r.refusal || '')) && (lifeRead.rows || []).some((r) => /earlier in the file/.test(r.refusal || '')));

    const fyA = Y1 + 1, fyB = Y1 + 2;
    ok('A forecast file with a row that cannot be read is refused whole, so a forecast is never short by an amount nobody can see',
      (await P('/api/assets/asset-vision/forecast', { text: `Asset Class,Financial Year,Work Type,Amount\nRoads,${fyA - 1}/${String(fyA % 100).padStart(2, '0')},renewal,500000\nNo Such Class,${fyA},renewal,1` })).status === 400);
    const fcst = await P('/api/assets/asset-vision/forecast', {
      fileName: 'av-forecast.csv',
      text: ['Asset Class,Financial Year,Work Type,Amount', `ROADS,${fyA - 1}/${String(fyA % 100).padStart(2, '0')},renewal,500000`, `ROADS,FY${fyB},renewal,650000`, `ROADS,${fyB},maintenance,40000`].join('\n'),
    });
    ok('The ten year forecast is loaded by class, financial year and kind of work, and becomes the current one',
      fcst.status < 300 && n(fcst.body.rows) === 3 && n(fcst.body.classes) === 1, JSON.stringify(fcst.body));
    const comb = (await G('/api/assets/combined-forecast?horizon=10')).body;
    const combRoads = (comb.classes || []).find((k) => k.classId === roads.id);
    const at = (y) => (comb.years || []).findIndex((x) => x.fyEndYear === y);
    ok('The combined forecast takes Asset Vision for the class it covers, rather than adding LGERP\'s own renewal forecast on top',
      combRoads?.source === 'asset_vision' && at(fyA) >= 0 && near(combRoads.values[at(fyA)], 500000) && near(combRoads.values[at(fyB)], 690000),
      JSON.stringify(combRoads));
    ok('…and LGERP\'s own renewal forecast for every class Asset Vision does not cover',
      (comb.classes || []).filter((k) => k.classId !== roads.id).every((k) => k.source === 'lgerp') && !!comb.currentForecast);
    const fcst2 = await P('/api/assets/asset-vision/forecast', { text: `Class,Year,Amount\nRoads,${fyA},100` });
    const comb2 = (await G('/api/assets/combined-forecast?horizon=10')).body;
    ok('A later forecast replaces the earlier one as current, and the earlier one is kept',
      fcst2.status < 300 && near((comb2.classes || []).find((k) => k.classId === roads.id)?.values[at(fyA)], 100)
      && ((await G('/api/assets/asset-vision/imports')).body || []).filter((x) => x.kind === 'forecast').length === 2);

    const pts = (await G('/api/assets/map-points')).body || [];
    ok('WP10.15: every asset with a location is on the map beside the register, with its class and condition',
      pts.some((x) => x.id === avRoad.id && x.className === roads.name && n(x.condition) === 4 && near(x.lat, -30.51)));
    ok('…and the map can be narrowed to one class', ((await G(`/api/assets/map-points?classId=${roads.id}`)).body || []).every((x) => x.className === roads.name));

    section('19a. Asset Vision by API, both ways (WP10.24, WP10.25)');
    {
      const http = require('http');
      const seen = { gets: [], posts: [], badKey: 0 };
      const av = http.createServer((req, res) => {
        let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => {
          if (req.headers['x-api-key'] !== 'av-key-1234567890') { seen.badKey++; res.writeHead(401); res.end('{}'); return; }
          res.writeHead(200, { 'content-type': 'application/json' });
          if (req.method === 'GET' && req.url === '/api/v2/lifecycle') { seen.gets.push(req.url); res.end(JSON.stringify({ data: { records: [{ id: 'AV-RD-0001', cond: { score: 2 }, rul: 15, crc: 320000, backlog: 0, inspected: `${Y1}-05-20T00:00:00Z` }, { id: 'AV-UNKNOWN-9', cond: { score: 5 }, rul: 1 }] } })); return; }
          if (req.method === 'GET' && req.url === '/api/v2/forecast') { seen.gets.push(req.url); res.end(JSON.stringify({ data: { records: [{ cls: 'ROADS', fy: String(fyA), kind: 'renewal', value: 777000 }] } })); return; }
          if (req.method === 'POST' && req.url === '/api/v2/register') { seen.posts.push(JSON.parse(d)); res.end(JSON.stringify({ accepted: JSON.parse(d).assets.length, rejected: 0 })); return; }
          res.end('{}');
        });
      });
      await new Promise((r) => av.listen(4392, '127.0.0.1', r));
      let r = await G('/api/assets/asset-vision/api');
      ok('The Asset Vision API connection ships switched off', r.status === 200 && r.body.enabled === false);
      r = await P('/api/assets/asset-vision/api', { lifecyclePath: 'api/v2/lifecycle' });
      ok('A path that is not a path is refused', r.status === 400);
      r = await P('/api/assets/asset-vision/api', { baseUrl: 'http://127.0.0.1:4392', authType: 'api_key', authHeader: 'X-Api-Key', secret: 'av-key-1234567890', lifecyclePath: '/api/v2/lifecycle', forecastPath: '/api/v2/forecast', pushPath: '/api/v2/register',
        fieldMap: { items: 'data.records', assetId: 'id', condition: 'cond.score', remainingLife: 'rul', replacementCost: 'crc', costToSatisfactory: 'backlog', assessedOn: 'inspected', assetClass: 'cls', financialYear: 'fy', workType: 'kind', amount: 'value' }, enabled: true });
      ok('The address, the key (sealed), the paths and Asset Vision\'s own field names are set on the connection', r.status === 200 && r.body.hasSecret === true && r.body.enabled === true && !JSON.stringify(r.body).includes('av-key-1234567890'));
      const imports0 = ((await G('/api/assets/asset-vision/imports')).body || []).length;
      r = await P('/api/assets/asset-vision/api/sync', {});
      ok('A sync pulls the lifecycle figures and the forecast, with the key on every call', r.status === 200 && seen.gets.length === 2 && seen.badKey === 0, JSON.stringify(r.body).slice(0, 300));
      ok('…through the same loaders as a file: the asset it holds updated, the one it does not kept as unmatched', n(r.body.lifecycle?.applied) === 1 && n(r.body.lifecycle?.unmatched) === 1 && n((await G(`/api/assets/${avRoad.id}`)).body.condition) === 2, JSON.stringify(r.body.lifecycle));
      ok('…and the forecast becomes the current Asset Vision forecast', n(r.body.forecast?.rows) === 1 && near(((await G('/api/assets/combined-forecast?horizon=10')).body.classes || []).find((k) => k.classId === roads.id)?.values[at(fyA)], 777000));
      ok('…each one recorded as an import from the API', ((await G('/api/assets/asset-vision/imports')).body || []).length === imports0 + 2);
      ok('LGERP\'s register changes are pushed to Asset Vision, keyed by the Asset Vision id where there is one', seen.posts.length === 1 && seen.posts[0].assets.some((a) => a.assetVisionId === 'AV-RD-0001' && n(a.condition) === 2) && n(r.body.push?.sent) === seen.posts[0].assets.length, JSON.stringify(r.body.push));
      await P('/api/assets/asset-vision/api', { secret: 'wrong-key' });
      r = await P('/api/assets/asset-vision/api/sync', {});
      ok('A refused key stops the sync with Asset Vision\'s answer, and nothing is loaded', r.status === 400 && /HTTP 401/.test(r.body?.message || '') && ((await G('/api/assets/asset-vision/imports')).body || []).length === imports0 + 2);
      await P('/api/assets/asset-vision/api', { enabled: false });
      av.close();
    }

    section('Z. The six asset routes nothing named');
    const NOPEA = '00000000-0000-4000-8000-000000000000';
    let z = await G('/api/assets/summary');
    ok('The asset position summary reads', z.status === 200 && !!z.body, `status ${z.status}`);
    z = await G('/api/assets/list/count');
    const aCount = typeof z.body === 'number' ? z.body : (z.body?.total ?? z.body?.count);
    ok('…and the register count beside it reads a number', z.status === 200 && Number.isFinite(Number(aCount)), JSON.stringify(z.body));

    const anyAsset = ((await G('/api/assets/list')).body?.rows || (await G('/api/assets/list')).body || [])[0];
    ok('There is an asset to work on', !!anyAsset?.id);
    const comp = await P(`/api/assets/${anyAsset.id}/components`, { name: 'Coverage component', cost: 1000, usefulLife: 10 });
    ok('A component can be added to an asset', comp.status < 300, `status ${comp.status} ${String(comp.text || '').slice(0, 140)}`);
    const compId = comp.body?.id || (Array.isArray(comp.body) ? comp.body.find((x) => x.name === 'Coverage component')?.id : null);
    ok('Deleting a component that is not there is refused, rather than leaving an asset depreciating twice over the same money',
      (await api('DELETE', `/api/assets/components/${NOPEA}`, null, tok)).status === 404);
    if (compId) ok('…and deleting one that is there still works',
      (await api('DELETE', `/api/assets/components/${compId}`, null, tok)).status < 300);

    const strat = await P(`/api/assets/${anyAsset.id}/strategic`, { criticality: 4, targetCondition: 3, requiredAnnualMaintenance: 1200 });
    ok('An asset\'s strategic attributes can be saved', strat.status < 300, `status ${strat.status} ${String(strat.text || '').slice(0, 140)}`);
    ok('…and a criticality that is not a number at all is refused by name, rather than reaching Postgres as NaN and coming back as a bare 400',
      (await P(`/api/assets/${anyAsset.id}/strategic`, { criticality: 'high' })).status === 400);
    ok('Saving strategic attributes on an asset that is not there is refused',
      (await P(`/api/assets/${NOPEA}/strategic`, { criticality: 3 })).status === 404);
    ok('Removing a service level that is not there is refused',
      (await P(`/api/assets/service-levels/${NOPEA}/remove`, {})).status === 404);

  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  }

  console.log(`\n==================================================`);
  console.log(`  FIXED-ASSETS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The asset register is working and reconciles to the ledger.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fixed-assets self-test could not run:', e.message); process.exit(2); });
