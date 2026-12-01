/* =============================================================================
 * LGERP cutover self-test — proves a council can bring its whole world across.
 *
 * onboardtest.js proves the MONEY side of the wizard: each opening balance
 * posts and each sub-ledger ties to its control account. This suite proves the
 * things a cutover fails on that have nothing to do with money:
 *
 *   1. EVERY `lookup` FIELD IN EVERY LOADER RESOLVES against the reference data
 *      this product actually seeds — by code AND by label, for every value the
 *      mapping screen offers. This is the regression test for a bug that cost a
 *      whole afternoon: the property loader could not resolve `classification`
 *      at all, because that column is an FK into meta.lookup_value and FOUR
 *      seeded lookup sets answer to the code "RES". A loader pointed at the
 *      wrong set does not fail loudly — it rejects every row with "not one of
 *      ours", and three steps later the operator is looking at "load properties
 *      first" with no idea why. This test asks the API for the values it OFFERS
 *      and then feeds each of them back in, so a loader whose dropdown and
 *      whose resolver disagree fails here and nowhere else.
 *
 *   2. THE WHOLE CHAIN LOADS, in order, through the batch path a real cutover
 *      uses: suburb → street → property → customer → OWNERSHIP → assessment →
 *      AGED ARREARS. With a legacy assessment number supplied in the file and
 *      surviving verbatim, and the generator afterwards sitting clear of it.
 *
 *   3. RE-RUNNING EVERY FILE LEAVES THE SAME ROW COUNT. Not double.
 *
 *   4. A DRY RUN WRITES NOTHING and reports the same per-row errors the commit
 *      does. A preview that promised something different from the commit would
 *      be worse than no preview.
 *
 *   5. THE REFUSALS AND THE WARNINGS ARE THE RIGHT WAY ROUND. Ownership shares
 *      that do not add up WARN and load — councils carry odd historical splits
 *      and refusing them strands a cutover. A reporting-line cycle REFUSES —
 *      a circle of approvers means nothing can ever be approved. An unbalanced
 *      trial balance REFUSES — half a posted trial balance is worse than none.
 *
 *   6. REVERT REMOVES EXACTLY WHAT THAT BATCH CREATED, and refuses when
 *      something created since depends on it.
 *
 *   7. A REALISTICALLY LARGE LOAD FINISHES IN A SANE TIME, through the same
 *      chunked-upload path, and the number is printed.
 *
 * Run it with Test.bat (recommended) or:  node cutovertest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
// Read for the one source assertion in section 8c: where the Records step sits
// in the wizard is a wiring fact, and wiring is what a source read can prove.
const fs = require('fs');
/* The one shared comment stripper, db/stripcomments.js. */
const { code: stripComments } = require('./stripcomments.js');

const TEST_DB = 'lgerp_cutovertest';
const PORT = 4125;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

/** How many properties the scale test loads. Big enough to be a real council's
 *  order of magnitude, small enough to keep the gate under a minute. */
const SCALE_ROWS = Number(process.env.CUTOVER_SCALE_ROWS || 20000);

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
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

/** The row-at-a-time door. Same loaders, one transaction, an answer when done. */
const load = (entity, rows, preview = false) => P('/api/migration/load/' + entity, { rows, preview });

// ---------------------------------------------------------------------------
//  The BATCH door — upload the raw CSV in slices, start it, poll.
// ---------------------------------------------------------------------------
/**
 * `partially_completed` is TERMINAL, alongside completed / failed / cancelled /
 * reverted. A poller that waits for 'completed' alone waits forever on the
 * normal outcome of a real council extract — one that had a bad row in it. The
 * server publishes the list on every progress response as `terminalStatuses`,
 * and this helper uses it rather than a copy of its own.
 */
async function runBatch(entity, csv, { mode = 'commit', mapping, options, chunkBytes = 3 * 1024 * 1024 } = {}) {
  const created = await P('/api/migration/batches', { entity, fileName: `${entity}.csv`, mapping, options, mode });
  if (created.status >= 400) return { failedToStart: created.body?.message || created.text };
  const id = created.body.batchId;
  for (let i = 0, seq = 0; i < csv.length; i += chunkBytes, seq++) {
    const r = await P(`/api/migration/batches/${id}/chunk`, { seq, content: csv.slice(i, i + chunkBytes) });
    if (r.status >= 400) return { batchId: id, failedToStart: r.body?.message || r.text };
  }
  const started = await P(`/api/migration/batches/${id}/start`, {});
  if (started.status >= 400) return { batchId: id, failedToStart: started.body?.message || started.text };
  for (let i = 0; i < 600; i++) {
    const p = (await G(`/api/migration/batches/${id}`)).body;
    const terminal = p.terminalStatuses || ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];
    if (terminal.includes(p.status)) return p;
    await sleep(250);
  }
  return { batchId: id, status: 'timed-out' };
}

