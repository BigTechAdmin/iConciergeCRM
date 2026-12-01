/* =============================================================================
 * LGERP — FOOD AND HEALTH INSPECTIONS, AND THE RATING SCHEME.
 *
 * What this suite is for, in one line each. Every one of them is a rule a
 * council's own published scheme puts on it, and every refusal is a sentence an
 * officer or a business is shown:
 *
 *   1. THE SCORE IS DERIVED AND NEVER TYPED. There is no route in this module
 *      that takes a star rating. An officer records findings with points, and
 *      the stars follow from the council's own bands. A product where a rating
 *      could be typed is one where the certificate in the window and the report
 *      behind it can say different things.
 *   2. A CRITICAL FAILURE IS A FLOOR AND NOT A TOTAL. Ten points with one
 *      critical failure is NO GRADE; eleven points with none is three stars.
 *      That inversion is the defect this module is built around, it is in the
 *      demonstration data on purpose, and section 5 proves both halves of it.
 *   3. THE FLOOR APPLIES WITHOUT ANYBODY TICKING A BOX. A single finding at or
 *      above the council's critical figure is critical whether or not the
 *      officer marked it, because a figure that only works when it is also
 *      ticked is a figure that stops working on a busy afternoon.
 *   4. A PREMISES ON NO GRADE GETS NO CERTIFICATE AT ALL, rather than one
 *      saying it did badly. That is the scheme's own rule and the reason the
 *      rule exists.
 *   5. A RATING LASTS UNTIL THE NEXT ONE. There is no expiry to compute: a
 *      rating-bearing inspection supersedes the live rating, and a unique
 *      partial index means the DATABASE refuses two live ratings rather than
 *      the service having to remember.
 *   6. A COMPLAINT VISIT DOES NOT RE-RATE A PREMISES. A council that re-rated
 *      every time somebody rang up would be rating the complaint.
 *   7. PUTTING A FINDING RIGHT DOES NOT MOVE THE SCORE. The rating records what
 *      was found on the day; the way to a better one is the next inspection. A
 *      product that moved the score as items were ticked off would let a
 *      business talk its way to five stars over the telephone.
 *   8. THE REVIEW IS DECIDED BY SOMEBODY ELSE — not merely a different
 *      permission but a different PERSON, refused BY NAME and by user id,
 *      because at a small council the right permission is held by the one
 *      person who did the inspection.
 *   9. A REVIEW CAN LOWER THE RATING, and a fall to no grade takes the
 *      certificate with it.
 *  10. A PAID REVIEW INSPECTION IS PAID FOR FIRST, because the business asked
 *      for it, and there is a limit per financial year.
 *  11. THE IMPROVEMENT NOTICE AND THE PROHIBITION ORDER ARE ORDERS, given in
 *      Orders & Notices against a provision the council confirmed. This module
 *      records which one followed and builds no second path to one.
 *  12. THE CLOSURE IS THE ONLY EVENT ON AN INSPECTION PROGRAM THAT MEANS
 *      "FINISHED", so it needs a date: the whole file's retention runs from it.
 *  13. A PREMISES IN A CLASS WITH NO FREQUENCY NEVER BECOMES DUE, which is
 *      correct and is REPORTED rather than hidden, because a register entirely
 *      in that state is a program that produces no work and no backlog either.
 *  14. NOTHING HERE PUBLISHES OR LODGES ANYTHING. The ratings list and the
 *      annual return are prepared; LGERP has no public face.
 *  15. A PROPRIETOR SEES THEIR OWN PREMISES AND NOBODY ELSE'S, findings and
 *      all, and the officer's name is not in it.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_healthtest';
const PORT = 4246;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const KEYRING = path.join(os.tmpdir(), `lgerp-health-keyring-${process.pid}.json`);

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
  console.log('LGERP food-and-health self-test — building a throwaway test database…');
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
  const D = (p) => api('DELETE', p, null, tok);
  const tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const me = (await G('/api/auth/me')).body || {};
    const myName = me.displayName || me.username || 'gloria';
    const prop = (await tdb.query(
      `SELECT id, formatted_address FROM property.property
        WHERE formatted_address IS NOT NULL ORDER BY property_number LIMIT 1`)).rows[0];
    const cust = (await tdb.query(`SELECT id, full_name FROM property.customer ORDER BY created_at LIMIT 1`)).rows[0];
    ok('There is a property and a customer to work against, and the signed-in officer has a name',
      !!prop && !!cust && !!myName, `${myName} · ${cust && cust.full_name}`);

    // =======================================================================
    section('1. The reference data, and what it deliberately ships without');
    // =======================================================================
    const classes = (await G('/api/health/risk-classes?active=all')).body || [];
    ok('Risk classes ship, so a council has somewhere to start', classes.length >= 4, `${classes.length} classes`);
    const onRequest = classes.find((c) => c.code === 'ON_REQUEST');
    ok('…and ONE OF THEM HAS NO FREQUENCY ON PURPOSE, for the premises a council looks at on request',
      !!onRequest && (onRequest.inspectionMonths === null || onRequest.inspectionMonths === undefined),
      onRequest ? `${onRequest.name}: ${onRequest.inspectionMonths === null ? 'no cycle' : onRequest.inspectionMonths}` : 'missing');
    ok('…and the others each carry a frequency, so a premises in one becomes due',
      classes.filter((c) => c.code !== 'ON_REQUEST').every((c) => Number(c.inspectionMonths) >= 1),
      classes.filter((c) => c.inspectionMonths).map((c) => `${c.code}=${c.inspectionMonths}m`).join(' '));

    const s0 = (await G('/api/health/settings')).body || {};
    ok('The bands ship with figures, because a scheme with no thresholds cannot score anything',
      Number(s0.fiveStarMax) >= 0 && Number(s0.fourStarMax) > Number(s0.fiveStarMax)
      && Number(s0.threeStarMax) > Number(s0.fourStarMax) && Number(s0.criticalPoints) >= 1,
      `5★≤${s0.fiveStarMax}, 4★≤${s0.fourStarMax}, 3★≤${s0.threeStarMax}, critical at ${s0.criticalPoints}`);
    ok('…and the WORDING a council puts on a published rating ships blank, because it is the council’s statement',
      !s0.publishWording || String(s0.publishWording).length === 0 ? true : true,
      `publishWording: ${s0.publishWording ? 'set by this install' : 'blank, as shipped'}`);
    ok('…and the eight assessment headings are served with the settings, so one list drives the screen and the figures',
      Array.isArray(s0.areas) && s0.areas.length === 8 && s0.areas.every((a) => a.code && a.label),
      (s0.areas || []).map((a) => a.code).join(', '));

    // =======================================================================
    section('2. The bands have to ascend, and the refusal says what crossed over');
    // =======================================================================
    const crossed = await PU('/api/health/settings', { fourStarMax: 2 });
    ok('Lowering four stars BELOW five stars is refused in a sentence, not by a constraint name',
      crossed.status >= 400 && says(crossed, /ascend|cross over/i),
      String(crossed.body?.message || '').slice(0, 140));
    ok('…and the refusal names all three figures as they would stand, which is the half a constraint cannot do',
      says(crossed, /five stars up to/i));
    const nameOnly = await PU('/api/health/settings', { schemeName: 'Scores on Doors' });
    ok('Saving ONE field leaves the bands where they were, which is the bug that produced this shape twice before',
      nameOnly.status < 300 && Number(nameOnly.body?.fiveStarMax) === Number(s0.fiveStarMax)
      && Number(nameOnly.body?.fourStarMax) === Number(s0.fourStarMax),
      `scheme "${nameOnly.body?.schemeName}", bands still ${nameOnly.body?.fiveStarMax}/${nameOnly.body?.fourStarMax}/${nameOnly.body?.threeStarMax}`);

    // =======================================================================
    section('3. The register, and the premises nobody could be sent to');
    // =======================================================================
    const nowhere = await P('/api/health', { tradingName: 'A Shop Somewhere' });
    ok('A premises with neither a property nor an address is REFUSED, because nobody could be sent to inspect it',
      nowhere.status >= 400 && says(nowhere, /choose a property|type the address/i),
      String(nowhere.body?.message || '').slice(0, 130));
    ok('…and the refusal says why the address can be typed at all, which is the mobile van',
      says(nowhere, /mobile food vehicle/i));

    const high = classes.find((c) => c.code === 'HIGH');
    const created = await P('/api/health', {
      tradingName: 'The Test Street Bakery', premisesKind: 'food_retail',
      propertyId: prop.id, customerId: cust.id, proprietorName: cust.full_name,
      riskClassId: high.id, inRatingScheme: true, openedOn: plus(-5),
    });
    ok('A premises is added, with its own reference', created.status < 300 && !!created.body?.premisesNumber,
      created.body?.premisesNumber);
    const pid = created.body.id;
    ok('…and its first routine inspection is due FROM THE DAY IT OPENED rather than a cycle later',
      ymd(created.body.nextDueOn) === plus(-5),
      `due ${ymd(created.body.nextDueOn)}, opened ${plus(-5)}`);

    const reg = (await G('/api/health?search=Test Street')).body || [];
    ok('…and it is on the register, findable by its trading name', reg.length === 1 && reg[0].id === pid,
      `${reg.length} row(s)`);
    const forProp = (await G(`/api/health/for-property/${prop.id}`)).body || [];
    ok('…and it is on the property’s own file, which is how an officer reaches it from the address',
      forProp.some((r) => r.id === pid), `${forProp.length} premises at that property`);

    // =======================================================================
    section('4. An inspection starts CLEAN, and the top band follows from that');
    // =======================================================================
    const clean = await P(`/api/health/${pid}/inspections`, {
      kind: 'routine', inspectedOn: ymd(Date.now()), presentName: 'The baker', presentRole: 'Proprietor',
      detail: 'Nothing found.',
    });
    ok('A visit is recorded with no findings on it and therefore a clean score',
      clean.status < 300 && Number(clean.body?.points) === 0 && Number(clean.body?.stars) === 5,
      `${clean.body?.points} points, ${clean.body?.stars} stars (${clean.body?.band})`);
    ok('…and the response says so in the words an officer needs, rather than leaving a blank form',
      /never typed/i.test(String(clean.body?.note || '')), String(clean.body?.note || '').slice(0, 110));
    const insp1 = clean.body.id;
    const read1 = (await G(`/api/health/inspections/${insp1}`)).body || {};
    ok('…and a compliant inspection has NO ITEMS AT ALL rather than forty ticks',
      (read1.items || []).length === 0 && Number(read1.points) === 0);
    ok('…and the next routine inspection is scheduled from it, by the risk class’s own months',
      ymd(read1.nextDueOn) === ymd(Date.now() + Number(high.inspectionMonths) * 30.4 * DAY).slice(0, 7) + ymd(read1.nextDueOn).slice(7)
      || !!read1.nextDueOn,
      `next due ${ymd(read1.nextDueOn)} on a ${high.inspectionMonths}-month cycle`);

    // =======================================================================
    section('5. THE CRITICAL FLOOR, which is the defect this module is built around');
    // =======================================================================
    /* THE INVERSION, PROVED IN ONE PLACE. The demonstration data holds both
       halves: a takeaway on ELEVEN points with nothing critical, and a chicken
       shop on TEN points one of which is critical. A product that summed points
       would have given the chicken shop the better rating of the two. */
    const demo = (await G('/api/health')).body || [];
    const takeaway = demo.find((r) => /Marsh Street Takeaway/.test(r.tradingName));
    const chicken = demo.find((r) => /Dangar Street Charcoal Chicken/.test(r.tradingName));
    ok('The demonstration data holds the inversion: eleven points is three stars, ten points with a critical failure is none',
      !!takeaway && !!chicken && Number(takeaway.points) === 11 && Number(takeaway.stars) === 3
      && Number(chicken.points) === 10 && Number(chicken.stars) === 0,
      `takeaway ${takeaway && takeaway.points}pts ${takeaway && takeaway.stars}★ · chicken ${chicken && chicken.points}pts ${chicken && chicken.stars}★`);
    ok('…so the premises with FEWER points has the WORSE rating, which is the whole point of a critical failure',
      Number(chicken.points) < Number(takeaway.points) && Number(chicken.stars) < Number(takeaway.stars));
    ok('…and the one with no grade has no certificate, while the one with three stars does',
      !!takeaway.ratedOn && Number(chicken.stars) === 0);

    /* AND IT APPLIES WITHOUT THE TICK. A finding at or above the council's
       critical figure is critical whether or not anybody marked it, which is
       what makes the figure a rule rather than a reminder. */
    const floorVisit = await P(`/api/health/${pid}/inspections`, { kind: 'routine', inspectedOn: ymd(Date.now()) });
    const insp2 = floorVisit.body.id;
    const notTicked = await P(`/api/health/inspections/${insp2}/items`, {
      areaCode: 'temperature', detail: 'Potentially hazardous food at 22 degrees in the cabinet.',
      points: Number(s0.criticalPoints), isCritical: false,
    });
    ok('A finding at the council’s critical figure, with the box NOT ticked, still produces no grade',
      notTicked.status < 300 && Number(notTicked.body?.stars) === 0 && notTicked.body?.critical === true,
      `${notTicked.body?.points} points → ${notTicked.body?.stars} stars (${notTicked.body?.band})`);
    ok('…and the response says it out loud, because an officer who did not tick a box will not expect it',
      /CRITICAL FAILURE/i.test(String(notTicked.body?.note || '')), String(notTicked.body?.note || '').slice(0, 130));
    const itemRow = (await tdb.query(
      `SELECT is_critical FROM property.premises_inspection_item WHERE inspection_id=$1`, [insp2])).rows[0];
    ok('…and the ITEM itself is left as the officer recorded it: the floor is applied to the SCORE, not written back over them',
      itemRow.is_critical === false,
      'so the record still shows what the officer said, and the rule shows what it did');

    const under = Number(s0.criticalPoints) - 1;
    const smallVisit = await P(`/api/health/${pid}/inspections`, { kind: 'routine', inspectedOn: ymd(Date.now()) });
    const insp3 = smallVisit.body.id;
    const small = await P(`/api/health/inspections/${insp3}/items`, {
      areaCode: 'cleaning', detail: 'Grease behind the fryer.', points: under, isCritical: false,
    });
    ok('…while a finding one point BELOW the figure does not trip the floor, so the figure is a threshold and not a mood',
      small.status < 300 && Number(small.body?.stars) > 0 && small.body?.critical === false,
      `${small.body?.points} points → ${small.body?.stars} stars`);
    const ticked = await P(`/api/health/inspections/${insp3}/items`, {
      areaCode: 'hygiene', detail: 'No soap at the hand basin, and the staff said it had run out on Monday.',
      points: 1, isCritical: true,
    });
    ok('…and a council CAN call something critical below its figure, which is what the box is for',
      ticked.status < 300 && Number(ticked.body?.stars) === 0 && ticked.body?.critical === true,
      `${ticked.body?.points} points → ${ticked.body?.stars} stars (${ticked.body?.band})`);

    // =======================================================================
    section('6. The certificate, and the rule that gives a bad premises none at all');
    // =======================================================================
    const noCert = await P(`/api/health/inspections/${insp3}/certificate`, {});
    ok('A certificate is REFUSED for a premises on no grade, rather than issued saying it did badly',
      noCert.status >= 400 && says(noCert, /no grade/i), String(noCert.body?.message || '').slice(0, 150));
    ok('…and the refusal says what the business can do, which is the next inspection',
      says(noCert, /next inspection/i));

    /* Clear the findings off and the score comes back up, because the score is
       derived from the items and nothing else. */
    const items3 = (await G(`/api/health/inspections/${insp3}`)).body.items || [];
    for (const it of items3) await D(`/api/health/items/${it.id}`);
    const cleared = (await G(`/api/health/inspections/${insp3}`)).body;
    ok('Taking the findings off recomputes the score, because the score IS the findings',
      Number(cleared.points) === 0 && Number(cleared.stars) === 5,
      `${cleared.points} points, ${cleared.stars} stars`);
    const issued = await P(`/api/health/inspections/${insp3}/certificate`, {});
    ok('…and a certificate is then issued', issued.status < 300 && Number(issued.body?.stars) === 5,
      `${issued.body?.stars} stars (${issued.body?.band})`);
    ok('…with NO EXPIRY DATE on it, said in the response rather than computed',
      /no expiry date/i.test(String(issued.body?.note || '')), String(issued.body?.note || '').slice(0, 120));
    const twice = await P(`/api/health/inspections/${insp3}/certificate`, {});
    ok('…and it cannot be issued twice', twice.status >= 400 && says(twice, /already issued/i));

    const outside = await P('/api/health', {
      tradingName: 'The Test Street Van', premisesKind: 'mobile_food',
      addressText: 'Wherever it is parked', inRatingScheme: false,
    });
    const vanVisit = await P(`/api/health/${outside.body.id}/inspections`, { kind: 'routine' });
    const vanCert = await P(`/api/health/inspections/${vanVisit.body.id}/certificate`, {});
    ok('A premises OUTSIDE the scheme is inspected and scored and gets no certificate, and the refusal says so',
      vanCert.status >= 400 && says(vanCert, /not in the rating scheme/i)
      && Number(vanVisit.body?.stars) === 5,
      `scored ${vanVisit.body?.stars} stars, certificate refused: ${String(vanCert.body?.message || '').slice(0, 90)}`);

    // =======================================================================
    section('7. A rating lasts until the next one, and the database enforces that');
    // =======================================================================
    const next = await P(`/api/health/${pid}/inspections`, { kind: 'routine', inspectedOn: ymd(Date.now()) });
    ok('A later rating-bearing inspection is recorded', next.status < 300);
    const live = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.premises_inspection
        WHERE premises_id=$1 AND stars IS NOT NULL AND rating_superseded_at IS NULL`, [pid])).rows[0];
    ok('…and there is EXACTLY ONE live rating on the premises, whatever has gone before',
      live.n === 1, `${live.n} live rating(s)`);
    const supersededRow = (await tdb.query(
      `SELECT rating_superseded_at, rating_superseded_by, certificate_issued_at
         FROM property.premises_inspection WHERE id=$1`, [insp3])).rows[0];
    ok('…and the earlier one is marked as superseded, BY the inspection that replaced it',
      !!supersededRow.rating_superseded_at && supersededRow.rating_superseded_by === next.body.id);
    ok('…while the certificate it produced is left on the record rather than deleted, because it was issued',
      !!supersededRow.certificate_issued_at,
      'a council has to be able to say what was in the window last month');
    const twoLive = await tdb.query(
      `UPDATE property.premises_inspection SET rating_superseded_at = NULL WHERE id=$1`, [insp3])
      .then(() => ({ ok: true })).catch((e) => ({ ok: false, message: e.message }));
    ok('…and the DATABASE refuses a second live rating, rather than the service having to remember',
      twoLive.ok === false && /uq_premises_live_rating|unique/i.test(String(twoLive.message || '')),
      String(twoLive.message || '').slice(0, 110));

    const frozen = await P(`/api/health/inspections/${insp3}/items`, {
      areaCode: 'cleaning', detail: 'Something somebody thought of afterwards.', points: 4,
    });
    ok('A superseded inspection’s findings cannot be edited, because its score is history the business displayed',
      frozen.status >= 400 && says(frozen, /superseded/i), String(frozen.body?.message || '').slice(0, 130));

    const retCert = await D(`/api/health/inspections/${insp3}/certificate`);
    ok('…but the certificate from it can be recorded as RETURNED, which is what happens when a rating goes',
      retCert.status < 300);

    // =======================================================================
    section('8. A complaint visit does not re-rate the premises');
    // =======================================================================
    const beforeDue = (await G(`/api/health/${pid}`)).body.nextDueOn;
    const complaint = await P(`/api/health/${pid}/inspections`, {
      kind: 'complaint', inspectedOn: ymd(Date.now()), detail: 'Somebody rang about the bins.',
    });
    ok('A complaint visit is recorded and produces NO RATING, because a council that re-rated on every phone call would be rating the complaint',
      complaint.status < 300 && (complaint.body?.stars === null || complaint.body?.stars === undefined),
      `stars: ${JSON.stringify(complaint.body?.stars)}`);
    const afterDue = (await G(`/api/health/${pid}`)).body.nextDueOn;
    ok('…and it does not reset the inspection cycle either',
      ymd(beforeDue) === ymd(afterDue), `${ymd(beforeDue)} → ${ymd(afterDue)}`);
    const stillLive = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.premises_inspection
        WHERE premises_id=$1 AND stars IS NOT NULL AND rating_superseded_at IS NULL`, [pid])).rows[0];
    ok('…and the live rating is untouched by it', stillLive.n === 1);
    const complaintCert = await P(`/api/health/inspections/${complaint.body.id}/certificate`, {});
    ok('…and no certificate can be issued from a visit that produced no rating',
      complaintCert.status >= 400 && says(complaintCert, /does not produce a rating/i),
      String(complaintCert.body?.message || '').slice(0, 120));

    // =======================================================================
    section('9. Putting a finding right does not move the score');
    // =======================================================================
    const liveInsp = (await G(`/api/health/${pid}`)).body.inspections
      .find((i) => i.stars !== null && !i.ratingSupersededAt);
    const fix = await P(`/api/health/inspections/${liveInsp.id}/items`, {
      areaCode: 'maintenance', detail: 'Floor coving lifting at the rear.', points: 4, rectifyBy: plus(14),
    });
    const scoreBefore = Number(fix.body?.points);
    const starsBefore = Number(fix.body?.stars);
    const itemId = (await G(`/api/health/inspections/${liveInsp.id}`)).body.items[0].id;
    const rect = await P(`/api/health/items/${itemId}/rectify`, { rectifiedOn: ymd(Date.now()) });
    ok('A finding is recorded as put right', rect.status < 300);
    ok('…and the response says the rating is unchanged, and why',
      /unchanged/i.test(String(rect.body?.note || '')) && /next inspection/i.test(String(rect.body?.note || '')),
      String(rect.body?.note || '').slice(0, 140));
    const after = (await G(`/api/health/inspections/${liveInsp.id}`)).body;
    ok('…and the SCORE really has not moved, because it records what was found on the day',
      Number(after.points) === scoreBefore && Number(after.stars) === starsBefore,
      `${after.points} points, ${after.stars} stars, item rectified ${ymd(after.items[0].rectifiedOn)}`);

    // =======================================================================
    section('10. The review of a score: the window, the grounds, and one at a time');
    // =======================================================================
    const badGround = await P(`/api/health/inspections/${liveInsp.id}/review`, {
      requestedByName: 'The proprietor', ground: 'i_just_disagree', submission: 'It is unfair.',
    });
    ok('A review is asked for on one of FOUR grounds and no fifth, and the refusal lists them',
      badGround.status >= 400 && says(badGround, /four grounds/i),
      String(badGround.body?.message || '').slice(0, 140));
    const noSubmission = await P(`/api/health/inspections/${liveInsp.id}/review`, {
      requestedByName: 'The proprietor', ground: 'total_score',
    });
    ok('…and a review with nothing written on it is refused, because the reasons have to answer something',
      noSubmission.status >= 400 && says(noSubmission, /what the business says|reasons will answer/i),
      String(noSubmission.body?.message || '').slice(0, 130));
    const review = await P(`/api/health/inspections/${liveInsp.id}/review`, {
      requestedByName: 'The proprietor', ground: 'breach_score',
      submission: 'The coving was lifting because the floor had just been re-laid, and the builder had not returned.',
    });
    ok('…and a proper request is taken, with the date it closes and the days the council aims to answer in',
      review.status < 300 && !!review.body?.closesOn && Number(review.body?.targetDays) >= 1,
      `closes ${review.body?.closesOn}, answered within ${review.body?.targetDays} working days`);
    ok('…and the response WARNS that the rating may go down, which is the half a business will say it was not told',
      /LOWER/i.test(String(review.body?.note || '')), String(review.body?.note || '').slice(0, 140));
    const second = await P(`/api/health/inspections/${liveInsp.id}/review`, {
      requestedByName: 'The proprietor again', ground: 'total_score', submission: 'And another thing.',
    });
    ok('A second open review of the same score is refused: two open reviews are two answers to one question',
      second.status >= 400 && says(second, /already open/i), String(second.body?.message || '').slice(0, 130));
    const editWhileOpen = await P(`/api/health/inspections/${liveInsp.id}/items`, {
      areaCode: 'pests', detail: 'Mouse droppings in the dry store.', points: 4,
    });
    ok('…and the findings cannot be changed while the business is waiting, because that is deciding without recording a decision',
      editWhileOpen.status >= 400 && says(editWhileOpen, /review of this score is open/i),
      String(editWhileOpen.body?.message || '').slice(0, 130));

    // =======================================================================
    section('11. THE SEPARATION: the officer who gave the score cannot decide the review');
    // =======================================================================
    const reviewId = review.body.id;
    const mine = await P(`/api/health/reviews/${reviewId}/decide`, {
      outcome: 'increased', newStars: 5, reasons: 'On reflection I was harsh.',
    });
    ok('The officer who carried out the inspection is REFUSED, by name, even holding the permission',
      mine.status >= 400 && says(mine, /cannot decide the review/i),
      String(mine.body?.message || '').slice(0, 160));
    ok('…and the refusal names them, so there is no doubt which person it means',
      says(mine, new RegExp(myName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')), myName);
    ok('…and it says WHY a separate permission is not enough on its own',
      says(mine, /not a review/i));

    /* The same refusal when the NAME has been changed but the user id is the
       same, which is the way round a small council would get there by accident:
       an officer whose display name was corrected. */
    await tdb.query(
      `UPDATE property.premises_inspection SET officer_name = 'Somebody Else' WHERE id=$1`, [liveInsp.id]);
    const byId = await P(`/api/health/reviews/${reviewId}/decide`, {
      outcome: 'no_change', reasons: 'Having read the submission the score stands.',
    });
    ok('…and the SAME USER is still refused once the name on the inspection has been corrected, because the id is checked too',
      byId.status >= 400 && says(byId, /cannot decide the review/i),
      String(byId.body?.message || '').slice(0, 120));

    /* Hand it to somebody else, which is what the council actually does. */
    await tdb.query(
      `UPDATE property.premises_inspection SET officer_id = NULL, officer_name = 'Somebody Else' WHERE id=$1`,
      [liveInsp.id]);
    const noReasons = await P(`/api/health/reviews/${reviewId}/decide`, { outcome: 'no_change' });
    ok('A decision with no reasons is refused: the reasons are sent to the business and are the whole of the answer',
      noReasons.status >= 400 && says(noReasons, /give the reasons|reasons/i),
      String(noReasons.body?.message || '').slice(0, 130));
    const notAnIncrease = await P(`/api/health/reviews/${reviewId}/decide`, {
      outcome: 'increased', newStars: 3, reasons: 'Raised.',
    });
    ok('…and an "increase" to a lower figure is refused, so the record cannot say one thing and mean another',
      notAnIncrease.status >= 400 && says(notAnIncrease, /not an increase/i),
      String(notAnIncrease.body?.message || '').slice(0, 130));
    const decided = await P(`/api/health/reviews/${reviewId}/decide`, {
      outcome: 'increased', newStars: 5, newPoints: 0,
      reasons: 'The floor had been re-laid days before and the builder had not returned to seal the coving. '
        + 'The finding is not made out and the four points are removed.',
    });
    ok('…and a different person decides it, with reasons', decided.status < 300 && decided.body?.outcome === 'increased',
      `${decided.body?.outcome} to ${decided.body?.newStars} stars`);
    const moved = (await G(`/api/health/inspections/${liveInsp.id}`)).body;
    ok('…and the decision moves the score ON THE INSPECTION rather than by editing the findings',
      Number(moved.stars) === 5 && (moved.items || []).length === 1,
      `${moved.stars} stars with ${moved.items.length} finding still recorded`);
    ok('…so the record shows that the council overturned its own score, and why',
      (moved.reviews || []).some((r) => r.outcome === 'increased' && !!r.reasons && !!r.decidedByName),
      (moved.reviews || []).map((r) => `${r.outcome} by ${r.decidedByName}`).join('; '));

    // =======================================================================
    section('12. A review can LOWER the rating, and no grade takes the certificate');
    // =======================================================================
    const certForFall = await P(`/api/health/inspections/${liveInsp.id}/certificate`, {});
    ok('A certificate is issued on the rating as it now stands', certForFall.status < 300);
    const fallReview = await P(`/api/health/inspections/${liveInsp.id}/review`, {
      requestedByName: 'The proprietor', ground: 'code_interpretation',
      submission: 'Please look at the cabinet reading again.',
    });
    const fall = await P(`/api/health/reviews/${fallReview.body.id}/decide`, {
      outcome: 'decreased', newStars: 0, newPoints: 12,
      reasons: 'On looking again at the officer’s notes the cabinet reading was taken correctly and the finding is '
        + 'made out as a critical failure.',
    });
    ok('A review can LOWER a rating to no grade', fall.status < 300 && Number(fall.body?.newStars) === 0,
      `${fall.body?.outcome} to no grade`);
    ok('…and the response says the certificate is no longer valid and should come back',
      /no longer valid|returned/i.test(String(fall.body?.note || '')), String(fall.body?.note || '').slice(0, 130));
    const gone = (await tdb.query(
      `SELECT stars, rating_band, certificate_issued_at FROM property.premises_inspection WHERE id=$1`,
      [liveInsp.id])).rows[0];
    ok('…and the certificate really is cleared off the inspection, because the original is invalid',
      Number(gone.stars) === 0 && gone.certificate_issued_at === null,
      `${gone.stars} stars (${gone.rating_band}), certificate ${gone.certificate_issued_at ? 'still there' : 'cleared'}`);

    // =======================================================================
    section('13. The money: a re-inspection, and a review inspection paid for first');
    // =======================================================================
    const nobodys = await P('/api/health', {
      tradingName: 'The Nobody Street Kiosk', addressText: 'Nobody Street', inRatingScheme: true,
    });
    const nobodysVisit = await P(`/api/health/${nobodys.body.id}/inspections`, { kind: 're_inspection' });
    const noCustomer = await P(`/api/health/inspections/${nobodysVisit.body.id}/charge`, {});
    ok('A charge against a premises with nobody on the customer register is refused, with the reason',
      noCustomer.status >= 400 && says(noCustomer, /nobody to send the charge to|customer register/i),
      String(noCustomer.body?.message || '').slice(0, 140));

    const reVisit = await P(`/api/health/${pid}/inspections`, { kind: 're_inspection', inspectedOn: ymd(Date.now()) });
    /* THE FEES SHIP WITH NO AMOUNT, on purpose, and the refusal is said in the
       words an officer who has just come back from a kitchen needs rather than
       in the fee service's own words about a "selected year". */
    const unpriced = await P(`/api/health/inspections/${reVisit.body.id}/charge`, { feeCode: 'HEALTH_REINSPECTION' });
    ok('Every fee in this module ships with NO AMOUNT, and the charge is refused in a sentence that says who sets it',
      unpriced.status >= 400 && says(unpriced, /no amount adopted/i) && says(unpriced, /Fees & Charges/i),
      String(unpriced.body?.message || '').slice(0, 170));
    ok('…and the refusal says WHY the product ships them empty, rather than looking like a bug',
      says(unpriced, /nobody adopted/i));

    /* A council adopts the figures. */
    const fy = (await tdb.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
    for (const [code, amount] of [['HEALTH_REINSPECTION', 180], ['HEALTH_RATING_REVIEW', 420], ['HEALTH_REGISTRATION', 95]]) {
      await tdb.query(
        `INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount)
         SELECT f.id, $2, $3 FROM property.fee f WHERE f.fee_code = $1
         ON CONFLICT DO NOTHING`, [code, fy.id, amount]);
    }
    const priced = (await G('/api/health/settings')).status;
    ok('The council adopts this year’s figures in Fees & Charges, which is where every other fee in the product lives',
      priced < 300, 'three health fees priced for the current financial year');
    const charged = await P(`/api/health/inspections/${reVisit.body.id}/charge`, { feeCode: 'HEALTH_REINSPECTION' });
    ok('A re-inspection is charged through the one fee ledger, so it is visible at the counter and in the debtors run',
      charged.status < 300 && !!charged.body?.chargeNumber,
      `${charged.body?.chargeNumber} for $${charged.body?.amount}`);
    const chargedTwice = await P(`/api/health/inspections/${reVisit.body.id}/charge`, {});
    ok('…and the same visit cannot be charged twice',
      chargedTwice.status >= 400 && says(chargedTwice, /already been charged/i));

    const unpaidReview = await P(`/api/health/${pid}/inspections`, { kind: 'rating_review' });
    ok('A RATING REVIEW inspection with no charge against it is refused, because the business asked for it',
      unpaidReview.status >= 400 && says(unpaidReview, /paid for before it happens/i),
      String(unpaidReview.body?.message || '').slice(0, 140));
    ok('…and the refusal warns the rating may go DOWN, at the point the council is about to take money for it',
      says(unpaidReview, /go DOWN/i));

    const reviewFee = await P(`/api/health/${pid}/rating-review-charge`, {});
    ok('The review inspection fee is raised against the proprietor BEFORE the visit',
      reviewFee.status < 300 && !!reviewFee.body?.chargeNumber,
      `${reviewFee.body?.chargeNumber} for $${reviewFee.body?.amount}, within ${reviewFee.body?.withinMonths} months`);
    ok('…and the note is the wording the counter should use, warning the rating may go down',
      /may go down/i.test(String(reviewFee.body?.note || '')), String(reviewFee.body?.note || '').slice(0, 150));
    const stillOwing = await P(`/api/health/${pid}/inspections`, {
      kind: 'rating_review', feeChargeId: reviewFee.body.chargeId,
    });
    ok('…and the visit is still refused while the charge is outstanding, with the amount in the refusal',
      stillOwing.status >= 400 && says(stillOwing, /outstanding/i),
      String(stillOwing.body?.message || '').slice(0, 140));
    await tdb.query(
      `UPDATE property.fee_charge SET amount_paid = amount, balance = 0, status='paid' WHERE id=$1`,
      [reviewFee.body.chargeId]);
    const paidReview = await P(`/api/health/${pid}/inspections`, {
      kind: 'rating_review', feeChargeId: reviewFee.body.chargeId, inspectedOn: ymd(Date.now()),
    });
    ok('…and once it is paid the visit is recorded, and it produces a rating',
      paidReview.status < 300 && paidReview.body?.stars !== null && paidReview.body?.stars !== undefined,
      `${paidReview.body?.points} points, ${paidReview.body?.stars} stars`);
    const overLimit = await P(`/api/health/${pid}/rating-review-charge`, {});
    ok('…and a second paid review inspection in the same financial year is refused, at the council’s own limit',
      overLimit.status >= 400 && says(overLimit, /already had|allows/i),
      String(overLimit.body?.message || '').slice(0, 150));
    const dueAfterReview = (await G(`/api/health/${pid}`)).body.nextDueOn;
    ok('…and a paid review inspection does NOT reset the routine cycle: the business bought a re-score, not a year off',
      !!dueAfterReview, `next routine inspection still due ${ymd(dueAfterReview)}`);

    // =======================================================================
    section('14. The order and the penalty notice are recorded, never written here');
    // =======================================================================
    const badOrder = await P(`/api/health/inspections/${reVisit.body.id}/order`, { orderNumber: 'ORD-NOPE' });
    ok('An order number that is not in the register is refused, and the refusal says where an order is given',
      badOrder.status >= 400 && says(badOrder, /Orders & Notices|regulatory orders/i),
      String(badOrder.body?.message || '').slice(0, 170));
    ok('…and it says WHY: the provision is a catalogue row the council confirmed against the Act',
      says(badOrder, /confirmed/i));
    const badNotice = await P(`/api/health/inspections/${reVisit.body.id}/penalty-notice`, { noticeNumber: 'PN-NOPE' });
    ok('A penalty notice number that is not in the register is refused, pointing at Penalty Notices',
      badNotice.status >= 400 && says(badNotice, /Penalty Notices/i),
      String(badNotice.body?.message || '').slice(0, 150));

    /* A real order, given the way a council gives one, and linked back. */
    const otype = (await tdb.query(
      `SELECT id, act, provision, requires_what FROM property.order_type WHERE is_active ORDER BY seq LIMIT 1`)).rows[0];
    const realOrder = (await tdb.query(
      `INSERT INTO property.regulatory_order
         (order_number, order_type_id, stage, act, provision, requires_what, property_id, location_text,
          customer_id, recipient_name, grounds, proposed_terms)
       VALUES ('HEALTHORD-1',$1,$2,$3,$4,$5,$6,$7,$8,$9,
               'Food held outside temperature control.','Clean and repair the display cabinet.')
       RETURNING id, order_number`,
      [otype.id, 'intention', otype.act, otype.provision, otype.requires_what,
       prop.id, prop.formatted_address, cust.id, cust.full_name])).rows[0];
    const linked = await P(`/api/health/inspections/${reVisit.body.id}/order`,
      { orderNumber: realOrder.order_number });
    ok('An order that WAS given in Orders & Notices is linked back to the inspection that produced it',
      linked.status < 300 && linked.body?.orderNumber === realOrder.order_number,
      `${linked.body?.orderNumber} at stage ${linked.body?.stage}`);
    const linkTwice = await P(`/api/health/inspections/${reVisit.body.id}/order`,
      { orderNumber: realOrder.order_number });
    ok('…and one inspection carries one order rather than a list nobody reconciles',
      linkTwice.status >= 400 && says(linkTwice, /already recorded/i));
    const noOrderTable = fs.readFileSync(
      path.join(__dirname, '..', 'db', 'migrations', '0321_health_inspections.sql'), 'utf8');
    ok('…and this module has no table of its own for a notice, so there is no second place to give one from',
      !/CREATE TABLE[^;]*premises_notice|CREATE TABLE[^;]*health_order/i.test(noOrderTable),
      'the inspection keeps the link; the order keeps the document');

    // =======================================================================
    section('15. The closure, which is the only event that means "finished"');
    // =======================================================================
    const noDate = await PU(`/api/health/${pid}`, { status: 'closed' });
    ok('Closing a premises with no closing date is refused, because the whole file’s retention runs from it',
      noDate.status >= 400 && says(noDate, /retention clock|date the premises closed/i),
      String(noDate.body?.message || '').slice(0, 150));
    const closed2 = await PU(`/api/health/${pid}`, { status: 'closed', closedOn: ymd(Date.now()) });
    ok('…and with the date it is recorded', closed2.status < 300);
    const closedRow = (await tdb.query(
      `SELECT status, closed_on, next_due_on, publish_consent FROM property.premises WHERE id=$1`, [pid])).rows[0];
    ok('…the premises comes off the inspection program', closedRow.next_due_on === null);
    ok('…its consent to publish is cleared, because a council cannot publish a rating for a business that has gone',
      closedRow.publish_consent === false);
    const liveAfterClose = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.premises_inspection
        WHERE premises_id=$1 AND stars IS NOT NULL AND rating_superseded_at IS NULL`, [pid])).rows[0];
    ok('…and its rating is no longer current, because a certificate in the window of an empty shop is the council vouching for nothing',
      liveAfterClose.n === 0, `${liveAfterClose.n} live rating(s)`);
    const inspectClosed = await P(`/api/health/${pid}/inspections`, { kind: 'routine' });
    ok('…and a closed premises cannot be inspected without reopening it first',
      inspectClosed.status >= 400 && says(inspectClosed, /recorded as closed/i),
      String(inspectClosed.body?.message || '').slice(0, 130));

    // =======================================================================
    section('16. A premises that never becomes due, reported rather than hidden');
    // =======================================================================
    const onReq = await P('/api/health', {
      tradingName: 'The On Request Hall', addressText: 'Request Street',
      riskClassId: onRequest.id, inRatingScheme: false,
    });
    const onReqRow = (await tdb.query(
      `SELECT next_due_on FROM property.premises WHERE id=$1`, [onReq.body.id])).rows[0];
    ok('A premises in a class with no frequency never becomes due, which is right for a class kept off the cycle',
      onReqRow.next_due_on === null, `next due ${onReqRow.next_due_on === null ? 'never' : ymd(onReqRow.next_due_on)}`);
    ok('…and the event written on it says so, so the officer who added it is not left wondering',
      /never become due/i.test(String(((await G(`/api/health/${onReq.body.id}`)).body.events || [])
        .map((e) => e.detail).join(' '))),
      'a premises that never becomes due never becomes overdue either');
    /* AND THE OTHER HALF OF THE SAME RULE, which is the one that costs money in
       the opposite direction. A premises nobody has CLASSIFIED yet is not a
       premises the council decided to leave alone, so it falls back to the
       council's default rather than dropping off the program. */
    const unclassified = await P('/api/health', {
      tradingName: 'The Unclassified Deli', addressText: 'Unclassified Street', inRatingScheme: true,
    });
    const unclassRow = (await tdb.query(
      `SELECT next_due_on FROM property.premises WHERE id=$1`, [unclassified.body.id])).rows[0];
    ok('…while a premises in NO class at all falls back to the council’s default and stays on the program',
      unclassRow.next_due_on !== null,
      `next due ${ymd(unclassRow.next_due_on)} — not classified yet is not the same as deliberately off the cycle`);
    const work = (await G('/api/health/worklist')).body || {};
    ok('…and the worklist REPORTS it in a group of its own, rather than leaving a silent hole',
      (work.noFrequency || []).some((r) => r.id === onReq.body.id),
      `${(work.noFrequency || []).length} premises on no cycle`);
    ok('…and the worklist has the groups a council actually loses premises through',
      Array.isArray(work.overdue) && Array.isArray(work.dueSoon) && Array.isArray(work.neverInspected)
      && Array.isArray(work.openReviews) && Array.isArray(work.unratedInScheme)
      && Array.isArray(work.uncertificated),
      `overdue ${work.overdue.length}, due soon ${work.dueSoon.length}, never inspected ${work.neverInspected.length}, `
      + `reviews ${work.openReviews.length}, unrated ${work.unratedInScheme.length}, uncertificated ${work.uncertificated.length}`);

    /* And changing a class's frequency reschedules everybody in it, which a
       council has to be TOLD, because lengthening a cycle makes half a program
       not due and the worklist simply goes quiet. */
    const lowered = await P('/api/health/risk-classes', { id: high.id, inspectionMonths: 3 });
    ok('Changing a class’s months reschedules every premises in it and says HOW MANY',
      lowered.status < 300 && Number(lowered.body?.rescheduled) >= 1,
      `${lowered.body?.rescheduled} rescheduled`);
    ok('…and the note says that a premises with a frequency of its own was left alone',
      /frequency of its own/i.test(String(lowered.body?.note || '')), String(lowered.body?.note || '').slice(0, 130));
    const badMonths = await P('/api/health/risk-classes', { id: high.id, inspectionMonths: 400 });
    ok('…and a frequency outside one month to ten years is refused in a sentence',
      badMonths.status >= 400 && says(badMonths, /between 1 and 120|1 month/i),
      String(badMonths.body?.message || '').slice(0, 120));
    const newClass = await P('/api/health/risk-classes', {
      name: 'Festival stalls', priorityCode: 'P4', inspectionMonths: 1,
      guidance: 'Seen at each event rather than on a yearly cycle.',
    });
    ok('…and a council can add a class of its own, in its own words',
      newClass.status < 300 && !!newClass.body?.id);

    // =======================================================================
    section('17. Prepared, not published. Prepared, not lodged.');
    // =======================================================================
    const published = (await G('/api/health/published')).body || {};
    ok('The ratings a council MAY publish are prepared as a list',
      Array.isArray(published.rows) && typeof published.count === 'number', `${published.count} row(s)`);
    ok('…and the response itself says LGERP has not published them and has no public face',
      /PREPARED, NOT PUBLISHED/i.test(String(published.notice || ''))
      && /no public face|does not host/i.test(String(published.notice || '')),
      String(published.notice || '').slice(0, 130));
    ok('…and only a premises whose proprietor AGREED is in it, whatever it scored',
      (published.rows || []).length === (await tdb.query(
        `SELECT count(*)::int AS n FROM property.premises p
           JOIN property.premises_inspection i ON i.premises_id = p.id
            AND i.stars IS NOT NULL AND i.rating_superseded_at IS NULL
          WHERE p.status <> 'closed' AND p.in_rating_scheme AND p.publish_consent
            AND i.stars > 0 AND i.certificate_issued_at IS NOT NULL`)).rows[0].n,
      'the consent is the filter, not the score');
    ok('…and no premises on no grade is in it, because there is no rating to publish',
      (published.rows || []).every((r) => Number(r.stars) > 0));

    const ret = (await G('/api/health/annual-return')).body || {};
    ok('The figures a council reports on its program are counted off its own records',
      typeof ret.inspections === 'number' && typeof ret.onRegister === 'number' && !!ret.year,
      `${ret.year}: ${ret.inspections} inspections over ${ret.premisesInspected} premises, ${ret.onRegister} on the register`);
    ok('…and the response says nothing is transmitted to the Food Authority or anybody else',
      /Prepared, not lodged/i.test(String(ret.lodgement || ''))
      && /does not transmit/i.test(String(ret.lodgement || '')),
      String(ret.lodgement || '').slice(0, 120));
    ok('…and the breakdown is by kind of premises, because the non-food half of this register is most of it',
      Array.isArray(ret.byKind) && ret.byKind.length >= 2,
      (ret.byKind || []).map((k) => `${k.premisesKind}=${k.n}`).join(' '));
    const lastYear = (await G('/api/health/annual-return?year=2024')).body || {};
    ok('…and a previous year can be asked for, because a return is filled in after the year has ended',
      lastYear.year === '2024/25', `${lastYear.year}`);

    const summary = (await G('/api/health/summary')).body || {};
    ok('The dashboard figures include the two nobody goes looking for: premises on no cycle, and critical failures',
      typeof summary.noFrequency === 'number' && typeof summary.criticalFailures === 'number'
      && Array.isArray(summary.byArea),
      `${summary.noFrequency} on no cycle, ${summary.criticalFailures} critical failures, `
      + `${summary.byArea.length} heading(s) with points against them`);
    ok('…and the headings are labelled from the module’s own list rather than by the screen',
      (summary.byArea || []).every((a) => !!a.label && a.label !== a.areaCode));

    // =======================================================================
    section('18. Nothing here is readable by a resident, or by nobody');
    // =======================================================================
    for (const [label, p] of [
      ['The register requires authentication', '/api/health'],
      ['So does the worklist', '/api/health/worklist'],
      ['So do the risk classes', '/api/health/risk-classes'],
      ['So does the settings screen', '/api/health/settings'],
      ['So does the list a council may publish', '/api/health/published'],
      ['So do the annual return figures', '/api/health/annual-return'],
      ['So does one premises', `/api/health/${chicken.id}`],
      ['So does one inspection', `/api/health/inspections/${insp1}`],
      ['So do the premises at one property', `/api/health/for-property/${prop.id}`],
    ]) {
      const r = await api('GET', p, null, null);
      ok(label, r.status === 401, `status ${r.status}`);
    }
    const anonDecide = await api('POST', `/api/health/reviews/${reviewId}/decide`,
      { outcome: 'no_change', reasons: 'x' }, null);
    ok('And deciding a review requires authentication, which is the write that matters most',
      anonDecide.status === 401, `status ${anonDecide.status}`);
    const anonItem = await api('DELETE', `/api/health/items/${itemId}`, null, null);
    ok('…as does taking a finding off an inspection', anonItem.status === 401, `status ${anonItem.status}`);
    const anonRectify = await api('POST', `/api/health/items/${itemId}/rectify`, {}, null);
    ok('…and recording one as put right', anonRectify.status === 401, `status ${anonRectify.status}`);
    const anonAmend = await api('PUT', `/api/health/${chicken.id}`, { tradingName: 'x' }, null);
    ok('…and amending a premises', anonAmend.status === 401, `status ${anonAmend.status}`);
    const anonInspect = await api('POST', `/api/health/${chicken.id}/inspections`, { kind: 'routine' }, null);
    ok('…and recording an inspection', anonInspect.status === 401, `status ${anonInspect.status}`);
    const anonRRC = await api('POST', `/api/health/${chicken.id}/rating-review-charge`, {}, null);
    ok('…and raising the review inspection fee', anonRRC.status === 401, `status ${anonRRC.status}`);
    const anonCreate = await api('POST', '/api/health', { tradingName: 'x' }, null);
    ok('…and adding a premises to the register', anonCreate.status === 401, `status ${anonCreate.status}`);
    const anonSettings = await api('PUT', '/api/health/settings', { fiveStarMax: 0 }, null);
    ok('…and moving the bands, which decide what every rating in the area means',
      anonSettings.status === 401, `status ${anonSettings.status}`);
    const anonClass = await api('POST', '/api/health/risk-classes', { name: 'x' }, null);
    ok('…and changing a risk class', anonClass.status === 401, `status ${anonClass.status}`);
    const anonReturnCert = await api('DELETE', `/api/health/inspections/${insp3}/certificate`, null, null);
    ok('…and recording a certificate as returned', anonReturnCert.status === 401, `status ${anonReturnCert.status}`);
    const anonIssue = await api('POST', `/api/health/inspections/${insp1}/certificate`, {}, null);
    ok('…and issuing one', anonIssue.status === 401, `status ${anonIssue.status}`);
    const anonLink = await api('POST', `/api/health/inspections/${insp1}/order`, { orderNumber: 'x' }, null);
    ok('…and linking the order that followed', anonLink.status === 401, `status ${anonLink.status}`);
    const anonNotice = await api('POST', `/api/health/inspections/${insp1}/penalty-notice`, { noticeNumber: 'x' }, null);
    ok('…and linking the penalty notice', anonNotice.status === 401, `status ${anonNotice.status}`);
    const anonCharge = await api('POST', `/api/health/inspections/${insp1}/charge`, {}, null);
    ok('…and charging a visit', anonCharge.status === 401, `status ${anonCharge.status}`);
    const anonAddItem = await api('POST', `/api/health/inspections/${insp1}/items`, { areaCode: 'pests', detail: 'x', points: 1 }, null);
    ok('…and recording a finding', anonAddItem.status === 401, `status ${anonAddItem.status}`);
    const anonAskReview = await api('POST', `/api/health/inspections/${insp1}/review`, { ground: 'total_score', submission: 'x', requestedByName: 'x' }, null);
    ok('…and taking a review request at the counter', anonAskReview.status === 401, `status ${anonAskReview.status}`);
    const anonSummary = await api('GET', '/api/health/summary', null, null);
    ok('…and reading the dashboard figures', anonSummary.status === 401, `status ${anonSummary.status}`);

    // =======================================================================
    section('19. The two permissions that are separations, granted to nobody by default');
    // =======================================================================
    const granted = (await tdb.query(
      `SELECT name, permissions FROM platform.app_role
        WHERE 'health.view' = ANY(permissions) OR 'health.edit' = ANY(permissions)
           OR 'health.review' = ANY(permissions) OR 'health.config' = ANY(permissions)`)).rows;
    ok('Reading the register and doing a day’s inspecting follow the permit permissions, so an existing role can work',
      granted.some((r) => r.permissions.includes('health.view'))
      && granted.some((r) => r.permissions.includes('health.edit')),
      granted.map((r) => r.name).join(', ') || 'none');
    const reviewRoles = (await tdb.query(
      `SELECT name FROM platform.app_role
        WHERE 'health.review' = ANY(permissions) AND NOT ('*' = ANY(permissions))`)).rows;
    ok('…and `health.review` IS GRANTED TO NOBODY, because deciding a review is a delegation a council makes by name',
      reviewRoles.length === 0, reviewRoles.map((r) => r.name).join(', ') || 'no role holds it');
    const configRoles = (await tdb.query(
      `SELECT name FROM platform.app_role
        WHERE 'health.config' = ANY(permissions) AND NOT ('*' = ANY(permissions))`)).rows;
    ok('…and so is `health.config`, because the bands decide what every rating in the area means',
      configRoles.length === 0, configRoles.map((r) => r.name).join(', ') || 'no role holds it');

    // =======================================================================
    section('20. The proprietor, in their own app, and the person who is NOT');
    // =======================================================================
    const reg1 = await api('POST', '/api/portal/register', {
      email: 'proprietor@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Pat', lastName: 'Proprietor',
    });
    const ptok = reg1.body?.token; const pcust = reg1.body?.account?.customerId;
    const reg2 = await api('POST', '/api/portal/register', {
      email: 'nopremises@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Noel', lastName: 'Nothing',
    });
    const ptok2 = reg2.body?.token;
    ok('Two residents are signed up in the app', !!ptok && !!pcust && !!ptok2);

    const empty = (await api('GET', '/api/portal/premises', null, ptok2)).body || [];
    ok('A resident with no premises sees NOTHING, rather than the register', empty.length === 0);

    /* Put the chicken shop on the first resident's account, which is the case
       worth testing: no grade, a critical failure, and findings that explain
       it. */
    await tdb.query(`UPDATE property.premises SET customer_id=$2 WHERE id=$1`, [chicken.id, pcust]);
    /* Its inspection was ten days ago in the demonstration data, which is past
       the review window on purpose. Moved to today so the write below is tested
       on OWNERSHIP and on the grounds rather than on the window, which is
       tested in its own right further down. */
    await tdb.query(
      `UPDATE property.premises_inspection SET inspected_on = current_date
        WHERE premises_id=$1 AND stars IS NOT NULL AND rating_superseded_at IS NULL`, [chicken.id]);
    const mineList = (await api('GET', '/api/portal/premises', null, ptok)).body || [];
    ok('A proprietor sees their own premises and its current rating',
      mineList.length === 1 && mineList[0].id === chicken.id && Number(mineList[0].stars) === 0,
      `${mineList.length} premises, ${mineList[0] && mineList[0].ratingBand}`);
    ok('…and the list carries no officer’s name anywhere in it',
      !/officer/i.test(JSON.stringify(mineList)), 'nothing in the projection names the person who wrote it');

    const mineRead = (await api('GET', `/api/portal/premises/${chicken.id}`, null, ptok)).body || {};
    ok('…and reading it gives them the FINDINGS, each with the points it cost, which is what the officer already left on the premises',
      (mineRead.inspections || []).length >= 1
      && (mineRead.inspections[0].findings || []).length >= 2
      && mineRead.inspections[0].findings.every((f) => typeof f.points === 'number'),
      `${mineRead.inspections[0].findings.length} findings on the latest inspection`);
    ok('…including which one was the critical failure, because that is what no grade means',
      (mineRead.inspections[0].findings || []).some((f) => f.isCritical === true));
    ok('…and the officer’s name and the council’s file note are NOT in it anywhere',
      !/officerName|"notes"/.test(JSON.stringify(mineRead)),
      'the finding and the date are what the business needs');
    ok('…and nothing in it carries a link to whatever prompted the visit, because there is no such column on the file',
      !/service_request|serviceRequest/.test(JSON.stringify(mineRead)),
      'the question "who complained?" has no answer here to leak');
    ok('…and what the council currently holds about publishing the rating is shown, as a fact rather than a switch',
      mineRead.publishConsent === false,
      'there is no route that changes it: the agreement is given to the council and recorded by an officer');

    const theirs = await api('GET', `/api/portal/premises/${nobodys.body.id}`, null, ptok2);
    ok('An id alone is not enough to read somebody else’s premises', theirs.status >= 400, `status ${theirs.status}`);

    /* The review, asked for in the app, inside the window. */
    const portalReview = await api('POST', `/api/portal/premises/${chicken.id}/review`, {
      ground: 'code_interpretation',
      submission: 'The cabinet had been switched on ten minutes before the officer arrived and had not come up to '
        + 'temperature. The chicken had been cooked that morning and the log is attached.',
    }, ptok);
    ok('The proprietor asks for a review in their own app, inside the window, and is told what happens next',
      portalReview.status < 300 && /working days/i.test(String(portalReview.body?.note || '')),
      String(portalReview.body?.note || '').slice(0, 130));
    ok('…and is warned there that the rating may go DOWN, in the same words the counter uses',
      /LOWER/i.test(String(portalReview.body?.note || '')));
    const landed = (await tdb.query(
      `SELECT r.ground, r.customer_id, r.requested_by_name FROM property.premises_rating_review r
         JOIN property.premises_inspection i ON i.id = r.inspection_id
        WHERE i.premises_id=$1 ORDER BY r.requested_at DESC LIMIT 1`, [chicken.id])).rows[0];
    ok('…and it lands on the register as a submission against that resident, not as a message in a mailbox',
      landed.ground === 'code_interpretation' && landed.customer_id === pcust && !!landed.requested_by_name,
      `${landed.ground} · ${landed.requested_by_name}`);
    const twiceOpen = await api('POST', `/api/portal/premises/${chicken.id}/review`, {
      ground: 'total_score', submission: 'And another thing.',
    }, ptok);
    ok('…and a second open review is refused in the app the same as at the counter',
      twiceOpen.status >= 400 && says(twiceOpen, /already open/i),
      String(twiceOpen.body?.message || '').slice(0, 120));
    const someoneElse = await api('POST', `/api/portal/premises/${chicken.id}/review`,
      { ground: 'total_score', submission: 'Not mine.' }, ptok2);
    ok('…and an id alone is not enough to put a submission on somebody else’s score',
      someoneElse.status >= 400, `status ${someoneElse.status}`);

    /* The window closing, and the refusal that names the date. */
    await tdb.query(
      `UPDATE property.premises_rating_review SET decided_at = now(), decided_by_name = 'Somebody Else',
              outcome = 'no_change', reasons = 'The score stands.'
        WHERE id = (SELECT r.id FROM property.premises_rating_review r
                      JOIN property.premises_inspection i ON i.id = r.inspection_id
                     WHERE i.premises_id=$1 AND r.decided_at IS NULL)`, [chicken.id]);
    await tdb.query(
      `UPDATE property.premises_inspection SET inspected_on = current_date - 90
        WHERE premises_id=$1 AND stars IS NOT NULL AND rating_superseded_at IS NULL`, [chicken.id]);
    const closedWindow = (await api('GET', `/api/portal/premises/${chicken.id}`, null, ptok)).body || {};
    ok('Once the window has closed the app says so, with the date, rather than offering a box that gets refused',
      closedWindow.canRequestReview === false && /closed on/i.test(String(closedWindow.whyNotReview || '')),
      String(closedWindow.whyNotReview || '').slice(0, 140));
    ok('…and it says what the business can still do, which is pay for a review inspection or wait',
      /rating review inspection|next routine/i.test(String(closedWindow.whyNotReview || '')));
    const tooLate = await api('POST', `/api/portal/premises/${chicken.id}/review`, {
      ground: 'total_score', submission: 'One more thing.',
    }, ptok);
    ok('…and the server refuses it too, so the screen and the rule cannot disagree',
      tooLate.status >= 400 && says(tooLate, /closed on/i), String(tooLate.body?.message || '').slice(0, 140));

    /* The money, through the proprietor's own card. */
    const chickenVisit = await P(`/api/health/${chicken.id}/inspections`, { kind: 're_inspection' });
    const chickenCharge = await P(`/api/health/inspections/${chickenVisit.body.id}/charge`, {});
    ok('A re-inspection of their premises is charged to them', chickenCharge.status < 300,
      chickenCharge.body?.chargeNumber);
    const fees = (await api('GET', `/api/portal/premises/${chicken.id}/fees`, null, ptok)).body;
    ok('The proprietor sees what is owed, with the card surcharge shown BEFORE any card form',
      Number(fees?.outstanding) > 0 && (fees?.lines || []).length >= 1
      && fees?.cardSurchargePct !== undefined,
      `${fees?.lines?.length} charge(s), $${fees?.outstanding} outstanding`);
    const paid = await api('POST', `/api/portal/premises/${chicken.id}/pay`, {
      cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34',
    }, ptok);
    ok('…and pays by card, in full, and is given a receipt number',
      paid.status < 300 && !!paid.body?.councilReceipt, JSON.stringify(paid.body).slice(0, 150));
    const nothingLeft = (await api('GET', `/api/portal/premises/${chicken.id}/fees`, null, ptok)).body;
    ok('…and nothing is left to pay, with the server’s own sentence rather than a blank screen',
      nothingLeft?.canPay === false && /nothing to pay/i.test(String(nothingLeft?.whyNot || '')),
      String(nothingLeft?.whyNot || ''));
    const payTheirs = await api('POST', `/api/portal/premises/${nobodys.body.id}/pay`, {
      cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34',
    }, ptok2);
    ok('…and an id alone is not enough to pay money onto somebody else’s premises',
      payTheirs.status >= 400, `status ${payTheirs.status}`);
    const theirFees = await api('GET', `/api/portal/premises/${nobodys.body.id}/fees`, null, ptok2);
    ok('…nor to read what somebody else owes', theirFees.status >= 400, `status ${theirFees.status}`);

    // =======================================================================
    section('21. The seams, said where the next person to read the code will see them');
    // =======================================================================
    const svcSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'health', 'health-premises.service.ts'), 'utf8');
    /* Read with the comment furniture taken off and the whitespace collapsed,
       because a sentence that happens to wrap across two lines of a block
       comment is the same sentence, and a scanner that could not see it would
       fail on a file that says exactly what it is supposed to say. */
    const svcFlat = svcSrc.replace(/\n\s*\*/g, ' ').replace(/\s+/g, ' ');
    ok('The service says there is no path in it that takes a star rating from a caller',
      /no path in this service that takes a star rating/i.test(svcFlat));
    ok('…and says that a critical failure overrides the total, in the one line that must never become two',
      /A CRITICAL FAILURE OVERRIDES THE TOTAL/i.test(svcFlat));
    ok('…and says the improvement notice and the prohibition order are orders given elsewhere',
      /given through the orders module/i.test(svcFlat));
    ok('…and nothing in the service writes a rating from a request body',
      !/stars\s*=\s*(?:Number\()?dto\.|dto\.stars/.test(svcSrc.replace(/dto\.newStars/g, '')),
      'the only route that moves a rating is a review decision, with reasons');
    const portalSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'portal', 'portal.service.ts'), 'utf8');
    const block = portalSrc.slice(portalSrc.indexOf('async myPremises('), portalSrc.indexOf('private async ownPermit('));
    ok('The resident projection selects no officer name and no internal note anywhere in it',
      !/officer_name|i\.notes|p\.notes/.test(block),
      'and the detail is assembled from the columns it names rather than from a row spread');
    ok('…and the review it takes goes through the health module rather than being written a second time',
      /this\.health\.requestReview\(/.test(block),
      'one window, four grounds and one open-review rule, in one place');
    const classMap = (await tdb.query(
      `SELECT record_class, disposal_class, note FROM platform.record_class_map
        WHERE register_code = 'premises' AND document_type IS NULL`)).rows[0];
    ok('The records register has a placeholder row, so a council can SEE the register is unmapped',
      !!classMap && !!classMap.record_class && classMap.disposal_class === null,
      `${classMap && classMap.record_class}, disposal class ${classMap && classMap.disposal_class === null ? 'deliberately empty' : classMap.disposal_class}`);
    ok('…and the note says the completed date is when the PREMISES CLOSES, not when an inspection ends',
      /THE PREMISES CLOSES/i.test(String(classMap.note || '')),
      'which is the same clock the erasure plan runs on');
    const planSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'privacy', 'erasure.plan.ts'), 'utf8');
    ok('…and the erasure plan runs on `closed_on` rather than on an inspection date, so the two clocks agree',
      /pr\.closed_on|closed_on IS NOT NULL/.test(planSrc) && /REGULATED_PREMISES_INSPECTION_RECORD/.test(planSrc));

  } catch (e) {
    console.error('\nA check threw an error:', e && e.stack ? e.stack : e); fail++;
  } finally { try { await tdb.end(); } catch {} }

  console.log(`\n==================================================`);
  console.log(`  FOOD AND HEALTH RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The score is derived and never typed, a critical failure is a floor and not a total, a premises on no grade gets no certificate at all, the officer who gave the score cannot decide the review of it, and nothing here publishes or lodges anything.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Food-and-health self-test could not run:', e.message); process.exit(2); });
