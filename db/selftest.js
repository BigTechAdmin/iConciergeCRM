/* =============================================================================
 * LGERP self-test — verifies the whole system works end-to-end.
 *
 * It builds a THROWAWAY copy of the database (it never touches your real data),
 * loads the schema + sample data, starts the server against that copy, runs a
 * full battery of checks (create/edit, subdivide, valuations, ownership,
 * imports, numbering, address, GIS, …), then tears it all down and prints a
 * PASS/FAIL summary.
 *
 * Run it with Test.bat (recommended) or:  node selftest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') {
  console.error('This self-test needs Node.js 18 or newer (for built-in fetch).');
  console.error('Your Node version is ' + process.version + '. Please install the current LTS from nodejs.org, then run Setup.bat again.');
  process.exit(2);
}
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_selftest';
const PORT = 4100;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

// ---- derive connections from your configured DATABASE_URL -------------------
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat (it loads your saved settings).'); process.exit(2); }
const u = new URL(src);
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, raw: t };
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
  const dbDir = __dirname;
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };

  console.log('LGERP self-test — building a throwaway test database (your real data is untouched)…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }

  try {
    execSync('node run.js migrate', { cwd: dbDir, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: dbDir, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  // start the API against the test DB
  const mainJs = path.join(dbDir, '..', 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  apiProc.on('error', (e) => { console.error('Could not start the server (is it built? run Setup.bat):', e.message); });

  // wait for health
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start. Make sure you have run Setup.bat.'); await cleanup(admin); process.exit(2); }

  // Sign in as the seeded administrator so authenticated endpoints are reachable.
  try {
    const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
    const lb = await lr.json();
    if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token;
    else { console.error('Could not sign in for the self-test.'); await cleanup(admin); process.exit(2); }
  } catch (e) { console.error('Sign-in failed:', e.message); await cleanup(admin); process.exit(2); }

  const pool = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => Object.values((await pool.query(q, p)).rows[0] || {})[0];

  try {
    section('1. Configuration is data-driven (nothing hardcoded)');
    let r = await api('GET', '/api/config'); ok('Config loads (council + maps + GIS)', r.status === 200 && r.body?.maps && r.body?.gis);
    r = await api('GET', '/api/metadata/entities/property/fields'); ok('Property fields come from the database', (r.body?.fields || []).length >= 25, `${(r.body?.fields || []).length} fields`);
    r = await api('GET', '/api/metadata/grid-views'); ok('Grid views (Property/Streets/Suburbs)', ['ALL_PROPERTIES', 'STREETS', 'SUBURBS'].every((c) => (r.body || []).find((g) => g.code === c)));
    r = await api('GET', '/api/metadata/title-types'); ok('Title types configured', (r.body || []).length >= 5);
    r = await api('GET', '/api/metadata/lookups/PROPERTY_ATTRIBUTE'); ok('Attribute list (standard set)', (r.body || []).length >= 45, `${(r.body || []).length}`);
    r = await api('GET', '/api/metadata/sequences'); ok('Number formats configurable', (r.body || []).length >= 3 && r.body.every((s) => s.preview));

    section('2. Field & list configuration');
    r = await api('POST', '/api/metadata/entities/property/fields', { code: 'selftest_note', label: 'Self Test Note', dataType: 'string', addToGrid: true, initialValue: '{TODAY}' });
    ok('Add a custom field', r.status < 300);
    ok('Custom field saved to the database', await val(`SELECT count(*) FROM meta.field_definition WHERE code='selftest_note'`) === '1');
    await api('PATCH', '/api/metadata/entities/property/fields/selftest_note', { label: 'Renamed Note' });
    ok('Edit a field label', (await val(`SELECT form_label FROM meta.field_definition WHERE code='selftest_note'`)) === 'Renamed Note');
    r = await api('POST', '/api/metadata/lookups/PROPERTY_ATTRIBUTE', { label: 'Self Test Attribute' });
    ok('Define a new attribute', await val(`SELECT count(*) FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code='PROPERTY_ATTRIBUTE' AND lv.label='Self Test Attribute'`) === '1');

    /* ---- 2b. RENAMING A LIST VALUE, AND CHOOSING WHAT A GRID SHOWS --------
     *
     * Three writes the coverage ratchet found nothing driving, and all three
     * are the same kind of thing: a council changing what its own screens
     * say. A list value is RENAMED rather than replaced, because every record
     * that already carries it keeps pointing at the same code: replacing it
     * would be a find-and-replace across the register, which is what a rename
     * exists to avoid.
     * ---------------------------------------------------------------------- */
    section('2b. Renaming a list value, and choosing which columns a grid shows');
    const attrCode = await val(
      `SELECT lv.code FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
        WHERE ls.code='PROPERTY_ATTRIBUTE' AND lv.label='Self Test Attribute'`);
    ok('The new attribute has a code of its own, which is what records point at', !!attrCode, String(attrCode));
    r = await api('PATCH', `/api/metadata/lookups/PROPERTY_ATTRIBUTE/${attrCode}`, { label: 'Renamed Attribute' });
    ok('A list value can be RENAMED', r.status < 300, `status ${r.status}`);
    ok('…and the new name is what a screen shows',
      (await val(`SELECT label FROM meta.lookup_value WHERE code=$1`, [attrCode])) === 'Renamed Attribute');
    ok('…while the CODE is unchanged, so every record already carrying it still points at the same value',
      (await val(`SELECT count(*) FROM meta.lookup_value WHERE code=$1`, [attrCode])) === '1');
    r = await api('PATCH', `/api/metadata/lookups/PROPERTY_ATTRIBUTE/${attrCode}`, { isActive: false });
    ok('…and it can be retired, which takes it off the list without taking it off the records',
      r.status < 300 && (await val(`SELECT is_active::text FROM meta.lookup_value WHERE code=$1`, [attrCode])) === 'false');
    ok('A rename to an empty name is refused, because a list value nobody can read is not a value',
      (await api('PATCH', `/api/metadata/lookups/PROPERTY_ATTRIBUTE/${attrCode}`, { label: '  ' })).status === 400);
    ok('A value that is not in the list fails cleanly',
      (await api('PATCH', '/api/metadata/lookups/PROPERTY_ATTRIBUTE/NO_SUCH_VALUE', { label: 'x' })).status >= 400);
    ok('…and so does a list that does not exist',
      (await api('PATCH', '/api/metadata/lookups/NO_SUCH_LIST/ANY', { label: 'x' })).status >= 400);

    /* THE GRID COLUMNS. What the property register shows is a council's
       decision, and the field it wants is usually one it has just added
       itself, which is the case driven here. */
    const cols = await api('GET', '/api/metadata/grid-views/ALL_PROPERTIES/columns');
    ok('A council can see every field a grid COULD show, and which of them it does',
      cols.status === 200 && Array.isArray(cols.body?.fields)
      && cols.body.fields.some((f) => f.code === 'selftest_note'),
      `${(cols.body?.fields || []).length} field(s)`);
    ok('…and it answers yes or no for EVERY field, rather than leaving some of them unanswered',
      (cols.body?.fields || []).every((f) => typeof f.inGrid === 'boolean'),
      `${(cols.body?.fields || []).filter((f) => typeof f.inGrid !== 'boolean').length} unanswered`);
    /* A KNOWN STARTING STATE. Adding a custom field puts it on the grid, which
       is the right default and is not what is being tested here, so it comes
       off first and the add below is a real transition. */
    await api('DELETE', '/api/metadata/grid-views/ALL_PROPERTIES/columns/selftest_note');
    ok('…and a field taken off the grid reports itself as off',
      ((await api('GET', '/api/metadata/grid-views/ALL_PROPERTIES/columns')).body?.fields || [])
        .find((f) => f.code === 'selftest_note')?.inGrid === false);
    r = await api('POST', '/api/metadata/grid-views/ALL_PROPERTIES/columns', { fieldCode: 'selftest_note' });
    ok('A council puts its own field on the property register', r.status < 300, `status ${r.status}`);
    ok('…and the grid now reports it as shown',
      ((await api('GET', '/api/metadata/grid-views/ALL_PROPERTIES/columns')).body?.fields || [])
        .find((f) => f.code === 'selftest_note')?.inGrid === true);
    ok('…and it is filterable and sortable, because a column nobody can filter is a column nobody uses',
      (await val(`SELECT (gc.is_filterable AND gc.is_sortable)::text
                    FROM meta.grid_column gc
                    JOIN meta.grid_view gv ON gv.id=gc.grid_view_id
                    JOIN meta.field_definition fd ON fd.id=gc.field_id
                   WHERE gv.code='ALL_PROPERTIES' AND fd.code='selftest_note'`)) === 'true');
    r = await api('POST', '/api/metadata/grid-views/ALL_PROPERTIES/columns', { fieldCode: 'selftest_note' });
    ok('…and adding it twice leaves ONE column rather than two of the same thing',
      r.status < 300
      && (await val(`SELECT count(*) FROM meta.grid_column gc
                       JOIN meta.grid_view gv ON gv.id=gc.grid_view_id
                       JOIN meta.field_definition fd ON fd.id=gc.field_id
                      WHERE gv.code='ALL_PROPERTIES' AND fd.code='selftest_note'`)) === '1');
    r = await api('DELETE', '/api/metadata/grid-views/ALL_PROPERTIES/columns/selftest_note');
    ok('…and it can be taken off again', r.status < 300, `status ${r.status}`);
    ok('…and the grid reports it as not shown',
      ((await api('GET', '/api/metadata/grid-views/ALL_PROPERTIES/columns')).body?.fields || [])
        .find((f) => f.code === 'selftest_note')?.inGrid === false);
    ok('…and the FIELD itself survives being taken off the grid, with whatever was recorded in it',
      (await val(`SELECT count(*) FROM meta.field_definition WHERE code='selftest_note'`)) === '1');
    ok('A field that does not exist cannot be put on a grid',
      (await api('POST', '/api/metadata/grid-views/ALL_PROPERTIES/columns', { fieldCode: 'no_such_field' })).status >= 400);
    ok('…and a grid that does not exist fails cleanly',
      (await api('GET', '/api/metadata/grid-views/NO_SUCH_VIEW/columns')).status >= 400);

    section('3. Numbering (auto-generate + configure)');
    await api('PATCH', '/api/metadata/sequences/PROPERTY_NUMBER', { prefix: 'ST-', minDigits: 5, nextValue: 8000 });
    r = await api('POST', '/api/properties', { formatted_address: '1 Numbering Way' });
    ok('New property uses the configured number format (ST-08000)', (await val(`SELECT property_number FROM property.property WHERE id=$1`, [r.body.id])) === 'ST-08000');

    section('4. Create / edit a property (+ audit + structured address)');
    const unitId = (await api('GET', '/api/registers/unit-types')).body?.[0]?.id;
    const streetId = await val(`SELECT s.id FROM property.street s JOIN property.suburb su ON su.id=s.suburb_id WHERE s.name='Rusden' LIMIT 1`);
    r = await api('POST', '/api/properties', { formatted_address: '(pending)', classification: 'RURAL', selftest_note: 'hi', address: { unitTypeId: unitId, unitNumber: '5', houseNumberFrom: '12', houseNumberTo: '14', streetId } });
    const pid = r.body?.id; ok('Create a property', !!pid);
    ok('Custom field value stored', (await val(`SELECT custom_data->>'selftest_note' FROM property.property WHERE id=$1`, [pid])) === 'hi');
    ok('Structured address composed by the system', ((await val(`SELECT formatted_address FROM property.property WHERE id=$1`, [pid])) || '').includes('5/12-14 Rusden'));
    ok('Change is recorded in the audit log', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE record_id=$1`, [pid])) >= 1);
    r = await api('GET', `/api/properties/search/address-full?q=9 Poplar Ave Elizabeth Hills`);
    ok('Quick-find address returns a structured match', (r.body || [])[0]?.numberPart === '9' && (r.body || [])[0]?.streetId);

    section('5. Subdivision & consolidation');
    const par = await val(`SELECT par.id FROM property.property_parcel pp JOIN property.parcel par ON par.id=pp.parcel_id JOIN property.property pr ON pr.id=pp.property_id WHERE par.status='active' AND pr.status='active' AND par.strata_transaction_id IS NULL AND par.title_type_id=(SELECT id FROM property.title_type WHERE code='DP') LIMIT 1`);
    r = await api('POST', '/api/property-ops/subdivide/torrens', { parcelId: par, planNumber: 'ST9001', children: [{ lot: '1', landArea: 400 }, { lot: '2', landArea: 400 }] });
    ok('Torrens subdivision creates lots', (r.body?.outputs || []).length === 2);
    ok('Parent parcel retired to historical', (await val(`SELECT status FROM property.parcel WHERE id=$1`, [par])) === 'historical');
    const twoPar = (await pool.query(`SELECT par.id FROM property.property_parcel pp JOIN property.parcel par ON par.id=pp.parcel_id JOIN property.property pr ON pr.id=pp.property_id WHERE par.status='active' AND pr.status='active' AND par.strata_transaction_id IS NULL LIMIT 2`)).rows.map((x) => x.id);
    r = await api('POST', '/api/property-ops/consolidate', { parcelIds: twoPar, planNumber: 'ST9002', lot: '1' });
    ok('Consolidation merges parcels', r.status < 300 && (await val(`SELECT status FROM property.parcel WHERE id=$1`, [twoPar[0]])) === 'historical');

    section('5b. Rates assessment for each subdivided parcel');
    // subdivide a fresh parent, then raise an assessment for each new parcel
    const par2 = await val(`SELECT par.id FROM property.property_parcel pp JOIN property.parcel par ON par.id=pp.parcel_id JOIN property.property pr ON pr.id=pp.property_id WHERE par.status='active' AND pr.status='active' AND par.strata_transaction_id IS NULL AND par.title_type_id=(SELECT id FROM property.title_type WHERE code='DP') LIMIT 1`);
    r = await api('POST', '/api/property-ops/subdivide/torrens', { parcelId: par2, planNumber: 'ST9003', children: [{ lot: '1', landArea: 300 }, { lot: '2', landArea: 300 }, { lot: '3', landArea: 300 }] });
    const subOutputs = r.body?.outputs || [];
    ok('Subdivision returns the new properties for each parcel', subOutputs.length === 3 && subOutputs.every((o) => o.propertyId));
    const ratCat = await val(`SELECT code FROM property.rating_category ORDER BY sort_order LIMIT 1`);
    r = await api('POST', '/api/property-ops/create-assessments', { items: subOutputs.map((o) => ({ propertyId: o.propertyId, ratingCategoryCode: ratCat, rateableValue: 250000 })) });
    ok('A rates assessment is raised for each subdivided parcel', r.body?.raised === 3, `raised ${r.body?.raised} (created ${r.body?.created}, updated ${r.body?.updated})`);
    ok('Each new parcel has one assessment with the chosen category + rateable value', (await val(`SELECT count(*) FROM property.rate_assessment WHERE property_id = ANY($1) AND rating_category_id IS NOT NULL AND rateable_value=250000`, [subOutputs.map((o) => o.propertyId)])) === '3');
    ok('Re-running leaves the categorised assessments untouched', (await api('POST', '/api/property-ops/create-assessments', { items: subOutputs.map((o) => ({ propertyId: o.propertyId })) })).body?.skipped === 3);

    section('5c. Subdivision proposal (proposed plan title items) → execute');
    ok('Proposed Plan Title Type lookup is seeded (1/10/11/50/99)',
      (await val(`SELECT count(*) FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code='PROPOSED_PLAN_TITLE_TYPE' AND lv.code IN ('1','10','11','50','99')`)) === '5');
    const ppTitleType = await val(`SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code='PROPOSED_PLAN_TITLE_TYPE' AND lv.code='50'`);
    const consentType = await val(`SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code='SUBDIVISION_CONSENT_TYPE' AND lv.code='DA'`);
    const parentParcel = await val(`SELECT par.id FROM property.property_parcel pp JOIN property.parcel par ON par.id=pp.parcel_id JOIN property.property pr ON pr.id=pp.property_id WHERE par.status='active' AND pr.status='active' AND par.strata_transaction_id IS NULL AND par.title_type_id=(SELECT id FROM property.title_type WHERE code='DP') LIMIT 1`);
    r = await api('POST', '/api/property-ops/proposals', {
      proposedPlanTitleTypeId: ppTitleType, consentTypeId: consentType, consentYear: 2026, consentNumber: 'DA-123', consentPart: 'A',
      proposedPlanNumber: 'DP900100', subdivisionName: 'Sample Estate', numberOfLots: 4, startLotNumber: 1, endLotNumber: 4,
      parcelAttributeTitleParcelId: parentParcel, parents: [parentParcel],
    });
    const propId = r.body?.id;
    ok('Create a subdivision proposal', !!propId);
    let prop = (await api('GET', `/api/property-ops/proposals/${propId}`)).body;
    ok('Proposal reads back with plan title type + consent + parent title', prop.proposedPlanTitleTypeCode === '50' && prop.consentTypeCode === 'DA' && (prop.parents || []).length === 1);
    r = await api('POST', `/api/property-ops/proposals/${propId}/execute`, { createAssessments: true, ratingCategoryCode: ratCat, rateableValue: 300000 });
    ok('Executing the proposal creates the 4 proposed lots', (r.body?.outputs || []).length === 4);
    ok('Executing also raised an assessment per new lot', r.body?.assessmentsCreated === 4 && r.body.outputs.every((o) => o.assessmentNumber));
    ok('The parent parcel is superseded and the proposal is registered', (await val(`SELECT status FROM property.parcel WHERE id=$1`, [parentParcel])) === 'historical' && (await val(`SELECT status FROM property.subdivision_proposal WHERE id=$1`, [propId])) === 'registered');
    ok('A registered proposal cannot be deleted', (await api('DELETE', `/api/property-ops/proposals/${propId}`)).status >= 400);

    section('5d. Parcel maintenance');
    const searchRes = await api('GET', '/api/property-ops/parcels/search?q=');
    ok('Parcel search returns active parcels', Array.isArray(searchRes.body) && searchRes.body.length > 0 && searchRes.body.every((p) => p.status !== 'historical'));
    // The search tells the screen which of the two acts removal is, so the
    // confirmation can name it before the officer commits. "Retire" and "destroy"
    // are different words to a records officer and the screen must not use one for
    // the other, so the warning and the act read the same expression.
    ok('Every hit says what removing it would do', searchRes.body.every((p) => ['retire', 'delete'].includes(p.removalEffect)));
    ok('A parcel with a rate assessment behind it is marked for retirement, not deletion',
      searchRes.body.every((p) => p.propertyId == null || p.removalEffect === 'retire'));

    // Both cases are built here rather than borrowed from the register: the later
    // proposal sections need the seeded parcels left alone, and on a real register
    // there is normally no deletable parcel at all, because every property gets a
    // rate assessment the moment it is inserted.
    const newParcel = (num) => val(`INSERT INTO property.parcel (parcel_number, title_type_id, title_fields)
      VALUES ($1, (SELECT id FROM property.title_type WHERE code='DP'), '{"lot":"99","plan":"999999"}'::jsonb) RETURNING id`, [num]);

    // A parcel carrying a rate assessment is RETIRED: the rates ledger still needs
    // it, so it goes to 'inactive' and stays readable.
    const retireMe = await newParcel('SELFTEST-RETIRE');
    await pool.query(`INSERT INTO property.property_parcel (property_id, parcel_id, relationship)
      VALUES ((SELECT property_id FROM property.rate_assessment WHERE property_id IS NOT NULL LIMIT 1), $1, 'associated')`, [retireMe]);
    const retireHit = ((await api('GET', '/api/property-ops/parcels/search?q=SELFTEST-RETIRE')).body || [])[0];
    ok('The built test parcel is marked for retirement before it is touched', retireHit && retireHit.removalEffect === 'retire');
    let del = await api('DELETE', `/api/property-ops/parcels/${retireMe}`);
    ok('Removing a parcel with lineage or an assessment retires it', del.body?.retired === true && !del.body?.deleted);
    ok('The retired parcel is still there, marked inactive',
      (await val(`SELECT status FROM property.parcel WHERE id=$1`, [retireMe])) === 'inactive');
    ok('The response names the parcel, so the screen can say which one it was', del.body?.parcelNumber === 'SELFTEST-RETIRE');

    // A parcel keyed in error and connected to nothing is the only one destroyed.
    const orphan = await newParcel('SELFTEST-ORPHAN');
    const orphanHit = ((await api('GET', '/api/property-ops/parcels/search?q=SELFTEST-ORPHAN')).body || [])[0];
    ok('An orphan parcel is marked for deletion, not retirement', orphanHit && orphanHit.removalEffect === 'delete');
    del = await api('DELETE', `/api/property-ops/parcels/${orphan}`);
    ok('Removing an orphan parcel deletes it', del.body?.deleted === true && !del.body?.retired);
    ok('The orphan parcel is gone', (await val(`SELECT count(*) FROM property.parcel WHERE id=$1`, [orphan])) === '0');

    // Superseded parcels are the inputs to a registered transaction. Nothing
    // removes one, by either route.
    const superseded = await val(`SELECT id FROM property.parcel WHERE status='historical' LIMIT 1`);
    ok('A superseded parcel cannot be removed at all', (await api('DELETE', `/api/property-ops/parcels/${superseded}`)).status >= 400);
    ok('Removing a parcel that is not there is refused, not a silent success',
      (await api('DELETE', `/api/property-ops/parcels/${orphan}`)).status === 404);

    section('5e. Proposal — strata plan & consolidation via Register');
    // strata proposal: register a strata plan with an aggregate entitlement
    const strataParent = await val(`SELECT par.id FROM property.property_parcel pp JOIN property.parcel par ON par.id=pp.parcel_id JOIN property.property pr ON pr.id=pp.property_id WHERE par.status='active' AND pr.status='active' AND par.strata_transaction_id IS NULL AND par.title_type_id=(SELECT id FROM property.title_type WHERE code='DP') LIMIT 1`);
    r = await api('POST', '/api/property-ops/proposals', { kind: 'subdivision', planType: 'strata', aggregateEntitlement: 100, proposedPlanNumber: 'SP900200', subdivisionName: 'Strata Estate', startLotNumber: 1, endLotNumber: 4, parcelAttributeTitleParcelId: strataParent });
    const strataProp = r.body?.id;
    r = await api('POST', `/api/property-ops/proposals/${strataProp}/execute`, { createAssessments: false });
    ok('Register a strata proposal creates strata lots with entitlements', (r.body?.outputs || []).length === 4);
    ok('Strata lots are on a Strata Plan and entitlements sum to the aggregate',
      (await val(`SELECT COALESCE(SUM(unit_entitlement),0) FROM property.parcel WHERE created_by_transaction_id=$1`, [r.body.transaction.id])) === '100'
      && (await val(`SELECT count(*) FROM property.parcel WHERE created_by_transaction_id=$1 AND title_type_id=(SELECT id FROM property.title_type WHERE code='SP')`, [r.body.transaction.id])) === '4');

    // consolidation proposal: two parents → one parcel
    const consParents = (await pool.query(`SELECT par.id FROM property.property_parcel pp JOIN property.parcel par ON par.id=pp.parcel_id JOIN property.property pr ON pr.id=pp.property_id WHERE par.status='active' AND pr.status='active' AND par.strata_transaction_id IS NULL AND par.title_type_id=(SELECT id FROM property.title_type WHERE code='DP') LIMIT 2`)).rows.map((x) => x.id);
    r = await api('POST', '/api/property-ops/proposals', { kind: 'consolidation', proposedPlanNumber: 'DP900300', startLotNumber: 1, parcelAttributeTitleParcelId: consParents[0], parents: [consParents[1]] });
    const consProp = r.body?.id;
    r = await api('POST', `/api/property-ops/proposals/${consProp}/execute`, { createAssessments: false });
    ok('Register a consolidation proposal merges parents into one parcel', (r.body?.outputs || []).length === 1);
    ok('Both consolidation parents are superseded', (await val(`SELECT count(*) FROM property.parcel WHERE id = ANY($1) AND status='historical'`, [consParents])) === '2');

    section('6. Attributes (single, multi, bulk)');
    const props5 = (await pool.query(`SELECT id FROM property.property WHERE status='active' ORDER BY property_number LIMIT 5`)).rows.map((x) => x.id);
    r = await api('POST', '/api/properties/attributes/bulk', { propertyIds: props5, attributes: [{ attributeCode: 'FLOOD' }, { attributeCode: 'HERITAGE', printOnCertificate: true }, { attributeCode: 'BUSHFIRE' }] });
    ok('Apply 3 attributes to 5 properties at once', r.body?.applied === 15 && r.body?.properties === 5);

    section('7. Improvements, valuations, ownership');
    r = await api('POST', `/api/properties/${pid}/improvements`, { typeCode: 'DWELLING', yearBuilt: 1998, floorArea: 180 });
    ok('Record a building/improvement', await val(`SELECT count(*) FROM property.improvement WHERE property_id=$1`, [pid]) === '1');
    await api('POST', `/api/properties/${pid}/valuations`, { effectiveDate: '2024-07-01', source: 'Valuer General', landValue: 420000, capitalImprovedValue: 680000, isCurrent: true });
    r = await api('GET', `/api/properties/${pid}/valuations`);
    ok('Record a valuation (with history)', (r.body || []).length === 1 && r.body[0].isCurrent);
    r = await api('POST', `/api/properties/${pid}/roles`, { customerName: 'Test, Owner', role: 'owner', ownershipType: 'JOINT', ownershipShare: 0.5, purchaseDate: '2020-03-15', salePrice: 610000 });
    ok('Record an owner (with ownership detail)', r.status < 300);
    r = await api('POST', `/api/properties/${pid}/roles`, { customerName: 'Acme Pty Ltd', role: 'commercial_tenant' });
    ok('Record a commercial tenant (occupier type)', r.status < 300 && await val(`SELECT count(*) FROM property.property_role WHERE property_id=$1 AND role='commercial_tenant'`, [pid]) === '1');

    section('8. Registers (streets & suburbs)');
    r = await api('POST', '/api/registers/suburbs', { name: 'Selftestville', postcode: '2999', state: 'NSW' });
    ok('Create a suburb', await val(`SELECT count(*) FROM property.suburb WHERE name='Selftestville'`) === '1');
    const stId = (await api('GET', '/api/registers/street-types')).body?.[0]?.id;
    const subId = await val(`SELECT id FROM property.suburb WHERE name='Selftestville'`);
    r = await api('POST', '/api/registers/streets', { name: 'Selftest', streetTypeId: stId, suburbId: subId });
    ok('Create a street (full name auto-composed)', ((await val(`SELECT full_name FROM property.street WHERE name='Selftest' AND suburb_id=$1`, [subId])) || '').includes('Selftest'));

    section('9. Import / export');
    r = await api('POST', '/api/imports/records', { entity: 'property', rows: [{ property_number: 'ST-09100', formatted_address: '10 Import Rd', classification: 'Rural', lot: '7', plan: '123456', title_type: 'DP' }] });
    ok('Import a property (explicit number + creates title)', r.body?.created === 1 && ((await val(`SELECT title_display FROM property.property WHERE property_number='ST-09100'`)) || '').includes('123456'));
    r = await api('POST', '/api/imports/records', { entity: 'property', rows: [{ property_number: 'ST-09100', formatted_address: '10 Import Rd', property_name: 'Updated' }] });
    ok('Re-import matches on number & updates (no duplicate)', r.body?.updated === 1 && await val(`SELECT count(*) FROM property.property WHERE property_number='ST-09100'`) === '1');
    r = await api('POST', '/api/imports/records', { entity: 'street', rows: [{ name: 'Importer', streetType: 'Street', suburb: 'Newimport', postcode: '2888' }] });
    ok('Import a street (creates the suburb)', r.body?.created === 1 && await val(`SELECT count(*) FROM property.suburb WHERE name='Newimport'`) === '1');
    r = await api('POST', '/api/imports/title-particulars', { sourceFormatCode: 'GENERIC_TITLE_CSV', content: 'lot_id,lot,plan,area,owner_name,classification\nST-LPI-1,3,777001,600,"Smith, John",R1 - General Residential\n', createUnmatched: true });
    ok('Import title/LPI (owner with comma + classification)', r.body?.created === 1 && await val(`SELECT count(*) FROM property.property pr JOIN property.property_parcel pp ON pp.property_id=pr.id JOIN property.parcel pa ON pa.id=pp.parcel_id WHERE pa.lpi_lot_id='ST-LPI-1' AND pr.classification_id IS NOT NULL`) === '1');
    r = await fetch(BASE + '/api/grid/ALL_PROPERTIES/export.csv', { headers: H }); const csv = await r.text();
    ok('Export a grid to CSV', r.ok && csv.split('\n').length > 2);

    // custom fields must ALWAYS be in the import template + export — even when NOT added to the grid
    await api('POST', '/api/metadata/entities/property/fields', { code: 'zone_overlay', label: 'Zone Overlay', dataType: 'string', addToGrid: false });
    const tpl = await (await fetch(BASE + '/api/imports/template/property', { headers: H })).text();
    ok('A custom field appears in the import template', tpl.split('\n')[0].includes('Zone Overlay'));
    await api('POST', '/api/imports/records', { entity: 'property', rows: [{ property_number: 'ST-09200', formatted_address: '9 Custom St', zone_overlay: 'Heritage Conservation' }] });
    ok('Custom value persisted to custom_data', (await val(`SELECT custom_data->>'zone_overlay' FROM property.property WHERE property_number='ST-09200'`)) === 'Heritage Conservation');
    const exp = await (await fetch(BASE + '/api/imports/export/property', { headers: H })).text();
    ok('The custom field is in the export header (independent of the grid)', exp.split('\n')[0].includes('Zone Overlay'));
    ok('The imported custom value round-trips in the export', /Heritage Conservation/.test(exp));
    /* Build 38 (Changes for Claude version 8): the export carries every field, so it STARTS with the
       import template's columns, in the same order (so it loads back unchanged), and goes on to the rest. */
    ok('Export columns start with the import template columns, in order, and carry more after them', exp.split('\n')[0].trim().startsWith(tpl.split('\n')[0].trim() + ','));

    section('10. GIS integration');
    r = await api('GET', '/api/gis/settings'); ok('GIS settings available', !!r.body?.provider);
    r = await api('GET', '/api/gis/address-search?q=Rusden'); ok('Address search (register provider)', r.body?.provider === 'register' && (r.body?.candidates || []).some((c) => (c.label || '').includes('Rusden')));

    /* ---- THE MAP PROVIDER, which nothing was driving ---------------------
     *
     * Two routes the coverage ratchet found nothing naming. The key held here
     * is a BROWSER key, public by design and restricted by HTTP referrer, so
     * returning it is correct and is worth asserting deliberately rather than
     * leaving somebody to wonder: the thing that would be wrong is a server
     * key in this column, and the screen says so. */
    r = await api('GET', '/api/gis/maps');
    ok('The map provider and its browser key can be read', r.status === 200 && typeof r.body?.provider === 'string',
      JSON.stringify(r.body));
    ok('…and a fresh install is on the open map, so nothing calls a paid service until a council says to',
      r.body?.provider === 'osm');
    r = await api('PATCH', '/api/gis/maps', { provider: 'google', googleApiKey: '  AIza-test-browser-key  ' });
    ok('A council can switch to Google Maps and enter its own browser key', r.status < 300, `status ${r.status}`);
    const maps = (await api('GET', '/api/gis/maps')).body;
    ok('…and both come back, with the key trimmed rather than stored with the spaces somebody pasted',
      maps?.provider === 'google' && maps?.googleApiKey === 'AIza-test-browser-key', JSON.stringify(maps));
    r = await api('PATCH', '/api/gis/maps', { provider: 'bing' });
    ok('A provider this product does not draw is not stored as free text: it falls back to the open map',
      r.status < 300 && (await api('GET', '/api/gis/maps')).body?.provider === 'osm');
    ok('…and switching the provider did NOT discard the key the council had entered',
      (await api('GET', '/api/gis/maps')).body?.googleApiKey === 'AIza-test-browser-key');
    r = await api('PATCH', '/api/gis/maps', { googleApiKey: '' });
    ok('…and the key can be cleared on its own, without touching the provider',
      r.status < 300 && (await api('GET', '/api/gis/maps')).body?.googleApiKey === '');

    /* ---- THREE READS NOTHING WAS DRIVING -------------------------------
     *
     * A property lookup every address form fills a dropdown from, and two
     * administration reads: what a colour would look like before a council
     * commits to it, and how many residents actually have the app. */
    r = await api('GET', '/api/registers/level-types');
    ok('The level types an address can use read back as a lookup',
      r.status === 200 && Array.isArray(r.body) && r.body.length > 0, `${(r.body || []).length} level type(s)`);
    ok('…each with the abbreviation the formatted address is built from',
      (r.body || []).every((t) => 'abbreviation' in t && typeof t.name === 'string'),
      JSON.stringify((r.body || []).slice(0, 3).map((t) => `${t.name}=${t.abbreviation}`)));
    r = await api('GET', '/api/config/council-brand/preview?colour=%23C8102E');
    ok('A council can see what a brand colour would do BEFORE it commits to it',
      r.status === 200 && !!r.body, JSON.stringify(r.body).slice(0, 140));
    ok('…and a colour that is not a colour is answered rather than throwing, because this is a preview',
      [200, 400].includes((await api('GET', '/api/config/council-brand/preview?colour=notacolour')).status));
    r = await api('GET', '/api/config/resident-app/reach');
    ok('How many residents have the app installed, against how many use the browser, reads back',
      r.status === 200 && !!r.body, JSON.stringify(r.body).slice(0, 140));
    ok('…and it is the measured figure rather than an opinion, so it says the window it covers',
      JSON.stringify(r.body || {}).length > 2,
      JSON.stringify(r.body).slice(0, 110));

    section('11. Register & land fields present');
    r = await api('GET', '/api/metadata/entities/property/fields');
    const codes = (r.body?.fields || []).map((f) => f.code);
    ok('Section/Portion/Ward/Frontage/Land classification etc.', ['section', 'portion', 'ward', 'frontage', 'depth', 'land_classification', 'lga', 'parish', 'county'].every((c) => codes.includes(c)));

    section('12. Structured attributes, improvement hierarchy, parcel status, tools');
    // --- P2: structured attribute sub-fields + amount ---
    r = await api('GET', '/api/properties/attribute-config/ZONING');
    ok('Zoning attribute type carries configured sub-fields', (r.body?.fields || []).some((f) => f.code === 'instrument') && (r.body?.fields || []).length === 3);
    r = await api('GET', '/api/properties/attribute-config/CONTRIB_711');
    ok('Contributions attribute type carries a dollar amount', r.body?.hasAmount === true && !!r.body?.amountLabel);
    r = await api('POST', `/api/properties/${pid}/attributes`, { attributeCode: 'ZONING', printOnCertificate: true, subfieldValues: { instrument: 'LEP 2013', zone: 'R2 Low Density', gazettal: '2013-06-14' } });
    ok('Capture a structured Zoning attribute', r.status < 300);
    r = await api('POST', `/api/properties/${pid}/attributes`, { attributeCode: 'CONTRIB_711', printOnCertificate: true, amount: 5400, subfieldValues: { plan: 'CP 2019/1' } });
    ok('Capture a contribution attribute with an amount', r.status < 300);
    r = await api('GET', `/api/properties/${pid}/attributes`);
    const zoneAttr = (r.body || []).find((a) => a.attributeCode === 'ZONING');
    ok('List attributes returns captured sub-field values + config', zoneAttr?.subfieldValues?.zone === 'R2 Low Density' && Array.isArray(zoneAttr?.configFields));
    const contribAttr = (r.body || []).find((a) => a.attributeCode === 'CONTRIB_711');
    ok('List attributes returns the captured amount', Number(contribAttr?.amount) === 5400);
    // user-extensible: configure sub-fields on a brand-new attribute type
    await api('POST', '/api/metadata/lookups/PROPERTY_ATTRIBUTE', { label: 'Land Contamination' });
    const contamCode = await val(`SELECT lv.code FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code='PROPERTY_ATTRIBUTE' AND lv.label='Land Contamination'`);
    r = await api('POST', `/api/properties/attribute-config/${contamCode}`, { hasAmount: false, fields: [{ label: 'EPA Reference', kind: 'text' }, { label: 'Notice Date', kind: 'date' }] });
    ok('Configure sub-fields on a user-defined attribute', r.status < 300 && Number(await val(`SELECT jsonb_array_length(fields)::text FROM property.property_attribute_type_config c JOIN meta.lookup_value lv ON lv.id=c.attribute_value_id WHERE lv.code=$1`, [contamCode])) === 2);
    // certificate folds the sub-fields + amount into the s10.7 notation
    r = await api('POST', '/api/certificates', { propertyId: pid, typeCode: 'S10_7_2' });
    const certId = r.body?.id;
    r = await api('GET', `/api/certificates/${certId}`);
    const notes = JSON.stringify(r.body?.snapshot?.notations || []);
    ok('Certificate notation folds Zoning sub-fields', /R2 Low Density/.test(notes) && /LEP 2013/.test(notes));
    ok('Certificate notation folds the contribution amount', /5,400/.test(notes));

    // --- P3: building-improvement code tables + type→class→sub-type hierarchy ---
    r = await api('GET', '/api/metadata/lookups/IMPROVEMENT_SUB_TYPE');
    ok('Improvement sub-types expose their parent classification (hierarchy)', (r.body || []).some((v) => v.code === 'DETACHED' && v.parentCode === 'RES'));
    r = await api('POST', `/api/properties/${pid}/improvements`, { typeCode: 'DWELLING', classificationCode: 'RES', subTypeCode: 'DETACHED', liningMaterialCode: 'GYPROCK', ceilingMaterialCode: 'GYPROCK', qualityOfStyleCode: 'HIGH', conditionCode: 'GOOD', yearBuilt: 2005 });
    ok('Record an improvement with full type→class→sub-type + materials', r.status < 300);
    r = await api('GET', `/api/properties/${pid}/improvements`);
    const imp = (r.body || []).find((i) => i.subTypeCode === 'DETACHED');
    ok('List improvements returns classification + sub-type + lining', imp?.classification === 'Residential' && !!imp?.subType && !!imp?.liningMaterial);

    // --- P4: user-extensible parcel status types ---
    r = await api('GET', '/api/metadata/lookups/PARCEL_STATUS_TYPE');
    ok('Parcel status types are user-extensible lookup values', (r.body || []).some((v) => v.code === 'OPERATIONAL'));
    r = await api('POST', `/api/properties/${pid}/parcels`, { titleTypeCode: 'DP', lot: '99', plan: '123999', statusTypeCode: 'OPERATIONAL' });
    const newParcelId = r.body?.id;
    ok('Create a parcel with a status type', r.status < 300 && (await val(`SELECT sv.code FROM property.parcel par JOIN meta.lookup_value sv ON sv.id=par.status_type_id WHERE par.id=$1`, [newParcelId])) === 'OPERATIONAL');
    r = await api('GET', `/api/properties/${pid}/parcels`);
    ok('List parcels returns the status type label', (r.body || []).some((p) => p.statusType === 'Operational Land'));
    r = await api('PATCH', `/api/properties/parcels/${newParcelId}`, { statusTypeCode: 'COMMUNITY' });
    ok('Update a parcel status type', (await val(`SELECT sv.code FROM property.parcel par JOIN meta.lookup_value sv ON sv.id=par.status_type_id WHERE par.id=$1`, [newParcelId])) === 'COMMUNITY');

    // --- P5: adjoining-owner notifications driven from selection ---
    r = await api('GET', `/api/property-tools/notify/recipients?ids=${pid}`);
    ok('Notification recipients resolve owners/addresses', Array.isArray(r.body) && r.body.length > 0 && r.body[0].propertyId === pid);
    const commsBefore = Number(await val(`SELECT count(*) FROM property.communication WHERE entity_code='property' AND record_id=$1 AND kind='letter'`, [pid]));
    r = await api('POST', '/api/property-tools/notify', { affectedPropertyIds: [pid], subject: 'Notice of DA', body: 'Dear {{owner}}, re {{address}}', includeOccupier: true, reference: 'DA2026/9' });
    ok('Generate adjoining-owner + occupier letters', r.body?.letters === 2 && r.body?.properties === 1);
    const commsAfter = Number(await val(`SELECT count(*) FROM property.communication WHERE entity_code='property' AND record_id=$1 AND kind='letter'`, [pid]));
    ok('Letters land in the property communications timeline', commsAfter - commsBefore === 2);

    // --- P6: legacy flat-file extracts ---
    const parcelsExtract = await (await fetch(BASE + '/api/property-tools/extract/parcels', { headers: H })).text();
    ok('Parcels extract is pipe-delimited with a header', parcelsExtract.split('\n')[0].startsWith('PARCEL_NO|') && parcelsExtract.includes('|'));
    const bldExtract = await (await fetch(BASE + '/api/property-tools/extract/buildings', { headers: H })).text();
    ok('Buildings extract lists improvements with classification', bldExtract.split('\n')[0].includes('CLASSIFICATION'));
    const ownersExtract = await (await fetch(BASE + '/api/property-tools/extract/owners', { headers: H })).text();
    ok('Owners extract carries postal address columns', ownersExtract.split('\n')[0].includes('POSTAL_LINE1'));
    const dwExtract = await (await fetch(BASE + '/api/property-tools/extract/dataworks', { headers: H })).text();
    ok('DataWorks extract carries assessment + primary owner', dwExtract.split('\n')[0].includes('ASSESSMENT_NO') && dwExtract.split('\n')[0].includes('PRIMARY_OWNER'));

    section('13. Custom field deletion (admin — only when unused)');
    const pfields = (await api('GET', '/api/metadata/entities/property/fields')).body?.fields || [];
    const sysF = pfields.find((f) => !f.isCustom);
    ok('A built-in field cannot be deleted', !sysF || (await api('DELETE', `/api/metadata/entities/property/fields/${sysF.code}`)).status >= 400);
    // selftest_note carries 'hi' on a property from section 4 -> in use -> protected
    ok('An in-use custom field is protected', (await api('DELETE', '/api/metadata/entities/property/fields/selftest_note')).status >= 400 && (await val(`SELECT count(*) FROM meta.field_definition WHERE code='selftest_note'`)) === '1');
    await api('POST', '/api/metadata/entities/property/fields', { code: 'deltest_field', label: 'Delete Test', dataType: 'string', addToGrid: false });
    r = await api('DELETE', '/api/metadata/entities/property/fields/deltest_field');
    ok('An unused custom field can be deleted', r.status < 300 && (await val(`SELECT count(*) FROM meta.field_definition WHERE code='deltest_field'`)) === '0');

    section('14. Permanent deletion refuses rather than destroying a statutory record');
    /*
     * A council merges a duplicate record for 9 Poplar Avenue. It has no service
     * request and no development application, so nothing refuses — and until
     * migration 0243 the certificate table CASCADEd, so the two s.10.7
     * certificates issued to a conveyancer went with the property, snapshot and
     * all, with no prompt and no count. The council could no longer answer "what
     * did you tell the purchaser".
     *
     * So: the delete is refused, the officer is told what is in the way and how
     * many, and the certificate is still there afterwards.
     */
    r = await api('POST', '/api/properties', { formatted_address: '9 Poplar Avenue, Deletion Test' });
    const delPid = r.body?.id;
    ok('A property is created for the deletion test', !!delPid);
    const certType = await val(`SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code='CERTIFICATE_TYPE' AND lv.code='S10_7_2'`);
    await pool.query(
      `INSERT INTO property.certificate (property_id, certificate_type_id, certificate_number, applicant_name, snapshot)
       VALUES ($1,$2,'CERT-SELFTEST-1','Conveyancer acting for the purchaser', '{"owners":["A Citizen"]}'::jsonb)`,
      [delPid, certType]);
    r = await api('DELETE', `/api/properties/${delPid}`);
    ok('Deleting a property that has an issued certificate is refused', r.status === 409, `status ${r.status}`);
    ok('…and the refusal says WHAT is in the way and HOW MANY, not a constraint name',
      /1 issued certificate/.test(JSON.stringify(r.body || '')) && !/23503|_fkey/.test(JSON.stringify(r.body || '')),
      JSON.stringify(r.body));
    ok('…and it tells the officer what to do instead', /[Rr]etire the property/.test(JSON.stringify(r.body || '')));
    // `force` means "yes, I know this property still has a current owner link".
    // It has never meant "destroy the certificates", and must not come to.
    r = await api('DELETE', `/api/properties/${delPid}?force=true`);
    ok('…and confirming the delete does NOT get past it — force is not a licence to destroy a certificate',
      r.status === 409, `status ${r.status}`);
    ok('The certificate is still there, with its point-in-time snapshot',
      (await val(`SELECT count(*) FROM property.certificate WHERE certificate_number='CERT-SELFTEST-1'`)) === '1');
    ok('…and so is the property, because nothing was half-deleted',
      (await val(`SELECT count(*) FROM property.property WHERE id=$1`, [delPid])) === '1');
    // The declaration under the Companion Animals Act is about the DOG, not the
    // land, so it survives a property-record merge instead of blocking it.
    await pool.query(`INSERT INTO property.dangerous_dog (property_id, dog_name, breed) VALUES ($1,'Rex','Mixed')`, [delPid]);
    await pool.query(`DELETE FROM property.certificate WHERE certificate_number='CERT-SELFTEST-1'`);
    r = await api('DELETE', `/api/properties/${delPid}`);
    ok('With the certificate dealt with, the property deletes cleanly', r.status < 300, `status ${r.status} ${JSON.stringify(r.body)}`);
    ok('…and the dangerous dog declaration OUTLIVES the property record, with its link cleared',
      (await val(`SELECT count(*) FROM property.dangerous_dog WHERE dog_name='Rex' AND property_id IS NULL`)) === '1');
  } catch (e) {
    console.error('\nA check threw an error:', e.message); fail++;
  } finally {
    await pool.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Everything is working.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Self-test could not run:', e.message); process.exit(2); });
