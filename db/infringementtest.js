/* =============================================================================
 * LGERP — PENALTY NOTICES.
 *
 * What this suite is for, in one line each. Every one of them is a rule the
 * module refuses on, and every refusal is a sentence an officer is shown:
 *
 *   1. THE AMOUNT COMES FROM THE OFFENCE DATE, not from today. A notice
 *      written this year for last year's offence carries last year's penalty,
 *      because that is the law and because the alternative is a notice that
 *      cannot be enforced.
 *   2. AN OFFENCE WITH NO PENALTY SET CANNOT ISSUE ONE. A $0 penalty notice is
 *      unenforceable and nobody finds out until it is challenged.
 *   3. SERVICE STARTS THE CLOCK, and the due date is counted from it rather
 *      than from the day the notice was typed.
 *   4. A PAID NOTICE IS NOT WITHDRAWN, because that leaves a person owed money
 *      by a council whose record says it never issued anything.
 *   5. A REVIEW STOPS THE CLOCK: nothing is referred for enforcement and no
 *      reminder goes out while the council has been asked to look again.
 *   6. ISSUING AND DECIDING ARE DIFFERENT PERMISSIONS. The officer at the kerb
 *      does not withdraw their own notice.
 *   7. NOTHING IS TRANSMITTED. A referral is recorded, not sent, and the words
 *      say so.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_infringementtest';
const PORT = 4244;
const BASE = `http://127.0.0.1:${PORT}`;
const KEYRING = path.join(os.tmpdir(), `lgerp-infringement-keyring-${process.pid}.json`);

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
const says = (r, re) => re.test(JSON.stringify(r.body || {}));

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

    // =======================================================================
    section('1. The catalogue a council starts from');
    // =======================================================================
    const offences = (await req('GET', '/api/infringements/offences', staff)).body || [];
    ok('The offence catalogue ships with the offences a council’s own officers issue',
      offences.length >= 20, `${offences.length} offences`);
    const cats = [...new Set(offences.map((o) => o.category))].sort();
    ok('…across parking, animals, waste, the environment, health and the council’s own approvals',
      ['animals', 'environment', 'health', 'local_law', 'parking', 'waste'].every((c) => cats.includes(c)),
      cats.join(', '));
    ok('…and every one of them names the Act it is issued under, because a notice that does not is not a valid notice',
      offences.every((o) => (o.legislation || '').length > 3),
      offences.filter((o) => !o.legislation).map((o) => o.code).join(', ') || 'all named');
    ok('…and points at a fee that holds the penalty, rather than carrying a number of its own',
      offences.every((o) => !!o.penaltyFeeId));
    /* THE CORPORATION AMOUNT IS A SECOND FEE, which is the case a council gets
       wrong most often. */
    ok('An offence a corporation pays more for carries the second amount',
      offences.filter((o) => o.companyFeeId).length >= 4,
      offences.filter((o) => o.companyFeeId).map((o) => o.code).join(', '));

    const parkOffence = offences.find((o) => o.code === 'P_PERMITZONE');
    const dumpOffence = offences.find((o) => o.code === 'W_DUMP');
    ok('The parking offence an officer at the kerb reaches for is a vehicle offence',
      parkOffence?.isVehicle === true);

    /* A COUNCIL'S OWN LOCAL LAW. The shipped catalogue is the common ground; a
       council with its own local approvals policy adds to it, and an offence
       with no Act named is refused because a notice that does not say what it
       is issued under is not a notice. */
    const noAct = await req('POST', '/api/infringements/offences', staff,
      { code: 'L_TEST', shortTitle: 'Something the council made up' });
    ok('An offence added without naming the Act it is issued under is refused',
      noAct.status >= 400 && says(noAct, /Name the legislation/i));
    const added = await req('POST', '/api/infringements/offences', staff, {
      code: 'L_BUSKING', shortTitle: 'Busking without an approval',
      legislation: 'Local Government Act 1993', clause: 's 68', category: 'local_law',
    });
    ok('…and a council can add one of its own once it does',
      added.status < 300 && !!added.body?.id, `status ${added.status}`);

    // =======================================================================
    section('2. The amount is the one that applied on the day');
    // =======================================================================
    const today = new Date();
    const thisYear = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 2, 0, 0)).toISOString();
    /* A date in the PREVIOUS financial year, whichever side of 1 July today is. */
    const fyStart = today.getUTCMonth() >= 6 ? today.getUTCFullYear() : today.getUTCFullYear() - 1;
    const lastYear = new Date(Date.UTC(fyStart - 1, 8, 15, 10, 30, 0)).toISOString();

    const qNow = await req('GET', `/api/infringements/quote?offenceId=${parkOffence.id}&offenceAt=${encodeURIComponent(thisYear)}`, staff);
    const qThen = await req('GET', `/api/infringements/quote?offenceId=${parkOffence.id}&offenceAt=${encodeURIComponent(lastYear)}`, staff);
    ok('A notice for today quotes this year’s penalty', qNow.status < 300 && Number(qNow.body?.amount) > 0,
      `$${qNow.body?.amount} (${qNow.body?.financialYear})`);
    ok('…and a notice for last year’s offence quotes LAST year’s penalty, which is what the law asks and what makes a notice enforceable',
      qThen.status < 300 && Number(qThen.body?.amount) > 0 && Number(qThen.body?.amount) < Number(qNow.body?.amount),
      `$${qThen.body?.amount} (${qThen.body?.financialYear}) against $${qNow.body?.amount} (${qNow.body?.financialYear})`);
    /* ---- AND THE CHARGE HAS TO CARRY THE SAME FIGURE AS THE NOTICE -------
       This is the assertion the module was missing, and the defect it was
       missing was the one the module exists to prevent. `quote` read the
       schedule's inc-GST column while `issue` raised the charge from the fees
       service's own quote, and `issue` passed the CURRENT financial year to it
       rather than the offence's. So a notice written this year for last year's
       offence said last year's penalty on its face and asked the person for
       this year's: an unenforceable notice and an overcharged resident, from
       one line. Both numbers now come off one quote computed from the date of
       the offence, and this proves it against a BACKDATED offence, which is the
       only case where the two years differ. */
    const backdated = await req('POST', '/api/infringements', staff, {
      offenceId: parkOffence.id, offenceAt: lastYear, plate: 'OLDYR1', plateState: 'NSW',
      recipientName: 'Prior Year', recipientAddress: '2 Faulkner St', locationText: 'Faulkner St',
    });
    ok('A notice for last year’s offence is written for last year’s penalty',
      Math.abs(Number(backdated.body?.amount) - Number(qThen.body?.amount)) < 0.005,
      `$${backdated.body?.amount} against the quote of $${qThen.body?.amount}`);
    const backIssued = await req('POST', `/api/infringements/${backdated.body.id}/issue`, staff, { serviceMethod: 'post' });
    const backRow = (await req('GET', `/api/infringements/${backdated.body.id}`, staff)).body;
    ok('…and the CHARGE raised for it carries that same figure, not this year’s',
      backIssued.status < 300
      && Math.abs(Number(backRow?.amount) - Number(qThen.body?.amount)) < 0.005
      && Math.abs(Number(backRow?.outstanding) - Number(qThen.body?.amount)) < 0.005,
      `notice $${backRow?.amount}, outstanding $${backRow?.outstanding}, last year $${qThen.body?.amount}, this year $${qNow.body?.amount}`);
    const backCharge = (await db.query(
      `SELECT fc.amount, fy.label FROM property.fee_charge fc
         JOIN property.financial_year fy ON fy.id = fc.financial_year_id
        WHERE fc.module_code='infringements' AND fc.source_record_id=$1`, [backdated.body.id])).rows[0];
    ok('…and it is raised against the offence’s own financial year, which is what makes the two agree',
      backCharge && Math.abs(Number(backCharge.amount) - Number(qThen.body?.amount)) < 0.005
      && backCharge.label === qThen.body?.financialYear,
      `charge $${backCharge?.amount} in ${backCharge?.label}, quote $${qThen.body?.amount} in ${qThen.body?.financialYear}`);

    /* THE CORPORATION RATE IS A DIFFERENT QUESTION TO THE SAME OFFENCE. */
    const qPerson = await req('GET', `/api/infringements/quote?offenceId=${dumpOffence.id}&offenceAt=${encodeURIComponent(thisYear)}`, staff);
    const qCorp = await req('GET', `/api/infringements/quote?offenceId=${dumpOffence.id}&offenceAt=${encodeURIComponent(thisYear)}&isCompany=true`, staff);
    ok('A corporation is quoted the corporation amount for the same offence',
      Number(qCorp.body?.amount) > Number(qPerson.body?.amount),
      `$${qPerson.body?.amount} a person, $${qCorp.body?.amount} a corporation`);

    /* AN OFFENCE WITH NO AMOUNT REFUSES BY NAME. Proved by taking the amount
       away, which is the state a real council installs in: this product ships
       the catalogue with no figures at all, because a stale statutory penalty
       is worse than an empty one. */
    const bare = (await db.query(
      `INSERT INTO property.offence (code, short_title, legislation, clause, category)
       VALUES ('TEST_NOFEE','An offence nobody has priced','Local Government Act 1993','s 999','local_law')
       RETURNING id`)).rows[0];
    const qBare = await req('GET', `/api/infringements/quote?offenceId=${bare.id}&offenceAt=${encodeURIComponent(thisYear)}`, staff);
    ok('An offence with no penalty set refuses to quote, and says what to do about it',
      qBare.status >= 400 && says(qBare, /no penalty set|could not be enforced/i),
      String(qBare.body?.message || '').slice(0, 90));

    // =======================================================================
    section('3. Writing one down, and what it refuses to be written without');
    // =======================================================================
    const noDate = await req('POST', '/api/infringements', staff, { offenceId: parkOffence.id });
    ok('A notice with no offence date is refused: every date on a penalty notice is counted from it',
      noDate.status >= 400 && says(noDate, /date and time of the offence/i));

    const noWho = await req('POST', '/api/infringements', staff,
      { offenceId: parkOffence.id, offenceAt: thisYear });
    ok('…and a vehicle offence with neither a plate nor a person is refused',
      noWho.status >= 400 && says(noWho, /registration number or the person/i));

    const made = await req('POST', '/api/infringements', staff, {
      offenceId: parkOffence.id, offenceAt: thisYear, plate: 'abc 12 d', plateState: 'NSW',
      locationText: '47 Kentucky St, Armidale, outside the school', vehicleMake: 'Toyota',
    });
    ok('An officer can record what they saw, against a plate, with nobody named yet',
      made.status < 300 && !!made.body?.noticeNumber, `${made.body?.noticeNumber} for $${made.body?.amount}`);
    const noticeId = made.body?.id;
    const first = (await req('GET', `/api/infringements/${noticeId}`, staff)).body;
    ok('…and it is a DRAFT, which is the gap a supervisor reads it in and a caution is given in',
      first?.status === 'draft');
    ok('…with the plate held normalised, so "abc 12 d" and "ABC12D" are one car',
      (await db.query(`SELECT plate_norm FROM property.infringement WHERE id=$1`, [noticeId])).rows[0].plate_norm === 'ABC12D');

    // =======================================================================
    section('4. Issuing, serving, and the clock that starts on service');
    // =======================================================================
    const servedNotice = await req('POST', `/api/infringements/${noticeId}/issue`, staff,
      { serviceMethod: 'on_vehicle' });
    ok('A notice left on the windscreen is issued and served in one act, which is service under the Act',
      servedNotice.status < 300 && !!servedNotice.body?.dueDate, JSON.stringify(servedNotice.body));
    const after = (await req('GET', `/api/infringements/${noticeId}`, staff)).body;
    ok('…and the money is raised as a charge, so a penalty is receipted through the one ledger rather than a second one',
      !!after?.chargeNumber && Number(after?.outstanding) === Number(after?.amount),
      `${after?.chargeNumber}, $${after?.outstanding} outstanding`);
    /* COUNTED IN DAYS, BETWEEN TWO DATES. The due date is a `date` and the
       service is a `timestamptz`, so subtracting one from the other measures a
       part-day: a notice served at 12:38 is 27 and a half days from a due date
       28 days later, and rounding that gave 27. The product was right both
       times and the measurement was wrong after lunch, which is the worst kind
       of check to leave in a suite. So the time of day is taken off the service
       stamp before the two are compared, which is also how the Act counts: the
       time to pay is a number of days and not a number of hours. */
    const servedDay = new Date(after.servedAt).toISOString().slice(0, 10);
    const dueDays = Math.round(
      (Date.parse(`${after.dueDate}T00:00:00Z`) - Date.parse(`${servedDay}T00:00:00Z`)) / 86400000);
    ok('…and the due date is 28 days from SERVICE, which is the time the Fines Act gives',
      dueDays === 28, `${dueDays} days, served ${servedDay}, due ${after.dueDate}`);

    /* A NOTICE SERVED ON NOBODY IS REFUSED unless it was left on a vehicle. */
    const noName = await req('POST', '/api/infringements', staff,
      { offenceId: dumpOffence.id, offenceAt: thisYear, locationText: 'The lane behind the shops' });
    const noNameIssue = await req('POST', `/api/infringements/${noName.body.id}/issue`, staff, { serviceMethod: 'post' });
    ok('A notice posted to nobody is refused: it has to be against a person or a company',
      noNameIssue.status >= 400 && says(noNameIssue, /Name the person or company/i));

    /* AND THE COUNCIL'S OWN TIME TO PAY CANNOT BE SHORTER THAN THE ACT'S. */
    const shortDays = await req('PUT', '/api/infringements/settings', staff, { paymentDays: 14 });
    ok('A council cannot shorten the statutory time to pay',
      shortDays.status >= 400 && says(shortDays, /cannot be shorter than the 28 days/i));

    // =======================================================================
    section('5. Paying one, and what being paid then forbids');
    // =======================================================================
    const charge = (await db.query(
      `SELECT fc.id, fc.balance FROM property.fee_charge fc
        WHERE fc.module_code='infringements' AND fc.source_record_id=$1`, [noticeId])).rows[0];
    ok('The charge knows which notice it is for, so the money and the notice find each other from either end',
      !!charge && Number(charge.balance) > 0, `$${charge?.balance}`);
    const paid = await req('POST', '/api/payments/take', staff, {
      feeChargeId: charge.id, amount: Number(charge.balance), method: 'eftpos', reference: 'TEST',
    });
    ok('A penalty is paid through the same counter path as every other charge',
      paid.status < 300, `status ${paid.status} ${String(paid.text).slice(0, 120)}`);
    const afterPay = (await req('GET', `/api/infringements/${noticeId}`, staff)).body;
    ok('…and the notice shows it as paid with nothing outstanding',
      Number(afterPay?.amountPaid) > 0 && Number(afterPay?.outstanding) === 0,
      `$${afterPay?.amountPaid} paid, $${afterPay?.outstanding} outstanding`);
    /* THE NOTICE FOLLOWS ITS MONEY, AND THE COUNTER IS THE PROOF.
       This payment went through /api/payments/take, which is the counter path
       and knows nothing about infringements. If "the notice is paid" were set by
       the module, it would be set only on the paths the module goes through, and
       a notice paid at the counter would read `served` for ever — which is the
       state the reminder sweep and the enforcement worklist are both computed
       from, so the council would have chased and referred a notice it had
       banked. A trigger on the charge is what makes it true on every path. */
    ok('…and the NOTICE itself followed the money, on a path that has never heard of infringements',
      afterPay?.status === 'paid', `status ${afterPay?.status}`);
    const paidStamp = (await db.query(
      `SELECT paid_at FROM property.infringement WHERE id=$1`, [noticeId])).rows[0];
    /* paid_at is also the date the RETENTION runs from: GA39 keeps a penalty
       notice for seven years after the matter is finished, and the resident
       erasure plan de-identifies one on the same date. Neither can be computed
       from a column nothing sets. */
    ok('…and the date the matter finished is stamped, which is what the seven-year retention runs from',
      !!paidStamp?.paid_at, String(paidStamp?.paid_at || 'not set'));
    ok('…and the history says so in words, for the officer answering the telephone',
      (afterPay?.events || []).some((e) => e.kind === 'paid'),
      (afterPay?.events || []).map((e) => e.kind).join(', '));

    const lateWithdraw = await req('POST', `/api/infringements/${noticeId}/withdraw`, staff, { reason: 'Changed my mind' });
    ok('A PAID notice cannot simply be withdrawn, because that leaves the council holding money for a notice it says it never issued',
      lateWithdraw.status >= 400 && says(lateWithdraw, /Refund it first/i),
      String(lateWithdraw.body?.message || '').slice(0, 100));

    // =======================================================================
    section('6. Withdrawal is a decision somebody has to answer for');
    // =======================================================================
    const second = await req('POST', '/api/infringements', staff, {
      offenceId: parkOffence.id, offenceAt: thisYear, plate: 'XYZ99Z', plateState: 'NSW',
      recipientName: 'Pat Parker', recipientAddress: '47 Kentucky St, Armidale',
      locationText: 'Kentucky St',
    });
    await req('POST', `/api/infringements/${second.body.id}/issue`, staff, { serviceMethod: 'post' });
    const noReason = await req('POST', `/api/infringements/${second.body.id}/withdraw`, staff, {});
    ok('Withdrawing without a reason is refused, because the pattern of withdrawals is what an auditor asks about first',
      noReason.status >= 400 && says(noReason, /Say why it is being withdrawn/i));
    const withdrew = await req('POST', `/api/infringements/${second.body.id}/withdraw`, staff,
      { reason: 'The sign was obscured by a skip bin on the day.' });
    ok('…and with one it is withdrawn, and stays in the register',
      withdrew.status < 300);
    const gone = (await req('GET', `/api/infringements/${second.body.id}`, staff)).body;
    ok('…with the reason and the decision on the record, not deleted',
      gone?.status === 'withdrawn' && /skip bin/.test(gone?.withdrawalReason || ''));
    const chargeGone = (await db.query(
      `SELECT status, balance FROM property.fee_charge WHERE source_record_id=$1`, [second.body.id])).rows[0];
    ok('…and the charge goes with it, so the council is not still chasing a debt for a notice it withdrew',
      chargeGone?.status === 'cancelled' && Number(chargeGone.balance) === 0,
      `${chargeGone?.status}, $${chargeGone?.balance}`);

    // =======================================================================
    section('7. The review the Fines Act gives, and the clock it stops');
    // =======================================================================
    const third = await req('POST', '/api/infringements', staff, {
      offenceId: parkOffence.id, offenceAt: thisYear, plate: 'REV111', plateState: 'NSW',
      recipientName: 'Robin Reviewer', recipientAddress: '2 Worth St, Chullora', locationText: 'Worth St',
    });
    await req('POST', `/api/infringements/${third.body.id}/issue`, staff, { serviceMethod: 'post' });
    const badGround = await req('POST', `/api/infringements/${third.body.id}/reviews`, staff, { ground: 'because' });
    ok('A review has to be asked for on one of the grounds the Act names, so the council can count its own decisions',
      badGround.status >= 400 && says(badGround, /ground the review is asked for/i));
    const review = await req('POST', `/api/infringements/${third.body.id}/reviews`, staff,
      { ground: 'exceptional_circumstances', submission: 'I was taking my mother to hospital.', requestedBy: 'Robin Reviewer' });
    ok('A review is recorded against the notice', review.status < 300 && !!review.body?.id);
    const underReview = (await req('GET', `/api/infringements/${third.body.id}`, staff)).body;
    ok('…and the notice is under review while the council has been asked to look again',
      underReview?.status === 'under_review');
    const twice = await req('POST', `/api/infringements/${third.body.id}/reviews`, staff, { ground: 'other' });
    ok('…and a second request while the first is open is refused rather than decided twice in opposite directions',
      twice.status >= 400 && says(twice, /already open and undecided/i));

    /* THE CLOCK IS STOPPED. Proved by backdating the due date far enough that
       the notice would otherwise be referable, and watching the refusal. */
    await db.query(`UPDATE property.infringement SET due_date = current_date - 60 WHERE id=$1`, [third.body.id]);
    const referUnderReview = await req('POST', `/api/infringements/${third.body.id}/refer`, staff, { reference: 'X' });
    ok('A notice under review is NOT referred for enforcement, however overdue it is',
      referUnderReview.status >= 400 && says(referUnderReview, /under review/i),
      String(referUnderReview.body?.message || '').slice(0, 90));
    const remindersWhileOpen = (await req('GET', '/api/infringements/reminders-due', staff)).body || [];
    ok('…and no reminder goes to somebody who has asked the council to look at it again',
      !remindersWhileOpen.some((r) => r.noticeNumber === third.body.noticeNumber),
      remindersWhileOpen.map((r) => r.noticeNumber).join(', ') || 'none due');

    const noReasons = await req('POST', `/api/infringements/reviews/${review.body.id}/decision`, staff, { decision: 'confirmed' });
    ok('A review decided without reasons is refused: the reasons are what is sent to the person who asked',
      noReasons.status >= 400 && says(noReasons, /Give the reasons/i));
    const decided = await req('POST', `/api/infringements/reviews/${review.body.id}/decision`, staff,
      { decision: 'extended', reasons: 'Time to pay extended by 28 days in the circumstances described.' });
    ok('…and a decision to extend gives the person their days back from the decision, not from the original service',
      decided.status < 300, JSON.stringify(decided.body));
    const extended = (await req('GET', `/api/infringements/${third.body.id}`, staff)).body;
    ok('…so the notice is payable again rather than overdue',
      extended?.status === 'served' && extended?.dueDate >= new Date().toISOString().slice(0, 10),
      `due ${extended?.dueDate}`);

    // =======================================================================
    section('8. Nominating the person who was actually driving');
    // =======================================================================
    const fourth = await req('POST', '/api/infringements', staff, {
      offenceId: parkOffence.id, offenceAt: thisYear, plate: 'NOM222', plateState: 'NSW',
      recipientName: 'Fleet Co Pty Ltd', isCompany: true, recipientAddress: '1 Industrial Way',
      locationText: 'Beardy St',
    });
    await req('POST', `/api/infringements/${fourth.body.id}/issue`, staff, { serviceMethod: 'post' });
    const nom = await req('POST', `/api/infringements/${fourth.body.id}/nominations`, staff,
      { nominatedName: 'Dale Driver', nominatedAddress: '9 Poplar Ave', licenceNumber: '1234ABCD', declarationSighted: true });
    ok('A company served with a vehicle notice can nominate the driver', nom.status < 300 && !!nom.body?.id);
    const accepted = await req('POST', `/api/infringements/nominations/${nom.body.id}/decision`, staff, { outcome: 'accepted' });
    ok('…and accepting it issues a fresh notice to the person named and withdraws the first',
      accepted.status < 300 && !!accepted.body?.replacementNumber, JSON.stringify(accepted.body));
    const original = (await req('GET', `/api/infringements/${fourth.body.id}`, staff)).body;
    const replacement = (await req('GET', `/api/infringements/${accepted.body.replacementId}`, staff)).body;
    ok('…the first is withdrawn with the nomination as its reason',
      original?.status === 'withdrawn' && /Dale Driver/.test(original?.withdrawalReason || ''));
    ok('…and the fresh one carries the SAME offence date, so it carries the penalty that applied on the day',
      replacement?.offenceAt === original?.offenceAt && replacement?.recipientName === 'Dale Driver',
      `${replacement?.noticeNumber} to ${replacement?.recipientName}`);

    // =======================================================================
    section('9. Enforcement, which this product prepares and does not send');
    // =======================================================================
    const fifth = await req('POST', '/api/infringements', staff, {
      offenceId: parkOffence.id, offenceAt: thisYear, plate: 'OLD444', plateState: 'NSW',
      recipientName: 'Olive Overdue', recipientAddress: '31 Bay St', locationText: 'Bay St',
    });
    await req('POST', `/api/infringements/${fifth.body.id}/issue`, staff, { serviceMethod: 'post' });
    const tooEarly = await req('POST', `/api/infringements/${fifth.body.id}/refer`, staff, {});
    ok('A notice that is not yet overdue is not referred, and the refusal says when it would be',
      tooEarly.status >= 400 && says(tooEarly, /day\(s\) after that|overdue/i),
      String(tooEarly.body?.message || '').slice(0, 110));
    await db.query(`UPDATE property.infringement SET due_date = current_date - 30 WHERE id=$1`, [fifth.body.id]);
    const due = (await req('GET', '/api/infringements/enforcement-due', staff)).body || [];
    ok('The overdue notices are listed for a person to decide on, rather than swept up at night',
      due.some((d) => d.noticeNumber === fifth.body.noticeNumber), `${due.length} waiting`);
    const referred = await req('POST', `/api/infringements/${fifth.body.id}/refer`, staff, { reference: 'RNSW-0001' });
    ok('…and referring one records the agency and the reference it came back with',
      referred.status < 300 && /Revenue NSW/.test(JSON.stringify(referred.body)), JSON.stringify(referred.body));
    const referredRow = (await req('GET', `/api/infringements/${fifth.body.id}`, staff)).body;
    ok('…and the history says in so many words that LGERP did not transmit it',
      (referredRow?.events || []).some((e) => e.kind === 'referred' && /does not transmit/i.test(e.detail || '')),
      (referredRow?.events || []).filter((e) => e.kind === 'referred').map((e) => e.detail).join(' '));
    const svcSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'infringements', 'infringements.service.ts'), 'utf8');
    ok('…and the service says the same thing to the next person who reads it',
      /does not transmit to Revenue NSW/i.test(svcSrc));

    // =======================================================================
    section('10. Issuing and deciding are different authorities');
    // =======================================================================
    /* An officer at the kerb issues. They do not withdraw their own notice and
       they do not decide the review of it. That separation is every council's
       own policy and the first thing an auditor tests, so it is proved here
       against a real role rather than read off a screen. */
    const roleCode = 'test_kerb_officer';
    const role = (await db.query(
      `INSERT INTO platform.app_role (code, name, description, permissions)
       VALUES ($1,'Kerbside officer (test)','Issues notices and decides nothing.',
               ARRAY['infringements.view','infringements.edit'])
       ON CONFLICT (code) DO UPDATE SET permissions = EXCLUDED.permissions
       RETURNING id`, [roleCode])).rows[0];
    /* THE ROLE IS PASSED BY ID, which is what the users endpoint takes. An
       earlier version of this section passed `roleCode`, which that endpoint
       ignores: the officer was created with NO role at all, and every refusal
       below passed for the wrong reason. The assertion that they CAN write a
       notice is what caught it, which is why it is here: a separation-of-duty
       test that only checks the refusals cannot tell "not allowed to" from
       "not allowed anything". */
    const made2 = await req('POST', '/api/users', staff, {
      username: 'kerbie', displayName: 'Kerb Officer', password: 'Thistle-Harbour-77', roleId: role.id,
    });
    /* A NEW ACCOUNT MUST CHANGE ITS PASSWORD FIRST, and that is enforced rather
       than suggested: until they do, the session reaches three endpoints and
       nothing else. So the officer does what they would do on their first
       morning, which also proves the restriction lifts once they have. */
    const kerbFirst = (await req('POST', '/api/auth/login', null, { username: 'kerbie', password: 'Thistle-Harbour-77' })).body?.token;
    const changed = await req('POST', '/api/auth/change-password', kerbFirst,
      { oldPassword: 'Thistle-Harbour-77', newPassword: 'Quarry-Lantern-41' });
    const kerb = (await req('POST', '/api/auth/login', null, { username: 'kerbie', password: 'Quarry-Lantern-41' })).body?.token;
    ok('A kerbside officer can sign in, once they have replaced the password they were given',
      !!kerb && changed.status < 300, `create ${made2.status}, change ${changed.status}`);
    const theirs = await req('POST', '/api/infringements', kerb, {
      offenceId: parkOffence.id, offenceAt: thisYear, plate: 'KRB555', plateState: 'NSW', locationText: 'Rusden St',
    });
    ok('…and can write a notice, which is the job', theirs.status < 300, `status ${theirs.status}`);
    const theirWithdraw = await req('POST', `/api/infringements/${theirs.body?.id}/withdraw`, kerb, { reason: 'Changed my mind' });
    ok('…and cannot withdraw it, which is the separation an auditor tests first',
      theirWithdraw.status === 403, `status ${theirWithdraw.status}`);
    const theirRefer = await req('POST', `/api/infringements/${theirs.body?.id}/refer`, kerb, {});
    ok('…and cannot refer one for enforcement either', theirRefer.status === 403, `status ${theirRefer.status}`);
    const theirSettings = await req('PUT', '/api/infringements/settings', kerb, { referralDays: 1 });
    ok('…and cannot change what the council’s own rules are', theirSettings.status === 403, `status ${theirSettings.status}`);

    // =======================================================================
    section('11. The register, the dashboard and the figure nobody volunteers');
    // =======================================================================
    const register = (await req('GET', '/api/infringements', staff)).body || [];
    ok('The register lists the notices with what is outstanding on each',
      register.length >= 5 && register.every((r) => r.outstanding !== undefined), `${register.length} notices`);
    const byPlate = (await req('GET', '/api/infringements?plate=abc12d', staff)).body || [];
    ok('…and a plate finds its notices however it was typed',
      byPlate.length >= 1 && byPlate.every((r) => r.plate), byPlate.map((r) => r.plate).join(', '));
    const summary = (await req('GET', '/api/infringements/summary', staff)).body;
    ok('The dashboard counts what is live, what is overdue and what is waiting on the council',
      summary && summary.live !== undefined && summary.underReview !== undefined && summary.overdue !== undefined,
      JSON.stringify(summary).slice(0, 120));
    ok('…and puts the WITHDRAWAL RATE on the screen, which is the figure a council is asked about and nobody volunteers',
      typeof summary?.withdrawalRate === 'number', `${summary?.withdrawalRate}%`);

    // =======================================================================
    section('12. Nothing here is readable by a resident, or by nobody');
    // =======================================================================
    const anon = await req('GET', '/api/infringements', null);
    ok('The register is not readable without signing in', anon.status === 401, `status ${anon.status}`);
    const anonOne = await req('GET', `/api/infringements/${noticeId}`, null);
    ok('…and neither is one notice', anonOne.status === 401, `status ${anonOne.status}`);

    // =======================================================================
    section('13. A resident sees their own fine, and nobody else’s');
    // =======================================================================
    const reg = await req('POST', '/api/portal/register', null,
      { email: 'fined@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Fay', lastName: 'Fined' });
    const tok = reg.body?.token; const custId = reg.body?.account?.customerId;
    const reg2 = await req('POST', '/api/portal/register', null,
      { email: 'notfined@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Noel', lastName: 'Nothing' });
    const tok2 = reg2.body?.token;
    const mine = await req('POST', '/api/infringements', staff, {
      offenceId: parkOffence.id, offenceAt: thisYear, plate: 'MINE11', plateState: 'NSW',
      customerId: custId, recipientName: 'Fay Fined', recipientAddress: '1 Amarina Ave', locationText: 'Amarina Ave',
    });
    await req('POST', `/api/infringements/${mine.body.id}/issue`, staff, { serviceMethod: 'post' });
    const myList = (await req('GET', '/api/portal/infringements', tok)).body || [];
    ok('A resident can see the penalty notice issued to them, with what is left to pay',
      myList.length === 1 && myList[0].noticeNumber === mine.body.noticeNumber && Number(myList[0].outstanding) > 0,
      JSON.stringify(myList).slice(0, 140));
    const theirList = (await req('GET', '/api/portal/infringements', tok2)).body || [];
    ok('…and another resident sees none of it', theirList.length === 0, `${theirList.length} returned`);
    const theirRead = await req('GET', `/api/portal/infringements/${mine.body.id}`, tok2);
    ok('…and cannot read it by naming it either', theirRead.status >= 400, `status ${theirRead.status}`);
    const myRead = (await req('GET', `/api/portal/infringements/${mine.body.id}`, tok)).body;
    ok('…while the person it is against reads the offence, the date, what is owed and how to ask for a review',
      myRead?.offence && myRead?.outstanding > 0 && !!myRead?.reviewWording,
      `${myRead?.offence}, $${myRead?.outstanding}`);
    /* THE OFFICER'S NAME IS NOT A RESIDENT'S BUSINESS. A penalty notice names
       the council, not the individual who wrote it: councils remove the
       officer's name from what a resident is shown precisely because of what
       has happened to rangers who were named. */
    ok('…and is not told which officer wrote it',
      !JSON.stringify(myRead).includes('officerName') || !myRead.officerName,
      JSON.stringify(myRead).slice(0, 80));
    const myFees = await req('GET', `/api/portal/infringements/${mine.body.id}/fees`, tok);
    ok('…and can reach what is owed on it through the same payment path as every other charge',
      myFees.status < 300 && Number(myFees.body?.outstanding) > 0, JSON.stringify(myFees.body).slice(0, 120));

    // =======================================================================
    section('14. The notice that is printed and posted the next morning');
    // =======================================================================
    /* NOT EVERY NOTICE IS SERVED WHERE IT IS WRITTEN. A ranger photographs an
       illegal dump on Friday, the owner is identified from the register on
       Monday and the notice goes in the post on Tuesday — so issuing and
       serving are two acts, and the days the person gets run from the SECOND
       one. This is the path that gets the due date wrong in most systems. */
    const posted = await req('POST', '/api/infringements', staff, {
      offenceId: dumpOffence.id, offenceAt: thisYear,
      locationText: 'The lane behind the Beardy St shops',
      notes: 'Two mattresses and a fridge.',
    });
    const amended = await req('PUT', `/api/infringements/${posted.body.id}`, staff, {
      recipientName: 'Lee Lane', recipientAddress: '14 Beardy St, Armidale',
      reason: 'Owner identified from the property register.',
    });
    ok('A draft can be corrected before it is served, which is what the draft is for',
      amended.status < 300, `status ${amended.status}`);
    const issuedOnly = await req('POST', `/api/infringements/${posted.body.id}/issue`, staff, {});
    ok('…and it can be issued without being served, because it has not been posted yet',
      issuedOnly.status < 300 && !issuedOnly.body?.dueDate, JSON.stringify(issuedOnly.body));
    const beforeService = (await req('GET', `/api/infringements/${posted.body.id}`, staff)).body;
    ok('…so there is no due date on it yet: nothing is owed by a day nobody has been told about',
      beforeService?.status === 'issued' && !beforeService?.dueDate);
    const badMethod = await req('POST', `/api/infringements/${posted.body.id}/serve`, staff, { serviceMethod: 'carrier pigeon' });
    ok('How it was served has to be one of the ways the Act recognises',
      badMethod.status >= 400 && says(badMethod, /in person, on the vehicle, by post or by email/i));
    const servedLater = await req('POST', `/api/infringements/${posted.body.id}/serve`, staff,
      { serviceMethod: 'post', servedAt: new Date().toISOString() });
    ok('…and recording the posting starts the clock from that day',
      servedLater.status < 300 && !!servedLater.body?.dueDate, JSON.stringify(servedLater.body));
    const twiceServed = await req('POST', `/api/infringements/${posted.body.id}/serve`, staff, { serviceMethod: 'post' });
    ok('…and it is not served a second time, which would quietly give the person another 28 days',
      twiceServed.status >= 400 && says(twiceServed, /already served/i),
      String(twiceServed.body?.message || '').slice(0, 90));

    /* THE AMENDMENT WINDOW CLOSES ON SERVICE. A served notice with the wrong
       particulars is withdrawn and reissued; it is not quietly edited, because
       the register has to show what the person was actually served with. */
    const lateAmend = await req('PUT', `/api/infringements/${posted.body.id}`, staff, { locationText: 'Somewhere else' });
    ok('A notice already issued cannot have its particulars edited, it is withdrawn and reissued',
      lateAmend.status >= 400 && says(lateAmend, /withdrawn and a fresh one issued/i));

    // =======================================================================
    section('15. A caution, and a court election: the two ends with no money');
    // =======================================================================
    const warnable = await req('POST', '/api/infringements', staff, {
      offenceId: parkOffence.id, offenceAt: thisYear, plate: 'CAU777', plateState: 'NSW',
      recipientName: 'Cass Caution', recipientAddress: '6 Dangar St', locationText: 'Dangar St',
    });
    await req('POST', `/api/infringements/${warnable.body.id}/issue`, staff, { serviceMethod: 'post' });
    const noWhy = await req('POST', `/api/infringements/${warnable.body.id}/caution`, staff, {});
    ok('A caution in place of a notice needs a reason, because it is a decision to forgo a penalty',
      noWhy.status >= 400 && says(noWhy, /Say why a caution/i));
    const cautioned = await req('POST', `/api/infringements/${warnable.body.id}/caution`, staff,
      { reason: 'First offence, signage replaced the week before, officer satisfied it was not deliberate.' });
    ok('…and with one the notice becomes a caution and the charge is cancelled with it',
      cautioned.status < 300, `status ${cautioned.status}`);
    const cautionRow = (await req('GET', `/api/infringements/${warnable.body.id}`, staff)).body;
    const cautionCharge = (await db.query(
      `SELECT status, balance FROM property.fee_charge WHERE source_record_id=$1`, [warnable.body.id])).rows[0];
    ok('…so nothing is owed on a notice the council decided not to pursue',
      cautionRow?.status === 'cautioned' && cautionCharge?.status === 'cancelled' && Number(cautionCharge.balance) === 0,
      `${cautionRow?.status}, charge ${cautionCharge?.status} $${cautionCharge?.balance}`);

    /* A COUNCIL THAT DOES NOT ISSUE CAUTIONS SAYS SO ONCE, in its settings,
       rather than in each officer's judgement. */
    const noCautions = await req('PUT', '/api/infringements/settings', staff, { allowCaution: false });
    ok('A council can say it does not issue cautions', noCautions.status < 300 && noCautions.body?.allowCaution === false);
    const refusedCaution = await req('POST', `/api/infringements/${posted.body.id}/caution`, staff, { reason: 'Why not' });
    ok('…and then a caution is refused, with the setting named as the place it is changed',
      refusedCaution.status >= 400 && says(refusedCaution, /does not issue cautions/i));
    await req('PUT', '/api/infringements/settings', staff, { allowCaution: true });

    const electing = await req('POST', '/api/infringements', staff, {
      offenceId: dumpOffence.id, offenceAt: thisYear,
      recipientName: 'Court Electing Pty Ltd', isCompany: true, recipientAddress: '3 Barney St',
      locationText: 'Barney St',
    });
    const earlyElection = await req('POST', `/api/infringements/${electing.body.id}/court-election`, staff, {});
    ok('Nothing can be elected to court before it has been served, because there is nothing to answer yet',
      earlyElection.status >= 400 && says(earlyElection, /not been served/i));
    await req('POST', `/api/infringements/${electing.body.id}/issue`, staff, { serviceMethod: 'post' });
    const elected = await req('POST', `/api/infringements/${electing.body.id}/court-election`, staff,
      { detail: 'Election received in writing, dated and filed.' });
    ok('…and once served, an election is recorded against the notice', elected.status < 300);
    await db.query(`UPDATE property.infringement SET due_date = current_date - 90 WHERE id=$1`, [electing.body.id]);
    const referElected = await req('POST', `/api/infringements/${electing.body.id}/refer`, staff, {});
    ok('…and a notice on its way to a court is never referred for enforcement instead',
      referElected.status >= 400 && says(referElected, /elected to court/i),
      String(referElected.body?.message || '').slice(0, 90));

    // =======================================================================
    section('16. The reminder before the due date, sent once');
    // =======================================================================
    /* AND IT IS STILL SET. Section 15 saved two other settings without
       mentioning reminders; an earlier version of saveSettings wrote the
       reminder window out on every save, so doing that turned the council's
       reminders off for every notice on issue and nothing said so. */
    const stillSet = (await req('GET', '/api/infringements/settings', staff)).body;
    ok('Saving some other setting does not quietly turn the reminders off',
      Number(stillSet?.reminderDays) > 0, `reminderDays ${stillSet?.reminderDays}`);

    const remindable = await req('POST', '/api/infringements', staff, {
      offenceId: parkOffence.id, offenceAt: thisYear, plate: 'REM888', plateState: 'NSW',
      recipientName: 'Remy Reminder', recipientAddress: '18 Marsh St', locationText: 'Marsh St',
    });
    await req('POST', `/api/infringements/${remindable.body.id}/issue`, staff, { serviceMethod: 'post' });
    await db.query(`UPDATE property.infringement SET due_date = current_date + 3 WHERE id=$1`, [remindable.body.id]);
    const dueSoon = (await req('GET', '/api/infringements/reminders-due', staff)).body || [];
    ok('A notice coming due is listed for a reminder',
      dueSoon.some((r) => r.noticeNumber === remindable.body.noticeNumber),
      `${dueSoon.length} due`);
    const sent = await req('POST', '/api/infringements/reminders-sent', staff, { ids: [remindable.body.id] });
    ok('…and marking it sent records that against the notice', sent.status < 300 && sent.body?.sent === 1,
      JSON.stringify(sent.body));
    const dueAgain = (await req('GET', '/api/infringements/reminders-due', staff)).body || [];
    ok('…so the same person is not reminded again every night the sweep runs',
      !dueAgain.some((r) => r.noticeNumber === remindable.body.noticeNumber),
      `${dueAgain.length} still due`);
    const sentTwice = await req('POST', '/api/infringements/reminders-sent', staff, { ids: [remindable.body.id] });
    ok('…and a second attempt marks nothing, rather than overwriting the date it went',
      sentTwice.status < 300 && sentTwice.body?.sent === 0, JSON.stringify(sentTwice.body));

    // =======================================================================
    section('17. The resident pays their own notice, with no card fee on top');
    // =======================================================================
    /* THE WHOLE POINT OF THE RESIDENT SCREEN. A notice paid in the app is a
       notice nobody rings about and nobody has to refer, so this path is in the
       council's interest as well as the resident's. Two rules on it are not the
       screen's choice:

         NO SURCHARGE. Every other card payment in this product can carry the
         council's card fee. A penalty cannot: the amount is fixed by
         regulation, so a council collecting the penalty plus a percentage has
         collected MORE THAN THE PENALTY, which it has no power to do.

         PAID IN FULL. The counter can take part of a fine, because somebody is
         standing there to explain what is left. The app pays the whole thing. */
    const theirs2 = (await req('GET', `/api/portal/infringements/${mine.body.id}/fees`, tok)).body;
    const owing2 = Number(theirs2?.outstanding);
    const partPay = await req('POST', `/api/portal/infringements/${mine.body.id}/pay`, tok, {
      amount: 10, cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34',
    });
    ok('A penalty notice is not part-paid in the app, and the refusal says what is outstanding',
      partPay.status >= 400 && says(partPay, /paid in full/i),
      String(partPay.body?.message || '').slice(0, 90));
    const notMine = await req('POST', `/api/portal/infringements/${mine.body.id}/pay`, tok2, {
      amount: owing2, cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34',
    });
    ok('…and an id alone is not enough to pay money onto somebody else’s notice',
      notMine.status >= 400, `status ${notMine.status}`);
    const residentPaid = await req('POST', `/api/portal/infringements/${mine.body.id}/pay`, tok, {
      amount: owing2, cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34',
      cardHolder: 'Fay Fined',
    });
    ok('The person it is against can pay it by card and is given a receipt number',
      residentPaid.status < 300 && !!residentPaid.body?.councilReceipt,
      JSON.stringify(residentPaid.body).slice(0, 140));
    ok('…for exactly the penalty, with nothing added to it',
      Math.abs(Number(residentPaid.body?.amount) - owing2) < 0.005,
      `$${residentPaid.body?.amount} charged against a $${owing2} penalty`);
    const ledger = (await db.query(
      `SELECT amount, surcharge_amount AS s, status, card_last4 AS last4, card_type AS t
         FROM property.payment_transaction
        WHERE module_code='infringements' AND source_record_id=$1`, [mine.body.id])).rows[0];
    ok('…and the ledger row carries no surcharge, because a council may not collect more than the penalty',
      ledger && Number(ledger.s) === 0 && ledger.status === 'approved',
      `$${ledger?.amount} + $${ledger?.s} surcharge, ${ledger?.status}`);
    /* THE CARD NUMBER NEVER LANDS ANYWHERE. The type and the last four are the
       whole of what a receipt needs and the whole of what is kept. */
    ok('…and the card itself is not stored: the type and the last four digits are all that is kept',
      ledger?.last4 === '4242' && !!ledger?.t
      && (await db.query(
        `SELECT count(*)::int AS n FROM property.payment_transaction
          WHERE source_record_id=$1 AND (COALESCE(notes,'') LIKE '%4242424242424242%'
             OR COALESCE(regarding,'') LIKE '%4242424242424242%')`, [mine.body.id])).rows[0].n === 0,
      `${ledger?.t} ····${ledger?.last4}`);
    const residentAfter = (await req('GET', `/api/portal/infringements/${mine.body.id}`, tok)).body;
    ok('…and their own screen says it is paid with nothing left on it',
      residentAfter?.status === 'paid' && Number(residentAfter?.outstanding) === 0,
      `${residentAfter?.status}, $${residentAfter?.outstanding}`);
    const nothingLeft = (await req('GET', `/api/portal/infringements/${mine.body.id}/fees`, tok)).body;
    ok('…so the card form is gone and the reason is the server’s sentence rather than a blank screen',
      nothingLeft?.canPay === false && /nothing left to pay/i.test(String(nothingLeft?.whyNot || '')),
      String(nothingLeft?.whyNot || '').slice(0, 80));

  } catch (e) {
    fail++; console.error('\n  ✗  The suite crashed:', e && e.stack ? e.stack : e);
  }

  console.log(`\n==================================================`);
  console.log(`  PENALTY NOTICES RESULT:  ${pass} passed,  ${fail} failed`);
  if (!fail) console.log('  ✅  A penalty notice carries the amount that applied on the day, is served, can be reviewed, and is never enforced by this product.');
  console.log(`==================================================`);
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
