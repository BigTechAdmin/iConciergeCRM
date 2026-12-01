/* =============================================================================
 * hubtest.js: the property as the hub, one name and address register, the land
 * registry's address, and rating reviews (migration 0342; M04 WP14.01, WP14.02,
 * WP14.04, WP14.05, WP14.07).
 *
 * Routes this suite names:
 *   GET   /api/hub/properties/:id/summary
 *   GET   /api/hub/addresses
 *   POST  /api/hub/addresses/registry
 *   POST  /api/hub/addresses/check
 *   PATCH /api/hub/addresses/:propertyId/accept
 *   GET   /api/nar/customers/:id/roles
 *   GET   /api/nar/:kind/:id/matches
 *   POST  /api/nar/:kind/:id/link
 *   GET   /api/rating-reviews
 *   POST  /api/rating-reviews
 *   PATCH /api/rating-reviews/:id
 *   GET   /api/rating-reviews/settings
 *   PATCH /api/rating-reviews/settings
 *   POST  /api/planning/applications/:id/determine
 *   PUT   /api/pools/:id
 *   GET   /api/planning/types
 *   POST  /api/planning/types
 *   GET   /api/planning/applications/:id
 *   PATCH /api/config/council-identity
 *   POST  /api/integration/clients
 *   POST  /api/integration/token
 *   POST  /api/integration/citizens/verify
 *   GET   /api/integration/citizens/:linkId/application-types
 *   POST  /api/integration/citizens/:linkId/applications
 *   GET   /api/integration/citizens/:linkId/applications
 *   GET   /api/trust
 *   POST  /api/trust
 *   POST  /api/trust/sync
 *   PATCH /api/trust/:id/close
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_DB = 'lgerp_hubtest';
const PORT = 4253;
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
  console.log('LGERP property hub self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' },
      stdio: process.env.HUB_API_LOG ? ['ignore', fs.openSync(process.env.HUB_API_LOG, 'w'), fs.openSync(process.env.HUB_API_LOG, 'a')] : 'ignore' });
  let up = false;
  for (let i = 0; i < 180 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const val = async (q, p = []) => { const r = await one(q, p); return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);

    /* A property with a current owner, an active assessment and a parcel. */
    const P = await one(`SELECT p.id, p.formatted_address AS addr, r.customer_id AS owner, a.id AS assess, pp.parcel_id AS parcel
                           FROM property.property p
                           JOIN property.property_role r ON r.property_id=p.id AND r.is_current
                           JOIN property.rate_assessment a ON a.property_id=p.id AND a.is_active
                           JOIN property.property_parcel pp ON pp.property_id=p.id
                          WHERE p.formatted_address IS NOT NULL AND p.status='active' ORDER BY p.property_number LIMIT 1`);
    ok('The sample council has a property with an owner, an assessment and a parcel', !!P?.id, P?.addr);

    /* Things that hang off it, one in each module. */
    await tdb.query(`INSERT INTO property.animal (animal_number, species, name, customer_id, property_id, status) VALUES ('HUB-A1','dog','Biscuit',$1,$2,'active')`, [P.owner, P.id]);
    await tdb.query(`INSERT INTO property.pool (pool_number, property_id, status) VALUES ('HUB-P1',$1,'active')`, [P.id]);
    const daType = await val(`SELECT id FROM property.da_application_type WHERE code='DA'`);
    const ocType = await val(`SELECT id FROM property.da_application_type WHERE code='OC'`);
    const da1 = await val(`INSERT INTO property.da_application (application_number, type_id, property_id, description, number_of_dwellings, estimated_cost, lodged_date)
                           VALUES ('HUB-DA1',$1,$2,'Two dwellings and demolition',2,650000,current_date) RETURNING id`, [daType, P.id]);
    const da2 = await val(`INSERT INTO property.da_application (application_number, type_id, property_id, description, estimated_cost, lodged_date)
                           VALUES ('HUB-DA2',$1,$2,'Garden shed',8000,current_date) RETURNING id`, [daType, P.id]);
    const oc1 = await val(`INSERT INTO property.da_application (application_number, type_id, property_id, description, lodged_date)
                           VALUES ('HUB-OC1',$1,$2,'Occupation certificate for the dwellings',current_date) RETURNING id`, [ocType, P.id]);

    section('1. Everything held about one property, on one page (WP14.02)');
    let r = await api('GET', `/api/hub/properties/${P.id}/summary`, null, gloria);
    ok('The summary opens', r.status === 200, msgOf(r));
    const sec = (k) => r.body?.sections?.find((s) => s.key === k);
    ok('It names the property', r.body?.property?.id === P.id && r.body.property.address === P.addr);
    ok('Owners are there, with the current owner first', sec('owners')?.current >= 1 && sec('owners').rows[0].customerId === P.owner);
    ok('Rates are there, with the active assessment and its balance', sec('rates')?.current >= 1 && sec('rates').amount != null);
    ok('The applications on it are there, undetermined ones counted as current', sec('planning')?.total >= 3 && sec('planning').current >= 3);
    ok('The animal is there', sec('animals')?.rows?.some((x) => x.ref === 'HUB-A1'));
    ok('The pool is there', sec('pools')?.rows?.some((x) => x.ref === 'HUB-P1'));
    ok('Every module the administrator can open has a section, even when it is empty',
      ['owners', 'rates', 'planning', 'permits', 'animals', 'infringements', 'orders', 'pools', 'firesafety', 'premises', 'leases', 'water', 'debtors', 'trust'].every((k) => !!sec(k)),
      (r.body?.sections || []).map((s) => s.key).join(','));
    ok('Each section says where to open it', r.body.sections.every((s) => typeof s.nav === 'string' && s.nav.length > 0));
    ok('Nothing is withheld from the administrator', Array.isArray(r.body.withheld) && r.body.withheld.length === 0);
    r = await api('GET', `/api/hub/properties/00000000-0000-0000-0000-000000000000/summary`, null, gloria);
    ok('A property that does not exist is a 404', r.status === 404);
    r = await api('GET', `/api/hub/properties/not-a-uuid/summary`, null, gloria);
    ok('Something that is not a property id is a 400', r.status === 400);

    /* An officer who can open Property and Rates, and nothing else. */
    const narrow = (await api('POST', '/api/roles', { name: 'Hub property officer', permissions: ['property.view', 'rates.view', 'customers.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'hubprop', password: 'copper-kettle-marigold-4', displayName: 'Hub Property', roleId: narrow, mustChangePassword: false }, gloria);
    const prop = (await api('POST', '/api/auth/login', { username: 'hubprop', password: 'copper-kettle-marigold-4' })).body?.token;
    r = await api('GET', `/api/hub/properties/${P.id}/summary`, null, prop);
    ok('A property officer opens the same summary', r.status === 200, msgOf(r));
    const keys = (r.body?.sections || []).map((s) => s.key);
    ok('…with owners and rates', keys.includes('owners') && keys.includes('rates'));
    ok('…and no section for a module their role does not open, not even an empty one', !keys.includes('animals') && !keys.includes('pools') && !keys.includes('planning') && !keys.includes('debtors'), keys.join(','));
    ok('…and the summary names what was left out, so "no animals" is never implied', r.body.withheld.includes('Animals') && r.body.withheld.includes('Swimming pools'));
    ok('…and no row of a withheld module is anywhere in the response', !/HUB-A1|HUB-P1|HUB-DA1/.test(JSON.stringify(r.body)));

    section('2. One name and address register: creditors and employees (WP14.01, WP14.05)');
    const org = await val(`INSERT INTO property.customer (full_name, kind, abn, email, is_active) VALUES ('Hub Plumbing Pty Ltd','organisation','51 824 753 556','accounts@hubplumbing.example',true) RETURNING id`);
    const cr = await val(`INSERT INTO property.ap_creditor (creditor_number, name, abn, email, bank_bsb, bank_account) VALUES ('HUB-C1','Hub Plumbing','51824753556','ap@hubplumbing.example','062-000','12345678') RETURNING id`);
    const person = await val(`INSERT INTO property.customer (full_name, kind, email, is_active) VALUES ('Harriet Hub','person','harriet.hub@example.com',true) RETURNING id`);
    const emp = await val(`INSERT INTO property.employee (employee_number, first_name, last_name, email, tfn) VALUES ('HUB-E1','Harriet','Hub','Harriet.Hub@example.com','123456782') RETURNING id`);
    /* The same ABN held twice is not linked automatically. */
    await tdb.query(`INSERT INTO property.customer (full_name, kind, abn, is_active) VALUES ('Twin A','organisation','11 111 111 111',true), ('Twin B','organisation','11111111111',true)`);
    const crTwin = await val(`INSERT INTO property.ap_creditor (creditor_number, name, abn) VALUES ('HUB-C2','Twin','11111111111') RETURNING id`);
    /* The migration is written to be run again; running it again links what it can. */
    await tdb.query(fs.readFileSync(path.join(__dirname, 'migrations', '0342_name_address_register_and_property_hub.sql'), 'utf8'));
    ok('The migration runs again without error', true);
    ok('A creditor whose ABN one organisation holds is linked to it, however the ABN is spaced',
      await val(`SELECT customer_id FROM property.ap_creditor WHERE id=$1`, [cr]) === org);
    ok('An employee whose email one person holds is linked, whatever the case of the email',
      await val(`SELECT customer_id FROM property.employee WHERE id=$1`, [emp]) === person);
    ok('A creditor whose ABN two organisations hold is left for an officer', await val(`SELECT customer_id FROM property.ap_creditor WHERE id=$1`, [crTwin]) === null);

    r = await api('GET', `/api/nar/creditor/${crTwin}/matches`, null, gloria);
    ok('The officer is offered both organisations with that ABN', r.status === 200 && r.body.candidates.filter((c) => c.matchedOn.includes('ABN')).length === 2, msgOf(r));
    ok('…and never the bank details', !/062-000|12345678/.test(JSON.stringify(r.body)));
    const twinA = r.body.candidates.find((c) => c.name === 'Twin A');
    r = await api('POST', `/api/nar/creditor/${crTwin}/link`, { customerId: twinA.id }, gloria);
    ok('…and links one', r.status === 201 || r.status === 200, msgOf(r));
    ok('…which the creditor now points at', await val(`SELECT customer_id FROM property.ap_creditor WHERE id=$1`, [crTwin]) === twinA.id);
    r = await api('GET', `/api/nar/employee/${emp}/matches`, null, gloria);
    ok('An employee\'s link shows who they are on the register', r.status === 200 && r.body.linked?.id === person);
    ok('…and never the tax file number', !/123456782/.test(JSON.stringify(r.body)));
    const merged = await val(`INSERT INTO property.customer (full_name, kind, is_active, merged_into_id) VALUES ('Old Twin','organisation',true,$1) RETURNING id`, [twinA.id]);
    r = await api('POST', `/api/nar/creditor/${crTwin}/link`, { customerId: merged }, gloria);
    ok('A record merged into another cannot be linked', r.status === 400, msgOf(r));
    r = await api('POST', `/api/nar/payee/${crTwin}/link`, { customerId: org }, gloria);
    ok('Only creditors and employees are linked here', r.status === 400);

    r = await api('POST', `/api/nar/creditor/${cr}/link`, { customerId: null }, prop);
    ok('An officer without finance.edit cannot change a creditor\'s link', r.status === 403);
    r = await api('GET', `/api/nar/creditor/${cr}/matches`, null, prop);
    ok('…nor open the creditor\'s matches without finance.view', r.status === 403);

    /* Make the organisation an owner too, so its roles span modules. */
    r = await api('GET', `/api/nar/customers/${org}/roles`, null, gloria);
    ok('A person\'s roles across the council are listed', r.status === 200 && r.body.roles.some((x) => x.key === 'creditor' && x.rows.some((y) => y.ref === 'HUB-C1')), msgOf(r));
    r = await api('GET', `/api/nar/customers/${P.owner}/roles`, null, gloria);
    ok('The owner shows as owner and as animal owner', r.body.roles.some((x) => x.key === 'owner') && r.body.roles.some((x) => x.key === 'animal'));
    r = await api('GET', `/api/nar/customers/${P.owner}/roles`, null, prop);
    ok('A property officer sees the ownership but not the animal', r.status === 200 && r.body.roles.some((x) => x.key === 'owner') && !r.body.roles.some((x) => x.key === 'animal'));
    r = await api('GET', `/api/nar/customers/${person}/roles`, null, prop);
    ok('…and not that a person is an employee', r.status === 200 && !r.body.roles.some((x) => x.key === 'employee'));

    section('3. The land registry\'s address (WP14.04)');
    const pn = await one(`SELECT parcel_number, lpi_lot_id FROM property.parcel WHERE id=$1`, [P.parcel]);
    const key = pn.lpi_lot_id || pn.parcel_number;
    /* Written differently but the same address: abbreviations, case, commas. */
    const same = String(P.addr).toUpperCase().replace(/\bSTREET\b/, 'ST').replace(/\bAVENUE\b/, 'AVE').replace(/\bROAD\b/, 'RD').replace(/,/g, '');
    r = await api('POST', '/api/hub/addresses/registry', { rows: [{ parcel: key, address: same }, { parcel: 'NO-SUCH-LOT', address: '1 Nowhere Rd' }], source: 'hubtest' }, gloria);
    ok('Registry addresses load against the parcels', r.status === 201 || r.status === 200, msgOf(r));
    ok('…a line naming no parcel is reported back, not dropped', r.body.unmatchedCount === 1 && r.body.unmatched[0].parcel === 'NO-SUCH-LOT');
    ok('The same address written another way matches', await val(`SELECT state FROM property.address_alignment WHERE property_id=$1`, [P.id]) === 'matched', same);
    await tdb.query(`UPDATE property.parcel SET registry_address=$2 WHERE id=$1`, [P.parcel, '999 ' + String(P.addr).replace(/^\S+\s/, '')]);
    r = await api('POST', '/api/hub/addresses/check', { propertyId: P.id }, gloria);
    ok('A different house number is a difference', r.status === 201 && r.body.counts.mismatch === 1, msgOf(r));
    const al = await one(`SELECT state, differences FROM property.address_alignment WHERE property_id=$1`, [P.id]);
    ok('…which says what differs, in words', al.state === 'mismatch' && al.differences.some((d) => /^Number: .*999 in the land registry/.test(d)), JSON.stringify(al.differences));
    r = await api('GET', '/api/hub/addresses', null, gloria);
    ok('It is on the list of differences', r.status === 200 && r.body.rows.some((x) => x.propertyId === P.id));
    r = await api('GET', `/api/hub/properties/${P.id}/summary`, null, gloria);
    ok('…and on the property\'s summary', r.body.address?.state === 'mismatch');
    r = await api('PATCH', `/api/hub/addresses/${P.id}/accept`, { reason: '' }, gloria);
    ok('A difference cannot be accepted without a reason', r.status === 400);
    r = await api('PATCH', `/api/hub/addresses/${P.id}/accept`, { reason: 'Corner lot, registry uses the other frontage' }, gloria);
    ok('…and is accepted with one', r.status === 200, msgOf(r));
    await api('POST', '/api/hub/addresses/check', {}, gloria);
    ok('An accepted difference stays accepted when compared again', await val(`SELECT state FROM property.address_alignment WHERE property_id=$1`, [P.id]) === 'accepted');
    await tdb.query(`UPDATE property.parcel SET registry_address=$2 WHERE id=$1`, [P.parcel, '998 ' + String(P.addr).replace(/^\S+\s/, '')]);
    await api('POST', '/api/hub/addresses/check', { propertyId: P.id }, gloria);
    ok('…but is asked about again when the registry address changes', await val(`SELECT state FROM property.address_alignment WHERE property_id=$1`, [P.id]) === 'mismatch');
    r = await api('POST', '/api/hub/addresses/registry', { rows: [{ parcel: key, address: 'x' }] }, prop);
    ok('Loading registry addresses needs property.edit', r.status === 403);

    section('4. Rating reviews raised by decisions (WP14.07)');
    const determine = (id, body) => api('POST', `/api/planning/applications/${id}/determine`, body, gloria);
    r = await determine(da1, { determination: 'approved' });
    ok('Two dwellings worth $650,000 are approved', r.status === 201 || r.status === 200, msgOf(r));
    let rv = await one(`SELECT * FROM property.rating_review WHERE source_id=$1`, [da1]);
    ok('…and the rating team is asked to review the property', rv && rv.status === 'open' && rv.property_id === P.id && rv.assessment_id === P.assess);
    ok('…saying why, in the officer\'s terms', /HUB-DA1/.test(rv.reason) && /2 dwellings/.test(rv.reason) && /\$650,000/.test(rv.reason), rv.reason);
    ok('…as a development consent', rv.source === 'planning');
    r = await determine(da2, { determination: 'approved' });
    ok('A garden shed is approved', r.status === 201 || r.status === 200, msgOf(r));
    ok('…and asks nobody, being below the threshold and adding no dwelling', Number(await val(`SELECT count(*) FROM property.rating_review WHERE source_id=$1`, [da2])) === 0);
    r = await determine(oc1, { determination: 'approved' });
    ok('An occupation certificate always asks, as a building certificate', (await one(`SELECT source FROM property.rating_review WHERE source_id=$1`, [oc1]))?.source === 'building', msgOf(r));
    await tdb.query(`UPDATE property.da_application SET description=description||'.' WHERE id=$1`, [da1]);
    await tdb.query(`UPDATE property.da_application SET determination='approved' WHERE id=$1`, [da1]);
    ok('Saving the same determination again does not ask twice', Number(await val(`SELECT count(*) FROM property.rating_review WHERE source_id=$1`, [da1])) === 1);

    const pool = await val(`SELECT id FROM property.pool WHERE pool_number='HUB-P1'`);
    r = await api('PUT', `/api/pools/${pool}`, { status: 'filled_in', ceasedOn: new Date().toISOString().slice(0, 10) }, gloria);
    ok('A pool is filled in', r.status === 200, msgOf(r));
    rv = await one(`SELECT * FROM property.rating_review WHERE source='pool' AND source_id=$1`, [pool]);
    ok('…and the rating team is asked', rv?.status === 'open' && /HUB-P1 was filled in/.test(rv.reason), rv?.reason);

    r = await api('GET', '/api/rating-reviews/settings', null, gloria);
    ok('The review settings start at a $100,000 threshold with both triggers on', r.status === 200 && Number(r.body.costThreshold) === 100000 && r.body.onPlanning && r.body.onPools, JSON.stringify(r.body));
    r = await api('PATCH', '/api/rating-reviews/settings', { onPools: false }, prop);
    ok('Changing them needs rates.config', r.status === 403);
    r = await api('PATCH', '/api/rating-reviews/settings', { costThreshold: -5 }, gloria);
    ok('A negative threshold is refused', r.status === 400);
    r = await api('PATCH', '/api/rating-reviews/settings', { onPools: false }, gloria);
    ok('Pool reviews are turned off, and the threshold left as it was', r.status === 200 && r.body.onPools === false && Number(r.body.costThreshold) === 100000);
    await tdb.query(`INSERT INTO property.pool (pool_number, property_id, status) VALUES ('HUB-P2',$1,'active')`, [P.id]);
    await tdb.query(`UPDATE property.pool SET status='removed', ceased_on=current_date WHERE pool_number='HUB-P2'`);
    ok('A council that does not want pool reviews can turn them off', Number(await val(`SELECT count(*) FROM property.rating_review r JOIN property.pool p ON p.id=r.source_id WHERE p.pool_number='HUB-P2'`)) === 0);

    r = await api('GET', '/api/rating-reviews', null, gloria);
    ok('The open reviews are listed for the rating team', r.status === 200 && r.body.filter((x) => x.propertyId === P.id).length >= 3);
    r = await api('GET', `/api/hub/properties/${P.id}/summary`, null, gloria);
    ok('…and shown on the property\'s summary', r.body.ratingReviews.length >= 3);
    r = await api('POST', '/api/rating-reviews', { propertyId: P.id, reason: 'Granny flat seen on aerial imagery' }, gloria);
    ok('An officer can ask for a review by hand', (r.status === 201 || r.status === 200) && !!r.body.id, msgOf(r));
    const manual = r.body.id;
    r = await api('PATCH', `/api/rating-reviews/${manual}`, { status: 'changed' }, gloria);
    ok('A review cannot be closed without saying what was decided', r.status === 400);
    r = await api('PATCH', `/api/rating-reviews/${manual}`, { status: 'no_change', outcome: 'Inspected: a garden studio, no dwelling' }, gloria);
    ok('…and closes with it', r.status === 200, msgOf(r));
    r = await api('PATCH', `/api/rating-reviews/${manual}`, { status: 'changed', outcome: 'again' }, gloria);
    ok('A closed review cannot be closed again', r.status === 400);
    let bad = null; try { await tdb.query(`UPDATE property.rating_review SET status='changed' WHERE id=$1`, [rv.id]); } catch (e) { bad = e; }
    ok('The database refuses a review closed with no outcome, whatever wrote it', !!bad);

    r = await api('PATCH', `/api/rating-reviews/${rv.id}`, { status: 'changed', outcome: 'x y z' }, prop);
    ok('Reading the reviews is rates.view; closing one needs rates.edit', r.status === 403);
    r = await api('GET', '/api/rating-reviews', null, prop);
    ok('…which a rates reader can list', r.status === 200);
    r = await api('GET', '/api/rating-reviews', null, null);
    ok('Nobody signed out can read them', r.status === 401);

    ok('Every change to a review is in the audit trail, attributed',
      Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='rating_review' AND changed_by IS NOT NULL`)) >= 2);
    ok('Every accepted address difference is too',
      Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='address_alignment' AND changed_by IS NOT NULL`)) >= 1);

    section('5. WA application types and a clock in business days (WP14.12)');
    r = await api('GET', '/api/planning/types', null, gloria);
    let types = r.body || [];
    const T = (code) => types.find((t) => t.code === code);
    ok('The WA types are there for every council', ['WA-DA', 'WA-BPC', 'WA-BPU', 'WA-DEM', 'WA-OP', 'WA-BAC'].every((c) => !!T(c)), (r.body || []).map((t) => t.code).join(','));
    ok('…switched off for a NSW council, with the NSW types on', T('WA-BPC').isActive === false && T('CDC').isActive === true && T('CDC').jurisdiction === 'NSW');
    ok('A certified WA building permit is 10 business days', T('WA-BPC').statutoryDays === 10 && T('WA-BPC').daysBasis === 'business' && /Building Act 2011/.test(T('WA-BPC').legislation));
    ok('An uncertified one is 25 business days', T('WA-BPU').statutoryDays === 25 && T('WA-BPU').daysBasis === 'business');
    ok('A WA development approval is 60 days, 90 once advertised, and may be treated as refused if late',
      T('WA-DA').statutoryDays === 60 && T('WA-DA').advertisedDays === 90 && T('WA-DA').daysBasis === 'calendar' && T('WA-DA').deemedRefusal === true);
    r = await api('PATCH', '/api/config/council-identity', { jurisdiction: 'WA' }, gloria);
    ok('The council becomes a WA council', r.status === 200, msgOf(r));
    r = await api('GET', '/api/planning/types', null, gloria); types = r.body || [];
    ok('…and offers the WA types, not the NSW ones', T('WA-BPC').isActive === true && T('WA-DA').isActive === true && T('CDC').isActive === false && T('MOD').isActive === false);
    ok('…except a NSW type an open application still uses', T('DA').isActive === (Number(await val(`SELECT count(*) FROM property.da_application a JOIN property.da_application_type t ON t.id=a.type_id WHERE t.code='DA' AND a.determination_date IS NULL`)) > 0));

    /* A building permit lodged a working week ago: five business days gone. */
    const bpc = await val(`SELECT id FROM property.da_application_type WHERE code='WA-BPC'`);
    const monday = await val(`SELECT (date_trunc('week', current_date) - interval '7 days')::date::text`);
    const bp = await val(`INSERT INTO property.da_application (application_number, type_id, property_id, description, lodged_date, statutory_days)
                          VALUES ('HUB-BP1',$1,$2,'Patio',$3::date,10) RETURNING id`, [bpc, P.id, monday]);
    ok('An application takes its type\'s way of counting', await val(`SELECT days_basis FROM property.da_application WHERE id=$1`, [bp]) === 'business');
    const expectBiz = Number(await val(`SELECT property.business_days_between($1::date, current_date, NULL)`, [monday]));
    r = await api('GET', `/api/planning/applications/${bp}`, null, gloria);
    const app = r.body?.application || r.body;
    ok('…and its clock counts business days from the day after lodgement',
      r.status === 200 && Number(app.clockElapsed) === expectBiz,
      `expected ${expectBiz}, got ${JSON.stringify({ clockElapsed: app?.clockElapsed })}`);
    ok('…which is fewer than the calendar days for anything spanning a weekend', expectBiz < Number(await val(`SELECT current_date - $1::date`, [monday])));
    const wada = await val(`SELECT id FROM property.da_application_type WHERE code='WA-DA'`);
    const dap = await val(`INSERT INTO property.da_application (application_number, type_id, property_id, description, lodged_date, statutory_days)
                           VALUES ('HUB-WADA1',$1,$2,'Two-storey dwelling',current_date,60) RETURNING id`, [wada, P.id]);
    await tdb.query(`UPDATE property.da_application SET notification_start=current_date, notification_end=current_date+14 WHERE id=$1`, [dap]);
    ok('Advertising a WA development application gives it 90 days', Number(await val(`SELECT statutory_days FROM property.da_application WHERE id=$1`, [dap])) === 90);
    r = await api('POST', '/api/planning/types', { id: T('WA-DEM').id, code: 'WA-DEM', name: 'Demolition Permit', category: 'construction', statutoryDays: 10, daysBasis: 'fortnights' }, gloria);
    ok('A type counts calendar or business days and nothing else', r.status === 400);
    r = await api('POST', '/api/planning/types', { id: T('WA-DEM').id, code: 'WA-DEM', prefix: 'DM', name: 'Demolition Permit', category: 'construction', statutoryDays: 10 }, gloria);
    ok('Saving a type from a screen that sends none of the clock fields keeps them', r.status < 300 && (await one(`SELECT days_basis, legislation FROM property.da_application_type WHERE code='WA-DEM'`)).days_basis === 'business');

    section('6. Lodging an application through the council\'s own portal (WP14.09)');
    const asmtNum = await val(`SELECT assessment_number FROM property.rate_assessment WHERE id=$1`, [P.assess]);
    const fy = await val(`SELECT id::text FROM property.financial_year ORDER BY start_date DESC LIMIT 1`);
    await tdb.query(`INSERT INTO property.rate_notice (assessment_id, financial_year_id, notice_number, notice_type, amount, issued_date, status)
                     VALUES ($1,$2,'HUB-N1','annual',1876.40,current_date + 1,'issued')`, [P.assess, fy]);
    const portalRole = (await api('POST', '/api/roles', { name: 'Hub council portal', permissions: ['integration.citizen'] }, gloria)).body?.id;
    const portal = (await api('POST', '/api/integration/clients', { name: 'Hub resident portal', roleId: portalRole }, gloria)).body;
    const ptok = (await api('POST', '/api/integration/token', { grant_type: 'client_credentials', client_id: portal.clientId, client_secret: portal.clientSecret })).body?.access_token;
    r = await api('POST', '/api/integration/citizens/verify', { assessmentNumber: asmtNum, noticeAmount: 1876.40 }, ptok);
    ok('The portal verifies a ratepayer', r.status === 200 && !!r.body?.linkId, msgOf(r));
    const link = r.body?.linkId;
    r = await api('GET', `/api/integration/citizens/${link}/application-types`, null, ptok);
    ok('The portal reads the types the council takes now', r.status === 200 && r.body.some((t) => t.code === 'WA-BPC') && !r.body.some((t) => t.code === 'CDC'));
    const good = { typeCode: 'WA-BPU', applicantName: 'Ada Applicant', applicantEmail: 'ada@example.com', description: 'Carport, class 10a', estimatedCost: 18000, ownerConsent: true, portalReference: 'PORTAL-7781' };
    r = await api('POST', `/api/integration/citizens/${link}/applications`, { ...good, ownerConsent: false }, ptok);
    ok('An application that needs the owner\'s consent is refused without it', r.status === 400 && /consent/.test(msgOf(r)));
    r = await api('POST', `/api/integration/citizens/${link}/applications`, { ...good, applicantEmail: 'nope' }, ptok);
    ok('…and one with no way to write to the applicant', r.status === 400 && /applicantEmail/.test(msgOf(r)));
    r = await api('POST', `/api/integration/citizens/${link}/applications`, { ...good, typeCode: 'CDC' }, ptok);
    ok('…and a type the council does not take', r.status === 400);
    r = await api('POST', `/api/integration/citizens/${link}/applications`, good, ptok);
    ok('A complete application is lodged', (r.status === 201 || r.status === 200) && /^BP/.test(r.body?.reference || ''), msgOf(r) || JSON.stringify(r.body));
    const lodgedRef = r.body?.reference;
    ok('…with its statutory period, counted the WA way', r.body?.statutoryDays === 25 && r.body?.daysBasis === 'business');
    const row = await one(`SELECT * FROM property.da_application WHERE application_number=$1`, [lodgedRef]);
    ok('…on the property the citizen proved they hold, and no other', row?.property_id === P.id);
    ok('…recorded as lodged online, with the portal\'s reference', row?.source === 'online' && row?.portal_reference === 'PORTAL-7781');
    ok('…with the applicant named, not matched to anyone on the register', row?.applicant_name === 'Ada Applicant' && row?.applicant_customer_id === null);
    ok('…and the history says how it arrived', /own portal/.test(String(await val(`SELECT note FROM property.da_status_history WHERE application_id=$1 ORDER BY changed_at LIMIT 1`, [row.id]))));
    r = await api('POST', `/api/integration/citizens/${link}/applications`, good, ptok);
    ok('Sending the same portal reference again does not lodge it twice', r.body?.reference === lodgedRef && r.body?.duplicate === true
      && Number(await val(`SELECT count(*) FROM property.da_application WHERE portal_reference='PORTAL-7781'`)) === 1);
    r = await api('GET', `/api/integration/citizens/${link}/applications`, null, ptok);
    ok('The portal can follow it with the other applications on the property', r.status === 200 && r.body.some((a) => a.reference === lodgedRef));
    ok('…which show no applicant\'s name', !/Ada Applicant/.test(JSON.stringify(r.body)));
    r = await api('POST', `/api/integration/citizens/${link}/applications`, good, gloria);
    ok('A staff session cannot lodge as a citizen', r.status === 403 || r.status === 400);
    r = await api('POST', `/api/integration/citizens/00000000-0000-0000-0000-000000000000/applications`, good, ptok);
    ok('A link the portal does not hold is refused', r.status === 404);

    section('7. The trust register, on the name and address register (WP14.01, WP14.05)');
    const lease = await val(`INSERT INTO property.lease_agreement (reference, title, lessee_name, lessee_customer_id, premises, property_id, bond_amount, bond_held, state, start_date)
                             VALUES ('HUB-L1','Kiosk licence','Hub Kiosk',$1,'Kiosk',$2,1500,true,'current',current_date) RETURNING id`, [P.owner, P.id]);
    let th = await one(`SELECT * FROM property.trust_holding WHERE source='lease_bond' AND source_id=$1`, [lease]);
    ok('A lease bond marked held is on the trust register by itself', th?.status === 'held' && Number(th.amount) === 1500 && th.customer_id === P.owner && th.property_id === P.id);
    r = await api('POST', '/api/trust', { kind: 'bond', amount: 2500, description: 'Footpath damage bond', customerId: P.owner, propertyId: P.id, typeCode: 'CROSSOVER', receivedDate: new Date().toISOString().slice(0, 10), receiptReference: 'RCPT-HUB-1' }, gloria);
    ok('An officer records a bond held for the owner', (r.status === 201 || r.status === 200) && /^TR\d{6}$/.test(r.body?.reference || ''), msgOf(r));
    const manualTr = r.body?.id;
    r = await api('POST', '/api/trust', { kind: 'bond', amount: 100, description: 'Nobody', typeCode: 'CROSSOVER', receivedDate: new Date().toISOString().slice(0, 10), receiptReference: 'R' }, gloria);
    ok('A holding must say whose money it is', r.status === 400);
    r = await api('POST', '/api/trust', { kind: 'bond', amount: -1, description: 'Negative', holderName: 'X', typeCode: 'CROSSOVER', receivedDate: new Date().toISOString().slice(0, 10), receiptReference: 'R' }, gloria);
    ok('…and how much, above nothing', r.status === 400);
    r = await api('GET', '/api/trust', null, gloria);
    ok('The register lists both and the total held', r.status === 200 && r.body.rows.some((x) => x.id === manualTr) && r.body.heldTotal >= 4000);
    r = await api('GET', `/api/hub/properties/${P.id}/summary`, null, gloria);
    const tsec = r.body.sections.find((x) => x.key === 'trust');
    ok('The property summary shows the money held in trust', tsec && tsec.current >= 2 && Number(tsec.amount) >= 4000);
    r = await api('GET', `/api/nar/customers/${P.owner}/roles`, null, gloria);
    ok('…and the owner\'s roles say money is held for them', r.body.roles.some((x) => x.key === 'trust' && x.rows.length >= 2));
    r = await api('PATCH', `/api/trust/${manualTr}/close`, { status: 'released', note: '' }, gloria);
    ok('Closing a holding needs a reason', r.status === 400);
    r = await api('PATCH', `/api/trust/${manualTr}/close`, { status: 'released', amount: 9999, note: 'Too much' }, gloria);
    ok('…and cannot give back more than was held', r.status === 400);
    r = await api('PATCH', `/api/trust/${manualTr}/close`, { status: 'forfeited', amount: 800, note: 'Kerb damaged; cost of repair' }, gloria);
    ok('A bond is forfeited in part, with the reason', r.status === 200, msgOf(r));
    r = await api('PATCH', `/api/trust/${manualTr}/close`, { status: 'released', note: 'again' }, gloria);
    ok('A closed holding cannot be closed again', r.status === 400);
    let bad2 = null; try { await tdb.query(`UPDATE property.trust_holding SET status='released' WHERE id=$1`, [th.id]); } catch (e) { bad2 = e; }
    ok('The database refuses a holding closed with no date, amount or reason', !!bad2);
    await tdb.query(`UPDATE property.lease_agreement SET bond_held=false WHERE id=$1`, [lease]);
    ok('A lease bond no longer held closes on the register by itself', await val(`SELECT status FROM property.trust_holding WHERE id=$1`, [th.id]) === 'released');
    r = await api('POST', '/api/trust/sync', {}, gloria);
    ok('Bringing bonds in again adds nothing twice', (r.status === 201 || r.status === 200) && r.body.added === 0, JSON.stringify(r.body));
    r = await api('GET', '/api/trust', null, prop);
    ok('The trust register is a receivables record: a property officer cannot open it', r.status === 403);
    ok('Every change is in the audit trail', Number(await val(`SELECT count(*) FROM audit.audit_log WHERE entity_table='trust_holding'`)) >= 4);
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }

  console.log(`\n  PROPERTY HUB RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
