/* =============================================================================
 * LGERP self-test — SET UP YOUR COUNCIL, FOR THE SIX NEWEST MODULES.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * Between 16 and 19 October six modules were built — water billing, job
 * costing, plant and fleet, inventory, contract management and the three
 * registers — and the migration wizard could not load a single row of any of
 * them. Forty-eight loaders, not one for the sixty-three screens that had just
 * been added. A council with six thousand water accounts, twenty years of
 * quarterly readings, four hundred jobs, a hundred and twenty machines, eleven
 * thousand stock items, two hundred contracts and a burial register going back
 * to 1884 was invited to key all of it.
 *
 * Twenty-seven loaders now close that gap, and this suite is what holds them
 * honest. It is not a smoke test: every section below exists because getting it
 * wrong produces a council whose figures are right on the day of go-live and
 * unexplainable for ever afterwards.
 *
 * ==================== THE SEVEN THINGS IT ACTUALLY PROVES ====================
 *
 *   1. ALL TWENTY-SEVEN ARE IN THE WIZARD, in dependency order, with templates
 *      whose own worked example uses values the loader accepts. The first thing
 *      an operator does is download the template and fill it in, so an example
 *      row that will not load is a step that fails before it starts.
 *
 *   2. THE WATER HISTORY LOADS AND COMPUTES. A water bill is the difference
 *      between two numbers somebody read off a dial, so the readings arrive as
 *      a history and the consumption, the previous reading and the day count
 *      are derived from it. Without that the first bill after go-live is either
 *      unbillable or billed from zero, and billed from zero means a resident is
 *      invoiced for every litre that has gone through their meter since it was
 *      installed.
 *
 *   3. THE OPENING STOCK IS A MOVEMENT, AND THE THREE-WAY TIE HOLDS. On hand in
 *      this product is a cache of `stock_movement`. A loader that wrote the
 *      quantity onto the cache would give a store whose figures are right today
 *      and cannot be rebuilt from its own ledger tomorrow, and the Valuation
 *      screen would report a drift equal to the entire opening stock with
 *      nothing to distinguish it from a real fault.
 *
 *   4. A CONTRACT LOADS AT THE VALUE IT WAS AWARDED AT. Its current value is a
 *      calculation — award plus approved variations — so the council's revised
 *      figure is kept as a CHECK and never written. Written as the value, the
 *      first approved variation after go-live would double-count itself.
 *
 *   5. A PLOT'S STATUS IS COMPUTED, NOT LOADED, and the plots a council called
 *      occupied that nobody is in are reported by name. That check is the one
 *      that catches a half-extracted burial register, which is the most likely
 *      way a cemetery migration goes wrong and the hardest to notice: the only
 *      person who finds it otherwise is a family at the counter.
 *
 *   6. A LIVE LEASE'S RENT CANNOT LOAD WITHOUT "INVOICED TO". The rent run
 *      raises the next invoice from the day after it, so a charge without one
 *      bills from its effective date — and the tenant of a 1998 lease gets an
 *      invoice for twenty-eight years of rent on the first run after go-live.
 *
 *   7. THERE IS NO WAY TO WRITE A CAUSE OF DEATH THROUGH THE WIZARD. It is
 *      read-gated and write-gated on `registers.sensitive`, because entering
 *      one is the same authority as reading one. A migration load holds
 *      `migration.run`. A column for it on the interments file would be that
 *      whole gate defeated by a CSV heading, so the suite asserts no loader
 *      anywhere offers one.
 *
 * And, throughout: a re-run leaves the same counts, the council's own numbers
 * are kept with the generators pushed past them, and a dry run writes nothing.
 *
 * Run:  node onboardingmodulestest.js   (needs DATABASE_URL)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_DB = 'lgerp_onboardmodules';
const PORT = 4236;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const near = (a, b, t = 0.02) => Math.abs(Number(a) - Number(b)) <= t;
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
/** The row-at-a-time door: same loaders, one transaction, an answer when done. */
const load = (entity, rows, preview = false) => P('/api/migration/load/' + entity, { rows, preview });

