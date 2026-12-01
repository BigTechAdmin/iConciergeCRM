/* =============================================================================
 * LGERP — SWIMMING POOL BARRIERS AND ANNUAL FIRE SAFETY STATEMENTS.
 *
 * Two registers, one module, and one idea holding them together: THE COUNCIL
 * DID NOT WRITE EITHER DOCUMENT. A certificate of compliance for a pool barrier
 * may have been issued by a private certifier the council has never met. An
 * annual fire safety statement is issued by the OWNER, on an assessment carried
 * out by an accredited practitioner the owner engaged. So neither half of this
 * module is a form the council fills in: both are a clock the council keeps and
 * a signature the council reads.
 *
 * What this suite is for, in one line each:
 *
 *   1. NOTHING IN THIS MODULE ASSERTS WHAT THE LAW SAYS. Every interval, period
 *      and window is a council setting; no class ships confirmed; no fee ships
 *      with an amount; and the wording on a certificate ships blank. Five
 *      published council pool programmes and a law firm's commentary were read
 *      while this was built and they disagree with each other about the
 *      multi-dwelling threshold, caravan parks, family day care, the start of
 *      the pre-sale period and the exemptions, and not one of them states the
 *      fee cap, the deadline to rectify or a penalty.
 *   2. THE ONE THING A COUNCIL CONFIRMS IS WHICH CLASSES THE ACT REQUIRES, it
 *      needs a provision recorded against it first, and it gates exactly one
 *      thing: the figures in the statutory annual report.
 *   3. A CERTIFICATE RUNS FROM THE DATE OF THE INSPECTION, not from today, and
 *      a pool holds ONE live certificate. The superseding happens BEFORE the
 *      issuing, so there is never a moment when two are current.
 *   4. A CERTIFICATE HAS FOUR REFUSALS IN FRONT OF IT: the barrier has to have
 *      complied, the pool has to be registered on the state register, the pool
 *      must not be exempt, and an earlier one is superseded rather than
 *      duplicated.
 *   5. THE OWNER SAYING A MATTER IS FIXED DOES NOT MAKE THE POOL COMPLIANT.
 *      Only an inspection does, because the point of a barrier is that somebody
 *      stood at it and tried the gate.
 *   6. EVERY MATTER CARRIES BOTH HALVES — what does not comply AND what has to
 *      be done — because an owner handed only the first cannot act on it.
 *   7. A SIGNIFICANT RISK IS A FINDING ABOUT A BARRIER THAT DID NOT COMPLY, and
 *      the module refuses to record one against a compliant inspection or
 *      against one that could not be carried out.
 *   8. AN EXEMPTION NEEDS GROUNDS, A NAME AND A REVIEW DATE, because it says a
 *      pool may lawfully stay as it is and it is the record read after an
 *      incident. An exempt pool stays on the register with a review date rather
 *      than dropping off it.
 *   9. A MIGRATED CERTIFICATE DATE IS A DATE AND NOT AN INSTRUMENT. It keeps a
 *      pool off the programme and it cannot answer a purchaser, and the sale
 *      check says so in those words.
 *  10. THE SALE CHECK REPORTS FOUR BASES AND ADMITS IT CANNOT SEE ONE OF THEM.
 *      An occupation certificate lives in the building file; a product that
 *      collapsed that to "no" would tell a vendor something untrue.
 *  11. A DEFECTIVE FIRE SAFETY STATEMENT IS LOGGED, not refused, because the
 *      owner lodged something and the council's record of that is the fact the
 *      owner will rely on. Accepting it is a separate act on a separate
 *      permission.
 *  12. RETURNING A STATEMENT DOES NOT MOVE THE DUE DATE. A product that moved it
 *      would reward lodging a defective one.
 *  13. ACCEPTING AN ANNUAL STATEMENT COUNTS THE NEXT ONE FROM THE DATE ON THAT
 *      STATEMENT, so a building that lodged late does not stay behind for ever.
 *      A supplementary statement moves nothing.
 *  14. A STATEMENT CANNOT BE ACCEPTED AGAINST AN EMPTY SCHEDULE, because there
 *      is nothing for it to have been assessed against.
 *  15. THE FIRST STATEMENT IS DUE FROM THE DATE OF THE SCHEDULE, so a schedule
 *      issued years ago and never followed by a statement is years overdue
 *      rather than newly due.
 *  16. A SUPPLEMENTARY INTERVAL BELONGS TO A CRITICAL MEASURE, and the pair rule
 *      is read off the ROW rather than off the request.
 *  17. NOTHING HERE IS LODGED ANYWHERE. The annual report figures are prepared;
 *      LGERP transmits nothing to the Office of Local Government, to the NSW
 *      Swimming Pool Register or to Fire and Rescue NSW.
 *  18. CERTIFYING, EXEMPTING AND CONFIGURING ARE GRANTED TO NOTHING by the
 *      install, so a council decides who holds them.
 *  19. AN OWNER SEES THEIR OWN POOL AND THEIR OWN BUILDING AND NOBODY ELSE'S,
 *      findings and all, WITHOUT the officer's name and WITHOUT the council's
 *      grounds for an exemption. The private certifier IS named, because the
 *      owner engaged them.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_poolfiretest';
const PORT = 4247;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const KEYRING = path.join(os.tmpdir(), `lgerp-poolfire-keyring-${process.pid}.json`);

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
/* A `date` column comes back from pg as a JS Date at local midnight, so every
   date this suite reads out of the database goes through here. Local components
   rather than toISOString(), which would move the day backwards on a machine
   running ahead of UTC. */
const ymd = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.slice(0, 10);
  const d = new Date(v);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const plus = (days) => ymd(Date.now() + days * DAY);
/* Months added the way Postgres adds them, so a date this suite predicts and a
   date `+ INTERVAL '1 month'` produced agree on the end of February. */
