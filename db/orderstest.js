/* =============================================================================
 * LGERP — REGULATORY ORDERS AND NOTICES.
 *
 * What this suite is for, in one line each. Every one of them is a rule either
 * the Local Government Act 1993 (NSW) or Schedule 5 of the Environmental
 * Planning and Assessment Act 1979 (NSW) puts on a council, and every refusal
 * is a sentence an officer is shown:
 *
 *   1. AN ORDER CANNOT BE GIVEN FROM A CATALOGUE ROW NOBODY CONFIRMED, and a
 *      row cannot be confirmed without a provision on it. The provision is
 *      printed on the order and a wrong one has the order set aside, so this
 *      product refuses to assert what a council's power is.
 *   2. CORRECTING THE PROVISION CLEARS THE CONFIRMATION, because what was
 *      confirmed was the old citation.
 *   3. THE RECIPIENT IS TOLD FIRST. A notice of intention, the proposed terms,
 *      and a period to make representations. An order given without one where
 *      the Act required one is an order set aside with costs.
 *   4. THE PERIOD HAS A FLOOR THE COUNCIL SETS ITSELF, and a notice under it is
 *      refused: a period nobody could answer in is no opportunity at all.
 *   5. REPRESENTATIONS ARE CONSIDERED BEFORE THE DECISION, not after it, and
 *      the record has to show it in that order.
 *   6. THERE ARE THREE OUTCOMES, and the third is "no order". It is the one a
 *      council is asked about and the one a product usually cannot record.
 *   7. THE REASONS GO ON THE ORDER WHEN IT IS GIVEN. McCudden v Cowra Shire
 *      Council [2016] NSWLEC 14: an order lacking sufficient reasons is
 *      unlawful.
 *   8. A PERIOD IS EXTENDED, NEVER SHORTENED.
 *   9. AN INSPECTION THAT COULD NOT HAPPEN IS NOT NON-COMPLIANCE.
 *  10. THE COUNCIL DOES NOT GET ONTO THE LAND FROM HERE. s200 LG Act prevents
 *      entry to residential premises; Bobolas v Waverley Council [2012] NSWCA
 *      126 had the entry authorised by orders of the Land and Environment Court
 *      under s678(10). So work recorded against a property the register calls
 *      RESIDENTIAL, on the basis that it is not residential, is refused.
 *  11. KEEPING THE FILE, GIVING THE ORDER AND BILLING FOR THE WORK are three
 *      authorities, proved against a real role.
 *  12. THE COMPLAINANT IS NEVER SHOWN TO THE RECIPIENT. An order very often
 *      starts with a neighbour's report, and a recipient who can see which
 *      request produced it can work out who reported them.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_orderstest';
const PORT = 4245;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const KEYRING = path.join(os.tmpdir(), `lgerp-orders-keyring-${process.pid}.json`);

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n== ' + t + ' =='); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const says = (r, re) => re.test(JSON.stringify(r.body || {}));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 86400000;
/* A `date` column comes back from pg as a JS Date at local midnight, and
   String() on one of those reads "Tue Nov 17 2026 …". Compared with the
   "2026-11-17" the API answers with, that fails on a value which is correct, so
   every date this suite reads out of the database goes through here. Local
   components rather than toISOString(), which would move the day backwards on
   any machine running ahead of UTC. */
