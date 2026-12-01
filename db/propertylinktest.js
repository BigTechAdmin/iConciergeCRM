/* =============================================================================
 * propertylinktest.js: a resident links their own property and uses it at once;
 * the rates account opens only on proof; a renter never sees it (migration 0325).
 *
 * Drives the real API against a throwaway database, as every suite here does.
 *
 * The routes this suite names (route coverage reads this file):
 *   GET    /api/portal/property-links
 *   POST   /api/portal/property-links
 *   POST   /api/portal/property-links/:propertyId/verify-rates
 *   PATCH  /api/portal/property-links/:propertyId
 *   DELETE /api/portal/property-links/:propertyId
 *   GET    /api/customers/resident-links
 *   GET    /api/customers/resident-links/settings
 *   PATCH  /api/customers/resident-links/settings
 *   GET    /api/customers/resident-links/owners-of-record/:propertyId
 *   GET    /api/customers/resident-links/:id/events
 *   POST   /api/customers/resident-links/:id/act
 * ========================================================================== */
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_DB = 'lgerp_propertylinktest';
const PORT = 4161;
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
const msg = (r) => String(r.body?.message || r.text || '');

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
  console.log('LGERP resident property links self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    // ---- Fixtures: three properties with an owner of record, an assessment and a notice ----
    const props = (await tdb.query(
      `SELECT id, formatted_address FROM property.property WHERE status='active' AND formatted_address ~ '^[0-9]' ORDER BY property_number LIMIT 4`)).rows;
    if (props.length < 4) throw new Error('The seed has fewer than four numbered active properties');
    const [P1, P2, P3, P4] = props;
    const owner = (await tdb.query(
      `INSERT INTO property.customer (customer_number, kind, first_name, last_name, email) VALUES ('PLT-OWN','person','Olive','Owner','olive.owner@example.com') RETURNING id`)).rows[0];
    const mk = async (prop, num, amount) => {
      await tdb.query(`UPDATE property.rate_assessment SET is_active=false WHERE property_id=$1`, [prop.id]);
      await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`, [prop.id, owner.id]);
      const a = (await tdb.query(`INSERT INTO property.rate_assessment (assessment_number, property_id, balance, is_active, ratepayer_customer_id) VALUES ($1,$2,987.65,true,$3) RETURNING id`, [num, prop.id, owner.id])).rows[0];
      if (amount != null) await tdb.query(`INSERT INTO property.rate_notice (assessment_id, notice_number, notice_type, amount, issued_date, status) VALUES ($1,$2,'annual',$3,current_date - 30,'issued')`, [a.id, 'N-' + num, amount]);
      return a;
    };
    const A1 = await mk(P1, 'PLT-1001', 1234.56);
    await mk(P2, 'PLT-1002', 777.00);
    await mk(P3, 'PLT-1003', 500.00);
    const A4 = await mk(P4, 'PLT-1004', null);   // no notice issued yet

    const staffTok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('Staff signed in for the officer half of the suite', !!staffTok);

    // ---------------------------------------------------------------------
    section('1. The rule is written once, and the API and the view agree on it');
    const svcSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'portal', 'portal.service.ts'), 'utf8');
    const m = svcSrc.match(/export const RATEPAYING_ROLES = \[([^\]]*)\]/);
    const apiRoles = m ? m[1].split(',').map((x) => x.trim().replace(/'/g, '')).filter(Boolean).sort() : [];
    const viewDef = (await tdb.query(`SELECT pg_get_viewdef('property.resident_property_access'::regclass, true) AS d`)).rows[0].d;
    const vm = viewDef.match(/role\s*=\s*ANY\s*\(ARRAY\[([^\]]*)\]/i);
    const viewRoles = vm ? vm[1].split(',').map((x) => x.replace(/'|::text|\s/g, '')).filter(Boolean).sort() : [];
    ok('The source was read before comparing anything', apiRoles.length > 0 && viewRoles.length > 0, `${apiRoles} / ${viewRoles}`);
    ok('RATEPAYING_ROLES in the API is the same list the view grants rates on', JSON.stringify(apiRoles) === JSON.stringify(viewRoles));
    ok('No resident property read asks property_role directly any more (outside the residential-status label)',
      !/FROM property\.property_role\s+pr\b[\s\S]{0,200}pr\.customer_id\s*=\s*\$1\s+AND\s+pr\.is_current/.test(svcSrc));

    // ---------------------------------------------------------------------
    section('2. Sign-up with a property: linked at once, rates held back');
    const regA = await api('POST', '/api/portal/register', {
      email: 'alex.plt@example.com', password: 'correct horse battery staple', firstName: 'Alex', lastName: 'Nguyen',
      property: { addressText: P1.formatted_address.replace(/ Street\b/, ' St').replace(/ Road\b/, ' Rd').toLowerCase(), relationship: 'owner' },
    });
    const tokA = regA.body?.token;
    ok('Registration succeeds', regA.status === 201 || regA.status === 200, String(regA.status));
    ok('…and the property is linked straight away, matched despite the abbreviation and lower case', regA.body?.propertyLink?.mode === 'linked' && regA.body?.propertyLink?.propertyId === P1.id, JSON.stringify(regA.body?.propertyLink));
    let mine = (await api('GET', '/api/portal/properties', null, tokA)).body || [];
    let row = mine.find((x) => x.propertyId === P1.id);
    ok('My Properties shows it', !!row);
    ok('…as linked by the resident, not the council', row?.linkSource === 'self');
    ok('…with NO rates access and no balance yet', row?.ratesAccess === false && row?.ratesBalance == null);
    ok('…and the rates proof outstanding', row?.ratesStatus === 'unverified');
    ok('The rates assessment is not among the resident’s accounts yet', ((await api('GET', '/api/portal/assessments', null, tokA)).body || []).every((a) => a.id !== A1.id));
    ok('…and Home owes nothing on it', Number((await api('GET', '/api/portal/summary', null, tokA)).body?.rates?.accounts || 0) === 0);
    ok('The bin calendar for the property opens (the non-private part works now)', (await api('GET', `/api/portal/properties/${P1.id}/collections`, null, tokA)).status === 200);

    // ---------------------------------------------------------------------
    section('3. Proving the rates notice');
    let r = await api('POST', `/api/portal/property-links/${P1.id}/verify-rates`, { assessmentNumber: 'PLT-9999', noticeAmount: '1234.56' }, tokA);
    ok('A wrong assessment number is refused', r.status === 400);
    const wrongNumberMsg = msg(r);
    r = await api('POST', `/api/portal/property-links/${P1.id}/verify-rates`, { assessmentNumber: 'PLT-1001', noticeAmount: '1000.00' }, tokA);
    ok('The right number with the wrong amount is refused', r.status === 400);
    ok('…in the SAME words, so a guesser cannot tell which half was right',
      wrongNumberMsg.split('.')[0] === msg(r).split('.')[0] && /do not match/.test(msg(r)), msg(r));
    ok('…and it says how many attempts are left', /3 attempts left/.test(msg(r)), msg(r));
    const ev = (await tdb.query(`SELECT string_agg(coalesce(detail,''), ' ') AS d FROM property.portal_property_link_event e JOIN property.portal_property_link l ON l.id=e.link_id WHERE l.property_id=$1`, [P1.id])).rows[0].d || '';
    ok('What the resident typed is not kept in the history', !/PLT-9999|1000\.00/.test(ev));
    r = await api('POST', `/api/portal/property-links/${P1.id}/verify-rates`, { assessmentNumber: ' plt 1001 ', noticeAmount: '$1,234.56' }, tokA);
    ok('The assessment number and notice amount, typed loosely, are accepted', r.status === 201 || r.status === 200, msg(r));
    mine = (await api('GET', '/api/portal/properties', null, tokA)).body || [];
    row = mine.find((x) => x.propertyId === P1.id);
    ok('Rates access is now open', row?.ratesAccess === true && Number(row?.ratesBalance) === 987.65, JSON.stringify({ a: row?.ratesAccess, b: row?.ratesBalance }));
    ok('The assessment is now among the resident’s accounts', ((await api('GET', '/api/portal/assessments', null, tokA)).body || []).some((a) => a.id === A1.id));
    ok('The surname is not on the owner record, and that is flagged for an officer', (await tdb.query(`SELECT name_matches FROM property.portal_property_link WHERE property_id=$1 AND status='active'`, [P1.id])).rows[0]?.name_matches === false);

    // ---------------------------------------------------------------------
    section('4. A renter: the property yes, the rates never');
    const regB = await api('POST', '/api/portal/register', { email: 'bea.plt@example.com', password: 'correct horse battery staple', firstName: 'Bea', lastName: 'Renter' });
    const tokB = regB.body?.token;
    r = await api('POST', '/api/portal/property-links', { addressText: P1.formatted_address, relationship: 'tenant' }, tokB);
    ok('A renter links the same property', r.body?.mode === 'linked', msg(r));
    mine = (await api('GET', '/api/portal/properties', null, tokB)).body || [];
    row = mine.find((x) => x.propertyId === P1.id);
    ok('…and sees it with no rates access and no balance', row && row.ratesAccess === false && row.ratesBalance == null && row.ratesStatus === 'not_applicable');
    r = await api('POST', `/api/portal/property-links/${P1.id}/verify-rates`, { assessmentNumber: 'PLT-1001', noticeAmount: '1234.56' }, tokB);
    ok('Even holding the right notice details, a renter is refused the rates account', r.status === 400 && /owner or the managing agent/.test(msg(r)), msg(r));
    ok('…the assessment never reaches the renter', ((await api('GET', '/api/portal/assessments', null, tokB)).body || []).length === 0);
    ok('…nor its ledger', (await api('GET', `/api/portal/assessments/${A1.id}/ledger`, null, tokB)).status >= 400);
    let threw = false;
    try { await tdb.query(`UPDATE property.portal_property_link SET rates_status='verified', rates_verified_at=now(), rates_assessment_id=$2 WHERE property_id=$1 AND relationship='tenant'`, [P1.id, A1.id]); } catch { threw = true; }
    ok('The database itself refuses a renter holding a verified rates link', threw);
    ok('Resident A’s own link is untouched by any of that', ((await api('GET', '/api/portal/property-links', null, tokA)).body?.links || []).some((l) => l.propertyId === P1.id && l.ratesStatus === 'verified'));

    // ---------------------------------------------------------------------
    section('5. Privacy between residents');
    const linksB = (await api('GET', '/api/portal/property-links', null, tokB)).body?.links || [];
    ok('Each resident sees only their own links', linksB.length === 1 && linksB[0].relationship === 'tenant');
    ok('B cannot relabel A’s link (B gets their own, or nothing)', (await api('PATCH', `/api/portal/property-links/${P2.id}`, { relationship: 'owner' }, tokB)).status === 404);
    ok('B cannot remove a property that is not linked to them', (await api('DELETE', `/api/portal/property-links/${P2.id}`, null, tokB)).status === 404);
    ok('A renter changing to owner starts the rates proof again, rather than inheriting anything',
      (await api('PATCH', `/api/portal/property-links/${P1.id}`, { relationship: 'owner' }, tokB)).body?.ratesStatus === 'unverified');
    await api('PATCH', `/api/portal/property-links/${P1.id}`, { relationship: 'tenant' }, tokB);

    // ---------------------------------------------------------------------
    section('6. Too many wrong attempts lock the check');
    const regC = await api('POST', '/api/portal/register', { email: 'cal.plt@example.com', password: 'correct horse battery staple', firstName: 'Cal', lastName: 'Owner', property: { addressText: P2.formatted_address, relationship: 'owner' } });
    const tokC = regC.body?.token;
    for (let i = 0; i < 5; i++) r = await api('POST', `/api/portal/property-links/${P2.id}/verify-rates`, { assessmentNumber: 'PLT-1002', noticeAmount: String(1 + i) }, tokC);
    ok('The fifth wrong attempt locks it', /locked/.test(msg(r)), msg(r));
    r = await api('POST', `/api/portal/property-links/${P2.id}/verify-rates`, { assessmentNumber: 'PLT-1002', noticeAmount: '777.00' }, tokC);
    ok('…and while locked, even the right details are refused', r.status === 400 && /Too many attempts/.test(msg(r)), msg(r));
    ok('…the property itself still works', ((await api('GET', '/api/portal/properties', null, tokC)).body || []).some((x) => x.propertyId === P2.id && x.ratesStatus === 'locked'));

    // ---------------------------------------------------------------------
    section('7. The officer’s side');
    const queue = (await api('GET', '/api/customers/resident-links?queue=check', null, staffTok)).body || [];
    const qA = queue.find((x) => x.propertyId === P1.id && x.customer && /Alex/.test(x.customer));
    const qC = queue.find((x) => x.propertyId === P2.id);
    ok('The name mismatch is in the queue', qA && qA.nameMatches === false, JSON.stringify(qA || {}).slice(0, 200));
    ok('…so is the locked check, and it comes first', qC && queue.indexOf(qC) < queue.indexOf(qA));
    ok('…with the owners of record beside it', /Olive Owner/.test(qA?.ownersOfRecord || ''));
    const rec = (await api('GET', `/api/customers/resident-links/owners-of-record/${P1.id}`, null, staffTok)).body;
    ok('Owners of record and assessments are available to the officer', rec?.owners?.some((o) => o.name === 'Olive Owner') && rec?.assessments?.some((a) => a.assessmentNumber === 'PLT-1001'));
    ok('A grant without a note is refused', (await api('POST', `/api/customers/resident-links/${qC.id}/act`, { action: 'grant_rates' }, staffTok)).status === 400);
    r = await api('POST', `/api/customers/resident-links/${qC.id}/act`, { action: 'unlock', note: 'Rang them, they had an old notice' }, staffTok);
    ok('An officer can unlock the check', r.status === 201 || r.status === 200);
    r = await api('POST', `/api/portal/property-links/${P2.id}/verify-rates`, { assessmentNumber: 'PLT-1002', noticeAmount: '777' }, tokC);
    ok('…after which the resident proves it themselves', r.body?.ratesStatus === 'verified', msg(r));
    const evs = (await api('GET', `/api/customers/resident-links/${qC.id}/events`, null, staffTok)).body || [];
    ok('The history shows the failures, the lock, the unlock and the success', ['rates_failed', 'rates_locked', 'rates_verified'].every((e) => evs.some((x) => x.event === e)), evs.map((e) => e.event).join(','));
    r = await api('POST', `/api/customers/resident-links/${qA.id}/act`, { action: 'query', note: 'Surname differs: check the title' }, staffTok);
    ok('An officer can query a link with a note', r.body?.staffCheck === 'queried');
    r = await api('POST', `/api/customers/resident-links/${qA.id}/act`, { action: 'remove_rates', note: 'Not on title' }, staffTok);
    ok('…and remove the rates access', r.body?.ratesStatus === 'unverified');
    ok('…which the resident loses at once', ((await api('GET', '/api/portal/assessments', null, tokA)).body || []).every((a) => a.id !== A1.id));
    r = await api('POST', `/api/customers/resident-links/${qA.id}/act`, { action: 'record', note: 'Joint owner per title search' }, staffTok);
    ok('Recording promotes the link into the council’s property record', r.body?.staffCheck === 'recorded' && r.body?.role === 'owner');
    const roleRow = (await tdb.query(`SELECT 1 FROM property.property_role pr JOIN property.portal_account pa ON pa.customer_id=pr.customer_id WHERE pa.email='alex.plt@example.com' AND pr.property_id=$1 AND pr.is_current AND pr.role='owner'`, [P1.id])).rows.length;
    ok('…a property_role now exists for the resident', roleRow === 1);
    mine = (await api('GET', '/api/portal/properties', null, tokA)).body || [];
    row = mine.find((x) => x.propertyId === P1.id);
    ok('…and the resident now holds it on the council’s record, with rates', row?.linkSource === 'council' && row?.ratesAccess === true);

    // ---------------------------------------------------------------------
    section('8. An address the register cannot place still goes to an officer');
    const regD = await api('POST', '/api/portal/register', { email: 'dee.plt@example.com', password: 'correct horse battery staple', firstName: 'Dee', lastName: 'New', property: { addressText: '999 Nowhere Lane, Testville', relationship: 'owner' } });
    const tokD = regD.body?.token;
    ok('An unknown address at sign-up becomes a claim, and sign-up still succeeds', regD.body?.propertyLink?.mode === 'claim' && !!tokD, JSON.stringify(regD.body?.propertyLink));
    ok('…which is pending with the council', ((await api('GET', '/api/portal/property-claims', null, tokD)).body || []).some((c) => c.status === 'pending'));
    // A claim for an address that IS on the register is overtaken when the resident links it.
    await tdb.query(`INSERT INTO property.portal_property_claim (account_id, customer_id, address_text, relationship) SELECT id, customer_id, $1, 'owner' FROM property.portal_account WHERE email='dee.plt@example.com'`, [P3.formatted_address]);
    r = await api('POST', '/api/portal/property-links', { addressText: P3.formatted_address, relationship: 'owner', assessmentNumber: 'PLT-1003', noticeAmount: '500.00' }, tokD);
    ok('Linking with the notice details in one go opens the rates too', r.body?.mode === 'linked' && r.body?.rates?.ratesStatus === 'verified', JSON.stringify(r.body));
    const claimsD = (await api('GET', '/api/portal/property-claims', null, tokD)).body || [];
    ok('…and the earlier request for that address is closed, not left pending beside it',
      claimsD.some((c) => c.addressText === P3.formatted_address && c.status === 'superseded'));
    ok('Linking the same property twice is refused', (await api('POST', '/api/portal/property-links', { addressText: P3.formatted_address, relationship: 'owner' }, tokD)).status === 400);

    // ---------------------------------------------------------------------
    section('9. No notice issued yet: an officer checks, and it is not a failed attempt');
    r = await api('POST', '/api/portal/property-links', { addressText: P4.formatted_address, relationship: 'agent', assessmentNumber: 'PLT-1004', noticeAmount: '1.00' }, tokD);
    ok('The property is linked and the rates go to a staff check', r.body?.mode === 'linked' && r.body?.rates?.ratesStatus === 'staff_check', JSON.stringify(r.body?.rates));
    ok('…with no attempt counted against the resident', Number((await tdb.query(`SELECT failed_attempts FROM property.portal_property_link WHERE property_id=$1 AND status='active'`, [P4.id])).rows[0]?.failed_attempts) === 0);
    const rq = ((await api('GET', '/api/customers/resident-links?queue=rates', null, staffTok)).body || []).find((x) => x.propertyId === P4.id);
    ok('It is in the officer’s rates queue', !!rq);
    r = await api('POST', `/api/customers/resident-links/${rq.id}/act`, { action: 'grant_rates', assessmentId: A4.id, note: 'Agency agreement sighted' }, staffTok);
    ok('An officer grants it', r.body?.ratesStatus === 'verified');
    ok('…and the agent now has the account', ((await api('GET', '/api/portal/assessments', null, tokD)).body || []).some((a) => a.id === A4.id));

    // ---------------------------------------------------------------------
    section('10. The council’s settings');
    let s = (await api('GET', '/api/customers/resident-links/settings', null, staffTok)).body;
    ok('Defaults: self-linking on, assessment number and notice amount, five attempts', s?.selfLink === true && s?.ratesProof === 'assessment_and_notice' && s?.maxAttempts === 5);
    ok('A nonsense setting is refused', (await api('PATCH', '/api/customers/resident-links/settings', { ratesProof: 'trust_me' }, staffTok)).status === 400);
    s = (await api('PATCH', '/api/customers/resident-links/settings', { ratesProof: 'assessment_only' }, staffTok)).body;
    ok('The council can choose the assessment number only', s?.ratesProof === 'assessment_only');
    ok('…and residents are told which', (await api('GET', '/api/portal/property-links', null, tokB)).body?.ratesProof === 'assessment_only');
    await api('DELETE', `/api/portal/property-links/${P1.id}`, null, tokB);
    r = await api('POST', '/api/portal/property-links', { addressText: P1.formatted_address, relationship: 'owner', assessmentNumber: 'PLT-1001' }, tokB);
    ok('…in which case the number alone opens the rates', r.body?.rates?.ratesStatus === 'verified', JSON.stringify(r.body?.rates));
    await api('PATCH', '/api/customers/resident-links/settings', { selfLink: false }, staffTok);
    r = await api('POST', '/api/portal/property-links', { addressText: P2.formatted_address, relationship: 'owner' }, tokD);
    ok('With self-linking off, adding a property is the staff-verified claim again', r.body?.mode === 'claim', JSON.stringify(r.body));
    await api('PATCH', '/api/customers/resident-links/settings', { selfLink: true, ratesProof: 'assessment_and_notice' }, staffTok);

    // ---------------------------------------------------------------------
    section('11. Removing a property');
    r = await api('DELETE', `/api/portal/property-links/${P1.id}`, null, tokB);
    ok('A resident can remove a property they linked', r.body?.ok === true);
    ok('…and it is gone from My Properties', !((await api('GET', '/api/portal/properties', null, tokB)).body || []).some((x) => x.propertyId === P1.id));
    ok('…and from the rates accounts', ((await api('GET', '/api/portal/assessments', null, tokB)).body || []).length === 0);
    r = await api('DELETE', `/api/portal/property-links/${P1.id}`, null, tokA);
    ok('A property held on the council’s record cannot be removed from the app', r.status === 400 && /council/.test(msg(r)), msg(r));
    const lC = ((await api('GET', '/api/customers/resident-links', null, staffTok)).body || []).find((x) => x.propertyId === P2.id);
    ok('An officer removing a link needs a reason', (await api('POST', `/api/customers/resident-links/${lC.id}/act`, { action: 'end' }, staffTok)).status === 400);
    r = await api('POST', `/api/customers/resident-links/${lC.id}/act`, { action: 'end', note: 'Sold in September' }, staffTok);
    ok('…and with one, it ends', r.body?.status === 'ended');
    ok('…the resident loses the property and its rates', !((await api('GET', '/api/portal/properties', null, tokC)).body || []).some((x) => x.propertyId === P2.id)
      && ((await api('GET', '/api/portal/assessments', null, tokC)).body || []).length === 0);
    ok('…and the ended link is listed under Ended for the officer', ((await api('GET', '/api/customers/resident-links?queue=ended', null, staffTok)).body || []).some((x) => x.id === lC.id && x.endReason === 'Sold in September'));
    ok('A resident cannot reach the officer’s screens', (await api('GET', '/api/customers/resident-links', null, tokA)).status === 401);
  } catch (e) {
    fail++; fails.push('Unexpected error: ' + (e && e.message)); console.error(e);
  } finally {
    await cleanup(admin);
  }
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failed:\n  - ' + fails.join('\n  - ')); process.exit(1); }
})();
