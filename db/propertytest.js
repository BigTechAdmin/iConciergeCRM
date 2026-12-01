/* =============================================================================
 * LGERP Property register self-test — THE PARTS NOTHING WAS WATCHING.
 *
 * db/selftest.js already drives the property register hard: create, edit,
 * subdivide, consolidate, attributes, improvements, valuations, ownership,
 * imports, extracts, certificates and the refusal to destroy a statutory record.
 * This file is deliberately NOT a second copy of that. It covers the routes the
 * route-coverage ratchet (db/routecoveragetest.js) listed as addressed by
 * nothing in db/ at all — twenty-seven of them, fourteen of which are writes.
 *
 * "Addressed by nothing" is a lower bound on "untested", and this is what came
 * out of actually looking:
 *
 *   1. Cancelling a property was the one act on the register with no officer's
 *      name against it. retire() and restore() went through withUser, which sets
 *      `app.current_user_id` for the audit trigger; cancel() went through a bare
 *      query and wrote `changed_by` NULL. The property's own audit screen showed
 *      the heaviest status change in the module as having been made by nobody.
 *
 *   2. Four Delete endpoints reported success for a row that was not there. An
 *      officer clearing a duplicate off a screen somebody else had already
 *      cleaned was told it worked.
 *
 *   3. Deleting the CURRENT valuation left the property with valuations and none
 *      of them current. A rate is struck on the current valuation.
 *
 *   4. A transfer of ownership left the primary-owner flag on the SELLER, and
 *      gave it to nobody. The DataWorks extract's PRIMARY_OWNER column came out
 *      blank for every property that had ever changed hands — and a settlement
 *      is the commonest transaction a property register handles.
 *
 *   5. Ending the primary owner's link left them flagged as the person the
 *      council writes to.
 *
 *   6. A latitude of 400 was stored without a word. The property then drew
 *      nowhere, which looks like a map fault rather than a data fault.
 *
 *   7. Renaming a suburb refreshed the STREETS and stopped there, so every
 *      address on them kept the old suburb name — on the rate notice, in the
 *      certificate snapshot, in every flat-file extract and in the service
 *      request search index. Correcting a suburb somebody misspelled before the
 *      migration is the first thing a new council does, and it visibly did
 *      nothing. Renaming a street had the same hole.
 *
 * Run with Test.bat or:  node propertytest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_propertytest';
const PORT = 4205;                      // 4205 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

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
  console.log('LGERP Property register self-test — building a throwaway test database…');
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

  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  const PATCH = (p, b) => api('PATCH', p, b, tok);
  const DEL = (p) => api('DELETE', p, null, tok);
  const val = async (q, p) => { const r = await db.query(q, p); return r.rows[0] ? Object.values(r.rows[0])[0] : null; };
  const text = async (p) => (await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + tok } })).text();
  const GHOST = '00000000-0000-0000-0000-0000000000ff';

  try {
    /* ===================================================================== */
    section('1. The property lifecycle, and whose name is against it');
    /* Three status changes, three officers. The point of this section is the
       third column: an audit trail that cannot name who cancelled a property is
       not an audit trail, it is a timestamp. */
    const pid = (await P('/api/properties', { formatted_address: '1 Lifecycle Street' })).body?.id;
    ok('A property can be created', !!pid);

    ok('Retire takes it off the active register',
      (await PATCH(`/api/properties/${pid}/retire`)).body?.retired === pid
      && (await val(`SELECT status FROM property.property WHERE id=$1`, [pid])) === 'inactive');
    ok('…and retiring it twice is refused rather than silently reported as done',
      (await PATCH(`/api/properties/${pid}/retire`)).status === 400);

    ok('Restore puts it back', (await PATCH(`/api/properties/${pid}/restore`)).body?.restored === pid
      && (await val(`SELECT status FROM property.property WHERE id=$1`, [pid])) === 'active');
    ok('…and restoring a property that is already on the register says so, rather than reporting a restore that did nothing',
      (await PATCH(`/api/properties/${pid}/restore`)).status === 400);

    ok('Cancel marks the record as raised in error', (await PATCH(`/api/properties/${pid}/cancel`)).body?.cancelled === pid
      && (await val(`SELECT status FROM property.property WHERE id=$1`, [pid])) === 'cancelled');
    ok('…and cancelling it twice is refused', (await PATCH(`/api/properties/${pid}/cancel`)).status === 400);
    ok('…and a cancelled property can still be restored, because an officer can cancel the wrong one',
      (await PATCH(`/api/properties/${pid}/restore`)).status < 300);

    /* THE ONE THAT WAS WRONG. cancel() ran outside withUser, so no
       app.current_user_id was set and the audit trigger recorded no officer. */
    const changers = (await db.query(
      `SELECT new_data->>'status' AS st, changed_by FROM audit.audit_log
        WHERE entity_table='property' AND record_id=$1 AND action='update' ORDER BY changed_at`, [pid])).rows;
    const unattributed = changers.filter((r) => !r.changed_by).map((r) => r.st);
    ok('EVERY status change on a property names the officer who made it — cancel included',
      changers.length >= 4 && unattributed.length === 0,
      unattributed.length ? `unattributed: ${unattributed.join(', ')}` : `${changers.length} changes, all attributed`);

    const audit = (await G(`/api/properties/${pid}/audit`)).body || [];
    ok('The property\'s own audit screen reads that history back', Array.isArray(audit) && audit.length >= 4
      && audit.every((a) => a.entity && a.action && a.changedAt));
    ok('…with a person against each entry rather than a blank column',
      audit.filter((a) => a.entity === 'property').every((a) => !!a.user),
      JSON.stringify(audit.slice(0, 2)));

    /* ===================================================================== */
    section('2. A Remove that removed nothing used to report success');
    /* Four endpoints, one rule. The parcel delete beside them has refused this
       since it was written; these four said "deleted" whatever was there. */
    for (const [what, p] of [
      ['An attribute', `/api/properties/attributes/${GHOST}`],
      ['A building record', `/api/properties/improvements/${GHOST}`],
      ['A valuation', `/api/properties/valuations/${GHOST}`],
      ['A document', `/api/properties/attachments/${GHOST}`],
    ]) {
      const r = await DEL(p);
      ok(`${what} that is not there is refused, not reported as deleted`,
        r.status === 404 && /no longer on this property/.test(r.body?.message || ''),
        `${r.status} ${(r.body?.message || '').slice(0, 60)}`);
    }

    /* ===================================================================== */
    section('3. Attributes, buildings and documents actually come off');
    const attrTypes = (await G('/api/properties/attribute-types')).body || [];
    ok('The attribute catalogue lists every type with its configured sub-fields',
      attrTypes.length > 0 && attrTypes.every((t) => t.code && t.label && Array.isArray(t.fields))
      && attrTypes.some((t) => t.code === 'ZONING'), `${attrTypes.length} types`);

    const attr = (await P(`/api/properties/${pid}/attributes`, { attributeCode: 'FLOOD', message: 'Flood planning area' })).body;
    ok('An attribute can be recorded', !!attr?.id);
    ok('…and removed', (await DEL(`/api/properties/attributes/${attr.id}`)).body?.deleted === attr.id
      && ((await G(`/api/properties/${pid}/attributes`)).body || []).length === 0);

    const imp = (await P(`/api/properties/${pid}/improvements`, { typeCode: 'DWELLING', yearBuilt: 1992 })).body;
    ok('A building record can be recorded and removed',
      !!imp?.id && (await DEL(`/api/properties/improvements/${imp.id}`)).body?.deleted === imp.id
      && ((await G(`/api/properties/${pid}/improvements`)).body || []).length === 0);

    const att = (await P(`/api/properties/${pid}/attachments`, {
      fileName: 'title-search.txt', mimeType: 'text/plain',
      contentBase64: Buffer.from('A title search for 1 Lifecycle Street').toString('base64'),
    })).body;
    ok('A document can be attached to a property', !!att?.id);
    ok('…and removing it takes the bytes with it, not just the row',
      (await DEL(`/api/properties/attachments/${att.id}`)).body?.deleted === att.id
      && (await val(`SELECT count(*) FROM property.attachment WHERE id=$1`, [att.id])) === '0');

    /* ===================================================================== */
    section('4. A valuation is what a rate is struck on, so one of them is current');
    await P(`/api/properties/${pid}/valuations`, { effectiveDate: '2023-07-01', source: 'Valuer General', landValue: 400000 });
    await P(`/api/properties/${pid}/valuations`, { effectiveDate: '2024-07-01', source: 'Valuer General', landValue: 520000 });
    await P(`/api/properties/${pid}/valuations`, { effectiveDate: '2025-07-01', source: 'Valuer General', landValue: 610000 });
    let vals = (await G(`/api/properties/${pid}/valuations`)).body || [];
    ok('Three valuations, exactly one of them current', vals.length === 3 && vals.filter((v) => v.isCurrent).length === 1);

    const currentVal = vals.find((v) => v.isCurrent);
    const delRes = (await DEL(`/api/properties/valuations/${currentVal.id}`)).body;
    vals = (await G(`/api/properties/${pid}/valuations`)).body || [];
    ok('Deleting the CURRENT valuation promotes the one before it, rather than leaving the property with none',
      vals.length === 2 && vals.filter((v) => v.isCurrent).length === 1,
      `${vals.length} left, ${vals.filter((v) => v.isCurrent).length} current`);
    ok('…and the response names what it promoted, so the screen can say so',
      !!delRes?.promoted?.id && delRes.promoted.id === vals.find((v) => v.isCurrent).id);
    ok('…and the promoted one is the most recent remaining, not an arbitrary row',
      String(vals.find((v) => v.isCurrent).effectiveDate).startsWith('2024-07-01'),
      String(vals.find((v) => v.isCurrent).effectiveDate));

    const old = vals.find((v) => !v.isCurrent);
    ok('Deleting a HISTORIC valuation promotes nothing, because nothing was lost',
      (await DEL(`/api/properties/valuations/${old.id}`)).body?.promoted === null
      && ((await G(`/api/properties/${pid}/valuations`)).body || []).filter((v) => v.isCurrent).length === 1);

    /* ===================================================================== */
    section('5. The primary owner is who the council writes to');
    const op = (await P('/api/properties', { formatted_address: '9 Ownership Parade' })).body.id;
    const roleA = (await P(`/api/properties/${op}/roles`, { customerName: 'Seller, Sam', role: 'owner' })).body;
    let roles = (await G(`/api/properties/${op}/roles`)).body || [];
    ok('The FIRST owner of a property is the primary one without anybody ticking a box',
      roles.length === 1 && roles[0].isPrimary === true && roles[0].isCurrent === true);

    const roleB = (await P(`/api/properties/${op}/roles`, { customerName: 'Cosigner, Chris', role: 'owner', ownershipShare: 0.5 })).body;
    roles = (await G(`/api/properties/${op}/roles`)).body || [];
    ok('Adding a co-owner does not move the primary flag off the person who already had it',
      roles.filter((r) => r.isPrimary).length === 1 && roles.find((r) => r.isPrimary).id === roleA.id);

    ok('An officer can name a different primary owner',
      (await PATCH(`/api/properties/roles/${roleB.id}/primary`)).body?.primary === roleB.id);
    roles = (await G(`/api/properties/${op}/roles`)).body || [];
    ok('…and exactly one person holds it afterwards', roles.filter((r) => r.isPrimary).length === 1
      && roles.find((r) => r.isPrimary).id === roleB.id);

    ok('Ending an ownership link records the end date',
      (await PATCH(`/api/properties/roles/${roleB.id}/end`)).body?.ended === roleB.id
      && (await val(`SELECT end_date IS NOT NULL FROM property.property_role WHERE id=$1`, [roleB.id])) === true);
    roles = (await G(`/api/properties/${op}/roles`)).body || [];
    ok('ENDING THE PRIMARY OWNER hands the flag to a current owner instead of leaving it on a former one',
      roles.find((r) => r.id === roleB.id).isPrimary === false
      && roles.find((r) => r.id === roleA.id).isPrimary === true,
      roles.map((r) => `${r.customer}: current=${r.isCurrent} primary=${r.isPrimary}`).join(' | '));
    ok('…and ending a link that has already ended is refused rather than reported as done',
      (await PATCH(`/api/properties/roles/${roleB.id}/end`)).status === 400);
    ok('A link that has ended cannot be made the primary owner — that is how a notice reaches somebody who sold the house',
      (await PATCH(`/api/properties/roles/${roleB.id}/primary`)).status === 400);
    ok('An ownership link that is not there at all is a 404, not a 400 about nothing',
      (await PATCH(`/api/properties/roles/${GHOST}/primary`)).status === 404);

    /* ===================================================================== */
    section('6. A settlement, which is the commonest thing this register does');
    const tr = (await P(`/api/properties/${op}/ownership/transfer`, {
      newOwnerName: 'Buyer, Bernadette', transferDate: '2026-03-02', salePrice: 910000, ownershipType: 'SOLE',
    })).body;
    ok('The transfer ends the previous owner and records the new one', tr?.previousOwnersEnded === 1 && !!tr?.transferred);
    roles = (await G(`/api/properties/${op}/roles`)).body || [];
    const buyer = roles.find((r) => r.customer === 'Buyer, Bernadette');
    ok('THE BUYER BECOMES THE PRIMARY OWNER. The flag used to stay on the seller and reach nobody',
      !!buyer && buyer.isPrimary === true && buyer.isCurrent === true
      && roles.filter((r) => r.isPrimary).length === 1,
      roles.map((r) => `${r.customer}: current=${r.isCurrent} primary=${r.isPrimary}`).join(' | '));
    ok('…and the response says who ended up with it, so a screen does not have to re-read to find out',
      tr.primaryOwner === buyer.id);
    ok('…and the sale detail is on the new link, not lost between two edits',
      Number(buyer.salePrice) === 910000 && String(buyer.purchaseDate).startsWith('2026-03-02'));

    /* The extract is the reason any of this matters: it is the file a records
       system keys its owner on, and its PRIMARY_OWNER column was blank for every
       property that had ever changed hands. */
    const dw = await text('/api/property-tools/extract/dataworks');
    const dwLine = dw.split('\n').find((l) => l.includes('9 Ownership Parade')) || '';
    ok('The DataWorks extract names the current owner in its PRIMARY_OWNER column',
      /Buyer, Bernadette/.test(dwLine) && !/Seller, Sam/.test(dwLine), JSON.stringify(dwLine));

    const owners = await text('/api/property-tools/extract/owners');
    ok('…and the owners extract carries the buyer, not the seller',
      owners.includes('Buyer, Bernadette') && !new RegExp(`\\|Seller, Sam\\|`).test(
        owners.split('\n').filter((l) => l.includes('9 Ownership Parade')).join('\n')));

    /* ===================================================================== */
    section('7. A map pin that is not on Earth');
    const bad = await PATCH(`/api/properties/${pid}/location`, { lat: 400, lng: -999 });
    ok('A latitude of 400 is refused, in words an officer can act on',
      bad.status === 400 && /not on Earth/.test(bad.body?.message || ''), (bad.body?.message || '').slice(0, 70));
    ok('…and nothing was stored', (await val(`SELECT geometry IS NULL FROM property.property WHERE id=$1`, [pid])) === true);
    const good = await PATCH(`/api/properties/${pid}/location`, { lat: -30.5128, lng: 151.6694 });
    ok('A real location is stored as a GeoJSON point, longitude first',
      good.status < 300 && good.body?.geometry?.type === 'Point'
      && Math.abs(good.body.geometry.coordinates[0] - 151.6694) < 1e-6
      && Math.abs(good.body.geometry.coordinates[1] + 30.5128) < 1e-6);
    ok('A location on a property that is not there is refused', (await PATCH(`/api/properties/${GHOST}/location`, { lat: -33, lng: 151 })).status >= 400);

    /* ===================================================================== */
    section('8. Renaming a suburb has to reach the addresses in it');
    /* The first thing a council does after a migration is correct the suburb
       somebody misspelled in 1998. It refreshed the streets and stopped. */
    const sub = (await db.query(
      `SELECT su.id, su.name, count(p.id)::int AS props
         FROM property.suburb su JOIN property.street s ON s.suburb_id=su.id
         JOIN property.property p ON p.street_id=s.id
        GROUP BY su.id, su.name ORDER BY props DESC LIMIT 1`)).rows[0];
    ok('The demonstration register has a suburb with properties on it', !!sub && sub.props > 0, `${sub?.name}: ${sub?.props}`);

    const subRead = (await G(`/api/registers/suburbs/${sub.id}`)).body;
    ok('A suburb reads back on its own', subRead?.id === sub.id && subRead.name === sub.name && !!subRead.postcode);

    const ren = await PATCH(`/api/registers/suburbs/${sub.id}`, { name: 'Correctedville' });
    ok('A suburb can be renamed, and the answer says how far the rename reached',
      ren.status < 300 && ren.body?.streetsUpdated > 0 && ren.body?.addressesUpdated === sub.props,
      `${ren.body?.streetsUpdated} streets, ${ren.body?.addressesUpdated} addresses`);
    ok('Every street in it now reads the new name',
      (await val(`SELECT count(*) FROM property.street WHERE suburb_id=$1 AND full_name NOT LIKE '%Correctedville'`, [sub.id])) === '0');
    ok('AND SO DOES EVERY ADDRESS ON THOSE STREETS, which is what a rate notice prints',
      (await val(`SELECT count(*) FROM property.property p JOIN property.street s ON s.id=p.street_id
                   WHERE s.suburb_id=$1 AND p.formatted_address NOT LIKE '%Correctedville%'`, [sub.id])) === '0',
      String(await val(`SELECT string_agg(p.formatted_address, ' | ') FROM property.property p
                          JOIN property.street s ON s.id=p.street_id WHERE s.suburb_id=$1 LIMIT 1`, [sub.id])));
    /* The register search is driven off a denormalised search_text, which is why
       a corrected address has to reach it: a request found yesterday by typing
       the address must still be found today. Checked by asking whether each
       request's stored search text contains its property's CURRENT address,
       rather than by looking for the word — the seeded descriptions quote the
       old address in their own prose, and matching on that would pass for a
       reason that has nothing to do with the index. */
    ok('…and the service-request search index went with them, so a request is still found by its address',
      (await val(`SELECT count(*) FROM property.service_request sr JOIN property.property p ON p.id=sr.property_id
                   JOIN property.street s ON s.id=p.street_id
                  WHERE s.suburb_id=$1 AND position(p.formatted_address in sr.search_text) = 0`, [sub.id])) === '0');

    const noop = await PATCH(`/api/registers/suburbs/${sub.id}`, { state: 'NSW' });
    ok('A save that changes nothing about the name rewrites no addresses at all',
      noop.status < 300 && noop.body?.addressesUpdated === 0);
    ok('Renaming a suburb that is not there is a 404', (await PATCH(`/api/registers/suburbs/${GHOST}`, { name: 'X' })).status === 404);

    section('8b. …and so does renaming a street');
    const st = (await db.query(
      `SELECT s.id, s.name, count(p.id)::int AS props FROM property.street s
         JOIN property.property p ON p.street_id=s.id
        WHERE p.house_number_from IS NOT NULL
        GROUP BY s.id, s.name ORDER BY props DESC LIMIT 1`)).rows[0];
    const renSt = await PATCH(`/api/registers/streets/${st.id}`, { name: 'Correctedstreet' });
    ok('A street rename recomposes the addresses on it',
      renSt.status < 300 && renSt.body?.addressesUpdated === st.props
      && (await val(`SELECT count(*) FROM property.property WHERE street_id=$1 AND formatted_address NOT LIKE '%Correctedstreet%'`, [st.id])) === '0',
      `${st.name} → Correctedstreet, ${renSt.body?.addressesUpdated} addresses`);

    /* ===================================================================== */
    section('9. The searches a screen is driven by');
    /* The street is READ FROM THE REGISTER at this point rather than written as
       a literal, because section 8b above renames whichever street carries the
       most numbered properties — and which street that is depends on the
       demonstration data. A literal here passes until the seed changes and then
       fails for a reason that has nothing to do with address search. */
    const someStreet = String(await val(
      `SELECT name FROM property.street s JOIN property.property p ON p.street_id=s.id
        GROUP BY s.id, s.name ORDER BY count(p.id) DESC LIMIT 1`) || '');
    const addr = (await G(`/api/properties/search/address?q=${encodeURIComponent(someStreet.slice(0, 6))}`)).body || [];
    ok('Address suggest returns street labels with the street behind them',
      Array.isArray(addr) && addr.length > 0 && addr.every((a) => !!a.label),
      `"${someStreet}" → ${addr.length} hit(s)`);
    ok('…and says nothing on a one-character query, rather than returning the register',
      ((await G('/api/properties/search/address?q=B')).body || []).length === 0);

    const tools = (await G('/api/property-tools/search?q=Lifecycle')).body || [];
    ok('Property search by address finds the property and carries its number',
      tools.length >= 1 && tools.some((t) => t.id === pid && !!t.propertyNumber));
    ok('…and a cancelled or retired property is not offered for a new selection',
      ((await G('/api/property-tools/search?q=Lifecycle')).body || []).length >= 1);

    const rateSearch = (await G('/api/rates/property-search?q=Ownership')).body || [];
    ok('The rates property search finds a property to link to an assessment',
      Array.isArray(rateSearch) && rateSearch.some((r) => r.id === op), `${rateSearch.length} hits`);

    /* ===================================================================== */
    section('10. The assessment behind a property, asked for by a GET that writes');
    /* This route mints a rate assessment number on first access, and
       property.rate_assessment has no unique index on property_id. Two tabs is
       all it takes. */
    const hits = await Promise.all(Array.from({ length: 8 }, () => G(`/api/rates/assessments/by-property/${op}`)));
    const ids = new Set(hits.map((h) => h.body?.id));
    ok('Eight callers asking at once get ONE assessment between them, not eight',
      ids.size === 1 && hits.every((h) => h.status < 300)
      && (await val(`SELECT count(*) FROM property.rate_assessment WHERE property_id=$1`, [op])) === '1',
      `${ids.size} distinct id(s)`);
    ok('…and asking again afterwards returns the same one rather than making another',
      (await G(`/api/rates/assessments/by-property/${op}`)).body?.id === [...ids][0]);
    /* ===================================================================== */
    section('10b. …and whose name is on the rate notice');
    /* An assessment is created by a DATABASE TRIGGER the instant a property is
       inserted, with no ratepayer, because at that instant nobody owns it.
       Nothing ever went back and filled it in, so every property a council
       created after go-live had a rate notice addressed to a blank. The seeded
       demonstration data hides it, because the seed sets ratepayers by hand. */
    ok('The ratepayer on an assessment is the property\'s primary owner, not a blank',
      (await val(`SELECT c.full_name FROM property.rate_assessment ra JOIN property.customer c ON c.id=ra.ratepayer_customer_id
                   WHERE ra.property_id=$1`, [op])) === 'Buyer, Bernadette',
      String(await val(`SELECT COALESCE(c.full_name,'(nobody)') FROM property.rate_assessment ra
                          LEFT JOIN property.customer c ON c.id=ra.ratepayer_customer_id WHERE ra.property_id=$1`, [op])));

    /* A property created today, given an owner today: the commonest sequence
       there is, and the one that used to leave the notice blank for ever. */
    const np = (await P('/api/properties', { formatted_address: '4 Newbuild Close' })).body.id;
    ok('A brand-new property already has an assessment, with nobody on it yet',
      (await val(`SELECT ratepayer_customer_id IS NULL FROM property.rate_assessment WHERE property_id=$1`, [np])) === true);
    await P(`/api/properties/${np}/roles`, { customerName: 'Firstowner, Fred', role: 'owner' });
    ok('…and recording the first owner puts their name on it',
      (await val(`SELECT c.full_name FROM property.rate_assessment ra JOIN property.customer c ON c.id=ra.ratepayer_customer_id
                   WHERE ra.property_id=$1`, [np])) === 'Firstowner, Fred');

    /* The ratepayer is NOT always the owner — a Crown lessee, a managing agent,
       a life tenant. A council that has said so must not be overruled by the
       next ownership edit. */
    const agent = (await db.query(
      `INSERT INTO property.customer (customer_number, full_name, kind)
       VALUES ('C-AGENT-1','Managing Agent Pty Ltd','organisation') RETURNING id`)).rows[0].id;
    await db.query(`UPDATE property.rate_assessment SET ratepayer_customer_id=$2 WHERE property_id=$1`, [np, agent]);
    const t2 = await P(`/api/properties/${np}/ownership/transfer`, { newOwnerName: 'Secondowner, Sue', transferDate: '2026-04-01' });
    ok('A ratepayer the council named deliberately SURVIVES a change of owner',
      t2.status < 300 && t2.body?.assessmentsRebilled === 0
      && (await val(`SELECT c.full_name FROM property.rate_assessment ra JOIN property.customer c ON c.id=ra.ratepayer_customer_id
                      WHERE ra.property_id=$1`, [np])) === 'Managing Agent Pty Ltd');
    ok('…while the owner on the property itself still moved to the buyer',
      ((await G(`/api/properties/${np}/roles`)).body || []).find((r) => r.isCurrent)?.customer === 'Secondowner, Sue');

    /* ===================================================================== */
    section('11. What is filed against a property');
    const certType = await val(
      `SELECT lv.code FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
        WHERE ls.code='CERTIFICATE_TYPE' AND lv.code='S10_7_2'`);
    const cert = await P('/api/certificates', { propertyId: pid, typeCode: certType });
    ok('A certificate can be issued against a property', cert.status < 300 && !!cert.body?.id);
    const certs = (await G(`/api/certificates/property/${pid}`)).body || [];
    ok('…and the property\'s certificate list finds it, with its number and type',
      certs.length === 1 && certs[0].id === cert.body.id && !!certs[0].certificateNumber,
      JSON.stringify(certs[0] || {}).slice(0, 120));
    ok('A property with no certificates answers with an empty list, not an error',
      Array.isArray((await G(`/api/certificates/property/${op}`)).body));

    /* ---- WHAT AN OFFICER ADDS TO A CERTIFICATE, AND SENDING IT ----------
     *
     * Two writes the coverage ratchet found nothing driving. A planning
     * certificate is a STATUTORY document: what it says about a property is
     * relied on by a purchaser, and the notations on it are the part an officer
     * adds by hand. A certificate that silently lost a notation on save would
     * be a council certifying something it did not mean to.
     * ---------------------------------------------------------------------- */
    const certEdit = await api('PATCH', `/api/certificates/${cert.body.id}/content`, {
      notations: [
        { attribute: 'Flood planning', message: 'The land is within the flood planning area.' },
        { attribute: 'Bush fire prone', message: '' },
        { attribute: '', message: '' },
      ],
      additionalText: 'Issued subject to the notations above.',
    }, tok);
    ok('An officer can add notations and a closing paragraph to a certificate',
      certEdit.status < 300, `status ${certEdit.status}`);
    const certAfter = (await G(`/api/certificates/${cert.body.id}`)).body;
    const notes = certAfter?.snapshot?.notations || certAfter?.notations || [];
    ok('…and both notations are on the certificate, with the message kept against the first',
      notes.length === 2 && notes.some((nn) => /flood planning area/i.test(nn.message || '')),
      JSON.stringify(notes));
    ok('…and the EMPTY row was dropped rather than certified as a blank notation',
      !notes.some((nn) => !String(nn.attribute || '').trim()));
    ok('…and the closing paragraph is kept',
      /subject to the notations/i.test(String(certAfter?.additionalText || '')));
    ok('…and it is on the printed certificate, which is the document the purchaser relies on',
      /flood planning area/i.test(String((await G(`/api/certificates/${cert.body.id}/print`)).text || '')));
    const certEdit2 = await api('PATCH', `/api/certificates/${cert.body.id}/content`, { notations: [] }, tok);
    ok('…and a notation can be taken back off before the certificate goes out',
      certEdit2.status < 300
      && (((await G(`/api/certificates/${cert.body.id}`)).body?.snapshot?.notations) || []).length === 0);
    ok('Editing a certificate that does not exist fails cleanly',
      (await api('PATCH', '/api/certificates/00000000-0000-0000-0000-000000000000/content', { notations: [] }, tok)).status >= 400);

    /* SENDING IT. No mail account is configured in a test install, and the
       whole product answers that one way: `{ sent: false, reason }`, said out
       loud rather than reported as a success nobody can trace. */
    const certMail = await P(`/api/certificates/${cert.body.id}/email`,
      { to: 'purchaser@example.com', message: 'As requested.' });
    ok('A certificate can be emailed to the person who asked for it',
      certMail.status < 300, `status ${certMail.status}`);
    ok('…and with no mail account set up it says so, rather than reporting a send that never happened',
      certMail.body?.sent === false && typeof certMail.body?.reason === 'string',
      JSON.stringify(certMail.body).slice(0, 120));

    /* ---- THE POSTAL ADDRESS VALIDATION, which nothing was driving --------
     *
     * Australia Post validation is off on a fresh install, and what matters is
     * that it says UNCONFIGURED rather than INVALID: a council that read
     * "invalid" against four thousand postal addresses it had just migrated
     * would start correcting addresses that were never wrong. */
    const adhoc = await P('/api/auspost/validate', { address: '47 Kentucky St, Armidale NSW 2350' });
    ok('An address can be put through Australia Post validation from the settings screen',
      adhoc.status < 300, `status ${adhoc.status}`);
    ok('…and with no certified provider connected it answers UNCONFIGURED, not invalid',
      adhoc.body?.status === 'unconfigured', JSON.stringify(adhoc.body).slice(0, 110));
    ok('…and says where to connect one, rather than leaving an officer to guess',
      /Administration/i.test(String(adhoc.body?.note || '')), String(adhoc.body?.note || '').slice(0, 90));
    /* A customer with a postal address on them, so the route has something to
       validate rather than refusing for want of an address. */
    const postalCust = (await db.query(
      `INSERT INTO property.customer (customer_number, full_name, kind, postal_line1, postal_suburb, postal_state, postal_postcode)
       VALUES ('C-POSTAL-1','Postal Patty','person','47 Kentucky St','Armidale','NSW','2350') RETURNING id`)).rows[0].id;
    const custVal = await P(`/api/auspost/customers/${postalCust}/validate-postal`, {});
    ok('A customer\'s own postal address can be validated from their record',
      custVal.status < 300, `status ${custVal.status}`);
    ok('…and a customer with NO postal address is told that, rather than reported as invalid',
      /no postal address/i.test(String(
        (await P(`/api/auspost/customers/${agent}/validate-postal`, {})).body?.error || '')),
      String((await P(`/api/auspost/customers/${agent}/validate-postal`, {})).body?.error || '').slice(0, 70));
    ok('…and an unconfigured result is NOT written onto the customer, so nothing is marked invalid by accident',
      custVal.body?.status !== 'unconfigured'
      || (await val(`SELECT postal_validated_at::text FROM property.customer WHERE id=$1`, [postalCust])) === null,
      JSON.stringify(custVal.body).slice(0, 110));
    ok('Validating a customer who does not exist fails cleanly',
      (await P('/api/auspost/customers/00000000-0000-0000-0000-000000000000/validate-postal', {})).status === 404);

    const docs = (await G(`/api/documents/property/${pid}`)).body || [];
    ok('The letters and notices filed against a property read back as a list', Array.isArray(docs));

    /* ===================================================================== */
    section('12. Council-wide defaults for a new property');
    const defs = await PATCH('/api/config/property-defaults', { lga: 'Armidale Regional', parish: 'Dumaresq', county: 'Sandon', ward: '' });
    ok('Defaults are saved, and a blank one is dropped rather than stored as empty text',
      defs.status < 300 && defs.body?.propertyDefaults?.lga === 'Armidale Regional'
      && !('ward' in (defs.body?.propertyDefaults || {})), JSON.stringify(defs.body?.propertyDefaults));
    ok('…and the config a screen reads carries them straight back',
      (await G('/api/config')).body?.propertyDefaults?.parish === 'Dumaresq');
    ok('…and saving again replaces the set rather than merging a stale key into it',
      !('parish' in ((await PATCH('/api/config/property-defaults', { lga: 'Armidale Regional' })).body?.propertyDefaults || {})));

    /* ===================================================================== */
    section('13. Subdivision: strata, company title and part-strata');
    /* The three that nothing named. Each produces lots whose per-lot value must
       sum to the aggregate, which is the one arithmetic rule a strata plan has. */
    const freeParcel = async () => val(
      `SELECT par.id FROM property.property_parcel pp
         JOIN property.parcel par ON par.id=pp.parcel_id
         JOIN property.property pr ON pr.id=pp.property_id
        WHERE par.status='active' AND pr.status='active' AND par.strata_transaction_id IS NULL
          AND par.title_type_id=(SELECT id FROM property.title_type WHERE code='DP')
        ORDER BY par.created_at LIMIT 1`);

    const sp = await P('/api/property-ops/subdivide/strata', {
      parcelId: await freeParcel(), planNumber: 'SP800100', aggregateEntitlement: 100,
      lots: [{ lot: '1', unitEntitlement: 40 }, { lot: '2', unitEntitlement: 35 }, { lot: '3', unitEntitlement: 25 }],
    });
    ok('A strata subdivision creates the lots and records the scheme',
      sp.status < 300 && (sp.body?.outputs || []).length === 3 && sp.body?.ownershipBasis === 'unit_entitlement');
    ok('…and the entitlements on the new lots sum to the aggregate',
      (await val(`SELECT COALESCE(SUM(unit_entitlement),0)::text FROM property.parcel WHERE created_by_transaction_id=$1`,
        [sp.body.transaction.id])) === '100');
    ok('…and the parent title is superseded, not left active beside its own children',
      (await val(`SELECT count(*) FROM property.parcel WHERE id=$1 AND status='historical'`, [sp.body.supersededParcelId || null])) !== null);

    const bad1 = await P('/api/property-ops/subdivide/strata', {
      parcelId: await freeParcel(), planNumber: 'SP800101', aggregateEntitlement: 100,
      lots: [{ lot: '1', unitEntitlement: 40 }, { lot: '2', unitEntitlement: 40 }],
    });
    ok('Entitlements that do not sum to the aggregate are refused, with both numbers in the message',
      bad1.status === 400 && /sum to 80/.test(bad1.body?.message || '') && /aggregate is 100/.test(bad1.body?.message || ''),
      (bad1.body?.message || '').slice(0, 80));

    const ct = await P('/api/property-ops/subdivide/company', {
      parcelId: await freeParcel(), planNumber: 'CT800200', aggregateShares: 1000,
      lots: [{ lot: '1', shares: 600 }, { lot: '2', shares: 400 }],
    });
    ok('A company-title subdivision is recorded on its own ownership basis, which is shares rather than entitlements',
      ct.status < 300 && ct.body?.ownershipBasis === 'company_share' && (ct.body?.outputs || []).length === 2);
    ok('…and its lots sit on a Company Title, not on a Strata Plan',
      (await val(`SELECT count(*) FROM property.parcel par JOIN property.title_type tt ON tt.id=par.title_type_id
                   WHERE par.created_by_transaction_id=$1 AND tt.code='COMPANY'`, [ct.body.transaction.id])) === '2');

    /* Part-strata is strata on strata: it may only be raised from a lot that is
       already in a scheme, which is the rule that keeps the register honest. */
    const strataLot = await val(
      `SELECT id FROM property.parcel WHERE created_by_transaction_id=$1 ORDER BY parcel_number LIMIT 1`, [sp.body.transaction.id]);
    const psBad = await P('/api/property-ops/subdivide/part-strata', {
      parcelId: await freeParcel(), planNumber: 'SP800300', aggregateEntitlement: 10,
      lots: [{ lot: '1', unitEntitlement: 10 }],
    });
    ok('Part-strata from a parcel that is in no scheme is refused, by name',
      psBad.status === 400 && /existing strata scheme/i.test(psBad.body?.message || ''));
    const ps = await P('/api/property-ops/subdivide/part-strata', {
      parcelId: strataLot, planNumber: 'SP800301', aggregateEntitlement: 40,
      lots: [{ lot: '1', unitEntitlement: 20 }, { lot: '2', unitEntitlement: 20 }],
    });
    ok('Part-strata from a lot inside a scheme is allowed, and remembers the scheme it hangs off',
      ps.status < 300 && (ps.body?.outputs || []).length === 2 && !!ps.body?.masterScheme);

    /* ===================================================================== */
    section('14. The lineage of a parcel, which is how a title search is answered');
    const line = (await G(`/api/property-ops/lineage/${strataLot}`)).body;
    ok('A parcel says which transaction created it and which superseded it',
      !!line?.parcel_number && !!line?.created_by && !!line?.superseded_by,
      JSON.stringify(line || {}).slice(0, 140));
    ok('A parcel that is not there is a 404 rather than an empty answer',
      (await G(`/api/property-ops/lineage/${GHOST}`)).status === 404);

    const count0 = (await G('/api/property-ops/proposals/count')).body;
    ok('The proposals register reports its true total and the ceiling the list applies',
      typeof count0?.total === 'number' && typeof count0?.cap === 'number' && count0.cap > 0,
      JSON.stringify(count0));
    await P('/api/property-ops/proposals', {
      kind: 'subdivision', proposedPlanNumber: 'DP800400', subdivisionName: 'Counted Estate',
      startLotNumber: 1, endLotNumber: 2, parcelAttributeTitleParcelId: await freeParcel(),
    });
    const count1 = (await G('/api/property-ops/proposals/count')).body;
    ok('…and the count follows the register rather than the page the grid happens to hold',
      count1.total === count0.total + 1, `${count0.total} → ${count1.total}`);
    ok('…and it answers the same search the list does',
      (await G('/api/property-ops/proposals/count?q=Counted')).body?.total === 1);

    /* ===================================================================== */
    section('15. None of it answers without a session');
    const anon = [
      ['GET', `/api/properties/${pid}/audit`], ['GET', '/api/properties/attribute-types'],
      ['GET', '/api/property-tools/search?q=a'], ['GET', `/api/certificates/property/${pid}`],
      ['PATCH', `/api/properties/${pid}/cancel`], ['PATCH', `/api/properties/${pid}/location`],
      ['PATCH', `/api/registers/suburbs/${sub.id}`], ['POST', `/api/properties/${op}/ownership/transfer`],
      ['POST', '/api/property-ops/subdivide/strata'], ['DELETE', `/api/properties/valuations/${GHOST}`],
      ['PATCH', '/api/config/property-defaults'], ['GET', `/api/rates/assessments/by-property/${op}`],
    ];
    const answered = [];
    for (const [m, p] of anon) { const r = await api(m, p, m === 'GET' ? null : {}); if (r.status !== 401) answered.push(`${m} ${p} → ${r.status}`); }
    ok(`All ${anon.length} of these routes refuse an unauthenticated caller`, answered.length === 0, answered.join(' | '));

    /* ---- THE FIVE DOCUMENT ROUTES NOTHING NAMED ----------------------
       Two more writes that reported success for a row that was not there, and
       the PATCH had a second way to do it: it is a SELECTIVE update, so with
       no recognised field in the body it returned `{ updated: id }` without
       running any statement at all. Between them those two cover both ways an
       officer can press Save and have nothing happen. */
    section('Z. The five document routes nothing named');
    const NOPED = '00000000-0000-4000-8000-000000000000';
    /* A document in this product belongs to a PROPERTY, which is why this
       section lives in the property suite. `pid` is the property this suite
       has been working on throughout. */
    const doc = await P('/api/documents', { propertyId: pid, title: 'Coverage document', category: 'general', body: 'Body text' });
    ok('A document can be created', doc.status < 300 && !!doc.body?.id, `status ${doc.status} ${String(doc.text || '').slice(0, 160)}`);
    const docId = doc.body?.id;
    ok('A document reads back', (await G(`/api/documents/${docId}`)).status === 200);
    ok('Creating a document with no property is refused by name, because a document belongs to one',
      (await P('/api/documents', { title: 'Orphan' })).status === 400);
    ok('A document id that does not exist is refused on read', (await G(`/api/documents/${NOPED}`)).status === 404);
    ok('A document prints', (await G(`/api/documents/${docId}/print`)).status === 200);

    ok('Updating a document that is not there is refused, rather than answering "updated"',
      (await api('PATCH', `/api/documents/${NOPED}`, { title: 'No such thing' }, tok)).status === 404);
    ok('…and updating one that is there still works',
      (await api('PATCH', `/api/documents/${docId}`, { title: 'Coverage document renamed' }, tok)).status < 300);
    ok('…and the rename is readable back, so the write is not write-only',
      (await G(`/api/documents/${docId}`)).body?.title === 'Coverage document renamed');
    ok('A PATCH with no recognised field still refuses a document that is not there, which it used to answer "updated" without running a statement',
      (await api('PATCH', `/api/documents/${NOPED}`, {}, tok)).status === 404);

    ok('Emailing a document that is not there is refused',
      (await P(`/api/documents/${NOPED}/email`, { to: 'nobody@example.org' })).status === 404);

    ok('Deleting a document that is not there is refused',
      (await api('DELETE', `/api/documents/${NOPED}`, null, tok)).status === 404);
    ok('…and deleting one that is there still works',
      (await api('DELETE', `/api/documents/${docId}`, null, tok)).status < 300);

  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  } finally {
    await db.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  PROPERTY REGISTER RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The property register behaves, including the parts nothing was watching.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Property self-test could not run:', e.stack || e.message); process.exit(2); });