const ymd = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.slice(0, 10);
  const d = new Date(v);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const plus = (days) => ymd(Date.now() + days * DAY);

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP orders-and-notices self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING },
    stdio: process.env.LGERP_TEST_VERBOSE ? 'inherit' : 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  const PU = (p, b) => api('PUT', p, b, tok);
  const tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    /* A property the register puts in a RESIDENTIAL zone, and one it does not.
       The zone is what the s200 refusal is checked against: it is the closest
       thing this product holds to "are these premises residential", which is
       why the refusal names the zone rather than asserting the conclusion. */
    const prop = (await tdb.query(
      `SELECT p.id, p.formatted_address, lv.code AS zone
         FROM property.property p JOIN meta.lookup_value lv ON lv.id = p.classification_id
        WHERE p.formatted_address IS NOT NULL
          AND (lv.code ~ '^R[0-9]' OR lv.label ILIKE '%residential%') LIMIT 1`)).rows[0];
    const commercial = (await tdb.query(
      `SELECT p.id, p.formatted_address, lv.code AS zone FROM property.property p
         JOIN meta.lookup_value lv ON lv.id = p.classification_id
        WHERE NOT (lv.code ~ '^R[0-9]' OR lv.label ILIKE '%residential%') LIMIT 1`)).rows[0];
    const cust = (await tdb.query(`SELECT id, full_name FROM property.customer ORDER BY created_at LIMIT 1`)).rows[0];
    ok('There is a property in a residential zone, one that is not, and a customer to work against',
      !!prop && !!commercial && !!cust,
      `${prop ? prop.zone : 'no residential zone'} / ${commercial ? commercial.zone : 'no other zone'}`);

    // =======================================================================
    section('1. The catalogue, and the one tick that makes it usable');
    // =======================================================================
    const types = (await G('/api/orders/types?active=true')).body || [];
    ok('The catalogue ships with the order types a council works with', types.length >= 10, `${types.length} types`);
    ok('…and NOT ONE OF THEM IS CONFIRMED, because this product does not assert what a council’s power is',
      types.every((t) => !t.confirmedAt), `${types.filter((t) => t.confirmedAt).length} confirmed`);
    ok('…and most of them ship with no provision either, because a guess on a document is worse than a blank',
      types.filter((t) => !t.provision).length >= 5,
      `${types.filter((t) => t.provision).length} carry one, ${types.filter((t) => !t.provision).length} do not`);
    ok('…while the development control orders DO carry their Schedule and Part, which is on the public record in terms',
      types.filter((t) => t.act === 'epa_act').every((t) => /Sch 5/.test(String(t.provision || ''))),
      types.filter((t) => t.act === 'epa_act').map((t) => t.provision).join(', '));
    ok('Every type defaults to REQUIRING a notice of intention, which is the safe answer',
      types.every((t) => t.noticeRequired === true));

    const blank = types.find((t) => !t.provision);
    const confirmBlank = await P(`/api/orders/types/${blank.id}/confirm`, {});
    ok('A type with no provision on it CANNOT BE CONFIRMED, because there is nothing to confirm',
      confirmBlank.status >= 400 && says(confirmBlank, /no provision on it/i),
      String(confirmBlank.body?.message || '').slice(0, 110));

    /* Give the blank row a provision, the way a council would. */
    const putProv = await P('/api/orders/types', { id: blank.id, provision: 's124 order 21' });
    ok('A council enters the provision from the Act as in force', putProv.status < 300);
    const confirmed = await P(`/api/orders/types/${blank.id}/confirm`, {});
    ok('…and can then confirm the row, with the name of whoever ticked it kept against it',
      confirmed.status < 300 && !!confirmed.body?.confirmedBy, `confirmed by ${confirmed.body?.confirmedBy}`);
    const confRow = (await tdb.query(
      `SELECT confirmed_at, confirmed_by_name FROM property.order_type WHERE id=$1`, [blank.id])).rows[0];
    ok('…and the confirmation is on the row rather than in somebody’s memory',
      !!confRow.confirmed_at && !!confRow.confirmed_by_name, confRow.confirmed_by_name);

    /* RULE 2. */
    const changed = await P('/api/orders/types', { id: blank.id, provision: 's124 order 22' });
    ok('CORRECTING THE PROVISION CLEARS THE CONFIRMATION, because what was confirmed was the old citation',
      changed.status < 300 && changed.body?.confirmationCleared === true,
      String(changed.body?.note || '').slice(0, 110));
    ok('…and the row really is unconfirmed again, not merely reported as such',
      !(await tdb.query(`SELECT confirmed_at FROM property.order_type WHERE id=$1`, [blank.id])).rows[0].confirmed_at);
    await P('/api/orders/types', { id: blank.id, provision: 's124 order 21' });
    await P(`/api/orders/types/${blank.id}/confirm`, {});

    const exemptNoReason = await P('/api/orders/types', {
      name: 'Exempt with nothing said', act: 'lg_act', provision: 's1', noticeRequired: false,
    });
    ok('A type marked exempt from the notice of intention must say under WHAT',
      exemptNoReason.status >= 400 && says(exemptNoReason, /exempt from the notice/i),
      String(exemptNoReason.body?.message || '').slice(0, 100));

    // =======================================================================
    section('2. Opening a matter, and the snapshot that makes it defensible');
    // =======================================================================
    const noGrounds = await P('/api/orders', { orderTypeId: blank.id, recipientName: 'Somebody' });
    ok('A matter with no circumstances relied on is refused: they are what enlivens the power',
      noGrounds.status >= 400 && says(noGrounds, /circumstances relied on/i));
    const noName = await P('/api/orders', { orderTypeId: blank.id, grounds: 'because' });
    ok('…and a matter addressed to nobody is refused, because an order addressed to nobody is not an order',
      noName.status >= 400 && says(noName, /Name the person or body/i));

    const m = await P('/api/orders', {
      orderTypeId: blank.id, recipientName: cust.full_name, customerId: cust.id,
      recipientRole: 'owner', recipientAddress: prop.formatted_address,
      propertyId: prop.id, locationText: prop.formatted_address,
      grounds: 'Accumulated waste and standing water in the rear yard, inspected on two occasions.',
    });
    ok('A matter is opened as a PROPOSAL, numbered from the shared generator',
      m.status < 300 && /^ORD\d{6}$/.test(String(m.body?.orderNumber || '')), m.body?.orderNumber);
    const mid = m.body.id;
    const opened = (await G(`/api/orders/${mid}`)).body;
    ok('…at the proposal stage with no order given and nothing to comply with yet',
      opened.stage === 'intention' && !opened.givenAt && !opened.complyBy);
    ok('…and the Act, the provision and the "to do what" are SNAPSHOT off the catalogue onto the matter',
      opened.act === 'lg_act' && opened.provision === 's124 order 21',
      `${opened.act} ${opened.provision}`);
    /* THE SNAPSHOT IS THE POINT. A council correcting a citation next year must
       not thereby change what a document served last year said. */
    await P('/api/orders/types', { id: blank.id, provision: 's124 order 21A' });
    const after = (await G(`/api/orders/${mid}`)).body;
    ok('…and correcting the catalogue afterwards does NOT rewrite the matter, because the document said what it said',
      after.provision === 's124 order 21', after.provision);
    await P('/api/orders/types', { id: blank.id, provision: 's124 order 21' });
    await P(`/api/orders/types/${blank.id}/confirm`, {});

    // =======================================================================
    section('3. The notice of intention, and the floor under its period');
    // =======================================================================
    const noTerms = await P(`/api/orders/${mid}/intention`, {});
    ok('A notice that does not say what is coming is refused: it is one the person cannot answer',
      noTerms.status >= 400 && says(noTerms, /terms of the order the council proposes/i));

    const floor = (await G('/api/orders/settings')).body;
    ok('The council’s own floor under the period for representations ships set',
      Number(floor.representationFloorDays) > 0, `${floor.representationFloorDays} days`);
    const tooShort = await P(`/api/orders/${mid}/intention`, {
      proposedTerms: 'Remove the waste.', representationDays: 2,
    });
    ok('A period shorter than the council’s own floor is REFUSED, because nobody could answer in it',
      tooShort.status >= 400 && says(tooShort, /shortest period/i),
      String(tooShort.body?.message || '').slice(0, 110));

    const served = await P(`/api/orders/${mid}/intention`, {
      proposedTerms: 'Remove all waste from the rear yard and drain all standing water.',
      proposedComplyBy: plus(40), representationDays: 14,
      servedOnName: cust.full_name, servedOnRole: 'owner',
      serviceAddress: prop.formatted_address, servedDate: ymd(Date.now()), method: 'post',
    });
    ok('The notice of intention is served and opens a period for representations',
      served.status < 300 && ymd(served.body?.representationsCloseOn) === plus(14),
      `closes ${ymd(served.body?.representationsCloseOn)}`);
    const svcRows = (await tdb.query(
      `SELECT what, served_on_name, method FROM property.order_service WHERE order_id=$1`, [mid])).rows;
    ok('…and the service of the notice is recorded as its own act, because the period runs from service',
      svcRows.length === 1 && svcRows[0].what === 'intention' && svcRows[0].method === 'post');

    const twice = await P(`/api/orders/${mid}/intention`, { proposedTerms: 'Something else.' });
    ok('A second notice of intention is refused rather than silently restarting a period the person is inside',
      twice.status >= 400 && says(twice, /already served/i),
      String(twice.body?.message || '').slice(0, 110));

    const shrink = await P(`/api/orders/${mid}/extend-representations`, { closeOn: plus(3) });
    ok('The period for representations can be made longer and not shorter',
      shrink.status >= 400 && says(shrink, /longer and not shorter/i));
    const longer = await P(`/api/orders/${mid}/extend-representations`, { closeOn: plus(21), reason: 'The owner is away.' });
    ok('…and extending it outwards is allowed, which is the council’s own decision',
      longer.status < 300 && ymd(longer.body?.representationsCloseOn) === plus(21));

    // =======================================================================
    section('4. Giving the order inside the period is refused');
    // =======================================================================
    const early = await P(`/api/orders/${mid}/give`, {
      terms: 'Remove the waste.', reasons: 'Because the yard is a health risk.',
    });
    ok('GIVING THE ORDER WHILE THE PERIOD IS STILL OPEN IS REFUSED, because telling somebody they may respond and then overtaking them is worse than never telling them',
      early.status >= 400 && says(early, /still open until/i),
      String(early.body?.message || '').slice(0, 130));

    const noReasons = await P(`/api/orders/${mid}/give`, { terms: 'Remove the waste.' });
    ok('…and an order with no reasons is refused whatever else is right: the Court has held one to be unlawful',
      noReasons.status >= 400 && says(noReasons, /carry its reasons/i),
      String(noReasons.body?.message || '').slice(0, 110));

    // =======================================================================
    section('5. Representations, and the order they have to be dealt with in');
    // =======================================================================
    const emptyRep = await P(`/api/orders/${mid}/representations`, { madeByName: 'The owner' });
    ok('A representation with no content recorded is refused: it is a note saying somebody rang',
      emptyRep.status >= 400 && says(emptyRep, /Record what they said/i));
    const rep = await P(`/api/orders/${mid}/representations`, {
      madeByName: cust.full_name, channel: 'telephone',
      detail: 'The owner says the skip is booked for next week and asks for a month rather than a fortnight.',
    });
    ok('A representation is recorded, in the words the person used', rep.status < 300 && rep.body?.isLate === false);

    /* Close the period the way time would: the service goes back as well as the
       closing date, because a period that closed before the notice was served
       never existed and the database says so. */
    await tdb.query(
      `UPDATE property.regulatory_order
          SET intention_served_at = now() - interval '30 days', representations_close_on = current_date - 1
        WHERE id=$1`, [mid]);
    const giveUnconsidered = await P(`/api/orders/${mid}/give`, {
      terms: 'Remove the waste.', reasons: 'Because the yard is a health risk and the owner has had two chances.',
    });
    ok('THE ORDER CANNOT BE GIVEN WHILE SOMETHING THE PERSON SAID IS UNCONSIDERED, and the record has to show it in that order',
      giveUnconsidered.status >= 400 && says(giveUnconsidered, /not been considered/i),
      String(giveUnconsidered.body?.message || '').slice(0, 120));
    const decideFirst = await P(`/api/orders/${mid}/decide`, { outcome: 'as_proposed' });
    ok('…and so can the DECISION on them, for the same reason: deciding first and reading afterwards is not considering',
      decideFirst.status >= 400 && says(decideFirst, /not been considered/i));

    const considerEmpty = await P(`/api/orders/representations/${rep.body.id}/consider`, {});
    ok('"Considered" with nothing beside it is refused, because it cannot answer the one question an appeal asks',
      considerEmpty.status >= 400 && says(considerEmpty, /what was made of it/i));
    const considered = await P(`/api/orders/representations/${rep.body.id}/consider`, {
      note: 'Considered. The request is reasonable and the period for compliance is set at 35 days rather than 28.',
    });
    ok('A representation is recorded as considered, with what was made of it and who read it',
      considered.status < 300
      && !!(await tdb.query(`SELECT considered_by_name FROM property.order_representation WHERE id=$1`,
        [rep.body.id])).rows[0].considered_by_name);

    const giveNoDecision = await P(`/api/orders/${mid}/give`, {
      terms: 'Remove the waste.', reasons: 'Because the yard is a health risk.',
    });
    ok('…and the order still cannot be given until the DECISION on the representations is recorded',
      giveNoDecision.status >= 400 && says(giveNoDecision, /decision on them has not been recorded/i),
      String(giveNoDecision.body?.message || '').slice(0, 110));

    const modNoDetail = await P(`/api/orders/${mid}/decide`, { outcome: 'modified' });
    ok('A decision to give the order in MODIFIED terms has to say what changed',
      modNoDetail.status >= 400 && says(modNoDetail, /Say what changed/i));
    const decided = await P(`/api/orders/${mid}/decide`, {
      outcome: 'modified',
      modificationDetail: 'The period for compliance is 35 days rather than 28, because the skip is booked.',
    });
    ok('…and the decision is recorded as one of the three the Act contemplates',
      decided.status < 300 && decided.body?.outcome === 'modified');

    // =======================================================================
    section('6. Giving the order, and what goes on it');
    // =======================================================================
    const given = await P(`/api/orders/${mid}/give`, {
      terms: 'Remove all waste from the rear yard and drain all standing water.',
      reasons: 'The yard has been inspected twice and is breeding mosquitoes within metres of two dwellings. '
        + 'The owner’s representations were considered and the period was extended from 28 days to 35 to let the '
        + 'booked skip arrive, which the council is satisfied is reasonable.',
      complyDays: 35,
    });
    ok('The order is given, with a date to comply by', given.status < 300 && ymd(given.body?.complyBy) === plus(35),
      `comply by ${ymd(given.body?.complyBy)}`);
    const live = (await G(`/api/orders/${mid}`)).body;
    ok('…and it reads as given, with its compliance not yet inspected rather than assumed',
      live.stage === 'given' && live.compliance === 'pending');
    ok('…and the reasons are ON the order rather than in a note beside it',
      /breeding mosquitoes/.test(String(live.reasons || '')));
    const giveTwice = await P(`/api/orders/${mid}/give`, { terms: 'x', reasons: 'y' });
    ok('An order cannot be given twice', giveTwice.status >= 400 && says(giveTwice, /already been given/i));

    const repAfter = await P(`/api/orders/${mid}/representations`, { madeByName: 'The owner', detail: 'Changed my mind.' });
    ok('A representation after the order has been given is refused, and the refusal says what the person has instead',
      repAfter.status >= 400 && says(repAfter, /appeal to the Land and Environment Court/i),
      String(repAfter.body?.message || '').slice(0, 120));

    // =======================================================================
    section('7. The exemption, and the emergency, which are the two ways past the notice');
    // =======================================================================
    /* A type the council has marked exempt, with the exemption named. */
    const exemptType = await P('/api/orders/types', {
      name: 'Waste on residential premises (exempt, test)', act: 'lg_act', provision: 's124 order 22A',
      noticeRequired: false,
      noticeExemption: 'The order for waste on residential premises carries its own exemption from the notice of intention requirement.',
      requiresWhat: 'To remove or dispose of waste that is on residential premises.',
    });
    await P(`/api/orders/types/${exemptType.body.id}/confirm`, {});
    const exemptMatter = await P('/api/orders', {
      orderTypeId: exemptType.body.id, recipientName: 'The occupier', propertyId: prop.id,
      grounds: 'A metre of household waste at the side of the dwelling, attracting vermin.',
    });
    const exemptGiven = await P(`/api/orders/${exemptMatter.body.id}/give`, {
      terms: 'Remove all waste from the side of the dwelling.',
      reasons: 'The waste is a health risk to the occupants and the adjoining dwellings, and the council is not '
        + 'satisfied it will be removed without an order.',
    });
    ok('An order of a kind the council has marked EXEMPT can be given with no notice of intention at all',
      exemptGiven.status < 300, `status ${exemptGiven.status}`);

    /* The emergency path, on a type that DOES require a notice. */
    const stopWork = (await G('/api/orders/types?active=true')).body.find((t) => t.code === 'DCO_STOP_WORK');
    await P('/api/orders/types', { id: stopWork.id, provision: 'Sch 5 Part 1' });
    await P(`/api/orders/types/${stopWork.id}/confirm`, {});
    const urgent = await P('/api/orders', {
      orderTypeId: stopWork.id, recipientName: 'The builder', recipientRole: 'builder',
      propertyId: commercial ? commercial.id : prop.id,
      grounds: 'Excavation within 900mm of the boundary with no shoring, undermining the neighbouring dwelling.',
    });
    const noGroundsEmergency = await P(`/api/orders/${urgent.body.id}/give`, {
      terms: 'Stop work immediately.', reasons: 'The excavation is undermining the adjoining dwelling.',
      isEmergency: true,
    });
    ok('THE EMERGENCY PATH DEMANDS THE GROUNDS IN WRITING, because they are the whole answer to why nobody was told',
      noGroundsEmergency.status >= 400 && says(noGroundsEmergency, /grounds in writing/i),
      String(noGroundsEmergency.body?.message || '').slice(0, 110));
    const noNotice = await P(`/api/orders/${urgent.body.id}/give`, {
      terms: 'Stop work immediately.', reasons: 'The excavation is undermining the adjoining dwelling.',
    });
    ok('…and without the emergency, an order of a kind that needs a notice is refused for not having one',
      noNotice.status >= 400 && says(noNotice, /No notice of intention has been served/i),
      String(noNotice.body?.message || '').slice(0, 120));
    const emergency = await P(`/api/orders/${urgent.body.id}/give`, {
      terms: 'Stop work immediately.',
      reasons: 'The excavation is undermining the adjoining dwelling and the council is not satisfied the work can '
        + 'continue safely.',
      complyDays: 1, isEmergency: true,
      emergencyGrounds: 'The adjoining dwelling is occupied and the excavation face is moving. Waiting a fortnight '
        + 'for representations would mean the thing being stopped had already happened.',
    });
    ok('…and with the grounds stated, the order is given on the emergency path',
      emergency.status < 300 && emergency.body?.isEmergency === true);
    const emEvents = (await G(`/api/orders/${urgent.body.id}`)).body?.events || [];
    ok('…and the history says in so many words that it was given without a notice, and on what grounds',
      emEvents.some((e) => /without a notice of intention/i.test(e.detail || '')));

    // =======================================================================
    section('8. The compliance period moves outwards only');
    // =======================================================================
    const back = await P(`/api/orders/${mid}/extend`, { extendedTo: plus(5), reason: 'Tidying up.' });
    ok('The period for compliance cannot be shortened: taking back time already given is a fresh order',
      back.status >= 400 && says(back, /extended and never shortened/i),
      String(back.body?.message || '').slice(0, 120));
    const noWhy = await P(`/api/orders/${mid}/extend`, { extendedTo: plus(60) });
    ok('…and an extension with no reason is refused, because it is a decision the council is asked about',
      noWhy.status >= 400 && says(noWhy, /why the period is being extended/i));
    const ext = await P(`/api/orders/${mid}/extend`, {
      extendedTo: plus(60), reason: 'The owner has produced the skip booking for the following week.',
    });
    ok('…and an extension outwards is recorded, with the original date kept so the council can show what it first required',
      ext.status < 300 && ymd(ext.body?.extendedTo) === plus(60));
    const extRow = (await tdb.query(
      `SELECT comply_by, extended_to FROM property.regulatory_order WHERE id=$1`, [mid])).rows[0];
    ok('…which is two dates on the row rather than one overwritten one',
      ymd(extRow.comply_by) === plus(35) && ymd(extRow.extended_to) === plus(60),
      `${ymd(extRow.comply_by)} then ${ymd(extRow.extended_to)}`);

    // =======================================================================
    section('9. The inspection, and the finding that is not non-compliance');
    // =======================================================================
    const vagueFinding = await P(`/api/orders/${mid}/inspections`, { found: 'not_complied' });
    ok('A finding short of full compliance with nothing said about what was found is refused',
      vagueFinding.status >= 400 && says(vagueFinding, /Say what was found/i));
    const partly = await P(`/api/orders/${mid}/inspections`, {
      found: 'part_complied', detail: 'The waste has gone. The standing water at the rear of the shed has not been drained.',
      nextInspectionOn: plus(14),
    });
    ok('An inspection records what was found, and the order’s own state follows it',
      partly.status < 300 && partly.body?.compliance === 'part_complied');
    const couldNot = await P(`/api/orders/${mid}/inspections`, {
      found: 'could_not_inspect', detail: 'Two dogs in the yard; could not get to the rear of the property.',
    });
    ok('AN INSPECTION THAT COULD NOT HAPPEN LEAVES THE ORDER UNCHANGED, because nothing was found',
      couldNot.status < 300 && couldNot.body?.compliance === 'unchanged');
    const stillPart = (await G(`/api/orders/${mid}`)).body;
    ok('…so an officer who could not get to the back yard has not created a record of non-compliance',
      stillPart.compliance === 'part_complied', stillPart.compliance);

    // =======================================================================
    section('10. The work the council did, and the land it had to get onto');
    // =======================================================================
    const complied = await P(`/api/orders/${exemptMatter.body.id}/inspections`, {
      found: 'complied', detail: 'All waste removed.',
    });
    ok('An order found complied with reads as complied with, with the date', complied.status < 300);
    const workOnDone = await P(`/api/orders/${exemptMatter.body.id}/work`, {
      description: 'Cleared the yard.', cost: 500, entryBasis: 'consent', consentFromName: 'The occupier',
    });
    ok('Work on an order already complied with is refused: there was nothing left for the council to do',
      workOnDone.status >= 400 && says(workOnDone, /recorded as complied with/i));

    const noBasis = await P(`/api/orders/${mid}/work`, { description: 'Drained the yard.', cost: 1850 });
    ok('Work with no basis for getting onto the land is refused',
      noBasis.status >= 400 && says(noBasis, /how the council got onto the land/i));
    const noCourtRef = await P(`/api/orders/${mid}/work`, {
      description: 'Drained the yard.', cost: 1850, entryBasis: 'court_order',
    });
    ok('…and a court order with no reference is refused, because LGERP cannot know one exists',
      noCourtRef.status >= 400 && says(noCourtRef, /reference of the court order/i),
      String(noCourtRef.body?.message || '').slice(0, 110));
    /* THE ONE ANSWER THE COUNCIL'S OWN DATA CONTRADICTS. */
    const lie = await P(`/api/orders/${mid}/work`, {
      description: 'Drained the yard.', cost: 1850, entryBasis: 'not_residential',
    });
    ok('WORK AT A PROPERTY THE REGISTER ZONES RESIDENTIAL CANNOT BE RECORDED AS "not residential", which is the one answer the council’s own data contradicts',
      lie.status >= 400 && says(lie, /in zone|section 200/i),
      String(lie.body?.message || '').slice(0, 150));
    ok('…and the refusal names section 200 and offers the two bases that ARE lawful',
      says(lie, /consent/i) && says(lie, /Land and Environment Court/i));
    const work = await P(`/api/orders/${mid}/work`, {
      description: 'Pumped out and backfilled the depression at the rear of the shed.',
      cost: 1850, carriedOutBy: 'Armidale Earthworks Pty Ltd',
      entryBasis: 'court_order', courtOrderReference: '2026/00123456', courtOrderDate: ymd(Date.now() - 2 * DAY),
    });
    ok('…while work under an order of the Court, with its reference, is recorded', work.status < 300);
    const workEvents = (await G(`/api/orders/${mid}`)).body?.events || [];
    ok('…and the history says which basis the council had, because that is the whole question about this row',
      workEvents.some((e) => /under order of the Land and Environment Court 2026\/00123456/.test(e.detail || '')));

    const charged = await P(`/api/orders/work/${work.body.id}/charge`, {});
    ok('The cost is raised as a charge in the ordinary ledger, so it is receipted and chased like every other debt',
      charged.status < 300 && Number(charged.body?.amount) === 1850, `${charged.body?.chargeNumber} $${charged.body?.amount}`);
    const twiceCharged = await P(`/api/orders/work/${work.body.id}/charge`, {});
    ok('…and raising it twice is refused, because that is billing one person twice for one lot of work',
      twiceCharged.status >= 400 && says(twiceCharged, /already been charged/i),
      String(twiceCharged.body?.message || '').slice(0, 110));
    const chargeRow = (await tdb.query(
      `SELECT fc.module_code, fc.balance, f.fee_code
         FROM property.order_work w JOIN property.fee_charge fc ON fc.id = w.fee_charge_id
         JOIN property.fee f ON f.id = fc.fee_id WHERE w.id=$1`, [work.body.id])).rows[0];
    ok('…and it lands against the orders module and the recovery fee, at the amount the work actually cost',
      chargeRow.module_code === 'orders' && chargeRow.fee_code === 'ORD_WORK_RECOVERY'
      && Number(chargeRow.balance) === 1850,
      `${chargeRow.fee_code} $${chargeRow.balance}`);

    /* A recipient who is on no customer record cannot be billed, and the
       refusal says so rather than raising a debt against nobody. */
    const nameless = await P('/api/orders', {
      orderTypeId: exemptType.body.id, recipientName: 'The occupier, not on the register',
      propertyId: prop.id, grounds: 'Waste at the side of the dwelling.',
    });
    await P(`/api/orders/${nameless.body.id}/give`, {
      terms: 'Remove the waste.', reasons: 'It is a health risk and the council is not satisfied it will go otherwise.',
    });
    const namelessWork = await P(`/api/orders/${nameless.body.id}/work`, {
      description: 'Cleared the yard.', cost: 400, entryBasis: 'consent', consentFromName: 'The occupier',
    });
    const namelessCharge = await P(`/api/orders/work/${namelessWork.body.id}/charge`, {});
    ok('A recovery cannot be raised against a recipient who is on no customer record, because a debt with nobody on it cannot be sent',
      namelessCharge.status >= 400 && says(namelessCharge, /not linked to a record on the customer register/i),
      String(namelessCharge.body?.message || '').slice(0, 120));

    // =======================================================================
    section('11. Withdrawal, revocation and the appeal are three different acts');
    // =======================================================================
    const revokeProposal = await P('/api/orders', {
      orderTypeId: blank.id, recipientName: 'Another owner', propertyId: prop.id,
      grounds: 'Reported overgrown land.',
    });
    const revokeTooEarly = await P(`/api/orders/${revokeProposal.body.id}/revoke`, { reason: 'Nothing wrong after all.' });
    ok('A matter that has not reached an order is WITHDRAWN rather than revoked, and the refusal says which is which',
      revokeTooEarly.status >= 400 && says(revokeTooEarly, /withdraw the notice of intention instead/i),
      String(revokeTooEarly.body?.message || '').slice(0, 110));
    const withdrawn = await P(`/api/orders/${revokeProposal.body.id}/withdraw`, {
      reason: 'An inspection found the land had already been cleared.',
    });
    ok('…and the notice is withdrawn with the reason on the record, rather than the matter being deleted',
      withdrawn.status < 300
      && (await tdb.query(`SELECT stage, withdrawal_reason FROM property.regulatory_order WHERE id=$1`,
        [revokeProposal.body.id])).rows[0].stage === 'withdrawn');
    const withdrawGiven = await P(`/api/orders/${mid}/withdraw`, { reason: 'x' });
    ok('An order that HAS been given is revoked rather than withdrawn, and that refusal says which is which too',
      withdrawGiven.status >= 400 && says(withdrawGiven, /revoked rather than withdrawn/i));

    const appealEarly = await P(`/api/orders/${revokeProposal.body.id}/appeal`, {});
    ok('There is nothing to appeal against until the order is given, and the refusal says what the person has instead',
      appealEarly.status >= 400 && says(appealEarly, /right to make representations/i));
    const badOutcome = await P(`/api/orders/${urgent.body.id}/appeal`, { outcome: 'thrown out' });
    ok('An appeal outcome that is not one of the four the Court can reach is refused',
      badOutcome.status >= 400 && says(badOutcome, /upheld, set aside, varied or withdrawn/i));
    const lodged = await P(`/api/orders/${urgent.body.id}/appeal`, { lodgedAt: ymd(Date.now()) });
    ok('An appeal to the Land and Environment Court is recorded against the order', lodged.status < 300);
    const setAside = await P(`/api/orders/${urgent.body.id}/appeal`, {
      outcome: 'set_aside', detail: 'The Court was not satisfied the reasons supported the order.',
    });
    ok('…and an order SET ASIDE stops being an order, which is the whole point of the appeal',
      setAside.status < 300 && setAside.body?.stage === 'set_aside');
    const stillThere = (await tdb.query(
      `SELECT stage, terms FROM property.regulatory_order WHERE id=$1`, [urgent.body.id])).rows[0];
    ok('…while the row stays in the register at its new stage, because the council has to show it gave one and lost',
      stillThere.stage === 'set_aside' && !!stillThere.terms);

    // =======================================================================
    section('12. Each document is served, on everybody who has to get it');
    // =======================================================================
    /* ONE MATTER PRODUCES SEVERAL DOCUMENTS and the owner and the occupier of
       one lot are two parties, which is the whole reason service is a table
       rather than four columns on the order. */
    const proposalOnly = await P('/api/orders', {
      orderTypeId: blank.id, recipientName: 'A fifth owner', propertyId: prop.id,
      grounds: 'Reported long grass.',
    });
    const earlyOrderService = await P(`/api/orders/${proposalOnly.body.id}/service`, {
      what: 'order', servedOnName: 'A fifth owner',
    });
    ok('The service of an ORDER cannot be recorded before the order has been given',
      earlyOrderService.status >= 400 && says(earlyOrderService, /has not been given/i),
      String(earlyOrderService.body?.message || '').slice(0, 110));
    const noRevocation = await P(`/api/orders/${mid}/service`, {
      what: 'revocation', servedOnName: cust.full_name,
    });
    ok('…and the service of a revocation cannot be recorded on an order that has not been revoked',
      noRevocation.status >= 400 && says(noRevocation, /has not been revoked/i));
    const badMethod = await P(`/api/orders/${mid}/service`, {
      what: 'order', servedOnName: cust.full_name, method: 'carrier pigeon',
    });
    ok('…and how it was served is checked, because the method decides what has to be proved',
      badMethod.status >= 400 && says(badMethod, /personal, by post, by affixing/i));
    const servedOwner = await P(`/api/orders/${mid}/service`, {
      what: 'order', servedOnName: cust.full_name, servedOnRole: 'owner',
      serviceAddress: prop.formatted_address, servedDate: ymd(Date.now()), method: 'personal',
    });
    const servedOccupier = await P(`/api/orders/${mid}/service`, {
      what: 'order', servedOnName: 'The occupier', servedOnRole: 'occupier',
      serviceAddress: prop.formatted_address, servedDate: ymd(Date.now()), method: 'affixed',
    });
    ok('The order is served on the owner AND on the occupier, which is two records of one document',
      servedOwner.status < 300 && servedOccupier.status < 300);
    const allService = (await G(`/api/orders/${mid}`)).body?.service || [];
    ok('…and the matter now shows the notice of intention and the order as separate acts of service',
      allService.filter((x) => x.what === 'intention').length === 1
      && allService.filter((x) => x.what === 'order').length === 2,
      allService.map((x) => `${x.what}:${x.servedOnRole || '?'}`).join(', '));
    const extService = await P(`/api/orders/${mid}/service`, {
      what: 'extension', servedOnName: cust.full_name, servedDate: ymd(Date.now()), method: 'post',
    });
    ok('…and the extension is served too, because a date somebody was never told about is not a date',
      extService.status < 300);

    const removed = await api('DELETE', `/api/orders/service/${servedOccupier.body.id}`, null, tok);
    ok('A service record entered in error is removed, and the removal is on the history rather than silent',
      removed.status < 300
      && ((await G(`/api/orders/${mid}`)).body?.events || []).some((e) => /entered in error/i.test(e.detail || '')));
    ok('…and it really is gone from the service records',
      ((await G(`/api/orders/${mid}`)).body?.service || []).filter((x) => x.what === 'order').length === 1);

    /* THE PROPERTY FILE'S OWN PANEL. Whether land is subject to an outstanding
       notice or order is the question a council is asked by a purchaser, and it
       is asked of the ADDRESS rather than of the register. */
    const atAddress = (await G(`/api/orders/for-property/${prop.id}`)).body || [];
    ok('Every order against one address loads for that address, which is what a certificate about the land is answered from',
      Array.isArray(atAddress) && atAddress.length >= 2 && atAddress.every((x) => !!x.orderNumber),
      `${atAddress.length} at ${prop.formatted_address}`);
    ok('…and each one carries its stage and the date it has to be complied with, which is what the answer turns on',
      atAddress.every((x) => !!x.stage) && atAddress.some((x) => !!x.complyBy));

    // =======================================================================
    section('13. The penalty notice that followed, recorded and not issued here');
    // =======================================================================
    const offence = (await tdb.query(
      `SELECT id FROM property.offence WHERE is_active ORDER BY seq LIMIT 1`)).rows[0];
    const notice = (await tdb.query(
      `INSERT INTO property.infringement
         (notice_number, offence_id, status, offence_at, location_text, recipient_name, amount, issued_at)
       VALUES (meta.next_sequence_value('INFRINGEMENT_NUMBER'),$1,'issued', now(), 'Somewhere', 'The owner', 500, now())
       RETURNING id, notice_number`, [offence.id])).rows[0];
    const unknown = await P(`/api/orders/${mid}/penalty-notice`, { noticeNumber: 'PN9999999' });
    ok('A penalty notice that is not in the register cannot be linked, and the refusal says where to issue one',
      unknown.status >= 400 && says(unknown, /Issue it in Penalty Notices first/i),
      String(unknown.body?.message || '').slice(0, 120));
    const linked = await P(`/api/orders/${mid}/penalty-notice`, { noticeNumber: notice.notice_number });
    ok('The notice that followed a failure to comply is recorded against the order by its own number',
      linked.status < 300 && linked.body?.noticeNumber === notice.notice_number);
    const linkTwice = await P(`/api/orders/${mid}/penalty-notice`, { noticeNumber: notice.notice_number });
    ok('…and one failure to comply is one notice: a second is refused',
      linkTwice.status >= 400 && says(linkTwice, /already recorded against this order/i));
    const noticeEvents = (await G(`/api/orders/${mid}`)).body?.events || [];
    ok('…and the history says LGERP transmits nothing to Revenue NSW, where somebody would otherwise assume it did',
      noticeEvents.some((e) => /does not transmit anything to Revenue NSW/i.test(e.detail || '')));

    // =======================================================================
    section('14. Keeping the file, giving the order and billing are three authorities');
    // =======================================================================
    /* An inspector writes up what they found all day. They do not thereby
       compel anybody, and they do not bill anybody. Proved against a real role
       rather than read off a screen. */
    const role = (await tdb.query(
      `INSERT INTO platform.app_role (code, name, description, permissions)
       VALUES ('test_order_inspector','Inspector (test)','Keeps the file and nothing else.',
               ARRAY['orders.view','orders.edit'])
       ON CONFLICT (code) DO UPDATE SET permissions = EXCLUDED.permissions
       RETURNING id`)).rows[0];
    await P('/api/users', { username: 'inspectorperson', displayName: 'Inspector', password: 'Thistle-Harbour-77', roleId: role.id });
    const firstTok = (await api('POST', '/api/auth/login', { username: 'inspectorperson', password: 'Thistle-Harbour-77' })).body?.token;
    await api('POST', '/api/auth/change-password', { oldPassword: 'Thistle-Harbour-77', newPassword: 'Quarry-Lantern-41' }, firstTok);
    const itok = (await api('POST', '/api/auth/login', { username: 'inspectorperson', password: 'Quarry-Lantern-41' })).body?.token;

    const theirMatter = await api('POST', '/api/orders', {
      orderTypeId: blank.id, recipientName: 'A third owner', propertyId: prop.id,
      grounds: 'Reported standing water.',
    }, itok);
    /* THE POSITIVE ASSERTION IS WHY THIS SECTION IS TRUSTWORTHY. Without it, a
       role created with no permissions at all would make every refusal below
       pass for the wrong reason. */
    ok('An inspector can open a matter and write up what they found, which is the job',
      theirMatter.status < 300, `status ${theirMatter.status}`);
    const theirNotice = await api('POST', `/api/orders/${theirMatter.body.id}/intention`,
      { proposedTerms: 'Drain the land.', servedOnName: 'A third owner' }, itok);
    ok('…and can serve the notice of intention, because telling somebody what is proposed is not compelling them',
      theirNotice.status < 300, `status ${theirNotice.status}`);
    const theirInspection = await api('POST', `/api/orders/${mid}/inspections`,
      { found: 'not_complied', detail: 'Still not drained.' }, itok);
    ok('…and can record an inspection', theirInspection.status < 300, `status ${theirInspection.status}`);
    const theirOrder = await api('POST', `/api/orders/${theirMatter.body.id}/give`,
      { terms: 'Drain the land.', reasons: 'Because it is a health risk.' }, itok);
    ok('…and CANNOT give the order, which compels somebody and is appealable to the Land and Environment Court',
      theirOrder.status === 403, `status ${theirOrder.status}`);
    const theirDecision = await api('POST', `/api/orders/${theirMatter.body.id}/decide`, { outcome: 'as_proposed' }, itok);
    ok('…and cannot make the decision on representations either, because that decision IS the order',
      theirDecision.status === 403, `status ${theirDecision.status}`);
    const theirWork = await api('POST', `/api/orders/${mid}/work`,
      { description: 'x', cost: 10, entryBasis: 'consent', consentFromName: 'y' }, itok);
    ok('…and cannot commit the council to doing the work and billing a resident for it',
      theirWork.status === 403, `status ${theirWork.status}`);
    const theirConfirm = await api('POST', `/api/orders/types/${blank.id}/confirm`, {}, itok);
    ok('…and cannot say what the council’s power is by confirming a provision against the Act',
      theirConfirm.status === 403, `status ${theirConfirm.status}`);
    const theirSettings = await api('PUT', '/api/orders/settings', { defaultComplyDays: 90 }, itok);
    ok('…and cannot change the periods the council has set itself', theirSettings.status === 403, `status ${theirSettings.status}`);

    // =======================================================================
    section('15. The settings, and the appeal window this product will not invent');
    // =======================================================================
    const belowFloor = await PU('/api/orders/settings', { defaultRepresentationDays: 3 });
    ok('A default period below the council’s own floor is refused rather than quietly stored',
      belowFloor.status >= 400 && says(belowFloor, /below this council’s own floor/i),
      String(belowFloor.body?.message || '').slice(0, 110));
    const savedSettings = await PU('/api/orders/settings', { defaultComplyDays: 21, appealWindowDays: 28 });
    ok('The settings save and ANSWER WITH WHAT THEY WROTE rather than with the values from before the write',
      savedSettings.status < 300 && Number(savedSettings.body?.defaultComplyDays) === 21
      && Number(savedSettings.body?.appealWindowDays) === 28,
      `comply ${savedSettings.body?.defaultComplyDays}, appeal ${savedSettings.body?.appealWindowDays}`);
    const touchOne = await PU('/api/orders/settings', { followupLeadDays: 10 });
    ok('…and saving one setting does not quietly clear another, which is the defect this product has shipped twice',
      Number(touchOne.body?.appealWindowDays) === 28 && Number(touchOne.body?.defaultComplyDays) === 21,
      `appeal window still ${touchOne.body?.appealWindowDays}`);
    const planText = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', '0320_regulatory_orders.sql'), 'utf8');
    ok('The appeal window ships NULL on purpose, and the migration says why in so many words',
      /NO APPEAL WINDOW IS BUILT IN/.test(planText));

    // =======================================================================
    section('16. The dashboard and the worklist a council loses matters without');
    // =======================================================================
    const sum = (await G('/api/orders/summary')).body;
    ok('The dashboard counts the register by stage, and counts the catalogue it can be worked from',
      sum && sum.proposed !== undefined && sum.given !== undefined && sum.types !== undefined
      && sum.typesConfirmed !== undefined, JSON.stringify(sum).slice(0, 160));
    ok('…and counts the matters that ended in NO ORDER, which is the outcome a product usually cannot show',
      sum.notGiven !== undefined && sum.withdrawn !== undefined, `${sum.notGiven} not given, ${sum.withdrawn} withdrawn`);
    ok('…and counts the orders given on the emergency path, so a council whose emergencies outnumber its notices can see it',
      Number(sum.emergency) >= 1, `${sum.emergency} emergency`);
    const wl = (await G('/api/orders/worklist')).body;
    ok('The worklist names the matters that go wrong quietly, in groups',
      wl && Array.isArray(wl.periodClosed) && Array.isArray(wl.overdue)
      && Array.isArray(wl.unbilled) && Array.isArray(wl.unconsidered));
    ok('…including work the council paid a contractor for and billed nobody for, which is what councils lose money on',
      wl.unbilled.some((w) => Number(w.cost) === 400), `${wl.unbilled.length} unbilled`);

    // =======================================================================
    section('17. The decision not to give an order, which is an outcome and not a gap');
    // =======================================================================
    const nothingDoing = await P('/api/orders', {
      orderTypeId: blank.id, recipientName: 'A fourth owner', propertyId: prop.id,
      grounds: 'A member of the public reported rubbish accumulating.',
    });
    await P(`/api/orders/${nothingDoing.body.id}/intention`, {
      proposedTerms: 'Remove the rubbish.', servedOnName: 'A fourth owner',
    });
    const theirRep = await P(`/api/orders/${nothingDoing.body.id}/representations`, {
      madeByName: 'A fourth owner', channel: 'counter',
      detail: 'The owner says the rubbish was gone before the notice arrived.',
    });
    await P(`/api/orders/representations/${theirRep.body.id}/consider`, {
      note: 'Considered, and an inspection confirmed it. There is nothing for an order to require.',
    });
    const noReason = await P(`/api/orders/${nothingDoing.body.id}/decide`, { outcome: 'not_given' });
    ok('Deciding not to give an order still needs a reason: it is the council’s answer to whoever reported the matter',
      noReason.status >= 400 && says(noReason, /Say why no order is being given/i));
    const notGiven = await P(`/api/orders/${nothingDoing.body.id}/decide`, {
      outcome: 'not_given',
      reason: 'The rubbish had already been removed, which an inspection on the day the period closed confirmed.',
    });
    ok('…and the matter is closed as NO ORDER GIVEN, in the register, with the reason on it',
      notGiven.status < 300 && notGiven.body?.stage === 'not_given');
    const notGivenRow = (await tdb.query(
      `SELECT stage, not_given_reason, representation_outcome FROM property.regulatory_order WHERE id=$1`,
      [nothingDoing.body.id])).rows[0];
    ok('…and it is kept rather than deleted, because a council has to be able to say what it did about a report',
      notGivenRow.stage === 'not_given' && !!notGivenRow.not_given_reason
      && notGivenRow.representation_outcome === 'not_given');

    // =======================================================================
    section('18. Nothing here is readable by a resident, or by nobody');
    // =======================================================================
    for (const [label, p] of [
      ['The register requires authentication', '/api/orders'],
      ['So does the catalogue', '/api/orders/types'],
      ['So does the worklist', '/api/orders/worklist'],
      ['So does one order', `/api/orders/${mid}`],
    ]) {
      const r = await api('GET', p, null, null);
      ok(label, r.status === 401, `status ${r.status}`);
    }
    const anonGive = await api('POST', `/api/orders/${mid}/give`, { terms: 'x', reasons: 'y' }, null);
    ok('And giving an order requires authentication, which is the write that matters most',
      anonGive.status === 401, `status ${anonGive.status}`);

    // =======================================================================
    section('19. The recipient, in their own app, and the person who is NOT in it');
    // =======================================================================
    const reg1 = await api('POST', '/api/portal/register', {
      email: 'ordered@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Pat', lastName: 'Ordered',
    });
    const ptok = reg1.body?.token; const pcust = reg1.body?.account?.customerId;
    const reg2 = await api('POST', '/api/portal/register', {
      email: 'noorders@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Noel', lastName: 'Nothing',
    });
    const ptok2 = reg2.body?.token;

    /* A service request to be the matter's source, so the projection can be
       proved to carry nothing from it. */
    const srRow = (await tdb.query(`SELECT id FROM property.service_request LIMIT 1`)).rows[0];
    const mine = await P('/api/orders', {
      orderTypeId: blank.id, recipientName: 'Pat Ordered', customerId: pcust,
      recipientRole: 'owner', propertyId: prop.id, locationText: prop.formatted_address,
      grounds: 'Standing water in the rear yard, inspected on the 3rd.',
      serviceRequestId: srRow ? srRow.id : undefined,
      notes: 'Reported by the neighbour at number 7, who asked not to be named.',
    });
    await P(`/api/orders/${mine.body.id}/intention`, {
      proposedTerms: 'Drain the standing water at the rear of the property.',
      servedOnName: 'Pat Ordered', method: 'post', servedDate: ymd(Date.now()),
    });

    const myList = (await api('GET', '/api/portal/orders', null, ptok)).body || [];
    ok('A recipient sees the notice of intention given to them, and that the period is still open',
      myList.length === 1 && myList[0].representationsOpen === true,
      JSON.stringify(myList).slice(0, 170));
    const theirList = (await api('GET', '/api/portal/orders', null, ptok2)).body || [];
    ok('…and another resident sees none of it', theirList.length === 0, `${theirList.length} returned`);
    const theirRead = await api('GET', `/api/portal/orders/${mine.body.id}`, null, ptok2);
    ok('…and cannot read it by naming it either', theirRead.status >= 400, `status ${theirRead.status}`);

    const myRead = (await api('GET', `/api/portal/orders/${mine.body.id}`, null, ptok)).body;
    ok('The recipient reads the whole document served on them: the circumstances, the proposed terms and the dates',
      !!myRead?.grounds && !!myRead?.terms && myRead?.isProposal === true && !!myRead?.representationsCloseOn);
    /* RULE 12, AND IT IS THE MOST IMPORTANT ASSERTION IN THIS FILE. */
    const projected = JSON.stringify(myRead);
    ok('THE SERVICE REQUEST THAT STARTED IT IS NOT PROJECTED, because a recipient who can see it can work out who reported them',
      !/serviceRequestId/.test(projected) && (!srRow || !projected.includes(srRow.id)));
    ok('…and neither is the officer’s file note, which is where the neighbour’s name actually was',
      !/number 7/.test(projected) && !/"notes"/.test(projected));
    ok('…and neither are the service records, which name every other party the council served',
      !/servedOnName|"service"/.test(projected));

    const portalRep = await api('POST', `/api/portal/orders/${mine.body.id}/representations`, {
      detail: 'The rear of the yard is on a neighbour’s easement and I cannot get a pump in there. Can the council '
        + 'inspect with me present?',
    }, ptok);
    ok('The recipient makes representations in their own app, inside the period, and is told what happens next',
      portalRep.status < 300 && /has to consider/i.test(String(portalRep.body?.note || '')),
      String(portalRep.body?.note || '').slice(0, 110));
    const landed = (await tdb.query(
      `SELECT channel, customer_id, made_by_name FROM property.order_representation
        WHERE order_id=$1 ORDER BY made_at DESC LIMIT 1`, [mine.body.id])).rows[0];
    ok('…and it lands in the register as a representation, from the resident app, against that resident',
      landed.channel === 'portal' && landed.customer_id === pcust, `${landed.channel} · ${landed.made_by_name}`);
    const blockedGive = await P(`/api/orders/${mine.body.id}/give`, {
      terms: 'Drain the water.', reasons: 'Because it is a health risk.',
    });
    ok('…and what the resident typed in the app BLOCKS the order the same as one posted in, which is the whole point of it',
      blockedGive.status >= 400 && says(blockedGive, /not been considered|still open/i),
      String(blockedGive.body?.message || '').slice(0, 110));

    const someoneElse = await api('POST', `/api/portal/orders/${mine.body.id}/representations`,
      { detail: 'Not mine.' }, ptok2);
    ok('…and an id alone is not enough to put words on somebody else’s order',
      someoneElse.status >= 400, `status ${someoneElse.status}`);

    /* The period closing, and the refusal that names the date. */
    await tdb.query(
      `UPDATE property.regulatory_order
          SET intention_served_at = now() - interval '30 days', representations_close_on = current_date - 1
        WHERE id=$1`, [mine.body.id]);
    const tooLate = await api('POST', `/api/portal/orders/${mine.body.id}/representations`,
      { detail: 'One more thing.' }, ptok);
    ok('Once the period has closed the app refuses, with the date, rather than taking it and leaving them thinking they answered',
      tooLate.status >= 400 && says(tooLate, /closed on/i), String(tooLate.body?.message || '').slice(0, 130));
    ok('…and the refusal says the council can still take a late one, which is the council’s decision and not the app’s',
      says(tooLate, /late representation|recorded as a late one/i));

    /* The money, through the resident's own card. */
    const mineWork = await P(`/api/orders/${mid}/work`, {
      description: 'Second visit to backfill the depression.', cost: 240,
      entryBasis: 'court_order', courtOrderReference: '2026/00123456',
    });
    await tdb.query(`UPDATE property.regulatory_order SET customer_id=$2 WHERE id=$1`, [mid, pcust]);
    await P(`/api/orders/work/${mineWork.body.id}/charge`, {});
    const fees = (await api('GET', `/api/portal/orders/${mid}/fees`, null, ptok)).body;
    /* EVERY UNPAID RECOVERY ON THE ORDER, not only the latest one. The council
       went out twice and billed twice, and a screen that showed the second
       invoice alone would have somebody pay it and still be in arrears. */
    ok('A recipient sees what the council’s work cost, every unpaid visit of it, with the card surcharge shown before any card form',
      Number(fees?.outstanding) === 2090 && (fees?.lines || []).length === 2
      && fees?.cardSurchargePct !== undefined,
      `${fees?.lines?.length} visits, $${fees?.outstanding} outstanding`);
    const paid = await api('POST', `/api/portal/orders/${mid}/pay`, {
      cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34',
    }, ptok);
    ok('…and pays it by card, in full, and is given a receipt number',
      paid.status < 300 && !!paid.body?.councilReceipt, JSON.stringify(paid.body).slice(0, 150));
    const nothingLeft = (await api('GET', `/api/portal/orders/${mid}/fees`, null, ptok)).body;
    ok('…and nothing is left to pay, with the reason being the server’s sentence rather than a blank screen',
      nothingLeft?.canPay === false && /nothing to pay/i.test(String(nothingLeft?.whyNot || '')),
      String(nothingLeft?.whyNot || ''));
    const payTheirs = await api('POST', `/api/portal/orders/${mid}/pay`, {
      cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34',
    }, ptok2);
    ok('…and an id alone is not enough to pay money onto somebody else’s order', payTheirs.status >= 400,
      `status ${payTheirs.status}`);

    // =======================================================================
    section('20. The seams, said where the next person to read the code will see them');
    // =======================================================================
    const svcSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'orders', 'orders.service.ts'), 'utf8');
    ok('The service says LGERP does not go to court and does not enter anybody’s land',
      /does not go to court|does not enter anybody/i.test(svcSrc));
    ok('…and says why the catalogue cannot be confirmed by this product on a council’s behalf',
      /does not assert what a council'?s power is|will not assert what your power is/i.test(svcSrc));
    const portalSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'portal', 'portal.service.ts'), 'utf8');
    const block = portalSrc.slice(portalSrc.indexOf('async myOrders('), portalSrc.indexOf('private async ownPermit('));
    ok('…and the resident projection has no reference to the service request anywhere in it',
      !/service_request_id/.test(block), 'the complainant cannot leak through a column nobody selects');

  } catch (e) {
    console.error('\nA check threw an error:', e && e.stack ? e.stack : e); fail++;
  } finally { try { await tdb.end(); } catch {} }

  console.log(`\n==================================================`);
  console.log(`  ORDERS AND NOTICES RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The recipient is told first, what they say is considered before the decision, the reasons go on the order, and the council does not get onto anybody’s land from here.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Orders self-test could not run:', e.message); process.exit(2); });