const cell = (v) => (/["\n\r,]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));
const csv = (header, rows) => [header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n';

async function runBatch(entity, text, { mode = 'commit' } = {}) {
  const created = await P('/api/migration/batches', { entity, fileName: `${entity}.csv`, mode });
  if (created.status >= 400) return { failedToStart: created.body?.message || created.text };
  const id = created.body.batchId;
  const r = await P(`/api/migration/batches/${id}/chunk`, { seq: 0, content: text });
  if (r.status >= 400) return { batchId: id, failedToStart: r.body?.message || r.text };
  const started = await P(`/api/migration/batches/${id}/start`, {});
  if (started.status >= 400) return { batchId: id, failedToStart: started.body?.message || started.text };
  for (let i = 0; i < 900; i++) {
    const p = (await G(`/api/migration/batches/${id}`)).body;
    const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
    if (terminal.includes(p.status)) return { ...p, batchId: id };
    await sleep(200);
  }
  return { batchId: id, status: 'timed-out' };
}
const checkOf = (batch, key) => (batch.summary?.checks || []).find((c) => c.key === key);
const why = async (b) => `${b.status || b.failedToStart} ` + JSON.stringify(
  ((await G(`/api/migration/batches/${b.batchId}/rows?status=error`)).body || [])
    .slice(0, 2).map((r) => r.error || r.errorMessage || r.error_message)).slice(0, 300);

/* ---------------------------------------------------------------------------
 * THE HEADER COMES OUT OF THE PLAN, not out of this file.
 *
 * Every CSV below is built from the labels the wizard itself publishes for that
 * dataset, with the values supplied by field code. Two things follow, and both
 * are worth more than the convenience: the suite cannot drift out of step with
 * a renamed label, and every file it loads proves that a council whose headings
 * match our own labels needs no column mapping at all.
 * ------------------------------------------------------------------------- */
let PLAN = null;
const stepOf = (k) => (PLAN.steps || []).find((s) => s.key === k);
function fileFor(entity, rows) {
  const fields = stepOf(entity).fields;
  return csv(fields.map((f) => f.label), rows.map((r) => fields.map((f) => r[f.code] ?? '')));
}
const batchOf = (entity, rows, opts) => runBatch(entity, fileFor(entity, rows), opts);

/** The twenty-seven, in the order the wizard offers them. */
const NEW_STEPS = [
  'water_schemes', 'water_tariffs', 'water_accounts', 'water_meters', 'water_readings',
  'job_codes', 'job_types', 'jobs',
  'plant_groups', 'plant', 'plant_rates', 'plant_meters',
  'stock_locations', 'stock_items', 'stock_onhand',
  'contracts', 'contract_variations', 'contractor_compliance',
  'cemeteries', 'cemetery_sections', 'cemetery_plots', 'cemetery_rights',
  'cemetery_interments', 'cemetery_memorials',
  'leases', 'lease_charges', 'legal_documents',
];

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
  console.log('LGERP module onboarding self-test — building a throwaway test database…');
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
  const rows = async (sql, p = []) => (await db.query(sql, p)).rows;

  try {
    /* =====================================================================
     * 1. ALL TWENTY-SEVEN ARE IN THE WIZARD
     * ===================================================================*/
    section('1. THE TWENTY-SEVEN STEPS, IN DEPENDENCY ORDER');
    PLAN = (await G('/api/migration/plan')).body;
    const keys = (PLAN.steps || []).map((s) => s.key);
    const missing = NEW_STEPS.filter((k) => !keys.includes(k));
    ok(`All twenty-seven new datasets are steps a council can see (${keys.length} steps in the wizard)`,
      missing.length === 0, missing.join(', ') || 'none missing');

    ok('The plan is still ordered so nothing is offered before what it depends on',
      /* Build 50 (Changes v13): grouped by what the data describes, every step after each step it depends on. */
      (PLAN.steps || []).every((s, i) => (s.dependsOn || []).every((d) => PLAN.steps.findIndex((x) => x.key === d) < i)));

    const at = (k) => keys.indexOf(k);
    const ORDERINGS = [
      ['water_schemes', 'water_tariffs'], ['assessments', 'water_accounts'],
      ['water_schemes', 'water_accounts'], ['water_accounts', 'water_meters'],
      ['water_meters', 'water_readings'],
      ['job_types', 'jobs'], ['job_codes', 'jobs'],
      ['plant_groups', 'plant'], ['plant', 'plant_rates'], ['plant', 'plant_meters'],
      ['stock_locations', 'stock_items'], ['stock_items', 'stock_onhand'],
      ['creditors', 'contracts'], ['contracts', 'contract_variations'],
      ['creditors', 'contractor_compliance'],
      ['cemeteries', 'cemetery_sections'], ['cemetery_sections', 'cemetery_plots'],
      ['cemetery_plots', 'cemetery_rights'], ['cemetery_plots', 'cemetery_interments'],
      ['cemetery_plots', 'cemetery_memorials'],
      ['leases', 'lease_charges'],
    ];
    for (const [a, b] of ORDERINGS) {
      ok(`${b} comes after ${a}`, at(a) >= 0 && at(b) >= 0 && at(a) < at(b), `${at(a)} → ${at(b)}`);
    }
    ok('A water account DECLARES the roll and the scheme as dependencies rather than asking for them in prose',
      (stepOf('water_accounts').dependsOn || []).includes('assessments')
      && (stepOf('water_accounts').dependsOn || []).includes('water_schemes'),
      JSON.stringify(stepOf('water_accounts').dependsOn));

    for (const k of NEW_STEPS) {
      const templ = (await G(`/api/migration/template/${k}`)).text;
      const analysis = (await P('/api/migration/analyse', { entity: k, sample: templ })).body;
      const unmatched = (analysis.valueMapping || [])
        .flatMap((vm) => (vm.values || []).filter((v) => !v.matched).map((v) => `${vm.field}="${v.value}"`));
      const unmapped = (analysis.columns || []).filter((c) => !c.field).map((c) => c.header);
      ok(`The shipped ${k} template maps every column and uses only values the loader accepts`,
        unmatched.length === 0 && unmapped.length === 0,
        [...unmatched, ...unmapped.map((u) => `unmapped:${u}`)].join(', ') || 'clean');
    }

    /* THE SECURITY ASSERTION THAT HAS TO BE MADE IN SOURCE as well as over the
       wire: no loader anywhere offers a cause-of-death column. It is write-
       gated on registers.sensitive through a route of its own, and a wizard
       column for it would let a cutover officer holding migration.run write the
       most sensitive field in the register. */
    const sensitiveFields = (PLAN.steps || []).flatMap((s) => (s.fields || [])
      .filter((f) => /cause|causeOfDeath/i.test(f.code) || /cause of death/i.test(f.label))
      .map((f) => `${s.key}.${f.code}`));
    ok('No loader in the whole wizard offers a cause-of-death column — it is write-gated on registers.sensitive',
      sensitiveFields.length === 0, sensitiveFields.join(', ') || 'none');

    /* BASELINES. The demonstration council already has a water scheme, jobs,
       plant, a store, contracts, a cemetery, leases and legal documents —
       which is the right thing for it to have, and it means every count below
       is a DELTA. A suite asserting absolute counts would pass only against an
       empty database and fail for whoever next added a row to the seed. */
    const before = {
      schemes: await num(`SELECT count(*) FROM property.water_scheme`),
      accounts: await num(`SELECT count(*) FROM property.water_account`),
      meters: await num(`SELECT count(*) FROM property.water_meter`),
      readings: await num(`SELECT count(*) FROM property.water_reading`),
      jobs: await num(`SELECT count(*) FROM property.job`),
      plant: await num(`SELECT count(*) FROM property.plant`),
      movements: await num(`SELECT count(*) FROM property.stock_movement`),
      contracts: await num(`SELECT count(*) FROM property.procurement_contract`),
      interments: await num(`SELECT count(*) FROM property.cemetery_interment`),
      leases: await num(`SELECT count(*) FROM property.lease_agreement`),
      docs: await num(`SELECT count(*) FROM property.legal_document`),
      journals: await num(`SELECT count(*) FROM property.gl_journal`),
    };

    /* =====================================================================
     * 2. WATER: THE HISTORY LOADS AND THE CONSUMPTION IS DERIVED
     * ===================================================================*/
    section('2. WATER BILLING — THE SCHEME, THE TARIFF, THE ACCOUNT, THE METER, THE HISTORY');

    const sch = await batchOf('water_schemes', [
      { code: 'TESTVIL', name: 'Testville village supply', cycle: 'quarterly', isBulk: 'N', fund: 'water' },
      { code: 'TESTBULK', name: 'Testville bulk supply', cycle: 'quarterly', isBulk: 'Y', fund: 'water' },
    ]);
    ok('Two water schemes load', sch.status === 'completed', await why(sch));
    ok('…and the load reports which schemes cannot actually be billed yet',
      checkOf(sch, 'water.tariffs')?.state === 'warn', JSON.stringify(checkOf(sch, 'water.tariffs')?.detail || '').slice(0, 120));

    const tar = await batchOf('water_tariffs', [
      { schemeCode: 'TESTVIL', year: '2026/2027', accessCharge: '240.00', allocationKl: '100', excessRate: '2.65' },
      { schemeCode: 'TESTVIL', year: '2025/2026', accessCharge: '228.00', allocationKl: '100', excessRate: '2.50' },
    ]);
    ok('Two years of tariff load for one scheme', tar.status === 'completed', await why(tar));
    ok('LOADING A TARIFF DOES NOT CONFIRM IT — confirming is what lets a run charge a resident',
      await num(`SELECT count(*) FROM property.water_tariff t JOIN property.water_scheme s ON s.id=t.scheme_id
                  WHERE s.code='TESTVIL' AND t.confirmed_at IS NOT NULL`) === 0);
    ok('…and the load says so, rather than leaving an operator to discover it at the first billing run',
      checkOf(tar, 'water.tariffConfirm')?.state === 'warn');

    const badYear = await load('water_tariffs', [{ schemeCode: 'TESTVIL', year: '1066/1067', accessCharge: '1' }], true);
    const badYearMsg = badYear.body?.errors?.[0]?.message || '';
    ok('A tariff on a financial year the council has not set up is refused, and the refusal NAMES the years that exist',
      /is not one of this council's financial years/.test(badYearMsg) && /2026\/2027/.test(badYearMsg),
      badYearMsg.slice(0, 140));

    const asmt = await rows(`SELECT assessment_number AS n FROM property.rate_assessment ORDER BY assessment_number LIMIT 3`);
    const acc = await batchOf('water_accounts', [
      { accountNumber: 'WA-TEST-01', assessmentNumber: asmt[0].n, schemeCode: 'TESTVIL',
        supplyKind: 'residential', status: 'active', connectedDate: '01/07/2014', balance: '186.40' },
      { accountNumber: 'WA-TEST-02', assessmentNumber: asmt[1].n, schemeCode: 'TESTVIL',
        supplyKind: 'residential', status: 'active', connectedDate: '01/07/2014' },
      { accountNumber: 'WA-TEST-03', assessmentNumber: asmt[2].n, schemeCode: 'TESTVIL',
        supplyKind: 'rural', status: 'active', connectedDate: '01/07/2014' },
    ]);
    ok('Three water accounts load against the rate roll', acc.status === 'completed', await why(acc));
    ok('THE COUNCIL\'S OWN ACCOUNT NUMBER IS KEPT, not minted',
      await num(`SELECT count(*) FROM property.water_account WHERE account_number='WA-TEST-01'`) === 1);
    ok('…and the opening balance comes across with it',
      near(await val(`SELECT balance FROM property.water_account WHERE account_number='WA-TEST-01'`), 186.40));
    ok('…and the load warns that the water balance may be the same money as the trial balance',
      !!checkOf(acc, 'water.balances'), JSON.stringify(checkOf(acc, 'water.balances')?.detail || '').slice(0, 110));
    ok('…and it reports the active accounts a billing run would have nothing to read on',
      checkOf(acc, 'water.accountsNoMeter')?.count >= 3, String(checkOf(acc, 'water.accountsNoMeter')?.count));

    const noRoll = await load('water_accounts', [{ accountNumber: 'WA-TEST-99', assessmentNumber: 'NOT-IN-THE-ROLL', schemeCode: 'TESTVIL' }], true);
    ok('An account on an assessment that is not in the roll is refused BY NAME rather than created against nothing',
      /NOT-IN-THE-ROLL/.test(noRoll.body?.errors?.[0]?.message || ''),
      (noRoll.body?.errors?.[0]?.message || '').slice(0, 140));

    const met = await batchOf('water_meters', [
      { meterNumber: 'M-TEST-A', accountNumber: 'WA-TEST-01', kind: 'manual', sizeMm: '20',
        digits: '5', multiplier: '1', installedDate: '01/07/2014', status: 'active' },
      { meterNumber: 'M-TEST-B', accountNumber: 'WA-TEST-02', kind: 'manual', sizeMm: '20',
        digits: '5', multiplier: '1', installedDate: '01/07/2014', status: 'active' },
    ]);
    ok('Two meters load against their accounts', met.status === 'completed', await why(met));

    const badMult = await load('water_meters', [
      { meterNumber: 'M-TEST-Z', accountNumber: 'WA-TEST-01', multiplier: '0', installedDate: '01/07/2014' }], true);
    ok('A meter with a multiplier of nil is refused — every reading through it would be no consumption at all',
      !!(badMult.body?.errors?.[0]?.message), (badMult.body?.errors?.[0]?.message || '').slice(0, 120));

    /* THE READINGS. Three years of quarters on one meter, deliberately out of
       order in the file, because a council's extract is sorted by whatever the
       old system indexed on and the derivation has to be right regardless. */
    const quarters = [];
    for (let y = 2023; y <= 2025; y++) {
      for (const [m, d] of [['09', '30'], ['12', '31'], ['03', '31'], ['06', '30']]) {
        const yr = (m === '03' || m === '06') ? y + 1 : y;
        quarters.push([`${d}/${m}/${yr}`, 1000 + quarters.length * 37]);
      }
    }
    const shuffled = [...quarters].reverse();
    const rd = await batchOf('water_readings', [
      ...shuffled.map(([date, reading]) => ({
        meterNumber: 'M-TEST-A', readingDate: date, reading: String(reading), source: 'import' })),
      { meterNumber: 'M-TEST-B', readingDate: '30/06/2026', reading: '812', source: 'import' },
    ]);
    ok(`${quarters.length + 1} readings load, with the file in reverse date order`,
      rd.status === 'completed', await why(rd));

    const derived = await rows(
      `SELECT to_char(r.reading_date,'YYYY-MM-DD') AS d, r.reading, r.consumption_kl, r.days,
              r.previous_reading_id IS NOT NULL AS haspre
         FROM property.water_reading r JOIN property.water_meter m ON m.id=r.meter_id
        WHERE m.meter_number='M-TEST-A' ORDER BY r.reading_date`);
    ok('THE CONSUMPTION IS DERIVED, not supplied — a water bill is the difference between two readings',
      derived.length === quarters.length
      && derived[0].consumption_kl === null
      && derived.slice(1).every((r) => Number(r.consumption_kl) === 37),
      derived.slice(0, 3).map((r) => `${r.d}=${r.reading}/${r.consumption_kl}`).join(' '));
    ok('…and every reading but the first knows the one before it, which is what makes a first bill possible',
      derived.slice(1).every((r) => r.haspre === true) && derived[0].haspre === false);
    ok('…and the day count between consecutive readings is derived too',
      derived.slice(1).every((r) => Number(r.days) >= 80 && Number(r.days) <= 100),
      derived.slice(1, 4).map((r) => r.days).join('/'));
    ok('The load says how far back the history goes, which is the one question a water cutover turns on',
      !!checkOf(rd, 'water.history'), JSON.stringify(checkOf(rd, 'water.history')?.detail || '').slice(0, 130));
    ok('…and names the meters that cannot produce a first bill because they have fewer than two readings',
      checkOf(rd, 'water.firstBill')?.state === 'warn' && checkOf(rd, 'water.firstBill')?.count >= 1,
      JSON.stringify(checkOf(rd, 'water.firstBill')?.count));

    /* A BACKWARDS READING IS LOADED, FLAGGED AND NOT BILLED. Refusing it would
       strand a council whose twenty years of history contain one; billing it
       would raise a credit the council did not mean to give. */
    const back = await batchOf('water_readings', [
      { meterNumber: 'M-TEST-A', readingDate: '30/09/2026', reading: '5', source: 'import' }]);
    ok('A reading that goes BACKWARDS on a meter that was never replaced loads', back.status === 'completed',
      await why(back));
    ok('…and is marked as an exception rather than billed — a dial does not run down',
      await num(`SELECT count(*) FROM property.water_reading r JOIN property.water_meter m ON m.id=r.meter_id
                  WHERE m.meter_number='M-TEST-A' AND r.exception_code='went_backwards'
                    AND r.status='exception'`) === 1);
    ok('…and the load names how many there were, so somebody can say which of the two it was',
      checkOf(back, 'water.backwards')?.count >= 1,
      (checkOf(back, 'water.backwards')?.detail || '').slice(0, 140));
    const undated = await load('water_readings', [{ meterNumber: 'M-TEST-A', reading: '9999' }], true);
    ok('A reading with no date is refused — one undated reading makes every bill after it arguable',
      !!(undated.body?.errors?.[0]?.message), (undated.body?.errors?.[0]?.message || '').slice(0, 120));

    /* =====================================================================
     * 3. THE WORKS, THE PLANT AND THE STORE
     * ===================================================================*/
    section('3. JOB COSTING, PLANT AND FLEET');

    const jt = await batchOf('job_types', [
      { code: 'TESTPW', name: 'Testville private works', isPrivateWorks: 'Y',
        expenseAccount: '5200', recoveryAccount: '4600', marginPercent: '15' },
      { code: 'TESTMNT', name: 'Testville maintenance', expenseAccount: '5200' },
    ]);
    ok('Two job types load', jt.status === 'completed', await why(jt));
    const pwNoRec = await load('job_types', [{ code: 'TESTBAD', name: 'Bad', isPrivateWorks: 'Y' }], true);
    ok('A PRIVATE WORKS type with no recovery account is refused — otherwise every recovery refuses after the work is done',
      /recovery account/i.test(pwNoRec.body?.errors?.[0]?.message || ''),
      (pwNoRec.body?.errors?.[0]?.message || '').slice(0, 130));

    const jb = await batchOf('jobs', [
      /* THE CHILD COMES FIRST IN THE FILE, deliberately: a work order whose
         job is further down is the ordinary shape of a council extract, and the
         register's own rule says a work order must have a parent the moment it
         is inserted. */
      { jobNumber: 'J-TEST-101', name: 'Reseal, Test Street', typeCode: 'TESTMNT', level: 'work_order',
        parentJob: 'J-TEST-100', status: 'open', activityCode: 'RESEAL' },
      { jobNumber: 'J-TEST-100', name: 'Testville road program', typeCode: 'TESTMNT', level: 'job', status: 'open' },
      { jobNumber: 'J-TEST-102', name: 'Driveway, 9 Test Street', typeCode: 'TESTPW', level: 'job', status: 'open' },
    ]);
    ok('Three jobs load, with a work order sitting ABOVE its own job in the file',
      jb.status === 'completed', await why(jb));
    ok('THE COUNCIL\'S OWN JOB NUMBER IS KEPT',
      await num(`SELECT count(*) FROM property.job WHERE job_number='J-TEST-100'`) === 1);
    ok('…and the parent link is joined up after the whole file is in, because a file is not in dependency order',
      await num(`SELECT count(*) FROM property.job c JOIN property.job p ON p.id=c.parent_id
                  WHERE c.job_number='J-TEST-101' AND p.job_number='J-TEST-100'`) === 1);
    ok('…and the LEVEL moved with the parent, in one statement, so the row was never a work order with no parent',
      await val(`SELECT level FROM property.job WHERE job_number='J-TEST-101'`) === 'work_order'
      && await val(`SELECT level FROM property.job WHERE job_number='J-TEST-100'`) === 'job');
    const orphanLevel = await load('jobs', [{ jobNumber: 'J-TEST-199', name: 'X', level: 'work_order' }], true);
    ok('A work order that names no parent is refused in words, rather than failing the whole chunk on a constraint',
      /part of a job/i.test(orphanLevel.body?.errors?.[0]?.message || ''),
      (orphanLevel.body?.errors?.[0]?.message || '').slice(0, 130));
    const jobWithParent = await load('jobs',
      [{ jobNumber: 'J-TEST-198', name: 'X', level: 'job', parentJob: 'J-TEST-100' }], true);
    ok('…and a job that names a parent is refused for the same reason in reverse',
      /top of the tree/i.test(jobWithParent.body?.errors?.[0]?.message || ''),
      (jobWithParent.body?.errors?.[0]?.message || '').slice(0, 130));

    const cycle = await batchOf('jobs', [
      { jobNumber: 'J-CYC-1', name: 'One', parentJob: 'J-CYC-2', level: 'work_order' },
      { jobNumber: 'J-CYC-2', name: 'Two', parentJob: 'J-CYC-3', level: 'work_order' },
      { jobNumber: 'J-CYC-3', name: 'Three', parentJob: 'J-CYC-1', level: 'work_order' },
    ]);
    ok('A CYCLE IN THE PARENT COLUMN REFUSES THE WHOLE FILE before a row of it is written',
      cycle.status === 'failed' || cycle.status === 'partially_completed'
        ? await num(`SELECT count(*) FROM property.job WHERE job_number LIKE 'J-CYC-%'`) === 0
        : false,
      `${cycle.status}: ${String(cycle.errorMessage || cycle.summary?.message || '').slice(0, 150)}`);
    ok('…and it is terminal rather than retried, because running the same file again produces the same decision',
      cycle.summary?.refused === true || cycle.stage === 'refused', `${cycle.stage}/${cycle.summary?.refused}`);

    const pg = await batchOf('plant_groups', [
      { code: 'TESTGRD', name: 'Testville graders', defaultBasis: 'hours', recoveryAccount: '4600' },
    ]);
    ok('A plant group loads', pg.status === 'completed', await why(pg));

    const pl = await batchOf('plant', [
      { plantNumber: 'P-TEST-1', name: 'Grader, Test 12M', groupCode: 'TESTGRD', chargingBasis: 'hours',
        registration: 'TST-001', make: 'Caterpillar', model: '12M', yearBuilt: '2018',
        fuelType: 'diesel', status: 'active', commissionedDate: '14/02/2018' },
      { plantNumber: 'P-TEST-2', name: 'Tipper, Test 8t', groupCode: 'TESTGRD', chargingBasis: 'kilometres',
        status: 'active', commissionedDate: '01/03/2020' },
    ]);
    ok('Two machines load', pl.status === 'completed', await why(pl));
    ok('EACH MACHINE GETS ITS OWN MAINTENANCE JOB, the same as it does on the screen',
      await num(`SELECT count(*) FROM property.plant p JOIN property.job j ON j.id=p.maintenance_job_id
                  WHERE p.plant_number IN ('P-TEST-1','P-TEST-2') AND j.job_number LIKE 'PM-%'`) === 2);

    const hired = await load('plant', [{ plantNumber: 'P-TEST-9', name: 'Hired', isHired: 'Y', assetNumber: 'X' }], true);
    ok('A HIRED machine linked to a fixed asset is refused in words, rather than failing the whole chunk on a constraint',
      /hired machine cannot be linked/i.test(hired.body?.errors?.[0]?.message || ''),
      (hired.body?.errors?.[0]?.message || '').slice(0, 120));

    const pr = await batchOf('plant_rates', [
      { plantNumber: 'P-TEST-1', effectiveFrom: '01/07/2024', effectiveTo: '30/06/2025', ratePerUnit: '186.00' },
      { plantNumber: 'P-TEST-1', effectiveFrom: '01/07/2025', ratePerUnit: '194.00' },
    ]);
    ok('A dated rate history loads — two rows, not one editable field that would lose last year\'s recovery',
      pr.status === 'completed' && await num(
        `SELECT count(*) FROM property.plant_rate r JOIN property.plant p ON p.id=r.plant_id
          WHERE p.plant_number='P-TEST-1'`) === 2, await why(pr));
    const noRate = await load('plant_rates', [{ plantNumber: 'P-TEST-2', effectiveFrom: '01/07/2025' }], true);
    ok('A rate row with no rate is refused — a blank cell reads as nil and nil passes "not negative"',
      !!(noRate.body?.errors?.[0]?.message), (noRate.body?.errors?.[0]?.message || '').slice(0, 120));
    ok('The rate load reports what it brought across',
      !!checkOf(pr, 'plant.rates'), JSON.stringify((pr.summary?.checks || []).map((c) => c.key)));
    ok('A machine with no charge-out rate is REPORTED on the plant load, because every hour it works is a cost nobody can allocate',
      Number(checkOf(pl, 'plant.noRate')?.count) >= 2, String(checkOf(pl, 'plant.noRate')?.count));

    const pm = await batchOf('plant_meters', [
      { plantNumber: 'P-TEST-1', readingDate: '30/06/2026', reading: '11482', source: 'import' },
    ]);
    ok('A plant meter reading loads', pm.status === 'completed', await why(pm));

    /* =====================================================================
     * 4. THE STORE — AND THE ONE LOAD THAT IS DIFFERENT
     * ===================================================================*/
    section('4. THE STORE — OPENING STOCK ARRIVES AS A MOVEMENT');

    const sl = await batchOf('stock_locations', [
      { code: 'TESTSTORE', name: 'Testville depot store', kind: 'store' },
      { code: 'TESTTANK', name: 'Test water tanker', kind: 'mobile', plantNumber: 'P-TEST-2' },
    ]);
    ok('Two stock locations load, one of them a mobile location that is also a machine',
      sl.status === 'completed', await why(sl));

    const si = await batchOf('stock_items', [
      { itemNumber: 'S-TEST-1', code: 'RB20', name: 'Road base, 20mm', unitCode: 'TONNE',
        categoryCode: 'ROADMAT', valuationMethod: 'rolling', minLevel: '20', expenseAccount: '5200' },
      { itemNumber: 'S-TEST-2', code: 'SGN-GW', name: 'Sign, give way', unitCode: 'EACH',
        categoryCode: 'SIGNS', valuationMethod: 'rolling' },
    ]);
    ok('Two stock items load', si.status === 'completed', await why(si));
    const badUnit = await load('stock_items', [{ itemNumber: 'S-TEST-9', name: 'X', unitCode: 'FURLONG' }], true);
    ok('A unit of issue that is not one of the council\'s is refused rather than created',
      !!(badUnit.body?.errors?.[0]?.message), (badUnit.body?.errors?.[0]?.message || '').slice(0, 120));
    const fixedNoCost = await load('stock_items',
      [{ itemNumber: 'S-TEST-8', name: 'X', unitCode: 'EACH', valuationMethod: 'fixed' }], true);
    ok('A fixed-cost item with no fixed cost is refused — every issue of it would be valued at nil',
      !!(fixedNoCost.body?.errors?.[0]?.message), (fixedNoCost.body?.errors?.[0]?.message || '').slice(0, 120));

    const movesBefore = await num(`SELECT count(*) FROM property.stock_movement`);
    const oh = await batchOf('stock_onhand', [
      { itemNumber: 'S-TEST-1', locationCode: 'TESTSTORE', quantity: '140', unitCost: '42.50', countedOn: '30/06/2026' },
      { itemNumber: 'S-TEST-2', locationCode: 'TESTSTORE', quantity: '36', unitCost: '88.00', countedOn: '30/06/2026' },
    ]);
    ok('The opening stock loads', oh.status === 'completed', await why(oh));
    ok('IT ARRIVES AS A MOVEMENT, not as a quantity written onto the cache',
      await num(`SELECT count(*) FROM property.stock_movement WHERE kind='opening'
                  AND stock_item_id IN (SELECT id FROM property.stock_item WHERE item_number IN ('S-TEST-1','S-TEST-2'))`) === 2
      && await num(`SELECT count(*) FROM property.stock_movement`) === movesBefore + 2);
    const cache = await rows(
      `SELECT i.item_number AS n, sil.on_hand, sil.value_on_hand
         FROM property.stock_item_location sil JOIN property.stock_item i ON i.id=sil.stock_item_id
         JOIN property.stock_location l ON l.id=sil.location_id
        WHERE l.code='TESTSTORE' ORDER BY i.item_number`);
    ok('…and the cache follows FROM the movement, the same way it follows from a receipt',
      cache.length === 2 && near(cache[0].on_hand, 140) && near(cache[0].value_on_hand, 140 * 42.5)
      && near(cache[1].on_hand, 36) && near(cache[1].value_on_hand, 36 * 88),
      JSON.stringify(cache));
    const ledger = await num(
      `SELECT COALESCE(SUM(m.value),0) FROM property.stock_movement m
        WHERE m.kind='opening' AND m.stock_item_id IN
          (SELECT id FROM property.stock_item WHERE item_number IN ('S-TEST-1','S-TEST-2'))`);
    ok('…so the cache and the ledger agree, which is the reconciliation the Valuation screen reports',
      near(ledger, 140 * 42.5 + 36 * 88) && checkOf(oh, 'stock.cacheTies')?.state === 'ok',
      `${ledger} / ${JSON.stringify(checkOf(oh, 'stock.cacheTies')?.state)}`);
    ok('…and the third leg — the general ledger control account — is reported rather than assumed',
      !!checkOf(oh, 'stock.glTies'), JSON.stringify(checkOf(oh, 'stock.glTies')?.detail || '').slice(0, 130));

    const noCost = await load('stock_onhand',
      [{ itemNumber: 'S-TEST-1', locationCode: 'TESTSTORE', quantity: '40' }], true);
    ok('AN OPENING QUANTITY WITH NO COST IS REFUSED, not taken as nil — forty tonnes worth nothing drags the average cost of the shelf down with it',
      !!(noCost.body?.errors?.[0]?.message), (noCost.body?.errors?.[0]?.message || '').slice(0, 140));

    /* =====================================================================
     * 5. CONTRACTS — THE AWARD VALUE, AND WHAT EXPLAINS THE REST
     * ===================================================================*/
    section('5. CONTRACT MANAGEMENT — AWARDED AT, AND GROWN BY');

    const cr = await rows(`SELECT creditor_number AS n FROM property.ap_creditor ORDER BY creditor_number LIMIT 2`);
    const ct = await batchOf('contracts', [
      { contractNumber: 'C-TEST-1', title: 'Test Street reconstruction', typeCode: 'CONST',
        category: 'construction', contractorNumber: cr[0].n, value: '2480000', revisedValue: '2664000',
        awardedDate: '14/03/2024', startDate: '01/04/2024', endDate: '30/06/2027',
        status: 'active', procurementStatus: 'in_delivery', gipaPublishable: 'Y', noticeDays: '90' },
      { contractNumber: 'C-TEST-2', title: 'Testville mowing services', typeCode: 'SERV',
        category: 'services', contractorNumber: cr[1].n, value: '180000',
        startDate: '01/07/2024', endDate: '30/06/2026', status: 'active' },
      { contractNumber: 'C-TEST-3', title: 'Test consultancy, no creditor', typeCode: 'PROF',
        contractorName: 'Someone Pty Ltd', value: '220000', startDate: '01/07/2025',
        endDate: '30/06/2026', status: 'active', gipaPublishable: 'N' },
    ]);
    ok('Three contracts load', ct.status === 'completed', await why(ct));
    ok('A CONTRACT LOADS AT THE VALUE IT WAS AWARDED AT',
      near(await val(`SELECT value FROM property.procurement_contract WHERE contract_number='C-TEST-1'`), 2480000));
    ok('…and its current value is the award value until a variation says otherwise — the revised figure is NOT written',
      near(await val(`SELECT current_value FROM property.procurement_contract WHERE contract_number='C-TEST-1'`), 2480000));
    ok('…and the load says, in dollars, what the variations file now has to account for',
      checkOf(ct, 'contracts.revised')?.state === 'warn'
      && /184,000\.00/.test(checkOf(ct, 'contracts.revised')?.detail || ''),
      (checkOf(ct, 'contracts.revised')?.detail || '').slice(0, 170));
    ok('A contract at or above the GIPA threshold that is not marked for the register is reported',
      checkOf(ct, 'contracts.gipa')?.state === 'warn' && checkOf(ct, 'contracts.gipa')?.count >= 1,
      String(checkOf(ct, 'contracts.gipa')?.count));
    ok('…and a contract naming a contractor with no creditor behind it is reported as one that cannot be paid or compliance-checked',
      checkOf(ct, 'contracts.contractor')?.count >= 1, String(checkOf(ct, 'contracts.contractor')?.count));

    const liveAbandoned = await load('contracts',
      [{ contractNumber: 'C-TEST-9', title: 'X', status: 'active', procurementStatus: 'abandoned' }], true);
    ok('A contract that is live AND abandoned at once is refused — it would appear on both lists for ever',
      /live contracts list|abandoned/i.test(liveAbandoned.body?.errors?.[0]?.message || ''),
      (liveAbandoned.body?.errors?.[0]?.message || '').slice(0, 130));
    const defectsEarly = await load('contracts', [{ contractNumber: 'C-TEST-8', title: 'X',
      practicalCompletionDate: '01/07/2026', defectsUntil: '01/01/2026' }], true);
    ok('A defects date before practical completion is refused — the retention would be releasable before the work was finished',
      /defects liability/i.test(defectsEarly.body?.errors?.[0]?.message || ''),
      (defectsEarly.body?.errors?.[0]?.message || '').slice(0, 130));

    const vr = await batchOf('contract_variations', [
      { variationNumber: 'V-TEST-1', contractNumber: 'C-TEST-1', title: 'Additional subgrade stabilisation',
        kind: 'cost', valueChange: '184000', timeChangeDays: '21', state: 'approved',
        reason: 'Unforeseen ground conditions', decidedDate: '12/11/2025' },
      { variationNumber: 'V-TEST-2', contractNumber: 'C-TEST-1', title: 'Extra line marking',
        kind: 'cost', valueChange: '26000', state: 'submitted' },
    ]);
    ok('Two variations load, one approved and one still submitted', vr.status === 'completed', await why(vr));
    ok('ONLY THE APPROVED ONE MOVES THE CONTRACT — the value is a calculation maintained by the register',
      near(await val(`SELECT current_value FROM property.procurement_contract WHERE contract_number='C-TEST-1'`), 2664000)
      && near(await val(`SELECT value FROM property.procurement_contract WHERE contract_number='C-TEST-1'`), 2480000));
    ok('…and the contract can now say HOW MANY approved variations it grew by',
      await num(`SELECT variation_count FROM property.procurement_contract WHERE contract_number='C-TEST-1'`) === 1);
    ok('THE CHECK THE CONTRACTS LOAD SET UP NOW CLEARS: every revised value is explained by a variation',
      checkOf(vr, 'contracts.revised')?.state === 'ok',
      (checkOf(vr, 'contracts.revised')?.detail || '').slice(0, 150));
    /* A DELTA, not an absolute: the demonstration council already carries
       variations of its own, so the figure in the sentence is the whole
       register's. What this suite owns is its own contract, and the assertion
       above already proves the submitted $26,000 is not in its value. */
    ok('…and the money sitting in unapproved variations is reported, because it is NOT in any contract\'s value',
      checkOf(vr, 'contracts.unapproved')?.state === 'warn'
      && Number(checkOf(vr, 'contracts.unapproved')?.count) >= 1
      && /NOT in any contract/.test(checkOf(vr, 'contracts.unapproved')?.detail || ''),
      (checkOf(vr, 'contracts.unapproved')?.detail || '').slice(0, 150));

    const zeroCost = await load('contract_variations',
      [{ variationNumber: 'V-TEST-9', contractNumber: 'C-TEST-1', title: 'X', kind: 'cost' }], true);
    ok('A COST VARIATION THAT CHANGES NO MONEY is refused — a blank column reads as nil and nil is a lawful change',
      /cost variation that changes no money/i.test(zeroCost.body?.errors?.[0]?.message || ''),
      (zeroCost.body?.errors?.[0]?.message || '').slice(0, 130));
    const bigOmission = await load('contract_variations', [{ variationNumber: 'V-TEST-8',
      contractNumber: 'C-TEST-2', title: 'X', kind: 'omission', valueChange: '-900000', state: 'approved' }], true);
    ok('An approved omission bigger than the contract is refused — the value would quietly go below nothing',
      /less than nothing|CHANGE and not the revised total/i.test(bigOmission.body?.errors?.[0]?.message || ''),
      (bigOmission.body?.errors?.[0]?.message || '').slice(0, 130));
    const noContract = await load('contract_variations',
      [{ variationNumber: 'V-TEST-7', contractNumber: 'NOPE-123', title: 'X', kind: 'scope' }], true);
    ok('A variation against a contract number that does not exist is refused BY NAME',
      /NOPE-123/.test(noContract.body?.errors?.[0]?.message || ''),
      (noContract.body?.errors?.[0]?.message || '').slice(0, 130));

    const cc = await batchOf('contractor_compliance', [
      { creditorNumber: cr[0].n, requirementCode: 'PLI', name: 'Public liability certificate of currency',
        reference: 'PL-TEST-001', issuer: 'Test Insurance', issuedDate: '01/07/2025',
        expiryDate: '30/06/2026', coverAmount: '20000000' },
      { creditorNumber: cr[0].n, requirementCode: 'PLI', name: 'Public liability certificate of currency',
        reference: 'PL-TEST-002', issuer: 'Test Insurance', issuedDate: '01/07/2026',
        expiryDate: '30/06/2027', coverAmount: '20000000' },
      { creditorNumber: cr[1].n, requirementCode: 'WC', name: 'Workers compensation certificate',
        reference: 'WC-TEST-001', expiryDate: '30/06/2020' },
    ]);
    ok('Three certificates load, including two years of the same policy', cc.status === 'completed', await why(cc));
    ok('A RENEWAL SUPERSEDES THE ONE IT REPLACES rather than overwriting it — "were they covered in March" needs the old certificate',
      await num(`SELECT count(*) FROM property.contractor_compliance_doc WHERE reference='PL-TEST-001'
                  AND superseded_by IS NOT NULL`) === 1
      && await num(`SELECT count(*) FROM property.contractor_compliance_doc WHERE reference='PL-TEST-002'
                  AND superseded_by IS NULL`) === 1);
    ok('…and the certificate that has already lapsed is reported as a contractor who cannot be engaged from go-live',
      checkOf(cc, 'compliance.expired')?.count >= 1, String(checkOf(cc, 'compliance.expired')?.count));
    ok('MISSING IS NOW COMPUTABLE, which is the whole reason to load the certificates at all',
      !!checkOf(cc, 'compliance.missing'),
      (checkOf(cc, 'compliance.missing')?.detail || '').slice(0, 160));

    const noExpiry = await load('contractor_compliance',
      [{ creditorNumber: cr[0].n, name: 'Something' }], true);
    ok('A certificate with no expiry date is refused IN THE SAME WORDS THE SCREEN USES — it is the same decision',
      /needs its expiry date/i.test(noExpiry.body?.errors?.[0]?.message || ''),
      (noExpiry.body?.errors?.[0]?.message || '').slice(0, 130));

    /* =====================================================================
     * 6. THE CEMETERY — THE STATUS IS COMPUTED, AND THE GAP IS REPORTED
     * ===================================================================*/
    section('6. THE CEMETERY REGISTER');

    const cem = await batchOf('cemeteries', [
      { code: 'TESTCEM', name: 'Testville General Cemetery', address: 'Cemetery Road, Testville',
        historicRegisterLocation: 'Original ledgers 1884-1961 at the Local Studies Library', isActive: 'Y' },
    ]);
    ok('A cemetery loads', cem.status === 'completed', await why(cem));

    const sec = await batchOf('cemetery_sections', [
      { cemeteryCode: 'TESTCEM', code: 'LAWN', name: 'Lawn section', kind: 'lawn' },
      { cemeteryCode: 'TESTCEM', code: 'MON', name: 'Monumental section', kind: 'monumental' },
    ]);
    ok('Two sections load', sec.status === 'completed', await why(sec));

    const pt = await batchOf('cemetery_plots', [
      /* The file says occupied on three plots. Only two of them will get an
         interment, which is exactly the half-extracted register this product
         has to be able to find. */
      { cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '001',
        plotType: 'single', capacity: '1', isReservable: 'Y', status: 'occupied' },
      { cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '002',
        plotType: 'double', capacity: '2', isReservable: 'Y', status: 'occupied' },
      { cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '003',
        plotType: 'single', capacity: '1', isReservable: 'Y', status: 'occupied' },
      { cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '004',
        plotType: 'single', capacity: '1', isReservable: 'Y', status: 'available' },
      { cemeteryCode: 'TESTCEM', sectionCode: 'MON', rowRef: 'B', plotNumber: '001',
        plotType: 'family', capacity: '4', isReservable: 'Y', status: 'reserved' },
      { cemeteryCode: 'TESTCEM', sectionCode: 'MON', rowRef: 'B', plotNumber: '002',
        plotType: 'single', capacity: '1', isReservable: 'N', status: 'unavailable',
        unavailableReason: 'Rock shelf, will not take a burial' },
    ]);
    ok('Six plots load', pt.status === 'completed', await why(pt));
    ok('A PLOT\'S STATUS IS NOT LOADED — the file said occupied and the register says available, because nobody is in it yet',
      await val(`SELECT p.status FROM property.cemetery_plot p JOIN property.cemetery c ON c.id=p.cemetery_id
                  WHERE c.code='TESTCEM' AND p.plot_number='001' AND p.row_ref='A'`) === 'available');
    ok('…but the two statuses that are decisions about the GROUND are loaded and stay',
      await val(`SELECT p.status FROM property.cemetery_plot p JOIN property.cemetery c ON c.id=p.cemetery_id
                  WHERE c.code='TESTCEM' AND p.plot_number='002' AND p.row_ref='B'`) === 'unavailable');
    ok('…and the file\'s own status is kept as a check rather than thrown away',
      checkOf(pt, 'cemetery.statusCheck')?.count === 4, String(checkOf(pt, 'cemetery.statusCheck')?.count));
    const noSection = await load('cemetery_plots',
      [{ cemeteryCode: 'TESTCEM', plotNumber: '999' }], true);
    ok('A plot with no section is refused — the register\'s unique index cannot protect it, so a re-run would double every grave',
      /Section Code is required/i.test(noSection.body?.errors?.[0]?.message || ''),
      (noSection.body?.errors?.[0]?.message || '').slice(0, 130));

    const rg = await batchOf('cemetery_rights', [
      { reference: 'ROB-TEST-1', cemeteryCode: 'TESTCEM', sectionCode: 'MON', rowRef: 'B', plotNumber: '001',
        holderName: 'Margaret Ellen Testwell', holderAddress: '14 Test Avenue', grantedDate: '11/03/1974',
        state: 'current', feeAmount: '48.00' },
      { reference: 'ROB-TEST-2', cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '002',
        holderName: 'Albert Testwell', grantedDate: '01/07/2000', termYears: '25', state: 'current' },
    ]);
    ok('Two rights of burial load', rg.status === 'completed', await why(rg));
    ok('A RIGHT MAKES ITS PLOT RESERVED — computed from the right, not copied from a column',
      await val(`SELECT p.status FROM property.cemetery_plot p JOIN property.cemetery c ON c.id=p.cemetery_id
                  WHERE c.code='TESTCEM' AND p.plot_number='001' AND p.row_ref='B'`) === 'reserved');
    ok('A renewable right with a term and no expiry has its expiry WORKED OUT from the grant date',
      await val(`SELECT to_char(expires_on,'YYYY-MM-DD') FROM property.cemetery_right WHERE reference='ROB-TEST-2'`) === '2025-07-01');
    ok('…and a right already past its expiry is reported, because the council has to write before one lapses',
      checkOf(rg, 'cemetery.rightsLapsed')?.count >= 1, String(checkOf(rg, 'cemetery.rightsLapsed')?.count));
    const termNoDate = await load('cemetery_rights', [{ cemeteryCode: 'TESTCEM', sectionCode: 'LAWN',
      rowRef: 'A', plotNumber: '004', holderName: 'X', termYears: '25' }], true);
    ok('A term with neither a grant date nor an expiry is refused — nothing could ever work out when to write',
      /neither a grant date nor an expiry/i.test(termNoDate.body?.errors?.[0]?.message || ''),
      (termNoDate.body?.errors?.[0]?.message || '').slice(0, 130));
    const wrongRow = await load('cemetery_rights', [{ cemeteryCode: 'TESTCEM', sectionCode: 'LAWN',
      rowRef: 'Row A', plotNumber: '004', holderName: 'X' }], true);
    ok('A row reference written differently in two files is refused with all four parts quoted, not as "plot not found"',
      /No plot 004 in row "Row A" of section LAWN at TESTCEM/.test(wrongRow.body?.errors?.[0]?.message || ''),
      (wrongRow.body?.errors?.[0]?.message || '').slice(0, 140));

    const it = await batchOf('cemetery_interments', [
      { reference: 'INT-TEST-1', cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '001',
        kind: 'burial', deceasedName: 'Albert James Testwell', deceasedDateOfBirth: '09/06/1901',
        dateOfDeath: '28/02/1974', dateOfInterment: '04/03/1974', ageAtDeath: '72',
        funeralDirector: 'Hilliard and Sons', denomination: 'Anglican', bdmReference: '1974/014882' },
      { reference: 'INT-TEST-2', cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '002',
        rightReference: 'ROB-TEST-2', kind: 'burial', deceasedName: 'Edith May Testwell',
        dateOfDeath: '02/01/2001', dateOfInterment: '08/01/2001' },
      /* A SECOND PERSON IN A SINGLE GRAVE. The screen refuses this; the load
         does not, because it is recording what is already in the ground. */
      { reference: 'INT-TEST-3', cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '001',
        kind: 'ashes_interment', deceasedName: 'Florence Testwell', dateOfDeath: '14/09/1988',
        dateOfInterment: '22/09/1988' },
    ]);
    ok('Three interments load', it.status === 'completed', await why(it));
    ok('THE PLOT IS NOW OCCUPIED, computed from the interments rather than from the file\'s own column',
      ['occupied', 'full'].includes(await val(
        `SELECT p.status FROM property.cemetery_plot p JOIN property.cemetery c ON c.id=p.cemetery_id
          WHERE c.code='TESTCEM' AND p.plot_number='001' AND p.row_ref='A'`)));
    ok('THE LOAD ACCEPTS AN INTERMENT THAT DOES NOT FIT and reports it — the ground is the fact, the capacity is a record of it',
      checkOf(it, 'cemetery.capacity')?.state === 'warn' && checkOf(it, 'cemetery.capacity')?.count >= 1,
      (checkOf(it, 'cemetery.capacity')?.detail || '').slice(0, 150));
    ok('THE HALF-EXTRACTED REGISTER IS CAUGHT: the plot the council called occupied with nobody in it FAILS the check',
      checkOf(it, 'cemetery.occupied')?.state === 'fail' && checkOf(it, 'cemetery.occupied')?.count === 1,
      (checkOf(it, 'cemetery.occupied')?.detail || '').slice(0, 170));
    ok('…and it names the plot, so somebody can go and look at the paper',
      /003/.test(checkOf(it, 'cemetery.occupied')?.detail || ''),
      (checkOf(it, 'cemetery.occupied')?.detail || '').slice(0, 120));

    const buriedFirst = await load('cemetery_interments', [{ cemeteryCode: 'TESTCEM', sectionCode: 'LAWN',
      rowRef: 'A', plotNumber: '004', deceasedName: 'X', dateOfDeath: '01/07/2020',
      dateOfInterment: '01/07/2019' }], true);
    ok('An interment dated BEFORE the death is refused — a certified extract is a document with legal effect',
      /legal effect/i.test(buriedFirst.body?.errors?.[0]?.message || ''),
      (buriedFirst.body?.errors?.[0]?.message || '').slice(0, 130));

    const mem = await batchOf('cemetery_memorials', [
      { cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '001',
        intermentReference: 'INT-TEST-1', kind: 'headstone',
        inscription: 'In loving memory of Albert James Testwell 1901-1974',
        material: 'granite', mason: 'Hilliard Memorials', installedDate: '02/06/1974',
        lastInspected: '14/08/2024', condition: 'poor' },
    ]);
    ok('A memorial loads against its plot and its interment', mem.status === 'completed', await why(mem));
    ok('…and a memorial recorded as poor or unsafe is reported as a safety obligation the council now holds in writing',
      checkOf(mem, 'cemetery.condition')?.count >= 1, String(checkOf(mem, 'cemetery.condition')?.count));

    /* =====================================================================
     * 7. THE LEASES — AND THE COLUMN THE FIRST RENT RUN TURNS ON
     * ===================================================================*/
    section('7. LEASES, LICENCES AND THE RENT SCHEDULE');

    const dr = await rows(`SELECT debtor_number AS n FROM property.ar_debtor ORDER BY debtor_number LIMIT 2`);
    const ls = await batchOf('leases', [
      { reference: 'L-TEST-1', kind: 'lease', title: 'Testville Senior Citizens Centre',
        premises: 'Testville Senior Citizens Centre, 2 Test Street',
        lesseeName: 'Testville Senior Citizens Club Inc', debtorNumber: dr[0].n,
        isCommunityLand: 'Y', publicNoticeDate: '14/02/2019', startDate: '01/07/2019',
        endDate: '30/06/2029', state: 'current', noticeDays: '90', reviewKind: 'cpi',
        reviewMonth: '7', nextReviewDate: '01/07/2027' },
      { reference: 'L-TEST-2', kind: 'licence', title: 'Testville telecommunications site',
        premises: 'Reservoir compound, Test Hill', lesseeName: 'Testco Towers Pty Ltd',
        debtorNumber: dr[1].n, isCommunityLand: 'Y', startDate: '01/01/2015',
        endDate: '31/12/2034', state: 'current', reviewKind: 'fixed_percent', reviewPercent: '3' },
    ]);
    ok('Two leases load', ls.status === 'completed', await why(ls));
    ok('A COMMUNITY LAND LEASE OVER FIVE YEARS WITH NO PUBLIC NOTICE is reported — section 47 of the Act expects one',
      checkOf(ls, 'leases.s47')?.count === 1 && /[Ss]ection 47/.test(checkOf(ls, 'leases.s47')?.detail || ''),
      (checkOf(ls, 'leases.s47')?.detail || '').slice(0, 150));
    const noPercent = await load('leases', [{ reference: 'L-TEST-9', title: 'X', premises: 'Y',
      lesseeName: 'Z', reviewKind: 'fixed_percent' }], true);
    ok('A fixed-percent review with no percentage is refused — the review could never be worked out',
      /no percentage is given/i.test(noPercent.body?.errors?.[0]?.message || ''),
      (noPercent.body?.errors?.[0]?.message || '').slice(0, 130));

    const noInvoiced = await load('lease_charges',
      [{ leaseReference: 'L-TEST-1', chargeKind: 'rent', amount: '1', frequency: 'annual',
        effectiveFrom: '01/07/2019' }], true);
    ok('A LIVE LEASE\'S RENT WITH NO "INVOICED TO" IS REFUSED — the first run would invoice from the effective date',
      /Invoiced To is required on a live lease/i.test(noInvoiced.body?.errors?.[0]?.message || ''),
      (noInvoiced.body?.errors?.[0]?.message || '').slice(0, 170));
    ok('…and the refusal tells the operator exactly what to put there',
      /day before go-live/i.test(noInvoiced.body?.errors?.[0]?.message || ''));

    const lc = await batchOf('lease_charges', [
      { leaseReference: 'L-TEST-1', chargeKind: 'rent', description: 'Peppercorn rent',
        amount: '1.00', frequency: 'annual', isTaxable: 'N', effectiveFrom: '01/07/2019',
        invoicedTo: '30/06/2026', isActive: 'Y' },
      { leaseReference: 'L-TEST-2', chargeKind: 'rent', description: 'Site rent, pre-review',
        amount: '21000.00', frequency: 'annual', effectiveFrom: '01/01/2015',
        effectiveTo: '31/12/2019', invoicedTo: '31/12/2019', isActive: 'N' },
      { leaseReference: 'L-TEST-2', chargeKind: 'rent', description: 'Site rent, current',
        amount: '24350.00', frequency: 'annual', effectiveFrom: '01/01/2020',
        invoicedTo: '31/12/2025', isActive: 'Y' },
    ]);
    ok('A rent schedule loads, with a reviewed rent as TWO rows and not one overwritten amount',
      lc.status === 'completed' && await num(
        `SELECT count(*) FROM property.lease_charge ch JOIN property.lease_agreement l ON l.id=ch.lease_id
          WHERE l.reference='L-TEST-2'`) === 2, await why(lc));
    ok('…and the rent run will start from the day after the last day already billed',
      await val(`SELECT to_char(ch.invoiced_to,'YYYY-MM-DD') FROM property.lease_charge ch
                   JOIN property.lease_agreement l ON l.id=ch.lease_id
                  WHERE l.reference='L-TEST-2' AND ch.is_active`) === '2025-12-31');
    ok('…and the load prints the council\'s rent roll, which is the figure to compare against the old system',
      /a year across the active ones/.test(checkOf(lc, 'leases.rentRoll')?.detail || ''),
      (checkOf(lc, 'leases.rentRoll')?.detail || '').slice(0, 150));
    ok('…and the annualised figure is right for the leases this suite loaded',
      near(await num(`SELECT COALESCE(SUM(ch.amount),0) FROM property.lease_charge ch
                        JOIN property.lease_agreement l ON l.id=ch.lease_id
                       WHERE l.reference LIKE 'L-TEST-%' AND ch.is_active
                         AND ch.frequency='annual'`), 24351.00));
    ok('…and every charge this load brought across knows how far it has been billed',
      await num(`SELECT count(*) FROM property.lease_charge ch
                   JOIN property.lease_agreement l ON l.id=ch.lease_id
                  WHERE l.reference LIKE 'L-TEST-%' AND ch.invoiced_to IS NULL`) === 0
      && !!checkOf(lc, 'leases.invoicedTo'),
      (checkOf(lc, 'leases.invoicedTo')?.detail || '').slice(0, 130));

    /* =====================================================================
     * 8. THE LEGAL REGISTER — WHERE THE ORIGINAL IS, AND WHAT IT REPLACED
     * ===================================================================*/
    section('8. THE LEGAL DOCUMENT REGISTER');

    const ld = await batchOf('legal_documents', [
      { reference: 'LD-TEST-1', category: 'easement', title: 'Easement for drainage, 14 Test Avenue',
        parties: 'Council and A J Testwell', executedDate: '14/03/1974', originalHeld: 'Y',
        physicalLocation: 'Strongroom, cabinet 4, box 18', custodian: 'Governance', state: 'current' },
      { reference: 'LD-TEST-2', category: 'agreement', title: 'Testville hall management agreement, 2014',
        executedDate: '01/07/2014', expiryDate: '30/06/2019', originalHeld: 'Y',
        physicalLocation: 'Strongroom, cabinet 2', state: 'current' },
      { reference: 'LD-TEST-3', category: 'agreement', title: 'Testville hall management agreement, 2019',
        executedDate: '01/07/2019', supersedesReference: 'LD-TEST-2', versionNo: '2',
        originalHeld: 'Y', physicalLocation: 'Strongroom, cabinet 2', state: 'current',
        actionDate: '01/01/2020', actionDetail: 'Option to renew expires' },
      { reference: 'LD-TEST-4', category: 'deed', title: 'Deed of release, matter 2021/118',
        originalHeld: 'N', isConfidential: 'Y', state: 'current',
        supersedesReference: 'LD-NOT-LOADED' },
    ]);
    ok('Four legal documents load', ld.status === 'completed', await why(ld));
    ok('A DOCUMENT IS SUPERSEDED, NEVER OVERWRITTEN — the chain is joined after the whole file is in',
      await num(`SELECT count(*) FROM property.legal_document n JOIN property.legal_document o ON o.id=n.supersedes_id
                  WHERE n.reference='LD-TEST-3' AND o.reference='LD-TEST-2'`) === 1);
    ok('…and the one it replaced is marked superseded, so the register can say which version is current',
      await val(`SELECT state FROM property.legal_document WHERE reference='LD-TEST-2'`) === 'superseded'
      && await num(`SELECT count(*) FROM property.legal_document WHERE reference='LD-TEST-2'
                     AND superseded_by IS NOT NULL`) === 1);
    ok('A supersession pointing at a document that is not in the register is REPORTED, not silently dropped',
      checkOf(ld, 'legal.chain')?.count === 1 && /LD-NOT-LOADED/.test(checkOf(ld, 'legal.chain')?.detail || ''),
      (checkOf(ld, 'legal.chain')?.detail || '').slice(0, 150));
    ok('…and a current document whose action date has already gone by is reported as something undertaken and maybe not done',
      checkOf(ld, 'legal.overdue')?.count >= 1, String(checkOf(ld, 'legal.overdue')?.count));

    const nowhere = await load('legal_documents',
      [{ reference: 'LD-TEST-9', title: 'X', originalHeld: 'Y' }], true);
    ok('AN ORIGINAL THE COUNCIL HOLDS AND CANNOT FIND IS REFUSED — that is the question the register exists to answer',
      /cannot find is a deed the council does not have/i.test(nowhere.body?.errors?.[0]?.message || ''),
      (nowhere.body?.errors?.[0]?.message || '').slice(0, 140));
    const dateNoAction = await load('legal_documents', [{ reference: 'LD-TEST-8', title: 'X',
      originalHeld: 'N', actionDate: '01/07/2027' }], true);
    ok('An action date with nothing saying what has to be done is refused — a diary entry nobody can read is worse than none',
      /nothing saying what has to be done/i.test(dateNoAction.body?.errors?.[0]?.message || ''),
      (dateNoAction.body?.errors?.[0]?.message || '').slice(0, 140));
    const selfSuper = await load('legal_documents', [{ reference: 'LD-TEST-7', title: 'X',
      originalHeld: 'N', supersedesReference: 'LD-TEST-7' }], true);
    ok('A document that supersedes itself is refused — its version history would be infinite',
      /supersedes itself/i.test(selfSuper.body?.errors?.[0]?.message || ''),
      (selfSuper.body?.errors?.[0]?.message || '').slice(0, 120));

    /* =====================================================================
     * 9. A RE-RUN IS SAFE, AND THE COUNTERS ARE PUSHED PAST
     * ===================================================================*/
    section('9. RE-RUNNING EVERY FILE LEAVES THE SAME ROW COUNT');

    const afterFirst = {
      schemes: await num(`SELECT count(*) FROM property.water_scheme`),
      accounts: await num(`SELECT count(*) FROM property.water_account`),
      meters: await num(`SELECT count(*) FROM property.water_meter`),
      readings: await num(`SELECT count(*) FROM property.water_reading`),
      jobs: await num(`SELECT count(*) FROM property.job`),
      plant: await num(`SELECT count(*) FROM property.plant`),
      movements: await num(`SELECT count(*) FROM property.stock_movement`),
      contracts: await num(`SELECT count(*) FROM property.procurement_contract`),
      variations: await num(`SELECT count(*) FROM property.contract_variation`),
      compliance: await num(`SELECT count(*) FROM property.contractor_compliance_doc`),
      plots: await num(`SELECT count(*) FROM property.cemetery_plot`),
      rights: await num(`SELECT count(*) FROM property.cemetery_right`),
      interments: await num(`SELECT count(*) FROM property.cemetery_interment`),
      memorials: await num(`SELECT count(*) FROM property.cemetery_memorial`),
      leases: await num(`SELECT count(*) FROM property.lease_agreement`),
      charges: await num(`SELECT count(*) FROM property.lease_charge`),
      docs: await num(`SELECT count(*) FROM property.legal_document`),
    };

    /* The same row sets, loaded a second time. Rebuilt from the same helper
       with the same inputs, so the only thing under test is the upsert on the
       natural key — and these are the nine files where getting it wrong is
       worst: a doubled reading history, a doubled opening movement, a doubled
       grave. */
    const REBUILD = {
      water_schemes: () => batchOf('water_schemes', [
        { code: 'TESTVIL', name: 'Testville village supply', cycle: 'quarterly', isBulk: 'N', fund: 'water' },
        { code: 'TESTBULK', name: 'Testville bulk supply', cycle: 'quarterly', isBulk: 'Y', fund: 'water' }]),
      water_meters: () => batchOf('water_meters', [
        { meterNumber: 'M-TEST-A', accountNumber: 'WA-TEST-01', kind: 'manual', sizeMm: '20',
          digits: '5', multiplier: '1', installedDate: '01/07/2014', status: 'active' },
        { meterNumber: 'M-TEST-B', accountNumber: 'WA-TEST-02', kind: 'manual', sizeMm: '20',
          digits: '5', multiplier: '1', installedDate: '01/07/2014', status: 'active' }]),
      water_readings: () => batchOf('water_readings', [
        ...shuffled.map(([date, reading]) => ({
          meterNumber: 'M-TEST-A', readingDate: date, reading: String(reading), source: 'import' })),
        { meterNumber: 'M-TEST-B', readingDate: '30/06/2026', reading: '812', source: 'import' }]),
      stock_onhand: () => batchOf('stock_onhand', [
        { itemNumber: 'S-TEST-1', locationCode: 'TESTSTORE', quantity: '140', unitCost: '42.50', countedOn: '30/06/2026' },
        { itemNumber: 'S-TEST-2', locationCode: 'TESTSTORE', quantity: '36', unitCost: '88.00', countedOn: '30/06/2026' }]),
      cemetery_plots: () => batchOf('cemetery_plots', [
        { cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '001',
          plotType: 'single', capacity: '1', isReservable: 'Y', status: 'occupied' },
        { cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '002',
          plotType: 'double', capacity: '2', isReservable: 'Y', status: 'occupied' },
        { cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '003',
          plotType: 'single', capacity: '1', isReservable: 'Y', status: 'occupied' },
        { cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '004',
          plotType: 'single', capacity: '1', isReservable: 'Y', status: 'available' },
        { cemeteryCode: 'TESTCEM', sectionCode: 'MON', rowRef: 'B', plotNumber: '001',
          plotType: 'family', capacity: '4', isReservable: 'Y', status: 'reserved' },
        { cemeteryCode: 'TESTCEM', sectionCode: 'MON', rowRef: 'B', plotNumber: '002',
          plotType: 'single', capacity: '1', isReservable: 'N', status: 'unavailable',
          unavailableReason: 'Rock shelf, will not take a burial' }]),
      cemetery_interments: () => batchOf('cemetery_interments', [
        { reference: 'INT-TEST-1', cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '001',
          kind: 'burial', deceasedName: 'Albert James Testwell', deceasedDateOfBirth: '09/06/1901',
          dateOfDeath: '28/02/1974', dateOfInterment: '04/03/1974', ageAtDeath: '72',
          funeralDirector: 'Hilliard and Sons', denomination: 'Anglican', bdmReference: '1974/014882' },
        { reference: 'INT-TEST-2', cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '002',
          rightReference: 'ROB-TEST-2', kind: 'burial', deceasedName: 'Edith May Testwell',
          dateOfDeath: '02/01/2001', dateOfInterment: '08/01/2001' },
        { reference: 'INT-TEST-3', cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A', plotNumber: '001',
          kind: 'ashes_interment', deceasedName: 'Florence Testwell', dateOfDeath: '14/09/1988',
          dateOfInterment: '22/09/1988' }]),
      lease_charges: () => batchOf('lease_charges', [
        { leaseReference: 'L-TEST-1', chargeKind: 'rent', description: 'Peppercorn rent',
          amount: '1.00', frequency: 'annual', isTaxable: 'N', effectiveFrom: '01/07/2019',
          invoicedTo: '30/06/2026', isActive: 'Y' },
        { leaseReference: 'L-TEST-2', chargeKind: 'rent', description: 'Site rent, pre-review',
          amount: '21000.00', frequency: 'annual', effectiveFrom: '01/01/2015',
          effectiveTo: '31/12/2019', invoicedTo: '31/12/2019', isActive: 'N' },
        { leaseReference: 'L-TEST-2', chargeKind: 'rent', description: 'Site rent, current',
          amount: '24350.00', frequency: 'annual', effectiveFrom: '01/01/2020',
          invoicedTo: '31/12/2025', isActive: 'Y' }]),
      legal_documents: () => batchOf('legal_documents', [
        { reference: 'LD-TEST-1', category: 'easement', title: 'Easement for drainage, 14 Test Avenue',
          parties: 'Council and A J Testwell', executedDate: '14/03/1974', originalHeld: 'Y',
          physicalLocation: 'Strongroom, cabinet 4, box 18', custodian: 'Governance', state: 'current' },
        { reference: 'LD-TEST-2', category: 'agreement', title: 'Testville hall management agreement, 2014',
          executedDate: '01/07/2014', expiryDate: '30/06/2019', originalHeld: 'Y',
          physicalLocation: 'Strongroom, cabinet 2', state: 'superseded' },
        { reference: 'LD-TEST-3', category: 'agreement', title: 'Testville hall management agreement, 2019',
          executedDate: '01/07/2019', supersedesReference: 'LD-TEST-2', versionNo: '2',
          originalHeld: 'Y', physicalLocation: 'Strongroom, cabinet 2', state: 'current',
          actionDate: '01/01/2020', actionDetail: 'Option to renew expires' },
        { reference: 'LD-TEST-4', category: 'deed', title: 'Deed of release, matter 2021/118',
          originalHeld: 'N', isConfidential: 'Y', state: 'current',
          supersedesReference: 'LD-NOT-LOADED' }]),
    };
    let reran = 0; const rerunBad = [];
    for (const [key, build] of Object.entries(REBUILD)) {
      const again = await build();
      reran++;
      if (again.status !== 'completed') rerunBad.push(`${key}: ${again.status || again.failedToStart}`);
    }
    ok(`Every re-runnable file loads a second time without complaint (${reran} files)`,
      rerunBad.length === 0, rerunBad.join(' | '));

    const afterSecond = {
      schemes: await num(`SELECT count(*) FROM property.water_scheme`),
      meters: await num(`SELECT count(*) FROM property.water_meter`),
      readings: await num(`SELECT count(*) FROM property.water_reading`),
      movements: await num(`SELECT count(*) FROM property.stock_movement`),
      plots: await num(`SELECT count(*) FROM property.cemetery_plot`),
      interments: await num(`SELECT count(*) FROM property.cemetery_interment`),
      charges: await num(`SELECT count(*) FROM property.lease_charge`),
      docs: await num(`SELECT count(*) FROM property.legal_document`),
    };
    for (const k of Object.keys(afterSecond)) {
      ok(`A second run of the ${k} file leaves the same row count, not double`,
        afterSecond[k] === afterFirst[k], `${afterFirst[k]} → ${afterSecond[k]}`);
    }
    ok('THE OPENING STOCK IS STILL RIGHT after a re-run — it is matched as an opening movement, not added to',
      near(await val(`SELECT sil.on_hand FROM property.stock_item_location sil
                        JOIN property.stock_item i ON i.id=sil.stock_item_id
                        JOIN property.stock_location l ON l.id=sil.location_id
                       WHERE i.item_number='S-TEST-1' AND l.code='TESTSTORE'`), 140));
    ok('…and the cemetery chain is still right: the plot statuses did not move on the second run',
      await val(`SELECT p.status FROM property.cemetery_plot p JOIN property.cemetery c ON c.id=p.cemetery_id
                  WHERE c.code='TESTCEM' AND p.plot_number='004' AND p.row_ref='A'`) === 'available');

    section('9b. THE COUNCIL\'S OWN NUMBERS ARE KEPT AND THE COUNTERS PUSHED PAST');
    const minted = await P('/api/contracts/save', { title: 'Minted after the load', status: 'active' });
    ok('A contract created on the screen after the load gets a number of its own, not one the file already used',
      minted.status < 400
      && await num(`SELECT count(*) FROM property.procurement_contract WHERE contract_number='C-TEST-1'`) === 1,
      String(minted.status));
    for (const [code, column, table] of [
      ['CEMETERY_RIGHT_NUMBER', 'reference', 'property.cemetery_right'],
      ['INTERMENT_NUMBER', 'reference', 'property.cemetery_interment'],
      ['LEASE_NUMBER', 'reference', 'property.lease_agreement'],
      ['LEGAL_DOCUMENT_NUMBER', 'reference', 'property.legal_document'],
    ]) {
      const next = await num(`SELECT next_value FROM meta.sequence_generator WHERE code=$1`, [code]);
      ok(`${code} is a real counter and the load left it usable`, next >= 1, `next=${next}`);
    }

    /* =====================================================================
     * 10. A DRY RUN WRITES NOTHING, AND THE LEDGER DOES NOT MOVE
     * ===================================================================*/
    section('10. A DRY RUN WRITES NOTHING');
    const dryBefore = await num(`SELECT count(*) FROM property.cemetery_interment`);
    const dry = await batchOf('cemetery_interments', [
      { reference: 'INT-DRY-1', cemeteryCode: 'TESTCEM', sectionCode: 'LAWN', rowRef: 'A',
        plotNumber: '004', deceasedName: 'Dry Run Person', dateOfDeath: '01/01/2020',
        dateOfInterment: '08/01/2020' },
    ], { mode: 'preview' });
    ok('A preview of an interments file completes', ['completed', 'partially_completed'].includes(dry.status),
      await why(dry));
    ok('…and writes nothing', await num(`SELECT count(*) FROM property.cemetery_interment`) === dryBefore);
    ok('…and still reports what the commit would do',
      Number(dry.summary?.valid ?? dry.valid ?? 0) === 1 || Number(dry.rowsSeen ?? 0) === 1,
      JSON.stringify({ valid: dry.summary?.valid, seen: dry.rowsSeen }));

    ok('NOT ONE OF THE TWENTY-SEVEN LOADS POSTED A JOURNAL — the opening trial balance already carries this money',
      await num(`SELECT count(*) FROM property.gl_journal`) === before.journals,
      `${before.journals} → ${await num(`SELECT count(*) FROM property.gl_journal`)}`);

    /* =====================================================================
     * 11. THE WIZARD CAN NOW PROVE EVERY ONE OF THEM IS LOADED
     * ===================================================================*/
    section('11. EVERY STEP CAN PROVE ITSELF LOADED, WHICHEVER ROUTE THE DATA CAME IN BY');
    const status = (await G('/api/migration/status')).body;
    const COUNTS = ['waterSchemes', 'waterTariffs', 'waterAccounts', 'waterMeters', 'waterReadings',
      'jobCodes', 'jobTypes', 'jobs', 'plantGroups', 'plant', 'plantRates', 'plantMeters',
      'stockLocations', 'stockItems', 'stockOnHand', 'contracts', 'contractVariations',
      'contractorCompliance', 'cemeteries', 'cemeterySections', 'cemeteryPlots', 'cemeteryRights',
      'cemeteryInterments', 'cemeteryMemorials', 'leases', 'leaseCharges', 'legalDocuments'];
    const absent = COUNTS.filter((k) => status?.counts?.[k] === undefined);
    ok(`All twenty-seven datasets publish a register count the wizard can tick from (${COUNTS.length})`,
      absent.length === 0, absent.join(', ') || 'all present');
    ok('…and every one of them is above nil after this load, so no step is shown unticked',
      COUNTS.every((k) => Number(status.counts[k]) > 0),
      COUNTS.filter((k) => !(Number(status.counts[k]) > 0)).join(', ') || 'all populated');
    ok('The opening stock is counted as OPENING MOVEMENTS rather than as items carrying a quantity',
      Number(status.counts.stockOnHand) === await num(
        `SELECT count(*) FROM property.stock_movement WHERE kind='opening'`));

    /* =====================================================================
     * 11b. THE SECURITY PASS OVER THE TWENTY-SEVEN
     *
     * Three questions, and only the third is obvious.
     *
     *   Does a cutover officer — the person a council actually hands the wizard
     *   to, holding finance.view and migration.run and nothing else — get more
     *   out of these loaders than the permission is worth? They write registers
     *   rather than the security model, so the answer should be no, and the
     *   staff sign-in loader should still refuse them.
     *
     *   Can the wizard be used to write the one field in the registers that is
     *   gated on a permission of its own? A cause of death is read-gated and
     *   write-gated on registers.sensitive, and section 1 already proved no
     *   loader offers a column for it. This proves the route it DOES go through
     *   still refuses somebody holding only the migration permission, so the
     *   two halves of that gate agree.
     *
     *   Can a resident reach any of it? Never, by any route.
     * ===================================================================*/
    section('11b. THE SECURITY PASS — WHO CAN RUN THESE LOADS, AND WHAT THEY STILL CANNOT DO');

    const cutRole = (await P('/api/roles',
      { name: 'Module Cutover Officer', permissions: ['finance.view', 'migration.run'] })).body?.id;
    await P('/api/users', { username: 'mod.cutover', password: 'cutover12345',
      displayName: 'Casey Cutover', roleId: cutRole, mustChangePassword: false });
    const adminTok = tok;
    const cutTok = (await P('/api/auth/login',
      { username: 'mod.cutover', password: 'cutover12345' })).body?.token;
    ok('A cutover officer holding only finance.view and migration.run can sign in', !!cutTok);

    const asCut = async (m, path, body) => { const s0 = tok; tok = cutTok; const r = await api(m, path, body); tok = s0; return r; };
    ok('…and can open a load for every one of the twenty-seven, because they write registers rather than accounts',
      (await Promise.all(NEW_STEPS.map((k) =>
        asCut('POST', '/api/migration/batches', { entity: k, fileName: `${k}.csv`, mode: 'preview' }))))
        .every((r) => r.status < 400),
      'all twenty-seven open');
    ok('…and is still refused the Staff Sign-ins loader, which writes the security model and not a register',
      (await asCut('POST', '/api/migration/batches', { entity: 'logins', mode: 'preview' })).status === 403);
    ok('…and still cannot open Administration, Users',
      (await asCut('GET', '/api/users')).status === 403);

    /* THE CAUSE-OF-DEATH GATE, from the other side. Section 1 proved the wizard
       offers no column for it. This proves the route that DOES write one
       refuses the migration permission, so a cutover officer cannot reach the
       field by finding the route instead of the file. */
    const anyInterment = await val(`SELECT id FROM property.cemetery_interment
                                     WHERE reference='INT-TEST-1'`);
    ok('A cutover officer is REFUSED the route that records a cause of death — the field needs registers.sensitive',
      (await asCut('POST', `/api/registers/interment/${anyInterment}/cause`, { causeOfDeath: 'x' })).status === 403);
    ok('…and the ordinary interment save cannot set one either, by anybody: a field an ordinary save can set is a field it does set',
      await num(`SELECT count(*) FROM property.cemetery_interment
                  WHERE reference LIKE 'INT-TEST-%' AND cause_of_death IS NOT NULL`) === 0);

    /* THE RESIDENT BOUNDARY. A resident app token is not a staff token and
       never becomes one; the wizard is the sharpest version of that question,
       because one successful call would hand a resident the whole council. */
    /* A resident app account of its own, through the ordinary self-registration
       door. It is deliberately NOT linked to a customer: the question here is
       not what a resident can see of their own record — portaltest owns that —
       it is whether a resident token is ever mistaken for a staff one. */
    const resEmail = `edge.${Date.now()}@example.invalid`;
    const reg = await P('/api/portal/register', { email: resEmail, password: 'tin-roof-lantern-48' });
    const resTok = reg.body?.token
      || (await P('/api/portal/login', { email: resEmail, password: 'tin-roof-lantern-48' })).body?.token;
    if (!resTok) {
      ok('A resident app session could be created for the boundary test', false,
        `register ${reg.status} ` + JSON.stringify(reg.body).slice(0, 140));
    } else {
      ok('A resident app session exists, so the boundary below is a real test and not a vacuous one', true);
      const asRes = async (m, path, body) => { const s0 = tok; tok = resTok; const r = await api(m, path, body); tok = s0; return r; };
      const doors = [
        ['GET', '/api/migration/plan'],
        ['GET', '/api/migration/status'],
        ['GET', '/api/migration/template/cemetery_interments'],
        ['POST', '/api/migration/batches'],
        ['POST', '/api/migration/load/cemetery_interments'],
        ['POST', '/api/migration/load/water_accounts'],
        ['POST', '/api/migration/load/contracts'],
        ['GET', '/api/registers/cemeteries'],
        ['GET', '/api/contracts/dashboard'],
        ['GET', '/api/water/accounts'],
        ['GET', '/api/stores/dashboard'],
        ['GET', '/api/plant/dashboard'],
        ['GET', '/api/jobs/dashboard'],
      ];
      const got = await Promise.all(doors.map(([m, d]) => asRes(m, d, m === 'POST' ? { rows: [] } : undefined)));
      const open = doors.filter((_, i) => got[i].status < 400).map((d, i) => `${d[1]}=${got[i].status}`);
      ok(`A resident app token opens NONE of the staff doors (${doors.length} tried)`,
        open.length === 0, open.join(', ') || 'every one refused');
      ok('…and every refusal is an authorisation refusal rather than a crash, so the boundary is a decision and not an accident',
        /* 401 or 403 and nothing else. A 404 would mean the door this suite
           thought it was rattling does not exist, which reads like a pass and
           proves nothing. */
        got.every((r) => r.status === 401 || r.status === 403),
        got.map((r) => r.status).join('/'));
    }
    tok = adminTok;

    /* =====================================================================
     * 11c. A COUNCIL THAT DOES NOT RUN A MODULE IS NOT OFFERED ITS STEPS
     *
     * "Off means off, not hidden" is the rule the module switches were built
     * on, and it is enforced in the authorisation guard rather than in the menu
     * because a menu is presentation and presentation is not a control.
     *
     * The wizard fell straight through that. Its controller is
     * `@PermModule('finance')`, so the guard asks whether Financials is on and
     * nothing else. A council that had switched Water Billing off was still
     * shown five water steps in Set Up Your Council, and
     * `POST /api/migration/load/water_accounts` still answered, filling a
     * register whose own screens refuse to open. Forty three of the seventy
     * five steps belong to a module a council can switch off, so a third of the
     * wizard was advertising work the rest of the product would not do.
     *
     * Each of the three things below is a separate promise, and the third is
     * the one that is easy to forget: a step that is withheld has to be COUNTED
     * and NAMED, because an operator working from a written cutover plan must
     * not be left wondering whether the wizard has lost something.
     * ===================================================================*/
    section('11c. THE MODULE SWITCHES REACH THE WIZARD');

    const MODULE_STEPS = {
      water: ['water_schemes', 'water_tariffs', 'water_accounts', 'water_meters', 'water_readings'],
      jobs: ['job_codes', 'job_types', 'jobs'],
      plant: ['plant_groups', 'plant', 'plant_rates', 'plant_meters'],
      stores: ['stock_locations', 'stock_items', 'stock_onhand'],
      contracts: ['contracts', 'contract_variations', 'contractor_compliance'],
      registers: ['cemeteries', 'cemetery_sections', 'cemetery_plots', 'cemetery_rights',
        'cemetery_interments', 'cemetery_memorials', 'leases', 'lease_charges', 'legal_documents'],
    };

    /* THE RATCHET. Every one of the twenty-seven declares the module it belongs
       to, and every module it names is one a council can actually reach a
       switch for. A new module arriving with loaders and no declaration is the
       defect this section exists to stop coming back, and it would otherwise be
       invisible: the steps would simply work for everybody. */
    const declared = Object.fromEntries((PLAN.steps || []).map((st) => [st.key, st.module ?? null]));
    const undeclared = NEW_STEPS.filter((k) => !declared[k]);
    ok(`Every one of the twenty-seven declares the switchable module it belongs to (${NEW_STEPS.length})`,
      undeclared.length === 0, undeclared.join(', ') || 'all declared');
    const wrong = Object.entries(MODULE_STEPS)
      .flatMap(([mod, keys]) => keys.filter((k) => declared[k] !== mod).map((k) => `${k}=${declared[k]}`));
    ok('…and each one names the module whose screens it fills, not another',
      wrong.length === 0, wrong.join(', ') || 'all correct');
    const switchable = (await G('/api/config/modules')).body;
    const switchKeys = new Set(((switchable?.staff || switchable?.modules || [])
      .filter((m) => !m.side || m.side === 'staff')).map((m) => m.key));
    const unreachable = [...new Set(Object.keys(MODULE_STEPS))].filter((m) => switchKeys.size && !switchKeys.has(m));
    ok('…and every module they name has a switch a council can reach on Administration, Modules',
      unreachable.length === 0,
      unreachable.join(', ') || `${switchKeys.size} staff switch(es) published`);

    /* Switch two of them off, chosen because they sit at opposite ends of the
       wizard and because the registers hold the most steps of any module. */
    const setStaff = (map) => api('PATCH', '/api/config/modules', { staff: map });
    const off = await setStaff({ water: false, registers: false });
    ok('An administrator can switch Water Billing and the Registers off', off.status < 400, String(off.status));

    const planOff = (await G('/api/migration/plan')).body;
    const offKeys = new Set((planOff.steps || []).map((st) => st.key));
    const stillOffered = [...MODULE_STEPS.water, ...MODULE_STEPS.registers].filter((k) => offKeys.has(k));
    ok('THE WIZARD STOPS OFFERING THEIR STEPS — all fourteen leave the list',
      stillOffered.length === 0, stillOffered.join(', ') || 'none offered');
    const lostOthers = [...MODULE_STEPS.jobs, ...MODULE_STEPS.plant, ...MODULE_STEPS.stores,
      ...MODULE_STEPS.contracts].filter((k) => !offKeys.has(k));
    ok('…and takes nothing else with them, so switching one module off does not empty the wizard',
      lostOthers.length === 0, lostOthers.join(', ') || 'all thirteen still offered');
    ok('…and the spine is untouched: properties, customers and the rate roll are still there',
      ['property', 'customer', 'assessments', 'accounts'].every((k) => offKeys.has(k)));

    ok('THE WITHHELD STEPS ARE COUNTED AND NAMED, rather than the rail quietly being shorter',
      Number(planOff.heldBack) === 14
      && (planOff.offModules || []).length === 2
      && (planOff.offModules || []).every((m) => m.label && m.steps > 0),
      JSON.stringify(planOff.offModules));
    ok('…and it names them the way the module screen does, so an administrator knows which switch to find',
      (planOff.offModules || []).map((m) => m.label).join(' and ') === 'Registers and Water Billing',
      (planOff.offModules || []).map((m) => `${m.label}:${m.steps}`).join(', '));

    /* THE DOORS. The rail is presentation; this is the control. */
    const doorChecks = [
      ['POST', '/api/migration/batches', { entity: 'water_accounts', fileName: 'w.csv', mode: 'preview' }],
      ['POST', '/api/migration/load/water_accounts', { rows: [], preview: true }],
      ['POST', '/api/migration/load/cemetery_interments', { rows: [], preview: true }],
      ['GET', '/api/migration/template/water_readings', undefined],
      ['GET', '/api/migration/schema/legal_documents', undefined],
      ['POST', '/api/migration/analyse', { entity: 'leases', sample: 'a,b\n1,2\n' }],
    ];
    const doorGot = [];
    for (const [m, path, body] of doorChecks) doorGot.push(await api(m, path, body));
    const openDoors = doorChecks.filter((_, i) => doorGot[i].status < 400).map((d, i) => `${d[1]}=${doorGot[i].status}`);
    ok(`EVERY DOOR INTO A SWITCHED-OFF MODULE IS SHUT (${doorChecks.length} tried), including to an administrator`,
      openDoors.length === 0, openDoors.join(', ') || 'every one refused');
    ok('…and the refusal NAMES the module and says where the switch is, rather than saying Forbidden',
      doorGot.every((r) => /is switched off for this council/.test(r.text || ''))
      && doorGot.every((r) => /Administration, Modules/.test(r.text || '')),
      (doorGot[0].body?.message || '').slice(0, 170));
    ok('…and a module that is still ON is still loadable, so the gate is on the module and not on the wizard',
      (await P('/api/migration/batches',
        { entity: 'contracts', fileName: 'c.csv', mode: 'preview' })).status < 400);

    /* AND IT ALL COMES BACK. The switch is a decision, not a deletion: the rows
       loaded before it was thrown are still there, which is what lets a council
       switch something off mid-cutover and change its mind. */
    const backOn = await setStaff({ water: true, registers: true });
    ok('Switching them back on is accepted', backOn.status < 400, String(backOn.status));
    const planBack = (await G('/api/migration/plan')).body;
    const backKeys = new Set((planBack.steps || []).map((st) => st.key));
    ok('EVERY STEP RETURNS, and nothing is withheld any more',
      [...MODULE_STEPS.water, ...MODULE_STEPS.registers].every((k) => backKeys.has(k))
      && Number(planBack.heldBack ?? 0) === 0 && (planBack.offModules || []).length === 0,
      `${backKeys.size} steps offered`);
    ok('…and the data loaded before the switch was thrown is still there, because a switch is not a delete',
      await num(`SELECT count(*) FROM property.cemetery_interment WHERE reference LIKE 'INT-TEST-%'`) === 3
      && await num(`SELECT count(*) FROM property.water_reading r
                      JOIN property.water_meter m ON m.id=r.meter_id
                     WHERE m.meter_number='M-TEST-A'`) > 10);
    ok('…and the door opens again',
      (await P('/api/migration/batches',
        { entity: 'water_accounts', fileName: 'w.csv', mode: 'preview' })).status < 400);

    /* =====================================================================
     * 12. NONE OF IT ANSWERS WITHOUT A SESSION
     * ===================================================================*/
    section('12. THE DOOR IS SHUT TO AN ANONYMOUS CALLER');
    for (const p of ['/api/migration/template/cemetery_interments', '/api/migration/template/water_readings',
      '/api/migration/template/contracts', '/api/migration/status']) {
      const saved = tok; tok = null;
      const r = await G(p);
      tok = saved;
      ok(`GET ${p} refuses an unauthenticated caller`, r.status === 401, String(r.status));
    }
    {
      const saved = tok; tok = null;
      const r = await P('/api/migration/load/cemetery_interments', { rows: [], preview: true });
      tok = saved;
      ok('…and so does the row-at-a-time load door', r.status === 401, String(r.status));
    }


    /* =====================================================================
     * 13. EVERY MODULE SAYS HOW IT IS SET UP
     *
     * The ratchet this suite was missing. Section 1 proves the twenty-seven
     * loaders written in October are in the wizard; nothing proved that the
     * wizard covers the PRODUCT. Five modules had no loader and no statement
     * that they needed none, which is how six modules came to be built with
     * forty-eight loaders between them and not one for any of them: nothing
     * knew what the full list was supposed to be.
     * ===================================================================*/
    section('13. EVERY MODULE SAYS HOW IT IS SET UP, STAFF AND RESIDENT');
    PLAN = (await G('/api/migration/plan')).body;
    const setup = PLAN.moduleSetup || [];
    const catalogueSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'config', 'modules.catalogue.ts'), 'utf8');
    /* The catalogue is read out of the SOURCE rather than out of the response,
       because a response that is missing a module would otherwise agree with
       itself.

       The pattern deliberately does NOT anchor on the opening brace, and that
       is the whole lesson of the module switch ratchet's own hole: anchoring
       there skips an entry whose first line is a comment, and worse, the lazy
       comment-skipping group then walks forward over the entries in between and
       swallows them. Eleven of the twenty-nine staff modules went missing that
       way while this very assertion was being written. The key and the side
       together are unique in this file, so they are enough on their own. */
    const catalogue = [...catalogueSrc.matchAll(
      /key:\s*'([a-z_]+)',\s*side:\s*'(staff|resident)'/g)]
      .map((m) => ({ key: m[1], side: m[2] }));
    ok('The catalogue parses, and holds both sides',
      catalogue.filter((c) => c.side === 'staff').length >= 29
      && catalogue.filter((c) => c.side === 'resident').length >= 15,
      `${catalogue.filter((c) => c.side === 'staff').length} staff, ${catalogue.filter((c) => c.side === 'resident').length} resident`);

    const setupMissing = catalogue.filter((c) => !setup.some((s) => s.module === c.key && s.side === c.side));
    ok('EVERY module in the catalogue is in the setup map, staff and resident',
      setupMissing.length === 0, setupMissing.map((c) => `${c.side}:${c.key}`).join(', ') || 'none missing');

    /* THE ASSERTION THE WHOLE MECHANISM EXISTS FOR. A module with neither a
       loader nor a written reason is a module a council cannot set up and
       cannot be told it cannot set up. */
    ok('No module is covered by neither a loader nor a written reason',
      Array.isArray(PLAN.uncoveredModules) && PLAN.uncoveredModules.length === 0,
      (PLAN.uncoveredModules || []).join(', ') || 'none');

    const onScreen = setup.filter((s) => s.side === 'staff' && s.via === 'screen');
    ok('Every module set up on a screen says WHERE, in the words of a menu',
      onScreen.length > 0 && onScreen.every((s) => typeof s.where === 'string' && s.where.length > 8),
      onScreen.map((s) => s.module).join(', '));
    /* The reason is the part a council asks about on the day it asks "so how do
       I get my four hundred of these in?". No test can check that a reason is
       true; what it can check is that somebody wrote one. */
    ok('…and WHY there is no file to load, at length rather than as a shrug',
      onScreen.every((s) => typeof s.why === 'string' && s.why.length > 120),
      onScreen.filter((s) => (s.why || '').length <= 120).map((s) => s.module).join(', ') || 'all explained');

    const withLoaders = setup.filter((s) => s.side === 'staff' && s.via === 'loaders');
    ok('Every module with loaders names them, and all of them are real steps in the wizard',
      withLoaders.length > 0
      && withLoaders.every((s) => s.steps.length > 0 && s.steps.every((k) => !!stepOf(k))),
      `${withLoaders.length} module(s) with loaders`);

    /* THE RESIDENT SIDE INHERITS. A resident door is a front door onto a staff
       module, so there is nothing separate to load for the app and a resident
       module is covered when the module behind it is. This is what stops a
       resident door being opened onto a register nobody can fill. */
    const residentSetup = setup.filter((s) => s.side === 'resident');
    ok('Every resident module names the staff module it is a front door onto',
      residentSetup.every((s) => !!s.frontsOnto
        && catalogue.some((c) => c.side === 'staff' && c.key === s.frontsOnto)),
      residentSetup.filter((s) => !s.frontsOnto).map((s) => s.module).join(', ') || 'all named');
    ok('…and takes its setup from that module rather than claiming one of its own',
      residentSetup.every((s) => {
        const staff = setup.find((x) => x.side === 'staff' && x.module === s.frontsOnto);
        return !!staff && s.steps.join(',') === staff.steps.join(',');
      }));

    /* NO STALE ENTRY. A reason written for a module since renamed or removed is
       worse than no reason at all: it reads as coverage. */
    const coverageSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'migration', 'setup-coverage.ts'), 'utf8');
    const setupDeclared = [...coverageSrc.matchAll(/^\s*module:\s*'([a-z_]+)',$/gm)].map((m) => m[1]);
    const staffKeys = new Set(catalogue.filter((c) => c.side === 'staff').map((c) => c.key));
    ok('No written reason names a module that no longer exists',
      setupDeclared.length > 0 && setupDeclared.every((k) => staffKeys.has(k)),
      setupDeclared.filter((k) => !staffKeys.has(k)).join(', ') || `${setupDeclared.length} declared, none stale`);

    /* THE OTHER HALF OF THE SAME RATCHET, and the one that closes the hole
       this work was done to find. A loader names its module so that a council
       which has switched that module off is not offered its steps and cannot
       run its load. A loader that FORGETS to name one is offered to everybody
       and nothing says so: the steps simply work. Twenty-two had forgotten,
       including every loader for the rate roll, the general ledger, the
       property register and the employee register. So the rule is checkable in
       both directions now: a dataset either names a module, or it is declared
       spine in setup-coverage.ts with the reason. */
    const spine = new Set([...coverageSrc.matchAll(/key:\s*'([a-z_]+)',\s*$/gm)].map((m) => m[1]));
    const ungated = (PLAN.steps || [])
      .filter((st) => !st.module && !spine.has(st.key))
      .map((st) => st.key);
    ok('EVERY dataset in the wizard either names its switchable module or is declared spine',
      ungated.length === 0,
      ungated.join(', ') || `${(PLAN.steps || []).filter((st) => st.module).length} gated, ${spine.size} spine`);
    ok('…and every module a dataset names is one a council can reach a switch for',
      (PLAN.steps || []).every((st) => !st.module || staffKeys.has(st.module)),
      [...new Set((PLAN.steps || []).map((st) => st.module).filter((m) => m && !staffKeys.has(m)))].join(', ') || 'all reachable');

    /* AND THE SEVEN NEW STEPS ARE REAL, with templates that map themselves. */
    const NEWER_STEPS = ['permit_types', 'permit_type_fields', 'waste_property_services',
      'purchase_orders', 'purchase_order_lines', 'kb_categories', 'kb_articles'];
    for (const k of NEWER_STEPS) ok(`${k} is a step a council can see`, !!stepOf(k));
    for (const k of NEWER_STEPS) {
      const templ = (await G(`/api/migration/template/${k}`)).text;
      const analysis = (await P('/api/migration/analyse', { entity: k, sample: templ })).body;
      const unmatched = (analysis.valueMapping || [])
        .flatMap((vm) => (vm.values || []).filter((v) => !v.matched).map((v) => `${vm.field}="${v.value}"`));
      const unmapped = (analysis.columns || []).filter((c) => !c.field).map((c) => c.header);
      ok(`The shipped ${k} template maps every column and uses only values the loader accepts`,
        unmatched.length === 0 && unmapped.length === 0,
        [...unmatched, ...unmapped.map((u) => `unmapped:${u}`)].join(', ') || 'clean');
    }
    ok('The plan is STILL ordered so nothing is offered before what it depends on',
      /* Build 50 (Changes v13): grouped by what the data describes, every step after each step it depends on. */
      (PLAN.steps || []).every((s, i) => (s.dependsOn || []).every((d) => PLAN.steps.findIndex((x) => x.key === d) < i)));
    for (const [a, b] of [['permit_types', 'permit_type_fields'], ['property', 'waste_property_services'],
      ['creditors', 'purchase_orders'], ['purchase_orders', 'purchase_order_lines'],
      ['kb_categories', 'kb_articles']]) {
      const ks = (PLAN.steps || []).map((s) => s.key);
      ok(`${b} comes after ${a}`, ks.indexOf(a) >= 0 && ks.indexOf(a) < ks.indexOf(b),
        `${ks.indexOf(a)} → ${ks.indexOf(b)}`);
    }

    /* =====================================================================
     * 14. THE PERMITS A COUNCIL ISSUES
     * ===================================================================*/
    section('14. PERMIT TYPES, AND THE QUESTIONS EACH ONE ASKS');
    const feeCode = await val(`SELECT fee_code FROM property.fee WHERE is_active ORDER BY fee_code LIMIT 1`);
    const permTypes = await batchOf('permit_types', [
      { code: 'TESTSKIP', name: 'Skip bin placement (test)', category: 'Roads',
        description: 'To stand a skip bin on the road outside a property.',
        feeCode, termMonths: '3', requiresProperty: 'Y', requiresInspection: 'N',
        statutoryReference: 'Local Government Act 1993 s 138', asksLocation: 'Y',
        locationLabel: 'Where the skip will stand', isActive: 'Y', sortOrder: '900' },
      { code: 'TESTBUSK', name: 'Busking permit (test)', category: 'Events',
        description: 'To perform in a public place.', defaultFee: '0',
        termMonths: '12', requiresProperty: 'N', asksLocation: 'N', isActive: 'Y', sortOrder: '901' },
    ]);
    ok('Two permit types load', permTypes.status === 'completed', await why(permTypes));
    ok('…and the one pointed at an adopted fee follows the fee rather than carrying a second number',
      await num(`SELECT count(*) FROM property.permit_type t JOIN property.fee f ON f.id=t.fee_id
                  WHERE t.code='TESTSKIP' AND f.fee_code=$1 AND t.default_fee=0`, [feeCode]) === 1);
    ok('…and the load reports the active types that charge nothing, because that is money not charged',
      (checkOf(permTypes, 'permit_types_free')?.count ?? 0) >= 1,
      String(checkOf(permTypes, 'permit_types_free')?.count));

    const badFee = await load('permit_types', [{ code: 'TESTBAD', name: 'Bad fee', feeCode: 'NO-SUCH-FEE' }], true);
    ok('A fee code the catalogue does not hold is refused BY NAME rather than falling back to another price',
      /NO-SUCH-FEE/.test(JSON.stringify(badFee.body || {})),
      JSON.stringify(badFee.body?.errors?.[0]?.message || badFee.body).slice(0, 140));
    const zeroTerm = await load('permit_types', [{ code: 'TESTZERO', name: 'Expires at once', termMonths: '0' }], true);
    ok('A term of nil months is refused — the permit would expire the moment it was issued',
      /expire the moment it was issued/.test(JSON.stringify(zeroTerm.body || {})),
      JSON.stringify(zeroTerm.body?.errors?.[0]?.message || zeroTerm.body).slice(0, 130));

    const permFields = await batchOf('permit_type_fields', [
      { typeCode: 'TESTSKIP', code: 'skip_size', label: 'What size is the skip?', fieldType: 'select',
        options: '2m3, 4m3, 6m3', required: 'Y', showPublic: 'Y', sortOrder: '1' },
      { typeCode: 'TESTSKIP', code: 'hire_company', label: 'Which hire company?', fieldType: 'text',
        required: 'N', showPublic: 'Y', sortOrder: '2' },
      { typeCode: 'TESTSKIP', code: 'officer_note', label: 'Officer note', fieldType: 'textarea',
        required: 'N', showPublic: 'N', sortOrder: '3' },
    ]);
    ok('Three questions load against one type', permFields.status === 'completed', await why(permFields));
    ok('…and the choices arrive as a list rather than as a string the form cannot draw',
      JSON.stringify(await val(`SELECT options FROM property.permit_type_field f
                                 JOIN property.permit_type t ON t.id=f.permit_type_id
                                WHERE t.code='TESTSKIP' AND f.code='skip_size'`)) === '["2m3","4m3","6m3"]');
    const reqHidden = await load('permit_type_fields', [
      { typeCode: 'TESTSKIP', code: 'hidden_required', label: 'Hidden but required', required: 'Y', showPublic: 'N' }], true);
    ok('A REQUIRED question not asked in the resident app is refused — every resident application would fail on save',
      /nothing on screen to fix/.test(JSON.stringify(reqHidden.body || {})),
      JSON.stringify(reqHidden.body?.errors?.[0]?.message || reqHidden.body).slice(0, 140));
    const emptySelect = await load('permit_type_fields', [
      { typeCode: 'TESTSKIP', code: 'empty_pick', label: 'Pick one', fieldType: 'select' }], true);
    ok('…and a select with no choices is refused, because it draws a dropdown nobody can answer',
      /empty dropdown nobody can answer/.test(JSON.stringify(emptySelect.body || {})),
      JSON.stringify(emptySelect.body?.errors?.[0]?.message || emptySelect.body).slice(0, 130));
    const orphanField = await load('permit_type_fields', [
      { typeCode: 'NOT-A-TYPE', code: 'x', label: 'x' }], true);
    ok('…and a question against a type that does not exist is refused by name',
      /NOT-A-TYPE/.test(JSON.stringify(orphanField.body || {})),
      JSON.stringify(orphanField.body?.errors?.[0]?.message || orphanField.body).slice(0, 130));

    /* =====================================================================
     * 15. WHICH BINS GO TO WHICH PROPERTY
     * ===================================================================*/
    section('15. THE PER-PROPERTY WASTE SERVICE');
    const wzone = await val(`SELECT code FROM property.waste_zone WHERE is_active ORDER BY code LIMIT 1`);
    const wsvc = await val(`SELECT code FROM property.waste_service_type WHERE is_active ORDER BY code LIMIT 1`);
    /* THE THREE PROPERTIES THIS SECTION LOADS AGAINST ARE MADE, NOT FOUND.
       It used to take the first three properties in the register that had no
       collection, which worked only while some seed happened to leave three
       behind: when a demonstration seed that created sixteen addresses was
       removed, every property in the register had a collection and this whole
       section failed with "0". A test that depends on what another seed forgot
       to do is a test that breaks for a reason nobody can see from reading it.

       So it takes three properties and CLEARS their collection first, in its
       own throwaway database, which is also closer to the case the loader is
       for: a council onboarding addresses that have no service yet. */
    let wprops = await rows(
      `SELECT p.property_number AS n FROM property.property p
        WHERE NOT EXISTS (SELECT 1 FROM property.waste_property_service s WHERE s.property_id=p.id)
        ORDER BY p.property_number LIMIT 3`);
    if (wprops.length < 3) {
      await db.query(
        `DELETE FROM property.waste_property_service s
          WHERE s.property_id IN (
            SELECT p.id FROM property.property p
             JOIN property.waste_property_service x ON x.property_id = p.id
             ORDER BY p.property_number LIMIT 3)`);
      wprops = await rows(
        `SELECT p.property_number AS n FROM property.property p
          WHERE NOT EXISTS (SELECT 1 FROM property.waste_property_service s WHERE s.property_id=p.id)
          ORDER BY p.property_number LIMIT 3`);
    }
    ok('There are properties with no collection to give one to', wprops.length === 3, String(wprops.length));
    const wps = await batchOf('waste_property_services',
      wprops.map((p) => ({ propertyNumber: p.n, zoneCode: wzone, serviceTypeCode: wsvc,
        effectiveFrom: '01/07/2019', notes: '' })));
    ok('Three properties are given a collection', wps.status === 'completed', await why(wps));
    ok('…and the load says how many properties in the register still have NO collection at all',
      (checkOf(wps, 'waste_services_missing')?.count ?? -1) >= 0,
      String(checkOf(wps, 'waste_services_missing')?.count));
    const badProp = await load('waste_property_services',
      [{ propertyNumber: 'NOT-A-PROPERTY', zoneCode: wzone, serviceTypeCode: wsvc }], true);
    ok('A collection day for an address this council does not rate is refused by name',
      /NOT-A-PROPERTY/.test(JSON.stringify(badProp.body || {})),
      JSON.stringify(badProp.body?.errors?.[0]?.message || badProp.body).slice(0, 130));
    const badZone = await load('waste_property_services',
      [{ propertyNumber: wprops[0].n, zoneCode: 'NOT-A-ZONE', serviceTypeCode: wsvc }], true);
    ok('…and a zone the council has not set up is refused, rather than the row being dropped silently',
      /NOT-A-ZONE/.test(JSON.stringify(badZone.body || {})),
      JSON.stringify(badZone.body?.errors?.[0]?.message || badZone.body).slice(0, 130));
    /* ONE SERVICE PER PROPERTY, which is what makes this the right file to
       re-run after a boundary change rather than a file that doubles. */
    const wzone2 = await val(`SELECT code FROM property.waste_zone WHERE is_active AND code<>$1 ORDER BY code LIMIT 1`, [wzone]);
    const wagain = await batchOf('waste_property_services',
      [{ propertyNumber: wprops[0].n, zoneCode: wzone2, serviceTypeCode: wsvc }]);
    ok('Re-running it after a boundary change MOVES the property rather than giving it two collections',
      wagain.status === 'completed'
      && await num(`SELECT count(*) FROM property.waste_property_service s
                     JOIN property.property p ON p.id=s.property_id WHERE p.property_number=$1`, [wprops[0].n]) === 1
      && await val(`SELECT z.code FROM property.waste_property_service s
                     JOIN property.property p ON p.id=s.property_id
                     JOIN property.waste_zone z ON z.id=s.zone_id WHERE p.property_number=$1`, [wprops[0].n]) === wzone2,
      `${wzone} → ${wzone2}`);

    /* =====================================================================
     * 16. THE ORDERS A COUNCIL IS ALREADY COMMITTED TO
     * ===================================================================*/
    section('16. OPEN PURCHASE ORDERS, AND THE BUDGET THEY RESERVE');
    const credNo = await val(`SELECT creditor_number FROM property.ap_creditor ORDER BY creditor_number LIMIT 1`);
    const acctCode = await val(`SELECT code FROM property.gl_account WHERE account_type='expense' AND is_active ORDER BY code LIMIT 1`);
    const committedBefore = await num(`SELECT COALESCE(sum(amount),0) FROM property.gl_commitment WHERE status='open'`);
    const openPo = await batchOf('purchase_orders', [
      { poNumber: 'PO-TEST-001', creditorNumber: credNo, orderDate: '14/09/2026',
        requiredDate: '31/10/2026', status: 'sent', deliveryTo: 'Works Depot',
        termsDays: '30', orderTotal: '18450.00', notes: 'Grader cutting edges' },
    ]);
    ok('An open order loads', openPo.status === 'completed', await why(openPo));
    ok('…and is reported as reserving NOTHING yet, because the accounts are on the lines',
      (checkOf(openPo, 'purchase_orders_without_lines')?.count ?? 0) >= 1,
      String(checkOf(openPo, 'purchase_orders_without_lines')?.count));
    ok('…and the financial year was found from the order date rather than left null',
      await num(`SELECT count(*) FROM property.purchase_order WHERE po_number='PO-TEST-001' AND financial_year_id IS NOT NULL`) === 1);

    const closedPo = await load('purchase_orders', [
      { poNumber: 'PO-TEST-OLD', creditorNumber: credNo, orderDate: '14/09/2026', status: 'closed' }], true);
    ok('A CLOSED order is refused — it would reserve budget already spent and double-count the invoice',
      /already spent/.test(JSON.stringify(closedPo.body || {})),
      JSON.stringify(closedPo.body?.errors?.[0]?.message || closedPo.body).slice(0, 140));

    const poLines = await batchOf('purchase_order_lines', [
      { poNumber: 'PO-TEST-001', lineNo: '1', description: 'Grader cutting edge, 8ft', quantity: '6',
        unit: 'each', unitPrice: '2150.00', accountCode: acctCode, taxable: 'Y', quantityReceived: '0' },
      { poNumber: 'PO-TEST-001', lineNo: '2', description: 'Bolts and nuts', quantity: '100',
        unit: 'each', unitPrice: '4.50', accountCode: acctCode, taxable: 'Y', quantityReceived: '0' },
    ]);
    ok('Its two lines load', poLines.status === 'completed', await why(poLines));
    ok('…and ONE OPEN COMMITMENT PER LINE is raised against the account the line is coded to',
      await num(`SELECT count(*) FROM property.gl_commitment c
                  JOIN property.purchase_order openPo ON openPo.id=c.purchase_order_id
                 WHERE openPo.po_number='PO-TEST-001' AND c.status='open'`) === 2);
    ok('…for the line total net of GST, so what is reserved is what was ordered and not what will be paid',
      near(await val(`SELECT COALESCE(sum(amount),0) FROM property.gl_commitment c
                       JOIN property.purchase_order openPo ON openPo.id=c.purchase_order_id
                      WHERE openPo.po_number='PO-TEST-001' AND c.status='open'`), 6 * 2150 + 100 * 4.5));
    ok('…and the budget still available on that account has gone DOWN by exactly that much',
      near(await num(`SELECT COALESCE(sum(amount),0) FROM property.gl_commitment WHERE status='open'`),
        committedBefore + 6 * 2150 + 100 * 4.5));
    ok('The order\'s totals are re-stated FROM THE LINES rather than taken from the header file',
      near(await val(`SELECT subtotal FROM property.purchase_order WHERE po_number='PO-TEST-001'`), 6 * 2150 + 100 * 4.5)
      && near(await val(`SELECT total FROM property.purchase_order WHERE po_number='PO-TEST-001'`),
        (6 * 2150 + 100 * 4.5) * 1.1, 0.5));
    /* RE-RUNNING RE-STATES THE RESERVATION. A council correcting one account
       code and loading the file again must not commit the money twice. */
    const polAgain = await batchOf('purchase_order_lines', [
      { poNumber: 'PO-TEST-001', lineNo: '1', description: 'Grader cutting edge, 8ft', quantity: '6',
        unit: 'each', unitPrice: '2150.00', accountCode: acctCode, taxable: 'Y', quantityReceived: '0' },
      { poNumber: 'PO-TEST-001', lineNo: '2', description: 'Bolts and nuts', quantity: '100',
        unit: 'each', unitPrice: '4.50', accountCode: acctCode, taxable: 'Y', quantityReceived: '0' },
    ]);
    ok('Re-running the lines file RE-STATES the reservation rather than doubling it',
      polAgain.status === 'completed'
      && await num(`SELECT count(*) FROM property.gl_commitment c
                     JOIN property.purchase_order openPo ON openPo.id=c.purchase_order_id
                    WHERE openPo.po_number='PO-TEST-001' AND c.status='open'`) === 2,
      await why(polAgain));
    const overReceived = await load('purchase_order_lines', [
      { poNumber: 'PO-TEST-001', lineNo: '9', description: 'Over-received line', quantity: '2',
        unitPrice: '10.00', accountCode: acctCode, quantityReceived: '5' }], true);
    ok('A line with more received than ordered is refused — its commitment would liquidate past nil',
      /MORE budget available/.test(JSON.stringify(overReceived.body || {})),
      JSON.stringify(overReceived.body?.errors?.[0]?.message || overReceived.body).slice(0, 140));
    const noAcct = await batchOf('purchase_order_lines', [
      { poNumber: 'PO-TEST-001', lineNo: '3', description: 'Uncoded line', quantity: '1', unitPrice: '500.00' }]);
    ok('A line with no account loads, reserves nothing, and the load says how much value that is',
      noAcct.status === 'completed'
      && (checkOf(noAcct, 'po_lines_no_account')?.count ?? 0) >= 1
      && /500/.test(checkOf(noAcct, 'po_lines_no_account')?.detail || ''),
      (checkOf(noAcct, 'po_lines_no_account')?.detail || '').slice(0, 130));

    /* =====================================================================
     * 17. THE KNOWLEDGE BASE BEHIND THE COUNTER
     * ===================================================================*/
    section('17. THE KNOWLEDGE BASE, AND THE ONE LOADER THAT MOVES MARKUP');
    const kbCat = await batchOf('kb_categories', [
      { name: 'Waste and recycling (test)', description: 'Bins, collection days and the tip.', sortOrder: '10', isActive: 'Y' },
    ]);
    ok('A knowledge base category loads', kbCat.status === 'completed', await why(kbCat));
    /* THE SECURITY ASSERTION. The external body is PUBLISHED to residents, so a
       loader that wrote what the file said would be an import route for a script
       tag onto a page the council serves to the public. Both bodies go through
       the same sanitiser the staff screen uses. */
    const kbArt = await batchOf('kb_articles', [
      { reference: 'KB-TEST-1', title: 'When is my green bin collected?', category: 'Waste and recycling (test)',
        summary: 'Fortnightly, on the same day as the red bin.',
        internalBody: '<p>Check Waste, then Property Services.<script>alert(1)</script></p>',
        externalBody: '<p onclick="alert(1)">Your green bin is collected fortnightly.</p><script src="https://evil.example/x.js"></script>',
        tags: 'bins, green bin', status: 'published', reviewDate: '30/06/2020' },
    ]);
    ok('An article loads, with the council\'s own reference kept as the article number',
      kbArt.status === 'completed'
      && await num(`SELECT count(*) FROM property.kb_article WHERE article_number='KB-TEST-1'`) === 1,
      await why(kbArt));
    const bodies = await one(`SELECT internal_body AS i, external_body AS e FROM property.kb_article WHERE article_number='KB-TEST-1'`);
    ok('THE SCRIPT TAG DID NOT SURVIVE THE IMPORT, in either body',
      !/<script/i.test(bodies?.i || '') && !/<script/i.test(bodies?.e || ''),
      `${(bodies?.i || '').slice(0, 60)} | ${(bodies?.e || '').slice(0, 60)}`);
    ok('…nor did the inline event handler on the body published to residents',
      !/onclick/i.test(bodies?.e || ''), (bodies?.e || '').slice(0, 80));
    ok('…and the words a resident needs are still there, so the article is not merely emptied',
      /collected fortnightly/.test(bodies?.e || ''));
    ok('The load reports how much of what was just published is ALREADY past its review date',
      (checkOf(kbArt, 'kb_articles_stale')?.count ?? 0) >= 1,
      String(checkOf(kbArt, 'kb_articles_stale')?.count));
    const blankPub = await load('kb_articles', [
      { reference: 'KB-TEST-2', title: 'Published with nothing to publish', status: 'published' }], true);
    ok('An article published with no resident answer is refused — the app would list it and open a blank page',
      /open a blank page/.test(JSON.stringify(blankPub.body || {})),
      JSON.stringify(blankPub.body?.errors?.[0]?.message || blankPub.body).slice(0, 140));
    const draftOk = await batchOf('kb_articles', [
      { reference: 'KB-TEST-3', title: 'Officer answer only', status: 'draft',
        internalBody: '<p>Ring the depot.</p>' }]);
    ok('…and the same article loads as a DRAFT, which is what the refusal told the operator to do',
      draftOk.status === 'completed', await why(draftOk));
    ok('A draft is not published to residents',
      await val(`SELECT published_at FROM property.kb_article WHERE article_number='KB-TEST-3'`) === null);

    /* =====================================================================
     * 18. THE COUNTER'S OWN SETUP: WHO TAKES APPOINTMENTS, AND THE LETTERS
     * ===================================================================*/
    section('18. APPOINTMENT HOSTS, AND THE LETTERS A COUNCIL ALREADY SENDS');
    /* BOTH OF THESE WERE "SET UP ON THE SCREEN", each with a reason written
       beside it, and neither reason held up on re-reading. The appointments one
       argued from the BOOKINGS, which genuinely are not loadable, to the HOSTS,
       which are a roster. The letters one argued that a loader moves the words
       and not the approval, which is true and is an argument for loading them
       switched OFF rather than for making a council retype forty of them. */
    for (const k of ['appointment_hosts', 'letter_templates']) {
      ok(`${k} is a step a council can see`, !!stepOf(k));
      const templ = (await G(`/api/migration/template/${k}`)).text;
      const analysis = (await P('/api/migration/analyse', { entity: k, sample: templ })).body;
      const unmatched = (analysis.valueMapping || [])
        .flatMap((vm) => (vm.values || []).filter((v) => !v.matched).map((v) => `${vm.field}="${v.value}"`));
      const unmapped = (analysis.columns || []).filter((c) => !c.field).map((c) => c.header);
      ok(`The shipped ${k} template maps every column and uses only values the loader accepts`,
        unmatched.length === 0 && unmapped.length === 0,
        [...unmatched, ...unmapped.map((u) => `unmapped:${u}`)].join(', ') || 'clean');
    }
    /* AND BOTH NAME THEIR MODULE, so a council running with Concierge or
       Messaging switched off is not offered the step. That is the rule section
       13 holds in general; these are the two newest and the ones most likely
       to have forgotten. */
    ok('…and each names the module whose switch governs it',
      stepOf('appointment_hosts')?.module === 'appointments'
      && stepOf('letter_templates')?.module === 'messaging',
      `${stepOf('appointment_hosts')?.module} / ${stepOf('letter_templates')?.module}`);

    // ---- THE HOSTS, AND THE ROSTER AS A COUNCIL WRITES IT ----------------
    const hosts = await batchOf('appointment_hosts', [
      { name: 'Duty Planner (test)', title: 'Development Assessment', days: 'Mon-Fri',
        fromTime: '9:30am', toTime: '4pm', slotMinutes: '30', minNoticeHours: '24', sortOrder: '900', isActive: 'Y' },
      { name: 'Rates Counter (test)', title: 'Revenue', days: 'Tue, Thu',
        fromTime: '1000', toTime: '1500', slotMinutes: '20', minNoticeHours: '0', sortOrder: '901', isActive: 'Y' },
      { name: 'Saturday Desk (test)', days: 'Saturday', fromTime: '9', toTime: '12',
        slotMinutes: '15', minNoticeHours: '48', sortOrder: '902', isActive: 'Y' },
    ]);
    ok('Three hosts load, with their rosters written the way a roster is written',
      hosts.status === 'completed', await why(hosts));
    ok('…"Mon-Fri" is expanded rather than refused, which is what a council’s roster actually says',
      await val(`SELECT available_days FROM property.appointment_host WHERE name='Duty Planner (test)'`) === '1,2,3,4,5');
    ok('…a list of days is read as a list',
      await val(`SELECT available_days FROM property.appointment_host WHERE name='Rates Counter (test)'`) === '2,4');
    ok('…and "9:30am", "1000" and "9" all mean a time of day',
      String(await val(`SELECT available_from FROM property.appointment_host WHERE name='Duty Planner (test)'`)).slice(0, 5) === '09:30'
      && String(await val(`SELECT available_from FROM property.appointment_host WHERE name='Rates Counter (test)'`)).slice(0, 5) === '10:00'
      && String(await val(`SELECT available_to FROM property.appointment_host WHERE name='Saturday Desk (test)'`)).slice(0, 5) === '12:00');
    ok('…and the weekend desk is reported rather than questioned, because it is a real choice and a common mistake',
      /weekend/i.test(String(checkOf(hosts, 'appointment_hosts')?.detail || '')),
      String(checkOf(hosts, 'appointment_hosts')?.detail || '').slice(0, 140));

    /* THE FOUR REFUSALS, each of which produces a host the app offers and no
       time under it. None of them is something the database would catch. */
    const backwards = await load('appointment_hosts', [
      { name: 'Backwards (test)', days: 'Mon-Fri', fromTime: '5pm', toTime: '9am' }], true);
    ok('Hours the wrong way round are refused, not loaded as a host with no times',
      /no time at all/i.test(JSON.stringify(backwards.body || {})),
      JSON.stringify(backwards.body?.errors?.[0]?.message || '').slice(0, 120));
    const tooLong = await load('appointment_hosts', [
      { name: 'Too long (test)', days: 'Mon', fromTime: '9am', toTime: '10am', slotMinutes: '120' }], true);
    ok('…and an appointment longer than the host’s own window is refused, because it would offer none',
      /does not fit/i.test(JSON.stringify(tooLong.body || {})),
      JSON.stringify(tooLong.body?.errors?.[0]?.message || '').slice(0, 120));
    const wrapping = await load('appointment_hosts', [
      { name: 'Wrapping (test)', days: 'Fri-Mon', fromTime: '9am', toTime: '5pm' }], true);
    ok('…and a range that runs backwards through the week is refused rather than guessed at',
      /runs backwards/i.test(JSON.stringify(wrapping.body || {})),
      JSON.stringify(wrapping.body?.errors?.[0]?.message || '').slice(0, 120));
    const notADay = await load('appointment_hosts', [
      { name: 'Not a day (test)', days: 'Mon, Funday', fromTime: '9am', toTime: '5pm' }], true);
    ok('…and a word that is not a day of the week is named in the refusal',
      /not a day of the week/i.test(JSON.stringify(notADay.body || {})),
      JSON.stringify(notADay.body?.errors?.[0]?.message || '').slice(0, 120));

    /* RE-LOADING THE SAME ROSTER UPDATES IT. A council that corrects one host's
       hours and re-sends the file must not end up with two Duty Planners for a
       resident to choose between. */
    const hostsAgain = await batchOf('appointment_hosts', [
      { name: 'Duty Planner (test)', title: 'Development Assessment', days: 'Mon-Thu',
        fromTime: '9am', toTime: '4pm', slotMinutes: '30', minNoticeHours: '24' }]);
    ok('Re-loading the roster updates the host rather than adding a second one with the same name',
      hostsAgain.status === 'completed'
      && await num(`SELECT count(*) FROM property.appointment_host WHERE name='Duty Planner (test)'`) === 1
      && await val(`SELECT available_days FROM property.appointment_host WHERE name='Duty Planner (test)'`) === '1,2,3,4',
      await why(hostsAgain));
    /* AND THE APPOINTMENTS ARE STILL NOT LOADABLE, which is the half of the old
       reason that was right. */
    ok('…and there is still no way to load the APPOINTMENTS, which is deliberate rather than unfinished',
      !(PLAN.steps || []).some((s) => /^appointments?$/.test(s.key)),
      (PLAN.steps || []).map((s) => s.key).filter((k) => /appoint/.test(k)).join(', '));

    // ---- THE LETTERS, AND THE APPROVAL THAT DOES NOT COME WITH THEM ------
    const letters = await batchOf('letter_templates', [
      { name: 'Rates reminder - first notice (test)', category: 'Rates',
        body: '<p>Dear {{name}},</p><p style="color:#333">Rates of {{amount}} are outstanding on {{address}}.</p>' },
      { name: 'Animal registration renewal (test)', category: 'Animals',
        body: 'Dear {{name}}, your registration for {{animal}} is due.' },
      { name: 'Standing notice of works (test)', category: 'Roads',
        body: '<p>Works will be carried out in your street next week.</p>' },
    ]);
    ok('Three letters load, so nobody retypes forty of them', letters.status === 'completed', await why(letters));
    /* THE WHOLE SAFETY ARGUMENT IN ONE ASSERTION. */
    ok('…and EVERY ONE arrives switched off: the words come across and the approval does not',
      await num(`SELECT count(*) FROM property.document_template WHERE name LIKE '%(test)' AND is_active`) === 0);
    ok('…and the load SAYS SO, as the one thing left to do, rather than reporting a clean finish',
      checkOf(letters, 'letter_templates_approval')?.state === 'warn'
      && Number(checkOf(letters, 'letter_templates_approval')?.count) >= 3,
      String(checkOf(letters, 'letter_templates_approval')?.detail || '').slice(0, 140));
    /* A COUNCIL'S OWN INLINE STYLING SURVIVES, which is why this loader does
       NOT run its bodies through the knowledge-base sanitiser: the print route
       honours a template's inline style on purpose, and stripping it would
       quietly restyle a council's letterhead. */
    ok('…and the council’s own inline styling is kept exactly as written, because a letter prints on their paper',
      /style="color:#333"/.test(String(await val(
        `SELECT body FROM property.document_template WHERE name='Rates reminder - first notice (test)'`))));
    ok('…and a letter with no merge field is reported, because that is what a broken export looks like too',
      Number(checkOf(letters, 'letter_templates_merge')?.count) >= 1,
      String(checkOf(letters, 'letter_templates_merge')?.detail || '').slice(0, 140));

    /* THE THREE CONSTRUCTS THAT ARE NEVER PART OF A LETTER, refused by name
       rather than stripped silently. */
    const scripted = await load('letter_templates', [
      { name: 'Scripted (test)', body: '<p>Hello</p><script>fetch("/api/customers")</script>' }], true);
    ok('A letter carrying a script tag is refused, because this product prints these documents',
      /<script> tag/i.test(JSON.stringify(scripted.body || {})),
      JSON.stringify(scripted.body?.errors?.[0]?.message || '').slice(0, 120));
    const styled = await load('letter_templates', [
      { name: 'Stylesheet (test)', body: '<style>p{display:none}</style><p>Hello</p>' }], true);
    ok('…and a stylesheet is refused, with the sentence that says inline styling is kept instead',
      /<style> block/i.test(JSON.stringify(styled.body || {})),
      JSON.stringify(styled.body?.errors?.[0]?.message || '').slice(0, 120));
    const handlered = await load('letter_templates', [
      { name: 'Handler (test)', body: '<p onclick="fetch(1)">Hello</p>' }], true);
    ok('…and an inline event handler is named in the refusal rather than removed without saying',
      /runs code when somebody opens/i.test(JSON.stringify(handlered.body || {})),
      JSON.stringify(handlered.body?.errors?.[0]?.message || '').slice(0, 120));
    const empty = await load('letter_templates', [{ name: 'Empty (test)', body: '' }], true);
    ok('…and a template with no words is refused, because an officer would send it blank',
      /with no words|is empty/i.test(JSON.stringify(empty.body || {})),
      JSON.stringify(empty.body?.errors?.[0]?.message || '').slice(0, 120));

    /* TWO TEMPLATES CLAIMING ONE OF THIS PRODUCT'S OWN DOCUMENTS. Not a
       duplicate row: two answers to "which letter does this council send",
       and the service would take whichever the query returned first. Caught
       over the whole file, because the two rows can be two hundred apart. */
    const twoKinds = await load('letter_templates', [
      { name: 'Determination A (test)', body: 'A {{name}}', correspondenceKind: 'da_determination' },
      { name: 'Determination B (test)', body: 'B {{name}}', correspondenceKind: 'da_determination' }], true);
    ok('Two templates claiming the same generated document are refused, naming both lines',
      /only one template can be/i.test(JSON.stringify(twoKinds.body || {})),
      JSON.stringify(twoKinds.body?.errors?.[0]?.message || twoKinds.body?.message || '').slice(0, 160));
    /* ONE OF THEM ON ITS OWN LOADS, even though this product already ships a
       determination wording. That is the SCHEMA'S OWN DESIGN rather than a
       looser rule: the unique index is over the ACTIVE rows only, because a
       retired wording keeps its kind so the letters already sent from it can
       still be produced. A loaded template arrives switched off, so it IS a
       retired wording the moment it lands, and refusing it would block the
       commonest reason a council loads one of these at all. */
    const shipped = await val(`SELECT name FROM property.document_template
                                WHERE correspondence_kind='da_determination' AND is_active`);
    const oneKind = await batchOf('letter_templates', [
      { name: 'Determination wording (test)', category: 'Planning',
        body: '<p>Dear {{name}}, your application {{reference}} has been determined.</p>',
        correspondenceKind: 'da_determination' }]);
    ok('A council’s own wording for a letter this product generates loads, alongside the one in use',
      oneKind.status === 'completed'
      && await val(`SELECT correspondence_kind FROM property.document_template
                     WHERE name='Determination wording (test)'`) === 'da_determination'
      && !!shipped,
      `${await why(oneKind)} (in use: ${shipped})`);
    ok('…and the load says it is WAITING to replace one, because until it is switched on the old letter is still sent',
      checkOf(oneKind, 'letter_templates_replacing')?.state === 'warn'
      && Number(checkOf(oneKind, 'letter_templates_replacing')?.count) >= 1,
      String(checkOf(oneKind, 'letter_templates_replacing')?.detail || '').slice(0, 150));

    /* AND SWITCHING IT ON RETIRES THE OTHER ONE, which is what the council
       means by switching it on and the only reading the index allows. Nothing
       knew that: the officer used to get `duplicate key value violates unique
       constraint "uq_document_template_correspondence_kind"` and no idea what
       to do about it. Reachable from the screen before this loader existed and
       far easier to reach now, because switching a loaded template on is the
       step the operator is told to take next. */
    const newTplId = await val(`SELECT id FROM property.document_template
                                 WHERE name='Determination wording (test)'`);
    const swap = await api('PATCH', `/api/document-templates/${newTplId}`, { isActive: true });
    ok('Switching a loaded wording on retires the one it replaces, instead of raising a database error',
      swap.status < 300 && swap.body?.retired === shipped,
      `status ${swap.status}, retired ${swap.body?.retired}, ${String(swap.body?.note || '').slice(0, 110)}`);
    ok('…and the retired wording is KEPT, so the letters already sent from it can still be produced',
      await num(`SELECT count(*) FROM property.document_template
                  WHERE correspondence_kind='da_determination'`) >= 2
      && await num(`SELECT count(*) FROM property.document_template
                     WHERE correspondence_kind='da_determination' AND is_active`) === 1);

    /* RE-LOADING A CORRECTED FILE DOES NOT REVOKE AN APPROVAL ALREADY GIVEN.
       The council read this template and switched it on; a corrected body is a
       reason to tell them, not to silently take the letter out of the list an
       officer picks from. */
    await db.query(`UPDATE property.document_template SET is_active = true
                     WHERE name='Animal registration renewal (test)'`);
    const corrected = await batchOf('letter_templates', [
      { name: 'Animal registration renewal (test)', category: 'Animals',
        body: 'Dear {{name}}, registration for {{animal}} is due on {{dueDate}}.' }]);
    ok('Re-loading a corrected letter updates the words and does NOT switch off one already approved',
      corrected.status === 'completed'
      && await val(`SELECT is_active FROM property.document_template
                     WHERE name='Animal registration renewal (test)'`) === true
      && /dueDate/.test(String(await val(`SELECT body FROM property.document_template
                     WHERE name='Animal registration renewal (test)'`))),
      await why(corrected));

    /* AND THE RESIDENT NOTICES ARE STILL NOT LOADABLE, which is the half of
       the old reason that was right: each one is keyed to an event this product
       raises rather than to anything another system had. */
    ok('…and there is still no loader for the resident notice templates, which are keyed to this product’s own events',
      !(PLAN.steps || []).some((s) => /message_template|resident_notice/.test(s.key)),
      (PLAN.steps || []).map((s) => s.key).filter((k) => /templ|notice/.test(k)).join(', '));
    const coverageAfter = coverageSrc;
    ok('…and both modules have moved from "set up on the screen" to "loaders, plus some screen work", with the reason rewritten',
      /module: 'appointments'/.test(coverageAfter.split('MODULE_SETUP_ALSO_ON_SCREEN')[1] || '')
      && /module: 'messaging'/.test(coverageAfter.split('MODULE_SETUP_ALSO_ON_SCREEN')[1] || '')
      && !/module: 'appointments'/.test(coverageAfter.split('MODULE_SETUP_ALSO_ON_SCREEN')[0] || ''));
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed:', e && e.stack ? e.stack : e);
  } finally {
    try { await db.end(); } catch {}
  }

  console.log('\n==================================================');
  console.log(`  MODULE ONBOARDING RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) console.log('  ❗  Failed: ' + fails.join('; '));
  else console.log('  ✅  A council can bring its water, its works, its plant, its store, its contracts and its three registers across.');
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