const csv = (header, rows) => [header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n';
const cell = (v) => (/["\n\r,]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));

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
  console.log('LGERP cutover self-test — building a throwaway test database…');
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
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const count = async (sql, p = []) => Number((await one(sql, p)).n);

  try {
    // =====================================================================
    section('1. THE LOOKUP AUDIT — every lookup field, every offered value');
    // The rule: a lookup field must resolve every value its own mapping screen
    // offers, by code and by label. If a loader is pointed at the wrong lookup
    // set — and four seeded sets answer to the code "RES" — its dropdown and
    // its resolver disagree and every row is rejected with "not one of ours",
    // which surfaces three steps later as "load properties first".
    // =====================================================================
    const plan = (await G('/api/migration/plan')).body;
    ok('The plan is ordered so that nothing is loaded before what it depends on',
      /* Build 50 (Changes v13): grouped by what the data describes, and every
         step after each step it depends on (migration-groups.ts). */
      plan.steps.every((s, i) => (s.dependsOn || []).every((d) => plan.steps.findIndex((x) => x.key === d) < i))
      && plan.steps.findIndex((s) => s.key === 'property') < plan.steps.findIndex((s) => s.key === 'ownership')
      && plan.steps.findIndex((s) => s.key === 'customer') < plan.steps.findIndex((s) => s.key === 'ownership')
      && plan.steps.findIndex((s) => s.key === 'assessments') < plan.steps.findIndex((s) => s.key === 'arrears')
      && plan.steps.findIndex((s) => s.key === 'org_unit') < plan.steps.findIndex((s) => s.key === 'position')
      && plan.steps.findIndex((s) => s.key === 'position') < plan.steps.findIndex((s) => s.key === 'employee'),
      plan.steps.map((s) => s.key).join(' → '));

    const seedP = (await one(`SELECT property_number AS v FROM property.property ORDER BY property_number LIMIT 1`)).v;
    const seedC = (await one(`SELECT customer_number AS v FROM property.customer ORDER BY customer_number LIMIT 1`)).v;
    const seedA = (await one(`SELECT assessment_number AS v FROM property.rate_assessment ORDER BY assessment_number LIMIT 1`)).v;
    const seedAcc = (await one(`SELECT code AS v FROM property.gl_account ORDER BY code LIMIT 1`)).v;
    const seedSrType = (await one(`SELECT code AS v FROM property.sr_request_type ORDER BY code LIMIT 1`)).v;
    /* A status that is NOT final, so a probe row carrying no date closed is not
       also a closed request with nothing to say when it closed. */
    const seedSrStatus = (await one(`SELECT code AS v FROM property.sr_status WHERE NOT is_final ORDER BY sort_order LIMIT 1`)).v;
    // The minimum a row needs so validate() reaches the lookup at all.
    const MINIMUM = {
      accounts: { code: 'ZZPROBE', name: 'Probe' },
      streets: { name: 'Probe', suburb: 'Sampletown', postcode: '2480' },
      property: { propertyNumber: 'ZZPROBE', formattedAddress: '1 Probe Street' },
      customer: { customerNumber: 'ZZPROBE', fullName: 'Probe Person' },
      ownership: { propertyNumber: seedP, customerNumber: seedC },
      valuations: { propertyNumber: seedP, baseDate: '2025-07-01', landValue: '1' },
      assessments: { propertyNumber: seedP },
      arrears: { assessmentNumber: seedA, amount: '1' },
      trialbalance: { accountCode: seedAcc, debit: '1' },
      debtors: { debtorNumber: 'ZZPROBE', name: 'Probe' },
      creditors: { creditorNumber: 'ZZPROBE', name: 'Probe' },
      assets: { assetNumber: 'ZZPROBE', name: 'Probe', cost: '100' },
      org_unit: { code: 'ZZPROBE', name: 'Probe Unit' },
      position: { positionNumber: 'ZZPROBE', title: 'Probe' },
      employee: { employeeNumber: 'ZZPROBE', firstName: 'A', lastName: 'B' },
      logins: { username: 'zzprobe', email: 'zzprobe@example.com' },
      /* The two halves of the service request history. The request header
         carries five lookups — type, status, category, department and action
         group — which is more than any other dataset in the file, and the
         probe below is what holds every one of them to offering only values
         that actually resolve. */
      requests: {
        referenceNumber: 'ZZPROBE', description: 'Probe', receivedDate: '01/07/2024',
        /* By CODE rather than by name. The request types are indexed by both,
           and a council's catalogue can carry two types with the same display
           name — the demonstration data does — so a probe that named one by
           name would be matching whichever of them the index kept. */
        requestType: seedSrType, status: seedSrStatus,
      },
      request_notes: { referenceNumber: 'ZZPROBE', noteDate: '01/07/2024', body: 'Probe' },
      /* The budget and the four treasury registers. Each needs enough of a row
         to reach its own lookups: the budget's financial year, and the fund,
         instrument, frequency and grant vocabularies. */
      budget: { accountCode: seedAcc, amount: '1' },
      reserves: { code: 'ZZPROBE', name: 'Probe reserve', openingBalance: '1' },
      investments: { institution: 'Probe Bank', principal: '1', interestRate: '1', purchaseDate: '01/07/2024' },
      borrowings: { lender: 'Probe Lender', principal: '1', interestRate: '1', drawdownDate: '01/07/2024' },
      grants: { title: 'Probe grant', amount: '1' },
    };

    let lookupFields = 0, probes = 0;
    const brokenLookups = [];
    for (const step of plan.steps) {
      const lookups = step.fields.filter((f) => f.kind === 'lookup');
      if (!lookups.length) continue;
      // Ask the mapping screen what it OFFERS for this field.
      const header = step.fields.map((f) => f.label).join(',');
      const analysed = (await P('/api/migration/analyse',
        { entity: step.entity, sample: header + '\n' + step.fields.map(() => '').join(',') })).body;
      for (const f of lookups) {
        lookupFields++;
        const offered = (analysed.valueMapping || []).find((v) => v.field === f.code)?.ours || [];
        if (!offered.length) { brokenLookups.push(`${step.entity}.${f.code} offers no values at all`); continue; }
        for (const o of offered) {
          for (const supplied of [o.value, o.label]) {
            probes++;
            const r = await load(step.entity, [{ ...MINIMUM[step.entity], [f.code]: supplied }], true);
            const message = r.body?.errors?.[0]?.message || '';
            // Only a complaint about THIS field counts: a probe row may fail
            // for an unrelated reason and that is not what is being tested.
            if (message.startsWith(f.label + ' "')) brokenLookups.push(`${step.entity}.${f.code} offers "${supplied}" and then rejects it — ${message}`);
          }
        }
      }
    }
    ok(`Every value each lookup field OFFERS is a value it ACCEPTS (${lookupFields} fields, ${probes} probes)`,
      brokenLookups.length === 0, brokenLookups.slice(0, 3).join(' | '));

    // The specific regression. property.classification_id is an FK into
    // meta.lookup_value; PROPERTY_CLASSIFICATION holds LEP zones and
    // LAND_CLASSIFICATION holds land use, and both are on this database.
    const zones = (await db.query(
      `SELECT lv.code FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
        WHERE ls.code='PROPERTY_CLASSIFICATION' ORDER BY lv.code`)).rows.map((r) => r.code);
    const landClasses = (await db.query(
      `SELECT lv.code FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
        WHERE ls.code='LAND_CLASSIFICATION' ORDER BY lv.code`)).rows.map((r) => r.code);
    ok('The two classification lookup sets really do overlap on this database — which is why the bug was possible',
      landClasses.includes('RES') && !zones.includes('RES') && zones.length > 0,
      `zoning: ${zones.join('/')}   land: ${landClasses.join('/')}`);

    const zoneOk = await load('property', [{ propertyNumber: 'ZZ1', formattedAddress: '1 A St', zoning: zones[0] }], true);
    const landOk = await load('property', [{ propertyNumber: 'ZZ2', formattedAddress: '2 A St', landClassification: 'RES' }], true);
    ok('A LEP zone resolves against the zoning column and a land use against the land-use column',
      !zoneOk.body?.errors?.length && !landOk.body?.errors?.length,
      (zoneOk.body?.errors?.[0]?.message || '') + (landOk.body?.errors?.[0]?.message || ''));

    const crossed = await load('property', [{ propertyNumber: 'ZZ3', formattedAddress: '3 A St', zoning: 'RES' }], true);
    const crossMsg = crossed.body?.errors?.[0]?.message || '';
    ok('A land-use code put in the zoning column is refused — the sets are not interchangeable', !!crossMsg, crossMsg.slice(0, 60));
    ok('...and the refusal NAMES the values that would have been accepted, so the file can be fixed without opening the database',
      zones.some((z) => crossMsg.includes(z)) && /in total/.test(crossMsg), crossMsg.slice(0, 200));

    // The template is fed straight back into analyse(), which parses it the way
    // a real upload would — the sample row contains a quoted comma, and a naive
    // split would test the wrong column. Every lookup value the template's own
    // worked example carries must be one the loader accepts, or the first thing
    // an operator does — download the template, fill it in — fails on the row
    // we gave them. That is exactly what used to happen: the example said
    // RESIDENTIAL, which is in no lookup set on this database at all.
    const templ = (await G('/api/migration/template/property')).text;
    const templAnalysis = (await P('/api/migration/analyse', { entity: 'property', sample: templ })).body;
    const templProblems = (templAnalysis.valueMapping || [])
      .flatMap((vm) => vm.values.filter((v) => !v.matched).map((v) => `${vm.field}="${v.value}"`));
    ok('Every lookup value in the shipped CSV template\'s own worked example is one the loader accepts',
      templProblems.length === 0, templProblems.join(', ') || templ.trim().split('\n')[1]);

    ok('A council extract\'s "Classification" heading auto-maps to LAND classification, not to the LEP zone',
      (await P('/api/migration/analyse', { entity: 'property', sample: 'Property Number,Classification\nP1,RES\n' }))
        .body.columns.find((c) => c.header === 'Classification')?.field === 'landClassification');

    // =====================================================================
    section('1b. THE VALUE-MAPPING SCREEN AND THE LOADER AGREE');
    // The screen an operator uses to decide whether a file is ready is built
    // around one number: "N values unmapped". It was inflated, and by the most
    // ordinary thing in a legacy extract.
    //
    // `analyse` built its accepted set from the field's `options()` — value and
    // label. `resolveLookup` matches through an index that ALSO carries the
    // reference table's abbreviations and aliases. So a street type of AVE, or
    // a customer type of "Company", was reported as unmapped on the screen and
    // then loaded perfectly. A warning that is usually wrong is a warning people
    // learn to ignore, which costs far more than the one it was raised for.
    //
    // This asserts the two agree IN BOTH DIRECTIONS, for every lookup field on
    // every loader: everything analyse calls accepted must resolve, and
    // everything it calls unmapped must fail to resolve. Nothing is hard-coded
    // about which values those are — the candidates are the screen's own
    // dropdown (values AND labels), the real abbreviations this database
    // carries, and two strings that cannot be in any reference list.
    // =====================================================================
    {
      // Real aliases, read from the reference data rather than invented: these
      // are precisely the values the old code got wrong.
      const streetAbbrevs = (await db.query(
        `SELECT abbreviation FROM property.street_type
          WHERE abbreviation IS NOT NULL AND btrim(abbreviation) <> '' ORDER BY name LIMIT 8`))
        .rows.map((r) => r.abbreviation);
      const EXTRA = {
        'streets.streetType': streetAbbrevs,
        // The eleven words the customer index accepts against the two it offers.
        'customer.kind': ['Company', 'individual', 'ORG'],
      };
      const NONSENSE = ['ZZ-NOT-A-REAL-VALUE', 'qqqq'];

      let agreeChecks = 0, lookupFieldsChecked = 0;
      const disagreements = [];
      for (const step of plan.steps) {
        const lookups = step.fields.filter((f) => f.kind === 'lookup');
        if (!lookups.length || !MINIMUM[step.entity]) continue;
        const header = step.fields.map((f) => f.label);
        for (const f of lookups) {
          lookupFieldsChecked++;
          const at = step.fields.findIndex((x) => x.code === f.code);
          const blankAnalysis = (await P('/api/migration/analyse',
            { entity: step.entity, sample: csv(header, [header.map(() => '')]) })).body;
          const offered = (blankAnalysis.valueMapping || []).find((v) => v.field === f.code)?.ours || [];

          const candidates = [...new Set([
            ...offered.map((o) => o.value), ...offered.map((o) => o.label),
            ...(EXTRA[`${step.entity}.${f.code}`] || []), ...NONSENSE,
          ].map((v) => String(v ?? '')).filter(Boolean))];

          // What the SCREEN says about each of them, from one real analyse.
          const rows = candidates.map((v) => header.map((_, i) => (i === at ? v : '')));
          const seen = (await P('/api/migration/analyse', { entity: step.entity, sample: csv(header, rows) })).body;
          const vm = (seen.valueMapping || []).find((v) => v.field === f.code);
          if (!vm) { disagreements.push(`${step.entity}.${f.code}: the mapping screen reports nothing for this field`); continue; }

          // What the LOADER does with each of them, through a dry run.
          //
          // "Refused" is detected from resolveLookup's own sentence about THIS
          // value rather than from the field's label, because the label in the
          // message is not always the label on the screen — the shared debtor
          // and creditor validator says "Debtor Category" where the field is
          // called "Category". Matching on the value is exact either way, and
          // an unrelated complaint about some other column is correctly ignored.
          for (const v of vm.values) {
            const r = await load(step.entity, [{ ...MINIMUM[step.entity], [f.code]: v.value }], true);
            const message = r.body?.errors?.[0]?.message || '';
            const rejected = message.includes(`"${v.value}" is not one of ours`)
              || message.startsWith(`${f.label} "`);
            agreeChecks++;
            if (v.matched === rejected) {
              disagreements.push(v.matched
                ? `${step.entity}.${f.code}: the screen calls "${v.value}" mapped and the loader refuses it — ${message.slice(0, 90)}`
                : `${step.entity}.${f.code}: the screen calls "${v.value}" UNMAPPED and the loader accepts it`);
            }
          }
        }
      }
      ok(`Everything the mapping screen calls mapped resolves, and everything it calls unmapped does not (${lookupFieldsChecked} fields, ${agreeChecks} values)`,
        disagreements.length === 0, disagreements.slice(0, 3).join(' | '));

      // The specific regression, named, so a future change that reintroduces it
      // fails on a line that says what it was rather than only on a count.
      const abbrev = streetAbbrevs[0];
      const streetSample = (await P('/api/migration/analyse', {
        entity: 'streets',
        sample: csv(['Street Name', 'Street Type', 'Suburb', 'Post Code'], [['A', abbrev, 'Sampletown', '2480']]),
      })).body;
      const abbrevVerdict = (streetSample.valueMapping || [])
        .find((v) => v.field === 'streetType')?.values.find((v) => v.value === abbrev);
      const abbrevLoads = await load('streets', [{ name: 'Probe', streetType: abbrev, suburb: 'Sampletown', postcode: '2480' }], true);
      ok(`A street type given by its abbreviation ("${abbrev}") is reported as MAPPED, because that is what the loader does with it`,
        abbrevVerdict?.matched === true && !(abbrevLoads.body?.errors || []).length,
        `screen: ${abbrevVerdict ? (abbrevVerdict.matched ? 'mapped' : 'unmapped') : 'not reported'}; loader: ${(abbrevLoads.body?.errors?.[0]?.message || 'accepted').slice(0, 70)}`);

      // And the count the whole screen is built around is the count of values
      // that will ACTUALLY fail, which is the point of all of the above.
      const mixed = (await P('/api/migration/analyse', {
        entity: 'streets',
        sample: csv(['Street Name', 'Street Type', 'Suburb'],
          [['A', abbrev, 'S'], ['B', 'Street', 'S'], ['C', 'NOT-A-STREET-TYPE', 'S']]),
      })).body;
      ok('"N values unmapped" counts only the values that would really be refused',
        (mixed.valueMapping || []).find((v) => v.field === 'streetType')?.unmapped === 1,
        `reported ${(mixed.valueMapping || []).find((v) => v.field === 'streetType')?.unmapped}`);
    }

    // =====================================================================
    section('2. THE WHOLE CHAIN, through the batch path a real cutover uses');
    // =====================================================================
    const chain = {};
    chain.suburbs = await runBatch('suburbs', csv(['Suburb Name', 'Post Code', 'State'], [['Cutover', '2489', 'NSW']]));
    chain.streets = await runBatch('streets', csv(['Street Name', 'Street Type', 'Suburb', 'Post Code'],
      [['Migration', 'Street', 'Cutover', '2489'], ['Ledger', 'Avenue', 'Cutover', '2489']]));
    const propRows = [];
    for (let i = 1; i <= 6; i++) {
      propRows.push([`CUT-P${String(i).padStart(4, '0')}`, '', '', String(i), i <= 3 ? 'Migration' : 'Ledger', 'Cutover',
                     zones[i % zones.length], i % 2 ? 'RES' : 'COM', '', `VG${i}`, '', '', '']);
    }
    // Quoted field containing a newline — an owner note typed over two lines is
    // common in a legacy extract and used to shift every following row by one.
    propRows.push(['CUT-P0007', '', 'The Old\nMill House', '7', 'Ledger', 'Cutover', zones[0], 'RUR', '', '', '', '', '']);
    const propHeader = ['Property Number', 'Address', 'Property Name', 'House Number', 'Street Name', 'Suburb',
                        'Zoning (LEP)', 'Land Classification', 'Ward', 'Valuation Number', 'Lot', 'Plan (DP/SP number)', 'Title Type'];
    // A UTF-8 BOM, which Excel's "CSV UTF-8" writes on every file it saves.
    chain.property = await runBatch('property', '﻿' + csv(propHeader, propRows));

    chain.customer = await runBatch('customer', csv(['Customer Number', 'Full Name', 'Email'],
      Array.from({ length: 6 }, (_, i) => [`CUT-C${i + 1}`, `Owner ${i + 1}`, `owner${i + 1}@example.com`])));

    // Ownership: P0001 is split cleanly in halves; P0002 is a deliberately bad
    // split that must WARN and still load.
    chain.ownership = await runBatch('ownership', csv(
      ['Property Number', 'Customer Number', 'Role', 'Ownership Share', 'Primary Owner'],
      [['CUT-P0001', 'CUT-C1', 'owner', '1/2', 'Y'],
       ['CUT-P0001', 'CUT-C2', 'owner', '50', ''],
       ['CUT-P0002', 'CUT-C3', 'owner', '0.25', 'Y'],
       ['CUT-P0003', 'CUT-C4', 'owner', '', 'Y'],
       ['CUT-P0003', 'CUT-C5', 'occupier', '', '']]));

    // Two Valuer-General base dates on the same property: a council carries two
    // or three at once, because supplementary valuations and objections are
    // settled against the year they were levied in.
    chain.valuations = await runBatch('valuations', csv(
      ['Property Number', 'Valuation Number', 'Base Date', 'Land Value'],
      [['CUT-P0001', 'VG-1001', '01/07/2022', '380000'],
       ['CUT-P0001', 'VG-1001', '01/07/2025', '450000'],
       ['CUT-P0002', 'VG-1002', '01/07/2025', '900000']]));

    chain.assessments = await runBatch('assessments', csv(
      ['Assessment Number', 'Property Number', 'Ratepayer Customer Number', 'Rating Category', 'Rateable Value', 'Opening Balance'],
      [['LEGACY-88001', 'CUT-P0001', 'CUT-C1', 'RESIDENTIAL', '450000', '1200.00'],
       ['LEGACY-88002', 'CUT-P0002', 'CUT-C3', 'BUSINESS', '900000', '3400.00']]));

    const currentYear = (await one(`SELECT code FROM property.financial_year ORDER BY start_date DESC OFFSET 1 LIMIT 1`)).code;
    const priorYear = (await one(`SELECT code FROM property.financial_year ORDER BY start_date DESC OFFSET 2 LIMIT 1`)).code;
    chain.arrears = await runBatch('arrears', csv(['Assessment Number', 'Origin Financial Year', 'Amount'],
      [['LEGACY-88001', priorYear, '500.00'], ['LEGACY-88001', currentYear, '700.00'],
       ['LEGACY-88002', currentYear, '3400.00']]));

    for (const [name, r] of Object.entries(chain)) {
      ok(`${name} loaded through upload → start → worker → poll`,
        ['completed', 'partially_completed'].includes(r.status) && !r.failedToStart,
        r.failedToStart || `${r.status}: ${r.inserted} in, ${r.updated} updated, ${r.failed} failed`);
    }

    ok('A UTF-8 BOM and a line break inside a quoted field both parse — 7 properties, not 6 and a shifted register',
      await count(`SELECT count(*)::int AS n FROM property.property WHERE property_number LIKE 'CUT-P%'`) === 7);
    ok('The property name spanning two lines came through whole',
      (await one(`SELECT property_name AS v FROM property.property WHERE property_number='CUT-P0007'`)).v === 'The Old\nMill House');

    ok('Land classification landed in the metadata field the rest of the product reads, not in the zoning column',
      (await one(`SELECT custom_data->>'land_classification' AS v FROM property.property WHERE property_number='CUT-P0001'`)).v === 'RES');

    // THE reason this whole area exists.
    ok('A legacy assessment number supplied in the file survives VERBATIM — it is on rate notices already in letterboxes',
      await count(`SELECT count(*)::int AS n FROM property.rate_assessment WHERE assessment_number IN ('LEGACY-88001','LEGACY-88002')`) === 2);

    // And the generator is pushed clear of it.
    const legacyNumeric = await runBatch('assessments', csv(
      ['Assessment Number', 'Property Number', 'Rating Category', 'Opening Balance'],
      [['90000123', 'CUT-P0003', 'RESIDENTIAL', '10.00']]));
    const seqNow = Number((await one(`SELECT next_value AS v FROM meta.sequence_generator WHERE code='RATE_ASSESSMENT_NUMBER'`)).v);
    ok('After importing assessment 90000123 the generator sits ABOVE it — the next assessment created cannot collide with one already printed',
      seqNow > 90000123, `next value ${seqNow}` + (legacyNumeric.failed ? ` (${legacyNumeric.failed} failed)` : ''));

    ok('Ownership joined the two registers — the property register and the customer register now have a relationship',
      await count(`SELECT count(*)::int AS n FROM property.property_role r
                     JOIN property.property p ON p.id=r.property_id
                    WHERE p.property_number LIKE 'CUT-P%' AND r.is_current`) === 5);
    ok('owners_display, which every staff screen reads, was rebuilt for the properties this load touched',
      (await one(`SELECT owners_display AS v FROM property.property WHERE property_number='CUT-P0001'`)).v === 'Owner 1 & Owner 2');
    ok('is_primary is exclusive per property — a second claimant in the same file does not breach the register',
      await count(`SELECT count(*)::int AS n FROM property.property_role r
                     JOIN property.property p ON p.id=r.property_id
                    WHERE p.property_number='CUT-P0001' AND r.is_primary`) === 1);
    ok('An occupier is loaded and is NOT a ratepaying role — loading a tenant must not give them the ratepayer\'s view of the property',
      await count(`SELECT count(*)::int AS n FROM property.property_role r
                     JOIN property.property p ON p.id=r.property_id
                    WHERE p.property_number='CUT-P0003' AND r.role='occupier' AND r.is_current`) === 1);

    ok('Both valuation cycles are kept, not overwritten — a supplementary valuation or an objection is settled against the year it was levied in',
      await count(`SELECT count(*)::int AS n FROM property.valuation v JOIN property.property p ON p.id=v.property_id
                    WHERE p.property_number='CUT-P0001'`) === 2);
    ok('...and exactly one of them is current, whichever order the rows arrived in: the most recent base date',
      (await one(`SELECT to_char(v.effective_date,'YYYY-MM-DD') AS v FROM property.valuation v JOIN property.property p ON p.id=v.property_id
                   WHERE p.property_number='CUT-P0001' AND v.is_current`)).v === '2025-07-01'
      && await count(`SELECT count(*)::int AS n FROM property.valuation v JOIN property.property p ON p.id=v.property_id
                       WHERE p.property_number='CUT-P0001' AND v.is_current`) === 1);

    ok('Aged arrears loaded against the assessments, so ageing, interest and recovery have dated rows to key off',
      await count(`SELECT count(*)::int AS n FROM property.assessment_arrears a
                     JOIN property.rate_assessment ra ON ra.id=a.assessment_id
                    WHERE ra.assessment_number LIKE 'LEGACY-88%'`) === 3);

    // =====================================================================
    // =====================================================================
    section('2b. A CUSTOMER FILE THAT CARRIES ITS OWN PROPERTY LINKS');
    /* THE GAP. A customer's link to their property lived only in a SEPARATE
       file, so "load your customers" produced a register of names with nothing
       attached: no owner against any property, no addressee for a rate notice,
       and nothing for the resident portal to match a sign-in to. The customer
       file now carries Properties Owned and Ratepayer For, and this is the
       assertion that they are real links rather than two more columns. */
    const linkCsv = csv(
      ['Customer Number', 'Full Name', 'Title', 'Middle Names', 'ABN', 'Debtor Number',
       'Subsidy Percentage', 'Postal Address Line 2', 'Consent to Contact', 'Properties Owned', 'Ratepayer For'],
      [['CUT-L1', 'Linked Owner', 'Ms', 'Anne', '51 824 753 556', 'D-9001', '25', 'Level 2', 'Y',
        'CUT-P0004; CUT-P0005', 'CUT-P0004'],
       ['CUT-L2', 'Linked Tenant Payer', '', '', '', '', '', '', '', '', 'CUT-P0005']]);
    const linked = await runBatch('customer', linkCsv);
    ok('A customer file with property columns loads',
      ['completed', 'partially_completed'].includes(linked.status) && Number(linked.failed || 0) === 0,
      `${linked.status}: ${linked.inserted} in, ${linked.updated} updated, ${linked.failed} failed — ${String(linked.error || '').slice(0, 200)}`);

    const roleOf = async (pnum, cnum, role) => count(
      `SELECT count(*) AS n FROM property.property_role r
         JOIN property.property p ON p.id=r.property_id
         JOIN property.customer c ON c.id=r.customer_id
        WHERE p.property_number=$1 AND c.customer_number=$2 AND r.role=$3 AND r.is_current`, [pnum, cnum, role]);
    ok('…and the OWNER links are on the register, from the customer file alone',
      (await roleOf('CUT-P0004', 'CUT-L1', 'owner')) === 1 && (await roleOf('CUT-P0005', 'CUT-L1', 'owner')) === 1);
    ok('…and the RATEPAYER link is its own role, because the owner and the person who pays are not always the same',
      (await roleOf('CUT-P0004', 'CUT-L1', 'ratepayer')) === 1
      && (await roleOf('CUT-P0005', 'CUT-L2', 'ratepayer')) === 1
      && (await roleOf('CUT-P0005', 'CUT-L2', 'owner')) === 0);
    ok('…and the property screens show the owner, because owners_display was rebuilt rather than left for somebody to notice',
      /Linked Owner/.test(String((await one(`SELECT owners_display FROM property.property WHERE property_number='CUT-P0004'`))?.owners_display || '')));

    const cust = await one(
      `SELECT c.abn, c.middle_names, c.debtor_number, c.subsidy_percentage, c.postal_line2, c.consent_given,
              c.consent_at, t.label AS title
         FROM property.customer c LEFT JOIN meta.lookup_value t ON t.id = c.title_id
        WHERE c.customer_number='CUT-L1'`);
    ok('…and the seven fields that existed and could not be loaded are now loaded',
      cust.title === 'Ms' && cust.middle_names === 'Anne' && cust.debtor_number === 'D-9001'
      && Number(cust.subsidy_percentage) === 25 && cust.postal_line2 === 'Level 2',
      `${cust.title} / ${cust.middle_names} / ${cust.debtor_number} / ${cust.subsidy_percentage} / ${cust.postal_line2}`);
    ok('…including an ABN, which a ratepayer could not hold at all before — a company owns rateable land too',
      cust.abn === '51824753556', String(cust.abn));
    ok('…and consent is recorded WITH the moment it was given, because a consent with no date is not evidence of one',
      cust.consent_given === true && !!cust.consent_at);

    /* A property number that is not there is the row's error, naming it, rather
       than a silent miss discovered when a rate notice has nobody to send to. */
    const badLink = await runBatch('customer', csv(['Customer Number', 'Full Name', 'Properties Owned'],
      [['CUT-L9', 'Points At Nothing', 'CUT-P0004; NOT-A-PROPERTY']]));
    const badRows = (await G(`/api/migration/batches/${badLink.batchId || badLink.id}/rows?status=error`)).body || [];
    const badRow = (Array.isArray(badRows) ? badRows : []).find((r) => /NOT-A-PROPERTY/.test(r.message || r.error || ''));
    const badText = badRow ? (badRow.message || badRow.error || '') : JSON.stringify({ id: badLink.batchId || badLink.id, st: badLink.status, rows: (Array.isArray(badRows) ? badRows.length : badRows) });
    ok('A property number that is not in the register is a row error that NAMES it, and names the file to use instead',
      !!badRow && /not in the register/i.test(badText) && /Properties Owned/.test(badText),
      badText.slice(0, 130));
    ok('…and that customer was not loaded, so a half-linked ratepayer is not left behind',
      (await count(`SELECT count(*) AS n FROM property.customer WHERE customer_number='CUT-L9'`)) === 0);

    /* RE-RUNNABLE, which is the property every one of these files has to have:
       a council loads, finds something wrong, fixes it and loads again. */
    const again = await runBatch('customer', linkCsv);
    ok('Re-running the same customer file adds no second owner and no second ratepayer',
      ['completed', 'partially_completed'].includes(again.status) && Number(again.failed || 0) === 0
      && (await roleOf('CUT-P0004', 'CUT-L1', 'owner')) === 1
      && (await roleOf('CUT-P0004', 'CUT-L1', 'ratepayer')) === 1);

    /* AND IT DOES NOT FLATTEN THE OTHER FILE. Ownership & Roles is still where
       shares, dates and ownership types live; a customer re-run must not
       rewrite them back to a bare link. */
    await runBatch('ownership', csv(
      ['Property Number', 'Customer Number', 'Role', 'Ownership Share', 'Ownership Type', 'Residential Status', 'Purchase Date', 'Sale Price', 'Transfer Date'],
      [['CUT-P0004', 'CUT-L1', 'owner', '1', 'SOLE', '', '01/07/2019', '615000', '20/07/2019']]));
    const enriched = await one(
      `SELECT r.ownership_share, r.ownership_type, r.purchase_date, r.sale_price, r.transfer_date
         FROM property.property_role r
         JOIN property.property p ON p.id=r.property_id
         JOIN property.customer c ON c.id=r.customer_id
        WHERE p.property_number='CUT-P0004' AND c.customer_number='CUT-L1' AND r.role='owner'`);
    ok('The ownership file FILLS IN the link the customer file made — share, type, purchase price and transfer date — rather than duplicating it',
      Number(enriched.ownership_share) === 1 && enriched.ownership_type === 'SOLE'
      && Number(enriched.sale_price) === 615000 && !!enriched.purchase_date && !!enriched.transfer_date,
      `share ${enriched.ownership_share}, ${enriched.ownership_type}, $${enriched.sale_price}`);
    await runBatch('customer', linkCsv);
    const afterRerun = await one(
      `SELECT r.ownership_share, r.sale_price FROM property.property_role r
         JOIN property.property p ON p.id=r.property_id
         JOIN property.customer c ON c.id=r.customer_id
        WHERE p.property_number='CUT-P0004' AND c.customer_number='CUT-L1' AND r.role='owner'`);
    ok('…and re-running the customer file afterwards leaves all of it alone, so the two files cannot undo each other',
      Number(afterRerun.ownership_share) === 1 && Number(afterRerun.sale_price) === 615000);

    // =====================================================================
    section('2c. THE ADOPTED FEES & CHARGES SCHEDULE, which had no setup step at all');
    /* A council's Fees & Charges schedule is adopted with the budget, runs to
       several hundred lines, and prices every counter transaction in the
       product. There was no step for it: the go-live checklist told a council
       their fees were not adopted and the only way to fix that was to type the
       schedule in one fee at a time. */
    const fyNow = (await one(`SELECT code FROM property.financial_year ORDER BY start_date DESC OFFSET 1 LIMIT 1`)).code;
    const fyNext = (await one(`SELECT code FROM property.financial_year ORDER BY start_date DESC LIMIT 1`)).code;
    const feeHeader = ['Fee Code', 'Fee Name', 'Category', 'Module', 'Fee Type', 'Unit', 'GST', 'Statutory', 'Financial Year', 'Amount', 'Adopted On'];
    const feesA = await runBatch('fees', csv(feeHeader, [
      ['CUT-F1', 'Development application — dwelling', 'PLANNING', 'planning', 'flat', '', 'gst_free', 'Y', fyNow, '1265.00', '25/06/2025'],
      ['CUT-F2', 'Hall hire', 'HALLHIRE', 'venue', 'per_unit', 'per hour', 'Inc GST', 'N', fyNow, '44.00', '25/06/2025'],
      ['CUT-F3', 'Hall hire bond', 'HALLHIRE', 'venue', 'bond', '', 'no gst', 'N', fyNow, '500.00', '25/06/2025'],
    ]));
    ok('An adopted fee schedule loads', ['completed', 'partially_completed'].includes(feesA.status) && Number(feesA.failed || 0) === 0,
      `${feesA.status}: ${feesA.inserted} in, ${feesA.failed} failed — `
      + JSON.stringify(((await G(`/api/migration/batches/${feesA.batchId || feesA.id}/rows?status=error`)).body || [])).slice(0, 260));
    const f1 = await one(`SELECT f.name, f.fee_kind, f.gst_treatment, f.is_statutory, f.module_code, c.name AS category,
                                 s.amount, y.code AS fy
                            FROM property.fee f
                            LEFT JOIN property.fee_category c ON c.id=f.category_id
                            JOIN property.fee_schedule s ON s.fee_id=f.id
                            JOIN property.financial_year y ON y.id=s.financial_year_id
                           WHERE f.fee_code='CUT-F1'`);
    ok('…with its amount against the YEAR it was adopted for, which is what stops last year’s charges being repriced',
      Number(f1.amount) === 1265 && f1.fy === fyNow, `$${f1.amount} for ${f1.fy}`);
    ok('…and the category resolved against the register by its code, so a typo is named back rather than becoming a twenty-first category',
      f1.category === 'Development & Planning');
    ok('…and a statutory fee is marked as one, because the council cannot change that amount',
      f1.is_statutory === true && f1.fee_kind === 'flat');
    const f2 = await one(`SELECT fee_kind, unit_label, gst_treatment FROM property.fee WHERE fee_code='CUT-F2'`);
    ok('…"Inc GST" in a council’s own spreadsheet reads as GST applying, and a per-unit fee keeps its unit',
      f2.gst_treatment === 'gst' && f2.fee_kind === 'per_unit' && f2.unit_label === 'per hour',
      `${f2.gst_treatment} / ${f2.fee_kind} / ${f2.unit_label}`);
    ok('…and "no gst" reads as GST-free, not as a refusal, because that is the column every schedule actually has',
      (await one(`SELECT gst_treatment AS g FROM property.fee WHERE fee_code='CUT-F3'`)).g === 'gst_free');

    const noUnit = await runBatch('fees', csv(feeHeader,
      [['CUT-F9', 'Photocopying', 'PROPERTY', 'general', 'per_unit', '', 'gst', 'N', fyNow, '1.10', '']]));
    const noUnitRows = (await G(`/api/migration/batches/${noUnit.batchId || noUnit.id}/rows?status=error`)).body || [];
    ok('A per-unit fee with no unit is refused, because the counter would not know what it is multiplying by',
      (Array.isArray(noUnitRows) ? noUnitRows : []).some((r) => /needs a Unit/i.test(r.message || r.error || '')),
      JSON.stringify(noUnitRows).slice(0, 120));

    /* NEXT YEAR'S SCHEDULE IS THE SAME FILE WITH A NEW YEAR. The fee is
       updated; the price is added BESIDE the old one, never over it. */
    const feesB = await runBatch('fees', csv(feeHeader, [
      ['CUT-F1', 'Development application — dwelling', 'PLANNING', 'planning', 'flat', '', 'gst_free', 'Y', fyNext, '1310.00', '24/06/2026'],
    ]));
    ok('Next year’s adopted schedule loads as an update to the fee and a NEW price',
      ['completed', 'partially_completed'].includes(feesB.status)
      && (await count(`SELECT count(*) AS n FROM property.fee WHERE fee_code='CUT-F1'`)) === 1
      && (await count(`SELECT count(*) AS n FROM property.fee_schedule s JOIN property.fee f ON f.id=s.fee_id WHERE f.fee_code='CUT-F1'`)) === 2,
      `${feesB.status}: ${String(feesB.error || '(no error)').slice(0, 220)} `
      + JSON.stringify(((await G(`/api/migration/batches/${feesB.batchId || feesB.id}/rows?status=error`)).body || [])).slice(0, 200));
    ok('…and this year’s price is untouched, so a charge already raised keeps the price it was raised at',
      Number((await one(`SELECT s.amount AS a FROM property.fee_schedule s
                           JOIN property.fee f ON f.id=s.fee_id
                           JOIN property.financial_year y ON y.id=s.financial_year_id
                          WHERE f.fee_code='CUT-F1' AND y.code=$1`, [fyNow])).a) === 1265);

    const feesAgain = await runBatch('fees', csv(feeHeader, [
      ['CUT-F1', 'Development application — dwelling', 'PLANNING', 'planning', 'flat', '', 'gst_free', 'Y', fyNow, '1265.00', '25/06/2025'],
    ]));
    ok('Re-loading the same year corrects rather than duplicating, so a council that adopted an error can fix it',
      ['completed', 'partially_completed'].includes(feesAgain.status)
      && (await count(`SELECT count(*) AS n FROM property.fee_schedule s JOIN property.fee f ON f.id=s.fee_id WHERE f.fee_code='CUT-F1'`)) === 2);

    // =====================================================================
    section('3. THE CROSS-ROW CHECKS — warn where a council can go live, refuse where it cannot');
    // =====================================================================
    const shareCheck = (chain.ownership.summary?.checks || []).find((c) => c.key === 'ownership.shares');
    ok('Ownership shares that do not add up to a whole WARN and still load — councils genuinely carry odd historical splits',
      shareCheck?.state === 'warn' && shareCheck.count >= 1
      && await count(`SELECT count(*)::int AS n FROM property.property_role r JOIN property.property p ON p.id=r.property_id WHERE p.property_number='CUT-P0002' AND r.is_current`) === 1,
      shareCheck?.detail?.slice(0, 120));
    ok('...and the warning names the property, so it is a list to work through rather than a number',
      (shareCheck?.detail || '').includes('CUT-P0002'), shareCheck?.detail?.slice(0, 160));
    ok('A half written as 1/2 and a half written as 50 are the same half',
      Number((await one(`SELECT r.ownership_share AS v FROM property.property_role r JOIN property.property p ON p.id=r.property_id
                          JOIN property.customer c ON c.id=r.customer_id
                         WHERE p.property_number='CUT-P0001' AND c.customer_number='CUT-C1'`)).v) === 0.5);

    const arrearsCheck = (chain.arrears.summary?.checks || []).find((c) => c.key === 'arrears.tiesToBalance');
    ok('Aged arrears that sum to the assessment\'s opening balance are asserted, per assessment, and reported as tying',
      arrearsCheck?.state === 'ok', arrearsCheck?.detail?.slice(0, 140));

    const badArrears = await load('arrears',
      [{ assessmentNumber: 'LEGACY-88001', originYear: priorYear, amount: '1.00' }], true);
    const badCheck = (badArrears.body?.checks || []).find((c) => c.key === 'arrears.tiesToBalance');
    ok('Aged arrears that do NOT sum to the opening balance say so clearly, naming the assessment and the difference',
      badCheck?.state === 'fail' && /LEGACY-88001/.test(badCheck.detail) && /1200/.test(badCheck.detail),
      badCheck?.detail?.slice(0, 200));

    // The org chart. A reporting-line cycle is refused outright.
    await runBatch('org_unit', csv(['Org Unit Code', 'Name', 'Kind', 'Parent Org Unit Code'],
      [['CUT-EXEC', 'Executive', 'executive', ''], ['CUT-FIN', 'Finance', 'branch', 'CUT-EXEC'],
       ['CUT-ORPH', 'Depot', 'branch', 'CUT-NOWHERE']]));
    ok('Org units load in any order — the hierarchy is built from the whole file at the end',
      (await one(`SELECT parent.code AS v FROM property.org_unit u JOIN property.org_unit parent ON parent.id=u.parent_id WHERE u.code='CUT-FIN'`)).v === 'CUT-EXEC');
    ok('An org unit whose parent is not in the file still loads, at the top level, and is reported rather than rejected',
      await count(`SELECT count(*)::int AS n FROM property.org_unit WHERE code='CUT-ORPH' AND parent_id IS NULL`) === 1);

    const cycle = await load('position', [
      { positionNumber: 'CUT-X1', title: 'One', reportsTo: 'CUT-X2' },
      { positionNumber: 'CUT-X2', title: 'Two', reportsTo: 'CUT-X3' },
      { positionNumber: 'CUT-X3', title: 'Three', reportsTo: 'CUT-X1' }], true);
    ok('A reporting-line CYCLE refuses the whole file — a circle of approvers means nothing can ever be approved',
      cycle.status === 400 && /circle/i.test(cycle.body?.message || ''), (cycle.body?.message || '').slice(0, 120));
    ok('...and nothing from that file was written',
      await count(`SELECT count(*)::int AS n FROM property."position" WHERE position_number LIKE 'CUT-X%'`) === 0);

    // The same refusal through the BATCH door. A gate that only ran on the
    // row-at-a-time path would let the file a real cutover uses straight in.
    const cycleBatch = await runBatch('position', csv(
      ['Position Number', 'Position Title', 'Reports To (Position Number)'],
      [['CUT-Y1', 'One', 'CUT-Y2'], ['CUT-Y2', 'Two', 'CUT-Y1']]));
    ok('The cycle is refused through the chunked-upload path too, not only the row-at-a-time one',
      cycleBatch.status === 'failed' && /circle/i.test(cycleBatch.error || '')
      && await count(`SELECT count(*)::int AS n FROM property."position" WHERE position_number LIKE 'CUT-Y%'`) === 0,
      (cycleBatch.error || cycleBatch.status || '').slice(0, 100));

    // ---- A REFUSAL IS TERMINAL; A BROKEN RUN IS NOT ---------------------
    // The load is enqueued with maxAttempts: 3, which is right for a dropped
    // connection and wrong for a decision. A gate that refuses a file refuses it
    // identically every time, so the file above used to go
    //   failed → queued → processing → failed → queued → processing → failed
    // and the wizard, which polls, showed the refusal, then showed the load
    // apparently RUNNING AGAIN, then showed it again. Somebody watching that
    // waits for an outcome that has already happened — and then has to wonder
    // whether one of those attempts half-loaded the file.
    const cycleJob = await one(
      `SELECT attempts, status, run_at > now() AS "willRunAgain"
         FROM platform.job
        WHERE queue='migration.load' AND payload->>'batchId' = $1`, [cycleBatch.id]);
    ok('A file refused by its gate stops on the FIRST attempt — it is a decision, not a transient failure',
      Number(cycleJob?.attempts) === 1 && cycleJob?.status === 'failed' && cycleJob?.willRunAgain === false,
      `attempts ${cycleJob?.attempts}, job ${cycleJob?.status}, requeued ${cycleJob?.willRunAgain}`);
    const cycleBatchRow = await one(
      `SELECT stage, (summary->>'refused')::boolean AS refused FROM imports.import_batch WHERE id=$1`, [cycleBatch.id]);
    ok('...and the batch says WHICH kind of failure it was, so the screen and the ledger both know',
      cycleBatchRow?.stage === 'refused' && cycleBatchRow?.refused === true,
      `stage ${cycleBatchRow?.stage}, refused ${cycleBatchRow?.refused}`);

    // The other half, and the half that must not have been broken by fixing the
    // first: a run that BREAKS rather than a file that is wrong still retries.
    // A job pointed at a batch id that does not exist raises NotFoundException —
    // not a refusal — which is exactly the shape of a run failing for a reason
    // outside the file.
    const ghost = await one(
      `INSERT INTO platform.job (queue, payload, max_attempts, priority)
       VALUES ('migration.load', jsonb_build_object('batchId', gen_random_uuid()::text), 3, 40)
       RETURNING id`);
    let ghostJob = null;
    for (let i = 0; i < 80; i++) {
      ghostJob = await one(`SELECT attempts, status, run_at > now() AS "willRunAgain", last_error FROM platform.job WHERE id=$1`, [ghost.id]);
      if (Number(ghostJob.attempts) >= 1 && ghostJob.status !== 'running') break;
      await sleep(250);
    }
    ok('A run that BREAKS rather than a file that is wrong is still retried, with its backoff, exactly as before',
      Number(ghostJob?.attempts) === 1 && ghostJob?.status === 'queued' && ghostJob?.willRunAgain === true,
      `attempts ${ghostJob?.attempts}, job ${ghostJob?.status}, requeued ${ghostJob?.willRunAgain} — ${String(ghostJob?.last_error || '').slice(0, 60)}`);
    await db.query(`DELETE FROM platform.job WHERE id=$1`, [ghost.id]);

    const positions = await runBatch('position', csv(
      ['Position Number', 'Position Title', 'Org Unit Code', 'Reports To (Position Number)', 'Manages the Org Unit', 'Purchase Limit', 'Approves Leave'],
      [['CUT-POS1', 'General Manager', 'CUT-EXEC', '', 'Y', '500000', 'Y'],
       ['CUT-POS2', 'Manager Finance', 'CUT-FIN', 'CUT-POS1', 'Y', '50000', 'Y'],
       ['CUT-POS3', 'Rates Officer', 'CUT-FIN', 'CUT-POS2', '', '0', '']]));
    ok('Positions load, and the reporting lines resolve from the whole file',
      positions.status === 'completed'
      && (await one(`SELECT m.position_number AS v FROM property."position" p JOIN property."position" m ON m.id=p.reports_to_id WHERE p.position_number='CUT-POS3'`)).v === 'CUT-POS2');
    ok('A position marked as managing its org unit becomes that unit\'s manager — an approval above a delegation has somewhere to escalate to',
      (await one(`SELECT p.position_number AS v FROM property.org_unit u JOIN property."position" p ON p.id=u.manager_position_id WHERE u.code='CUT-FIN'`)).v === 'CUT-POS2');
    ok('A supplied position number is kept and the org chart\'s own generator is pushed clear of the numbers imported',
      await count(`SELECT count(*)::int AS n FROM property."position" WHERE position_number='CUT-POS1'`) === 1);

    const employees = await runBatch('employee', csv(
      ['Employee Number', 'First Name', 'Last Name', 'Work Email', 'Position Number'],
      [['CUT-E1', 'Ada', 'Manager', 'ada@example.com', 'CUT-POS1'],
       ['CUT-E2', 'Ben', 'Unplaced', 'ben@example.com', '']]));
    const empCheck = (employees.summary?.checks || []).find((c) => c.key === 'employee.noPosition');
    ok('An employee with no position loads and is reported — they cannot have anything approved until they are placed',
      empCheck?.state === 'warn' && empCheck.count === 1, empCheck?.detail?.slice(0, 120));

    // Staff logins, and where the one-time passwords go.
    const logins = await load('logins', [
      { username: 'cutada', email: 'ada@example.com', roleCode: 'rates_officer', employeeNumber: 'CUT-E1' },
      { username: 'cutben', email: 'ben@example.com', roleCode: 'read_only' }]);
    ok('Staff sign-ins are created, linked to the employee, and forced to change password at first sign-in',
      logins.body?.created === 2
      && await count(`SELECT count(*)::int AS n FROM platform.app_user WHERE username IN ('cutada','cutben') AND must_change_password AND is_active`) === 2);
    ok('The one-time passwords are NOT on the batch summary, in the row ledger or in the audit log — a migration record survives for years and a password list must not',
      await count(`SELECT count(*)::int AS n FROM imports.import_batch WHERE summary::text ILIKE '%temporaryPassword%'`) === 0
      && await count(`SELECT count(*)::int AS n FROM imports.import_row WHERE raw::text ILIKE '%temporaryPassword%' OR mapped::text ILIKE '%temporaryPassword%'`) === 0
      && await count(`SELECT count(*)::int AS n FROM audit.audit_log WHERE new_data::text ILIKE '%temporaryPassword%'`) === 0);
    const creds = await P(`/api/migration/batches/${logins.body.batchId}/credentials`, {});
    ok('They are collected ONCE, as a printable list of usernames and one-time passwords',
      creds.body?.available === true && creds.body.items.length === 2
      && creds.body.items.every((i) => i.username && i.temporaryPassword && i.displayName),
      creds.body?.items?.map((i) => i.username).join(', '));
    const credsAgain = await P(`/api/migration/batches/${logins.body.batchId}/credentials`, {});
    ok('...and the read is the delete: they cannot be retrieved again from the migration ledger, or from tonight\'s backup',
      credsAgain.body?.available === false
      && await count(`SELECT count(*)::int AS n FROM imports.import_credential WHERE batch_id=$1`, [logins.body.batchId]) === 0);
    const issued = creds.body.items.find((i) => i.username === 'cutada').temporaryPassword;
    ok('The one-time password actually signs that account in — it is a real credential, not a decoration',
      (await P('/api/auth/login', { username: 'cutada', password: issued })).status === 201
      || (await P('/api/auth/login', { username: 'cutada', password: issued })).status === 200);
    const rerunLogins = await load('logins', [{ username: 'cutada', email: 'ada2@example.com', roleCode: 'rates_officer' }]);
    ok('Re-running the sign-in file updates the account and does NOT reissue a password — correcting one email must not sign 480 people out on a Monday',
      rerunLogins.body?.updated === 1 && rerunLogins.body?.created === 0
      && (await P('/api/auth/login', { username: 'cutada', password: issued })).status < 400,
      'password still valid after the re-run');

    // =====================================================================
    section('4. THE TRIAL BALANCE, and what it does to the sub-ledgers');
    // =====================================================================
    const unbalanced = await load('trialbalance', [
      { accountCode: '1100', debit: '5000' }, { accountCode: '3100', credit: '4000' }], true);
    ok('An unbalanced trial balance refuses to load AT ALL — half a posted trial balance is worse than none',
      unbalanced.status === 400 && /does not balance/i.test(unbalanced.body?.message || ''),
      (unbalanced.body?.message || '').slice(0, 110));
    ok('...and the refusal states both totals and the difference, so the offending line can be found',
      /5000\.00/.test(unbalanced.body?.message || '') && /4000\.00/.test(unbalanced.body?.message || '')
      && /1000\.00/.test(unbalanced.body?.message || ''));
    ok('Nothing was posted by the refused file',
      await count(`SELECT count(*)::int AS n FROM property.gl_journal WHERE source='migration-opening-tb'`) === 0);

    const ratesBefore = Number((await one(
      `SELECT COALESCE(SUM(balance),0) AS v FROM property.rate_assessment WHERE is_active`)).v);
    const tb = await load('trialbalance', [
      { accountCode: '1100', debit: '250000', narration: 'Cash at bank' },
      { accountCode: '1200', debit: String(ratesBefore.toFixed(2)), narration: 'Rate debtors' },
      { accountCode: '3100', credit: String((250000 + ratesBefore).toFixed(2)), narration: 'Accumulated surplus' }]);
    ok('A balanced trial balance posts as ONE journal dated go-live', !!tb.body?.postedJournal,
      tb.body?.reconciliation?.note?.slice(0, 120));
    ok('It carries the accounts the sub-ledger loads could never reach — cash at bank among them',
      Number((await one(`SELECT COALESCE(SUM(e.debit-e.credit),0) AS v FROM property.gl_entry e
                           JOIN property.gl_account a ON a.id=e.account_id WHERE a.code='1100'`)).v) >= 250000);
    const secondTb = await load('trialbalance', [{ accountCode: '1100', debit: '1' }, { accountCode: '3100', credit: '1' }], true);
    ok('A SECOND opening trial balance is refused, and names the journal already posted — a ledger is reversed, never re-posted',
      secondTb.status === 400 && /already been posted/i.test(secondTb.body?.message || ''),
      (secondTb.body?.message || '').slice(0, 110));

    const afterTb = await load('assessments', [
      { assessmentNumber: 'LEGACY-88003', propertyNumber: 'CUT-P0004', ratingCategory: 'RESIDENTIAL', openingBalance: '99.00' }]);
    ok('With a trial balance loaded, a sub-ledger load posts NOTHING to the ledger — posting again would double the balance',
      afterTb.body?.postedJournal === null && afterTb.body?.reconciliation?.authoritative === 'trial-balance',
      afterTb.body?.reconciliation?.note?.slice(0, 100));
    ok('...and instead reports the variance between the sub-ledger it loaded and the council\'s own control balance, so the question is asked before go-live rather than by an auditor after it',
      typeof afterTb.body?.reconciliation?.variance === 'number'
      && typeof afterTb.body?.reconciliation?.controlBalance === 'number'
      && typeof afterTb.body?.reconciliation?.subledger === 'number'
      && Math.abs(afterTb.body.reconciliation.variance
                  - (afterTb.body.reconciliation.subledger - afterTb.body.reconciliation.controlBalance)) < 0.01,
      `sub-ledger ${afterTb.body?.reconciliation?.subledger}, control ${afterTb.body?.reconciliation?.controlBalance}, variance ${afterTb.body?.reconciliation?.variance}`);

    // =====================================================================
    section('5. RE-RUNNING EVERY FILE — the same row count, not double');
    // =====================================================================
    const before = {
      suburb: await count(`SELECT count(*)::int AS n FROM property.suburb`),
      street: await count(`SELECT count(*)::int AS n FROM property.street`),
      property: await count(`SELECT count(*)::int AS n FROM property.property`),
      customer: await count(`SELECT count(*)::int AS n FROM property.customer`),
      role: await count(`SELECT count(*)::int AS n FROM property.property_role`),
      assessment: await count(`SELECT count(*)::int AS n FROM property.rate_assessment`),
      arrears: await count(`SELECT count(*)::int AS n FROM property.assessment_arrears`),
      orgUnit: await count(`SELECT count(*)::int AS n FROM property.org_unit`),
      position: await count(`SELECT count(*)::int AS n FROM property."position"`),
      employee: await count(`SELECT count(*)::int AS n FROM property.employee`),
      valuation: await count(`SELECT count(*)::int AS n FROM property.valuation`),
    };
    chain.suburbs = await runBatch('suburbs', csv(['Suburb Name', 'Post Code', 'State'], [['Cutover', '2489', 'NSW']]));
    await runBatch('streets', csv(['Street Name', 'Street Type', 'Suburb', 'Post Code'],
      [['Migration', 'Street', 'Cutover', '2489'], ['Ledger', 'Avenue', 'Cutover', '2489']]));
    await runBatch('property', '﻿' + csv(propHeader, propRows));
    await runBatch('customer', csv(['Customer Number', 'Full Name', 'Email'],
      Array.from({ length: 6 }, (_, i) => [`CUT-C${i + 1}`, `Owner ${i + 1}`, `owner${i + 1}@example.com`])));
    await runBatch('ownership', csv(
      ['Property Number', 'Customer Number', 'Role', 'Ownership Share', 'Primary Owner'],
      [['CUT-P0001', 'CUT-C1', 'owner', '1/2', 'Y'], ['CUT-P0001', 'CUT-C2', 'owner', '50', ''],
       ['CUT-P0002', 'CUT-C3', 'owner', '0.25', 'Y'], ['CUT-P0003', 'CUT-C4', 'owner', '', 'Y'],
       ['CUT-P0003', 'CUT-C5', 'occupier', '', '']]));
    await runBatch('valuations', csv(
      ['Property Number', 'Valuation Number', 'Base Date', 'Land Value'],
      [['CUT-P0001', 'VG-1001', '01/07/2022', '380000'],
       ['CUT-P0001', 'VG-1001', '01/07/2025', '450000'],
       ['CUT-P0002', 'VG-1002', '01/07/2025', '900000']]));
    await runBatch('assessments', csv(
      ['Assessment Number', 'Property Number', 'Ratepayer Customer Number', 'Rating Category', 'Rateable Value', 'Opening Balance'],
      [['LEGACY-88001', 'CUT-P0001', 'CUT-C1', 'RESIDENTIAL', '450000', '1200.00'],
       ['LEGACY-88002', 'CUT-P0002', 'CUT-C3', 'BUSINESS', '900000', '3400.00']]));
    await runBatch('arrears', csv(['Assessment Number', 'Origin Financial Year', 'Amount'],
      [['LEGACY-88001', priorYear, '500.00'], ['LEGACY-88001', currentYear, '700.00'],
       ['LEGACY-88002', currentYear, '3400.00']]));
    await runBatch('org_unit', csv(['Org Unit Code', 'Name', 'Kind', 'Parent Org Unit Code'],
      [['CUT-EXEC', 'Executive', 'executive', ''], ['CUT-FIN', 'Finance', 'branch', 'CUT-EXEC'],
       ['CUT-ORPH', 'Depot', 'branch', 'CUT-NOWHERE']]));
    await runBatch('position', csv(
      ['Position Number', 'Position Title', 'Org Unit Code', 'Reports To (Position Number)', 'Manages the Org Unit', 'Purchase Limit', 'Approves Leave'],
      [['CUT-POS1', 'General Manager', 'CUT-EXEC', '', 'Y', '500000', 'Y'],
       ['CUT-POS2', 'Manager Finance', 'CUT-FIN', 'CUT-POS1', 'Y', '50000', 'Y'],
       ['CUT-POS3', 'Rates Officer', 'CUT-FIN', 'CUT-POS2', '', '0', '']]));
    await runBatch('employee', csv(['Employee Number', 'First Name', 'Last Name', 'Work Email', 'Position Number'],
      [['CUT-E1', 'Ada', 'Manager', 'ada@example.com', 'CUT-POS1'], ['CUT-E2', 'Ben', 'Unplaced', 'ben@example.com', '']]));

    const after = {
      suburb: await count(`SELECT count(*)::int AS n FROM property.suburb`),
      street: await count(`SELECT count(*)::int AS n FROM property.street`),
      property: await count(`SELECT count(*)::int AS n FROM property.property`),
      customer: await count(`SELECT count(*)::int AS n FROM property.customer`),
      role: await count(`SELECT count(*)::int AS n FROM property.property_role`),
      assessment: await count(`SELECT count(*)::int AS n FROM property.rate_assessment`),
      arrears: await count(`SELECT count(*)::int AS n FROM property.assessment_arrears`),
      orgUnit: await count(`SELECT count(*)::int AS n FROM property.org_unit`),
      position: await count(`SELECT count(*)::int AS n FROM property."position"`),
      employee: await count(`SELECT count(*)::int AS n FROM property.employee`),
      valuation: await count(`SELECT count(*)::int AS n FROM property.valuation`),
    };
    const grew = Object.keys(before).filter((k) => after[k] !== before[k]);
    ok('Loading every one of those files a SECOND time leaves the register the same size — the fix for "fix twelve rows, get eighty thousand duplicates"',
      grew.length === 0, grew.map((k) => `${k}: ${before[k]} → ${after[k]}`).join(', '));
    ok('A re-run does not move a balance either — an opening balance is set once, and changing it afterwards is an adjusting journal, not an import',
      Math.abs(Number((await one(`SELECT balance AS v FROM property.rate_assessment WHERE assessment_number='LEGACY-88001'`)).v) - 1200) < 0.01);

    // =====================================================================
    section('6. A DRY RUN WRITES NOTHING, and promises what the commit does');
    // =====================================================================
    const dryRows = [
      { propertyNumber: 'DRY-1', formattedAddress: '1 Dry Street', zoning: zones[0] },
      { propertyNumber: 'DRY-2', formattedAddress: '', streetName: 'No Such Street' },   // bad: unknown street
      { propertyNumber: 'DRY-3', formattedAddress: '3 Dry Street', zoning: 'NOT-A-ZONE' }, // bad: unknown zone
      { propertyNumber: 'DRY-4' },                                                        // bad: no address at all
    ];
    const propsBefore = await count(`SELECT count(*)::int AS n FROM property.property`);
    const dry = await load('property', dryRows, true);
    ok('A dry run writes nothing at all', await count(`SELECT count(*)::int AS n FROM property.property`) === propsBefore);
    ok('A dry run still records every row\'s verdict, so an operator can come back to the bad rows tomorrow',
      await count(`SELECT count(*)::int AS n FROM imports.import_row WHERE batch_id=$1`, [dry.body.batchId]) === 4);
    const wet = await load('property', dryRows, false);
    const dryErrors = (dry.body.errors || []).map((e) => `${e.row}:${e.message}`);
    const wetErrors = (wet.body.errors || []).map((e) => `${e.row}:${e.message}`);
    ok('The dry run reports EXACTLY the per-row errors the commit does — a preview that promised something else would be worse than no preview',
      dryErrors.length === 3 && JSON.stringify(dryErrors) === JSON.stringify(wetErrors),
      dryErrors.join(' | ').slice(0, 160));
    ok('The dry run\'s "will insert" is what the commit inserts',
      dry.body.willInsert === wet.body.created && wet.body.created === 1,
      `preview ${dry.body.willInsert}, commit ${wet.body.created}`);
    ok('One bad row never kills the load — the good row is in',
      await count(`SELECT count(*)::int AS n FROM property.property WHERE property_number='DRY-1'`) === 1);

    // `partially_completed` is what a real council extract actually produces,
    // and anything polling for the end of a load must treat it as terminal. A
    // poller that waits for 'completed' alone waits for ever.
    const mixed = await runBatch('customer', csv(['Customer Number', 'Full Name'],
      [['MIX-C1', 'Good Row'], ['MIX-C2', '']]));
    ok('A file with one bad row finishes as partially_completed — which is TERMINAL, and is the normal outcome of a real extract',
      mixed.status === 'partially_completed' && mixed.finished === true && mixed.running === false
      && mixed.inserted === 1 && mixed.failed === 1,
      `${mixed.status}: ${mixed.inserted} in, ${mixed.failed} failed`);
    ok('...and the server publishes the terminal-status vocabulary on every progress response, so nobody has to keep a copy of it',
      Array.isArray(mixed.terminalStatuses)
      && ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'].every((x) => mixed.terminalStatuses.includes(x)),
      (mixed.terminalStatuses || []).join(', '));
    ok('The good row loaded and the bad one is recorded with its reason, still readable after the request that produced it',
      await count(`SELECT count(*)::int AS n FROM property.customer WHERE customer_number='MIX-C1'`) === 1
      && (await G(`/api/migration/batches/${mixed.id}/rows?status=error`)).body.length === 1);

    // =====================================================================
    section('7. REVERT — exactly what that batch created, and nothing else');
    // =====================================================================
    const revertable = await runBatch('customer', csv(['Customer Number', 'Full Name'],
      [['REV-C1', 'Revert One'], ['REV-C2', 'Revert Two']]));
    ok('A batch to revert loaded first', revertable.status === 'completed');
    const custBeforeRevert = await count(`SELECT count(*)::int AS n FROM property.customer`);
    const reverted = await P(`/api/migration/batches/${revertable.id}/revert`, {});
    ok('Revert removes exactly the two records that batch created — not one more, not one fewer',
      reverted.status < 400 && reverted.body?.deleted === 2
      && await count(`SELECT count(*)::int AS n FROM property.customer`) === custBeforeRevert - 2,
      reverted.body?.deleted !== undefined ? `deleted ${reverted.body.deleted}` : (reverted.body?.message || '').slice(0, 100));
    ok('...and the rows it created are gone',
      await count(`SELECT count(*)::int AS n FROM property.customer WHERE customer_number LIKE 'REV-C%'`) === 0);
    ok('Reverting the same batch twice is refused rather than silently doing nothing',
      (await P(`/api/migration/batches/${revertable.id}/revert`, {})).status >= 400);

    // A sign-in load records the employee link it made, so undoing it puts the
    // employee back rather than leaving them pointing at an account that has
    // been deleted — there is no foreign key behind employee.app_user_id to
    // catch that, so the loader has to.
    await load('employee', [{ employeeNumber: 'CUT-E9', firstName: 'Cal', lastName: 'Linked' }]);
    const linkBatch = await load('logins',
      [{ username: 'cutcal', email: 'cal@example.com', roleCode: 'read_only', employeeNumber: 'CUT-E9' }]);
    const linkedBefore = await count(
      `SELECT count(*)::int AS n FROM property.employee WHERE employee_number='CUT-E9' AND app_user_id IS NOT NULL`);
    const revertLogins = await P(`/api/migration/batches/${linkBatch.body.batchId}/revert`, {});
    ok('Reverting a staff sign-in load puts the employee back rather than leaving them pointing at an account that no longer exists',
      linkedBefore === 1 && revertLogins.status < 400
      && await count(`SELECT count(*)::int AS n FROM platform.app_user WHERE username='cutcal'`) === 0
      && await count(`SELECT count(*)::int AS n FROM property.employee e
                        WHERE e.app_user_id IS NOT NULL
                          AND NOT EXISTS (SELECT 1 FROM platform.app_user u WHERE u.id = e.app_user_id)`) === 0,
      (revertLogins.body?.message || `deleted ${revertLogins.body?.deleted}, restored ${revertLogins.body?.restored}`).slice(0, 120));

    // Now one that something depends on.
    const depended = await runBatch('customer', csv(['Customer Number', 'Full Name'], [['DEP-C1', 'Depended On']]));
    await load('ownership', [{ propertyNumber: 'CUT-P0005', customerNumber: 'DEP-C1', role: 'owner' }]);
    const refused = await P(`/api/migration/batches/${depended.id}/revert`, {});
    ok('Revert REFUSES when something created since depends on what the batch loaded — undoing it would destroy work nobody asked to lose',
      refused.status >= 400 && /depends on it/i.test(refused.body?.message || ''),
      (refused.body?.message || '').slice(0, 140));
    ok('...and the refused revert changed nothing',
      await count(`SELECT count(*)::int AS n FROM property.customer WHERE customer_number='DEP-C1'`) === 1);
    ok('A load that posted an opening journal refuses revert and says to reverse the journal instead — a ledger is not editable',
      /reversing journal|reverse/i.test(
        (await P(`/api/migration/batches/${tb.body.batchId}/revert`, {})).body?.message || ''));

    // =====================================================================
    section('8. THE READINESS CHECKLIST');
    // =====================================================================
    /* THE FASTEST OF THREE, NOT ONE READING.
     *
     * This asserts a property of the ENDPOINT — that opening the checklist is
     * cheap enough to do repeatedly while a cutover officer works through it —
     * and a single wall-clock reading does not measure that. It measures the
     * endpoint plus whatever else the machine was doing in that instant. Run on
     * its own this call is 100 to 400 ms against a 3,000 ms bound, seven times
     * the headroom; in a full gate run it has been seen at 3,146 ms, failing
     * while the product was doing exactly what it does when it passes.
     *
     * Raising the bound would be the wrong repair twice over: it would make the
     * check pass by asserting less, and it would move it closer to the four and
     * five second regression it exists to catch, until the two could no longer be
     * told apart. Taking the FASTEST of three readings measures the floor rather
     * than the ambient load, which is what the claim is actually about. A real
     * regression slows every reading and is still caught; a busy machine slows
     * some of them and is not. All three timings are reported either way, so a
     * wide spread stays visible rather than being silently discarded. */
    const readings = [];
    let readiness = null;
    for (let i = 0; i < 3; i++) {
      const t0 = Date.now();
      readiness = (await G('/api/migration/readiness')).body;
      readings.push(Date.now() - t0);
    }
    const readinessMs = Math.min(...readings);
    const allItems = (readiness.groups || []).flatMap((g) => g.items);
    ok('The checklist answers with groups of items in the shape the wizard is built against',
      Array.isArray(readiness.groups) && readiness.groups.length >= 6
      && allItems.every((i) => i.key && i.label && ['ok', 'warn', 'fail', 'skip'].includes(i.state) && typeof i.detail === 'string'),
      `${readiness.groups?.length} groups, ${allItems.length} items`);
    ok('Every detail is a sentence an operator can act on, not a count',
      allItems.every((i) => i.detail.length > 30 && / /.test(i.detail)));
    ok('It is fast enough to be opened repeatedly while things are being fixed',
      readinessMs < 3000, `${readinessMs} ms, fastest of ${readings.join(' / ')}`);
    const has = (k) => allItems.find((i) => i.key === k);
    ok('It catches the council still being called Demo Regional Council', has('identity.name')?.state === 'fail');
    ok('It catches no financial year covering today', !!has('calendar.year'));
    ok('It catches the shipped administrator still enabled with the password printed in the README',
      has('security.defaultAdmin')?.state === 'fail');
    ok('It catches @council.example routing addresses that silently deliver nowhere',
      has('security.placeholderEmail')?.state === 'fail');
    ok('It checks every number generator against the highest number already in its register',
      allItems.filter((i) => i.key.startsWith('numbering.')).length >= 8);
    ok('After the loads above, no generator is at or below a number already in use',
      allItems.filter((i) => i.key.startsWith('numbering.') && i.state === 'fail').length === 0,
      allItems.filter((i) => i.key.startsWith('numbering.') && i.state === 'fail').map((i) => i.key).join(', '));
    ok('It reports properties with no street and properties with no current owner',
      !!has('property.noStreet') && !!has('property.noOwner'));
    ok('It reports assessments with no ratepayer', !!has('property.noRatepayer'));
    ok('It reports a reporting-line cycle, employees with no position and org units with no manager',
      !!has('org.cycle') && !!has('org.unplaced') && !!has('org.unmanaged'));
    ok('With the org chart loaded above, no position is in a reporting-line cycle', has('org.cycle')?.state === 'ok');
    ok('It reports whether fees are adopted, rating structure is set and public holidays exist for this year',
      !!has('calendar.fees') && !!has('calendar.rateConfig') && !!has('calendar.holidays'));
    ok('It compares the opening trial balance against every sub-ledger control balance',
      !!has('ledger.trialBalance') && !!has('ledger.rates') && !!has('ledger.ap') && !!has('ledger.assets'));
    ok('Having loaded a trial balance above, the checklist reports it as posted', has('ledger.trialBalance')?.state === 'ok');
    ok('A module that is empty reports skip, never fail — painting an unstarted area red teaches people to ignore red',
      allItems.filter((i) => i.state === 'skip').every((i) => /nothing|no |not (present|in use|on this)|empty/i.test(i.detail)));
    {
      const enc = has('security.encryptionAtRest');
      ok('It reports encryption at rest layer by layer, and fails while the database disk is not recorded as encrypted (WP18.03)',
        enc?.state === 'fail' && /LGERP_DISK_ENCRYPTION/.test(enc.detail) && /Documents:/.test(enc.detail) && /Backups:/.test(enc.detail) && /Test and training copies/.test(enc.detail), enc && `${enc.state}: ${enc.detail.slice(0, 160)}`);
    }
    ok('Every failing and warning item names the screen that fixes it',
      allItems.filter((i) => ['fail', 'warn'].includes(i.state)).every((i) => !!i.fixHref),
      allItems.filter((i) => ['fail', 'warn'].includes(i.state) && !i.fixHref).map((i) => i.key).join(', '));

    // =====================================================================
    section('8b. THE COUNCIL\'S OWN IDENTITY — the checklist\'s loudest failure, fixed');
    // "This council is still called Demo Regional Council. That name is printed
    // on every rate notice, certificate, invoice, letter and receipt this system
    // produces." It was true, it was the first item on the page, and there was
    // NO WAY TO FIX IT: name and code were returned by the config API and
    // written by nothing at all. The checklist therefore showed no "Fix this"
    // button, correctly — a dead button is worse than none.
    // =====================================================================
    ok('The checklist points the council-name failure at a screen that exists',
      has('identity.name')?.fixHref === '#/admin/council-identity', has('identity.name')?.fixHref);

    const beforeIdentity = (await G('/api/config/council-identity')).body;
    ok('The council identity can be read, and carries what the documents actually print',
      beforeIdentity?.identity?.name === 'Demo Regional Council'
      && ['abn', 'correspondence', 'phone', 'website', 'bpayBillerCode'].every((k) => k in beforeIdentity.identity),
      Object.keys(beforeIdentity?.identity || {}).join(', '));

    const NEW_NAME = 'Cutover Shire Council';
    const named = await api('PATCH', '/api/config/council-identity', {
      name: NEW_NAME, abn: '53 004 085 616', phone: '02 6770 3600',
      website: 'cutover.nsw.gov.au', email: 'council@cutover.nsw.gov.au',
      correspondence: ['PO Box 75', 'CUTOVER NSW 2489'],
    });
    ok('The council can set its own name', named.status < 400 && named.body?.identity?.name === NEW_NAME,
      named.body?.message || named.body?.identity?.name);
    ok('...and it persists — the next read, and the database, both say so',
      (await G('/api/config/council-identity')).body?.identity?.name === NEW_NAME
      && (await one(`SELECT name FROM platform.council`)).name === NEW_NAME);
    ok('...and the contact block lands where the rates notice actually reads it',
      (await one(`SELECT settings#>>'{rates,notice,abn}' AS abn, settings#>>'{rates,notice,phone}' AS phone FROM platform.council`)).abn === '53 004 085 616');

    const afterItems = ((await G('/api/migration/readiness')).body.groups || []).flatMap((g) => g.items);
    ok('The checklist item flips from "will not work" to "in order"',
      afterItems.find((i) => i.key === 'identity.name')?.state === 'ok',
      afterItems.find((i) => i.key === 'identity.name')?.detail?.slice(0, 90));

    const renameAudit = await one(
      `SELECT count(*)::int AS n FROM audit.audit_log
        WHERE entity_schema='platform' AND entity_table IN ('council','council_identity')
          AND new_data->>'name' = $1`, [NEW_NAME]);
    ok('A change to the council\'s legal identity is audited', Number(renameAudit.n) >= 1, `${renameAudit.n} audit row(s)`);
    const auditRedacted = await one(
      `SELECT count(*)::int AS n FROM audit.audit_log
        WHERE entity_schema='platform' AND entity_table='council'
          AND (new_data->>'settings') IS DISTINCT FROM '[redacted]'`);
    ok('...and the audit row does NOT copy the settings blob, which holds the sealed mail password and the maps key',
      Number(auditRedacted.n) === 0, `${auditRedacted.n} row(s) carry the blob`);

    const rejected = await api('PATCH', '/api/config/council-identity', { name: '' });
    ok('An empty council name is refused with a sentence, not a constraint name',
      rejected.status >= 400 && /printed on every rate notice/i.test(rejected.body?.message || ''),
      (rejected.body?.message || '').slice(0, 80));

    // The code is the tenant key, not a label. This database is full of a
    // council's data, so it must NOT be re-keyable here: the code is inside the
    // authentication tag on every stored secret, so a half-done re-key leaves
    // values nothing can ever decrypt.
    const codeStatus = (await G('/api/config/council-code')).body;
    ok('The tenant key refuses to be changed once the council holds data, and says what it is bound to',
      codeStatus?.settable === false && codeStatus.blockers.length > 0
      && codeStatus.boundTo.some((b) => /second-factor|secret/i.test(b)),
      (codeStatus?.blockers || []).join(' ').slice(0, 120));
    const rekey = await api('PATCH', '/api/config/council-code', { code: 'CUTOVER', confirm: 'DEMO' });
    ok('...and an attempt to re-key it is refused rather than half-done',
      rekey.status >= 400 && (await one(`SELECT code::text AS code FROM platform.council`)).code === 'DEMO',
      (rekey.body?.message || '').slice(0, 120));

    // =====================================================================
    section('8c. THE RECORDS CHECKS — described, and not yet sentenced');
    /* -----------------------------------------------------------------------
     * THE CHECKLIST'S BLIND SPOT, AND WHY IT MATTERED.
     *
     * Every dataset above could load, every balance could tie, every item on the
     * checklist could go green, and the council could still be unable to destroy
     * a single record lawfully — because `disposal.type_sentence` ships EMPTY on
     * purpose (LGERP must not choose a council's filing for them), so on day one
     * NOTHING IS MAPPED and every document is DESCRIBED AND NOT SENTENCED. The
     * whole disposal half of the product is decoration until the mapping is
     * done, and the page whose entire job is "did we forget anything?" did not
     * mention it.
     *
     * These checks are the ways to believe the recordkeeping is set up when it
     * is not, and each one is invisible without being counted. They are
     * contributed by the disposal module through the readiness service's public
     * seam — the same seam the four disposal DATASETS come through — so the
     * migration module still knows nothing about disposal, and the counts come
     * from the mappable set itself rather than from a list written down twice.
     * --------------------------------------------------------------------- */
    const recItems = async () => {
      const g = ((await G('/api/migration/readiness')).body.groups || []).find((x) => x.key === 'records');
      const m = new Map((g?.items || []).map((i) => [i.key, i]));
      return { group: g, item: (k) => m.get(k) || null, all: g?.items || [] };
    };
    const rec0 = await recItems();
    ok('The checklist has a recordkeeping group, in the same shape as every other group',
      !!rec0.group && rec0.all.length >= 5
      && rec0.all.every((i) => i.key.startsWith('records.') && i.detail.length > 30
        && ['ok', 'warn', 'fail', 'skip'].includes(i.state)),
      `${rec0.all.length} items: ${rec0.all.map((i) => i.key.replace('records.', '')).join(', ')}`);
    ok('…and it is LAST, after the money and the org chart — mapping is only meaningful once the rest is in',
      ((await G('/api/migration/readiness')).body.groups || []).slice(-1)[0]?.key === 'records');
    ok('…and every records item that is not "in order" names the screen that fixes it',
      rec0.all.filter((i) => ['fail', 'warn'].includes(i.state)).every((i) => !!i.fixHref),
      rec0.all.filter((i) => ['fail', 'warn'].includes(i.state)).map((i) => `${i.key}→${i.fixHref}`).join(' '));

    /* 1. THE AUTHORITIES. Ten ship loaded, so this is green on a fresh install —
     *    and it must go red the moment an authority cannot authorise anything,
     *    because a class list with holes in it reads exactly like a loaded one. */
    ok('The authorities check is in order on a fresh install — the ten published authorities ship with their classes',
      rec0.item('records.authorities')?.state === 'ok',
      rec0.item('records.authorities')?.detail?.slice(0, 100));
    const halfLoaded = await P('/api/disposal/authorities', {
      number: 'FA999', title: 'Cutover test authority whose classes are not loaded', kind: 'council', status: 'in_force',
    });
    const recBlocked = await recItems();
    ok('AN AUTHORITY THAT IS NOT FULLY LOADED IS REPORTED AS BLOCKING A DISPOSAL',
      recBlocked.item('records.authorities')?.state === 'fail'
      && /FA999/.test(recBlocked.item('records.authorities')?.detail || ''),
      recBlocked.item('records.authorities')?.detail?.slice(0, 140));
    await api('DELETE', `/api/disposal/authorities/${halfLoaded.body.id}`);
    ok('…and the check clears when it is fixed — nothing is remembered that is no longer true',
      (await recItems()).item('records.authorities')?.state === 'ok');

    /* 2. A FILING PLACE THAT NAMES A CLASS THAT IS NOT THERE sentences nothing,
     *    and looks exactly like finished work. */
    ok('The checklist reports whether every classification has a retention schedule behind it',
      ['ok', 'warn', 'skip'].includes(rec0.item('records.classifications')?.state),
      rec0.item('records.classifications')?.detail?.slice(0, 110));

    /* 3 and 4. THE UNMAPPED WORK — which must FALL as the work is done, or it is
     *    a number nobody finishes. */
    const cut = (await G('/api/disposal/mapping/cutover')).body;
    ok('The unmapped record types the checklist reports are the same ones the wizard\'s Records step lists',
      rec0.item('records.types')?.state === 'fail'
      && Number(rec0.item('records.types')?.count) === Number(cut.totals.unmapped),
      `${rec0.item('records.types')?.count} on the checklist, ${cut.totals.unmapped} on the step`);
    ok('…and the registers with no record type of their own are counted separately, because one decision covers each',
      rec0.item('records.registers')?.state === 'fail' && Number(rec0.item('records.registers')?.count) > 0,
      rec0.item('records.registers')?.detail?.slice(0, 120));

    // A published classification with a real schedule behind it. Looked up
    // rather than hard-coded to a uuid: these are the entries a real council
    // picks from, and no fixture is invented here.
    const anyClass = await one(
      `SELECT cl.id, cl.number FROM disposal.classification cl
        JOIN disposal.class c ON c.id = cl.class_id
       WHERE cl.is_active AND c.is_active AND NOT c.is_heading ORDER BY cl.number LIMIT 1`);
    const aType = cut.work.find((w) => w.unmapped && w.kind === 'type');
    const aRegister = cut.work.find((w) => w.unmapped && w.kind === 'register');
    const mappedType = await P('/api/disposal/mapping', {
      entityCode: aType.entityCode, typeKeys: [aType.typeKey], classificationId: anyClass.id,
    });
    const mappedReg = await P('/api/disposal/mapping', {
      entityCode: aRegister.entityCode, typeKeys: [null], classificationId: anyClass.id,
    });
    ok('One record type and one register can be mapped from the step, through the one mapping API',
      mappedType.body?.applied === true && mappedReg.body?.applied === true,
      `${aType.typeLabel}; ${aRegister.typeLabel}`);
    const recAfter = await recItems();
    ok('THE CHECKLIST\'S UNMAPPED COUNTS FALL AS THE WORK IS DONE — by exactly one each',
      Number(recAfter.item('records.types')?.count) === Number(rec0.item('records.types')?.count) - 1
      && Number(recAfter.item('records.registers')?.count) === Number(rec0.item('records.registers')?.count) - 1,
      `${rec0.item('records.types')?.count}→${recAfter.item('records.types')?.count} types, `
      + `${rec0.item('records.registers')?.count}→${recAfter.item('records.registers')?.count} registers`);
    ok('…and the step agrees with it, because both read the same mapping rather than counting the same thing twice',
      Number((await G('/api/disposal/mapping/cutover')).body.totals.unmapped) === Number(recAfter.item('records.types')?.count));

    /* 5. THE DOCUMENTS THEMSELVES. Described and not sentenced is the end of the
     *    chain, and the state a council can sit in for years without noticing. */
    const sentenced = rec0.item('records.sentenced');
    ok('The checklist reports documents that are described but not sentenced, and says what that means',
      !!sentenced && /never|not sentenced|nothing to sentence/i.test(sentenced.detail),
      `${sentenced?.state} — ${sentenced?.detail?.slice(0, 110)}`);
    ok('…and reports skip rather than fail where no document has been described yet',
      sentenced?.state !== 'skip' || (await count(`SELECT count(*)::int AS n FROM platform.record_metadata`)) === 0);

    /* WHERE THE STEP SITS IN THE WIZARD. After every dataset, before the go-live
     * checklist — because a mapping is only meaningful once the authorities are
     * loaded, and sentencing only matters once the documents exist. Asserted
     * over the source, which proves the wiring rather than the pixels. */
    /* Comments out, through the ONE shared lexer (db/stripcomments.js). Both
       checks below are positive `.test`s over one screen, and MigrationWizard.tsx
       explains its own step ordering at length in prose that quotes the
       expressions being looked for — so read raw they are satisfied by the
       explanation and would go on passing over a wizard that had lost the step
       entirely. */
    const wizardSrc = stripComments(fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'MigrationWizard.tsx'), 'utf8'));
    ok('…and the wizard this was measured on was really read',
      wizardSrc.length > 2000, `${wizardSrc.length} bytes of code`);
    ok('The wizard mounts the Records step after the datasets and before "Are we ready to go live?"',
      /<RecordsStep\b/.test(wizardSrc)
      && /idx === steps\.length/.test(wizardSrc) && /idx > steps\.length/.test(wizardSrc));
    ok('…and it is a step of its own in the rail, numbered after the last dataset',
      /onPick\(steps\.length\)/.test(wizardSrc) && /onPick\(steps\.length \+ 1\)/.test(wizardSrc));

    // =====================================================================
    section('8d. ONE DATASET\'S RETRIES CANNOT HIDE ANOTHER DATASET\'S LOADS');
    // =====================================================================
    /* THE DEFECT. GET /api/migration/batches was ORDER BY received_at DESC LIMIT
       100 across ALL NINETEEN datasets, and MigrationWizard.tsx does not merely
       display that list: it derives from it which datasets are LOADED, which loads
       are still RUNNING, and the per-dataset history table. `loaded` is what the
       step rail's dependency blocks are computed from, and the row counts from
       /migration/status only cover nine of the nineteen loaders.

       A hundred rows shared between nineteen datasets is about five each, and a
       real cutover does not distribute like that: an operator works one dataset at
       a time and previews it repeatedly while they fix the extract, so a morning
       spent on Suburbs pushed everything loaded last week off the end. The ten
       datasets with no count fallback then stopped reading as loaded and their
       dependents were drawn as "needs Properties first", which is a wizard telling
       an operator to load something they loaded a week ago.

       Asserted with rows written straight into the ledger rather than with 130 real
       uploads, because what is under test is the READ. */
    const starveBefore = (await G('/api/migration/batches')).body || [];
    const streetsBefore = starveBefore.filter((b) => String(b.entity) === 'streets').length;
    const streetsInDb = Number((await db.query(
      `SELECT count(*)::int AS n FROM imports.import_batch WHERE kind='dataset' AND target_entity='streets'`)).rows[0].n);
    ok('Streets shows in the wizard\'s list of loads before anything else is uploaded', streetsBefore > 0,
      `${streetsBefore} of ${streetsInDb} streets load(s), ${starveBefore.length} rows in total`);
    await db.query(
      `INSERT INTO imports.import_batch (kind, source_file_name, status, stage, target_entity, mode,
                                         row_count, rows_seen, applied_count, error_count, received_at, processed_at)
       SELECT 'dataset', 'suburbs-retry-' || g || '.csv', 'completed', 'done', 'suburbs', 'preview',
              10, 10, 10, 0, now() + (g || ' seconds')::interval, now() + (g || ' seconds')::interval
         FROM generate_series(1, 130) g`);
    const starveAfter = (await G('/api/migration/batches')).body || [];
    const streetsAfter = starveAfter.filter((b) => String(b.entity) === 'streets').length;
    /* Two conditions, because the first on its own is not enough: `streetsBefore`
       was itself read through this endpoint, so under a blunt shared cap it is
       ALREADY the starved figure and "unchanged" would pass while three loads of
       twenty-five were being shown. The floor of ten is a floor and not a copy of
       the server's per-dataset ceiling, which this file deliberately does not
       know. */
    ok('130 later Suburbs previews do NOT push the Streets loads out of the list',
      streetsAfter === streetsBefore && streetsAfter >= Math.min(streetsInDb, 10),
      `${streetsAfter} of ${streetsInDb} streets load(s) still listed (was ${streetsBefore}), out of ${starveAfter.length} rows`);
    ok('…and no dataset that was represented before has disappeared',
      [...new Set(starveBefore.map((b) => String(b.entity)))]
        .every((e) => starveAfter.some((b) => String(b.entity) === e)));
    /* The proof-of-load lateral. The newest COMMIT that applied rows and was not
       reverted is kept for every dataset whatever else has happened since, because
       for ten of the nineteen datasets that row is the only evidence the wizard has
       that the dataset was loaded at all. */
    for (const ent of ['streets', 'suburbs', 'property', 'customer']) {
      const committedInDb = Number((await db.query(
        `SELECT count(*)::int AS n FROM imports.import_batch
          WHERE kind='dataset' AND target_entity=$1 AND mode='commit' AND reverted_at IS NULL AND applied_count > 0`,
        [ent])).rows[0].n);
      if (!committedInDb) continue;
      ok(`…including ${ent}'s proof that it was committed, which the step rail reads as "loaded"`,
        starveAfter.some((b) => String(b.entity) === ent && b.mode === 'commit' && !b.revertedAt && Number(b.rowsApplied) > 0));
    }
    /* Asking for the one dataset by name gets its own history, deep, rather than
       its share of everybody else's. */
    const suburbsOnly = (await G('/api/migration/batches?entity=suburbs')).body || [];
    ok('Asking for one dataset by name returns that dataset\'s own history and nothing else',
      suburbsOnly.length > 100 && suburbsOnly.every((b) => String(b.entity) === 'suburbs'),
      `${suburbsOnly.length} suburbs load(s)`);
    /* Unbounded jsonb nobody reads has no business in a list the wizard re-reads
       every three seconds while a load is running. The wizard takes `summary` from
       the per-batch progress response instead. */
    ok('The list does not carry the jsonb load summary, which no caller reads from it',
      starveAfter.every((b) => b.summary === undefined));
    await db.query(`DELETE FROM imports.import_batch WHERE source_file_name LIKE 'suburbs-retry-%'`);

    // =====================================================================
    section(`9. SCALE — ${SCALE_ROWS.toLocaleString()} properties through the same chunked upload`);
    // =====================================================================
    const bigRows = [];
    for (let i = 1; i <= SCALE_ROWS; i++) {
      bigRows.push([`BIG-${String(i).padStart(7, '0')}`, '', '', String(i), i % 2 ? 'Migration' : 'Ledger', 'Cutover',
                    zones[i % zones.length], landClasses[i % landClasses.length], '', `VG${i}`, '', '', '']);
    }
    const bigCsv = csv(propHeader, bigRows);
    const scaleStart = Date.now();
    const big = await runBatch('property', bigCsv);
    const scaleMs = Date.now() - scaleStart;
    const rate = Math.round(SCALE_ROWS / (scaleMs / 1000));
    ok(`${SCALE_ROWS.toLocaleString()} properties (${(Buffer.byteLength(bigCsv) / 1024 / 1024).toFixed(1)} MB) loaded through upload → worker → poll`,
      big.status === 'completed' && big.inserted === SCALE_ROWS,
      `${(scaleMs / 1000).toFixed(1)}s — ${rate.toLocaleString()} rows/second`);
    ok('The whole file was one background job, so no HTTP request was ever held open for the duration',
      big.status === 'completed');
    ok('The property→assessment auto-create was suppressed — a council is about to load its OWN assessments, with their own numbers',
      await count(`SELECT count(*)::int AS n FROM property.rate_assessment ra JOIN property.property p ON p.id=ra.property_id
                    WHERE p.property_number LIKE 'BIG-%'`) === 0);
    ok('The derived address column was still composed — the fast path skips the audit trigger, never the ones that keep a register correct',
      !!(await one(`SELECT formatted_address AS v FROM property.property WHERE property_number='BIG-0000001'`)).v);

    const scaleRerunStart = Date.now();
    const bigAgain = await runBatch('property', bigCsv);
    const rerunMs = Date.now() - scaleRerunStart;
    ok(`Re-loading the same ${SCALE_ROWS.toLocaleString()}-row file matches every row instead of duplicating it`,
      bigAgain.status === 'completed' && bigAgain.updated === SCALE_ROWS && bigAgain.inserted === 0
      && await count(`SELECT count(*)::int AS n FROM property.property WHERE property_number LIKE 'BIG-%'`) === SCALE_ROWS,
      `${(rerunMs / 1000).toFixed(1)}s — ${bigAgain.inserted} inserted, ${bigAgain.updated} updated`);

    const readyStart = Date.now();
    await G('/api/migration/readiness');
    const readyBig = Date.now() - readyStart;
    ok(`The readiness checklist is still fast with ${SCALE_ROWS.toLocaleString()} properties in the register`,
      readyBig < 5000, `${readyBig} ms`);

    console.log(`\n  SCALE RESULT: ${SCALE_ROWS.toLocaleString()} properties in ${(scaleMs / 1000).toFixed(1)}s `
      + `(${rate.toLocaleString()} rows/second); the same file re-run in ${(rerunMs / 1000).toFixed(1)}s; `
      + `readiness over ${SCALE_ROWS.toLocaleString()} properties in ${readyBig} ms.`);

    /* =====================================================================
     * 10. THE SERVICE REQUEST CATALOGUE, WHICH THE WIZARD DID NOT LOAD
     *
     * "Set up your council" had two service-request steps, the HISTORY and the
     * NOTES, and neither loaded the configuration those requests hang off. The
     * history loader's own guidance told the operator, in prose, to go and key
     * the types, statuses and departments by hand in another part of the
     * application first. Prose is not a dependency: an operator who did not
     * read it ran the step and met five thousand unmatched type names.
     *
     * Six loaders now sit in front of it. This section loads a council's whole
     * catalogue through the same chunked upload a real cutover uses, and then
     * loads a request against it, which is the only way to prove the two
     * halves actually meet.
     * ================================================================== */
    section('10. THE SERVICE REQUEST CATALOGUE');

    const plan10 = (await G('/api/migration/plan')).body;
    const srSteps = ['sr_departments', 'sr_categories', 'sr_statuses', 'sr_action_groups', 'sr_types', 'sr_type_fields'];
    ok('All six service request configuration steps are in the plan',
      srSteps.every((k) => plan10.steps.some((s) => s.key === k)),
      srSteps.filter((k) => !plan10.steps.some((s) => s.key === k)).join(', ') || 'all six');
    const at = (k) => plan10.steps.findIndex((s) => s.key === k);
    ok('…and every one of them comes BEFORE the history, which is the whole point',
      srSteps.every((k) => at(k) < at('requests')),
      `types at ${at('sr_types')}, history at ${at('requests')}`);
    const histStep = plan10.steps.find((s) => s.key === 'requests');
    ok('…and the history now DECLARES the types and the statuses as dependencies, rather than asking for them in prose',
      (histStep.dependsOn || []).includes('sr_types') && (histStep.dependsOn || []).includes('sr_statuses'),
      JSON.stringify(histStep.dependsOn));
    ok('…and the questions depend on the types, and the action groups on the departments',
      (plan10.steps.find((s) => s.key === 'sr_type_fields').dependsOn || []).includes('sr_types')
      && (plan10.steps.find((s) => s.key === 'sr_action_groups').dependsOn || []).includes('sr_departments'));

    /* ---- THE REFUSAL: a status set nobody could ever close a request with --
       The gate lets the file through when the REGISTER already has a final
       status, because a council loading a second tranche should not be refused
       for one they loaded last week. This database is seeded, so the demo
       statuses are cleared for the length of this check and put back after it:
       what is being tested is a council's FIRST load, which is the only moment
       the refusal matters. */
    await db.query(`UPDATE property.sr_status SET is_final=false WHERE is_final`);
    const noFinal = await runBatch('sr_statuses', csv(
      ['Status Code', 'Status Name', 'Stage', 'Counts as Open', 'Final'],
      [['NEW', 'New', 'received', 'Y', ''], ['WIP', 'In Progress', 'actioned', 'Y', '']]));
    ok('A status file with nothing marked Final is REFUSED, rather than loaded into a register nobody could close a request in',
      noFinal.status === 'failed' || !!noFinal.failedToStart,
      `${noFinal.status || ''} ${String(noFinal.failedToStart || noFinal.error || '').slice(0, 180)}`);
    const refusalText = String(noFinal.failedToStart || noFinal.error || JSON.stringify(noFinal)).toLowerCase();
    ok('…and the refusal says what Final does and names the statuses to mark, rather than quoting a constraint',
      /final/.test(refusalText) && /clock|closed|close/.test(refusalText), refusalText.slice(0, 200));

    ok('…and nothing from the refused file was written, so a refusal really is a refusal',
      !(await db.query(`SELECT 1 FROM property.sr_status WHERE code='WIP'`)).rows[0]);

    const statuses = await runBatch('sr_statuses', csv(
      ['Status Code', 'Status Name', 'Stage', 'Counts as Open', 'Final', 'Sort Order'],
      [['NEW', 'New', 'received', 'Y', '', '10'],
       ['WIP', 'In Progress', 'actioned', 'Y', '', '20'],
       ['CLOSED', 'Closed', 'finalised', 'N', 'Y', '90']]));
    ok('A status file WITH a final status loads', statuses.status === 'completed',
      JSON.stringify({ st: statuses.status, seen: statuses.rowsseen ?? statuses.rowsSeen, applied: statuses.rowsapplied ?? statuses.rowsApplied, ins: statuses.inserted })
      + ' errs=' + JSON.stringify(((await G(`/api/migration/batches/${statuses.id || statuses.batchId}/rows?status=error`)).body || []).slice(0, 3)).slice(0, 300));
    /* Matched case-insensitively on purpose, and asserted that way: the demo
       data already carries a status coded `closed`, the file says `CLOSED`, and
       the loader is meant to recognise them as the same status and keep the
       council's own spelling rather than minting a second one. A council's
       twenty-year-old export is routinely in block capitals and that is the
       whole reason the match is case-insensitive. */
    const closed = (await db.query(`SELECT code, stage, is_open, is_final FROM property.sr_status WHERE lower(code)='closed'`)).rows[0];
    ok('…and the final status lands on the finalised stage and is not counted open, whatever the file said',
      closed?.stage === 'finalised' && closed?.is_final === true && closed?.is_open === false, JSON.stringify(closed));
    ok('…and a code that differs only in case is recognised as the SAME status rather than minting a second one',
      Number((await db.query(`SELECT count(*)::int AS n FROM property.sr_status WHERE lower(code)='closed'`)).rows[0].n) === 1);

    ok('A stage this product does not have is refused by name, with the four it does listed',
      (await runBatch('sr_statuses', csv(['Status Code', 'Status Name', 'Stage', 'Final'],
        [['ODD', 'Odd', 'somewhere-else', 'Y']]))).status !== 'completed');

    /* ---- The departments, categories and action groups ------------------- */
    const depts = await runBatch('sr_departments', csv(
      ['Department Code', 'Department Name', 'Kind', 'Parent Department Code'],
      [['DIR-INFRA', 'Infrastructure', 'division', ''],
       ['BR-WORKS', 'Works & Operations', 'department', 'DIR-INFRA'],
       ['BR-PARKS', 'Parks & Gardens', 'department', 'DIR-INFRA']]));
    ok('The service request departments load', depts.status === 'completed', JSON.stringify(depts.status));
    const parented = (await db.query(
      `SELECT count(*)::int AS n FROM property.sr_org_unit c JOIN property.sr_org_unit p ON p.id=c.parent_id
        WHERE p.code='DIR-INFRA'`)).rows[0].n;
    ok('…and a department that names its parent is joined to it, even where the parent appears earlier or later in the file',
      Number(parented) === 2, `${parented} of 2`);

    /* A SECTION ABOVE ITS OWN DIVISION. A council's export is sorted by name,
       not by hierarchy, so this is the ordinary case rather than a corner. */
    const outOfOrder = await runBatch('sr_departments', csv(
      ['Department Code', 'Department Name', 'Kind', 'Parent Department Code'],
      [['SEC-TREES', 'Tree Services', 'section', 'BR-LATER'],
       ['BR-LATER', 'Natural Resources', 'department', '']]));
    ok('A department listed ABOVE the parent it names still joins to it, because a council\'s export is sorted by name',
      outOfOrder.status === 'completed'
      && !!(await db.query(`SELECT 1 FROM property.sr_org_unit c JOIN property.sr_org_unit p ON p.id=c.parent_id WHERE c.code='SEC-TREES' AND p.code='BR-LATER'`)).rows[0]);

    const cats = await runBatch('sr_categories', csv(
      ['Category Code', 'Category Name', 'Sort Order'],
      [['ROADS', 'Roads and Footpaths', '10'], ['WASTE', 'Waste and Recycling', '20'], ['', 'Parks and Trees', '30']]));
    ok('The categories load', cats.status === 'completed', JSON.stringify(cats.status));
    ok('…and a category with no code gets one made from its name, rather than failing on a NOT NULL column',
      !!(await db.query(`SELECT 1 FROM property.sr_category WHERE code='PARKS_AND_TREES'`)).rows[0]);

    const groups = await runBatch('sr_action_groups', csv(
      ['Action Group Code', 'Action Group Name', 'Group Email', 'Department Code'],
      [['AG-ROADS', 'Roads Crew', 'roads@council.nsw.gov.au', 'BR-WORKS'],
       ['AG-PARKS', 'Parks Crew', 'parks@council.nsw.gov.au', 'BR-PARKS']]));
    ok('The action groups load and join to their departments', groups.status === 'completed'
      && Number((await db.query(
        `SELECT count(*)::int AS n FROM property.sr_action_group g JOIN property.sr_org_unit o ON o.id=g.org_unit_id`)).rows[0].n) >= 2,
      JSON.stringify(groups.status));
    ok('An action group naming a department that is not in the register is refused by name, with the codes we accept',
      (await runBatch('sr_action_groups', csv(['Action Group Code', 'Action Group Name', 'Department Code'],
        [['AG-NOWHERE', 'Nowhere', 'BR-DOES-NOT-EXIST']]))).status !== 'completed');

    /* ---- THE TYPES ------------------------------------------------------- */
    const types = await runBatch('sr_types', csv(
      ['Request Type Code', 'Request Type Name', 'Category Code', 'Description shown to residents', 'Search Synonyms',
       'Target Duration (business days)', 'Response Time (hours)', 'Department Code', 'Action Group Code',
       'Public (residents may lodge it)', 'Location', 'Possible Hazard'],
      [['POTHOLE', 'Pothole', 'ROADS', 'Report a pothole on a council road.', 'pothole, road hole', '10', '24', 'BR-WORKS', 'AG-ROADS', 'Y', 'required', 'Y'],
       ['BINREPL', 'Replacement Bin', 'WASTE', 'Ask for a damaged bin to be replaced.', 'bin, wheelie bin', '5', '48', 'BR-WORKS', 'AG-ROADS', 'Y', 'optional', ''],
       ['INTERNAL', 'Internal Works Request', 'ROADS', '', '', '20', '', 'BR-WORKS', '', '', 'none', '']]));
    ok('The request types load', types.status === 'completed', JSON.stringify(types.status));
    const pothole = (await db.query(
      `SELECT sla_minutes, response_minutes, is_public, location_mode, is_possible_hazard, synonyms,
              (SELECT code FROM property.sr_category c WHERE c.id=t.category_id) AS cat,
              (SELECT code FROM property.sr_action_group g WHERE g.id=t.action_group_id) AS grp
         FROM property.sr_request_type t WHERE code='POTHOLE'`)).rows[0];
    ok('…and a target duration given in DAYS is stored as minutes, so nobody multiplies by 1,440 in Excel',
      Number(pothole.sla_minutes) === 10 * 24 * 60, String(pothole.sla_minutes));
    ok('…and a response time given in HOURS likewise', Number(pothole.response_minutes) === 24 * 60, String(pothole.response_minutes));
    ok('…and the category and the action group are joined by code', pothole.cat === 'ROADS' && pothole.grp === 'AG-ROADS',
      `${pothole.cat} / ${pothole.grp}`);
    ok('…and the resident-facing flags land as given', pothole.is_public === true && pothole.location_mode === 'required' && pothole.is_possible_hazard === true,
      JSON.stringify([pothole.is_public, pothole.location_mode, pothole.is_possible_hazard]));
    ok('A type whose Public column is blank comes in PRIVATE, which is the safe default and the one a council must be told about',
      (await db.query(`SELECT is_public FROM property.sr_request_type WHERE code='INTERNAL'`)).rows[0]?.is_public === false);

    /* THE LOCATION MODE THIS PRODUCT HAS ALREADY BEEN BITTEN BY. Eight
       councillor types were once seeded `location_mode='address'`, which is not
       one of the three recognised values, so the form drew NO location field on
       exactly the types that need one. Migration 0186 exists to repair it. */
    const badMode = await runBatch('sr_types', csv(
      ['Request Type Code', 'Request Type Name', 'Location'], [['BADLOC', 'Bad Location', 'address']]));
    ok('A location mode that is not one of the three is REFUSED, rather than stored and silently drawing no location field at all',
      badMode.status !== 'completed', JSON.stringify(badMode.status));
    ok('…and nothing was written for it', !(await db.query(`SELECT 1 FROM property.sr_request_type WHERE code='BADLOC'`)).rows[0]);

    /* RE-LOADING A CORRECTED FILE must not clear what somebody set on the
       screen in the meantime. This is the rule the whole wizard is built on and
       it is worth proving on the dataset a council will correct most often. */
    await db.query(`UPDATE property.sr_request_type SET responsible_email='someone@council.nsw.gov.au' WHERE code='POTHOLE'`);
    const reloaded = await runBatch('sr_types', csv(
      ['Request Type Code', 'Request Type Name', 'Target Duration (business days)'], [['POTHOLE', 'Pothole', '7']]));
    const afterReload = (await db.query(`SELECT sla_minutes, responsible_email, category_id FROM property.sr_request_type WHERE code='POTHOLE'`)).rows[0];
    ok('A corrected file updates what it carries', reloaded.status === 'completed' && Number(afterReload.sla_minutes) === 7 * 24 * 60,
      String(afterReload.sla_minutes));
    ok('…and leaves alone what it does not, so a two-column correction does not wipe the department somebody assigned last week',
      afterReload.responsible_email === 'someone@council.nsw.gov.au' && !!afterReload.category_id);

    /* ---- THE QUESTIONS --------------------------------------------------- */
    const qs = await runBatch('sr_type_fields', csv(
      ['Request Type Code', 'Field Key', 'Question', 'Answer Type', 'Choices', 'Required', 'Asked in the resident app', 'Order'],
      [['BINREPL', 'bin_size', 'Which bin size?', 'select', '140L, 240L, 360L', 'Y', 'Y', '1'],
       ['BINREPL', 'What happened', 'What happened to it?', 'textarea', '', '', 'Y', '2']]));
    ok('The intake questions load', qs.status === 'completed', JSON.stringify(qs.status));
    ok('…and a field key with spaces and capitals is normalised to a stable key, because the answers are stored under it',
      !!(await db.query(`SELECT 1 FROM property.sr_type_field WHERE field_key='what_happened'`)).rows[0]);
    ok('A select with no choices is refused, because it draws a dropdown nobody can answer',
      (await runBatch('sr_type_fields', csv(['Request Type Code', 'Field Key', 'Question', 'Answer Type'],
        [['BINREPL', 'empty_pick', 'Pick one', 'select']]))).status !== 'completed');
    /* THE ONE THIS PRODUCT LEARNED THE HARD WAY, on a venue: a required field
       that is not shown publicly is never rendered and IS enforced on save, so
       every resident submission of that type fails unfixably. */
    const hidden = await runBatch('sr_type_fields', csv(
      ['Request Type Code', 'Field Key', 'Question', 'Required', 'Asked in the resident app'],
      [['BINREPL', 'staff_only', 'Internal reference', 'Y', 'N']]));
    ok('A question that is REQUIRED but not asked in the resident app is refused, because every resident submission of that type would fail on save with nothing on screen to fix',
      hidden.status !== 'completed', JSON.stringify(hidden.status));

    /* ---- AND THE TWO HALVES MEET ---------------------------------------- */
    const hist = await runBatch('requests', csv(
      ['Request Reference', 'Request Type', 'Status', 'Date Received', 'Description', 'Location'],
      [['LEG-1001', 'POTHOLE', 'CLOSED', '2024-03-14', 'Pothole outside the library', '1 Test Street']]));
    ok('A historic request loads against the catalogue that was just migrated, which is the whole point of the six steps',
      hist.status === 'completed',
      `${hist.status} errs=` + JSON.stringify(((await G(`/api/migration/batches/${hist.id || hist.batchId}/rows?status=error`)).body || []).slice(0, 3)).slice(0, 400));
    const lodged = (await db.query(
      `SELECT (SELECT code FROM property.sr_request_type t WHERE t.id=sr.type_id) AS type,
              (SELECT code FROM property.sr_status st WHERE st.id=sr.status_id) AS status
         FROM property.service_request sr WHERE reference_number='LEG-1001'`)).rows[0];
    ok('…and it is joined to the migrated type and the migrated status by their own codes',
      lodged?.type === 'POTHOLE' && String(lodged?.status || '').toLowerCase() === 'closed', JSON.stringify(lodged));

    /* ---- THE NUMBER AN OPERATOR WOULD OTHERWISE GO LOOKING FOR ----------- */
    const summary = (await G('/api/migration/plan')).body;
    const typesStep = summary.steps.find((s) => s.key === 'sr_types');
    ok('The types step is in the plan with a label a council would recognise',
      typesStep?.label === 'Service Request Types', typesStep?.label);

    /* ======================================================================
     * 11. THE FOUR THINGS A COUNCIL BROUGHT AND COULD NOT LOAD
     *
     * An audit of a clean install against the wizard turned up four registers
     * a council HAS, in bulk, and that no template could carry: the other
     * people on a customer's record, the direct debit mandates already running
     * against their rates accounts, and what the sundry-debtor and creditor
     * balances are actually made of.
     *
     * The assertions that matter here are the REFUSALS. A mandate loaded with
     * no amount, or with a whole bank account number in the column, or an
     * invoice loaded on top of an opening balance that already counted the same
     * money, are all rows that load cleanly and are wrong afterwards.
     * ==================================================================== */
    section('11. THE CONTACTS, THE MANDATES AND THE OPEN ITEMS');

    const plan11 = (await G('/api/migration/plan')).body;
    const extraSteps = ['customer_contacts', 'direct_debits', 'ar_invoices', 'ap_invoices'];
    ok('All four cutover steps are in the plan',
      extraSteps.every((k) => plan11.steps.some((s) => s.key === k)),
      extraSteps.filter((k) => !plan11.steps.some((s) => s.key === k)).join(', ') || 'all four');
    const stepAt = (k) => plan11.steps.findIndex((s) => s.key === k);
    ok('…and each one comes after what it depends on, so the rail cannot send a council at them first',
      stepAt('customer_contacts') > stepAt('customer')
      && stepAt('direct_debits') > stepAt('assessments')
      && stepAt('ar_invoices') > stepAt('debtors')
      && stepAt('ap_invoices') > stepAt('creditors'));

    /* ---- The contacts --------------------------------------------------- */
    const anyCust = (await db.query(
      `SELECT customer_number FROM property.customer WHERE is_active AND customer_number IS NOT NULL ORDER BY created_at LIMIT 1`)).rows[0];
    const ccCsv = csv(
      ['Customer Number', 'Contact Name', 'Relationship', 'Kind', 'Phone', 'Email', 'Notes'],
      [[anyCust.customer_number, 'Margaret Testwell', 'Partner', 'contact', '02 9000 1234', 'm.testwell@example.com', 'Handles the rates'],
       [anyCust.customer_number, 'Ray Testwell', 'Managing Agent', 'agent', '02 9000 5678', '', '']]);
    const cc1 = await runBatch('customer_contacts', ccCsv);
    ok('Two contacts load against a customer that already exists', cc1.status === 'completed',
      `${cc1.status || cc1.failedToStart} ` + JSON.stringify(((await G(`/api/migration/batches/${cc1.id || cc1.batchId}/rows?status=error`)).body || []).slice(0, 2)).slice(0, 300));
    ok('…and they are on the customer\'s record',
      Number((await db.query(
        `SELECT count(*)::int AS n FROM property.customer_contact cc
           JOIN property.customer c ON c.id=cc.customer_id
          WHERE c.customer_number=$1 AND cc.name IN ('Margaret Testwell','Ray Testwell')`,
        [anyCust.customer_number])).rows[0].n) === 2);
    const cc2 = await runBatch('customer_contacts', ccCsv);
    ok('…and loading the same file again corrects them rather than adding a second copy of each',
      Number((await db.query(
        `SELECT count(*)::int AS n FROM property.customer_contact WHERE name IN ('Margaret Testwell','Ray Testwell')`)).rows[0].n) === 2,
      `second run ${cc2.status}`);
    const ccBad = await runBatch('customer_contacts', csv(
      ['Customer Number', 'Contact Name'], [['NO-SUCH-CUSTOMER-99', 'Nobody At All']]));
    ok('A contact for a customer that does not exist is refused, by the number the file used, rather than inventing one',
      Number((await db.query(`SELECT count(*)::int AS n FROM property.customer_contact WHERE name='Nobody At All'`)).rows[0].n) === 0,
      `batch ${ccBad.status}`);

    /* ---- The mandates ---------------------------------------------------- */
    const anyAsmt = (await db.query(
      `SELECT assessment_number FROM property.rate_assessment WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    const ddHeader = ['Assessment Number', 'Customer Number', 'Account Holder', 'Bank', 'BSB',
      'Account Number (last 4 digits)', 'Frequency', 'Amount Per Payment', 'Next Debit Date', 'Reference'];
    const ddOk = await runBatch('direct_debits', csv(ddHeader,
      [[anyAsmt.assessment_number, anyCust.customer_number, 'J & M Testwell', 'Commonwealth Bank', '062-000',
        '5678', 'fortnightly', '103.15', '12/11/2026', 'RATES TEST']]));
    ok('A mandate loads against a rates account that already exists', ddOk.status === 'completed',
      `${ddOk.status || ddOk.failedToStart} ` + JSON.stringify(((await G(`/api/migration/batches/${ddOk.id || ddOk.batchId}/rows?status=error`)).body || []).slice(0, 2)).slice(0, 300));
    const mandate = (await db.query(
      `SELECT dd.account_masked, dd.bsb, dd.amount, dd.status, pa.id AS arrangement, pa.status AS arr_status, pa.amount AS arr_amount, pa.source
         FROM property.customer_direct_debit dd
         LEFT JOIN property.payment_arrangement pa ON pa.id = dd.arrangement_id
        WHERE dd.account_holder='J & M Testwell'`)).rows[0];
    /* THE ONE THAT MATTERS. A mandate with no arrangement behind it is filed,
       appears in no queue and takes no money, while the ratepayer believes
       their rates are being paid. That defect has happened here once already,
       on the resident app's own direct debit form. */
    ok('…and the payment arrangement that actually takes the money was created with it, not left for somebody to notice',
      !!mandate?.arrangement && mandate.arr_status === 'active' && Number(mandate.arr_amount) === 103.15,
      JSON.stringify(mandate));
    ok('…and it is marked as having come from the data load, so an officer can see where a schedule nobody set up came from',
      mandate?.source === 'migration');
    ok('…and only the last four digits of the account number were stored',
      mandate?.account_masked === '****5678' && mandate?.bsb === '062-000', JSON.stringify({ a: mandate?.account_masked, b: mandate?.bsb }));

    const ddFull = await runBatch('direct_debits', csv(ddHeader,
      [[anyAsmt.assessment_number, anyCust.customer_number, 'Whole Number Testwell', '', '062-000',
        '123456789', 'fortnightly', '50.00', '', '']]));
    ok('A WHOLE bank account number is refused, which is the one column in this wizard that refuses a value for being too complete',
      Number((await db.query(`SELECT count(*)::int AS n FROM property.customer_direct_debit WHERE account_holder='Whole Number Testwell'`)).rows[0].n) === 0,
      `batch ${ddFull.status}`);
    const ddErr = ((await G(`/api/migration/batches/${ddFull.id || ddFull.batchId}/rows?status=error`)).body || [])[0];
    ok('…and the refusal says what to do about it rather than just "invalid"',
      /last four/i.test(String(ddErr?.error || '')), String(ddErr?.error || '').slice(0, 160));

    const ddNoAmount = await runBatch('direct_debits', csv(ddHeader,
      [[anyAsmt.assessment_number, anyCust.customer_number, 'No Amount Testwell', '', '062-000', '4321', 'monthly', '', '', '']]));
    ok('A mandate with no amount is refused, because one that is filed and debits nothing is worse than one that was never loaded',
      Number((await db.query(`SELECT count(*)::int AS n FROM property.customer_direct_debit WHERE account_holder='No Amount Testwell'`)).rows[0].n) === 0,
      `batch ${ddNoAmount.status}`);

    /* ---- The open items -------------------------------------------------- */
    /* A debtor loaded with NO opening balance, which is the documented way to
       use the invoice file: the balance is built from the invoices instead. */
    const drCsv = csv(['Debtor Number', 'Debtor Name', 'Opening Balance'], [['DR-OPEN-1', 'Open Items Pty Ltd', '']]);
    const drLoad = await runBatch('debtors', drCsv);
    ok('A sundry debtor loads with its Opening Balance column left blank', drLoad.status === 'completed', String(drLoad.status));
    const invCsv = csv(
      ['Invoice Number', 'Debtor Number', 'Invoice Date', 'Due Date', 'Description', 'Invoice Total', 'GST', 'Balance Outstanding', 'Order Reference'],
      [['INV-T-1', 'DR-OPEN-1', '14/08/2026', '13/09/2026', 'Hall hire, August', '1320.00', '120.00', '1320.00', ''],
       ['INV-T-2', 'DR-OPEN-1', '02/09/2026', '02/10/2026', 'Hall hire, September', '660.00', '60.00', '220.00', '']]);
    const invLoad = await runBatch('ar_invoices', invCsv);
    ok('Its open invoices load', invLoad.status === 'completed',
      `${invLoad.status || invLoad.failedToStart} ` + JSON.stringify(((await G(`/api/migration/batches/${invLoad.id || invLoad.batchId}/rows?status=error`)).body || []).slice(0, 2)).slice(0, 300));
    const drBal = (await db.query(
      `SELECT balance FROM property.ar_debtor WHERE debtor_number='DR-OPEN-1'`)).rows[0];
    ok('…and the debtor\'s balance is DERIVED from them, so a second run of a corrected file cannot double it',
      Number(drBal?.balance) === 1540, `balance ${drBal?.balance}`);
    await runBatch('ar_invoices', invCsv);
    ok('…which the second run proves',
      Number((await db.query(`SELECT balance FROM property.ar_debtor WHERE debtor_number='DR-OPEN-1'`)).rows[0]?.balance) === 1540);

    const invTooMuch = await runBatch('ar_invoices', csv(
      ['Invoice Number', 'Debtor Number', 'Invoice Date', 'Invoice Total', 'Balance Outstanding'],
      [['INV-T-3', 'DR-OPEN-1', '14/08/2026', '100.00', '250.00']]));
    ok('An invoice that owes more than it was for is refused, because an ageing report built on one is wrong in a way nobody spots',
      Number((await db.query(`SELECT count(*)::int AS n FROM property.ar_invoice WHERE invoice_number='INV-T-3'`)).rows[0].n) === 0,
      `batch ${invTooMuch.status}`);
    const invPaid = await runBatch('ar_invoices', csv(
      ['Invoice Number', 'Debtor Number', 'Invoice Date', 'Invoice Total', 'Balance Outstanding'],
      [['INV-T-4', 'DR-OPEN-1', '14/08/2026', '100.00', '0.00']]));
    ok('A settled invoice is refused too: this file is the OPEN items, and a paid one puts a line on the ageing that nobody owes',
      Number((await db.query(`SELECT count(*)::int AS n FROM property.ar_invoice WHERE invoice_number='INV-T-4'`)).rows[0].n) === 0,
      `batch ${invPaid.status}`);

    /* THE DOUBLE-COUNT REFUSAL. A debtor whose opening balance was loaded has
       already had that money posted to the control account; adding the invoices
       behind it would count it twice, in the sub-ledger and in the ledger. */
    const drWithBalance = await runBatch('debtors', csv(
      ['Debtor Number', 'Debtor Name', 'Opening Balance'], [['DR-BAL-1', 'Balance Only Pty Ltd', '900.00']]));
    ok('A second debtor loads WITH an opening balance', drWithBalance.status === 'completed', String(drWithBalance.status));
    const invOnTop = await runBatch('ar_invoices', csv(
      ['Invoice Number', 'Debtor Number', 'Invoice Date', 'Invoice Total', 'Balance Outstanding'],
      [['INV-T-5', 'DR-BAL-1', '14/08/2026', '900.00', '900.00']]));
    ok('…and loading invoices on top of it is refused, rather than counting the same money twice',
      Number((await db.query(`SELECT count(*)::int AS n FROM property.ar_invoice WHERE invoice_number='INV-T-5'`)).rows[0].n) === 0,
      `batch ${invOnTop.status}`);
    const onTopErr = ((await G(`/api/migration/batches/${invOnTop.id || invOnTop.batchId}/rows?status=error`)).body || [])[0];
    ok('…and the refusal names the choice: clear the opening balance, or leave the invoices out',
      /opening balance/i.test(String(onTopErr?.error || '')), String(onTopErr?.error || '').slice(0, 170));

    /* ---- And the creditor side, which is the same loader ----------------- */
    const crLoad = await runBatch('creditors', csv(
      ['Creditor Number', 'Creditor Name', 'Opening Balance'], [['CR-OPEN-1', 'Acme Plant Hire', '']]));
    ok('A creditor loads with its Opening Balance column left blank', crLoad.status === 'completed', String(crLoad.status));
    const billLoad = await runBatch('ap_invoices', csv(
      ['Bill Number', 'Creditor Number', 'Invoice Date', 'Due Date', 'Description', 'Invoice Total', 'GST', 'Balance Outstanding', 'Supplier Reference'],
      [['SI-T-1', 'CR-OPEN-1', '02/09/2026', '02/10/2026', 'Plant hire, September', '4620.00', '420.00', '4620.00', 'ACME-0912']]));
    ok('…and its open bills load', billLoad.status === 'completed',
      `${billLoad.status || billLoad.failedToStart} ` + JSON.stringify(((await G(`/api/migration/batches/${billLoad.id || billLoad.batchId}/rows?status=error`)).body || []).slice(0, 2)).slice(0, 300));
    ok('…and the creditor owes what the bills say',
      Number((await db.query(`SELECT balance FROM property.ap_creditor WHERE creditor_number='CR-OPEN-1'`)).rows[0]?.balance) === 4620);

    /* ======================================================================
     * 12. THE REGISTERS A COUNCIL DESIGNS
     *
     * Venues and their hours and fees, contributions plans with their rates and
     * works, committees and elected members. Every one of these already has a
     * staff screen made for it; these steps are for the council with eighty
     * halls and a spreadsheet rather than four and an afternoon.
     *
     * The assertions worth having are the refusals, again, and two of them are
     * about things that are wrong in a way no screen would show: a venue that
     * closes before it opens can never be booked, and two mayors decides who
     * may read a confidential business paper incorrectly.
     * ==================================================================== */
    section('12. VENUES, PLANS, COMMITTEES AND THE ELECTED MEMBERS');

    const plan12 = (await G('/api/migration/plan')).body;
    const regSteps = ['venues', 'venue_hours', 'venue_fees', 'contribution_plans', 'contribution_rates',
      'contribution_works', 'committees', 'councillors'];
    ok('All eight configuration steps are in the plan',
      regSteps.every((k) => plan12.steps.some((s) => s.key === k)),
      regSteps.filter((k) => !plan12.steps.some((s) => s.key === k)).join(', ') || 'all eight');
    const regAt = (k) => plan12.steps.findIndex((s) => s.key === k);
    ok('…and the hours and the fees come after the venues, and the rates and works after the plans',
      regAt('venue_hours') > regAt('venues') && regAt('venue_fees') > regAt('venues')
      && regAt('contribution_rates') > regAt('contribution_plans') && regAt('contribution_works') > regAt('contribution_plans'));

    /* ---- The venues ------------------------------------------------------ */
    const vLoad = await runBatch('venues', csv(
      ['Venue Code', 'Venue Name', 'Description', 'Address', 'Capacity', 'Hourly Rate', 'Daily Rate', 'Bond', 'Minimum Hours', 'Needs Approval', 'Revenue Account Code'],
      [['HALL-TEST', 'Testwell Community Hall', 'Main hall with kitchen', '14 Test Avenue', '120', '45.00', '320.00', '500.00', '2', 'Y', ''],
       ['FIELD-TEST', 'Testwell Oval', '', '2 Oval Road', '0', '30.00', '', '', '', '', '']]));
    ok('Two venues load', vLoad.status === 'completed',
      `${vLoad.status || vLoad.failedToStart} ` + JSON.stringify(((await G(`/api/migration/batches/${vLoad.id || vLoad.batchId}/rows?status=error`)).body || []).slice(0, 2)).slice(0, 300));
    ok('…and the venue is on the register with its capacity and bond',
      Number((await db.query(`SELECT capacity FROM property.venue WHERE code='HALL-TEST'`)).rows[0]?.capacity) === 120);
    /* The report on the venue step is the one that tells a council the thing
       that is about to bite them. */
    const vReport = (await G(`/api/migration/batches/${vLoad.id || vLoad.batchId}`)).body;
    ok('…and the load says plainly that a venue with no opening hours cannot be booked at all',
      JSON.stringify(vReport?.summary || vReport || {}).includes('no opening hours'),
      JSON.stringify(vReport?.summary?.checks || []).slice(0, 220));

    const hLoad = await runBatch('venue_hours', csv(
      ['Venue Code', 'Day', 'Opens', 'Closes', 'Closed'],
      [['HALL-TEST', 'Monday', '08:00', '22:00', ''],
       ['HALL-TEST', 'tue', '9am', '10pm', ''],
       ['HALL-TEST', 'Sunday', '', '', 'Y']]));
    ok('Opening hours load, in whichever way the extract writes a day and a time',
      hLoad.status === 'completed',
      `${hLoad.status || hLoad.failedToStart} ` + JSON.stringify(((await G(`/api/migration/batches/${hLoad.id || hLoad.batchId}/rows?status=error`)).body || []).slice(0, 2)).slice(0, 300));
    const tueHours = (await db.query(
      `SELECT open_time::text AS o, close_time::text AS c FROM property.venue_hours h
         JOIN property.venue v ON v.id=h.venue_id WHERE v.code='HALL-TEST' AND h.day_of_week=2`)).rows[0];
    ok('…and "9am" and "10pm" are read as the times they are',
      tueHours?.o?.startsWith('09:00') && tueHours?.c?.startsWith('22:00'), JSON.stringify(tueHours));
    const badHours = await runBatch('venue_hours', csv(
      ['Venue Code', 'Day', 'Opens', 'Closes'], [['HALL-TEST', 'Wednesday', '22:00', '09:00']]));
    ok('A venue that closes before it opens is refused, because it can never be booked and nothing downstream says so',
      Number((await db.query(
        `SELECT count(*)::int AS n FROM property.venue_hours h JOIN property.venue v ON v.id=h.venue_id
          WHERE v.code='HALL-TEST' AND h.day_of_week=3`)).rows[0].n) === 0,
      `batch ${badHours.status}`);

    const feeComponent = (await db.query(`SELECT code FROM property.venue_fee_component WHERE is_active ORDER BY code LIMIT 1`)).rows[0];
    const feeYear = (await db.query(`SELECT code FROM property.financial_year ORDER BY start_date DESC LIMIT 1`)).rows[0];
    const fLoad = await runBatch('venue_fees', csv(
      ['Venue Code', 'Financial Year', 'Fee Line', 'Amount', 'Amount After The Split'],
      [['HALL-TEST', feeYear.code, feeComponent.code, '45.00', '32.00']]));
    ok('A fee schedule cell loads against the council\'s own fee line and financial year',
      fLoad.status === 'completed',
      `${fLoad.status || fLoad.failedToStart} ` + JSON.stringify(((await G(`/api/migration/batches/${fLoad.id || fLoad.batchId}/rows?status=error`)).body || []).slice(0, 2)).slice(0, 300));
    ok('…and it is the cell the fee screen reads',
      Number((await db.query(
        `SELECT amount FROM property.venue_fee_value f JOIN property.venue v ON v.id=f.venue_id WHERE v.code='HALL-TEST'`)).rows[0]?.amount) === 45);

    /* ---- The contributions plans ----------------------------------------- */
    const cpLoad = await runBatch('contribution_plans', csv(
      ['Plan Code', 'Plan Name', 'Type', 'Adopted', 'Description', 'Income Account Code'],
      [['CP-TEST', 'Testwell s7.11 Contributions Plan', 's7.11', '01/07/2019', 'Open space and roads', '']]));
    ok('A contributions plan loads', cpLoad.status === 'completed', String(cpLoad.status));
    const crLoad2 = await runBatch('contribution_rates', csv(
      ['Plan Code', 'Rate Code', 'Description', 'Basis', 'Amount', 'Unit'],
      [['CP-TEST', 'OS-RES', 'Open space, residential', 'per_dwelling', '4820.00', 'per dwelling']]));
    ok('…and a rate against it, on the basis that decides the arithmetic', crLoad2.status === 'completed', String(crLoad2.status));
    ok('…and the basis was kept, not quietly defaulted',
      (await db.query(`SELECT basis FROM property.contribution_rate WHERE code='OS-RES'`)).rows[0]?.basis === 'per_dwelling');
    const crZero = await runBatch('contribution_rates', csv(
      ['Plan Code', 'Rate Code', 'Description', 'Amount'], [['CP-TEST', 'OS-ZERO', 'Open space, nothing', '0.00']]));
    ok('A rate of zero is refused, because it raises a condition for no money and reads as a council that waived it',
      Number((await db.query(`SELECT count(*)::int AS n FROM property.contribution_rate WHERE code='OS-ZERO'`)).rows[0].n) === 0,
      `batch ${crZero.status}`);
    const cwOver = await runBatch('contribution_works', csv(
      ['Plan Code', 'Work Reference', 'Description', 'Estimated Cost', 'Funded By Contributions'],
      [['CP-TEST', 'OS-99', 'Overcommitted reserve', '100000.00', '250000.00']]));
    ok('A work that commits more contributions than it costs is refused',
      Number((await db.query(`SELECT count(*)::int AS n FROM property.contribution_work WHERE work_ref='OS-99'`)).rows[0].n) === 0,
      `batch ${cwOver.status}`);
    const cwLoad = await runBatch('contribution_works', csv(
      ['Plan Code', 'Work Reference', 'Description', 'Category', 'Estimated Cost', 'Funded By Contributions', 'Other Funding', 'Expected Year'],
      [['CP-TEST', 'OS-04', 'Embellishment of Test reserve', 'Open space', '640000.00', '480000.00', '160000.00', '2027/28']]));
    ok('…and a works schedule item loads, which is what makes the money accountable',
      cwLoad.status === 'completed' && Number((await db.query(
        `SELECT contribution_funded FROM property.contribution_work WHERE work_ref='OS-04'`)).rows[0]?.contribution_funded) === 480000,
      String(cwLoad.status));

    /* ---- The committees and the elected members -------------------------- */
    const comLoad = await runBatch('committees', csv(
      ['Committee Code', 'Committee Name', 'Kind', 'Composition', 'Mayor Is A Member', 'Terms Of Reference'],
      [['WIC-TEST', 'Testwell Works Committee', 'committee', 'councillors_only', 'Y', 'Oversees the capital works program']]));
    ok('A committee loads with its composition, which is what its reports are sentenced by',
      comLoad.status === 'completed'
      && (await db.query(`SELECT composition FROM property.committee WHERE code='WIC-TEST'`)).rows[0]?.composition === 'councillors_only',
      String(comLoad.status));

    await db.query(`UPDATE property.councillor SET is_mayor=false WHERE is_mayor`);
    const coLoad = await runBatch('councillors', csv(
      ['Full Name', 'Ward', 'Party or Group', 'Email', 'Phone', 'Mayor', 'Deputy Mayor', 'Term Start', 'Term End', 'Customer Number'],
      [['Cr Testwell One', 'North Ward', 'Independent', 'one@council.example', '', 'Y', '', '14/09/2024', '13/09/2028', ''],
       ['Cr Testwell Two', 'South Ward', '', 'two@council.example', '', '', 'Y', '14/09/2024', '13/09/2028', '']]));
    ok('The elected members load, with one mayor and one deputy', coLoad.status === 'completed',
      `${coLoad.status || coLoad.failedToStart} ` + JSON.stringify(((await G(`/api/migration/batches/${coLoad.id || coLoad.batchId}/rows?status=error`)).body || []).slice(0, 2)).slice(0, 300));
    const twoMayors = await runBatch('councillors', csv(
      ['Full Name', 'Mayor'], [['Cr Testwell Three', 'Y']]));
    ok('A SECOND mayor is refused, because the flag decides who may read a confidential business paper',
      Number((await db.query(`SELECT count(*)::int AS n FROM property.councillor WHERE full_name='Cr Testwell Three'`)).rows[0].n) === 0,
      `batch ${twoMayors.status}`);
    const mayorErr = ((await G(`/api/migration/batches/${twoMayors.id || twoMayors.batchId}/rows?status=error`)).body || [])[0];
    ok('…and the refusal names who already holds the office, rather than saying the row is invalid',
      /already recorded as Mayor/i.test(String(mayorErr?.error || '')), String(mayorErr?.error || '').slice(0, 170));

    const linkCust = (await db.query(
      `SELECT customer_number FROM property.customer WHERE is_active AND NOT COALESCE(is_councillor,false) ORDER BY created_at DESC LIMIT 1`)).rows[0];
    await runBatch('councillors', csv(
      ['Full Name', 'Customer Number'], [['Cr Testwell Four', linkCust.customer_number]]));
    ok('An elected member linked to a customer record is given the Councillor Requests channel in the app, which is the point of supplying the column',
      (await db.query(`SELECT is_councillor FROM property.customer WHERE customer_number=$1`, [linkCust.customer_number])).rows[0]?.is_councillor === true);

    try { await db.end(); } catch {}

  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed:', e && e.stack ? e.stack : e);
  }

  console.log('\n============================================================');
  console.log(`  Cutover self-test: ${pass} passed, ${fail} failed`);
  if (fail) console.log('  Failed: ' + fails.join('; '));
  console.log('============================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