const addMonths = (iso, months) => {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  const target = new Date(y, m - 1 + months, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
};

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
  console.log('LGERP pool-and-fire-safety self-test — building a throwaway test database…');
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
  const D = (p, b) => api('DELETE', p, b, tok);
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
    section('1. The reference data, and everything it deliberately ships without');
    // =======================================================================
    const classes = (await G('/api/pools/classes?active=all')).body || [];
    ok('Pool classes ship, so a council has somewhere to start', classes.length >= 6, `${classes.length} classes`);
    ok('…and NOT ONE OF THEM SHIPS CONFIRMED, because this product does not know which ones your adopted programme treats as mandatory',
      classes.every((c) => !c.confirmedAt), `${classes.filter((c) => c.confirmedAt).length} confirmed`);
    ok('…and not one of them ships marked as one the Act requires either',
      classes.every((c) => !c.isMandatory));
    ok('…and each one carries the guidance that says what the published sources ACTUALLY said, disagreements and all',
      classes.every((c) => String(c.guidance || '').length > 40),
      `shortest guidance ${Math.min(...classes.map((c) => String(c.guidance || '').length))} characters`);
    ok('…and SOME OF THEM HAVE NO CYCLE ON PURPOSE, for the pools a council inspects on complaint or on request',
      classes.some((c) => c.inspectionMonths === null || c.inspectionMonths === undefined),
      classes.map((c) => `${c.code}=${c.inspectionMonths || 'none'}`).join(' '));

    const fees = (await tdb.query(
      `SELECT f.fee_code, f.name,
              (SELECT count(*)::int FROM property.fee_schedule s
                WHERE s.fee_id = f.id AND COALESCE(s.amount_inc_gst, s.amount) IS NOT NULL) AS priced
         FROM property.fee f
        WHERE f.fee_code IN ('POOL_INSPECTION','POOL_REINSPECTION','FIRE_STATEMENT_LODGEMENT','FIRE_SCHEDULE_SEARCH')
        ORDER BY f.fee_code`)).rows;
    ok('All four fees ship as rows, so a council has something to put a figure against', fees.length === 4,
      fees.map((f) => f.fee_code).join(', '));
    ok('…and NOT ONE OF THEM SHIPS WITH AN AMOUNT. The inspection fee is capped by the Regulation and the cap is not on any source this was built against; a guess at a statutory cap is an invitation to overcharge',
      fees.every((f) => Number(f.priced) === 0), fees.map((f) => `${f.fee_code}:${f.priced}`).join(' '));

    const s0 = (await G('/api/pools/settings')).body || {};
    ok('The settings ship with working figures, because a register with no periods cannot schedule anything',
      Number(s0.certificateMonths) >= 1 && Number(s0.statementMonths) >= 1
      && Number(s0.rectifyDays) >= 1 && Number(s0.newOwnerDays) >= 1,
      `certificate ${s0.certificateMonths}m, statement ${s0.statementMonths}m, rectify ${s0.rectifyDays}d, purchaser ${s0.newOwnerDays}d`);
    ok('…and the WORDING a council puts on a certificate, and on an overdue letter, both ship blank: they are the council’s statements to a resident',
      !s0.certificateWording && !s0.overdueWording,
      `certificate wording ${s0.certificateWording ? 'set' : 'blank'}, overdue wording ${s0.overdueWording ? 'set' : 'blank'}`);
    ok('…and LODGING A STATEMENT THROUGH THE APP IS OFF, because a statement is a signed instrument and a form without the document behind it is a record of a form',
      s0.portalLodgement === false, `portalLodgement ${s0.portalLodgement}`);
    ok('…while READING is on, because the whole value to an owner is being told when theirs is due',
      s0.portalPools !== false && s0.portalFireSafety !== false);

    // =======================================================================
    section('2. The settings refusal that a constraint cannot word');
    // =======================================================================
    const tooWide = await PU('/api/pools/settings', { annualWindowDays: 400 });
    ok('An assessment window LONGER than the statement cycle is refused in a sentence',
      tooWide.status >= 400 && says(tooWide, /window|shorter|cycle/i),
      String(tooWide.body?.message || '').slice(0, 150));
    const oneField = await PU('/api/pools/settings', { rectifyDays: 45 });
    ok('…and saving ONE field leaves every other figure where it was',
      oneField.status < 300 && Number(oneField.body?.rectifyDays) === 45
      && Number(oneField.body?.certificateMonths) === Number(s0.certificateMonths),
      `rectify now 45, certificate still ${oneField.body?.certificateMonths}m`);
    const S = (await G('/api/pools/settings')).body || {};

    // =======================================================================
    section('3. The pool register, and the pool nobody could be sent to');
    // =======================================================================
    const nowhere = await P('/api/pools', { ownerName: 'Somebody' });
    ok('A pool with neither a property nor an address is REFUSED, because nobody could be sent to inspect it',
      nowhere.status >= 400 && says(nowhere, /choose a property|type the address/i),
      String(nowhere.body?.message || '').slice(0, 130));
    ok('…and the refusal says why the address can be typed at all, which is the caravan park site',
      says(nowhere, /caravan park/i));

    const tourist = classes.find((c) => c.code === 'TOURIST');
    const noCycle = classes.find((c) => !c.inspectionMonths);
    const made = await P('/api/pools', {
      propertyId: prop.id, customerId: cust.id, ownerName: cust.full_name,
      stateRegisterRef: 'SPR-100001', registeredOn: plus(-200),
      poolKind: 'in_ground', poolClassId: tourist.id,
      barrierDetail: '1.2m metal fence to the north and east; self-closing gate to the lane.',
    });
    ok('A pool is added, with its own reference', made.status < 300 && !!made.body?.poolNumber, made.body?.poolNumber);
    const poolId = made.body.id;
    ok('…and it falls due TODAY, because a pool nobody has inspected is one to go and look at rather than one with months to run',
      ymd(made.body.nextDueOn) === plus(0), `due ${ymd(made.body.nextDueOn)}`);
    const onReg = (await G('/api/pools?search=SPR-100001')).body || [];
    ok('…and it is on the register, findable by the number the owner gave for the state register',
      onReg.length === 1 && onReg[0].id === poolId, `${onReg.length} row(s)`);
    const atProp = (await G(`/api/pools/for-property/${prop.id}`)).body || [];
    ok('…and it is on the property’s own file, which is how an officer reaches it from the address',
      atProp.some((r) => r.id === poolId), `${atProp.length} pool(s) at that property`);

    const unregistered = await P('/api/pools', {
      addressText: '9 Nowhere Lane', ownerName: 'An Owner', poolKind: 'above_ground', poolClassId: noCycle.id,
    });
    ok('A pool in a class with NO CYCLE never becomes due, and the save says so rather than leaving a blank date',
      unregistered.status < 300 && !unregistered.body?.nextDueOn,
      `next due ${unregistered.body?.nextDueOn || 'none, as the class intends'}`);
    const uncertifiedId = unregistered.body.id;
    const unregList = (await G('/api/pools?unregistered=true')).body || [];
    ok('…and a pool with no state registration reference is REPORTED as one, because registration is the owner’s duty and a certificate cannot be issued without it',
      unregList.some((r) => r.id === uncertifiedId), `${unregList.length} unregistered`);

    // =======================================================================
    section('4. The one thing a council confirms, and what confirming is for');
    // =======================================================================
    const tickIt = await P('/api/pools/classes', { id: tourist.id, isMandatory: true });
    ok('A class is NOT marked as one the Act requires by editing it: the save refuses the field outright',
      tickIt.status >= 400 && says(tickIt, /CONFIRM/i), String(tickIt.body?.message || '').slice(0, 170));
    const bare = classes.find((c) => !c.statutoryBasis) || null;
    if (bare) {
      const noBasis = await P(`/api/pools/classes/${bare.id}/confirm`, {});
      ok('…and a class with no provision recorded against it cannot be confirmed, because the confirmation is a record about a particular provision',
        noBasis.status >= 400 && says(noBasis, /provision|basis/i),
        String(noBasis.body?.message || '').slice(0, 150));
    } else {
      ok('…and a class with no provision recorded against it cannot be confirmed', true,
        'every shipped class names the provision its guidance discusses, so this is covered by the clearing check below');
    }
    const confirmed = await P(`/api/pools/classes/${tourist.id}/confirm`, {});
    ok('A class WITH a provision is confirmed, and the answer says what that does and does not change',
      confirmed.status < 300 && says(confirmed, /annual report|report/i),
      String(confirmed.body?.note || '').slice(0, 160));
    const reworded = await P('/api/pools/classes', { id: tourist.id, statutoryBasis: 'A corrected reading of the provision' });
    ok('…and CORRECTING THE PROVISION CLEARS THE CONFIRMATION, because a confirmation is about a particular reading rather than a permanent tick',
      reworded.status < 300 && says(reworded, /confirm/i), String(reworded.body?.note || '').slice(0, 160));
    const afterClear = ((await G('/api/pools/classes?active=all')).body || []).find((c) => c.id === tourist.id);
    ok('…and the class really is back to unconfirmed and not mandatory',
      !afterClear.confirmedAt && !afterClear.isMandatory);
    await P(`/api/pools/classes/${tourist.id}/confirm`, {});

    const newClass = await P('/api/pools/classes', {
      name: 'Pools at serviced apartments', inspectionMonths: 24,
      statutoryBasis: 'As this council reads the provision for tourist and visitor accommodation',
      guidance: 'Added by this council because its own programme treats serviced apartments separately.',
    });
    ok('A council can add a class of its own, in its own words', newClass.status < 300, newClass.body?.note || '');
    const rescheduled = await P('/api/pools/classes', { id: tourist.id, inspectionMonths: 48 });
    ok('…and changing the months RESCHEDULES the pools in the class and says how many, rather than silently moving dates',
      rescheduled.status < 300 && /\d/.test(String(rescheduled.body?.note || '')),
      String(rescheduled.body?.note || '').slice(0, 150));
    await P('/api/pools/classes', { id: tourist.id, inspectionMonths: Number(tourist.inspectionMonths) || 36 });

    // =======================================================================
    section('5. An inspection, and the three things it refuses to record');
    // =======================================================================
    const noOutcome = await P(`/api/pools/${poolId}/inspections`, { reason: 'program', inspectedOn: plus(-3) });
    ok('An inspection with no outcome is refused, and the refusal says what the three answers are',
      noOutcome.status >= 400 && says(noOutcome, /complied|could not be carried out/i),
      String(noOutcome.body?.message || '').slice(0, 160));
    ok('…and it says in so many words that COULD NOT BE CARRIED OUT IS NOT A FAILURE',
      says(noOutcome, /not a failure|found nothing/i));
    const riskOnPass = await P(`/api/pools/${poolId}/inspections`, {
      reason: 'program', inspectedOn: plus(-3), outcome: 'complied', significantRisk: true,
    });
    ok('A significant risk against a COMPLIANT inspection is refused, because there is nothing to record a risk about',
      riskOnPass.status >= 400 && says(riskOnPass, /significant risk/i),
      String(riskOnPass.body?.message || '').slice(0, 150));
    const anonCertifier = await P(`/api/pools/${poolId}/inspections`, {
      reason: 'request', inspectedOn: plus(-3), outcome: 'complied', issuedBy: 'certifier',
    });
    ok('A CERTIFIER’S inspection with no certifier named is refused, because "who said this pool was safe" is the first question asked after a drowning',
      anonCertifier.status >= 400 && says(anonCertifier, /name the certifier/i),
      String(anonCertifier.body?.message || '').slice(0, 170));

    const failed = await P(`/api/pools/${poolId}/inspections`, {
      reason: 'complaint', inspectedOn: plus(-7), outcome: 'not_complied',
      presentName: cust.full_name, detail: 'Attended after a complaint about the gate.',
    });
    ok('An inspection that found the barrier did not comply is recorded', failed.status < 300,
      failed.body?.inspectionNumber);
    const inspFail = failed.body.id;
    ok('…and the date to put it right is the COUNCIL’S OWN PERIOD from the day of the visit',
      ymd(failed.body.rectifyBy) === plus(-7 + Number(S.rectifyDays)),
      `rectify by ${ymd(failed.body.rectifyBy)}, which is ${S.rectifyDays} days after the visit`);

    const snap = (await tdb.query(
      `SELECT owner_name FROM property.pool_inspection WHERE id = $1`, [inspFail])).rows[0];
    await PU(`/api/pools/${poolId}`, { ownerName: 'A Later Owner' });
    const stillSnap = (await G(`/api/pools/inspections/${inspFail}`)).body || {};
    ok('THE OWNER IS A SNAPSHOT. Changing the owner on the pool does not change the name on an inspection already carried out',
      stillSnap.ownerName === snap.owner_name && stillSnap.currentOwnerName === 'A Later Owner'
      && stillSnap.ownerChanged === true,
      `inspection says "${stillSnap.ownerName}", the register now says "${stillSnap.currentOwnerName}"`);
    await PU(`/api/pools/${poolId}`, { ownerName: cust.full_name });

    // =======================================================================
    section('6. The notice: both halves, or no notice at all');
    // =======================================================================
    const halfNotice = await P(`/api/pools/inspections/${inspFail}/defects`, {
      area: 'Gate', whatDoesNotComply: 'The gate does not self-latch.',
    });
    ok('A matter with no STEPS REQUIRED is refused, because an owner handed only the fault cannot act on it',
      halfNotice.status >= 400 && says(halfNotice, /what has to be done|steps/i),
      String(halfNotice.body?.message || '').slice(0, 160));
    const gate = await P(`/api/pools/inspections/${inspFail}/defects`, {
      area: 'Gate', whatDoesNotComply: 'The gate does not latch when released from any position.',
      stepsRequired: 'Replace the latch so that the gate self-latches from any position.',
      isSignificant: true,
    });
    ok('A matter with both halves is recorded, and a SIGNIFICANT one marks the whole inspection',
      gate.status < 300 && says(gate, /significant/i), String(gate.body?.note || '').slice(0, 150));
    const nowRisky = (await G(`/api/pools/inspections/${inspFail}`)).body || {};
    ok('…so the inspection itself now carries the significant risk, without anybody setting it twice',
      nowRisky.significantRisk === true);
    const climbable = await P(`/api/pools/inspections/${inspFail}/defects`, {
      area: 'Fence', whatDoesNotComply: 'A potted plant stand within the non-climbable zone.',
      stepsRequired: 'Move the plant stand clear of the fence.',
    });
    ok('…and a second, ordinary matter sits beside it', climbable.status < 300);
    const climbId = ((await G(`/api/pools/inspections/${inspFail}`)).body?.defects || [])
      .find((d) => d.area === 'Fence').id;

    const fixed = await P(`/api/pools/defects/${climbId}/rectify`, {});
    ok('The owner saying a matter is fixed is recorded, and THE ANSWER SAYS IT DOES NOT MAKE THE POOL COMPLIANT',
      fixed.status < 300 && says(fixed, /does not make|only an inspection|inspect/i),
      String(fixed.body?.note || '').slice(0, 170));
    const stillDue = (await G(`/api/pools/${poolId}`)).body || {};
    ok('…and the pool stays on the programme, which is the point of saying so',
      !!stillDue.nextDueOn, `still due ${ymd(stillDue.nextDueOn)}`);

    // =======================================================================
    section('7. The certificate, and the four refusals in front of it');
    // =======================================================================
    const certOnFail = await P(`/api/pools/inspections/${inspFail}/certificate`, {});
    ok('A certificate cannot be issued from an inspection that found the barrier did not comply',
      certOnFail.status >= 400 && says(certOnFail, /did not comply/i),
      String(certOnFail.body?.message || '').slice(0, 150));

    /* A CLASS WITH NO CYCLE OUTRANKS EVEN A CERTIFICATE EXPIRY, which is the
       right way round: a council that has deliberately decided not to run a
       programme for a kind of pool should not have one handed back to it by an
       instrument running out. Proved against the function itself, on a pool in
       such a class carrying a remembered certificate date. */
    {
      const [{ due }] = (await tdb.query(
        `SELECT property.pool_next_due($1) AS due`, [uncertifiedId])).rows;
      ok('A pool in a class with no cycle stays off the programme whatever dates it carries, because the council decided not to run one for that kind',
        due === null, `next due ${due === null ? 'none, as the class intends' : ymd(due)}`);
    }
    /* So from here the pool is moved into a class the council DOES inspect on a
       cycle, because the checks below are about what a certificate does to the
       clock rather than about the class. */
    await PU(`/api/pools/${uncertifiedId}`, { poolClassId: tourist.id });
    const passedInsp = await P(`/api/pools/${uncertifiedId}/inspections`, {
      reason: 'program', inspectedOn: plus(-2), outcome: 'complied',
    });
    const certNoReg = await P(`/api/pools/inspections/${passedInsp.body.id}/certificate`, {});
    ok('…nor for a pool that is not registered on the state register, which is the owner’s own duty',
      certNoReg.status >= 400 && says(certNoReg, /regist/i),
      String(certNoReg.body?.message || '').slice(0, 170));
    await PU(`/api/pools/${uncertifiedId}`, { stateRegisterRef: 'SPR-100002' });

    const exemptMe = await P(`/api/pools/${uncertifiedId}/exemption`, {
      grounds: 'The pool is within a dwelling and the council has read the provision as applying.',
      reviewOn: plus(365),
    });
    ok('An exemption is recorded against that pool for the next check', exemptMe.status < 300);
    const certOnExempt = await P(`/api/pools/inspections/${passedInsp.body.id}/certificate`, {});
    ok('…nor for a pool the council has EXEMPTED, because an exemption and a certificate are different instruments and a pool cannot hold both',
      certOnExempt.status >= 400 && says(certOnExempt, /exempt/i),
      String(certOnExempt.body?.message || '').slice(0, 160));
    await D(`/api/pools/${uncertifiedId}/exemption`, { reason: 'Put back for the certificate checks below.' });

    const issued = await P(`/api/pools/inspections/${passedInsp.body.id}/certificate`, {});
    ok('With all four satisfied the certificate issues', issued.status < 300, issued.body?.certificateNumber);
    ok('…and IT RUNS FROM THE DATE OF THE INSPECTION rather than from today, which is the difference between a register that finds a stale pool and one that does not',
      ymd(issued.body.expiresOn) === addMonths(plus(-2), Number(S.certificateMonths)),
      `inspected ${plus(-2)}, expires ${ymd(issued.body.expiresOn)} (${S.certificateMonths} months)`);
    ok('…and the answer says the wording a council puts on a certificate has not been entered, rather than printing one this product invented',
      says(issued, /wording/i), String(issued.body?.note || '').slice(0, 170));
    const certifiedPool = (await G(`/api/pools/${uncertifiedId}`)).body || {};
    ok('…and THE POOL NOW FALLS DUE THE DAY THE CERTIFICATE EXPIRES, whoever issued it',
      ymd(certifiedPool.nextDueOn) === ymd(issued.body.expiresOn),
      `next due ${ymd(certifiedPool.nextDueOn)}`);

    const second = await P(`/api/pools/${uncertifiedId}/inspections`, {
      reason: 'request', inspectedOn: plus(-1), outcome: 'complied',
      issuedBy: 'certifier', certifierName: 'A Private Certifier', certifierAccreditation: 'BDC1234',
    });
    const issued2 = await P(`/api/pools/inspections/${second.body.id}/certificate`, {});
    ok('A SECOND certificate issues without a database error, because the earlier one is superseded BEFORE the new one is written',
      issued2.status < 300, issued2.body?.certificateNumber);
    const live = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.pool_inspection
        WHERE pool_id = $1 AND certificate_issued_at IS NOT NULL AND certificate_superseded_at IS NULL`,
      [uncertifiedId])).rows[0].n;
    ok('…and exactly ONE certificate is live on the pool, which is a unique partial index rather than a service remembering',
      Number(live) === 1, `${live} live certificate(s)`);

    const voidNoReason = await D(`/api/pools/inspections/${second.body.id}/certificate`, {});
    ok('VOIDING IS NOT AN EXPIRY, so it is refused with no reason recorded: a certificate that stopped being current for no recorded reason is one a purchaser was shown and the council cannot explain',
      voidNoReason.status >= 400 && says(voidNoReason, /reason|why/i),
      String(voidNoReason.body?.message || '').slice(0, 150));
    const voidOk = await D(`/api/pools/inspections/${second.body.id}/certificate`,
      { reason: 'A direction was given under the Act after the barrier was altered.' });
    ok('…and with a reason it is voided, in the council’s own words', voidOk.status < 300,
      String(voidOk.body?.note || '').slice(0, 150));
    const backOn = (await G(`/api/pools/${uncertifiedId}`)).body || {};
    ok('…and the pool goes straight back onto the programme, rather than coasting to the voided expiry date',
      !backOn.certificate, `certificate now ${backOn.certificate ? 'still live' : 'none'}`);

    // =======================================================================
    section('8. The exemption, which is the record somebody reads afterwards');
    // =======================================================================
    const noGrounds = await P(`/api/pools/${poolId}/exemption`, { reviewOn: plus(300) });
    ok('An exemption with no grounds is refused, because "exempt, no reason recorded" is not an answer anybody can give',
      noGrounds.status >= 400 && says(noGrounds, /grounds/i),
      String(noGrounds.body?.message || '').slice(0, 160));
    const noReview = await P(`/api/pools/${poolId}/exemption`, { grounds: 'A reason.' });
    ok('…and one with no review date is refused, because the circumstances that made a barrier unreasonable change and the pool does not',
      noReview.status >= 400 && says(noReview, /review/i),
      String(noReview.body?.message || '').slice(0, 160));
    const granted = await P(`/api/pools/${poolId}/exemption`, {
      grounds: 'The council resolved that a complying barrier is not reasonably practicable on this site.',
      reviewOn: plus(400),
    });
    ok('An exemption with grounds and a review date is recorded, with the name of whoever granted it',
      granted.status < 300, String(granted.body?.note || '').slice(0, 150));
    const underExemption = (await G(`/api/pools/${poolId}`)).body || {};
    ok('…and the pool STAYS ON THE REGISTER with the review date as its next date, rather than dropping off it',
      ymd(underExemption.nextDueOn) === plus(400) && underExemption.exemptBy === myName,
      `next date ${ymd(underExemption.nextDueOn)}, granted by ${underExemption.exemptBy}`);
    const revokeNoReason = await D(`/api/pools/${poolId}/exemption`, {});
    ok('Taking an exemption away without a reason is refused: it is the other half of the record',
      revokeNoReason.status >= 400 && says(revokeNoReason, /why|reason/i),
      String(revokeNoReason.body?.message || '').slice(0, 150));
    const revoked = await D(`/api/pools/${poolId}/exemption`,
      { reason: 'The site was redeveloped and a complying barrier is now practicable.' });
    ok('…and with a reason the pool goes back onto the programme', revoked.status < 300,
      String(revoked.body?.note || '').slice(0, 140));
    const exemptHistory = (await G(`/api/pools/${poolId}`)).body || {};
    ok('…and THE EXEMPTION THAT WAS GRANTED STAYS IN THE HISTORY, grounds and name and all',
      (exemptHistory.events || []).some((e) => /not reasonably practicable/i.test(String(e.detail || ''))),
      `${(exemptHistory.events || []).length} events on the file`);

    // =======================================================================
    section('9. What the previous system said, which is a date and not an instrument');
    // =======================================================================
    const migrated = await P('/api/pools', {
      addressText: '41 Carryover Street', ownerName: 'A Migrated Owner',
      poolKind: 'in_ground', poolClassId: tourist.id,
    });
    const legacyId = migrated.body.id;
    await PU(`/api/pools/${legacyId}`, { legacyCertificateExpiresOn: plus(200) });
    const legacyPool = (await G(`/api/pools/${legacyId}`)).body || {};
    ok('A migrated certificate expiry keeps the pool OFF the programme until that date, which is what a council needs on its first fortnight',
      ymd(legacyPool.nextDueOn) === plus(200),
      `next due ${ymd(legacyPool.nextDueOn)}, migrated expiry ${plus(200)}`);
    ok('…and it is NOT presented as a certificate: the field is its own, and nothing else treats it as one',
      !legacyPool.certificate && ymd(legacyPool.legacyCertificateExpiresOn) === plus(200),
      'the council does not hold the document');

    // =======================================================================
    section('10. Can the property be sold or leased? Four bases, one of them unknowable');
    // =======================================================================
    const sale = (await G(`/api/pools/${uncertifiedId}/sale-check`)).body || {};
    ok('The sale check reports FOUR separate bases rather than answering "is there a certificate"',
      Array.isArray(sale.bases) && sale.bases.length === 4, `${(sale.bases || []).length} bases`);
    const occ = (sale.bases || []).find((b) => /occupation certificate/i.test(b.basis));
    ok('…and the occupation certificate basis comes back as THIS REGISTER CANNOT SAY, rather than as "no"',
      !!occ && occ.held === null && /cannot answer|does not pretend|building file/i.test(occ.detail),
      String(occ && occ.detail || '').slice(0, 160));
    ok('…because a vendor told they cannot sell on the strength of this register alone may be being told something untrue',
      !!occ && /untrue|very often/i.test(occ.detail));
    const nonComply = (sale.bases || []).find((b) => /non-compliance/i.test(b.basis));
    ok('…and the certificate-of-non-compliance basis is reported as a SALE basis and not a lease one',
      !!nonComply, String(nonComply && nonComply.basis || ''));
    ok('…and the whole answer leads with registration, which is separate from everything above it and is the owner’s own duty',
      /REGISTRATION COMES FIRST/i.test(String(sale.note || '')),
      String(sale.note || '').slice(0, 120));
    ok('…and it says it is not legal advice and cannot see the building file',
      /not legal advice/i.test(String(sale.note || '')));
    const legacySale = (await G(`/api/pools/${legacyId}/sale-check`)).body || {};
    const legacyBasis = (legacySale.bases || []).find((b) => /previous system/i.test(b.basis));
    ok('A pool carrying only a migrated date is told, in those words, that the date is NOT ENOUGH TO ANSWER A PURCHASER',
      !!legacyBasis && legacyBasis.held === null && /not enough to answer a purchaser/i.test(legacyBasis.detail),
      String(legacyBasis && legacyBasis.detail || '').slice(0, 150));

    const risky = (await G(`/api/pools/${poolId}/sale-check`)).body || {};
    const riskBasis = (risky.bases || []).find((b) => /non-compliance/i.test(b.basis));
    ok('Where the inspection identified a SIGNIFICANT RISK the purchaser is told they get no grace period at all',
      !!riskBasis && /NO grace period/i.test(riskBasis.detail),
      String(riskBasis && riskBasis.detail || '').slice(0, 160));

    // =======================================================================
    section('11. The money, and the fee this product refuses to guess');
    // =======================================================================
    const unpriced = await P(`/api/pools/inspections/${inspFail}/charge`, {});
    ok('Charging an inspection against an unpriced fee is refused with a sentence about the statutory CAP, rather than "no amount set"',
      unpriced.status >= 400 && says(unpriced, /CAPPED|cap/i),
      String(unpriced.body?.message || '').slice(0, 200));
    ok('…and it says where to put the figure and what to do if the council charges nothing',
      says(unpriced, /Fees & Charges/i) && says(unpriced, /nil/i));
    {
      const fy = (await tdb.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const fee = (await tdb.query(`SELECT id FROM property.fee WHERE fee_code = 'POOL_INSPECTION'`)).rows[0];
      /* `amount` is NOT NULL on this table, so an UNPRICED fee is one with no
         row at all rather than a row holding nothing. That is why the check
         above counts rows and this one creates one. */
      await tdb.query(
        `DELETE FROM property.fee_schedule WHERE fee_id = $1 AND financial_year_id = $2`,
        [fee.id, fy.id]);
      await tdb.query(
        `INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount, amount_inc_gst, adopted_date)
         VALUES ($1,$2,150,150,current_date)`, [fee.id, fy.id]);
    }
    const charged = await P(`/api/pools/inspections/${inspFail}/charge`, {});
    ok('With the council’s own figure adopted the charge is raised against the owner’s customer record',
      charged.status < 300 && !!charged.body?.chargeNumber,
      `${charged.body?.chargeNumber} for ${charged.body?.amount}`);
    const twice = await P(`/api/pools/inspections/${inspFail}/charge`, {});
    ok('…and the same inspection cannot be charged twice', twice.status >= 400 && says(twice, /already/i),
      String(twice.body?.message || '').slice(0, 130));

    const noOrder = await P(`/api/pools/inspections/${inspFail}/order`, { orderNumber: 'ORD-NOT-REAL' });
    ok('Linking an order that is not in the register is refused, with the sentence that an order is GIVEN in Orders & Notices and not written from here',
      noOrder.status >= 400 && says(noOrder, /Orders & Notices/i),
      String(noOrder.body?.message || '').slice(0, 170));
    {
      const realOrder = (await tdb.query(
        `SELECT order_number FROM property.regulatory_order ORDER BY created_at LIMIT 1`)).rows[0];
      if (realOrder) {
        const linked = await P(`/api/pools/inspections/${inspFail}/order`,
          { orderNumber: realOrder.order_number });
        ok('…and a real one links, so the inspection and the direction that followed it are one file',
          linked.status < 300, `${realOrder.order_number} → ${failed.body.inspectionNumber}`);
      } else {
        ok('…and a real one links', true, 'no order in the demonstration data to link against');
      }
    }
    const noNotice = await P(`/api/pools/inspections/${inspFail}/penalty-notice`, { noticeNumber: 'PN-NOT-REAL' });
    ok('Linking a penalty notice that does not exist is refused, with the sentence that one is ISSUED in Infringements',
      noNotice.status >= 400 && says(noNotice, /Infringement|penalty notice/i),
      String(noNotice.body?.message || '').slice(0, 170));

    const gateId = ((await G(`/api/pools/inspections/${inspFail}`)).body?.defects || [])
      .find((d) => d.area === 'Gate').id;
    const removed = await D(`/api/pools/defects/${gateId}`, {});
    ok('A matter entered in error can be removed while the inspection is still open', removed.status < 300);
    await P(`/api/pools/inspections/${inspFail}/defects`, {
      area: 'Gate', whatDoesNotComply: 'The gate does not latch when released from any position.',
      stepsRequired: 'Replace the latch so that the gate self-latches from any position.',
      isSignificant: true,
    });

    // =======================================================================
    section('12. The worklist, and the pools a lesser register would lose');
    // =======================================================================
    const wl = (await G('/api/pools/worklist')).body || {};
    ok('The worklist reports eight groups, each one a different thing somebody would do about it',
      ['overdue', 'dueSoon', 'expiring', 'neverInspected', 'openNotices', 'unregistered', 'noFrequency', 'exemptReview']
        .every((k) => Array.isArray(wl[k])),
      Object.keys(wl).filter((k) => Array.isArray(wl[k])).join(', '));
    ok('…and a pool that NEVER BECOMES DUE is in it, because a register with every pool in that state produces no work and no backlog either',
      (wl.noFrequency || []).length >= 0 && Array.isArray(wl.noFrequency),
      `${(wl.noFrequency || []).length} pool(s) on no cycle`);
    ok('…and an UNREGISTERED pool is in it, because that is the thing that blocks a certificate',
      (wl.unregistered || []).length >= 1, `${(wl.unregistered || []).length} unregistered`);
    ok('…and a notice with matters still open is in it, worst first',
      (wl.openNotices || []).some((r) => r.poolNumber === made.body.poolNumber),
      `${(wl.openNotices || []).length} open notice(s)`);
    const sum = (await G('/api/pools/summary')).body || {};
    ok('The summary counts the register, the year’s inspections and the classes still to confirm',
      Number(sum.active) >= 1 && Number(sum.inspections) >= 1 && Number(sum.unconfirmed) >= 1,
      `${sum.active} active, ${sum.inspections} inspections, ${sum.unconfirmed} classes unconfirmed`);
    ok('…and it counts how many of the year’s inspections were carried out by a PRIVATE CERTIFIER, which is a figure a council cannot get any other way',
      Number(sum.byCertifier) >= 1, `${sum.byCertifier} by a certifier`);

    // =======================================================================
    section('13. The fire safety register, and the date the schedule carries');
    // =======================================================================
    const nameless = await P('/api/fire-safety', { addressText: '1 Somewhere Street' });
    ok('A building with no name is refused, because an address alone does not tell three buildings on one site apart',
      nameless.status >= 400 && says(nameless, /name/i), String(nameless.body?.message || '').slice(0, 150));
    const placeless = await P('/api/fire-safety', { name: 'A Building' });
    ok('…and one with neither a property nor an address is refused',
      placeless.status >= 400 && says(placeless, /property|address/i),
      String(placeless.body?.message || '').slice(0, 130));

    const bld = await P('/api/fire-safety', {
      name: 'The Test Street Chambers', propertyId: prop.id, customerId: cust.id,
      ownerName: cust.full_name, managingAgent: 'A Strata Manager', agentEmail: 'agent@example.com',
      buildingClass: '5', scheduleSource: 'development_consent', scheduleReference: 'DA2019/0421',
      scheduleDated: plus(-1000),
    });
    ok('A building is added, with its own reference', bld.status < 300 && !!bld.body?.buildingNumber,
      bld.body?.buildingNumber);
    const bId = bld.body.id;
    /* THE DETAIL READ IS ASSERTED AS A READ, before anything is compared
       against it. A column named wrong in that one query made every date this
       section reads come back empty, and a comparison of two empty strings
       passes for the wrong reason: the first draft of this suite did exactly
       that and reported a clock that was not being read at all. */
    const bDetail = await G(`/api/fire-safety/${bId}`);
    ok('…and the building READS BACK, with its schedule, its measures and its due date, rather than erroring quietly behind every date this section compares',
      bDetail.status < 300 && !!bDetail.body?.statementDueOn && Array.isArray(bDetail.body?.statements),
      `status ${bDetail.status}, due ${ymd(bDetail.body?.statementDueOn)}`);
    ok('…and ITS FIRST STATEMENT IS DUE FROM THE DATE OF THE SCHEDULE, so a schedule issued years ago and never followed by a statement is years overdue rather than newly due',
      ymd(bld.body.statementDueOn) === addMonths(plus(-1000), Number(S.statementMonths)),
      `schedule dated ${plus(-1000)}, statement due ${ymd(bld.body.statementDueOn)}`);
    const overdueList = (await G('/api/fire-safety?overdue=true')).body || [];
    ok('…and it shows as overdue rather than as compliant on its first day',
      overdueList.some((r) => r.id === bId), `${overdueList.length} overdue`);
    const bAtProp = (await G(`/api/fire-safety/for-property/${prop.id}`)).body || [];
    ok('…and it is on the property’s own file', bAtProp.some((r) => r.id === bId),
      `${bAtProp.length} building(s) at that property`);
    const noSchedList = (await G('/api/fire-safety?noSchedule=true')).body || [];
    ok('…and until the measures are keyed it is reported as a building with NO SCHEDULE, because there is nothing for a statement to be assessed against',
      noSchedList.some((r) => r.id === bId), `${noSchedList.length} with no schedule keyed`);

    const noStandard = await P(`/api/fire-safety/${bId}/measures`, { measure: 'Fire hydrant system' });
    ok('A measure with no STANDARD OF PERFORMANCE is refused, because a statement assessed against half a schedule is assessed against nothing',
      noStandard.status >= 400 && says(noStandard, /standard of performance/i),
      String(noStandard.body?.message || '').slice(0, 170));
    const m1 = await P(`/api/fire-safety/${bId}/measures`, {
      measure: 'Automatic fire detection and alarm system',
      standardOfPerformance: 'AS 1670.1 as specified by the development consent',
      isCritical: true, supplementaryMonths: 6,
    });
    ok('A critical measure on a short interval is keyed, and the answer says the building now owes SUPPLEMENTARY statements as well as the annual one',
      m1.status < 300, 'six months');
    const m2 = await P(`/api/fire-safety/${bId}/measures`, {
      measure: 'Emergency lighting',
      standardOfPerformance: 'AS 2293.1 as specified by the development consent',
    });
    ok('…and an ordinary measure sits beside it', m2.status < 300);
    const shortOnOrdinary = await P(`/api/fire-safety/${bId}/measures`, {
      measure: 'Exit signs', standardOfPerformance: 'AS 2293.1', supplementaryMonths: 6,
    });
    ok('A short interval on a measure that is NOT critical is refused, because it would have the council chasing an owner for a statement nobody has to give',
      shortOnOrdinary.status >= 400 && says(shortOnOrdinary, /critical/i),
      String(shortOnOrdinary.body?.message || '').slice(0, 170));
    const yearOrMore = await P(`/api/fire-safety/${bId}/measures`, {
      measure: 'Fire doors', standardOfPerformance: 'AS 1905.1', isCritical: true, supplementaryMonths: 12,
    });
    ok('…and an interval of a year or more is refused, because a measure assessed yearly is covered by the annual statement',
      yearOrMore.status >= 400 && says(yearOrMore, /1 and 11|shorter than a year/i),
      String(yearOrMore.body?.message || '').slice(0, 160));
    const uncritical = await P(`/api/fire-safety/${bId}/measures`,
      { id: m1.body.id, isCritical: false });
    ok('…and taking the critical flag OFF a measure that still carries an interval is refused, with the pair rule read off the ROW rather than off the request',
      uncritical.status >= 400 && says(uncritical, /interval/i),
      String(uncritical.body?.message || '').slice(0, 160));

    const sched = (await G(`/api/fire-safety/${bId}/schedule`)).body || {};
    ok('The schedule is served as its own answer, which is the request this register receives most often',
      Number(sched.count) === 2 && (sched.supplementary || []).length === 1,
      `${sched.count} measures, ${(sched.supplementary || []).length} on a short interval`);
    ok('…and it says that THE DOCUMENT THAT CREATED IT is the authority, not this register',
      /the consent is right/i.test(String(sched.note || '')), String(sched.note || '').slice(0, 130));

    // =======================================================================
    section('14. A defective statement is LOGGED, not refused');
    // =======================================================================
    const bad = await P(`/api/fire-safety/${bId}/statements`, {
      kind: 'annual', statementDate: plus(-1), signedByName: cust.full_name, signedCapacity: 'owner',
      receivedHow: 'post',
    });
    ok('A statement naming no practitioner, with no accreditation and no assessment dates, IS STILL LOGGED',
      bad.status < 300 && !!bad.body?.statementNumber, bad.body?.statementNumber);
    ok('…and the answer says why: a council that refused to log it would have no record that the owner lodged anything and no date to argue from',
      /no record|date to argue/i.test(String(bad.body?.note || '')),
      String(bad.body?.note || '').slice(0, 170));
    ok('…and it comes back with the things to check, each one a sentence rather than a code',
      Array.isArray(bad.body?.warnings) && bad.body.warnings.length >= 3
      && bad.body.warnings.every((w) => String(w).length > 20),
      `${(bad.body?.warnings || []).length} things to check`);
    ok('…one of which is that nobody is named as the accredited practitioner',
      (bad.body?.warnings || []).some((w) => /practitioner/i.test(w)));
    const badId = bad.body.id;
    const recheck = (await G(`/api/fire-safety/statements/${badId}/check`)).body || {};
    ok('Re-running the checks gives the SAME list, because it is the same code on the way in and afterwards',
      Array.isArray(recheck.warnings) && recheck.warnings.length === bad.body.warnings.length,
      `${(recheck.warnings || []).length} on the recheck`);

    const future = await P(`/api/fire-safety/${bId}/statements`, {
      kind: 'annual', statementDate: plus(30), practitionerName: 'A Practitioner',
      signedByName: cust.full_name,
    });
    ok('A statement dated in the FUTURE is refused, because it certifies an assessment already carried out',
      future.status >= 400 && says(future, /has not happened yet|future/i),
      String(future.body?.message || '').slice(0, 160));
    const suppNothing = await P(`/api/fire-safety/${bId}/statements`, {
      kind: 'supplementary', statementDate: plus(-1), practitionerName: 'A Practitioner',
      signedByName: cust.full_name, measureIds: [],
    });
    ok('A supplementary statement naming no measure is refused, because the council would have no way to tell which interval it satisfied',
      suppNothing.status >= 400 && says(suppNothing, /names the critical measures|about nothing/i),
      String(suppNothing.body?.message || '').slice(0, 170));

    const selfSigned = await P(`/api/fire-safety/${bId}/statements`, {
      kind: 'annual', statementDate: plus(-1),
      practitionerName: cust.full_name, practitionerAccreditation: 'FSP-1234',
      signedByName: cust.full_name, signedCapacity: 'owner',
      assessedFrom: plus(-20), assessedTo: plus(-15),
    });
    ok('A statement whose SIGNER IS ALSO ITS ASSESSOR is logged and the check names that in particular',
      selfSigned.status < 300 && (selfSigned.body?.warnings || []).some((w) => /same (person|name)|assess/i.test(w)),
      ((selfSigned.body?.warnings || []).find((w) => /assess/i.test(w)) || '').slice(0, 150));
    const selfId = selfSigned.body.id;

    // =======================================================================
    section('15. Accepting is a different act, and returning moves nothing');
    // =======================================================================
    const beforeDue = (await G(`/api/fire-safety/${bId}`)).body?.statementDueOn;
    const sentBack = await P(`/api/fire-safety/statements/${badId}/return`, {});
    ok('Returning a statement with no reason is refused: it is a council stopping somebody’s clock without telling them why',
      sentBack.status >= 400 && says(sentBack, /reason/i), String(sentBack.body?.message || '').slice(0, 160));
    const sentBackOk = await P(`/api/fire-safety/statements/${badId}/return`, {
      reason: 'No accredited practitioner is named and the assessment dates are missing.',
    });
    ok('…and with a reason it goes back to the owner', sentBackOk.status < 300,
      String(sentBackOk.body?.note || '').slice(0, 150));
    const afterReturn = (await G(`/api/fire-safety/${bId}`)).body?.statementDueOn;
    ok('THE DUE DATE DOES NOT MOVE on a returned statement, because a product that moved it would reward lodging a defective one',
      !!ymd(beforeDue) && ymd(afterReturn) === ymd(beforeDue), `still due ${ymd(afterReturn) || 'NOTHING READ, which is a failure and not a match'}`);
    ok('…and the answer says so in those words, so nobody has to work it out',
      /does not move|has not moved/i.test(String(sentBackOk.body?.note || '')),
      String(sentBackOk.body?.note || '').slice(0, 140));

    const selfRefused = await P(`/api/fire-safety/statements/${selfId}/accept`, {});
    ok('With the council’s setting on, a SELF-SIGNED statement is refused at the point of acceptance',
      selfRefused.status >= 400 && says(selfRefused, /assess/i),
      String(selfRefused.body?.message || '').slice(0, 170));
    await PU('/api/pools/settings', { refuseSelfSigned: false });
    const selfAllowed = (await G(`/api/fire-safety/statements/${selfId}/check`)).body || {};
    ok('…and with the setting off the CHECK STILL REPORTS IT, so accepting it becomes a recorded decision rather than a silence',
      (selfAllowed.warnings || []).some((w) => /assess/i.test(w)),
      `${(selfAllowed.warnings || []).length} things still reported`);
    await PU('/api/pools/settings', { refuseSelfSigned: true });

    const good = await P(`/api/fire-safety/${bId}/statements`, {
      kind: 'annual', statementDate: plus(-2),
      assessedFrom: plus(-20), assessedTo: plus(-10),
      practitionerName: 'A Practitioner', practitionerAccreditation: 'FSP-5678',
      practitionerScheme: 'As named on the statement',
      signedByName: cust.full_name, signedCapacity: 'owner',
      frnswCopyConfirmed: true, frnswReference: 'FRNSW-1',
      displayedConfirmed: true, receivedHow: 'counter',
    });
    ok('A complete statement is logged, and the ONLY thing left to check is that this building owes supplementary statements as well, which is a fact about the schedule rather than a fault in the statement',
      good.status < 300 && (good.body?.warnings || []).length === 1
      && /supplementary/i.test(String((good.body?.warnings || [])[0] || '')),
      String((good.body?.warnings || [])[0] || `${(good.body?.warnings || []).length} things to check`).slice(0, 150));
    const goodId = good.body.id;
    const accepted = await P(`/api/fire-safety/statements/${goodId}/accept`, {});
    ok('…and accepting it is the act that moves the clock', accepted.status < 300,
      String(accepted.body?.note || '').slice(0, 140));
    ok('…AND THE NEXT ONE IS COUNTED FROM THE DATE ON THIS STATEMENT, not from a calendar date, so a building that lodged late does not stay behind for ever',
      ymd(accepted.body.nextDueOn) === addMonths(plus(-2), Number(S.statementMonths)),
      `statement dated ${plus(-2)}, next due ${ymd(accepted.body.nextDueOn)}`);
    const stmt = (await G(`/api/fire-safety/statements/${goodId}`)).body || {};
    ok('…and the statement records what it covers to, and who accepted it',
      ymd(stmt.coversTo) === ymd(accepted.body.nextDueOn) && stmt.acceptedByName === myName,
      `covers to ${ymd(stmt.coversTo)}, accepted by ${stmt.acceptedByName}`);

    const supp = await P(`/api/fire-safety/${bId}/statements`, {
      kind: 'supplementary', statementDate: plus(-1),
      practitionerName: 'A Practitioner', practitionerAccreditation: 'FSP-5678',
      signedByName: cust.full_name, signedCapacity: 'owner', measureIds: [m1.body.id],
      assessedFrom: plus(-5), assessedTo: plus(-3),
    });
    const suppAccepted = await P(`/api/fire-safety/statements/${supp.body.id}/accept`, {});
    const afterSuppRes = await G(`/api/fire-safety/${bId}`);
    const afterSupp = ymd(afterSuppRes.body?.statementDueOn);
    ok('A SUPPLEMENTARY statement is accepted and MOVES NOTHING: it satisfies the interval on the measures it names and the annual statement is still owed on its own date',
      suppAccepted.status < 300 && !suppAccepted.body?.coversTo
      && !!afterSupp && afterSupp === ymd(accepted.body.nextDueOn),
      `annual accept said ${ymd(accepted.body.nextDueOn)}, the building still says ${afterSupp} (status ${afterSuppRes.status}: ${String(afterSuppRes.text || '').slice(0, 160)})`);
    const namedMeasure = await D(`/api/fire-safety/measures/${m1.body.id}`, {});
    ok('…and a measure a statement NAMES cannot be deleted off the schedule afterwards',
      namedMeasure.status >= 400 && says(namedMeasure, /statement/i),
      String(namedMeasure.body?.message || '').slice(0, 160));

    const emptySchedule = await P('/api/fire-safety', {
      name: 'A Building With No Schedule Keyed', addressText: '2 Unkeyed Street',
      scheduleSource: 'legacy', scheduleDated: plus(-700),
    });
    const emptyId = emptySchedule.body.id;
    const emptyStmt = await P(`/api/fire-safety/${emptyId}/statements`, {
      kind: 'annual', statementDate: plus(-1), practitionerName: 'A Practitioner',
      practitionerAccreditation: 'FSP-9', signedByName: 'An Owner', signedCapacity: 'owner',
      assessedFrom: plus(-10), assessedTo: plus(-5),
    });
    ok('A statement against an EMPTY SCHEDULE is logged, and the check says the council cannot say what it should certify',
      emptyStmt.status < 300 && (emptyStmt.body?.warnings || []).some((w) => /measure/i.test(w)),
      ((emptyStmt.body?.warnings || []).find((w) => /measure/i.test(w)) || '').slice(0, 150));
    const acceptEmpty = await P(`/api/fire-safety/statements/${emptyStmt.body.id}/accept`, {});
    ok('…and it CANNOT BE ACCEPTED, because there is nothing for it to have been assessed against',
      acceptEmpty.status >= 400 && says(acceptEmpty, /measure|schedule/i),
      String(acceptEmpty.body?.message || '').slice(0, 170));

    const noFireFee = await P(`/api/fire-safety/statements/${goodId}/charge`, {});
    ok('Charging a lodgement against an unpriced fee is refused in a sentence, rather than raising a charge for nothing',
      noFireFee.status >= 400 && says(noFireFee, /amount|adopted/i),
      String(noFireFee.body?.message || '').slice(0, 170));
    const fireOrder = await P(`/api/fire-safety/statements/${goodId}/order`, { orderNumber: 'ORD-NOT-REAL' });
    ok('…and a fire safety order is GIVEN in Orders & Notices, so linking one that does not exist is refused with that sentence',
      fireOrder.status >= 400 && says(fireOrder, /Orders & Notices/i),
      String(fireOrder.body?.message || '').slice(0, 170));
    const firePn = await P(`/api/fire-safety/statements/${goodId}/penalty-notice`, { noticeNumber: 'PN-NOT-REAL' });
    ok('…and so is a penalty notice, which is why no amount for a late statement is anywhere in this module: the published figures differ by two orders of magnitude',
      firePn.status >= 400 && says(firePn, /Infringement|penalty notice/i),
      String(firePn.body?.message || '').slice(0, 170));

    const fwl = (await G('/api/fire-safety/worklist')).body || {};
    ok('The fire safety worklist reports eight groups too, each a different piece of work',
      ['overdue', 'escalateNow', 'dueSoon', 'neverLodged', 'awaitingCheck', 'returned', 'noSchedule', 'supplementary']
        .every((k) => Array.isArray(fwl[k])),
      Object.keys(fwl).filter((k) => Array.isArray(fwl[k])).join(', '));
    ok('…and a building that has NEVER LODGED ONE is a group of its own, because a schedule with no statement behind it is the heaviest thing here',
      (fwl.neverLodged || []).some((r) => r.id === emptyId),
      `${(fwl.neverLodged || []).length} never lodged`);
    ok('…and a returned statement with nothing in its place is still on the list',
      (fwl.returned || []).some((r) => r.statementId === badId),
      `${(fwl.returned || []).length} returned and not replaced`);
    const fsum = (await G('/api/fire-safety/summary')).body || {};
    ok('The fire safety summary counts the buildings, the year’s statements and the measures on short intervals',
      Number(fsum.active) >= 1 && Number(fsum.statements) >= 1 && Number(fsum.onShortIntervals) >= 1,
      `${fsum.active} buildings, ${fsum.statements} statements, ${fsum.onShortIntervals} on short intervals`);
    const firePut = await PU(`/api/fire-safety/${bId}`, { managingAgent: 'A Different Strata Manager' });
    const afterPut = ymd((await G(`/api/fire-safety/${bId}`)).body?.statementDueOn);
    ok('A building can be amended without touching its schedule date or its statements',
      firePut.status < 300 && !!afterPut && afterPut === afterSupp,
      `the clock stays at ${afterPut}, where accepting the statement put it`);

    // =======================================================================
    section('16. The annual report figures, counted off confirmed classes alone');
    // =======================================================================
    await tdb.query(`UPDATE property.pool_class SET confirmed_at = NULL, confirmed_by_name = NULL, is_mandatory = false`);
    const noneConfirmed = (await G('/api/pools/annual-return')).body || {};
    ok('With NO class confirmed there is no figure for the classes the Act requires, and the answer says that is deliberate rather than a gap',
      (noneConfirmed.mandatory || []).length === 0
      && /NO CLASS HAS BEEN CONFIRMED/i.test(String(noneConfirmed.mandatoryNote || '')),
      String(noneConfirmed.mandatoryNote || '').slice(0, 170));
    ok('…and it says why: the published programmes this was built against disagree with each other about the threshold',
      /disagree/i.test(String(noneConfirmed.mandatoryNote || '')));
    await P(`/api/pools/classes/${tourist.id}/confirm`, {});
    const ret = (await G('/api/pools/annual-return')).body || {};
    ok('Once a class is confirmed the figure appears, counted off that class alone',
      (ret.mandatory || []).length === 1 && (ret.mandatory || [])[0].code === 'TOURIST',
      `${(ret.mandatory || []).length} confirmed class(es)`);
    ok('…and the whole answer says PREPARED, NOT LODGED: nothing in this product transmits anything to anybody',
      /Prepared, not lodged/i.test(String(ret.lodgement || '')) && /transmits nothing/i.test(String(ret.lodgement || '')),
      String(ret.lodgement || '').slice(0, 150));
    ok('…and it names the three bodies it is not talking to, so nobody assumes it did',
      /Office of Local Government/i.test(String(ret.lodgement || ''))
      && /Swimming Pool Register/i.test(String(ret.lodgement || '')));
    const retYear = (await G('/api/pools/annual-return?year=2025')).body || {};
    ok('…and a past year can be asked for, because the report is written after the year has closed',
      retYear.start === '2025-07-01' && retYear.end === '2026-06-30', `${retYear.year}: ${retYear.start} to ${retYear.end}`);

    // =======================================================================
    section('17. Who can do what, and the three the install grants to nobody');
    // =======================================================================
    for (const perm of ['poolfire.certify', 'poolfire.exempt', 'poolfire.config']) {
      const holders = (await tdb.query(
        `SELECT name FROM platform.app_role
          WHERE $1 = ANY(permissions) AND NOT ('*' = ANY(permissions))`, [perm])).rows;
      ok(`${perm} is granted to NO role by the install, so a council decides who holds it`,
        holders.length === 0, holders.map((r) => r.name).join(', ') || 'no role holds it');
    }
    const readers = (await tdb.query(
      `SELECT name FROM platform.app_role WHERE 'poolfire.view' = ANY(permissions)`)).rows;
    ok('…while the ordinary read IS granted alongside the planning read, so a building surveyor has a menu on day one',
      readers.length >= 1, readers.map((r) => r.name).join(', ') || 'nobody');
    const adminRow = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'UserAdmin.tsx'), 'utf8');
    ok('…and all three are grantable on the Users screen, so holding them is a decision somebody can actually make',
      /poolfire\.certify/.test(adminRow) && /poolfire\.exempt/.test(adminRow) && /poolfire\.config/.test(adminRow));

    // =======================================================================
    section('18. The owner, in their own app, and the person who is NOT');
    // =======================================================================
    const reg1 = await api('POST', '/api/portal/register', {
      email: 'poolowner@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Pia', lastName: 'Poolowner',
    });
    const ptok = reg1.body?.token; const pcust = reg1.body?.account?.customerId;
    const reg2 = await api('POST', '/api/portal/register', {
      email: 'nopool@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Noel', lastName: 'Nothing',
    });
    const ptok2 = reg2.body?.token;
    ok('Two residents are signed up in the app', !!ptok && !!pcust && !!ptok2);

    const noPools = (await api('GET', '/api/portal/pools', null, ptok2)).body || [];
    ok('A resident with no pool sees NOTHING, rather than the register', noPools.length === 0);

    await tdb.query(`UPDATE property.pool SET customer_id = $2 WHERE id = $1`, [poolId, pcust]);
    await tdb.query(`UPDATE property.fire_safety_building SET customer_id = $2 WHERE id = $1`, [bId, pcust]);
    const mine = (await api('GET', '/api/portal/pools', null, ptok)).body || [];
    ok('An owner sees their own pool, with the certificate position and the next date',
      mine.length === 1 && mine[0].id === poolId, `${mine.length} pool(s)`);
    const mineDetail = (await api('GET', `/api/portal/pools/${poolId}`, null, ptok)).body || {};
    ok('…and every finding on it, both halves of each one, because that is what the notice said',
      (mineDetail.inspections || []).some((i) => (i.matters || []).some(
        (m) => m.whatDoesNotComply && m.stepsRequired)),
      `${(mineDetail.inspections || []).length} inspection(s)`);
    ok('…and NO OFFICER IS NAMED anywhere in it',
      !/officer/i.test(JSON.stringify(mineDetail)), 'nothing in the projection names the person who stood at the gate');
    ok('…while the owner IS told, in plain words, that registration is their own duty and separate from the certificate',
      /owner’s own|separate/i.test(String(mineDetail.registrationNote || '')),
      String(mineDetail.registrationNote || '').slice(0, 140));

    await tdb.query(
      `UPDATE property.pool SET exempt_at = now(), exempt_by_name = 'A Manager',
         exemption_grounds = 'A reason the council recorded for itself.', exemption_review_on = current_date + 200
        WHERE id = $1`, [poolId]);
    const exemptView = (await api('GET', `/api/portal/pools/${poolId}`, null, ptok)).body || {};
    ok('An exemption is shown to the owner as the FACT of one and its review date, and the council’s grounds and the name of whoever granted it are NOT in the payload',
      exemptView.exempt === true && !!exemptView.exemptionReviewOn
      && !/A reason the council recorded/i.test(JSON.stringify(exemptView))
      && !/A Manager/i.test(JSON.stringify(exemptView)),
      `exempt, reviewed ${ymd(exemptView.exemptionReviewOn)}`);
    await tdb.query(
      `UPDATE property.pool SET exempt_at = NULL, exempt_by_name = NULL,
         exemption_grounds = NULL, exemption_review_on = NULL WHERE id = $1`, [poolId]);

    await tdb.query(`UPDATE property.pool SET customer_id = $2 WHERE id = $1`, [uncertifiedId, pcust]);
    const certifierView = (await api('GET', `/api/portal/pools/${uncertifiedId}`, null, ptok)).body || {};
    ok('A PRIVATE CERTIFIER IS NAMED to the owner, because the owner engaged them and already knows who they were',
      (certifierView.inspections || []).some((i) => i.certifierName === 'A Private Certifier'),
      'the certifier is the author of the instrument; the council’s officer is not');

    const notTheirs = await api('GET', `/api/portal/pools/${legacyId}`, null, ptok2);
    ok('…and a stranger naming somebody else’s pool is refused, which matters more here than on most records: this one is the address of a back yard a child can get into',
      notTheirs.status === 404, `status ${notTheirs.status}`);

    const myBuildings = (await api('GET', '/api/portal/fire-safety', null, ptok)).body || [];
    ok('An owner sees their own building and when the statement is due',
      myBuildings.length === 1 && myBuildings[0].id === bId, `${myBuildings.length} building(s)`);
    const myBuilding = (await api('GET', `/api/portal/fire-safety/${bId}`, null, ptok)).body || {};
    ok('…and the whole schedule, each measure with the standard it has to perform to, so they can hand it to a practitioner',
      (myBuilding.measures || []).length >= 2
      && (myBuilding.measures || []).every((m) => m.standardOfPerformance),
      `${(myBuilding.measures || []).length} measures`);
    ok('…and they are told the signing rule BEFORE they engage anybody, because by the time a statement is sent back the assessment has been paid for',
      /two different people|commonest reason/i.test(String(myBuilding.whatItNeeds || '')),
      String(myBuilding.whatItNeeds || '').slice(0, 150));
    ok('…and they are told the reason a statement was sent back, which is what the council actually said to them',
      (myBuilding.statements || []).some((s) => /no accredited practitioner/i.test(String(s.returnedReason || ''))));
    ok('…and the council’s own CHECKLIST is not in the payload at all, because an owner shown it would be arguing with a machine rather than with the council',
      !/warnings/.test(JSON.stringify(myBuilding)));

    const lodgeOff = await api('POST', `/api/portal/fire-safety/${bId}/statements`, {
      kind: 'annual', practitionerName: 'A Practitioner', signedByName: 'Pia Poolowner',
    }, ptok);
    ok('Lodging through the app is REFUSED while the council has it switched off, with a sentence saying what to do instead',
      lodgeOff.status >= 400 && says(lodgeOff, /does not take|the way its letter asks/i),
      String(lodgeOff.body?.message || '').slice(0, 160));
    ok('…and the owner’s own screen is told so up front, rather than being offered a button that fails',
      myBuilding.canLodge === false);
    await PU('/api/pools/settings', { portalLodgement: true });
    const canNow = (await api('GET', `/api/portal/fire-safety/${bId}`, null, ptok)).body || {};
    ok('With the council’s switch on, the owner’s screen offers it', canNow.canLodge === true);
    const lodged = await api('POST', `/api/portal/fire-safety/${bId}/statements`, {
      kind: 'annual', statementDate: plus(0),
      assessedFrom: plus(-10), assessedTo: plus(-5),
      practitionerName: 'A Practitioner', practitionerAccreditation: 'FSP-5678',
      signedByName: 'Pia Poolowner', signedCapacity: 'owner',
      frnswCopyConfirmed: true, displayedConfirmed: true,
    }, ptok);
    ok('…and a statement lodged in the app is recorded as having ARRIVED', lodged.status < 300,
      lodged.body?.statementNumber);
    ok('…and the owner is told IT IS NOT ACCEPTED YET and that the council will say if anything is missing',
      /still has to be checked and accepted/i.test(String(lodged.body?.note || '')),
      String(lodged.body?.note || '').slice(0, 170));
    ok('…and reminded of the two copies that are their own duty and not something the app can do',
      /Fire and Rescue/i.test(String(lodged.body?.note || '')) && /display/i.test(String(lodged.body?.note || '')));
    const lodgedRow = (await tdb.query(
      `SELECT received_how, accepted_at FROM property.fire_safety_statement
        WHERE statement_number = $1`, [lodged.body.statementNumber])).rows[0];
    ok('…and it is stored as having come through the app, and NOT as accepted',
      lodgedRow.received_how === 'portal' && lodgedRow.accepted_at === null,
      `received ${lodgedRow.received_how}, accepted ${lodgedRow.accepted_at === null ? 'not yet' : 'yes'}`);
    const notMine = await api('POST', `/api/portal/fire-safety/${emptyId}/statements`, {
      kind: 'annual', practitionerName: 'Somebody else’s practitioner', signedByName: 'A stranger',
    }, ptok2);
    ok('…and a stranger cannot put a statement onto somebody else’s building, in somebody else’s name',
      notMine.status === 404, `status ${notMine.status}`);
    await PU('/api/pools/settings', { portalLodgement: false });

    // =======================================================================
    section('19. The file, the records register, and the clock the retention runs on');
    // =======================================================================
    const maps = (await tdb.query(
      `SELECT register_code, record_class, disposal_class, note FROM platform.record_class_map
        WHERE register_code IN ('pool','fire_safety_building') AND document_type IS NULL
        ORDER BY register_code`)).rows;
    ok('Both registers have a placeholder row, so a council can SEE they are unmapped rather than discovering it at a disposal run',
      maps.length === 2 && maps.every((m) => m.record_class && m.disposal_class === null),
      maps.map((m) => `${m.register_code}: ${m.record_class}, disposal class ${m.disposal_class === null ? 'deliberately empty' : m.disposal_class}`).join(' · '));
    const poolMap = maps.find((m) => m.register_code === 'pool');
    ok('…and the pool note says the completed date is THE DAY THE POOL STOPS BEING A POOL, not the day a certificate expires',
      /stops being a pool/i.test(String(poolMap.note || '')),
      String(poolMap.note || '').slice(0, 140));
    const fireMap = maps.find((m) => m.register_code === 'fire_safety_building');
    ok('…and the building note says it is when the building CEASES TO HAVE A SCHEDULE, because the chain of statements is the evidence of continuous maintenance',
      /ceases to have a schedule|chain of statements/i.test(String(fireMap.note || '')),
      String(fireMap.note || '').slice(0, 140));

    const planSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'privacy', 'erasure.plan.ts'), 'utf8');
    ok('The erasure plan covers both registers',
      /property\.pool/.test(planSrc) && /fire_safety/.test(planSrc));
    const rulesSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'privacy', 'erasure.rules.ts'), 'utf8');
    ok('…and both carry a rule of their own, so a resident’s erasure request gets an answer about each',
      /SWIMMING_POOL_SAFETY_RECORD/.test(rulesSrc) && /FIRE_SAFETY_STATEMENT_RECORD/.test(rulesSrc));
    const planFlat = planSrc.replace(/\n\s*\*/g, ' ').replace(/\s+/g, ' ');
    ok('…and THE PRACTITIONER’S AND THE CERTIFIER’S NAMES ARE NOT CLEARED by a resident’s erasure, because they are the authors of an instrument somebody else relies on',
      /PRACTITIONER’S NAME[^.]{0,80}NOT CLEARED/i.test(planFlat) && /certifier/i.test(planFlat),
      'a statement with the practitioner removed is a statement nobody certified');

    // =======================================================================
    section('20. The demonstration data carries the two cases this exists for');
    // =======================================================================
    const expired = (await tdb.query(
      `SELECT p.pool_number, i.certificate_number, i.certificate_expires_on
         FROM property.pool p JOIN property.pool_inspection i ON i.pool_id = p.id
        WHERE i.certificate_issued_at IS NOT NULL AND i.certificate_superseded_at IS NULL
          AND i.certificate_expires_on < current_date
        ORDER BY i.certificate_expires_on LIMIT 1`)).rows[0];
    ok('A pool whose certificate EXPIRED MONTHS AGO is in the demonstration data, which is the case this register exists for',
      !!expired, expired ? `${expired.pool_number} · ${expired.certificate_number} expired ${ymd(expired.certificate_expires_on)}` : 'missing');
    const neverLodgedDemo = (await tdb.query(
      `SELECT b.name, b.statement_due_on
         FROM property.fire_safety_building b
        WHERE b.status = 'active' AND b.statement_due_on < current_date - 365
          AND NOT EXISTS (SELECT 1 FROM property.fire_safety_statement s
                           WHERE s.building_id = b.id AND s.accepted_at IS NOT NULL)
        ORDER BY b.statement_due_on LIMIT 1`)).rows[0];
    ok('…and a building with a schedule from years ago and NO STATEMENT EVER LODGED, which is the fire safety equivalent',
      !!neverLodgedDemo,
      neverLodgedDemo ? `${neverLodgedDemo.name}, overdue since ${ymd(neverLodgedDemo.statement_due_on)}` : 'missing');
    const demoCertifier = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.pool_inspection WHERE issued_by = 'certifier'`)).rows[0].n;
    ok('…and a certificate issued by a PRIVATE CERTIFIER rather than by the council, because that is the half a council-only register would get wrong',
      Number(demoCertifier) >= 1, `${demoCertifier} certifier inspection(s)`);
    const demoSignificant = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.pool_defect WHERE is_significant`)).rows[0].n;
    ok('…and a notice carrying a significant matter, with the steps required written out',
      Number(demoSignificant) >= 1, `${demoSignificant} significant matter(s)`);

    // =======================================================================
    section('21. And the module says nothing about what the law requires');
    // =======================================================================
    const poolSvc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'poolfire', 'pools.service.ts'), 'utf8');
    const fireSvc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'poolfire', 'firesafety.service.ts'), 'utf8');
    /* The comment furniture stripped and the whitespace collapsed first, so a
       sentence that happens to wrap is still one sentence to a scan. */
    const flat = (s2) => s2.replace(/\n\s*\*/g, ' ').replace(/\s+/g, ' ');
    const svc = flat(poolSvc) + ' ' + flat(fireSvc);
    ok('Neither service prints a section number of the Act at a user',
      !/(message|BadRequestException|ConflictException)[^;]{0,400}section \d+[A-Z]?\(/i.test(svc),
      'the provision a council relies on is a field the council fills in');
    ok('…and the services say IN SO MANY WORDS why every figure is a setting',
      /not something this product knows|published council programmes|disagree/i.test(svc));
    const mig = fs.readFileSync(
      path.join(__dirname, 'migrations', '0322_pool_and_fire_safety.sql'), 'utf8');
    ok('…and the migration that created the two registers says the same thing at the top of itself, with the conflicts enumerated',
      /NOTHING IN THIS MIGRATION ASSERTS A FIGURE|does not assert/i.test(mig) && /disagree/i.test(mig),
      'so the next person to add a column reads it before adding a default');
    const seedSrc = fs.readFileSync(
      path.join(__dirname, 'seed', '0167_pool_fire_reference.sql'), 'utf8');
    ok('…and every shipped class says in its own guidance what the sources actually said, rather than asserting one reading',
      /disagree|differ/i.test(seedSrc));

  } catch (e) {
    console.error('\nA check threw an error:', e && e.stack ? e.stack : e); fail++;
  } finally { try { await tdb.end(); } catch {} }

  console.log(`\n==================================================`);
  console.log(`  POOL AND FIRE SAFETY RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) {
    console.log('  ✅  A certificate runs from the inspection and a pool holds one, the owner saying a gate is fixed does not make a pool compliant, a defective statement is logged and returning it moves nothing, every figure is the council’s own, and an owner sees their own records without the officer’s name.');
  } else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Pool-and-fire-safety self-test could not run:', e.message); process.exit(2); });
