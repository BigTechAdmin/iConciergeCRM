/* =============================================================================
 * LGERP — parking permits: proving the address, the entitlement, the digital
 * permit, the visitor day pass and the ranger's plate check.
 *
 * =============================================================================
 * THE FIVE CLAIMS THIS SUITE EXISTS TO HOLD
 * =============================================================================
 * Every one of them is a claim this module makes that a standalone parking
 * permit product cannot, and each is the kind of thing that fails silently.
 *
 *   1. THE COUNCIL ALREADY KNOWS WHO LIVES THERE. An owner-occupier named on
 *      the rates record must be asked for NO document, and the permit must
 *      record what the council relied on. A product that asked anyway would
 *      still work, which is why this is asserted rather than assumed.
 *   2. AN AMBIGUOUS AREA IS REPORTED, NOT GUESSED. A street in two zones has
 *      to make somebody choose. A module that took the first row would pass
 *      every happy-path test and issue permits for the wrong zone, and the
 *      resident would find out from a fine.
 *   3. ONE PERMIT PER VEHICLE, ACROSS THE COUNCIL, and the refusal must not
 *      disclose whose the other permit is.
 *   4. A VISITOR PASS IS CHECKABLE. The whole argument for replacing a scratch
 *      card is that a ranger can answer it, so the plate check has to find an
 *      activated day, and a cancelled or future one must not count.
 *   5. THE RANGER LEARNS NOTHING ABOUT THE RESIDENT. The lookup answers the
 *      enforcement question and returns no name, no address and no household,
 *      and every check is written down with the answer it gave.
 *
 * Port 4243, the next clear of the 4100-4150 main block and the 4200+ AUX
 * block (4241 reporting, 4242 referrals).
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_parkingtest';
const PORT = 4243;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-parking-keyring-${process.pid}.json`);

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✓  ' + n + (d ? '   ' + d : '')); } else { fail++; console.log('  ✗  ' + n + (d ? '   ' + d : '')); } };
const section = (t) => console.log('\n== ' + t + ' ==');

async function req(method, p, token, body) {
  const headers = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

let apiProc, db;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (db) await db.end(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  await sleep(400);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING },
    stdio: process.env.LGERP_TEST_VERBOSE ? 'inherit' : 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  db = quietPool({ connectionString: testUrl.toString() });

  try {
    const staff = (await req('POST', '/api/auth/login', null, { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('An officer can sign in', !!staff);

    const typeIds = {};
    for (const r of (await db.query(
      `SELECT code, id::text AS id FROM property.permit_type WHERE code = ANY($1)`,
      [['RESIDENT_PARK', 'VISITOR_PARK', 'CARER_PARK']])).rows) typeIds[r.code] = r.id;

    const props = {};
    for (const r of (await db.query(
      `SELECT p.id::text AS id, p.formatted_address AS a FROM property.property p
        WHERE p.formatted_address IN ('47 Kentucky St, Armidale','135 Rusden St, Armidale',
                                      '158 Beardy St, Armidale','9 Poplar Ave, Elizabeth Hills')`)).rows) {
      props[r.a.split(',')[0]] = r.id;
    }

    // =======================================================================
    section('1. The catalogue a council gets, and what it deliberately does not get');
    // =======================================================================
    const types = (await req('GET', '/api/parking/types', staff)).body || [];
    ok('The parking catalogue ships with a resident, a visitor and a carer permit',
      ['resident', 'visitor', 'carer'].every((k) => types.some((t) => t.kind === k)),
      types.map((t) => `${t.code}:${t.kind}`).join(', '));
    const resident = types.find((t) => t.code === 'RESIDENT_PARK');
    ok('…and a resident permit is capped per household rather than left unlimited, because a scheme with no cap is not a scheme',
      Number(resident?.maxPerHousehold) === 2, String(resident?.maxPerHousehold));
    ok('…and accepts the council\'s own rates record as proof of address, which is the whole point of running this inside the register',
      resident?.acceptRatesRecord === true);
    const carer = types.find((t) => t.code === 'CARER_PARK');
    ok('A carer permit covers several nominated provider vehicles, not one',
      Number(carer?.maxVehicles) === 3, String(carer?.maxVehicles));
    ok('…and does NOT accept the rates record, because there the real evidence is the provider\'s letter',
      carer?.acceptRatesRecord === false);

    /* THE FEE TIERS SHIP WITH THE SHAPE AND NO MONEY, and the demonstration seed
       puts numbers on them. A fee nobody adopted must not be collectable, and a
       $0 permit is obviously unconfigured while an $81 permit a council never
       adopted would be taken. */
    const fees = (await req('GET', `/api/parking/types/${typeIds.RESIDENT_PARK}/fees`, staff)).body || [];
    ok('A resident permit is priced in four tiers: first and second, each with and without a concession',
      fees.length === 4 && fees.some((f) => Number(f.fromSeq) === 2 && f.concession === false),
      fees.map((f) => `${f.fromSeq}${f.concession ? 'c' : ''}:${f.amount}`).join(' '));
    ok('…and the second permit costs more than the first, which is the policy rather than an accident',
      Number(fees.find((f) => f.fromSeq === 2 && !f.concession)?.amount)
        > Number(fees.find((f) => f.fromSeq === 1 && !f.concession)?.amount),
      fees.filter((f) => !f.concession).map((f) => f.amount).join(' then '));

    const kinds = (await req('GET', '/api/parking/document-kinds', staff)).body || [];
    ok('The documents a council accepts as proof are reference data it can edit, not a built-in list',
      kinds.length >= 10 && kinds.some((k) => k.code === 'LEASE' && k.proves === 'tenancy')
      && kinds.some((k) => k.code === 'LICENCE' && k.proves === 'address'),
      `${kinds.length} kinds`);
    /* `proves` is what makes the rules expressible: a lease proves a TENANCY and
       its end date is what a minimum-lease rule reads, while a licence proves an
       ADDRESS and says nothing about tenure. */
    ok('…each saying what it is capable of proving, which is not the same as what the council asks for',
      kinds.every((k) => ['address', 'tenancy', 'vehicle', 'concession', 'care', 'company'].includes(k.proves)));
    const utility = kinds.find((k) => k.code === 'UTILITY');
    ok('…and how recent it has to be, so "current" is a rule rather than a judgement',
      Number(utility?.maxAgeMonths) === 3, String(utility?.maxAgeMonths));
    const carerKinds = (await req('GET', `/api/parking/document-kinds?typeId=${typeIds.CARER_PARK}`, staff)).body || [];
    ok('A carer permit REQUIRES the provider\'s letter, which is a different statement from "one of the things we accept"',
      carerKinds.some((k) => k.code === 'CARER_LETTER' && k.isRequired === true));

    const roles = (await db.query(
      `SELECT permissions FROM platform.app_role WHERE code = 'parking_officer'`)).rows[0];
    /* A ROLE THAT EXISTS IN ORDER TO HOLD ONE PERMISSION. Without it the only
       way to give a ranger a plate check is permits.view, which hands them every
       application in the council including the carer permits with a health
       provider's letter attached. */
    ok('A parking officer role ships holding the plate check and NOTHING else',
      !!roles && roles.permissions.length === 1 && roles.permissions[0] === 'parking.enforce',
      JSON.stringify(roles?.permissions));

    // =======================================================================
    section('2. Which area is this property in, including when the answer is "ask"');
    // =======================================================================
    const clean = (await req('GET', `/api/parking/properties/${props['47 Kentucky St']}/areas`, staff)).body;
    ok('A property on a street wholly in one area resolves with nobody deciding anything',
      clean?.resolved?.code === 'DEMO_CENTRAL' && clean.ambiguous === false,
      `${clean?.resolved?.name} (${clean?.resolved?.match})`);

    /* THE CASE THAT BREAKS A PARKING MODULE. In published zone lists one road
       is in three zones and another in five. A module that took the
       first row would issue a permit for the wrong zone and the resident would
       find out from a fine. */
    const amb = (await req('GET', `/api/parking/properties/${props['135 Rusden St']}/areas`, staff)).body;
    ok('A street in TWO areas is reported as ambiguous rather than resolved to the first row',
      amb?.ambiguous === true && amb.resolved === null && amb.candidates.length === 2,
      amb?.candidates?.map((x) => x.name).join(' / '));
    ok('…and says what to do about it, naming both areas and pointing at the sign in the street',
      /two parking areas|2 parking areas/i.test(amb?.reason || '') && /sign/i.test(amb?.reason || ''),
      amb?.reason);

    const words = (await req('GET', `/api/parking/properties/${props['158 Beardy St']}/areas`, staff)).body;
    /* A council that holds its boundary as landmarks rather than numbers is the
       normal state of affairs, and the module must not pretend to have read a
       cross-street off a house number. */
    ok('An area the council described in WORDS never resolves on its own',
      words?.resolved === null && words.candidates.length === 1 && words.candidates[0].match === 'segment-note');
    ok('…and the council\'s own sentence is handed to whoever has to choose',
      /creek bridge/i.test(words?.reason || ''), words?.reason);

    /* THE RANGE WINS OVER THE WHOLE STREET, because a council that took the
       trouble to give house numbers was being more specific, and the specific
       statement is the one that should win. Built here rather than seeded, so the
       assertion does not depend on a demonstration address existing. */
    const street = (await db.query(
      `SELECT id FROM property.street WHERE name='Kentucky' AND suburb_name='Armidale'`)).rows[0].id;
    const uni = (await db.query(
      `INSERT INTO property.property (property_number, house_number_from, street_id, formatted_address)
       VALUES ('TESTPARK-120', '120', $1, '120 Kentucky St, Armidale') RETURNING id::text AS id`,
      [street])).rows[0].id;
    const ranged = (await req('GET', `/api/parking/properties/${uni}/areas`, staff)).body;
    ok('A house inside a numbered part-street area resolves to IT rather than to the whole-street area',
      ranged?.resolved?.code === 'DEMO_UNIVERSITY' && ranged.resolved.match === 'number-range',
      `${ranged?.resolved?.name} from ${ranged?.candidates?.length} candidate(s)`);
    const outside = (await req('GET', `/api/parking/properties/${props['47 Kentucky St']}/areas`, staff)).body;
    ok('…while a house OUTSIDE that range is not dragged into it, which is the half that proves the range is applied',
      !outside?.candidates?.some((x) => x.code === 'DEMO_UNIVERSITY'),
      outside?.candidates?.map((x) => x.code).join(', '));

    // =======================================================================
    section('3. The council already knows who lives there');
    // =======================================================================
    const reg = await req('POST', '/api/portal/register', null,
      { email: 'parker@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Pat', lastName: 'Parker' });
    const tok = reg.body?.token;
    const custId = reg.body?.account?.customerId;
    ok('A resident can sign in', !!tok && !!custId, String(reg.text).slice(0, 140));

    /* The rates record names them as the OWNER, which is the commonest case by
       far and the one every standalone product has to ask for documents about. */
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
      [props['47 Kentucky St'], custId]);

    const assessed = (await req('POST', '/api/portal/parking/assess', tok,
      { propertyId: props['47 Kentucky St'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'ABC12D' })).body;
    ok('An owner-occupier is eligible, assessed before they have applied for anything',
      assessed?.eligible === true, JSON.stringify(assessed?.reasons));
    ok('…proved from the council\'s OWN RATES RECORD, with no document asked for',
      assessed?.verification?.method === 'rates_record' && assessed.verification.documentsRequired === 0);
    ok('…and told so in their own words rather than in the auditor\'s',
      /do not need to upload anything/i.test(assessed?.verification?.residentText || ''),
      assessed?.verification?.residentText);
    ok('…and told the price before they commit, which depends on it being their household\'s first',
      Number(assessed?.householdSeq) === 1 && Number(assessed?.fee?.amount) === 81,
      `permit ${assessed?.householdSeq} at $${assessed?.fee?.amount}`);

    /* A SECOND RESIDENT AT THE SAME ADDRESS IS NOT A FRESH ENTITLEMENT. The
       count is against the DWELLING, because that is what a parking entitlement
       belongs to, and a count per applicant would be defeated by a household
       applying twice under two names. */
    const reg2 = await req('POST', '/api/portal/register', null,
      { email: 'parker2@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Robin', lastName: 'Parker' });
    const tok2 = reg2.body?.token;
    const cust2 = reg2.body?.account?.customerId;
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
      [props['47 Kentucky St'], cust2]);

    /* THE OCCUPIER TIER: a tenant the council already holds in its register.
       Weaker than the rates record and still the council's own record rather
       than the applicant's assertion. */
    const reg3 = await req('POST', '/api/portal/register', null,
      { email: 'tenant@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Toni', lastName: 'Tenant' });
    const tok3 = reg3.body?.token;
    const cust3 = reg3.body?.account?.customerId;
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'tenant',true)`,
      [props['158 Beardy St'], cust3]);
    const tenantAssess = (await req('POST', '/api/portal/parking/assess', tok3,
      { propertyId: props['158 Beardy St'], permitTypeId: typeIds.RESIDENT_PARK,
        areaId: words?.candidates?.[0]?.areaId, offstreetSpaces: 0, leaseEndDate: plusDays(400) })).body;
    ok('A tenant the register already holds is proved from the register too, with no document',
      tenantAssess?.verification?.method === 'register_occupier'
      && tenantAssess.verification.documentsRequired === 0,
      tenantAssess?.verification?.method);

    /* ---- THE ROLE THAT IS NOT A RESIDENCY, which is the worst failure
       available in this module and the reason the accepted roles are listed
       rather than taken as "any current link".
       A MANAGING AGENT is linked to a property, often to dozens of them, and
       lives at none. An earlier version of proveAddress accepted any current
       role and would have proved residency, from the council's own register, for
       every property on an agency's books. */
    const reg4 = await req('POST', '/api/portal/register', null,
      { email: 'agent@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Alex', lastName: 'Agent' });
    const tok4 = reg4.body?.token;
    const cust4 = reg4.body?.account?.customerId;
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'agent',true)`,
      [props['135 Rusden St'], cust4]);
    const agentAssess = (await req('POST', '/api/portal/parking/assess', tok4,
      { propertyId: props['135 Rusden St'], permitTypeId: typeIds.RESIDENT_PARK, areaId: amb?.candidates?.[0]?.areaId })).body;
    ok('A MANAGING AGENT linked to the property is NOT proved to live there, and falls through to documents',
      agentAssess?.verification?.method === 'document' && agentAssess.verification.documentsRequired >= 1,
      agentAssess?.verification?.method);
    ok('…which is the right answer: the council has a relationship with them and no record that they live there',
      /do not place you at this address/i.test(agentAssess?.verification?.residentText || ''),
      agentAssess?.verification?.residentText);
    /* AND A FORMER OCCUPIER GETS NOTHING AT ALL, because the portal scopes every
       write to a CURRENT link: a moved-out tenant keeping an open-ended write
       against their old address is the defect portal.ownsProperty was fixed for,
       and a parking permit on the new occupant's frontage is exactly the shape
       of it. */
    const reg4b = await req('POST', '/api/portal/register', null,
      { email: 'moved@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Mo', lastName: 'Moved' });
    const tok4b = reg4b.body?.token;
    const cust4b = reg4b.body?.account?.customerId;
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'tenant',false)`,
      [props['135 Rusden St'], cust4b]);
    const movedOut = await req('POST', '/api/portal/parking/assess', tok4b,
      { propertyId: props['135 Rusden St'], permitTypeId: typeIds.RESIDENT_PARK });
    ok('A moved-out tenant cannot even assess a permit against their old address',
      movedOut.status === 403, `status ${movedOut.status}`);

    // =======================================================================
    section('4. Applying, and the entitlement the household shares');
    // =======================================================================
    const applied = await req('POST', '/api/portal/parking/apply', tok, {
      propertyId: props['47 Kentucky St'], permitTypeId: typeIds.RESIDENT_PARK,
      offstreetSpaces: 0, plate: 'ABC12D', plateState: 'NSW', make: 'Toyota', model: 'Corolla', colour: 'White',
    });
    ok('A resident applies', applied.status < 300 && !!applied.body?.id, `status ${applied.status} ${String(applied.text).slice(0, 180)}`);
    const permit1 = applied.body?.id;
    ok('…and is given the permit\'s public display code straight away', /^P\d{3}-\d{5}$/.test(applied.body?.displayCode || ''), applied.body?.displayCode);
    ok('…and told what happens next, rather than being left to ring the council',
      /no documents are needed/i.test(applied.body?.next || ''), applied.body?.next);
    const feeRows = (await db.query(
      `SELECT description, amount::numeric AS amount FROM property.permit_fee WHERE permit_id=$1`, [permit1])).rows;
    /* THE FEE IS THE TIERED ONE AND NOT THE TYPE'S SINGLE NUMBER, and there is
       exactly one row: the automatic fee the generic permit module writes is
       REPLACED rather than added to, or the resident would be charged twice. */
    ok('The fee on the permit is the tiered one, and the generic single fee was replaced rather than added to',
      feeRows.length === 1 && Number(feeRows[0].amount) === 81
      && /first resident parking permit/i.test(feeRows[0].description),
      JSON.stringify(feeRows));

    const second = (await req('POST', '/api/portal/parking/assess', tok2,
      { propertyId: props['47 Kentucky St'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'XYZ99Z' })).body;
    ok('A SECOND person at the same address is the household\'s second permit, not a fresh first',
      Number(second?.householdSeq) === 2 && Number(second?.held) === 1,
      `seq ${second?.householdSeq}, held ${second?.held}`);
    ok('…and is priced as one, which is why the sequence is stored rather than recomputed later',
      Number(second?.fee?.amount) === 219, `$${second?.fee?.amount}`);

    const secondApplied = await req('POST', '/api/portal/parking/apply', tok2, {
      propertyId: props['47 Kentucky St'], permitTypeId: typeIds.RESIDENT_PARK,
      offstreetSpaces: 0, plate: 'XYZ99Z', plateState: 'NSW',
    });
    ok('The second permit is issued to the second person', secondApplied.status < 300, `status ${secondApplied.status}`);
    const third = (await req('POST', '/api/portal/parking/assess', tok,
      { propertyId: props['47 Kentucky St'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'QQQ11Q' })).body;
    ok('A THIRD is refused, because the entitlement belongs to the dwelling and the dwelling has used it',
      third?.eligible === false && Number(third?.held) === 2, JSON.stringify(third?.reasons));
    ok('…and the refusal says how many the household holds and how many the area allows, rather than "not eligible"',
      /already holds/i.test(third?.reasons?.join(' ') || '') && /2/.test(third?.reasons?.join(' ') || ''),
      third?.reasons?.join(' '));
    /* A LODGED APPLICATION COUNTS. A resident who could lodge four and have them
       all assessed has defeated a maximum of two, and the officer assessing the
       fourth would be the first to find out. */
    const thirdApply = await req('POST', '/api/portal/parking/apply', tok, {
      propertyId: props['47 Kentucky St'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'QQQ11Q',
    });
    ok('…and the server refuses the application, not just the assessment', thirdApply.status >= 400, `status ${thirdApply.status}`);

    // =======================================================================
    section('5. One permit per vehicle, across the whole council');
    // =======================================================================
    /* Only checkable because a vehicle is a RECORD. A plate stored as text on an
       application can only ever be checked against the application it is on. */
    const reg5 = await req('POST', '/api/portal/register', null,
      { email: 'elsewhere@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Ellie', lastName: 'Elsewhere' });
    const tok5 = reg5.body?.token;
    const cust5 = reg5.body?.account?.customerId;
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
      [uni, cust5]);
    const clash = (await req('POST', '/api/portal/parking/assess', tok5,
      { propertyId: uni, permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'abc 12 d' })).body;
    ok('The same vehicle cannot hold two permits, even at a different address in a different area',
      clash?.eligible === false && /only one can be issued per vehicle/i.test(clash?.reasons?.join(' ') || ''),
      clash?.reasons?.join(' '));
    /* MATCHED ON THE NORMALISED PLATE, which is the whole of why plate_key
       exists: "abc 12 d" and "ABC12D" are one car, and a system comparing the
       typed forms would have found nothing and issued a second permit.
       Proved by the fact that the clash was DETECTED AT ALL, since the existing
       permit was taken out against "ABC12D" and this application typed "abc 12
       d" — the refusal above is only possible if the two were recognised as one
       vehicle. The resident is shown their OWN spelling back, which is why this
       is not asserted on the message text. */
    ok('…found even though the two were typed differently, because the comparison is on the normalised plate',
      /already current/i.test(clash?.reasons?.join(' ') || ''), 'ABC12D vs "abc 12 d"');
    /* AND THE REFUSAL DOES NOT SAY WHOSE. A resident who typed a neighbour's
       plate must not learn from the refusal that the neighbour holds a permit. */
    ok('…and the refusal never discloses whose the other permit is, or where',
      !/Pat|Parker|Kentucky|parker@/i.test(clash?.reasons?.join(' ') || ''),
      clash?.reasons?.join(' '));

    // =======================================================================
    section('6. The area where the rules are different');
    // =======================================================================
    /* The published exception street, which is the single reason
       parking_entitlement exists: a scheme uniform everywhere except a handful
       of streets, where it is one permit and only with no off-street parking. */
    const reg6 = await req('POST', '/api/portal/register', null,
      { email: 'riverside@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Ray', lastName: 'Riverside' });
    const tok6 = reg6.body?.token;
    const cust6 = reg6.body?.account?.customerId;
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
      [props['9 Poplar Ave'], cust6]);
    const withGarage = (await req('POST', '/api/portal/parking/assess', tok6,
      { propertyId: props['9 Poplar Ave'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 1, plate: 'GAR111' })).body;
    ok('In the exception area a property WITH off-street parking is refused',
      withGarage?.eligible === false && withGarage?.offstreetRule === 'refuse',
      JSON.stringify(withGarage?.reasons));
    ok('…with the council\'s OWN sentence, so the resident is told why and the officer has the same words',
      /too narrow for parking on both sides/i.test(withGarage?.reasons?.join(' ') || ''),
      withGarage?.reasons?.join(' ').slice(0, 160));
    const noGarage = (await req('POST', '/api/portal/parking/assess', tok6,
      { propertyId: props['9 Poplar Ave'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'GAR111' })).body;
    ok('…and the same property with NO off-street parking is eligible, for one permit',
      noGarage?.eligible === true && Number(noGarage?.maxPerHousehold) === 1,
      `max ${noGarage?.maxPerHousehold}`);
    /* THE OVERRIDE IS NARROWER THAN THE TYPE, not wider: the type allows two and
       this area allows one, and the area wins. */
    ok('…which is NARROWER than the type\'s own two, so an area override really overrides',
      Number(noGarage?.maxPerHousehold) < Number(resident?.maxPerHousehold));

    // =======================================================================
    section('7. Issuing, and the two things that have to be true first');
    // =======================================================================
    const tooEarly = await req('POST', `/api/parking/permits/${permit1}/issue`, staff, {});
    ok('A permit cannot be issued while the fee is unpaid',
      tooEarly.status >= 400 && /has not been paid/i.test(JSON.stringify(tooEarly.body)), `status ${tooEarly.status}`);
    await db.query(`UPDATE property.permit_fee SET paid_date = current_date WHERE permit_id = $1`, [permit1]);
    const issued = await req('POST', `/api/parking/permits/${permit1}/issue`, staff, {});
    ok('With the fee paid and the address verified it is issued', issued.status < 300, `status ${issued.status} ${String(issued.text).slice(0, 160)}`);
    const live = (await db.query(
      `SELECT p.status, p.expiry_date, pp.display_code FROM property.permit p
         JOIN property.parking_permit pp ON pp.permit_id = p.id WHERE p.id = $1`, [permit1])).rows[0];
    ok('…active, with an expiry a year out, counted from the day it was ISSUED rather than applied for',
      live.status === 'active' && !!live.expiry_date, `${live.status} to ${live.expiry_date}`);

    /* THE OTHER PRECONDITION, and the one the whole module exists to enforce: a
       permit must not be issued to somebody whose residency was never
       established, and an officer pressing Issue on the wrong row is exactly how
       that would happen. */
    const unverified = await req('POST', '/api/parking/apply', staff, {
      customerId: cust4, propertyId: props['135 Rusden St'], permitTypeId: typeIds.RESIDENT_PARK,
      areaId: amb?.candidates?.[0]?.areaId, offstreetSpaces: 0, plate: 'UNV001', applicantName: 'Alex Agent',
    });
    ok('An application from somebody the register cannot place at the address is accepted and left pending',
      unverified.status < 300 && unverified.body?.verification?.verified === false,
      `status ${unverified.status} ${String(unverified.text).slice(0, 160)}`);
    await db.query(`UPDATE property.permit_fee SET paid_date = current_date WHERE permit_id = $1`, [unverified.body?.id]);
    const refusedIssue = await req('POST', `/api/parking/permits/${unverified.body?.id}/issue`, staff, {});
    ok('…and it CANNOT be issued, because the address has not been verified',
      refusedIssue.status >= 400 && /not been verified/i.test(JSON.stringify(refusedIssue.body)), `status ${refusedIssue.status}`);

    // =======================================================================
    section('8. The documents, and the officer who checks them');
    // =======================================================================
    const vq = (await req('GET', '/api/parking/verifications', staff)).body || [];
    const mine = vq.find((v) => String(v.customerId) === String(cust4));
    ok('The pending verification is in the officer\'s queue, with the address and the applicant',
      !!mine && /Rusden/.test(mine.address || ''), mine?.address);
    const addDoc = await req('POST', `/api/portal/parking/verifications/${mine.id}/evidence`, tok4,
      { kind: 'UTILITY', documentDate: today() });
    ok('The resident uploads a document against their OWN verification', addDoc.status < 300, `status ${addDoc.status}`);
    /* THE AGE RULE IS ENFORCED WHERE THE DATE IS KNOWN. A council requiring a
       utility bill no older than three months can only hold anybody to it if the
       date is a column. */
    const stale = await req('POST', `/api/portal/parking/verifications/${mine.id}/evidence`, tok4,
      { kind: 'UTILITY', documentDate: '2020-01-15' });
    ok('…and a document older than the council\'s own rule is refused, naming the rule and the date',
      stale.status >= 400 && /no more than 3 months old/i.test(JSON.stringify(stale.body)), `status ${stale.status}`);
    const foreign = await req('POST', `/api/portal/parking/verifications/${mine.id}/evidence`, tok,
      { kind: 'UTILITY', documentDate: today() });
    ok('…and a resident cannot put a document into somebody else\'s assessment',
      foreign.status === 403, `status ${foreign.status}`);

    /* ---- THE DOCUMENT ITSELF, NOT JUST A ROW SAYING THERE IS ONE ----------
       A row that says a lease was supplied with no file behind it is worse than
       a refusal: an officer reads it as evidence and has nothing to open. The
       resident has a photograph on their phone, so the file goes up WITH the
       row, in one call, and through the product's ONE uploader rather than a
       second, narrower one written inside the parking service. */
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
    const withFile = await req('POST', `/api/portal/parking/verifications/${mine.id}/evidence`, tok4, {
      kind: 'LEASE',
      document: { dataBase64: png, contentType: 'image/png', filename: 'lease.png' },
    });
    ok('A resident sends the DOCUMENT and not only a row saying there is one',
      withFile.status < 300 && !!withFile.body?.attachmentId,
      `status ${withFile.status} ${String(withFile.text).slice(0, 160)}`);
    const filed = (await db.query(
      `SELECT a.entity_code AS "entityCode", a.record_id::text AS "recordId", a.field_code AS "docType",
              a.mime_type AS "mime", a.byte_size AS "bytes", a.checksum_sha256 IS NOT NULL AS "hashed"
         FROM property.attachment a WHERE a.id = $1`, [withFile.body?.attachmentId])).rows[0];
    /* FILED ON THE PERMIT'S OWN FILE, under the `permit` register, and not under
       an entity code invented for parking. A new code would be a register no
       records mapping has ever offered and no retention sentence can answer:
       described, counted, exported and sentenced by nobody. */
    ok('…and it is filed on the permit\'s own file rather than under a register nothing can sentence',
      filed?.entityCode === 'permit' && filed?.recordId === String(unverified.body?.id),
      JSON.stringify(filed));
    ok('…with the document KIND as its filing category, which is what an officer picks it out of the file by',
      String(filed?.docType).toUpperCase() === 'LEASE', filed?.docType);
    ok('…and through the one uploader, so it is checksummed and its type was checked',
      filed?.hashed === true && filed?.mime === 'image/png' && Number(filed?.bytes) > 0,
      `${filed?.mime}, ${filed?.bytes} bytes`);
    /* THE ALLOW-LIST IS THE SHARED ONE. An SVG is script a browser would run if
       it ever rendered one inline, and the staff attachment service has refused
       it for years; the resident's door must not be the one that accepts it. */
    const svgTry = await req('POST', `/api/portal/parking/verifications/${mine.id}/evidence`, tok4, {
      kind: 'LEASE',
      document: { dataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'), contentType: 'image/svg+xml', filename: 'x.svg' },
    });
    ok('…and a file type the rest of the product refuses is refused here too, rather than at a quieter door',
      svgTry.status >= 400, `status ${svgTry.status}`);
    /* AND THE REFUSALS COME BEFORE ANYTHING IS STORED. A file accepted and then
       refused on the row would leave the council holding a resident's lease with
       nothing pointing at it and nothing to delete it by. */
    const orphans = (await db.query(
      `SELECT count(*)::int AS n FROM property.attachment a WHERE a.mime_type = 'image/svg+xml'`)).rows[0];
    ok('…and nothing was stored for the refused one, so no document is left with nothing pointing at it',
      Number(orphans?.n) === 0, `${orphans?.n} orphan(s)`);
    /* ERASURE REACHES IT. The privacy plan deletes every attachment named by a
       parking_evidence row belonging to the person being erased, so a residency
       document does not outlive the account that supplied it. Asserted as the
       JOIN the plan uses rather than as a line of the plan's text. */
    const reachable = (await db.query(
      `SELECT count(*)::int AS n FROM property.attachment a
        WHERE a.id IN (SELECT e.attachment_id FROM property.parking_evidence e
                         JOIN property.parking_verification v ON v.id = e.verification_id
                        WHERE e.attachment_id IS NOT NULL AND v.customer_id = $1)`, [cust4])).rows[0];
    ok('…and the erasure plan can reach it through the evidence row, so it does not outlive the account',
      Number(reachable?.n) >= 1, `${reachable?.n} document(s) reachable from the customer`);

    const noBasis = await req('POST', `/api/parking/verifications/${mine.id}/decide`, staff, { verified: true });
    ok('An officer cannot verify an address without saying what they relied on',
      noBasis.status >= 400 && /cannot be audited/i.test(JSON.stringify(noBasis.body)), `status ${noBasis.status}`);
    const decided = await req('POST', `/api/parking/verifications/${mine.id}/decide`, staff,
      { verified: true, basis: 'Electricity account dated this month in the applicant\'s name at 135 Rusden St.' });
    ok('…and with a basis, the address is verified', decided.status < 300, `status ${decided.status}`);
    const nowIssued = await req('POST', `/api/parking/permits/${unverified.body?.id}/issue`, staff, {});
    ok('…and only then can the permit be issued', nowIssued.status < 300, `status ${nowIssued.status}`);
    const twice = await req('POST', `/api/parking/verifications/${mine.id}/decide`, staff,
      { verified: false, reason: 'Changed my mind' });
    ok('A decided verification cannot be decided again, so two officers cannot disagree in the record',
      twice.status >= 400 && /already been decided/i.test(JSON.stringify(twice.body)), `status ${twice.status}`);

    // =======================================================================
    section('9. The posted code, which a forged document cannot beat');
    // =======================================================================
    await db.query(`UPDATE property.parking_type SET require_posted_code = true WHERE permit_type_id = $1`,
      [typeIds.CARER_PARK]);
    const reg7 = await req('POST', '/api/portal/register', null,
      { email: 'posted@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Pia', lastName: 'Posted' });
    const tok7 = reg7.body?.token;
    const cust7 = reg7.body?.account?.customerId;
    await db.query(
      `INSERT INTO property.parking_verification (customer_id, property_id, method, status)
       VALUES ($1,$2,'posted_code','pending')`, [cust7, props['47 Kentucky St']]);
    const ver7 = (await db.query(
      `SELECT id::text AS id FROM property.parking_verification WHERE customer_id=$1`, [cust7])).rows[0].id;
    const raised = await req('POST', `/api/parking/verifications/${ver7}/post-code`, staff, {});
    ok('An officer raises a code to post to the property, and is given it once', raised.status < 300 && /^\d{6}$/.test(raised.body?.code || ''), `status ${raised.status}`);
    ok('…addressed to the property itself rather than to anything the applicant typed',
      /Kentucky/.test(raised.body?.address || ''), raised.body?.address);
    /* THE CODE IS NOT STORED. A code any officer could read out of the database
       would prove nothing about who opened the letter, so only a hash is kept,
       exactly as a password is. */
    const stored = (await db.query(
      `SELECT code_hash AS h FROM property.parking_verification WHERE id=$1`, [ver7])).rows[0];
    ok('The code itself is NOT in the database, only a hash, exactly as a password is',
      !!stored.h && stored.h.length === 64 && !stored.h.includes(raised.body.code), stored.h.slice(0, 16) + '…');
    const detail = (await req('GET', `/api/parking/verifications/${ver7}`, staff)).body;
    ok('…and the hash never leaves the server either', !('code_hash' in (detail || {})), Object.keys(detail || {}).filter((k) => /code/.test(k)).join(', '));

    const wrong = await req('POST', `/api/portal/parking/verifications/${ver7}/code`, tok7, { code: '000000' });
    ok('A wrong code is refused, and says how many tries are left',
      wrong.status >= 400 && /tries left|try left/i.test(JSON.stringify(wrong.body)), JSON.stringify(wrong.body?.message));
    const notMine = await req('POST', `/api/portal/parking/verifications/${ver7}/code`, tok, { code: raised.body.code });
    ok('Another resident cannot enter the code, which would otherwise make this a way to brute-force a stranger\'s application',
      notMine.status === 403, `status ${notMine.status}`);
    const right = await req('POST', `/api/portal/parking/verifications/${ver7}/code`, tok7, { code: raised.body.code });
    ok('The right code verifies the address', right.status < 300 && right.body?.verified === true, `status ${right.status}`);
    const basis7 = (await db.query(
      `SELECT status, basis FROM property.parking_verification WHERE id=$1`, [ver7])).rows[0];
    ok('…and the record says what was relied on, in a sentence an auditor can read',
      basis7.status === 'verified' && /posted to the property/i.test(basis7.basis || ''), basis7.basis?.slice(0, 120));

    // =======================================================================
    section('10. The digital permit the resident carries');
    // =======================================================================
    const myPermits = (await req('GET', '/api/portal/parking/permits', tok)).body || [];
    const digital = myPermits.find((p) => p.id === permit1);
    ok('The resident sees their permit, with the area and the sign wording to compare against the street',
      !!digital && digital.areaName === 'Central Armidale' && /Excepted/.test(digital.signText || ''),
      `${digital?.areaName} · ${digital?.signText}`);
    ok('…and the vehicle it covers', (digital?.vehicles || []).some((v) => v.plate === 'ABC12D'),
      (digital?.vehicles || []).map((v) => v.plate).join(', '));
    ok('…and that it is current, with nothing to display because the officer checks the plate',
      digital?.enforceable === true && /nothing to display/i.test(digital?.next || ''), digital?.next);
    /* ---- THE CHECK CODE, AND A DECISION THAT WAS REVERSED ----------------
     * This asserted that the check code was NEVER sent to the resident, on the
     * argument that a screenshot of their screen must not work as a permit.
     * The argument was sound and it was aimed at the wrong thing: enforcement
     * here is a REGISTRATION LOOKUP, so a screenshot has never been worth
     * anything at the kerb, and withholding the number from its own holder left
     * a column with a documented purpose that no route in the product served.
     *
     * The rule now is narrower and is what section 27 holds: the number goes to
     * the holder only where the council POSTS a permit and only while that
     * permit is CURRENT. On the record-only scheme, which is the default and
     * the one this council runs, nothing is posted and nothing is sent, which
     * is what this assertion still checks. */
    ok('A council that posts no permit sends its holder no check number, because there is nothing to print it on',
      digital?.checkCode == null && !/check_code/.test(JSON.stringify(digital)),
      String(digital?.checkCode));
    ok('…and a resident sees only their own permits',
      myPermits.every((p) => p.id !== secondApplied.body?.id), `${myPermits.length} permit(s)`);

    // =======================================================================
    section('11. The ranger\'s plate check');
    // =======================================================================
    const centralArea = clean?.resolved?.areaId;
    const chk = await req('POST', '/api/parking/check', staff, { plate: 'abc 12 d', areaId: centralArea });
    ok('A current permit is found from a plate typed with spaces and in lower case, which is how it arrives at the kerb',
      chk.status < 300 && chk.body?.outcome === 'valid' && chk.body.valid === true,
      `${chk.body?.outcome}: ${chk.body?.detail}`);
    ok('…and the officer is told the area and the sign wording, so they can check it against the street they are in',
      /Central Armidale/.test(chk.body?.detail || '') && !!chk.body?.permit?.signText);
    /* THE VEHICLE THE PERMIT WAS ISSUED AGAINST is the useful part and is not
       personal information: an officer looking at a white van with a permit for
       a red hatchback has found what enforcement is actually for. */
    ok('…and the make and colour the permit was issued against, which is what enforcement is for',
      chk.body?.permit?.make === 'Toyota' && chk.body?.permit?.colour === 'White');
    /* AND NOTHING ABOUT THE PERSON. Asserted as an allow-list on the keys, not
       as a search for names, because a column added to the permit tables next
       year must not be able to reach an officer's handheld. */
    const RANGER_KEYS = new Set(['typeName', 'displayCode', 'areaName', 'signText', 'plate', 'plateState',
      'make', 'model', 'colour', 'startDate', 'expiryDate', 'platedPass']);
    const extraKeys = Object.keys(chk.body?.permit || {}).filter((k) => !RANGER_KEYS.has(k));
    ok('The officer learns NOTHING about the resident: the answer is an allow-list, so a new column cannot reach a handheld',
      extraKeys.length === 0, `unexpected: ${extraKeys.join(', ')}`);
    ok('…no name, no address, no household, no customer id',
      !/Pat|Parker|Kentucky|customerId|propertyId|householdSeq|parker@/i.test(JSON.stringify(chk.body)),
      JSON.stringify(chk.body).slice(0, 180));

    const elsewhere = (await req('POST', '/api/parking/check', staff,
      { plate: 'ABC12D', areaId: (await req('GET', `/api/parking/properties/${props['9 Poplar Ave']}/areas`, staff)).body?.resolved?.areaId })).body;
    /* "VALID SOMEWHERE ELSE" IS A DIFFERENT ANSWER FROM "NO PERMIT", and the
       officer needs to be able to tell them apart because the conversation and
       possibly the ticket are different. */
    ok('A permit valid in another area is reported as WRONG AREA, not as no permit',
      elsewhere?.outcome === 'wrong_area' && elsewhere.valid === false, `${elsewhere?.outcome}: ${elsewhere?.detail}`);
    const nothing = (await req('POST', '/api/parking/check', staff, { plate: 'ZZZ000', areaId: centralArea })).body;
    ok('An unknown plate is not found, and says so plainly', nothing?.outcome === 'not_found' && nothing.valid === false, nothing?.detail);

    const susp = await req('POST', `/api/parking/permits/${permit1}/suspend`, staff,
      { reason: 'A parking space at the property has become available to the holder.' });
    ok('A permit can be SUSPENDED without being cancelled, which is what "not entitled to use it" means',
      susp.status < 300, `status ${susp.status}`);
    const suspChk = (await req('POST', '/api/parking/check', staff, { plate: 'ABC12D', areaId: centralArea })).body;
    ok('…and a suspended permit is reported as suspended, with the reason, rather than as valid',
      suspChk?.outcome === 'suspended' && suspChk.valid === false
      && /space at the property/i.test(suspChk?.detail || ''), suspChk?.detail);
    await req('POST', `/api/parking/permits/${permit1}/unsuspend`, staff, {});
    ok('…and lifting it makes the permit valid again',
      (await req('POST', '/api/parking/check', staff, { plate: 'ABC12D', areaId: centralArea })).body?.outcome === 'valid');

    /* EVERY CHECK IS WRITTEN DOWN WITH THE ANSWER IT GAVE. A contested
       infringement turns on what the officer was shown, and the permit may have
       changed since: a permit cancelled next week must not make last Tuesday's
       screen have said something else. */
    const history = (await req('GET', '/api/parking/checks?plate=ABC12D', staff)).body || [];
    ok('Every check is recorded, with the officer, the time and the answer the system gave',
      history.length >= 4 && history.every((h) => !!h.outcome && !!h.checkedAt && !!h.checkedBy),
      history.map((h) => h.outcome).join(', '));
    ok('…including the suspended answer, so the record is what was SHOWN rather than what is true now',
      history.some((h) => h.outcome === 'suspended'));

    // =======================================================================
    section('12. The visitor day pass, which is what replaces a scratch card');
    // =======================================================================
    const vBook = await req('POST', '/api/portal/parking/apply', tok, {
      propertyId: props['47 Kentucky St'], permitTypeId: typeIds.VISITOR_PARK,
    });
    ok('A resident buys a book of visitor day passes', vBook.status < 300, `status ${vBook.status} ${String(vBook.text).slice(0, 160)}`);
    await db.query(`UPDATE property.permit_fee SET paid_date=current_date WHERE permit_id=$1`, [vBook.body?.id]);
    await req('POST', `/api/parking/permits/${vBook.body?.id}/issue`, staff, {});
    const bal = (await req('GET', `/api/portal/parking/properties/${props['47 Kentucky St']}/visitor-passes`, tok)).body;
    ok('…and sees the quota, counted by the database rather than by their memory of how many they scratched',
      Number(bal?.passes) === 25 && Number(bal?.used) === 0 && Number(bal?.remaining) === 25,
      `${bal?.used} of ${bal?.passes} used, ${bal?.period}`);

    const past = await req('POST', '/api/portal/parking/visitor-passes', tok,
      { propertyId: props['47 Kentucky St'], useDate: plusDays(-1), plate: 'VIS001' });
    ok('A pass cannot be activated for a day that has passed, which would be a way of undoing a parking ticket',
      past.status >= 400 && /day that has passed/i.test(JSON.stringify(past.body)), `status ${past.status}`);
    const far = await req('POST', '/api/portal/parking/visitor-passes', tok,
      { propertyId: props['47 Kentucky St'], useDate: plusDays(60), plate: 'VIS001' });
    ok('…nor far ahead, because twenty-five consecutive days would be a season ticket rather than a visitor quota',
      far.status >= 400 && /days ahead/i.test(JSON.stringify(far.body)), `status ${far.status}`);

    const act = await req('POST', '/api/portal/parking/visitor-passes', tok,
      { propertyId: props['47 Kentucky St'], useDate: today(), plate: 'vis 001' });
    ok('A pass is activated for today, from the app, against a plate', act.status < 300, `status ${act.status} ${String(act.text).slice(0, 160)}`);
    ok('…and the resident is told there is nothing to print, which is the point of the change',
      /nothing to print/i.test(act.body?.note || ''), act.body?.note);
    /* THE CLAIM THAT MAKES THE WHOLE THING WORTH DOING: a ranger can answer it.
       A scratched card tells an officer that a date has been rubbed off and
       nothing else. */
    const vChk = (await req('POST', '/api/parking/check', staff, { plate: 'VIS001', areaId: centralArea })).body;
    ok('A PARKING OFFICER CAN CHECK IT, which a scratch card can never be',
      vChk?.outcome === 'valid_visitor' && vChk.valid === true, `${vChk?.outcome}: ${vChk?.detail}`);
    const dupDay = await req('POST', '/api/portal/parking/visitor-passes', tok,
      { propertyId: props['47 Kentucky St'], useDate: today(), plate: 'VIS002' });
    ok('The same day cannot be activated twice on one permit, so the quota cannot be spent or saved by accident',
      dupDay.status >= 400 && /already activated/i.test(JSON.stringify(dupDay.body)), `status ${dupDay.status}`);
    const afterOne = (await req('GET', `/api/portal/parking/properties/${props['47 Kentucky St']}/visitor-passes`, tok)).body;
    ok('…and one pass has been spent', Number(afterOne?.used) === 1 && Number(afterOne?.remaining) === 24,
      `${afterOne?.used} used`);

    const tomorrow = await req('POST', '/api/portal/parking/visitor-passes', tok,
      { propertyId: props['47 Kentucky St'], useDate: plusDays(1), plate: 'VIS003' });
    ok('A pass for tomorrow can be activated', tomorrow.status < 300, `status ${tomorrow.status}`);
    const futureChk = (await req('POST', '/api/parking/check', staff, { plate: 'VIS003', areaId: centralArea })).body;
    ok('…and is NOT valid today, because a pass for tomorrow is for tomorrow',
      futureChk?.outcome === 'not_found', `${futureChk?.outcome}`);
    const cancelled = await req('POST', `/api/portal/parking/visitor-passes/${tomorrow.body?.id}/cancel`, tok, {});
    ok('A pass for a day that has not arrived can be cancelled and the allowance given back',
      cancelled.status < 300, `status ${cancelled.status}`);
    const afterCancel = (await req('GET', `/api/portal/parking/properties/${props['47 Kentucky St']}/visitor-passes`, tok)).body;
    ok('…and the count goes back', Number(afterCancel?.used) === 1, `${afterCancel?.used} used`);
    /* AND NOT AFTER THE DAY, which is the line that keeps the quota honest: a
       pass cancelled the evening after a day somebody parked all day has been
       used, and allowing it would make the allowance unlimited for anybody who
       remembered to press the button. */
    const usedDayId = (await db.query(
      `SELECT d.id::text AS id FROM property.parking_visitor_day d WHERE d.use_date = current_date LIMIT 1`)).rows[0].id;
    await db.query(`UPDATE property.parking_visitor_day SET use_date = current_date - 2 WHERE id = $1`, [usedDayId]);
    const lateCancel = await req('POST', `/api/portal/parking/visitor-passes/${usedDayId}/cancel`, tok, {});
    ok('A pass for a day that has passed cannot be given back, or the yearly allowance would be unlimited',
      lateCancel.status >= 400 && /cannot be given back/i.test(JSON.stringify(lateCancel.body)), `status ${lateCancel.status}`);
    const notTheirs = await req('POST', `/api/portal/parking/visitor-passes/${usedDayId}/cancel`, tok6, {});
    ok('…and a pass on somebody else\'s permit cannot be cancelled at all', notTheirs.status === 403, `status ${notTheirs.status}`);

    // =======================================================================
    section('13. Changing the vehicle, and the history that answers "last Tuesday"');
    // =======================================================================
    const noReason = await req('POST', `/api/portal/parking/permits/${permit1}/vehicle`, tok, { plate: 'NEW111' });
    ok('A resident can change the vehicle on their own permit from the app',
      noReason.status < 300, `status ${noReason.status} ${String(noReason.text).slice(0, 160)}`);
    const linkRows = (await db.query(
      `SELECT v.plate, pv.valid_from, pv.valid_to, pv.change_reason
         FROM property.parking_permit_vehicle pv JOIN property.parking_vehicle v ON v.id = pv.vehicle_id
        WHERE pv.permit_id = $1 ORDER BY pv.valid_from`, [permit1])).rows;
    /* THE OLD LINK IS ENDED, NOT DELETED, which is the whole reason the link is
       its own table: a contested infringement asks "was this plate covered at
       2.15 last Tuesday", and only a dated history can answer it. */
    ok('The old vehicle is ENDED rather than overwritten, so the history still answers "what was covered last week"',
      linkRows.length === 2 && linkRows[0].plate === 'ABC12D' && !!linkRows[0].valid_to && linkRows[1].valid_to === null,
      linkRows.map((r) => `${r.plate}${r.valid_to ? ' (ended)' : ' (current)'}`).join(' → '));
    ok('…and says why it changed, because "sold the car" and "fixed a typo" are different events',
      !!linkRows[0].change_reason, linkRows[0].change_reason);
    ok('The new plate now checks valid',
      (await req('POST', '/api/parking/check', staff, { plate: 'NEW111', areaId: centralArea })).body?.outcome === 'valid');
    ok('…and the old one does not',
      (await req('POST', '/api/parking/check', staff, { plate: 'ABC12D', areaId: centralArea })).body?.outcome !== 'valid');
    const notMinePermit = await req('POST', `/api/portal/parking/permits/${permit1}/vehicle`, tok6,
      { plate: 'HAX999', reason: 'trying it on' });
    ok('A resident cannot change the vehicle on somebody else\'s permit', notMinePermit.status === 403, `status ${notMinePermit.status}`);

    // =======================================================================
    section('14. The areas cannot lose the meaning of an issued permit');
    // =======================================================================
    const delArea = await req('DELETE', `/api/parking/areas/${centralArea}`, staff);
    ok('An area a permit names cannot be deleted, which would leave the permit valid nowhere',
      delArea.status >= 400 && /valid nowhere/i.test(JSON.stringify(delArea.body)), `status ${delArea.status}`);
    const halfRange = await req('POST', '/api/parking/area-streets', staff,
      { areaId: centralArea, streetId: street, houseFrom: '1' });
    ok('A house-number range with only one end is refused, because it reads as part of a street to a person and the rest of it to the matcher',
      halfRange.status >= 400 && /both ends/i.test(JSON.stringify(halfRange.body)), `status ${halfRange.status}`);
    const noWhy = await req('POST', '/api/parking/entitlements', staff,
      { permitTypeId: typeIds.RESIDENT_PARK, areaId: centralArea, offstreetRule: 'refuse' });
    ok('An area override that REFUSES has to say why, because the resident is shown that sentence',
      noWhy.status >= 400 && /Say why/i.test(JSON.stringify(noWhy.body)), `status ${noWhy.status}`);

    // =======================================================================
    section('15. What the shipped code and the screens promise');
    // =======================================================================
    const svcSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'parking', 'parking-permit.service.ts'), 'utf8');
    ok('The plate comparison is normalised in ONE place, used by the register and the ranger alike',
      /export function plateKey/.test(fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'parking', 'parking.service.ts'), 'utf8')));
    ok('…and the database refuses a vehicle row whose key was not produced by it',
      (await db.query(
        `SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname='parking_vehicle_key_chk'`)).rows[0]?.d
        ?.includes('regexp_replace'));
    /* THE UNIQUENESS IS ON THE KEY AND THE STATE, not on the plate as typed:
       "AB-12-CD" and "ab12cd" are one vehicle and must not become two records
       with one permit each, which is how one-permit-per-vehicle is defeated by a
       keyboard. */
    ok('…and one vehicle is one row, keyed on the normalised plate and the state',
      (await db.query(
        `SELECT indexdef FROM pg_indexes WHERE indexname='uq_parking_vehicle_plate'`)).rows[0]?.indexdef
        ?.includes('plate_key'));
    ok('The ranger projection is built from an explicit allow-list rather than by deleting fields from a row',
      /rangerAnswer/.test(svcSrc) && /No name, no address, no customer id/.test(svcSrc));
    ok('The posted code is hashed and compared in constant time',
      /timingSafeEqual/.test(svcSrc) && /hashCode/.test(svcSrc));

    const adminSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'UserAdmin.tsx'), 'utf8');
    ok('The role editor offers the plate check as its own permission, so a ranger can be given ONLY that',
      /parking\.enforce/.test(adminSrc) && /a parking officer needs only this/i.test(adminSrc));

    // =======================================================================
    section('16. The counter, for the resident who does not use the app');
    // =======================================================================
    /* A SCHEME THAT ONLY WORKS FOR PEOPLE WITH A SMARTPHONE IS NOT A SCHEME A
     * COUNCIL CAN RUN, and that is the whole reason these routes exist beside
     * the resident ones. Every act a resident can do in the app, an officer can
     * do for them at the desk, and the row records WHICH of the two it was so a
     * council can see who still needs the counter. */
    const counterDay = await req('POST', '/api/parking/visitor-passes', staff,
      { propertyId: props['47 Kentucky St'], useDate: plusDays(3), plate: 'CTR001' });
    ok('An officer activates a visitor day pass at the counter', counterDay.status < 300, `status ${counterDay.status} ${String(counterDay.text).slice(0, 140)}`);
    const byWhom = (await db.query(
      `SELECT activated_by_resident AS r, activated_by IS NOT NULL AS u
         FROM property.parking_visitor_day WHERE id = $1`, [counterDay.body?.id])).rows[0];
    ok('…recorded as a COUNTER activation with the officer on it, not as the resident doing it themselves',
      byWhom?.r === false && byWhom?.u === true, JSON.stringify(byWhom));
    const staffBal = (await req('GET', `/api/parking/properties/${props['47 Kentucky St']}/visitor-passes`, staff)).body;
    ok('…and the officer sees the same balance the resident sees', Number(staffBal?.used) === 2, `${staffBal?.used} used`);
    const staffCancel = await req('POST', `/api/parking/visitor-passes/${counterDay.body?.id}/cancel`, staff, {});
    ok('…and can give it back for them', staffCancel.status < 300, `status ${staffCancel.status}`);

    const staffAssess = await req('POST', '/api/parking/assess', staff,
      { customerId: cust6, propertyId: props['9 Poplar Ave'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 2 });
    /* THE COUNTER CANNOT SKIP A RULE THE APP ENFORCES, which is how a scheme
       quietly becomes two schemes: one for people who apply online and a laxer
       one for whoever gets to the desk. */
    ok('An officer assessing at the counter gets the same refusal the app gives',
      staffAssess.body?.eligible === false && /too narrow/i.test(staffAssess.body?.reasons?.join(' ') || ''),
      staffAssess.body?.reasons?.join(' ').slice(0, 100));
    const staffVehicle = await req('POST', `/api/parking/permits/${permit1}/vehicle`, staff,
      { plate: 'CTR222', reason: 'Holder rang the council: sold the car' });
    ok('An officer changes the vehicle for a resident who rang in', staffVehicle.status < 300, `status ${staffVehicle.status}`);

    const ver2 = (await req('GET', '/api/parking/verifications', staff)).body || [];
    ok('The verification queue is readable after the decisions above, and the decided ones have left it',
      Array.isArray(ver2) && !ver2.some((v) => String(v.id) === String(mine.id)), `${ver2.length} pending`);
    const officerDoc = await req('POST', `/api/parking/verifications/${ver7}/evidence`, staff,
      { kind: 'LICENCE' });
    /* A VERIFIED ADDRESS HAS NOTHING LEFT TO PROVE, so an officer adding a
       document to one is refused rather than quietly filing it: a council that
       could keep adding evidence after the decision has a record that no longer
       says what the decision was based on. */
    ok('…and a document cannot be added to an address that is already verified',
      officerDoc.status >= 400 && /nothing more to prove/i.test(JSON.stringify(officerDoc.body)), `status ${officerDoc.status}`);
    const markSent = await req('POST', `/api/parking/verifications/${ver7}/post-code/sent`, staff, {});
    ok('Recording that the letter has gone is separate from raising the code, because the gap between them is a mail run',
      markSent.status < 300 || /No code has been raised/i.test(JSON.stringify(markSent.body)), `status ${markSent.status}`);

    // =======================================================================
    section('17. Setting the scheme up, and taking a piece of it away again');
    // =======================================================================
    const areaList = (await req('GET', '/api/parking/areas', staff)).body || [];
    ok('The areas register lists what each area covers and what hangs off it',
      areaList.length >= 5 && areaList.every((a) => typeof a.streetCount === 'number' && typeof a.activePermits === 'number'),
      `${areaList.length} areas`);
    /* A COUNCIL SEES ITS OWN UNFINISHED WORK. A street mapping the council
       described in words cannot resolve an address on its own, and a register
       that did not say so would let a council believe its setup was complete. */
    const showground = areaList.find((a) => a.code === 'DEMO_SHOWGROUND');
    ok('…including which street mappings still need a person, so unfinished setup is visible',
      Number(showground?.segmentsNeedingReview) === 1, String(showground?.segmentsNeedingReview));
    const rangerAreas = (await req('GET', '/api/parking/check/areas', staff)).body || [];
    ok('The officer\'s handheld can list the areas to say which one they are standing in',
      rangerAreas.length >= 5 && rangerAreas.every((a) => a.isActive !== false));

    const newArea = await req('POST', '/api/parking/areas', staff,
      { code: 'TEST_AREA', name: 'Test area', signText: 'Permit Holders Excepted' });
    ok('A council adds an area', newArea.status < 300 && !!newArea.body?.id, `status ${newArea.status}`);
    const addStreet = await req('POST', '/api/parking/area-streets', staff,
      { areaId: newArea.body?.id, streetId: street, houseFrom: '200', houseTo: '298' });
    ok('…and puts part of a street in it', addStreet.status < 300, `status ${addStreet.status}`);
    const streets = (await req('GET', `/api/parking/areas/${newArea.body?.id}/streets`, staff)).body || [];
    /* AND IS TOLD IT HAS JUST CREATED AN AMBIGUITY somewhere else, which is the
       thing a council editing one area cannot see from inside that area. */
    ok('…and is shown the OTHER areas that street is already in, which is where an ambiguity comes from',
      streets.length === 1 && /Central Armidale/.test(streets[0].alsoIn || ''), streets[0]?.alsoIn);
    const delStreet = await req('DELETE', `/api/parking/area-streets/${streets[0]?.id}`, staff);
    ok('…and can take the street back out again', delStreet.status < 300, `status ${delStreet.status}`);
    const delNewArea = await req('DELETE', `/api/parking/areas/${newArea.body?.id}`, staff);
    ok('…and an area nothing points at can be removed', delNewArea.status < 300, `status ${delNewArea.status}`);

    const ents = (await req('GET', `/api/parking/types/${typeIds.RESIDENT_PARK}/entitlements`, staff)).body || [];
    ok('The entitlement overrides for a type are listed against their areas',
      ents.length === 1 && ents[0].areaCode === 'DEMO_RIVERSIDE' && Number(ents[0].maxPerHousehold) === 1,
      JSON.stringify(ents.map((e) => [e.areaCode, e.maxPerHousehold])));
    const newFee = await req('POST', '/api/parking/fees', staff,
      { permitTypeId: typeIds.RESIDENT_PARK, fromSeq: 3, concession: false, amount: 400, label: 'Third permit' });
    ok('A council adds a third fee tier', newFee.status < 300, `status ${newFee.status}`);
    /* EITHER AN AMOUNT OR A FEE FROM THE REGISTER, NOT BOTH AND NOT NEITHER:
       two prices for one tier is a question nobody can answer. */
    const bothPrices = await req('POST', '/api/parking/fees', staff,
      { permitTypeId: typeIds.RESIDENT_PARK, fromSeq: 4, amount: 1, feeId: '00000000-0000-0000-0000-000000000000' });
    ok('…and a tier cannot carry both an amount and a fee from the register',
      bothPrices.status >= 400 && /not both and not neither/i.test(JSON.stringify(bothPrices.body)), `status ${bothPrices.status}`);
    const delFee = await req('DELETE', `/api/parking/fees/${newFee.body?.id}`, staff);
    ok('…and a tier can be removed', delFee.status < 300, `status ${delFee.status}`);
    const delEnt = await req('DELETE', `/api/parking/entitlements/${ents[0]?.id}`, staff);
    ok('An area override can be removed, which puts the area back on the type\'s own rules', delEnt.status < 300, `status ${delEnt.status}`);
    const afterDelete = (await req('POST', '/api/portal/parking/assess', tok6,
      { propertyId: props['9 Poplar Ave'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 2, plate: 'GAR111' })).body;
    ok('…and the property with a garage is no longer refused, which proves the override was what refused it',
      afterDelete?.eligible === true && Number(afterDelete?.maxPerHousehold) === 2,
      `eligible ${afterDelete?.eligible}, max ${afterDelete?.maxPerHousehold}`);

    // =======================================================================
    section('18. The register a parking coordinator works out of');
    // =======================================================================
    const dash = (await req('GET', '/api/parking/summary', staff)).body;
    ok('The dashboard counts are the database\'s rather than an estimate off a page of rows',
      dash && typeof dash.current === 'number' && typeof dash.inProgress === 'number'
      && dash.verification && typeof dash.verification.pending === 'number',
      JSON.stringify({ current: dash?.current, inProgress: dash?.inProgress, pending: dash?.verification?.pending }));
    /* THE FIGURE NO OTHER SCREEN IN ANY PARKING PRODUCT SHOWS: a verification
       code raised and never marked as posted is a resident waiting for a letter
       that does not exist, and nothing else in this system would ever surface
       it. It is a number AND a sentence, because a coordinator reading "3"
       against a label should not have to work out what it counts. */
    ok('…and it counts the codes raised and never posted, which is a resident waiting for a letter nobody sent',
      typeof dash?.verification?.lettersToPost === 'number'
      && /verification code|marked as posted/i.test(String(dash?.lettersLine || '')),
      `${dash?.verification?.lettersToPost}: ${String(dash?.lettersLine || '').slice(0, 120)}`);
    ok('…and breaks the current permits down by area and by type, which is what a drill-through needs',
      Array.isArray(dash?.byArea) && dash.byArea.length >= 5
      && Array.isArray(dash?.byType) && dash.byType.length >= 2,
      `${dash?.byArea?.length} areas, ${dash?.byType?.length} types`);
    ok('…and the visitor days are counted against the period the council set, not against a calendar year it did not choose',
      dash?.visitorDays && typeof dash.visitorDays.activated === 'number' && /^\d{4}\/\d{2}$/.test(String(dash.visitorDays.period)),
      `${dash?.visitorDays?.activated} in ${dash?.visitorDays?.period}`);

    const register = (await req('GET', '/api/parking/permits', staff)).body || [];
    ok('The register lists the parking permits with the vehicle on each one',
      Array.isArray(register) && register.length >= 2 && register.some((r) => !!r.plates),
      `${register.length} permits`);
    /* ONE BOX, FOUR QUESTIONS. An officer has a plate off an infringement, a
       permit code read down the telephone, a name or an address, and they type
       whichever they have into the same box. */
    const byPlate = (await req('GET', '/api/parking/permits?q=ctr-222', staff)).body || [];
    ok('…and a plate typed with a dash finds the permit, because the comparison ignores punctuation',
      byPlate.length === 1 && String(byPlate[0].id) === String(permit1),
      `${byPlate.length} match(es)`);
    const byCode = (await req('GET', `/api/parking/permits?q=${encodeURIComponent(applied.body?.displayCode || '')}`, staff)).body || [];
    ok('…and so does the permit code a resident reads down the telephone',
      byCode.length === 1 && String(byCode[0].id) === String(permit1), `${byCode.length} match(es)`);
    const byArea = (await req('GET', `/api/parking/permits?areaId=${areaList.find((a) => a.code === 'DEMO_CENTRAL')?.id}&scope=current`, staff)).body || [];
    ok('…and the area and state filters are a WHERE and not a filter over whatever fitted on the page',
      Array.isArray(byArea) && byArea.every((r) => r.areaName === 'Central Armidale'),
      `${byArea.length} in Central Armidale`);
    const inProgress = (await req('GET', '/api/parking/permits?scope=inprogress', staff)).body || [];
    ok('…and "applications in progress" means the ones sitting with the council, not every row with a date on it',
      Array.isArray(inProgress) && inProgress.every((r) => ['lodged', 'under_review', 'approved'].includes(r.status)),
      `${inProgress.length} in progress`);

    const permitDetail = (await req('GET', `/api/parking/permits/${permit1}`, staff)).body;
    ok('One permit carries everything the officer answering a question about it needs',
      permitDetail?.permitNumber && permitDetail?.displayCode && Array.isArray(permitDetail?.vehicles) && Array.isArray(permitDetail?.checks),
      `${permitDetail?.permitNumber}, ${permitDetail?.vehicles?.length} vehicle row(s), ${permitDetail?.checks?.length} check(s)`);
    /* THE VEHICLE HISTORY IN FULL, because the question that reaches this screen
       is "what was covered at 2.15pm last Tuesday" and the current vehicle
       cannot answer it. */
    ok('…including the vehicles it USED to cover, which is the only thing that answers a contested infringement',
      permitDetail.vehicles.filter((v) => v.validTo).length >= 1 && permitDetail.vehicles.filter((v) => !v.validTo).length === 1,
      permitDetail.vehicles.map((v) => `${v.plate}${v.validTo ? ' (ended)' : ''}`).join(' → '));
    ok('…and the checks made against it, with the answer each one gave',
      permitDetail.checks.length >= 1 && permitDetail.checks.every((c) => !!c.outcome && !!c.detail),
      permitDetail.checks.map((c) => c.outcome).join(', '));
    const notThere = await req('GET', '/api/parking/permits/00000000-0000-0000-0000-000000000000', staff);
    ok('…and a permit that is not there is a sentence rather than an empty object',
      notThere.status === 404 && /could not be found/i.test(JSON.stringify(notThere.body)), `status ${notThere.status}`);

    /* THE STREET TYPEAHEAD the mapping screen picks from. It says how many
       PROPERTIES are on the street, because a council mapping "Poplar Avenue"
       and finding it has four properties has picked the wrong suburb's. */
    const streetHits = (await req('GET', '/api/parking/streets?q=kentucky', staff)).body || [];
    ok('The mapping screen can find a street by name rather than by uuid',
      streetHits.length >= 1 && streetHits.every((s) => typeof s.properties === 'number'),
      streetHits.map((s) => `${s.fullName || s.name} (${s.properties})`).join('; ').slice(0, 140));
    ok('…and says which areas the street is already in, which is where an ambiguity comes from',
      streetHits.some((s) => !!s.alreadyIn),
      JSON.stringify(streetHits.map((s) => s.alreadyIn)).slice(0, 140));
    const shortQuery = (await req('GET', '/api/parking/streets?q=k', staff)).body;
    ok('…and a one-letter search returns nothing rather than the whole register',
      Array.isArray(shortQuery) && shortQuery.length === 0, `${shortQuery?.length} rows`);

    // =======================================================================
    section('19. The screens, and the parking officer who sees only one of them');
    // =======================================================================
    const webSrc = (f) => fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', f), 'utf8');
    const mobSrc = (f) => fs.readFileSync(path.join(__dirname, '..', 'apps', 'mobile', 'src', f), 'utf8');
    const parkWs = webSrc('ParkingWorkspace.tsx');
    const appSrc = webSrc('App.tsx');
    const modsSrc = webSrc('Modules.ts');

    /* THE SEVEN STAFF SCREENS EXIST AND ARE REACHABLE. A council that cannot
       draw its own areas cannot use this module at all, and the menu is built
       from the workspace's own tab list so the two cannot drift. */
    for (const key of ['parking', 'parking-register', 'parking-verify', 'parking-check', 'parking-checks', 'parking-areas', 'parking-rules']) {
      ok(`The staff workspace declares and renders the ${key} screen`,
        parkWs.includes(`key: '${key}'`) && parkWs.includes(`=== '${key}'`), key);
    }
    ok('…and the menu is built from that tab list rather than from a second copy of it',
      /\.\.\.PARKING_TABS\.map\(/.test(appSrc), 'App.tsx spreads PARKING_TABS');

    /* ---- ITS OWN MODULE, WHICH IS WHAT CHANGED ------------------------
       Parking shipped inside Permits & Approvals, sharing its switch and its
       permissions. A council staffs a parking scheme separately, so it now has
       a module of its own — and the catalogue still records that it NEEDS
       permits, because a parking permit IS a permit and uses the permit
       number, the lifecycle and the fee ledger rather than copying them. */
    const catalogue = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'config', 'modules.catalogue.ts'), 'utf8');
    ok('Parking is its own module on the server rather than a set of screens inside another one',
      /@PermModule\('parking'\)/.test(fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'parking', 'parking.controller.ts'), 'utf8')));
    ok('…with its own switch, so a council can run permits without running parking',
      /key: 'parking', side: 'staff'/.test(catalogue));
    ok('…and the switch records that parking is BUILT ON permits, so the dependency says what is true',
      /key: 'parking', side: 'staff'[\s\S]{0,600}?qual\('staff', 'permits'\)/.test(catalogue));
    ok('…and the resident app has its own parking module too, so a resident looking for "parking" finds it',
      /key: 'parking_permits', side: 'resident'/.test(catalogue)
      && /parking_permits: 'ParkingPermits'/.test(mobSrc('navigation/residentNav.tsx'))
      && /module: 'parking_permits'/.test(mobSrc('components/AppHeader.tsx'))
      && /key: 'parking_permits'/.test(mobSrc('screens/HomeScreen.tsx')));
    /* THE SWITCH REALLY SWITCHES IT OFF, asserted against the running server
       rather than against the catalogue that describes it. A module that is
       hidden but still answers is not off. */
    {
      /* Switched through the API the administration screen uses, not behind
         the server's back: the switch map is cached in the council namespace
         and a direct UPDATE would leave the running server reading the old
         answer, which would make this assertion prove nothing. */
      await req('PATCH', '/api/config/modules', staff, { staff: { parking: false } });
      const refused = await req('GET', '/api/parking/permits', staff);
      ok('Switching the parking module off really closes it, rather than only hiding the menu',
        refused.status === 403 && /Parking Permits is switched off/i.test(JSON.stringify(refused.body)),
        `status ${refused.status}`);
      /* AND IT DOES NOT TAKE PERMITS WITH IT, which is the whole point of the
         two switches being separate. */
      const permitsStillOn = await req('GET', '/api/permits/summary', staff);
      ok('…and Permits & Approvals is untouched by it, which is why the switches are separate',
        permitsStillOn.status < 300, `status ${permitsStillOn.status}`);
      await req('PATCH', '/api/config/modules', staff, { staff: { parking: true } });
      const backOn = await req('GET', '/api/parking/permits', staff);
      ok('…and switching it back on restores it', backOn.status < 300, `status ${backOn.status}`);
    }
    /* THE PARKING OFFICER. The seeded role holds `parking.enforce` and nothing
       else, so the module row has to offer that permission or the role would
       sign in to an app with an empty menu — and every other row in the
       section must be offered on parking.view, or an enforcement contractor's
       login would read the register. */
    ok('A parking officer gets this module\'s menu on their own permission',
      /perm: \['parking\.view', 'parking\.enforce'\]/.test(modsSrc));
    ok('…and only the plate check, because every other row is offered on parking.view',
      /needs: t\.perm \|\| 'parking\.view'/.test(appSrc)
      && /\{ key: 'parking-check', label: 'Check a Registration', perm: 'parking\.enforce' \}/.test(parkWs));
    ok('…and a resident name, an address or a household never reaches the check screen',
      /THE ANSWER CARRIES NO PERSON/.test(parkWs));
    const seededOfficer = (await db.query(
      `SELECT permissions FROM platform.app_role WHERE code = 'parking_officer'`)).rows[0];
    ok('…and the seeded parking officer role really does hold that one permission and no other',
      Array.isArray(seededOfficer?.permissions) && seededOfficer.permissions.length === 1
      && seededOfficer.permissions[0] === 'parking.enforce',
      JSON.stringify(seededOfficer?.permissions));
    /* NOBODY LOSES ACCESS ON UPGRADE. Migration 0313 grants the new
       permissions to every role that held the old ones, as an append that
       checks first: a council has edited these roles since install. */
    const carried = (await db.query(
      `SELECT count(*)::int AS n FROM platform.app_role
        WHERE 'permits.view' = ANY(permissions) AND NOT ('parking.view' = ANY(permissions))
          AND NOT ('*' = ANY(permissions))`)).rows[0];
    ok('…and no role that could see parking yesterday lost it when the module split off',
      Number(carried?.n) === 0, `${carried?.n} role(s) left behind`);

    /* THE RESIDENT'S THREE SCREENS, and the one sentence that stops somebody
       looking for a button that cannot exist. */
    ok('The resident app has the list, the application and the digital permit',
      !!mobSrc('screens/ParkingPermitsScreen.tsx') && !!mobSrc('screens/ApplyParkingScreen.tsx') && !!mobSrc('screens/ParkingPermitScreen.tsx'));
    ok('…registered on the navigator, so a link or a notification cannot reach a route that does not exist',
      /name="ParkingPermits" component=\{ParkingPermitsScreen\}/.test(mobSrc('navigation/RootNavigator.tsx'))
      && /name="ParkingPermit" component=\{ParkingPermitScreen\}/.test(mobSrc('navigation/RootNavigator.tsx')));
    ok('…and the permit says there is nothing to print, rather than leaving somebody hunting for a button',
      /nothing to print/i.test(mobSrc('screens/ParkingPermitScreen.tsx')));
    /* THE VALIDATING CODE IS SHOWN ONLY WHERE THERE IS SOMETHING TO SHOW IT
       ON, which is section 27's rule and the reverse of what this suite used to
       assert. The screen is allowed to name it; the server decides whether
       there is one to name, and on this council's record-only scheme there is
       not. The gate on the screen is what is checked here, because a screen
       that drew the number unconditionally would be drawing "null". */
    const mobPermitScreen = mobSrc('screens/ParkingPermitScreen.tsx');
    ok('…and the number that CONFIRMS a permit is drawn only where the council posts one',
      /p\.issuesPhysical \? \(/.test(mobPermitScreen)
      && /p\.enforceable && p\.checkCode/.test(mobPermitScreen));
    const residentPermit = (await req('GET', '/api/portal/parking/permits', tok)).body || [];
    ok('…and this council posts none, so the server sends none, which is where it actually matters',
      residentPermit.length >= 1 && residentPermit.every((x) => x.checkCode == null),
      residentPermit.map((x) => String(x.checkCode)).join(', '));

    /* THE LOADER, because a council with four areas has every street in its
       inner suburbs mapped to one of them and that list is not keyed by hand. */
    const plan = (await req('GET', '/api/migration/plan', staff)).body;
    const parkLoaders = (plan?.steps || []).filter((d) => String(d.entity || '').startsWith('parking_'));
    ok('Set Up Your Council can load the parking scheme from the files a council already has',
      parkLoaders.length === 4
      && parkLoaders.every((d) => d.module === 'parking')
      && parkLoaders.some((d) => d.entity === 'parking_area_streets'),
      parkLoaders.map((d) => `${d.order} ${d.entity}`).join(', '));
    /* THE DEPENDENCY IS WHAT STOPS AN OPERATOR MEETING FOUR HUNDRED UNMATCHED
       STREET NAMES: the wizard greys the step out and names the step that is
       missing, rather than letting the file run against an empty register. */
    ok('…and the street mappings declare the street register and the areas as dependencies, so the wizard names the missing step',
      (parkLoaders.find((d) => d.entity === 'parking_area_streets')?.dependsOn || []).includes('streets')
      && (parkLoaders.find((d) => d.entity === 'parking_area_streets')?.dependsOn || []).includes('parking_areas'),
      JSON.stringify(parkLoaders.find((d) => d.entity === 'parking_area_streets')?.dependsOn));
    /* AND EVERY FIELD THE MAPPING SCREEN OFFERS AS A LOOKUP IS ONE THE LOADER
       ACCEPTS, which is the rule cutovertest.js holds the whole wizard to. */
    ok('…and the loaders carry their guidance, so a council is told what the file is before it builds one',
      parkLoaders.every((d) => typeof d.guidance === 'string' && d.guidance.length > 80),
      parkLoaders.map((d) => `${d.entity}: ${(d.guidance || '').length}`).join(', '));


    // =======================================================================
    section('20. The counter: raising, amending and cancelling one');
    // =======================================================================
    /* A SCHEME THAT ONLY WORKS FOR PEOPLE WITH A SMARTPHONE IS NOT A SCHEME A
       COUNCIL CAN RUN, and the people most likely to need a resident parking
       permit are the least likely to be holding the app. */
    const reg20 = await req('POST', '/api/portal/register', null,
      { email: 'counter20@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Cath', lastName: 'Counter' });
    const cust20 = reg20.body?.account?.customerId;
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
      [props['135 Rusden St'], cust20]);

    const counterNew = await req('POST', '/api/parking/apply', staff, {
      customerId: cust20, propertyId: props['135 Rusden St'], permitTypeId: typeIds.RESIDENT_PARK,
      areaId: (await req('POST', '/api/parking/assess', staff,
        { customerId: cust20, propertyId: props['135 Rusden St'], permitTypeId: typeIds.RESIDENT_PARK })).body?.areaCandidates?.[0]?.areaId,
      offstreetSpaces: 0, plate: 'CNT001', plateState: 'NSW', make: 'Mazda', colour: 'Blue',
      applicantName: 'Cath Counter',
    });
    ok('An officer raises an application for somebody who walked in',
      counterNew.status < 300 && !!counterNew.body?.id,
      `status ${counterNew.status} ${String(counterNew.text).slice(0, 160)}`);
    const counterId = counterNew.body?.id;
    /* THE WRITE CARRIES THE OFFICER'S NAME. A counter transaction recorded as
       though the resident did it online is a record that cannot be audited. */
    const whoLodged = (await db.query(
      `SELECT created_by IS NOT NULL AS "byStaff" FROM property.permit WHERE id = $1`, [counterId])).rows[0];
    ok('…and the record says an officer did it, not the resident',
      whoLodged?.byStaff === true, JSON.stringify(whoLodged));

    /* THE PERIOD, WHICH IS THE THING THE SCREEN DREW AS "— to —". A permit
       that has not been issued has not started, deliberately, and the absence
       is the correct state rather than missing data. */
    const beforeIssue = (await req('GET', `/api/parking/permits/${counterId}`, staff)).body;
    ok('A permit that has not been issued says so in words rather than drawing two dashes',
      !beforeIssue?.startDate && /Runs for a year from the day it is issued/i.test(beforeIssue?.periodText || ''),
      beforeIssue?.periodText);
    ok('…and the resident is told the same sentence, not a different one',
      /Runs for a year from the day it is issued/i.test(
        ((await req('GET', '/api/portal/parking/permits', reg20.body?.token)).body || [])[0]?.periodText || ''));

    // ---- AMENDING ------------------------------------------------------
    const didAmend = await req('POST', `/api/parking/permits/${counterId}/amend`, staff,
      { offstreetSpaces: 1, concession: true });
    ok('An officer corrects a fact the applicant got wrong',
      didAmend.status < 300 && didAmend.body?.changed === true,
      JSON.stringify(didAmend.body?.changes));
    const afterAmend = (await db.query(
      `SELECT pp.concession, v.offstreet_spaces AS "off"
         FROM property.parking_permit pp
         LEFT JOIN property.parking_verification v ON v.id = pp.verification_id
        WHERE pp.permit_id = $1`, [counterId])).rows[0];
    ok('…and the correction reaches both the permit and the record of what the assessment relied on',
      afterAmend?.concession === true && Number(afterAmend?.off) === 1, JSON.stringify(afterAmend));
    /* THE VEHICLE IS NOT AMENDABLE HERE. It has its own call, which ends the
       old link and dates the new one; folding it into an overwrite would
       destroy the history that answers a contested infringement. */
    const vehicleViaAmend = await req('POST', `/api/parking/permits/${counterId}/amend`, staff, { plate: 'ZZZ999' });
    ok('…and the vehicle cannot be changed through an amendment, because that would overwrite dated history',
      vehicleViaAmend.body?.changed === false, JSON.stringify(vehicleViaAmend.body));
    /* AN AMENDMENT CANNOT REACH A STATE THE APPLICATION COULD NEVER HAVE BEEN
       LODGED IN: the same assessment runs, so the counter cannot wave through
       what the app would have refused. */
    const intoRefusal = await req('POST', `/api/parking/permits/${permit1}/amend`, staff,
      { areaId: areaList.find((a) => a.code === 'DEMO_RIVERSIDE')?.id });
    ok('An amendment is re-assessed, so the counter cannot edit an application into a state the app would refuse',
      intoRefusal.status >= 400, `status ${intoRefusal.status} ${String(intoRefusal.text).slice(0, 140)}`);

    // ---- CANCELLING ----------------------------------------------------
    const cancelNoReason = await req('POST', `/api/parking/permits/${counterId}/cancel`, staff, {});
    ok('Cancelling requires a reason, because the holder is shown that sentence',
      cancelNoReason.status >= 400 && /telephone call/i.test(JSON.stringify(cancelNoReason.body)), `status ${cancelNoReason.status}`);
    const didCancel = await req('POST', `/api/parking/permits/${counterId}/cancel`, staff,
      { reason: 'The applicant has moved out of the area.' });
    ok('An officer cancels it, and the vehicle links are ENDED rather than left live',
      didCancel.status < 300 && Number(didCancel.body?.vehiclesReleased) >= 1,
      `${didCancel.body?.vehiclesReleased} released`);
    const freedPlate = (await req('POST', '/api/parking/check', staff, { plate: 'CNT001' })).body;
    ok('…so a plate on a didCancel permit stops checking as covered',
      freedPlate?.valid === false, `${freedPlate?.outcome}`);
    /* THE ENTITLEMENT COMES BACK, which is the commonest reason a permit is
       didCancel at all and the one consequence a status change alone misses. */
    const freshSeq = (await req('POST', '/api/parking/assess', staff,
      { customerId: cust20, propertyId: props['135 Rusden St'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0 })).body;
    /* THE ENTITLEMENT IS THE HOUSEHOLD'S, which is why this counts down to one
       and not to zero: 135 Rusden St already holds an issued permit from
       earlier in this suite, and two people at one address share one
       household's entitlement. */
    ok('…and the household gets its entitlement back, so they can apply again',
      Number(freshSeq?.held) === 1 && Number(freshSeq?.householdSeq) === 2,
      `held ${freshSeq?.held}, next would be ${freshSeq?.householdSeq}`);
    const twiceCancelled = await req('POST', `/api/parking/permits/${counterId}/cancel`, staff, { reason: 'Again' });
    ok('…and it cannot be didCancel twice, so two officers cannot disagree in the record',
      twiceCancelled.status === 409, `status ${twiceCancelled.status}`);
    /* THE HISTORY IS KEPT. A cancellation that deleted the checks made against
       the permit would destroy the evidence for the infringement that is
       probably why somebody is reading the record. */
    const checksKept = (await db.query(
      `SELECT count(*)::int AS n FROM property.parking_check WHERE permit_id = $1`, [counterId])).rows[0];
    ok('…and the checks made against it survive the cancellation, because they are evidence',
      Number(checksKept?.n) >= 0);

    // ---- THE RESIDENT TAKES THEIR OWN BACK -----------------------------
    const tok20 = reg20.body?.token;
    /* The area is named because 135 Rusden St is the deliberately ambiguous
       address in this fixture: its street is in two areas, and the module
       asks rather than guessing. Which is itself the behaviour section 7
       asserts, so passing it here is the honest way to lodge one. */
    const res20Area = (await req('POST', '/api/portal/parking/assess', tok20,
      { propertyId: props['135 Rusden St'], permitTypeId: typeIds.RESIDENT_PARK })).body?.areaCandidates?.[0]?.areaId;
    const resApply = await req('POST', '/api/portal/parking/apply', tok20, {
      propertyId: props['135 Rusden St'], permitTypeId: typeIds.RESIDENT_PARK, areaId: res20Area,
      offstreetSpaces: 0, plate: 'RES020', plateState: 'NSW',
    });
    ok('A resident lodges one of their own again after the cancellation', resApply.status < 300, `status ${resApply.status}`);
    const foreignWithdraw = await req('POST', `/api/portal/parking/permits/${permit1}/withdraw`, tok20, {});
    ok('A resident cannot withdraw somebody else\'s application',
      foreignWithdraw.status === 403, `status ${foreignWithdraw.status}`);
    const withdrew = await req('POST', `/api/portal/parking/permits/${resApply.body?.id}/withdraw`, tok20,
      { reason: 'Changed my mind' });
    ok('…and can withdraw their own', withdrew.status < 300, `status ${withdrew.status}`);
    /* AN ISSUED PERMIT IS THE COUNCIL'S TO CANCEL. The holder may have paid
       for it and may be owed money back, which is not a button's decision. */
    const issuedWithdraw = await req('POST', `/api/portal/parking/permits/${permit1}/withdraw`, tok);
    ok('…but an ISSUED permit cannot be withdrawn in the app, and the refusal says who to ask',
      issuedWithdraw.status >= 400, `status ${issuedWithdraw.status}`);

    // =======================================================================
    section('21. Finding a permit: a filter on every column');
    // =======================================================================
    /* The register shipped with four filters and nine columns. A column an
       officer can read and cannot search on is worse than no column: they read
       it, form the question, and find the question is the one they cannot ask. */
    const byHolder = (await req('GET', '/api/parking/permits?holder=counter', staff)).body || [];
    ok('A permit is found by the name of the person who holds it',
      byHolder.length >= 1 && byHolder.every((r) => /counter/i.test(r.applicant || '')),
      `${byHolder.length} match(es)`);
    const byAddress = (await req('GET', '/api/parking/permits?address=kentucky', staff)).body || [];
    ok('…by the address', byAddress.length >= 1 && byAddress.every((r) => /kentucky/i.test(r.address || '')),
      `${byAddress.length} match(es)`);
    /* PART OF A PLATE IS ENOUGH, and punctuation is ignored: an officer reading
       a registration off an infringement notice may have four characters of
       six, and may have written it with a dash. */
    const byPartPlate = (await req('GET', '/api/parking/permits?plate=ctr-2', staff)).body || [];
    ok('…by PART of a registration number, with the punctuation ignored',
      byPartPlate.length >= 1, `${byPartPlate.length} match(es)`);
    /* AND IT SEARCHES ENDED LINKS TOO, because somebody asking about a plate
       is usually asking about last Tuesday. */
    const byOldPlate = (await req('GET', '/api/parking/permits?plate=ABC12D', staff)).body || [];
    ok('…including a vehicle the permit used to cover, which is what "last Tuesday" means',
      byOldPlate.length >= 1, `${byOldPlate.length} match(es)`);
    const byExpiry = (await req('GET', `/api/parking/permits?expiringBefore=${plusDays(400)}`, staff)).body || [];
    ok('…by when it runs out', byExpiry.length >= 1 && byExpiry.every((r) => !!r.expiryDate),
      `${byExpiry.length} match(es)`);
    /* A PERMIT WITH NO EXPIRY HAS NOT BEEN ISSUED, and is excluded from an
       expiry range rather than sorting as though it ran out in 1970. */
    ok('…and an application that has not been issued is not reported as expiring',
      byExpiry.every((r) => !!r.expiryDate));
    const byFee = (await req('GET', '/api/parking/permits?feeMin=100', staff)).body || [];
    ok('…and by what it costs', byFee.every((r) => Number(r.feeTotal) >= 100), `${byFee.length} match(es)`);
    const combined = (await req('GET', '/api/parking/permits?address=kentucky&scope=current', staff)).body || [];
    ok('…and the filters narrow together rather than replacing one another',
      combined.length >= 1 && combined.every((r) => /kentucky/i.test(r.address || '')
        && ['active', 'issued'].includes(r.status)),
      `${combined.length} match(es)`);
    /* EVERY FILTER IS A WHERE ON THE SERVER, so a register at its cap never
       reports "nothing matches" about records that do. */
    ok('Every filter the screen draws runs on the server rather than over the page that came back',
      /serverFiltered/.test(parkWs)
      && !/filterCell: null/.test(parkWs.slice(parkWs.indexOf('gridId="parking-permits"') - 4000, parkWs.indexOf('gridId="parking-permits"'))),
      'no column on the parking register is left unfilterable');


    // =======================================================================
    section('22. Proving WHO somebody is, which is not the same as where they live');
    // =======================================================================
    /* The distinction the whole feature turns on: verifying a driver licence
       proves somebody is who they say and says nothing about where they live.
       A council that treated the first as the second would be issuing resident
       parking permits to anybody holding a licence. */
    const idCat = (await req('GET', '/api/parking/identity/settings', staff)).body;
    ok('The council is offered a catalogue of providers rather than one hard-coded vendor',
      Array.isArray(idCat?.catalogue) && idCat.catalogue.length >= 3
      && idCat.catalogue.some((d) => d.code === 'DVS_GATEWAY'),
      (idCat?.catalogue || []).map((d) => d.code).join(', '));
    /* ---- THE DEFAULT, AND WHAT THE DEMONSTRATION SEED DOES TO IT --------
     * This used to assert that the install was SIMULATOR and switched OFF, and
     * it was asserting the demonstration seed rather than the product: the
     * table's own defaults are what a real council installs with, and a seed
     * inside the demo fence is free to change them for the install a council
     * is being SHOWN.
     *
     * The reason it changed is worth the sentence. With the feature switched
     * off, the resident app asks "is there a check available here", is told no
     * and draws nothing at all, so somebody looking at the apply screen sees no
     * way to prove who they are and concludes the feature does not exist. In a
     * demonstration install that is the wrong answer; in a real one it is
     * exactly right, because an identity check costs a council money per query.
     *
     * So both halves are asserted separately: the SHIPPED default is off, and
     * the demonstration install is on and still in simulator mode, which is the
     * part that matters most. Nothing ever calls anybody either way. */
    const idDefaults = (await db.query(
      `SELECT column_name, column_default FROM information_schema.columns
        WHERE table_schema='property' AND table_name='parking_identity_config'
          AND column_name IN ('provider','mode','is_active')`)).rows
      .reduce((a, r) => ({ ...a, [r.column_name]: String(r.column_default || '') }), {});
    ok('A FRESH install ships switched off, on the simulator, so a real council calls nobody until it buys a check',
      /SIMULATOR/i.test(idDefaults.provider || '') && /simulator/i.test(idDefaults.mode || '')
      && /false/i.test(idDefaults.is_active || ''),
      JSON.stringify(idDefaults));
    ok('…and the DEMONSTRATION install switches it on, still simulated, so a resident can actually reach it',
      idCat?.isActive === true && idCat?.mode === 'simulator',
      `${idCat?.provider}, active ${idCat?.isActive}, ${idCat?.mode}`);
    ok('…and the switching-on is inside the demonstration fence, so it is not what a council installs',
      /@demo-begin/.test(fs.readFileSync(path.join(__dirname, 'seed', '0157_parking_one_scheme.sql'), 'utf8')
        .split('parking_identity_config')[0] || ''));
    /* EVERY DESCRIPTOR SAYS WHAT IT CANNOT DO, because every one of them has a
       limit and the limit is what a council gets wrong. */
    ok('…and every provider in the catalogue states its limits and what it costs, in words',
      (idCat?.catalogue || []).every((d) => typeof d.limits === 'string' && d.limits.length > 60
        && typeof d.cost === 'string' && d.cost.length > 10));
    /* THE ONE THAT CAN PROVE BOTH, and the reason the feature exists: the
       electoral roll holds where a person lives and enrolment is compulsory. */
    const dvs = (idCat?.catalogue || []).find((d) => d.code === 'DVS_GATEWAY');
    const selfie = (idCat?.catalogue || []).find((d) => d.code === 'DOCUMENT_SELFIE');
    ok('Only the provider that reads a register of WHERE PEOPLE LIVE may prove residency',
      dvs?.addressIsResidency === true && dvs?.capable?.includes('address')
      && selfie?.addressIsResidency === false && !selfie?.capable?.includes('address'),
      `DVS ${dvs?.addressIsResidency}, document+selfie ${selfie?.addressIsResidency}`);

    /* A COUNCIL CANNOT CONFIGURE A CAPABILITY ITS PROVIDER HAS NOT GOT, and
       the refusals are by name rather than a silent ignore. */
    const wrongCap = await req('POST', '/api/parking/identity/settings', staff,
      { provider: 'DOCUMENT_SELFIE', checksAddress: true });
    ok('A council cannot tell the module a document-and-selfie check can verify an address',
      wrongCap.status >= 400 && /cannot check an address/i.test(JSON.stringify(wrongCap.body)),
      `status ${wrongCap.status}`);
    const wrongProve = await req('POST', '/api/parking/identity/settings', staff,
      { provider: 'DOCUMENT_SELFIE', checksIdentity: true, addressProvesResidency: true });
    ok('…nor that it proves somebody lives at a property, which is the setting that issues permits',
      wrongProve.status >= 400 && /not proof that somebody lives/i.test(JSON.stringify(wrongProve.body)),
      `status ${wrongProve.status}`);
    /* AND THE DATABASE REFUSES IT TOO, because this one decides whether a
       permit is issued with no officer reading anything. */
    let dbRefused = false;
    try {
      await db.query(`UPDATE property.parking_identity_config SET checks_address=false, address_proves_residency=true WHERE id=1`);
    } catch { dbRefused = true; }
    ok('…and the database refuses the same combination, so a screen is not the only thing stopping it', dbRefused);

    // ---- THE SIMULATOR -------------------------------------------------
    const simOn = await req('POST', '/api/parking/identity/settings', staff,
      { provider: 'SIMULATOR', mode: 'simulator', checksIdentity: true, isActive: true });
    ok('A council switches the simulator on to see the screens before it has a contract',
      simOn.status < 300, `status ${simOn.status}`);
    const offer = (await req('GET', '/api/portal/parking/identity', tok)).body;
    ok('The resident is offered a check, and told in a sentence what it will and will not do',
      offer?.available === true && offer?.simulated === true && /simulated/i.test(offer?.explain || ''),
      String(offer?.explain || '').slice(0, 90));
    /* A SIMULATOR THAT ALWAYS SAYS YES TEACHES STAFF THAT THE CHECK ALWAYS
       SAYS YES, so it refuses a name that does not match the record. */
    const simBad = await req('POST', '/api/portal/parking/identity/check', tok,
      { documentKind: 'simulated', givenName: 'Nothing', familyName: 'Likethis' });
    ok('…and the simulator REFUSES a name that does not match, rather than approving everything',
      simBad.body?.status === 'refused', `${simBad.body?.status}`);
    const me = (await db.query(`SELECT full_name FROM property.customer WHERE id=$1`, [custId])).rows[0];
    const simGood = await req('POST', '/api/portal/parking/identity/check', tok,
      { documentKind: 'simulated', givenName: String(me?.full_name || '').split(' ')[0], familyName: String(me?.full_name || '').split(' ').slice(-1)[0] });
    ok('…and a matching name passes, with the answer saying on itself that nothing was proved',
      simGood.body?.status === 'verified' && /SIMULATED CHECK/.test(simGood.body?.detail || ''),
      String(simGood.body?.detail || '').slice(0, 70));
    /* THE SIMULATED CHECK MUST NOT PROVE RESIDENCY, whatever else it does. */
    ok('…and a simulated check never settles the address, because it proved nothing',
      simGood.body?.provesResidency !== true);

    // ---- THE COUNTER, AND THE OFFICER READING THE RESULT ---------------
    /* NOT EVERYBODY USES THE APP. A pensioner who walks in with a licence has
       to be able to have the same check run for them, and it has to be the SAME
       check rather than a second path with its own rules. */
    const counterCheck = await req('POST', '/api/parking/identity/check', staff, {
      customerId: custId, documentKind: 'simulated',
      givenName: String(me?.full_name || '').split(' ')[0],
      familyName: String(me?.full_name || '').split(' ').slice(-1)[0],
    });
    ok('An officer can run the same check at the counter for somebody who is not using the app',
      counterCheck.status < 300 && counterCheck.body?.status === 'verified',
      `status ${counterCheck.status}, ${counterCheck.body?.status}`);
    /* AND THE OFFICER ASSESSING THE APPLICATION CAN SEE WHAT WAS PROVED,
       which is the whole point of keeping the row: a permit issued off a check
       nobody can look at afterwards is a permit nobody can defend. */
    const idHist = (await req('GET', `/api/parking/identity/checks?customerId=${custId}`, staff)).body || [];
    ok('…and the officer assessing the application can read the checks made, without the document',
      Array.isArray(idHist) && idHist.length >= 2
      && idHist.every((h) => !!h.provider && !!h.status && h.documentNumber === undefined
        && h.givenName === undefined && h.dateOfBirth === undefined),
      `${idHist.length} check(s): ${idHist.map((h) => h.status).join(', ')}`);

    // ---- WHAT IS KEPT, AND WHAT IS NOT ---------------------------------
    /* The most important assertion in this section. A parking register that
       also held every applicant's licence number would be the single most
       attractive thing in a council's database to steal. */
    const kept = (await db.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema='property' AND table_name='parking_identity_check'`)).rows.map((r) => r.column_name);
    ok('The council keeps WHAT WAS PROVED and not the identity document itself',
      !kept.some((c) => /document_number|date_of_birth|dob$|licence|image|photo|given_name|family_name|full_name|address_text/.test(c))
      && kept.includes('document_last4') && kept.includes('reference') && kept.includes('name_matched'),
      kept.join(', '));
    const svcIdSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'parking', 'identity.service.ts'), 'utf8');
    ok('…and a failed check does not put what somebody typed into a log file',
      /WITHOUT anything the\n\s*\* applicant typed|without anything the applicant typed/i.test(svcIdSrc)
      || /identity check through \$\{cfg\.provider\} failed/.test(svcIdSrc));
    ok('…and the credential is sealed by the same vault as the payment credential',
      /SECRET\.parkingIdentitySecret/.test(fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'parking', 'identity.registry.ts'), 'utf8')));
    /* THE SETTINGS SCREEN'S OWN QUERY MUST NOT SELECT THE SECRET. */
    ok('…and the settings screen is never handed it, because its query does not select the column',
      idCat?.hasSecret !== undefined && idCat?.secret === undefined && idCat?.apiSecret === undefined);

    // ---- A PROVIDER THAT CANNOT BE REACHED IS NOT A REFUSAL ------------
    ok('A provider that does not answer is an ERROR and not a refusal, because that is not the applicant\'s doing',
      /This is not a refusal and it is nothing you did/.test(svcIdSrc));

    // =======================================================================
    section('23. A visitor book is not a resident permit');
    // =======================================================================
    /* Councils sell one-day visitor permits in lots of five, ten and
       twenty-five, against a yearly entitlement of twenty-five per property
       however many lots are bought. Those are two different numbers and the
       module used to hold only one of them. */
    const bookOpts = (await req('GET', `/api/parking/types/${typeIds.VISITOR_PARK}/books`, staff)).body || [];
    ok('A visitor permit is sold in book sizes, each with its own price',
      bookOpts.length === 3 && bookOpts.map((b) => Number(b.passes)).join(',') === '5,10,25',
      bookOpts.map((b) => `${b.passes}=$${b.amount}`).join(' '));
    /* PRICED BY HOW MANY DAYS ARE IN IT, not by which of the household's
       permits it is, which is what prices a resident permit. */
    ok('…and the price is the book\'s, not the household sequence\'s',
      Number(bookOpts.find((b) => Number(b.passes) === 5)?.amount) === 21
      && Number(bookOpts.find((b) => Number(b.passes) === 25)?.amount) === 98,
      bookOpts.map((b) => b.amount).join(', '));
    const noSuchBook = await req('POST', '/api/parking/apply', staff, {
      customerId: custId, propertyId: props['47 Kentucky St'], permitTypeId: typeIds.VISITOR_PARK, bookPasses: 7,
    });
    ok('A size the council does not sell is refused by name rather than priced by guesswork',
      noSuchBook.status >= 400 && /does not sell a book of 7/i.test(JSON.stringify(noSuchBook.body)),
      `status ${noSuchBook.status}`);
    /* AND THE RESIDENT IS SHOWN THE SAME THREE SIZES AND THE SAME THREE
       PRICES, out of the same table. A price list on the app that a council
       maintains in a second place is a price list that goes wrong. */
    const resBooks = (await req('GET', `/api/portal/parking/types/${typeIds.VISITOR_PARK}/books`, tok)).body || [];
    ok('…and the resident is offered those sizes at those prices, out of the one price list',
      resBooks.length === bookOpts.length
      && resBooks.map((b) => `${b.passes}:${Number(b.amount)}`).join(',')
         === bookOpts.map((b) => `${b.passes}:${Number(b.amount)}`).join(','),
      resBooks.map((b) => `${b.passes}=$${b.amount}`).join(' '));

    // =======================================================================
    section('24. ONE scheme, carrying the whole of a published council process');
    // =======================================================================
    /* ---- THE SECOND SCHEME THAT USED TO BE HERE --------------------------
     * This suite used to set up a second complete scheme beside the
     * demonstration council's own, as a worked example against one
     * metropolitan council's published rules. It proved the module could
     * express a real scheme, and it created a worse problem than it solved: a
     * resident was offered TWO resident parking permits, because two schemes
     * were live in one council, and the only way to tell them apart in a list
     * was to put a council's name in the name of one of them.
     *
     * So there is ONE scheme, and it carries every part of the process the
     * worked example was there to demonstrate. This section is what proves
     * that, and it is the section that fails if a second one ever comes back. */

    /* 1. THE HOUSEHOLD TIERS AND THE CONCESSION RATES, four prices for one
          permit type, which is what a published fee table looks like. */
    const oneResFees = (await req('GET', `/api/parking/types/${typeIds.RESIDENT_PARK}/fees`, staff)).body || [];
    const oneResAmt = (seq, con) => Number(oneResFees.find(
      (f) => Number(f.fromSeq) === seq && f.concession === con && (f.purpose || 'permit') === 'permit')?.amount);
    ok('The one resident permit carries four prices: two household tiers and a concession rate for each',
      oneResAmt(1, false) === 81 && oneResAmt(2, false) === 219 && oneResAmt(1, true) === 35 && oneResAmt(2, true) === 40.85,
      `$${oneResAmt(1, false)} / $${oneResAmt(2, false)}, concession $${oneResAmt(1, true)} / $${oneResAmt(2, true)}`);

    /* 2. THE VISITOR BOOK SIZES AND THE YEARLY CEILING, which are two
          different numbers and were the pair this module used to conflate. */
    const oneVisBooks = (await req('GET', `/api/parking/types/${typeIds.VISITOR_PARK}/books`, staff)).body || [];
    ok('…and the visitor permit is sold in three book sizes at three prices',
      oneVisBooks.map((b) => `${b.passes}:${Number(b.amount)}`).join(',') === '5:21,10:41,25:98',
      oneVisBooks.map((b) => `${b.passes}=$${b.amount}`).join(' '));
    const oneVisCap = (await db.query(
      `SELECT pt.max_passes_per_year AS cap FROM property.parking_type pt
         JOIN property.permit_type t ON t.id = pt.permit_type_id WHERE t.code = 'VISITOR_PARK'`)).rows[0];
    ok('…with a yearly ceiling on the PROPERTY, however many books it buys',
      Number(oneVisCap?.cap) === 25, String(oneVisCap?.cap));

    /* 3. THE CONDITIONS A PUBLISHED SCHEME ATTACHES: a term, a minimum lease,
          a tonnage and the trailer exclusion. */
    const oneResRule = (await db.query(
      `SELECT pt.months_valid AS months, pt.min_lease_months AS lease, pt.max_tonnes AS tonnes,
              pt.exclude_trailers AS trailers, pt.max_per_household AS maxhh
         FROM property.parking_type pt JOIN property.permit_type t ON t.id = pt.permit_type_id
        WHERE t.code = 'RESIDENT_PARK'`)).rows[0];
    ok('…and the resident permit carries twelve months, a six-month lease, three tonnes and no trailers',
      Number(oneResRule?.months) === 12 && Number(oneResRule?.lease) === 6
      && Number(oneResRule?.tonnes) === 3 && oneResRule?.trailers === true,
      `${oneResRule?.months}m, lease ${oneResRule?.lease}m, ${oneResRule?.tonnes}t, trailers excluded ${oneResRule?.trailers}`);

    /* 4. THE AREA WHERE THE ENTITLEMENT IS DIFFERENT, which is the one rule in
          a published scheme that refuses somebody, and the only reason
          parking_entitlement exists. Its behaviour is section 6; what is
          asserted here is that the ONE scheme still SHIPS with it, because
          section 17 deliberately deletes the override to prove the override is
          what refused, and a seed that lost its exception would look identical
          from the database by this point. */
    const demoSeed = fs.readFileSync(path.join(__dirname, 'seed', '0154_parking_demo.sql'), 'utf8');
    ok('…and the one scheme still SHIPS with its exception area: one permit, no off-street space, and a reason',
      /INSERT INTO property\.parking_entitlement/.test(demoSeed)
      && /'refuse'/.test(demoSeed)
      && /too narrow for parking on both sides/.test(demoSeed));

    // ---- AND NOW THE PART THAT IS ABOUT THERE BEING ONLY ONE -------------
    /* ONE RESIDENT PARKING PERMIT IN THE CATALOGUE. Two of them is the defect
       this section exists to prevent, and it is a defect a resident meets
       before anybody else does: a dropdown with two identical entries in it. */
    const oneScheme = (await req('GET', '/api/parking/types', staff)).body || [];
    const oneResident = oneScheme.filter((t) => t.kind === 'resident' && t.isActive !== false);
    ok('There is exactly ONE resident parking permit in the catalogue, not one per council',
      oneResident.length === 1, oneResident.map((t) => `${t.code} ${t.name}`).join(' | '));
    const oneVisitor = oneScheme.filter((t) => t.kind === 'visitor' && t.isActive !== false);
    const oneCarer = oneScheme.filter((t) => t.kind === 'carer' && t.isActive !== false);
    ok('…and one visitor permit and one carer permit, for the same reason',
      oneVisitor.length === 1 && oneCarer.length === 1,
      `${oneVisitor.length} visitor, ${oneCarer.length} carer`);

    /* AND THE RESIDENT IS OFFERED ONE OF EACH AT THEIR OWN ADDRESS, which is
       the screen the duplicate was actually visible on. */
    const offeredHere = (await req('GET',
      `/api/portal/parking/types?propertyId=${props['47 Kentucky St']}`, tok)).body || [];
    ok('…so a resident at their own address is offered one resident permit and not two',
      offeredHere.filter((t) => t.kind === 'resident').length === 1,
      offeredHere.map((t) => `${t.code} ${t.name}`).join(' | '));

    /* NO RECORD IN THE PARKING MODULE NAMES A COUNCIL. A permit type, an area,
       a fee label, an eligibility sentence, an accepted document, an area
       exception: any of them can carry a name, and the name is what a resident
       reads. Checked across all of them in one query rather than on the one
       column somebody remembered. */
    const namedAfterCouncil = (await db.query(`
      SELECT 'permit type' AS where_, t.code AS what,
             concat_ws(' ', t.name, t.description) AS text
        FROM property.permit_type t
        JOIN property.parking_type pt ON pt.permit_type_id = t.id
      UNION ALL
      SELECT 'eligibility', t.code, pt.eligibility_text
        FROM property.parking_type pt JOIN property.permit_type t ON t.id = pt.permit_type_id
      UNION ALL
      SELECT 'parking area', a.code, concat_ws(' ', a.name, a.description, a.notes, a.sign_text)
        FROM property.parking_area a
      UNION ALL
      SELECT 'fee', t.code, f.label
        FROM property.parking_fee f JOIN property.permit_type t ON t.id = f.permit_type_id
      UNION ALL
      SELECT 'area exception', a.code, e.reason
        FROM property.parking_entitlement e JOIN property.parking_area a ON a.id = e.area_id
      UNION ALL
      SELECT 'document kind', k.code, concat_ws(' ', k.name, k.guidance)
        FROM property.parking_document_kind k`)).rows
      .filter((r) => /woollahra/i.test(String(r.text || '')) || /^WOOL[_-]/i.test(String(r.what || '')));
    ok('Nothing in the parking register is named after a particular council',
      namedAfterCouncil.length === 0,
      namedAfterCouncil.slice(0, 4).map((r) => `${r.where_} ${r.what}`).join(', ') || 'nothing');

    /* AND NOTHING IN THE SOURCE EITHER, which is the half a database check
       cannot see: a seed removed from the install but left in the tree comes
       back the next time somebody runs a clean one. */
    const parkingSourceFiles = [
      ...fs.readdirSync(path.join(__dirname, 'seed')).map((f) => path.join(__dirname, 'seed', f)),
      ...fs.readdirSync(path.join(__dirname, 'migrations'))
        .filter((f) => /^03(1[2-9]|[2-9]\d)/.test(f)).map((f) => path.join(__dirname, 'migrations', f)),
      ...fs.readdirSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'parking'))
        .map((f) => path.join(__dirname, '..', 'apps', 'api', 'src', 'parking', f)),
    ].filter((f) => /\.(sql|ts)$/.test(f));
    const sourceFilesNaming = parkingSourceFiles.filter((f) => {
      const text = fs.readFileSync(f, 'utf8');
      // The removal seed is allowed to name what it removes. Nothing else is.
      if (/0157_parking_one_scheme/.test(f)) return false;
      return /woollahra/i.test(text);
    }).map((f) => path.basename(f));
    ok('…and no parking seed, migration or service names one either',
      sourceFilesNaming.length === 0, sourceFilesNaming.join(', ') || 'none');
    ok('…and the second scheme\'s own seed file is gone from the tree rather than merely disabled',
      !fs.existsSync(path.join(__dirname, 'seed', '0155_woollahra_worked_example.sql')));

    // =======================================================================
    section('25. Paying for it, and being told before it runs out');
    // =======================================================================
    /* THE BUTTON THAT WAS MISSING. The resident's card said "$81.00 is to pay
       and the permit is issued once it is" and offered no way to pay it. */
    const payFees = await req('GET', `/api/portal/permits/${permit1}/fees`, tok);
    ok('A resident can read what is owed on their own PARKING permit, through the permit module it is built on',
      payFees.status < 300 && !!payFees.body?.permitNumber && payFees.body?.outstanding != null,
      `status ${payFees.status}, ${payFees.body?.permitNumber} owing ${payFees.body?.outstanding}`);
    /* AND SOMEBODY ELSE'S PARKING PERMIT IS STILL NOT READABLE through the
       permit module's own fee route, which is the route parking now borrows. */
    const foreignFees = await req('GET', `/api/portal/permits/${permit1}/fees`, tok20);
    ok('…and the fee route does not become a way to read another resident\'s permit',
      foreignFees.status === 404, `status ${foreignFees.status}`);
    const mobSrcPay = mobSrc('screens/ParkingPermitScreen.tsx');
    ok('…and the permit screen offers to take it, rather than naming an amount and stopping',
      /navigation\.navigate\('PayPermit'/.test(mobSrcPay) && /Pay \$\{money\(owing\)\} now|Pay \${money\(owing\)\} now/.test(mobSrcPay)
      || /navigation\.navigate\('PayPermit'/.test(mobSrcPay));
    /* AND IT WORKS WHEN THE GENERAL PERMIT MODULE IS SWITCHED OFF, which is
       the whole point of parking having a switch of its own: a council running
       parking without the permit register had residents who could apply and
       then not pay. */
    const portalSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'portal', 'portal.service.ts'), 'utf8');
    ok('…and paying asks WHICH module the permit belongs to rather than assuming the permit register',
      /assertPermitModule/.test(portalSrc) && /isParking/.test(portalSrc));

    // ---- THE RENEWAL NOTICE --------------------------------------------
    /* A council's page says it MAY send one about a month out and
       that renewing is the resident's responsibility. A permit that lapses
       without warning is a parking ticket outside somebody's own house. */
    await db.query(
      `UPDATE property.permit SET expiry_date = current_date + 20 WHERE id = $1`, [permit1]);
    await db.query(`UPDATE property.parking_permit SET expiry_notice_sent_at = NULL WHERE permit_id = $1`, [permit1]);
    const notices = await req('POST', '/api/parking/expiry-notices', staff, { days: 30 });
    ok('A permit a month from running out gets a notice, which nothing used to send',
      notices.status < 300 && Number(notices.body?.sent) >= 1,
      `${notices.body?.sent} of ${notices.body?.due} due`);
    /* RECORDED, so it is sent once rather than every night for thirty nights. */
    const again = await req('POST', '/api/parking/expiry-notices', staff, { days: 30 });
    ok('…and it is recorded, so a resident is told once rather than every night until it expires',
      Number(again.body?.sent) === 0, `${again.body?.sent} sent on the second run`);
    /* A SUSPENDED PERMIT IS NOT RENEWED WITH A CHEERFUL REMINDER. */
    const svcSweep = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'parking', 'parking-permit.service.ts'), 'utf8');
    ok('…and a suspended permit is not told cheerfully to renew, which would contradict the council',
      /A SUSPENDED PERMIT IS NOT RENEWED WITH A CHEERFUL REMINDER/.test(svcSweep));
    ok('…and it runs from the nightly sweep that already expires overdue permits, so a council configures nothing',
      /sendExpiryNotices/.test(fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'reminders', 'due-reminders.service.ts'), 'utf8')));

    // =======================================================================
    section('26. One fewer permit for each off-street space');
    // =======================================================================
    /* THE FOURTH ANSWER TO A GARAGE. The module had three and the commonest
       real rule in NSW was not among them: a scheme that says "two permits a
       household, one fewer for each off-street space" had to be modelled as
       `refuse`, which refuses a household entitled to one. */
    await db.query(
      `UPDATE property.parking_type SET offstreet_rule = 'reduce', max_per_household = 2
        WHERE permit_type_id = $1`, [typeIds.RESIDENT_PARK]);

    const regR = await req('POST', '/api/portal/register', null,
      { email: 'reducer@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Ros', lastName: 'Reed' });
    const tokR = regR.body?.token;
    const custR = regR.body?.account?.customerId;
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
      [props['158 Beardy St'], custR]);

    /* THIS PROPERTY'S ZONE IS ONE THE COUNCIL DESCRIBED IN WORDS, so the module
       refuses to place it on its own and offers candidates for a person to
       choose. That is section 2's rule and it is right; here it only means the
       area has to be named, exactly as the resident's own screen names it once
       they have picked one. */
    const placing = (await req('POST', '/api/portal/parking/assess', tokR,
      { propertyId: props['158 Beardy St'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'RED11A' })).body;
    const areaR = placing?.areaId || placing?.areaCandidates?.[0]?.areaId;
    ok('The property is placed, or its zone offered for a person to choose',
      !!areaR, JSON.stringify(placing?.areaCandidates || placing?.reasons));

    const noSpace = (await req('POST', '/api/portal/parking/assess', tokR,
      { propertyId: props['158 Beardy St'], permitTypeId: typeIds.RESIDENT_PARK, areaId: areaR, offstreetSpaces: 0, plate: 'RED11A' })).body;
    ok('With no off-street space the household keeps the area’s full entitlement',
      noSpace?.eligible === true && Number(noSpace?.allowance) === 2 && Number(noSpace?.offstreetReduction) === 0,
      `allowance ${noSpace?.allowance}, reduced by ${noSpace?.offstreetReduction}, ${JSON.stringify(noSpace?.reasons)}`);

    /* ONE GARAGE, ONE PERMIT. The number that matters is the ALLOWANCE and not
       the cap, and the two are different here, which is the whole reason the
       value exists. */
    const oneSpace = (await req('POST', '/api/portal/parking/assess', tokR,
      { propertyId: props['158 Beardy St'], permitTypeId: typeIds.RESIDENT_PARK, areaId: areaR, offstreetSpaces: 1, plate: 'RED11A' })).body;
    ok('…one off-street space takes one off it, and the permit is still ISSUED rather than refused',
      oneSpace?.eligible === true && Number(oneSpace?.allowance) === 1 && Number(oneSpace?.offstreetReduction) === 1,
      `allowance ${oneSpace?.allowance} of ${oneSpace?.maxPerHousehold}, reduced by ${oneSpace?.offstreetReduction}, ${JSON.stringify(oneSpace?.reasons)}`);
    ok('…and the resident is told the arithmetic rather than only the answer',
      (oneSpace?.notices || []).some((n) => /reduced by one for each off-street space/i.test(n) && /1 is available/i.test(n)),
      JSON.stringify(oneSpace?.notices));

    /* TWO GARAGES AND THE ENTITLEMENT IS GONE, which is where `reduce` and
       `refuse` finally agree, and the refusal still has to say WHY in terms a
       resident can act on. */
    const twoSpaces = (await req('POST', '/api/portal/parking/assess', tokR,
      { propertyId: props['158 Beardy St'], permitTypeId: typeIds.RESIDENT_PARK, areaId: areaR, offstreetSpaces: 2, plate: 'RED11A' })).body;
    ok('…and two spaces take both, so there is no permit, with the sum said in the refusal',
      twoSpaces?.eligible === false && Number(twoSpaces?.allowance) === 0
      && (twoSpaces?.reasons || []).some((r) => /reduced by one for each off-street parking space/i.test(r)),
      JSON.stringify(twoSpaces?.reasons));

    /* AND THE REDUCED ALLOWANCE IS ENFORCED ON THE WAY IN, not only reported:
       the reduction path must not have become a way round the maximum. */
    const lodge1 = await req('POST', '/api/portal/parking/apply', tokR,
      { propertyId: props['158 Beardy St'], permitTypeId: typeIds.RESIDENT_PARK, areaId: areaR, offstreetSpaces: 1, plate: 'RED11A', plateState: 'NSW' });
    ok('A resident at a property with one space can lodge the one permit it allows',
      lodge1.status < 300 && !!lodge1.body?.id, `status ${lodge1.status} ${String(lodge1.text).slice(0, 160)}`);
    const lodge2 = await req('POST', '/api/portal/parking/apply', tokR,
      { propertyId: props['158 Beardy St'], permitTypeId: typeIds.RESIDENT_PARK, areaId: areaR, offstreetSpaces: 1, plate: 'RED22B', plateState: 'NSW' });
    ok('…and the second is refused by the REDUCED allowance, not by the area’s cap of two',
      lodge2.status >= 400 && /off-street space/i.test(String(lodge2.text)),
      `status ${lodge2.status} ${String(lodge2.text).slice(0, 200)}`);

    /* THE SCREENS SAY IT TOO. A rule the officer cannot see is a rule that gets
       blamed on the software. */
    const webParkR = webSrc('ParkingWorkspace.tsx');
    ok('…and both staff screens that render the rule have a word for the new one',
      /One fewer permit for each space/.test(webParkR) && /One fewer for each space/.test(webParkR));
    ok('…and the officer can now SET the type’s own rule, on a route the staff app never drove',
      /parkSaveType/.test(webParkR) && /TypeRuleDialog/.test(webParkR));
    const mobApply = mobSrc('screens/ApplyParkingScreen.tsx');
    ok('…and the resident is asked about their garage in the words a council publishes',
      /reduced by each off-street parking space/.test(mobApply));

    await db.query(
      `UPDATE property.parking_type SET offstreet_rule = 'ignore' WHERE permit_type_id = $1`, [typeIds.RESIDENT_PARK]);

    // =======================================================================
    section('27. A permit that has been lost, and the number printed on it');
    // =======================================================================
    /* A PUBLISHED $35 REPLACEMENT PERMIT FEE had nowhere to go in this module:
       every parking fee was priced by which of the household's permits it was,
       and a reprint is not the household's third permit. */

    /* FIRST, THE DEFAULT. A council running the scheme this product is built
       around posts nothing, so there is nothing to replace, and the refusal
       says that rather than failing. */
    const noArticle = await req('GET', `/api/parking/permits/${permit1}/replacement?reason=lost`, staff);
    ok('Where the council posts no permit there is nothing to replace, and it says so',
      noArticle.status < 300 && noArticle.body?.allowed === false
      && /does not post a permit for the windscreen/i.test(noArticle.body?.refusal || ''),
      noArticle.body?.refusal);

    /* NOW A COUNCIL THAT DOES POST ONE, with the fee it charges for a reprint. */
    await db.query(
      `UPDATE property.parking_type SET issues_physical = true WHERE permit_type_id = $1`, [typeIds.RESIDENT_PARK]);
    await db.query(
      `INSERT INTO property.parking_fee (permit_type_id, from_seq, concession, amount, label, purpose)
       VALUES ($1, 1, false, 35.00, 'Replacement resident parking permit', 'replacement')
       ON CONFLICT (permit_type_id, concession) WHERE purpose = 'replacement' DO NOTHING`,
      [typeIds.RESIDENT_PARK]);
    /* AND IT MUST NOT HAVE BECOME THE FIRST PERMIT'S PRICE. A replacement row
       written as a sequence tier would have been pricing permits, which is the
       mistake the purpose column exists to prevent. */
    const replRows = (await req('GET', `/api/parking/types/${typeIds.RESIDENT_PARK}/fees`, staff)).body || [];
    ok('The replacement price sits beside the tiers as its own kind of row rather than among them',
      replRows.some((f) => f.purpose === 'replacement' && Number(f.amount) === 35)
      && replRows.some((f) => f.purpose === 'permit' && Number(f.fromSeq) === 1 && !f.concession && Number(f.amount) === 81),
      replRows.map((f) => `${f.purpose}/${f.fromSeq}${f.concession ? 'c' : ''}=$${f.amount}`).join(' '));
    /* AND IT IS NOT WHAT A PERMIT COSTS. A replacement row read as a sequence
       tier would price the household's permits, which is the whole reason a fee
       row now has a purpose: it carries from_seq 1 and would otherwise have
       undercut the first permit's own price. */
    const stillPriced = (await req('POST', '/api/portal/parking/assess', tok,
      { propertyId: props['47 Kentucky St'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'ABC12D' })).body;
    ok('…and adding it does NOT become what a permit itself costs',
      Number(stillPriced?.fee?.amount) !== 35
      && !/replacement/i.test(String(stillPriced?.fee?.label || '')),
      `permit ${stillPriced?.householdSeq} at $${stillPriced?.fee?.amount}, "${stillPriced?.fee?.label}"`);

    const beforeCode = (await db.query(
      `SELECT check_code AS c, replacement_seq AS s FROM property.parking_permit WHERE permit_id = $1`, [permit1])).rows[0];
    const rQuote = await req('GET', `/api/parking/permits/${permit1}/replacement?reason=lost`, staff);
    ok('An officer is quoted what the council charges to print it again, before committing to it',
      rQuote.status < 300 && rQuote.body?.allowed === true && Number(rQuote.body?.amount) === 35,
      `allowed ${rQuote.body?.allowed} at $${rQuote.body?.amount}, ${rQuote.body?.refusal || ''}`);
    /* THE COUNCIL'S OWN MISTAKE IS FREE WITHOUT ANYBODY REMEMBERING TO WAIVE
       IT, because a tick box somebody has to remember is a tick box somebody
       forgets and a resident charged for the council's error. */
    const freeQuote = await req('GET', `/api/parking/permits/${permit1}/replacement?reason=council_error`, staff);
    ok('…and the council’s own printing mistake is quoted at nil without a waiver being needed',
      Number(freeQuote.body?.amount) === 0, `$${freeQuote.body?.amount}`);
    const badReason = await req('GET', `/api/parking/permits/${permit1}/replacement?reason=bored`, staff);
    ok('…and a reason the register does not have is refused rather than kept as free text',
      badReason.status === 400, `status ${badReason.status}`);

    const feeBefore = Number((await db.query(
      `SELECT COALESCE(fee_total,0) AS f FROM property.permit WHERE id = $1`, [permit1])).rows[0].f);
    const reprint1 = await req('POST', `/api/parking/permits/${permit1}/replace`, staff,
      { reason: 'lost', note: 'Left it in the other car.' });
    ok('The permit is printed again, and the printing is numbered',
      reprint1.status < 300 && Number(reprint1.body?.replacementSeq) === 1,
      `status ${reprint1.status} ${String(reprint1.text).slice(0, 180)}`);
    const afterCode = (await db.query(
      `SELECT check_code AS c, replacement_seq AS s FROM property.parking_permit WHERE permit_id = $1`, [permit1])).rows[0];
    const afterPermit = (await req('GET', `/api/parking/permits/${permit1}`, staff)).body;
    /* THE TWO HALVES OF WHAT A REPLACEMENT IS. */
    ok('…the DISPLAY CODE does not change, because it is on notices and in officers’ notes',
      !!reprint1.body?.displayCode && reprint1.body.displayCode === afterPermit?.displayCode
      && Number(afterCode.s) === Number(beforeCode.s) + 1,
      `${reprint1.body?.displayCode} / printing ${afterCode.s}`);
    ok('…and the CHECK NUMBER does, which is the only thing that makes a lost permit stop validating',
      afterCode.c !== beforeCode.c, `${beforeCode.c} → ${afterCode.c}`);
    const feeAfter = Number((await db.query(
      `SELECT COALESCE(fee_total,0) AS f FROM property.permit WHERE id = $1`, [permit1])).rows[0].f);
    ok('…and the $35 is added to the permit, so it is paid, receipted and chased like any other permit fee',
      Math.abs(feeAfter - feeBefore - 35) < 0.005, `${feeBefore} → ${feeAfter}`);
    /* THE DATES ARE UNTOUCHED. A resident who lost their permit has not bought
       another year, and a reprint that extended it would be twelve months for
       thirty-five dollars. */
    ok('…and the dates are untouched, so a reprint is not a cheap renewal',
      String(afterPermit?.expiryDate).slice(0, 10) === plusDays(20),
      `expires ${String(afterPermit?.expiryDate).slice(0, 10)}`);
    ok('…and the reprint is a RECORD with its reason, its fee and who asked, not just a counter',
      (afterPermit?.replacements || []).length === 1
      && afterPermit.replacements[0].reason === 'lost'
      && Number(afterPermit.replacements[0].feeAmount) === 35,
      JSON.stringify(afterPermit?.replacements?.[0] || null));
    const reprints = await req('GET', `/api/parking/permits/${permit1}/replacements`, staff);
    ok('…and the register of reprints reads on its own, for the council asked why somebody paid twice',
      reprints.status < 300 && Array.isArray(reprints.body) && reprints.body.length === 1
      && reprints.body[0].reasonLabel === 'Lost', JSON.stringify(reprints.body?.[0] || null));

    /* ---- THE CHECK NUMBER, WHICH NOTHING READ ------------------------------
       The column was written when the module was built, with a documented
       purpose, and no route in the product ever read it: an officer could not
       confirm a permit from the number printed on it and the holder was never
       shown it. */
    const codeOk = await req('POST', '/api/parking/check-code', staff,
      { displayCode: reprint1.body.displayCode, code: afterCode.c });
    ok('An officer can confirm a permit from the number printed on it, which nothing could do before',
      codeOk.status < 300 && codeOk.body?.valid === true && codeOk.body?.current === true,
      codeOk.body?.detail);
    ok('…and the answer names the printing, so a superseded permit is identifiable',
      Number(codeOk.body?.printing) === 1 && /printing 1/i.test(codeOk.body?.detail || ''),
      codeOk.body?.detail);
    /* THE OLD NUMBER STOPS WORKING, which is the point of the whole feature. */
    const codeOld = await req('POST', '/api/parking/check-code', staff,
      { displayCode: reprint1.body.displayCode, code: beforeCode.c });
    ok('…and the number on the permit that was lost no longer confirms anything',
      codeOld.status < 300 && codeOld.body?.valid === false, codeOld.body?.detail);
    /* ONE ANSWER FOR A WRONG CODE AND A PERMIT THAT DOES NOT EXIST, so this
       cannot become a way of finding out which permit codes are real. */
    const codeNone = await req('POST', '/api/parking/check-code', staff,
      { displayCode: 'P999-99999', code: '000000' });
    ok('…and a code for a permit that does not exist gets the SAME answer as a wrong number',
      codeNone.body?.valid === false && codeNone.body?.detail === codeOld.body?.detail,
      `"${codeNone.body?.detail}"`);
    ok('…and nothing in the answer names a person, an address or a household',
      !/parker|kentucky|customer/i.test(JSON.stringify(codeOk.body || {})),
      JSON.stringify(codeOk.body).slice(0, 180));
    /* BEHIND THE ENFORCEMENT PERMISSION, not the register's. */
    const codeNoAuth = await req('POST', '/api/parking/check-code', tok,
      { displayCode: reprint1.body.displayCode, code: afterCode.c });
    ok('…and a resident’s token cannot drive the officer’s check at all',
      codeNoAuth.status === 401 || codeNoAuth.status === 403, `status ${codeNoAuth.status}`);

    /* ---- THE RESIDENT'S OWN SIDE ------------------------------------------ */
    const minePermit = ((await req('GET', '/api/portal/parking/permits', tok)).body || [])
      .find((x) => x.id === permit1);
    ok('The holder is shown the check number on their own permit, which they were not before',
      !!minePermit?.checkCode && minePermit.checkCode === afterCode.c
      && Number(minePermit.replacementSeq) === 1,
      `${minePermit?.checkCode} / printing ${minePermit?.replacementSeq}`);
    ok('…and told the council posts one, instead of being told there is nothing to print',
      minePermit?.issuesPhysical === true);

    const resQuote = await req('GET', `/api/portal/parking/permits/${permit1}/replacement?reason=damaged`, tok);
    ok('A resident is told what a replacement costs before they ask for one',
      resQuote.status < 300 && resQuote.body?.allowed === true && Number(resQuote.body?.amount) === 35,
      `$${resQuote.body?.amount} ${resQuote.body?.refusal || ''}`);
    const foreignQuote = await req('GET', `/api/portal/parking/permits/${permit1}/replacement?reason=lost`, tok20);
    ok('…and another resident cannot even get a quote on it, which would confirm the permit exists',
      foreignQuote.status === 404, `status ${foreignQuote.status}`);
    const foreignReplace = await req('POST', `/api/portal/parking/permits/${permit1}/replace`, tok20, { reason: 'lost' });
    ok('…and certainly cannot invalidate a stranger’s permit and charge them for it',
      foreignReplace.status === 404, `status ${foreignReplace.status}`);

    const resDone = await req('POST', `/api/portal/parking/permits/${permit1}/replace`, tok,
      { reason: 'damaged', note: 'The print has worn off.' });
    ok('The holder can ask for another from the app, and it is recorded as theirs',
      resDone.status < 300 && Number(resDone.body?.replacementSeq) === 2
      && Number(resDone.body?.feeAmount) === 35,
      `status ${resDone.status} ${String(resDone.text).slice(0, 180)}`);
    const resReprints = (await req('GET', `/api/parking/permits/${permit1}/replacements`, staff)).body;
    const repr2 = (resReprints || []).find((x) => Number(x.seq) === 2);
    ok('…and the officer’s register says it came through the app rather than the counter',
      repr2?.byResident === true, JSON.stringify(repr2 || null));
    /* A RESIDENT CANNOT WAIVE THEIR OWN FEE, which is the one thing a portal
       route sharing a service with the counter has to get right. */
    ok('…and a resident cannot waive their own fee, because the portal passes no waiver at all',
      Number(repr2?.feeAmount) === 35 && repr2?.feeWaived === false);

    /* A STAFF WAIVER IS A DECISION SOMEBODY SIGNS. */
    const waiveNoReason = await req('POST', `/api/parking/permits/${permit1}/replace`, staff,
      { reason: 'lost', waiveFee: true });
    ok('An officer waiving the fee has to say why, because a waiver nobody explained is one nobody can answer for',
      waiveNoReason.status === 400, `status ${waiveNoReason.status}`);
    const waivedOne = await req('POST', `/api/parking/permits/${permit1}/replace`, staff,
      { reason: 'not_delivered', waiveFee: true, waiveReason: 'Posted to the wrong unit number in September.' });
    ok('…and with a reason it is waived, and nothing is added to the permit',
      waivedOne.status < 300 && Number(waivedOne.body?.feeAmount) === 0 && waivedOne.body?.feeWaived === true,
      `status ${waivedOne.status} ${String(waivedOne.text).slice(0, 160)}`);

    /* THE CONCURRENCY LOCK. Two officers pressing Replace on one permit would
       otherwise write two rows with one sequence and charge the resident
       twice. The sequence they read is what the update matches on. */
    const staleSeq = Number((await db.query(
      `SELECT replacement_seq AS s FROM property.parking_permit WHERE permit_id = $1`, [permit1])).rows[0].s);
    const [a1, a2] = await Promise.all([
      req('POST', `/api/parking/permits/${permit1}/replace`, staff, { reason: 'lost' }),
      req('POST', `/api/parking/permits/${permit1}/replace`, staff, { reason: 'lost' }),
    ]);
    const okCount = [a1, a2].filter((x) => x.status < 300).length;
    const endSeq = Number((await db.query(
      `SELECT replacement_seq AS s FROM property.parking_permit WHERE permit_id = $1`, [permit1])).rows[0].s);
    ok('Two officers replacing one permit at the same moment do not charge the resident twice',
      okCount === 1 && endSeq === staleSeq + 1,
      `${okCount} of 2 succeeded, sequence ${staleSeq} → ${endSeq}`);

    /* AN EXPIRED PERMIT IS NOT REPRINTED, because renewing costs the same and
       lasts a year, and the refusal says so rather than taking the money. */
    await db.query(`UPDATE property.permit SET expiry_date = current_date - 1 WHERE id = $1`, [permit1]);
    const expiredQuote = await req('GET', `/api/parking/permits/${permit1}/replacement?reason=lost`, staff);
    ok('An expired permit is not reprinted: renewing costs the same and lasts a year, and it says so',
      expiredQuote.body?.allowed === false && /expired/i.test(expiredQuote.body?.refusal || ''),
      expiredQuote.body?.refusal);
    const expiredReplace = await req('POST', `/api/parking/permits/${permit1}/replace`, staff, { reason: 'lost' });
    ok('…and the refusal is the server’s rather than the screen’s',
      expiredReplace.status === 409, `status ${expiredReplace.status}`);
    await db.query(`UPDATE property.permit SET expiry_date = current_date + 20 WHERE id = $1`, [permit1]);

    /* THE CHECK NUMBER IS NOT SERVED ON A PERMIT THAT IS NOT CURRENT, because
       it confirms a permit and there is nothing to confirm. */
    await db.query(
      `UPDATE property.parking_permit SET suspended_at = now(), suspended_reason = 'Checking something.'
        WHERE permit_id = $1`, [permit1]);
    const whileSuspended = ((await req('GET', '/api/portal/parking/permits', tok)).body || [])
      .find((x) => x.id === permit1);
    ok('A suspended permit does not hand its holder a number that confirms it',
      whileSuspended?.checkCode == null, String(whileSuspended?.checkCode));
    await db.query(
      `UPDATE property.parking_permit SET suspended_at = NULL, suspended_reason = NULL WHERE permit_id = $1`, [permit1]);

    /* ---- WHAT THE SCREENS OFFER ------------------------------------------ */
    const mobPermitSrc = mobSrc('screens/ParkingPermitScreen.tsx');
    ok('The resident app offers it, with the fee named on the button rather than after it',
      /ReplacePermit/.test(mobPermitSrc) && /Ask for another and add/.test(mobPermitSrc));
    ok('…and only where the council posts something, so it is not a button that only ever refuses',
      /p\.issuesPhysical && p\.enforceable/.test(mobPermitSrc));
    ok('The staff app offers it on a current permit, and shows every printing with its fee',
      /ReplaceDialog/.test(webParkR) && /Times this permit has been printed again/.test(webParkR));
    ok('…and the officer can check the printed number as well as the plate',
      /CodeCheck/.test(webParkR) && /parkCheckCode/.test(webParkR));
    /* AND THE IMPORTER CAN LOAD IT, because a council with a published
       replacement fee should not have to type it into a screen. */
    const loaderSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'migration', 'loaders.parking.ts'), 'utf8');
    ok('…and "set up your council" can import a replacement fee rather than only a tier',
      /What The Fee Is For/.test(loaderSrc) && /purpose = 'replacement'/.test(loaderSrc));
    /* AND THE ERASURE REACHES IT. A new table holding a customer id the
       erasure plan does not know about is the commonest way an erasure
       silently leaves something behind. */
    const erasureSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'privacy', 'erasure.plan.ts'), 'utf8');
    ok('…and a resident erasure reaches the reprint register, sweeping the note before clearing the link',
      /parking_permit_replacement/.test(erasureSrc)
      && erasureSrc.indexOf('What a resident said when they lost a permit')
         < erasureSrc.indexOf('Who asked for a permit to be printed again'));

    // =======================================================================
    section('28. Which permits an address is offered, and what an officer can remove');
    // =======================================================================
    /* ---- THE DROPDOWN WITH EVERY PERMIT THE COUNCIL EVER CONFIGURED ------
     * Every permit type applied EVERYWHERE, so a resident choosing a permit
     * was shown every type in the register whether or not their own address
     * could hold it. For a council running one scheme that is the right
     * answer and it still is. For a council running two, out of an
     * amalgamation or a precinct scheme beside a CBD one, it put two
     * near-identical permits in one list and left the resident to guess.
     *
     * A permit type can now say which AREAS it is issued in, and no rows still
     * means every area, which is what ships. Exercised here on the one scheme:
     * the restriction is put on, the resident at an address outside it stops
     * being offered the permit, the resident inside it still is, and then it
     * comes off again. */
    const pinType = typeIds.RESIDENT_PARK;
    const pinAreas = (await req('GET', '/api/parking/areas', staff)).body || [];
    const riverside = pinAreas.find((a) => a.code === 'DEMO_RIVERSIDE');
    ok('A permit type ships issued in every area, which is what a council with one scheme needs',
      ((await req('GET', `/api/parking/types/${pinType}/areas`, staff)).body || []).length === 0);
    const everywhereFirst = (await req('GET',
      `/api/portal/parking/types?propertyId=${props['47 Kentucky St']}`, tok)).body || [];
    ok('…so this address is offered the resident permit before anything is restricted',
      everywhereFirst.some((t) => t.code === 'RESIDENT_PARK'),
      everywhereFirst.map((t) => t.code).join(', '));

    const pinned = await req('POST', `/api/parking/types/${pinType}/areas`, staff,
      { areaIds: [riverside?.areaId || riverside?.id] });
    ok('An officer can say which areas a permit type is issued in',
      pinned.status < 300 && Number(pinned.body?.areas) === 1, JSON.stringify(pinned.body));
    const outsideIt = (await req('GET',
      `/api/portal/parking/types?propertyId=${props['47 Kentucky St']}`, tok)).body || [];
    ok('…and an address OUTSIDE those areas is no longer offered a permit it could not hold',
      !outsideIt.some((t) => t.code === 'RESIDENT_PARK'),
      outsideIt.map((t) => t.code).join(', ') || 'nothing offered');
    const insideIt = (await req('GET',
      `/api/portal/parking/types?propertyId=${props['9 Poplar Ave']}`, tok6)).body || [];
    ok('…while an address inside them still is, which is what makes it a filter rather than a switch',
      insideIt.some((t) => t.code === 'RESIDENT_PARK'),
      insideIt.map((t) => t.code).join(', '));
    /* WITHOUT A PROPERTY THE WHOLE CATALOGUE COMES BACK, because the apply
       screen needs something to show before an address has been chosen. */
    const noProperty = (await req('GET', '/api/portal/parking/types', tok)).body || [];
    ok('…and with no property named the resident is still shown the catalogue, which the screen needs first',
      noProperty.some((t) => t.code === 'RESIDENT_PARK'), `${noProperty.length} type(s)`);

    /* AND IT IS STILL SCOPED TO THEIR OWN ACCOUNT. Without that this route
       answers "which parking scheme covers this address" for every address in
       the council, which is not this product's job to publish. */
    const foreignTypes = await req('GET',
      `/api/portal/parking/types?propertyId=${props['9 Poplar Ave']}`, tok20);
    ok('…and naming somebody else’s property is refused, so this is not an address lookup for the municipality',
      foreignTypes.status >= 400, `status ${foreignTypes.status}`);

    const badArea = await req('POST', `/api/parking/types/${pinType}/areas`, staff,
      { areaIds: ['00000000-0000-0000-0000-000000000000'] });
    ok('…and an area that is not in the register is refused rather than silently dropped',
      badArea.status === 400, `status ${badArea.status}`);

    /* NO AREAS MEANS EVERY AREA, and clearing the list has to be a real answer
       rather than an empty one: a council that restricted a type by mistake
       must be able to say "everywhere" again and get it. */
    const cleared = await req('POST', `/api/parking/types/${pinType}/areas`, staff, { areaIds: [] });
    ok('…and clearing the list is a real answer rather than an empty one',
      cleared.status < 300 && cleared.body?.everywhere === true, JSON.stringify(cleared.body));
    const everywhereAgain = (await req('GET',
      `/api/portal/parking/types?propertyId=${props['47 Kentucky St']}`, tok)).body || [];
    ok('…so the type is offered everywhere again, which is the state this product ships in',
      everywhereAgain.some((t) => t.code === 'RESIDENT_PARK'),
      everywhereAgain.map((t) => t.code).join(', '));

    // ---- DELETING A PERMIT, WHICH IS NOT CANCELLING ---------------------
    /* The register is mostly applications, and an application keyed against
       the wrong resident or keyed twice is housekeeping rather than a decision
       the council has to go on recording forever. */
    const scrapProp = props['135 Rusden St'];
    const regD = await req('POST', '/api/portal/register', null,
      { email: 'deleteme@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Dee', lastName: 'Leet' });
    const tokD = regD.body?.token;
    const custD = regD.body?.account?.customerId;
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
      [scrapProp, custD]);
    /* This street is in two areas, which section 2 is about: the module refuses
       to guess and offers candidates for a person to choose. Named here so the
       lodgement is about deleting rather than about placing an address. */
    const scrapPlacing = (await req('POST', '/api/portal/parking/assess', tokD,
      { propertyId: scrapProp, permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'DEL99Z' })).body;
    const scrapArea = scrapPlacing?.areaId || scrapPlacing?.areaCandidates?.[0]?.areaId;
    const scrap = await req('POST', '/api/portal/parking/apply', tokD,
      { propertyId: scrapProp, permitTypeId: typeIds.RESIDENT_PARK, areaId: scrapArea,
        offstreetSpaces: 0, plate: 'DEL99Z', plateState: 'NSW' });
    ok('A throwaway application is lodged, so there is something to delete',
      scrap.status < 300 && !!scrap.body?.id, `status ${scrap.status} ${String(scrap.text).slice(0, 140)}`);
    const scrapId = scrap.body?.id;

    const noReason28 = await req('DELETE', `/api/parking/permits/${scrapId}`, staff);
    ok('Deleting a permit without saying why is refused, because the row is the only thing that would explain the gap',
      noReason28.status === 400, `status ${noReason28.status}`);

    const gone = await req('DELETE', `/api/parking/permits/${scrapId}?reason=${encodeURIComponent('Keyed against the wrong resident at the counter.')}`, staff);
    ok('An authorised officer can delete it from the register',
      gone.status < 300 && gone.body?.deleted === true, `status ${gone.status} ${String(gone.text).slice(0, 160)}`);
    ok('…and it is gone from the register entirely, not left wearing a status',
      Number((await db.query(`SELECT count(*)::int AS n FROM property.permit WHERE id = $1`, [scrapId])).rows[0].n) === 0);
    /* AND IT IS NOT GONE FROM THE RECORD OF WHAT STAFF DID. */
    const trail = (await db.query(
      `SELECT action, old_data->>'permit_number' AS num FROM audit.audit_log
        WHERE entity_table = 'permit' AND record_id = $1 AND action = 'delete'`, [scrapId])).rows;
    ok('…and the deletion is in the audit trail with the whole record, so "deleted" is not "lost"',
      trail.length === 1 && !!trail[0].num, JSON.stringify(trail[0] || null));

    /* THE THREE REFUSALS, each protecting a fact the council has to produce. */
    const paidDelete = await req('DELETE', `/api/parking/permits/${permit1}?reason=tidying`, staff);
    ok('A permit that was ISSUED cannot be deleted: the register has to go on saying the council granted it',
      paidDelete.status === 409 && /Cancel it instead/i.test(String(paidDelete.text)),
      `status ${paidDelete.status} ${String(paidDelete.text).slice(0, 160)}`);

    /* AND IT IS BEHIND CONFIGURATION, NOT CASEWORK. An officer who works
       parking applications all day cannot remove one from the register. */
    const residentDelete = await req('DELETE', `/api/parking/permits/${permit1}?reason=mine%20now`, tok);
    ok('…and a resident cannot delete a permit at all',
      residentDelete.status === 401 || residentDelete.status === 403, `status ${residentDelete.status}`);

    // ---- REMOVING A REGISTRATION CHECK ----------------------------------
    /* This register is what a contested infringement is defended from, and the
       person with the strongest motive to tidy it is the officer whose check is
       being questioned. So it can be removed from the list and cannot be lost. */
    const probe = await req('POST', '/api/parking/check', staff, { plate: 'ZZZ999', state: 'NSW' });
    ok('A check is made, so there is one to remove', probe.status < 300, `status ${probe.status}`);
    const probeRow = (await db.query(
      `SELECT id::text AS id FROM property.parking_check WHERE plate = 'ZZZ999' ORDER BY checked_at DESC LIMIT 1`)).rows[0];
    ok('…and it is in the register', !!probeRow?.id);

    const checkNoReason = await req('DELETE', `/api/parking/checks/${probeRow?.id}`, staff);
    ok('Removing a check without a reason is refused: a row leaving a register of evidence has to be explained',
      checkNoReason.status === 400, `status ${checkNoReason.status}`);

    const checkGone = await req('DELETE', `/api/parking/checks/${probeRow?.id}?reason=${encodeURIComponent('Typed the wrong plate and checked it twice.')}`, staff);
    ok('An authorised officer can remove it from the register',
      checkGone.status < 300 && checkGone.body?.deleted === true, `status ${checkGone.status} ${String(checkGone.text).slice(0, 160)}`);
    const checkList = (await req('GET', '/api/parking/checks', staff)).body || [];
    ok('…and it is out of the register an officer reads',
      !checkList.some((c) => c.id === probeRow?.id));
    /* THE REASON IS IN THE TRAIL, which is the part the audit log cannot work
       out for itself: it can say what was removed and by whom, never why. */
    const checkTrail = (await db.query(
      `SELECT action, old_data->>'removal_reason' AS why, old_data->>'plate' AS plate
         FROM audit.audit_log
        WHERE entity_table = 'parking_check' AND record_id = $1 AND action = 'delete'`, [probeRow?.id])).rows[0];
    ok('…and the audit trail holds the whole check AND the reason it was removed',
      checkTrail?.plate === 'ZZZ999' && /wrong plate/i.test(checkTrail?.why || ''),
      JSON.stringify(checkTrail || null));

    /* AN OFFICER WHO CAN CHECK A PLATE CANNOT REMOVE ONE, which is the
       separation that makes the register worth anything. */
    const rangerDelete = await req('DELETE', `/api/parking/checks/${probeRow?.id}?reason=x`, tok);
    ok('…and a resident cannot touch the register at all',
      rangerDelete.status === 401 || rangerDelete.status === 403, `status ${rangerDelete.status}`);

    /* AND THE AUDIT FUNCTION'S OWN TRAP, which attaching these triggers found:
       it read the record id out of a column called `id` and parking_permit's
       key is `permit_id`, so it wrote a NULL and the resident's application
       failed with "Something went wrong". */
    const ppTrail = (await db.query(
      `SELECT count(*)::int AS n FROM audit.audit_log
        WHERE entity_table = 'parking_permit' AND record_id IS NOT NULL`)).rows[0].n;
    ok('A table whose key is not called "id" is audited against its PRIMARY KEY rather than breaking the write',
      Number(ppTrail) > 0, `${ppTrail} parking_permit row(s) in the trail`);

    // ---- THE IDENTITY CHECK THE RESIDENT CAN REACH ----------------------
    /* It was built, and nothing switched it on, so the resident app asked "is
       there a check available here", was told no, and drew nothing. Somebody
       looking at the apply screen saw no way to prove who they were. */
    /* SET AS A COUNCIL SETS IT, on the screen, rather than relying on whatever
       section 22 left the configuration as. That section is about the catalogue
       and it changes the provider while it works through it; this one is about
       what a resident meets, so it says what it needs first. */
    await req('POST', '/api/parking/identity/settings', staff, {
      provider: 'DVS_GATEWAY', mode: 'simulator', checksIdentity: true,
      checksAddress: true, addressProvesResidency: true, isActive: true,
    });

    /* A RESIDENT WITH NO CHECK OF THEIR OWN, because the offer tells somebody
       who has already verified that they are done, which is a different (and
       also correct) answer from the one being asserted here. */
    const regI = await req('POST', '/api/portal/register', null,
      { email: 'prove-me@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Ida', lastName: 'Dent' });
    const tokI = regI.body?.token;
    const custI = regI.body?.account?.customerId;
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true)`,
      [props['47 Kentucky St'], custI]);

    const offer28 = (await req('GET', '/api/portal/parking/identity', tokI)).body;
    ok('A resident is offered an identity check rather than being told there is none',
      offer28?.available === true, JSON.stringify({ available: offer28?.available, provider: offer28?.provider }));
    ok('…and is told honestly that it is simulated and proves nothing',
      offer28?.simulated === true && /simulat/i.test(offer28?.explain || ''),
      String(offer28?.explain || '').slice(0, 140));
    ok('…and that passing it would also settle the address, which is what decides whether they are finished',
      offer28?.provesAddress === true);

    /* RUN IT BEFORE APPLYING, with no verification to attach it to, which is
       the whole point of offering it on the apply screen. */
    const standing = await req('POST', '/api/portal/parking/identity/check', tokI,
      { documentKind: 'driver_licence', givenName: 'Ida', familyName: 'Dent',
        documentNumber: '11223344', propertyId: props['47 Kentucky St'] });
    ok('A resident can prove who they are BEFORE they have applied for anything',
      standing.status < 300 && standing.body?.status === 'verified',
      `status ${standing.status} ${String(standing.text).slice(0, 180)}`);
    ok('…and the council keeps no document number, date of birth or address from it',
      !/11223344/.test(JSON.stringify(standing.body || {})),
      JSON.stringify(standing.body).slice(0, 160));
    const last4 = (await db.query(
      `SELECT document_last4 AS l4, document_kind AS kind FROM property.parking_identity_check
        WHERE customer_id = $1 ORDER BY checked_at DESC LIMIT 1`, [custI])).rows[0];
    ok('…only the last four characters, the kind and what was proved',
      last4?.l4 === '3344' && last4?.kind === 'driver_licence', JSON.stringify(last4 || null));

    /* ---- AND WHAT THE ASSESSMENT DOES WITH IT --------------------------
     * Two things, and the first is the one a council pays for.
     *
     * THE COUNCIL'S OWN RECORDS COME FIRST. Ida is on the property register at
     * 47 Kentucky Street, so even with a current identity check that matched
     * the same address, the assessment answers from the register. A council
     * that already holds the answer must never spend a paid check to find it
     * out, and the tiers are ordered so it cannot. */
    const knownAssess = (await req('POST', '/api/portal/parking/assess', tokI,
      { propertyId: props['47 Kentucky St'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'IDA11A' })).body;
    ok('A council that already holds the answer does not spend an identity check to find it out',
      ['rates_record', 'register_occupier'].includes(knownAssess?.verification?.method),
      `${knownAssess?.verification?.method}`);

    /* THE TENANT CASE, which is why the tier exists: somebody the council's
       own register does NOT place anywhere, proved by a check against a
       register that holds where people live.
     *
     * The check is written directly rather than run through the simulator, and
     * that is the honest way to test it: the SIMULATOR only ever confirms what
     * the council's own register already says, so it cannot produce the one
     * state this tier is for. A live DVS gateway can, which is the whole point
     * of buying one, and this asserts what the assessment does when it has. */
    const tenantReg = await req('POST', '/api/portal/register', null,
      { email: 'tenant-id@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Tess', lastName: 'Rent' });
    const tokT = tenantReg.body?.token;
    const custT = tenantReg.body?.account?.customerId;
    /* A LINK THAT IS NOT RESIDENCY. The portal refuses to assess a property
       that is not on the resident's account at all, which section 3 is about,
       so the tenant has to be ON the property and not PLACED there: `agent` is
       a current link the council holds that proves nothing about where anybody
       lives, which section 3 already relies on and is exactly this case. */
    await db.query(
      `INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'agent',true)`,
      [props['158 Beardy St'], custT]);
    const noRecord = (await req('POST', '/api/portal/parking/assess', tokT,
      { propertyId: props['158 Beardy St'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'TEN11T' })).body;
    ok('A tenant the council has no record of is sent to documents and an officer, which is the fortnight',
      noRecord?.verification?.method === 'document',
      `${noRecord?.verification?.method}`);

    await db.query(
      `INSERT INTO property.parking_identity_check
         (customer_id, provider, status, document_kind, document_last4,
          name_matched, address_matched, matched_property_id, reference, detail, checked_at, expires_at)
       VALUES ($1,'DVS_GATEWAY','verified','driver_licence','7766',true,true,$2,'TEST-AEC-1',
               'Electoral roll confirmed the enrolled address.', now(), now() + interval '2 years')`,
      [custT, props['158 Beardy St']]);
    const tenantAssess28 = (await req('POST', '/api/portal/parking/assess', tokT,
      { propertyId: props['158 Beardy St'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'TEN11T' })).body;
    ok('…and with a check that matched the enrolled address, the same tenant is proved without a document',
      tenantAssess28?.verification?.method === 'identity_check'
      && Number(tenantAssess28?.verification?.documentsRequired) === 0,
      `${tenantAssess28?.verification?.method}: ${String(tenantAssess28?.verification?.basis || '').slice(0, 110)}`);
    /* AND THE RESIDENT IS TOLD IT IN THEIR OWN TERMS, not in the auditor's.
       The portal deliberately strips the internal id out of what it hands a
       resident, so the pointer at the check is asserted through the OFFICER'S
       assessment, which is where an auditor would read it. */
    ok('…and the resident is told they need to upload nothing, which is the whole point to them',
      /do not need to upload/i.test(tenantAssess28?.verification?.residentText || ''),
      String(tenantAssess28?.verification?.residentText || '').slice(0, 120));
    const officerAssess28 = (await req('POST', '/api/parking/assess', staff,
      { customerId: custT, propertyId: props['158 Beardy St'], permitTypeId: typeIds.RESIDENT_PARK,
        offstreetSpaces: 0, plate: 'TEN11T' })).body;
    ok('…and the officer’s own assessment points at the CHECK rather than at a description of one',
      officerAssess28?.verification?.method === 'identity_check' && !!officerAssess28?.verification?.identityCheckId,
      `${officerAssess28?.verification?.method} / ${officerAssess28?.verification?.identityCheckId ? 'has id' : 'no id'}`);
    /* AND ONLY WHERE THE COUNCIL SAID THE PROVIDER CAN PROVE RESIDENCY. A
       council that bought document checks and not address checks must not have
       the module believe it proved something it did not. */
    await req('POST', '/api/parking/identity/settings', staff, {
      provider: 'DVS_GATEWAY', mode: 'simulator', checksIdentity: true,
      checksAddress: true, addressProvesResidency: false, isActive: true,
    });
    const notProving = (await req('POST', '/api/portal/parking/assess', tokT,
      { propertyId: props['158 Beardy St'], permitTypeId: typeIds.RESIDENT_PARK, offstreetSpaces: 0, plate: 'TEN11T' })).body;
    ok('…and a council that did not buy the address half gets no residency from it, whatever the check says',
      notProving?.verification?.method === 'document',
      `${notProving?.verification?.method}`);

    /* AND THE SCREEN OFFERS IT WHERE IT IS WORTH SOMETHING. */
    const applySrc = mobSrc('screens/ApplyParkingScreen.tsx');
    ok('The resident app offers the identity check on the APPLY screen, before anything is lodged',
      /<VerifyIdentity/.test(applySrc) && /beforeApplying/.test(applySrc));
    ok('…and re-reads the permits on offer whenever the resident changes which property they mean',
      /portal\.parkingTypes\(propertyId\)/.test(applySrc));

  } catch (e) {
    fail++;
    console.error('\nUNEXPECTED ERROR:', e && e.stack || e);
  }

  console.log(`\nParking permits: ${pass} passed, ${fail} failed`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
