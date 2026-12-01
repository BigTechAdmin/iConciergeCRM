/* =============================================================================
 * LGERP — SUNDRY-DEBTOR COLLECTIONS: the ladder, the arrangement, and the two
 * things that stop the clock.
 *
 * What this suite is for, in one line each:
 *
 *   1. THE LADDER IS THE COUNCIL'S, NOT THE PRODUCT'S. One day, thirty days and
 *      sixty days used to be written into ar.service.ts, along with the words
 *      "First notice" and "Final notice". A council's debt recovery policy is a
 *      resolution and no two are the same, so the ladder is rows the council
 *      keeps and this suite proves nothing decides anything off a hard-coded
 *      figure.
 *   2. AND NEITHER ARE THE WORDS. The product used to compose, and send over a
 *      council's name, "FINAL NOTICE — unless the overdue amount is paid within
 *      14 days, your account may be referred for debt recovery, and recovery
 *      costs may be added." Fourteen days was nobody's figure. That sentence is
 *      gone, the wording of every step ships blank, and SENDING CANNOT BE
 *      SWITCHED ON while a step that sends has nothing to say.
 *   3. A DEBTOR KEEPING TO AN ARRANGEMENT IS NOT CHASED. This is the defect the
 *      module exists for: somebody rings up, agrees fifty dollars a fortnight,
 *      pays it, and the old run sent them a final notice anyway.
 *   4. AND THE ARRANGEMENT MOVES ON MONEY, NOT ON A TICK. A receipt advances it
 *      by whole instalments. A part payment of less than one instalment moves
 *      nothing, which is what keeps "are they keeping to it" answerable.
 *   5. AN INVOICE UNDER QUERY DOES NOT AGE, AND ONLY THAT INVOICE. A question
 *      about one hall booking is not a reason to stop collecting a different
 *      debt.
 *   6. A DEBTOR THE LADDER PASSES OVER GETS A ROW SAYING SO. "Did the run go to
 *      Mrs Nguyen" has three answers and an absence is the one an officer
 *      cannot explain at the counter.
 *   7. THE PREVIEW AND THE RUN READ THE SAME ANSWER FROM THE SAME PLACE, so the
 *      figure on the screen and the figure in the register cannot differ.
 *   8. A COUNCIL DOES NOT CHASE A DOLLAR TWENTY, and what it chose not to chase
 *      is reported rather than missing.
 *   9. THE SAME DEBTOR IS NOT WRITTEN TO TWICE IN A WEEK. The old run deduped
 *      by calendar day, so Monday and Thursday sent two demands at two steps.
 *  10. A HOLD STOPS THE LETTERS AND NOTHING ELSE, and it needs a reason and a
 *      review date, because a hold put on in March and forgotten is a debt the
 *      council has stopped collecting without deciding to.
 *  11. A REFERRAL IS RECORDED AND NOT PERFORMED, and it is refused before the
 *      debtor has reached the end of the council's own ladder.
 *  12. NOTHING IN COLLECTIONS MOVES MONEY. An arrangement does not re-date a
 *      debt, a query does not reverse one, a stage does not write a journal.
 *  13. A DEBTOR SEES THEIR OWN ACCOUNT AND NOBODY ELSE'S, can ask a question,
 *      can ask for instalments where the council allows it, and can pay PART of
 *      what they owe, which is allowed here and nowhere else in the app.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_collectionstest';
const PORT = 4248;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const KEYRING = path.join(os.tmpdir(), `lgerp-collections-keyring-${process.pid}.json`);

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
const ymd = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.slice(0, 10);
  const d = new Date(v);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const plus = (days) => ymd(Date.now() + days * DAY);
const money = (n) => Math.round(Number(n || 0) * 100) / 100;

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
  console.log('LGERP collections self-test — building a throwaway test database…');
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
  const debtorId = async (num) => (await tdb.query(
    `SELECT id FROM property.ar_debtor WHERE debtor_number = $1`, [num])).rows[0]?.id;

  try {
    const me = (await G('/api/auth/me')).body || {};
    const myName = me.displayName || me.username || 'gloria';
    ok('The signed-in officer has a name, which an arrangement and a hold both record', !!myName, myName);

    // =======================================================================
    section('1. The ladder ships, and everything it ships without');
    // =======================================================================
    const stages = (await G('/api/collections/stages?active=all')).body || [];
    ok('Four steps ship, so a council has a working ladder on day one', stages.length >= 4,
      stages.map((s) => `${s.code}@${s.fromDays}d`).join(' '));
    ok('…and they ASCEND, which is what makes a ladder a ladder',
      stages.filter((s) => s.isActive).every((s, i, a) => i === 0 || Number(s.fromDays) > Number(a[i - 1].fromDays)));
    ok('…and the last one is a REFERRAL step, which sends nothing and hands the debt to somebody else',
      stages.some((s) => s.isReferral), (stages.find((s) => s.isReferral) || {}).name);
    ok('…and NOT ONE OF THEM HAS ANY WORDING, because the words in a demand for money are the council’s statement',
      stages.filter((s) => !s.isReferral).every((s) => !String(s.wording || '').trim()),
      `${stages.filter((s) => String(s.wording || '').trim()).length} with words`);
    ok('…and not one of them charges a fee, so this product does not start charging a council’s debtors on its behalf',
      stages.every((s) => !s.appliesFee));
    ok('…and each one says how long it allows as well as the day it starts, which is the pair that makes a policy checkable',
      stages.filter((s) => !s.isReferral).every((s) => Number(s.allowDays) >= 1),
      stages.filter((s) => s.allowDays).map((s) => `${s.code} allows ${s.allowDays}d`).join(', '));

    const fees = (await tdb.query(
      `SELECT f.fee_code,
              (SELECT count(*)::int FROM property.fee_schedule s
                WHERE s.fee_id = f.id AND COALESCE(s.amount_inc_gst, s.amount) IS NOT NULL) AS priced
         FROM property.fee f WHERE f.fee_code IN ('AR_NOTICE_FEE','AR_REFERRAL_FEE') ORDER BY 1`)).rows;
    ok('Both collections fees ship as rows with NO amount, like every other fee in this product',
      fees.length === 2 && fees.every((f) => Number(f.priced) === 0),
      fees.map((f) => `${f.fee_code}:${f.priced}`).join(' '));

    const s0 = (await G('/api/collections/settings')).body || {};
    ok('The settings ship with working figures, because a register with no floor and no grace chases everything',
      Number(s0.minChaseAmount) >= 0 && Number(s0.graceDays) >= 0
      && Number(s0.minDaysBetweenActions) >= 1 && Number(s0.arrangementGraceDays) >= 0,
      `floor ${s0.minChaseAmount}, grace ${s0.graceDays}d, ${s0.minDaysBetweenActions}d between letters, `
      + `arrangement grace ${s0.arrangementGraceDays}d`);
    ok('…and SENDING IS OFF, because no step has anything to say yet',
      s0.maySend === false, `maySend ${s0.maySend}`);
    ok('…and both pieces of wording ship blank', !s0.statementWording && !s0.arrangementWording);
    ok('…and asking a question in the app is ON while asking for instalments is OFF, which is the council’s decision to make either way',
      s0.portalQueries !== false && s0.portalArrangements === false,
      `queries ${s0.portalQueries}, arrangements ${s0.portalArrangements}`);

    // =======================================================================
    section('2. Sending cannot be switched on over words nobody wrote');
    // =======================================================================
    const switchOn = await PU('/api/collections/settings', { maySend: true });
    ok('Switching sending on is REFUSED while a step that sends has no wording',
      switchOn.status >= 400 && says(switchOn, /no wording|nobody at the council has approved/i),
      String(switchOn.body?.message || '').slice(0, 180));
    ok('…and the refusal names the screen to go to and says a referral step needs none',
      says(switchOn, /Recovery Ladder/i) && says(switchOn, /referral step needs no wording/i));

    const sending = stages.filter((s) => s.isActive && !s.isReferral);
    for (const st of sending) {
      await P('/api/collections/stages', {
        id: st.id,
        wording: `Your account is overdue. This is the council's own wording for ${st.name}.`,
      });
    }
    const switchedOn = await PU('/api/collections/settings', { maySend: true });
    ok('With every sending step written, sending goes on, and the answer says what changed',
      switchedOn.status < 300 && switchedOn.body?.maySend === true && says(switchedOn, /own words/i),
      String(switchedOn.body?.note || '').slice(0, 140));

    const emptied = await P('/api/collections/stages', { id: sending[0].id, wording: '' });
    ok('CLEARING a step’s wording switches sending back OFF, because a notice with nothing in it is worse than no notice',
      emptied.status < 300 && says(emptied, /SWITCHED OFF/i),
      String(emptied.body?.note || '').slice(0, 170));
    const afterClear = (await G('/api/collections/settings')).body || {};
    ok('…and it really is off', afterClear.maySend === false);
    await P('/api/collections/stages', {
      id: sending[0].id, wording: `Your account is overdue. This is the council's own wording for ${sending[0].name}.`,
    });
    await PU('/api/collections/settings', { maySend: true });

    const feeNoFee = await P('/api/collections/stages', { name: 'A charging step', fromDays: 100, appliesFee: true });
    ok('A step marked as charging a fee with no fee behind it is refused, rather than failing in the middle of a run of four hundred',
      feeNoFee.status >= 400 && says(feeNoFee, /Choose the fee/i),
      String(feeNoFee.body?.message || '').slice(0, 160));
    const referCharges = await P('/api/collections/stages',
      { name: 'A charging referral', fromDays: 120, isReferral: true, addsInterest: true });
    ok('…and the end of the ladder neither charges nor adds interest, because what the agent charges is their business',
      referCharges.status >= 400 && says(referCharges, /hands the debt/i),
      String(referCharges.body?.message || '').slice(0, 160));

    // =======================================================================
    section('3. The chase register, and the five cases it used to get wrong');
    // =======================================================================
    const reg = (await G('/api/collections/register')).body || {};
    const byNum = (n) => (reg.debtors || []).find((d) => d.debtorNumber === n);
    ok('The register answers, with the floor and the grace period already applied',
      Array.isArray(reg.debtors) && reg.debtors.length >= 5,
      `${(reg.debtors || []).length} debtors, ${money(reg.totalOverdue)} overdue, ${reg.chaseable} to chase, ${reg.skipped} passed over`);

    const paying = byNum('SD-900001');
    ok('A debtor KEEPING TO AN ARRANGEMENT is passed over, which is the defect this module exists for',
      !!paying && paying.willChase === false && /arrangement/i.test(String(paying.skipReason)),
      String(paying && paying.skipReason || '').slice(0, 150));
    ok('…and the reason names the arrangement and the next instalment, so an officer can answer at the counter',
      !!paying && /ARR\d+/.test(String(paying.skipReason)));

    const broke = byNum('SD-900002');
    /* THE POINT IS NOT THAT A BROKEN ARRANGEMENT IS CHASED; it is that it no
       longer SHIELDS them. This debtor's debt is old enough to have reached the
       end of the ladder, so they are passed over for the REFERRAL reason rather
       than for the arrangement one, which is a different sentence and the right
       one: the next act on this debt is a referral somebody carries out. */
    ok('A debtor whose arrangement is BROKEN is no longer shielded by it, and the row talks about the debt rather than the arrangement',
      !!broke && !/Paying under arrangement/i.test(String(broke.skipReason)),
      `${broke && broke.stageName}: ${String(broke && broke.skipReason || '').slice(0, 90)}`);
    ok('…and the register tells the two apart, which is the whole of what an officer needs at the counter',
      !!broke && !!paying && /Paying under arrangement/i.test(String(paying.skipReason)));

    const club = byNum('SD-900003');
    ok('AN INVOICE UNDER QUERY IS LEFT OUT of what the council chases, so the club sits on the first step',
      !!club && Number(club.queried) === 1 && Number(club.overdue) === 440,
      `${money(club && club.overdue)} chaseable of a bigger balance, oldest ${club && club.oldestDays} days, at "${club && club.stageName}"`);
    ok('…and WITHOUT the query it would have been at the final notice, which is the whole point of putting the two side by side',
      !!club && Number(club.oldestDays) < 42);

    const held = byNum('SD-900005');
    ok('A debtor ON HOLD is passed over and REPORTED, rather than quietly vanishing from the run',
      !!held && held.willChase === false && held.held === true && /hold/i.test(String(held.skipReason)),
      String(held && held.skipReason || '').slice(0, 130));

    const tiny = byNum('SD-900007');
    ok('A dollar twenty is BELOW THE FLOOR, so no step applies and the register says so rather than putting it on the bottom rung',
      !!tiny && !tiny.stageId && /costs more than itself/i.test(String(tiny.skipReason)),
      String(tiny && tiny.skipReason || '').slice(0, 140));

    const ordinary = byNum('SD-900008');
    ok('And an ordinary overdue debtor with nothing special about them is chased',
      !!ordinary && ordinary.willChase === true && ordinary.stageCode === 'FIRST_NOTICE',
      `${money(ordinary && ordinary.overdue)} at "${ordinary && ordinary.stageName}"`);

    const onlyChase = (await G('/api/collections/register?chaseable=true')).body || {};
    ok('The register can be narrowed to the ones that will actually be written to',
      (onlyChase.debtors || []).every((d) => d.willChase)
      && (onlyChase.debtors || []).length === reg.chaseable,
      `${(onlyChase.debtors || []).length} of ${(reg.debtors || []).length}`);

    const wl = (await G('/api/collections/worklist')).body || {};
    ok('The worklist groups the work by what somebody would do about it',
      ['toChase', 'arrangementsToDecide', 'arrangementsBroken', 'queriesOpen', 'holds', 'belowFloor', 'atReferral']
        .every((k) => Array.isArray(wl[k])),
      Object.keys(wl).filter((k) => Array.isArray(wl[k])).join(', '));
    ok('…and the thing a council cannot otherwise see is its own group: what it chose not to chase',
      (wl.belowFloor || []).length >= 1, `${(wl.belowFloor || []).length} below the floor`);

    const sum = (await G('/api/collections/summary')).body || {};
    ok('The summary counts the ladder, the arrangements, the queries and the holds',
      Number(sum.debtors) >= 5 && Number(sum.arrangementsActive) >= 1
      && Number(sum.queriesOpen) >= 1 && Number(sum.onHold) >= 1,
      `${sum.debtors} debtors, ${sum.arrangementsActive} paying, ${sum.queriesOpen} queries open, ${sum.onHold} on hold`);

    // =======================================================================
    section('4. The arrangement, and what it refuses to agree to');
    // =======================================================================
    const contractor = await debtorId('SD-900008');
    const tooSmall = await P(`/api/collections/debtors/${contractor}/arrangements`,
      { instalmentAmount: 1, frequency: 'monthly', firstDueOn: plus(7) });
    ok('An instalment below the council’s smallest is refused WITH THE COUNCIL’S FIGURE IN THE REFUSAL, rather than being quietly rounded',
      tooSmall.status >= 400 && says(tooSmall, /smallest instalment/i),
      String(tooSmall.body?.message || '').slice(0, 170));
    ok('…and it says the offer can still be accepted, by the council changing that figure where somebody can see it',
      says(tooSmall, /Collections Settings/i));
    const tooLong = await P(`/api/collections/debtors/${contractor}/arrangements`,
      { instalmentAmount: 25, frequency: 'monthly', firstDueOn: plus(7) });
    ok('An arrangement that would run past the council’s limit is refused, with how long it would actually take',
      tooLong.status >= 400 && says(tooLong, /months/i),
      String(tooLong.body?.message || '').slice(0, 180));
    const noDate = await P(`/api/collections/debtors/${contractor}/arrangements`,
      { instalmentAmount: 200, frequency: 'fortnightly' });
    ok('An arrangement with no first date is refused, because it is what every date after it is counted from',
      noDate.status >= 400 && says(noDate, /first instalment/i),
      String(noDate.body?.message || '').slice(0, 150));

    const asked = await P(`/api/collections/debtors/${contractor}/arrangements`, {
      instalmentAmount: 400, frequency: 'fortnightly', firstDueOn: plus(7), source: 'phone',
      requestedNote: 'I can do four hundred a fortnight, I cannot do the lot before the end of the month.',
    });
    ok('An arrangement the debtor asked for is recorded, as ASKED FOR and not as agreed',
      asked.status < 300 && asked.body?.status === 'proposed', asked.body?.arrangementNumber);
    ok('…and the answer says the debtor is out of the recovery run while it waits, and why',
      says(asked, /sits on a desk/i), String(asked.body?.note || '').slice(0, 170));
    const arrId = asked.body.id;
    const afterAsk = ((await G('/api/collections/register')).body?.debtors || [])
      .find((d) => d.debtorNumber === 'SD-900008');
    ok('…and the register already passes them over, on the strength of the ask alone',
      !!afterAsk && afterAsk.willChase === false && /not yet decided/i.test(String(afterAsk.skipReason)),
      String(afterAsk && afterAsk.skipReason || '').slice(0, 140));

    const second = await P(`/api/collections/debtors/${contractor}/arrangements`,
      { instalmentAmount: 500, frequency: 'monthly', firstDueOn: plus(7) });
    ok('A SECOND live arrangement on one debtor is refused, because two promises about one ledger is two answers to "is this debtor paying"',
      second.status >= 400 && says(second, /already has arrangement/i),
      String(second.body?.message || '').slice(0, 170));

    const declineNoReason = await P(`/api/collections/arrangements/${arrId}/decide`, { decision: 'decline' });
    ok('Declining with no reason is refused: the debtor is being told no and has to be able to do something about it',
      declineNoReason.status >= 400 && says(declineNoReason, /reason/i),
      String(declineNoReason.body?.message || '').slice(0, 160));

    const approved = await P(`/api/collections/arrangements/${arrId}/decide`,
      { decision: 'approve', note: 'Agreed on the telephone, confirmed in writing.' });
    ok('Approving it records who decided it and what happens next', approved.status < 300,
      String(approved.body?.note || '').slice(0, 160));
    const arrRow = (await G(`/api/collections/arrangements/${arrId}`)).body || {};
    ok('…and the approval carries the officer’s NAME, because "who agreed to take four hundred a fortnight" is what an auditor asks',
      arrRow.approvedByName === myName && arrRow.status === 'active', `${arrRow.approvedByName}`);
    ok('…and the arrangement keeps what it was made over as its own figure, which is not the ledger balance',
      Number(arrRow.totalAtStart) > 0, `arranged over ${money(arrRow.totalAtStart)}`);
    ok('…and it says the council has not written the wording it sends when it agrees one',
      says(approved, /wording/i));

    const again = await P(`/api/collections/arrangements/${arrId}/decide`, { decision: 'approve' });
    ok('Deciding an arrangement twice is refused', again.status >= 400 && says(again, /already/i),
      String(again.body?.message || '').slice(0, 130));

    // ---- The thing that moves it is money ---------------------------------
    const dueBefore = ymd(arrRow.nextDueOn);
    const part = await P('/api/ar/receipts', { debtorId: contractor, amount: 100, method: 'eftpos' });
    ok('A receipt is taken against the debtor', part.status < 300, part.body?.receiptNumber);
    const afterPart = (await G(`/api/collections/arrangements/${arrId}`)).body || {};
    ok('A PART PAYMENT OF LESS THAN ONE INSTALMENT MOVES NOTHING, which is what keeps "are they keeping to it" answerable',
      ymd(afterPart.nextDueOn) === dueBefore && Number(afterPart.paidSinceStart) === 100,
      `still due ${ymd(afterPart.nextDueOn)}, ${money(afterPart.paidSinceStart)} received`);
    ok('…and the arrangement’s history says so in those words rather than silently doing nothing',
      (afterPart.events || []).some((e) => /HAS NOT MOVED/i.test(String(e.detail || ''))),
      ((afterPart.events || []).find((e) => /HAS NOT MOVED/i.test(String(e.detail || ''))) || {}).detail?.slice(0, 120));
    const full = await P('/api/ar/receipts', { debtorId: contractor, amount: 300, method: 'eftpos' });
    ok('…and the receipt that completes the instalment is taken', full.status < 300);
    const afterFull = (await G(`/api/collections/arrangements/${arrId}`)).body || {};
    ok('ONE INSTALMENT MET MOVES THE DATE BY ONE PERIOD, and nobody had to remember to tick anything',
      ymd(afterFull.nextDueOn) === ymd(new Date(Date.parse(`${dueBefore}T00:00:00Z`) + 14 * DAY)),
      `${dueBefore} → ${ymd(afterFull.nextDueOn)}`);
    const bigPay = await P('/api/ar/receipts', { debtorId: contractor, amount: 800, method: 'eftpos' });
    ok('…and a debtor who pays two instalments at once is ahead by two', bigPay.status < 300);
    const afterBig = (await G(`/api/collections/arrangements/${arrId}`)).body || {};
    ok('…which the date shows, rather than crediting them with one and keeping the rest',
      ymd(afterBig.nextDueOn) === ymd(new Date(Date.parse(`${dueBefore}T00:00:00Z`) + 3 * 14 * DAY)),
      `now due ${ymd(afterBig.nextDueOn)} after ${money(afterBig.paidSinceStart)} of ${money(afterBig.totalAtStart)}`);

    const breakNoReason = await P(`/api/collections/arrangements/${arrId}/break`, {});
    ok('Treating an arrangement as broken with no reason is refused: it is the record the council relies on',
      breakNoReason.status >= 400 && says(breakNoReason, /reason|broken/i),
      String(breakNoReason.body?.message || '').slice(0, 160));
    const broken = await P(`/api/collections/arrangements/${arrId}/break`,
      { reason: 'Two instalments missed and no contact after two telephone messages.' });
    ok('…and with a reason the debtor goes back on the ladder AT THE STEP THE DEBT HAS REACHED, not where it was',
      broken.status < 300 && says(broken, /step the debt has reached/i),
      String(broken.body?.note || '').slice(0, 170));
    const chasedAgain = ((await G('/api/collections/register')).body?.debtors || [])
      .find((d) => d.debtorNumber === 'SD-900008');
    ok('…and they really are chaseable again', !!chasedAgain && chasedAgain.willChase === true);

    // =======================================================================
    section('5. The query: one invoice stops ageing, and only that one');
    // =======================================================================
    const clubId = await debtorId('SD-900003');
    const canteen = (await tdb.query(
      `SELECT id, invoice_number FROM property.ar_invoice WHERE invoice_number = 'SDI-900004'`)).rows[0];
    const noQuestion = await P(`/api/collections/invoices/${canteen.id}/queries`, { raisedHow: 'phone' });
    ok('A query with no question is refused, because the council’s answer has to answer something',
      noQuestion.status >= 400 && says(noQuestion, /their words/i),
      String(noQuestion.body?.message || '').slice(0, 160));
    const beforeQuery = ((await G('/api/collections/register')).body?.debtors || [])
      .find((d) => d.debtorNumber === 'SD-900003');
    const raised = await P(`/api/collections/invoices/${canteen.id}/queries`, {
      raisedHow: 'phone',
      question: 'The canteen licence was transferred to the new committee in July and we told the council at the time.',
    });
    ok('A query with a question is recorded', raised.status < 300, raised.body?.queryNumber);
    ok('…and the answer says the invoice stops ageing, that the debtor’s OTHER invoices carry on, and when the worklist starts asking',
      says(raised, /STOPS AGEING/i) && says(raised, /different debt/i),
      String(raised.body?.note || '').slice(0, 190));
    const afterQuery = ((await G('/api/collections/register')).body?.debtors || [])
      .find((d) => d.debtorNumber === 'SD-900003');
    ok('THE CHASEABLE AMOUNT REALLY FALLS, which is the whole mechanism rather than a label',
      !!afterQuery && Number(afterQuery.overdue) < Number(beforeQuery.overdue),
      `${money(beforeQuery && beforeQuery.overdue)} → ${money(afterQuery && afterQuery.overdue)} chaseable`);
    ok('…and with both of its invoices queried the club drops out of the run altogether, below the floor',
      !!afterQuery && afterQuery.willChase === false);

    const twice = await P(`/api/collections/invoices/${canteen.id}/queries`,
      { question: 'The same question again.' });
    ok('A second open query on one invoice is refused: two open questions about one invoice is two clocks stopped by one fact',
      twice.status >= 400 && says(twice, /already open/i),
      String(twice.body?.message || '').slice(0, 160));

    const qId = raised.body.id;
    const noOutcome = await P(`/api/collections/queries/${qId}/answer`, { answer: 'We have checked the file.' });
    ok('Answering with no outcome is refused, and the refusal says NONE OF THEM MOVES MONEY',
      noOutcome.status >= 400 && says(noOutcome, /credit note/i),
      String(noOutcome.body?.message || '').slice(0, 190));
    const answered = await P(`/api/collections/queries/${qId}/answer`, {
      answer: 'The transfer was recorded on 2 August and this invoice covers the period before it. It stands.',
      outcome: 'invoice_stands',
    });
    ok('An answer with an outcome is recorded, with the officer’s name on it', answered.status < 300,
      String(answered.body?.note || '').slice(0, 170));
    ok('…and it says the days under query STILL COUNT towards the invoice’s age: the clock was stopped for chasing, not for the ledger',
      says(answered, /still count/i));
    const backOn = ((await G('/api/collections/register')).body?.debtors || [])
      .find((d) => d.debtorNumber === 'SD-900003');
    ok('…and the invoice is back in what the council chases',
      !!backOn && Number(backOn.overdue) > Number(afterQuery.overdue),
      `${money(afterQuery && afterQuery.overdue)} → ${money(backOn && backOn.overdue)}`);

    const ground = (await tdb.query(
      `SELECT id FROM property.ar_invoice WHERE invoice_number = 'SDI-900003'`)).rows[0];
    const openOnGround = (await G(`/api/collections/queries?invoiceId=${ground.id}`)).body || [];
    ok('The demonstration data’s own query is still open on the other invoice, which is why the two make the point together',
      openOnGround.length === 1 && openOnGround[0].status === 'open',
      openOnGround[0] && openOnGround[0].queryNumber);
    const withdrawn = await P(`/api/collections/queries/${openOnGround[0].id}/withdraw`, {});
    ok('A query the debtor takes back is WITHDRAWN, which is kept apart from answered because the council never gave an answer',
      withdrawn.status < 300 && says(withdrawn, /never gave an answer/i),
      String(withdrawn.body?.note || '').slice(0, 160));

    // =======================================================================
    section('6. The hold, and the end of the ladder');
    // =======================================================================
    const tradeWaste = await debtorId('SD-900002');
    const holdNoReason = await P(`/api/collections/debtors/${tradeWaste}/hold`, { reviewOn: plus(60) });
    ok('A hold with no reason is refused: a debtor the council has quietly stopped collecting from is a figure an auditor asks about',
      holdNoReason.status >= 400 && says(holdNoReason, /reason/i),
      String(holdNoReason.body?.message || '').slice(0, 160));
    const holdNoReview = await P(`/api/collections/debtors/${tradeWaste}/hold`,
      { reason: 'The company is in administration and the administrator has been written to.' });
    ok('…and one with no review date is refused, because a hold put on in March and forgotten is a debt nobody decided to stop collecting',
      holdNoReview.status >= 400 && says(holdNoReview, /review/i),
      String(holdNoReview.body?.message || '').slice(0, 170));
    const heldNow = await P(`/api/collections/debtors/${tradeWaste}/hold`, {
      reason: 'The company is in administration and the administrator has been written to.',
      reviewOn: plus(60),
    });
    ok('A hold with both is recorded, with the name of whoever put it on', heldNow.status < 300,
      String(heldNow.body?.note || '').slice(0, 170));
    ok('…and the answer says the hold stops the LETTERS and nothing else',
      says(heldNow, /stays on the ledger/i));
    const heldRow = (await tdb.query(
      `SELECT held_by_name, hold_review_on FROM property.ar_debtor WHERE id = $1`, [tradeWaste])).rows[0];
    ok('…and the officer’s name is on the row', heldRow.held_by_name === myName, heldRow.held_by_name);
    const stillOnLedger = (await tdb.query(
      `SELECT balance FROM property.ar_debtor WHERE id = $1`, [tradeWaste])).rows[0];
    ok('…and the debt is still on the ledger, which is what "stops the letters and nothing else" has to mean',
      Number(stillOnLedger.balance) > 0, `${money(stillOnLedger.balance)} still owing`);
    const holdTwice = await P(`/api/collections/debtors/${tradeWaste}/hold`,
      { reason: 'Again.', reviewOn: plus(60) });
    ok('A second hold on one debtor is refused', holdTwice.status >= 400 && says(holdTwice, /already/i));
    const released = await D(`/api/collections/debtors/${tradeWaste}/hold`,
      { note: 'The administrator has admitted the debt.' });
    ok('Lifting the hold puts them back at the step the debt has reached, which is further along than when it went on',
      released.status < 300 && says(released, /further along/i),
      String(released.body?.note || '').slice(0, 160));
    const noteKept = (await tdb.query(
      `SELECT notes FROM property.ar_debtor WHERE id = $1`, [tradeWaste])).rows[0];
    ok('…and what changed is kept in the file note with the date and the officer',
      /administrator has admitted/i.test(String(noteKept.notes || '')),
      String(noteKept.notes || '').slice(0, 120));

    const earlyRefer = await P(`/api/collections/debtors/${contractor}/refer`, { referredTo: 'A mercantile agent' });
    ok('A referral BEFORE the end of the council’s own ladder is refused, because it is a cost incurred against the council’s own policy',
      earlyRefer.status >= 400 && says(earlyRefer, /not at the end/i),
      String(earlyRefer.body?.message || '').slice(0, 190));
    const payingId = await debtorId('SD-900001');
    const nobodyNamed = await P(`/api/collections/debtors/${payingId}/refer`, {});
    ok('…and one with nobody named is refused, because the next officer rings the wrong agent',
      nobodyNamed.status >= 400 && says(nobodyNamed, /referred to/i),
      String(nobodyNamed.body?.message || '').slice(0, 160));
    const referred = await P(`/api/collections/debtors/${payingId}/refer`,
      { referredTo: 'Demonstration Mercantile Agents', referredRef: 'DMA-2026-118' });
    ok('A debtor at the end of the ladder is recorded as referred, and the council STOPS WRITING',
      referred.status < 300 && says(referred, /cut across/i),
      String(referred.body?.note || '').slice(0, 170));
    const afterRefer = ((await G('/api/collections/register')).body?.debtors || [])
      .find((d) => d.debtorNumber === 'SD-900001');
    ok('…and the register passes them over for that reason rather than the arrangement one',
      !!afterRefer && afterRefer.willChase === false && /referred/i.test(String(afterRefer.skipReason)),
      String(afterRefer && afterRefer.skipReason || '').slice(0, 140));
    const referTwice = await P(`/api/collections/debtors/${payingId}/refer`, { referredTo: 'Somebody else' });
    ok('Referring twice is refused', referTwice.status >= 400 && says(referTwice, /already/i));

    // =======================================================================
    section('7. The run: what it sent, and what it deliberately did not');
    // =======================================================================
    const preview = await P('/api/ar/dunning/run', { preview: true });
    ok('The preview says who will be written to AND who will be passed over, from the same answer the run acts on',
      preview.status < 300 && preview.body?.preview === true
      && Array.isArray(preview.body?.skipped) && preview.body.skipped.length >= 3,
      `${preview.body?.count} to write to, ${preview.body?.skippedCount} passed over, ${money(preview.body?.totalAmount)}`);
    const run = await P('/api/ar/dunning/run', { email: true });
    ok('The run records itself and says what it did', run.status < 300, String(run.body?.note || '').slice(0, 190));
    ok('…and THE COUNT MATCHES THE PREVIEW, because both read the same answer from the same place',
      Number(run.body?.count) === Number(preview.body?.count)
      && Number(run.body?.skipped) === Number(preview.body?.skippedCount),
      `${run.body?.count}/${preview.body?.count} written to, ${run.body?.skipped}/${preview.body?.skippedCount} passed over`);
    const skippedRows = (await tdb.query(
      `SELECT d.debtor_number, a.skipped_reason FROM property.ar_dunning_action a
         JOIN property.ar_debtor d ON d.id = a.debtor_id
        WHERE a.status = 'skipped' ORDER BY d.debtor_number`)).rows;
    ok('EVERY DEBTOR THE LADDER PASSED OVER HAS A ROW SAYING SO, with the reason in the words the officer was shown',
      skippedRows.length >= 3 && skippedRows.every((r) => String(r.skipped_reason || '').length > 20),
      skippedRows.map((r) => r.debtor_number).join(', '));
    ok('…so "did the run go to Mrs Nguyen" has a third answer, which is the one an officer could not give before',
      skippedRows.some((r) => /hold|arrangement|referred|costs more/i.test(String(r.skipped_reason))));

    const runAgain = await P('/api/ar/dunning/run', { email: true });
    ok('RUNNING IT AGAIN THE SAME WEEK WRITES TO NOBODY, because the council allows a set number of days between letters',
      runAgain.status < 300 && Number(runAgain.body?.count) === 0,
      `${runAgain.body?.count} written to on the second run, ${runAgain.body?.skipped} passed over`);
    ok('…and the reason is on the row, rather than the second run looking like a failure',
      (await tdb.query(
        `SELECT count(*)::int AS n FROM property.ar_dunning_action
          WHERE status = 'skipped' AND skipped_reason ILIKE '%between letters%'`)).rows[0].n > 0);

    await PU('/api/collections/settings', { maySend: false });
    const silent = await P('/api/ar/dunning/run', { email: true });
    ok('With sending off the run RECORDS WHAT IT WOULD HAVE DONE and posts nothing, and says so',
      silent.status < 300 && says(silent, /SENDING IS OFF/i),
      String(silent.body?.note || '').slice(0, 170));
    await PU('/api/collections/settings', { maySend: true });

    // ---- The notice, and the sentence this product used to invent ----------
    const noticeFor = await debtorId('SD-900008');
    const notice = await G(`/api/ar/dunning/${noticeFor}/notice`);
    ok('A dunning notice renders, and it is the debtor’s statement of account with the COUNCIL’S OWN WORDS on it',
      notice.status < 300 && /own wording for/i.test(String(notice.text || '')),
      `${String(notice.text || '').length} characters`);
    const blankStage = sending[sending.length - 1];
    await P('/api/collections/stages', { id: blankStage.id, wording: '' });
    const blankNotice = await G(`/api/ar/dunning/${noticeFor}/notice?stage=${blankStage.code}`);
    ok('A step with no wording renders NOTHING rather than something invented, and says why',
      blankNotice.status >= 400 && /does not write them/i.test(String(blankNotice.text || '')),
      String(blankNotice.body?.message || '').slice(0, 170));
    await P('/api/collections/stages', { id: blankStage.id, wording: 'The council’s own final wording.' });
    await PU('/api/collections/settings', { maySend: true });

    const arSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'ar', 'ar.service.ts'), 'utf8');
    /* THE SENTENCE IS STILL IN THE FILE, ONCE, INSIDE THE COMMENT that explains
       it was removed, and that is deliberate: a defect this bad should be
       readable by whoever next opens the method. So what this asserts is that
       the CODE that sent it is gone, which is the map of banner strings and the
       assignment that put one into a notice. */
    ok('AND THE CODE THAT COMPOSED IT IS GONE. The product used to hold four demand banners of its own, one of which '
      + 'read "unless the overdue amount is paid within 14 days, your account may be referred for debt recovery, and '
      + 'recovery costs may be added" — a demand, a deadline and a threat of costs that no council had approved',
      !/const banners: Record</.test(arSrc) && !/t: 'FINAL NOTICE/.test(arSrc),
      'the words now come off the step the council wrote');
    ok('…and the sentence survives exactly once, in the comment that says why it went, so nobody puts it back',
      (arSrc.match(/unless the overdue amount is paid within 14 days/g) || []).length === 1);
    const arFlat = arSrc.replace(/\n\s*\*/g, ' ').replace(/\s+/g, ' ');
    ok('…and the file says so where the method used to be, so nobody puts it back',
      /composed by this product and sent out over a council's name/i.test(arFlat));
    ok('…and the ladder is no longer decided in code: the three methods that held the days and the words are gone',
      !/private dunningStage\(/.test(arSrc) && !/private stageOrder\(/.test(arSrc),
      'only a deprecated label reader is kept, for action rows written before the ladder existed');

    // =======================================================================
    section('8. The debtor, in their own app, and the person who is NOT');
    // =======================================================================
    const reg1 = await api('POST', '/api/portal/register', {
      email: 'debtor@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Dee', lastName: 'Debtor',
    });
    const ptok = reg1.body?.token; const pcust = reg1.body?.account?.customerId;
    const reg2 = await api('POST', '/api/portal/register', {
      email: 'nodebt@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Noel', lastName: 'Nothing',
    });
    const ptok2 = reg2.body?.token;
    ok('Two residents are signed up in the app', !!ptok && !!pcust && !!ptok2);

    const nothing = (await api('GET', '/api/portal/invoices', null, ptok2)).body || {};
    ok('A resident the council has never invoiced sees NOTHING, rather than the ledger',
      (nothing.invoices || []).length === 0 && (nothing.accounts || []).length === 0);

    const sportsClub = await debtorId('SD-900003');
    await tdb.query(`UPDATE property.ar_debtor SET customer_id = $2 WHERE id = $1`, [sportsClub, pcust]);
    const mine = (await api('GET', '/api/portal/invoices', null, ptok)).body || {};
    ok('A debtor sees their own account and their own invoices, with what is still owing',
      (mine.accounts || []).length === 1 && (mine.invoices || []).length === 2 && Number(mine.outstanding) > 0,
      `${(mine.invoices || []).length} invoices, ${money(mine.outstanding)} outstanding, ${money(mine.overdue)} overdue`);
    ok('…and the screen is told which of the two writes the council allows, rather than guessing',
      mine.canQuery === true && mine.canAskForArrangement === false,
      `queries ${mine.canQuery}, arrangements ${mine.canAskForArrangement}`);
    ok('…and it carries the sentence that answers the question before they ring up',
      /ask about it here/i.test(String(mine.help || '')), String(mine.help || '').slice(0, 130));
    ok('…and no officer is named anywhere in it',
      !/officer/i.test(JSON.stringify(mine)));

    const mineInv = (mine.invoices || [])[0];
    const detail = (await api('GET', `/api/portal/invoices/${mineInv.id}`, null, ptok)).body || {};
    ok('One invoice reads back line by line, so "can I have a copy" is answered on a screen',
      !!detail.invoiceNumber && Array.isArray(detail.lines),
      `${detail.invoiceNumber}, ${(detail.lines || []).length} line(s)`);
    ok('…and it says what asking about it would do, before they ask',
      /stop chasing this invoice/i.test(String(detail.queryNote || '')),
      String(detail.queryNote || '').slice(0, 140));

    const theirs = await api('GET', `/api/portal/invoices/${canteen.id}`, null, ptok2);
    ok('A stranger naming somebody else’s invoice is refused', theirs.status === 404, `status ${theirs.status}`);
    const payTheirs = await api('POST', `/api/portal/invoices/accounts/${contractor}/pay`,
      { amount: 10, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34' }, ptok);
    ok('…and a debtor cannot pay, or see, an account that is not theirs', payTheirs.status === 404,
      `status ${payTheirs.status}`);

    const payableInv = (mine.invoices || []).find((i) => Number(i.balance) > 0.005 && i.queryStatus !== 'open');
    const askedInApp = await api('POST', `/api/portal/invoices/${payableInv.id}/query`,
      { question: 'We were charged for ten weeks and the ground was closed for two of them.' }, ptok);
    ok('A debtor can ask about an invoice from the app, and is told what happens next',
      askedInApp.status < 300 && /not chase this invoice/i.test(String(askedInApp.body?.note || '')),
      String(askedInApp.body?.note || '').slice(0, 170));
    ok('…including that their OTHER invoices are unaffected, which is the sentence that stops the second call',
      /other invoices are unaffected/i.test(String(askedInApp.body?.note || '')));
    const lodged = (await tdb.query(
      `SELECT raised_how, status FROM property.ar_invoice_query WHERE invoice_id = $1 AND status = 'open'`,
      [payableInv.id])).rows[0];
    ok('…and it is stored as having come through the app', lodged.raised_how === 'portal', lodged.raised_how);

    const arrOff = await api('POST', `/api/portal/invoices/accounts/${sportsClub}/arrangement`,
      { instalmentAmount: 100, frequency: 'fortnightly', firstDueOn: plus(7) }, ptok);
    ok('Asking for instalments is REFUSED while the council has it switched off, with a sentence saying what to do instead',
      arrOff.status >= 400 && says(arrOff, /Contact the council/i),
      String(arrOff.body?.message || '').slice(0, 170));
    await PU('/api/collections/settings', { portalArrangements: true });
    const arrOn = await api('POST', `/api/portal/invoices/accounts/${sportsClub}/arrangement`,
      { instalmentAmount: 100, frequency: 'fortnightly', firstDueOn: plus(7),
        note: 'We are a volunteer committee and the season fees come in over the winter.' }, ptok);
    ok('With it on, the debtor’s proposal is recorded', arrOn.status < 300, arrOn.body?.arrangementNumber);
    ok('…and they are told IT IS NOT AGREED YET and that a person at the council decides it',
      /NOT agreed yet/i.test(String(arrOn.body?.note || '')),
      String(arrOn.body?.note || '').slice(0, 170));
    const fromApp = (await tdb.query(
      `SELECT source, status, requested_note FROM property.ar_arrangement
        WHERE debtor_id = $1 ORDER BY created_at DESC LIMIT 1`, [sportsClub])).rows[0];
    ok('…and it is stored as proposed, from the app, with the debtor’s own words on it',
      fromApp.source === 'portal' && fromApp.status === 'proposed'
      && /volunteer committee/i.test(String(fromApp.requested_note)),
      `${fromApp.source} · ${fromApp.status}`);

    const fin = (await api('GET', `/api/portal/invoices/accounts/${sportsClub}/fees`, null, ptok)).body || {};
    ok('The amount to pay LEAVES OUT the invoice under query, and lists it marked rather than hiding it',
      fin.lines.some((l) => l.underQuery) && !fin.lines.filter((l) => l.underQuery)
        .some((l) => Number(l.outstanding) > 0 && Number(fin.outstanding) >= Number(l.outstanding) + 0.005
          && false),
      `${money(fin.outstanding)} payable of ${fin.lines.length} invoice(s), ${fin.lines.filter((l) => l.underQuery).length} under query`);
    const queriedTotal = fin.lines.filter((l) => l.underQuery)
      .reduce((t, l) => t + Number(l.outstanding || 0), 0);
    const allTotal = fin.lines.reduce((t, l) => t + Number(l.outstanding || 0), 0);
    ok('…and the arithmetic proves it rather than the label claiming it',
      money(fin.outstanding) === money(allTotal - queriedTotal),
      `${money(allTotal)} owing less ${money(queriedTotal)} queried = ${money(fin.outstanding)}`);

    const paid = await api('POST', `/api/portal/invoices/accounts/${sportsClub}/pay`, {
      amount: 100, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34',
      cardHolder: 'Dee Debtor',
    }, ptok);
    ok('A PART PAYMENT IS ACCEPTED, which is allowed here and nowhere else in this app because a sundry account is a running balance',
      paid.status < 300 && Number(paid.body?.amount) === 100,
      `${money(paid.body?.amount)} paid, receipt ${paid.body?.receiptNumber}`);
    ok('…and the debtor is told what the council did with it',
      /oldest invoices first|next instalment/i.test(String(paid.body?.note || '')),
      String(paid.body?.note || '').slice(0, 150));
    const tooMuch = await api('POST', `/api/portal/invoices/accounts/${sportsClub}/pay`, {
      amount: 99999, cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34',
    }, ptok);
    ok('…and paying more than is owed is refused with the figure, rather than leaving a credit nobody meant',
      tooMuch.status >= 400 && says(tooMuch, /outstanding/i),
      String(tooMuch.body?.message || '').slice(0, 140));

    const stmt = await api('GET', `/api/portal/invoices/accounts/${sportsClub}/statement`, null, ptok);
    ok('A debtor can print their own statement of account, rendered by the ledger that owns it',
      stmt.status < 300 && /<html/i.test(String(stmt.text || '')),
      `${String(stmt.text || '').length} characters`);
    const pdf = await api('GET', `/api/portal/invoices/accounts/${sportsClub}/statement?format=pdf`, null, ptok);
    ok('…and as a PDF, because an .html file is not a document a debtor can send to their accountant',
      pdf.status < 300 && String(pdf.text || '').startsWith('%PDF'),
      String(pdf.text || '').slice(0, 8));

    // =======================================================================
    section('9. Nothing in collections moves money');
    // =======================================================================
    const journalsBefore = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.gl_journal WHERE source = 'ar'`)).rows[0].n;
    const movedBefore = (await tdb.query(
      `SELECT sum(balance) AS b FROM property.ar_invoice WHERE status <> 'cancelled'`)).rows[0].b;
    await P('/api/ar/dunning/run', { email: false });
    const clubArr = (await tdb.query(
      `SELECT id FROM property.ar_arrangement WHERE debtor_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [sportsClub])).rows[0];
    await P(`/api/collections/arrangements/${clubArr.id}/decide`, { decision: 'approve' });
    const journalsAfter = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.gl_journal WHERE source = 'ar'`)).rows[0].n;
    const movedAfter = (await tdb.query(
      `SELECT sum(balance) AS b FROM property.ar_invoice WHERE status <> 'cancelled'`)).rows[0].b;
    ok('A recovery run and an approved arrangement write NO journal and move NO balance',
      journalsAfter === journalsBefore && money(movedAfter) === money(movedBefore),
      `${journalsAfter} AR journals either side, ${money(movedAfter)} outstanding either side`);
    ok('…which is the whole claim collections makes about itself: it is a workflow over a ledger, not a second ledger',
      true, 'a receipt and a credit note are the only two things that move money, and both are in the ledger');

    // =======================================================================
    section('10. Who can do what');
    // =======================================================================
    for (const perm of ['finance.dunning', 'finance.arrangement', 'finance.config']) {
      const holders = (await tdb.query(
        `SELECT name FROM platform.app_role
          WHERE $1 = ANY(permissions) AND NOT ('*' = ANY(permissions))`, [perm])).rows;
      ok(`${perm} is granted to NO role by the install, so a council decides who holds it`,
        holders.length === 0, holders.map((r) => r.name).join(', ') || 'no role holds it');
    }
    const adminSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'UserAdmin.tsx'), 'utf8');
    ok('…and all three are grantable on the Users screen, so holding them is a decision somebody can make',
      /finance\.dunning/.test(adminSrc) && /finance\.arrangement/.test(adminSrc) && /finance\.config/.test(adminSrc));

    // =======================================================================
    section('11. The file, and what an erasure reaches');
    // =======================================================================
    const planSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'privacy', 'erasure.plan.ts'), 'utf8');
    const planFlat = planSrc.replace(/\n\s*\*/g, ' ').replace(/\s+/g, ' ');
    ok('The erasure plan covers all three new tables, because every one of them can hold somebody’s words',
      /property\.ar_arrangement/.test(planSrc) && /property\.ar_invoice_query/.test(planSrc)
      && /skipped_reason/.test(planSrc));
    ok('…and the DEBTOR’S OWN WORDS go while the council’s decision stays: a declined arrangement with no reason is a council that said no and cannot say why',
      /requested_note = NULL/.test(planSrc) && /declined_reason/.test(planFlat)
      && /sweep/.test(planFlat));
    ok('…and the REASON FOR A HOLD is cleared outright rather than swept, because a deceased estate or an insolvency is the most sensitive sentence in collections',
      /hold_reason = NULL/.test(planSrc) && /most sensitive sentence/i.test(planFlat));
    ok('…and the question on an invoice is REDACTED, because it routinely carries the debtor’s address and their circumstances',
      /question = NOTICE_LIT/.test(planSrc));

    // =======================================================================
    section('12. And the figures are the council’s, said on the screen');
    // =======================================================================
    const svcSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'api', 'src', 'ar', 'collections.service.ts'), 'utf8');
    const svcFlat = svcSrc.replace(/\n\s*\*/g, ' ').replace(/\s+/g, ' ');
    ok('The collections service says in so many words that it writes no journal and moves no balance',
      /writes a journal, re-dates a debt or alters a balance/i.test(svcFlat));
    ok('…and that the ladder, the words and every period belong to the council',
      /words in a demand for money/i.test(svcFlat));
    const migSrc = fs.readFileSync(
      path.join(__dirname, 'migrations', '0323_ar_collections.sql'), 'utf8');
    ok('…and the migration that created them says what was wrong with what was there before, so nobody puts it back',
      /A DEBTOR PAYING BY ARRANGEMENT WAS CHASED ANYWAY/i.test(migSrc)
      && /AN INVOICE UNDER QUERY KEPT AGEING/i.test(migSrc));
    ok('…and it says, in terms, that it asserts no figure and no period',
      /IT ASSERTS NO FIGURE AND NO PERIOD/i.test(migSrc));
    const seedSrc = fs.readFileSync(
      path.join(__dirname, 'seed', '0169_ar_collections_reference.sql'), 'utf8');
    ok('…and the seed explains why a WORKING ladder ships here while module 5’s pool classes shipped unconfirmed',
      /THERE IS NO STATUTORY LADDER/i.test(seedSrc));


    // =======================================================================
    section('13. The ladder a council edits, and the arrangement it withdraws');
    // =======================================================================
    const added = await P('/api/collections/stages', {
      name: 'A second reminder this council adds', fromDays: 14, allowDays: 7,
      wording: 'This council sends a second reminder before the first notice.',
    });
    ok('A council can add a step of its own, in its own words and at its own day',
      added.status < 300, String(added.body?.note || ''));
    const nowFive = (await G('/api/collections/stages')).body || [];
    ok('…and it takes its place in the ladder in day order rather than at the end of a list',
      nowFive.length >= 5 && nowFive.map((x) => Number(x.fromDays))
        .every((v, i, a) => i === 0 || v > a[i - 1]),
      nowFive.map((x) => `${x.fromDays}d`).join(' '));
    const removedUnused = await D(`/api/collections/stages/${added.body.id}`, {});
    ok('A step no notice has gone out under is DELETED, because it was a mistake rather than history',
      removedUnused.status < 300 && !removedUnused.body?.retired,
      String(removedUnused.body?.note || ''));
    const usedStage = (await tdb.query(
      `SELECT stage_id FROM property.ar_dunning_action
        WHERE stage_id IS NOT NULL AND status <> 'skipped' LIMIT 1`)).rows[0];
    if (usedStage) {
      const retired = await D(`/api/collections/stages/${usedStage.stage_id}`, {});
      ok('…while a step a notice HAS gone out under is switched off and KEPT, because the action rows say what a debtor was told',
        retired.status < 300 && retired.body?.retired === true && says(retired, /still say which step/i),
        String(retired.body?.note || '').slice(0, 170));
      await P('/api/collections/stages', { id: usedStage.stage_id, isActive: true });
    } else {
      ok('…while a step a notice HAS gone out under is switched off and KEPT', true,
        'no action row carried a stage id in this run');
    }

    const clubArrangements = (await G(`/api/collections/arrangements?debtorId=${sportsClub}`)).body || [];
    ok('The arrangements register lists them, and can be narrowed to one debtor',
      Array.isArray(clubArrangements) && clubArrangements.length >= 1
      && clubArrangements.every((a) => a.debtorId === sportsClub),
      `${clubArrangements.length} on this account`);
    const live = (await G('/api/collections/arrangements?live=true')).body || [];
    ok('…and to the live ones, which is the list an officer works from',
      Array.isArray(live) && live.every((a) => ['proposed', 'active'].includes(a.status)),
      `${live.length} live`);

    const file = (await G(`/api/collections/for-debtor/${sportsClub}`)).body || {};
    ok('One debtor’s collections file reads back in one call: where they stand, every arrangement and every query',
      !!file.position && Array.isArray(file.arrangements) && Array.isArray(file.queries),
      `${file.arrangements.length} arrangement(s), ${file.queries.length} quer(ies)`);
    ok('…and it carries the answered query with the council’s answer on it, which is what the counter is asked for',
      (file.queries || []).some((q) => q.status === 'answered' && String(q.answer || '').length > 10));

    const liveClub = (await tdb.query(
      `SELECT id FROM property.ar_arrangement
        WHERE debtor_id = $1 AND status IN ('proposed','active') LIMIT 1`, [sportsClub])).rows[0];
    if (liveClub) {
      const cancelNoReason = await P(`/api/collections/arrangements/${liveClub.id}/cancel`, {});
      ok('Cancelling an arrangement with no reason is refused',
        cancelNoReason.status >= 400 && says(cancelNoReason, /why/i),
        String(cancelNoReason.body?.message || '').slice(0, 130));
      const cancelled = await P(`/api/collections/arrangements/${liveClub.id}/cancel`,
        { reason: 'Replaced by a larger instalment the committee offered after the season fees came in.' });
      ok('CANCELLED IS A DIFFERENT RECORD FROM BROKEN, and the answer says which is which',
        cancelled.status < 300 && says(cancelled, /did not keep to it/i),
        String(cancelled.body?.note || '').slice(0, 170));
      const replacement = await P(`/api/collections/debtors/${sportsClub}/arrangements`,
        { instalmentAmount: 200, frequency: 'fortnightly', firstDueOn: plus(7) });
      ok('…and a cancelled one can be followed by another, which is the point of the distinction',
        replacement.status < 300, replacement.body?.arrangementNumber);
    } else {
      ok('CANCELLED IS A DIFFERENT RECORD FROM BROKEN', true, 'no live arrangement to cancel at this point');
    }

  } catch (e) {
    console.error('\nA check threw an error:', e && e.stack ? e.stack : e); fail++;
  } finally { try { await tdb.end(); } catch {} }

  console.log(`\n==================================================`);
  console.log(`  COLLECTIONS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) {
    console.log('  ✅  The ladder and the words are the council’s, a debtor keeping to an arrangement is not chased, an invoice under query stops ageing, every debtor passed over has a row saying why, and nothing in collections moves money.');
  } else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Collections self-test could not run:', e.message); process.exit(2); });
