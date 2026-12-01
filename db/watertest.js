/* =============================================================================
 * LGERP self-test, WATER BILLING.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * This is the first money in the product that comes from a MEASUREMENT. Rates
 * are resolved: a council sets a rate in the dollar, the levy multiplies it by a
 * valuation, and the same inputs give the same answer for ever. A water bill is
 * the difference between two numbers somebody read off a dial in a front garden,
 * and almost everything that can go wrong with it goes wrong quietly:
 *
 *   • A DIAL ROLLS OVER. A six-digit meter goes from 999,940 to 60, and a
 *     subtraction says the household used minus 999,880 kL. A product that
 *     subtracts bills a credit; a product that takes the absolute value bills a
 *     fortune. Neither is noticed until a resident rings.
 *   • A READING IS WRONG BY A DIGIT, and a wrong digit and a burst main look
 *     exactly the same from here. One of them should produce an invoice.
 *   • A TARIFF IS NOT THE ONE COUNCIL RESOLVED, and the run bills a whole scheme
 *     at last year's rate. Nothing about the output looks wrong.
 *   • A PERIOD IS BILLED TWICE, and the second bill is as plausible as the first.
 *
 * So the assertions below are mostly about REFUSALS, and about the arithmetic
 * that must not be done twice. What is proved:
 *
 *   1. The tariff is confirmed before anything can be billed, and the refusal
 *      names everything still missing at once rather than one thing per attempt.
 *   2. The first reading on a meter carries no consumption and is not an
 *      exception: it is the start of the chain.
 *   3. A reading that goes backwards is held as an exception WITH THE REASON, and
 *      a rollover is not.
 *   4. Replacing a meter is not renaming one: the old meter takes a final
 *      reading and keeps its history, and the new one starts from its own dial.
 *   5. The smart-meter import matches on the platform's own reference first and
 *      REPORTS what it could not match rather than dropping it.
 *   6. A billing run refuses while an exception is open in its period.
 *   7. The preview computes the whole run and writes nothing.
 *   8. The bill shows its working: the access charge, the allocation, and one
 *      line per tier.
 *   9. The same period cannot be billed twice; the account is reported skipped.
 *  10. One summarised journal per run, to the scheme's own fund, balanced, and
 *      only once.
 *  11. Money is allocated oldest first, and a bill with money against it cannot
 *      be cancelled.
 *  12. The registers read back what the run wrote: the account with its meters
 *      and ledger, the run with its bills, the bill with its lines, and the
 *      counts over the whole register rather than over the page.
 *  13. Alerts arrive OFF; switched on, one reading raises one alert and the
 *      sweep cannot send the same household the same thing twice.
 *  14. An account on a payment arrangement is HELD rather than escalated, legal
 *      action is refused without an approval, whoever asked cannot approve, and
 *      the legal row itself carries the approver's name.
 *  15. The aged balance says whether the bills and the accounts agree.
 *  16. Every change to the money carries the name of whoever made it.
 *  17. No water table is left unclassified for a resident erasure.
 *  18. Switched off, the module answers nothing; and the three separated duties
 *      (billing, receipting, recovery) really are separate.
 *  19. The go-live checklist asks the two questions that stop a run.
 *
 * Also asserted along the way: the payer follows the rates ratepayer by trigger,
 * and the bill comes out as a real PDF through the same route that prints it.
 *
 * Run with Test.bat or:  node watertest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_watertest';
const PORT = 4230;                      // 4230 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, tol = 0.01) => Math.abs(n(a) - n(b)) <= tol;
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A date n days from a given ISO date. */
const plus = (iso, days) => {
  const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

let tok = null;
async function api(method, p, body, asTok) {
  const headers = { ...H };
  const t = asTok === undefined ? tok : asTok;
  if (t) headers.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
  return { status: r.status, body: j, text: txt };
}
const G = (p, t) => api('GET', p, null, t);
const P = (p, b, t) => api('POST', p, b, t);
const PATCH = (p, b, t) => api('PATCH', p, b, t);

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
  console.log('LGERP water billing self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  /* MAINTENANCE off: nothing in this suite depends on a tick, and a sweep landing
     in the middle of an assertion about what was sent once would make this file
     pass or fail by timing. */
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  /* Everything the seeds wrote happened before this moment, which is what lets
     section 13 ask about the writes this suite itself made. */
  const started = new Date();

  /* A SECOND OFFICER, SIGNED IN PROPERLY.
     An administrator-set password is a hand-over secret: the account arrives with
     must_change_password set and AuthGuard lets it reach nothing but the change.
     So this helper does what a new starter does on their first morning, and
     returns a token that can actually work. */
  async function mkUser(username, roleName, perms) {
    const role = await P('/api/roles', { name: roleName, permissions: perms });
    if (!role.body?.id) return null;
    /* The temporary password and the one that replaces it are both UNRELATED to
       the account: the policy refuses a password that anybody knowing the
       username could guess, which is the habit it exists to break. */
    const temp = 'copper-kettle-marigold-4';
    const made = await P('/api/users', { username, password: temp, displayName: roleName, roleId: role.body.id });
    if (made.status >= 300) return null;
    const first = (await P('/api/auth/login', { username, password: temp })).body?.token;
    if (!first) return null;
    const settled = `quiet-harbour-pelican-${username.length}`;
    const changed = await P('/api/auth/change-password', { oldPassword: temp, newPassword: settled }, first);
    if (changed.status >= 300) return null;
    return (await P('/api/auth/login', { username, password: settled })).body?.token || null;
  }
  const val = async (q, p = []) => { const r = await db.query(q, p); return r.rows[0] ? Object.values(r.rows[0])[0] : null; };
  const row = async (q, p = []) => (await db.query(q, p)).rows[0] || null;
  const rows = async (q, p = []) => (await db.query(q, p)).rows;
  /* THE SUITE'S OWN SQL WRITES CARRY A NAME TOO.
     A few checks below have to reach past the API — making a bill 90 days
     overdue, nominating a ratepayer, putting an arrangement in place — because
     there is no route that does those things. Those writes hit audited tables, so
     they are made on ONE connection inside a transaction that sets
     app.current_user_id, exactly as TenantService.withUser does. Otherwise
     section 13 would be asserting that nobody's name is missing while this file
     was the thing leaving the gap. */
  const officer = await db.connect();
  const gloriaId = await val(`SELECT id FROM platform.app_user WHERE username='gloria'`);
  const asOfficer = async (q, p = []) => {
    await officer.query('BEGIN');
    try {
      await officer.query(`SELECT set_config('app.current_user_id', $1, true)`, [gloriaId]);
      await officer.query(q, p);
      await officer.query('COMMIT');
    } catch (e) { await officer.query('ROLLBACK'); throw e; }
  };

  try {
    /* ===================================================================== */
    section('1. A scheme, and a tariff that refuses to be confirmed half built');

    const scheme = await P('/api/water/schemes', {
      code: 'WT', name: 'Watertest Town Supply', billingCycle: 'quarterly', fund: 'water',
    });
    ok('A scheme can be created', scheme.status < 300 && !!scheme.body?.id, `HTTP ${scheme.status}`);
    const schemeId = scheme.body?.id;
    ok('A scheme with no code is refused', (await P('/api/water/schemes', { name: 'No code' })).status === 400);

    const years = (await G('/api/water/financial-years')).body || [];
    ok('The water module serves the financial years itself, so setting a tariff needs no rates permission',
      Array.isArray(years) && years.length > 0, `${years.length} year(s)`);
    const year = years.find((y) => y.isCurrent) || years[0];
    const accounts = (await G('/api/water/revenue-accounts')).body || [];
    ok('…and the income accounts a tariff can post to', Array.isArray(accounts) && accounts.length > 0, `${accounts.length} account(s)`);
    const revenueAccountId = (accounts.find((a) => a.code === '4100') || accounts[0]).id;

    /* Deliberately incomplete: figures but no revenue account. */
    let tariff = await P('/api/water/tariffs', {
      schemeId, financialYearId: year.id, accessCharge: 60, allocationKl: 200, excessRate: 2.5,
    });
    ok('A tariff can be set', tariff.status < 300 && !!tariff.body?.id, `HTTP ${tariff.status}`);
    const tariffId = tariff.body?.id;

    const halfBuilt = await P(`/api/water/tariffs/${tariffId}/confirm`);
    ok('Confirming a tariff with no revenue account is REFUSED', halfBuilt.status === 400, `HTTP ${halfBuilt.status}`);
    ok('…and the refusal names what is missing rather than saying "invalid"',
      /revenue account/i.test(halfBuilt.body?.message || ''), String(halfBuilt.body?.message || '').slice(0, 120));

    const empty = await P('/api/water/tariffs', { schemeId, financialYearId: year.id, accessCharge: 0, allocationKl: 0, excessRate: 0, revenueAccountId });
    const emptyConfirm = await P(`/api/water/tariffs/${empty.body?.id || tariffId}/confirm`);
    ok('A tariff that would charge every account nothing cannot be confirmed either',
      emptyConfirm.status === 400 && /no charge at all/i.test(emptyConfirm.body?.message || ''),
      String(emptyConfirm.body?.message || '').slice(0, 100));

    /* Now the real one: an access charge, an allocation, and three tiers, so the
       bill has working to show. */
    tariff = await P('/api/water/tariffs', {
      schemeId, financialYearId: year.id, accessCharge: 60, allocationKl: 200, excessRate: 2.5, revenueAccountId,
      tiers: [
        { seq: 1, fromKl: 0, toKl: 50, ratePerKl: 2 },
        { seq: 2, fromKl: 50, toKl: 100, ratePerKl: 3 },
        { seq: 3, fromKl: 100, toKl: null, ratePerKl: 5 },
      ],
    });
    ok('A tiered tariff saves its tiers', n(await val(`SELECT count(*) FROM property.water_tariff_tier WHERE tariff_id=$1`, [tariffId])) === 3);
    ok('Two open-ended tiers are refused, because both would claim every kilolitre above themselves',
      (await P('/api/water/tariffs', {
        schemeId, financialYearId: year.id, accessCharge: 60, allocationKl: 200, excessRate: 2.5, revenueAccountId,
        tiers: [{ seq: 1, fromKl: 0, toKl: null, ratePerKl: 2 }, { seq: 2, fromKl: 100, toKl: null, ratePerKl: 5 }],
      })).status === 400);

    /* ===================================================================== */
    section('2. An account, and the first reading on a meter');

    const asmt = await row(`SELECT id, assessment_number, property_id FROM property.rate_assessment
                             WHERE status='active' AND property_id IS NOT NULL ORDER BY assessment_number LIMIT 1`);
    ok('A water account with no rate assessment behind it is refused, because it would have nobody to bill',
      (await P('/api/water/accounts', { schemeId })).status === 400);

    const acct = await P('/api/water/accounts', {
      assessmentId: asmt.id, propertyId: asmt.property_id, schemeId, supplyKind: 'residential', commsPreference: 'post',
    });
    ok('An account opens against the assessment', acct.status < 300 && !!acct.body?.id, `HTTP ${acct.status}`);
    const acctId = acct.body?.id;
    const acctNumber = await val(`SELECT account_number FROM property.water_account WHERE id=$1`, [acctId]);
    ok('…and takes its number from the gap-free generator', /^W\d{6}$/.test(String(acctNumber)), String(acctNumber));

    const meter = await P('/api/water/meters', { accountId: acctId, meterNumber: 'WT-0001', kind: 'manual', digits: 6, multiplier: 1 });
    ok('A meter can be put on the account', meter.status < 300 && !!meter.body?.id, `HTTP ${meter.status}`);
    const meterId = meter.body?.id;

    const start = year.startDate ? String(year.startDate).slice(0, 10) : new Date().toISOString().slice(0, 10);
    const d0 = plus(start, 1);     // the opening read
    const d1 = plus(start, 92);    // the closing read, a quarter later
    const first = await P('/api/water/readings', { meterId, readingDate: d0, reading: 1000, readerName: 'Suite' });
    ok('The first reading on a meter is validated and carries NO consumption: it is the start of the chain',
      first.status < 300 && first.body?.status === 'validated' && first.body?.consumptionKl == null,
      `${first.body?.status} / ${first.body?.consumptionKl}`);

    const second = await P('/api/water/readings', { meterId, readingDate: d1, reading: 1260, readerName: 'Suite' });
    ok('The second reading computes the consumption between the two',
      second.body?.status === 'validated' && near(second.body?.consumptionKl, 260),
      `${second.body?.consumptionKl} kL`);
    ok('…and names the reading it was measured from, so the figure can be explained years later',
      !!(await val(`SELECT previous_reading_id FROM property.water_reading WHERE id=$1`, [second.body?.id])));

    /* ===================================================================== */
    section('3. The dial rolls over, and the reading that goes backwards does not');

    const meter2 = await P('/api/water/meters', { accountId: acctId, meterNumber: 'WT-0002', kind: 'manual', digits: 6, multiplier: 1 });
    const m2 = meter2.body?.id;
    await P('/api/water/readings', { meterId: m2, readingDate: d0, reading: 999940 });
    const rolled = await P('/api/water/readings', { meterId: m2, readingDate: d1, reading: 60 });
    ok('A six-digit dial rolling over is 120 kL used, not a credit and not a million',
      rolled.body?.status === 'validated' && near(rolled.body?.consumptionKl, 120),
      `${rolled.body?.status}, ${rolled.body?.consumptionKl} kL`);

    const meter3 = await P('/api/water/meters', { accountId: acctId, meterNumber: 'WT-0003', kind: 'manual', digits: 6, multiplier: 1 });
    const m3 = meter3.body?.id;
    await P('/api/water/readings', { meterId: m3, readingDate: d0, reading: 5000 });
    const backwards = await P('/api/water/readings', { meterId: m3, readingDate: d1, reading: 4900 });
    ok('A reading that drops by a hundred is NOT a rollover: it is held as an exception',
      backwards.body?.status === 'exception', String(backwards.body?.status));
    ok('…with the reason on the row, naming both readings',
      /lower than the previous reading/i.test(String(backwards.body?.exception || '')),
      String(backwards.body?.exception || '').slice(0, 90));
    ok('…and the reading itself is KEPT, because it is evidence of a visit',
      n(await val(`SELECT count(*) FROM property.water_reading WHERE id=$1`, [backwards.body?.id])) === 1);

    /* The implausible jump, against the council's own limit. */
    const meter4 = await P('/api/water/meters', { accountId: acctId, meterNumber: 'WT-0004', kind: 'manual', digits: 7, multiplier: 1 });
    const m4 = meter4.body?.id;
    await P('/api/water/readings', { meterId: m4, readingDate: d0, reading: 100 });
    const huge = await P('/api/water/readings', { meterId: m4, readingDate: d1, reading: 50100 });
    ok('A jump beyond the council\'s own plausibility limit is held rather than billed',
      huge.body?.status === 'exception' && /limit set in Water Settings/i.test(String(huge.body?.exception || '')),
      `${huge.body?.status}`);

    /* ===================================================================== */
    section('4. Replacing a meter is not renaming one');

    const swapOn = plus(start, 40);
    ok('A replacement with no final reading on the old meter is refused',
      (await P(`/api/water/meters/${m3}/replace`, { meterNumber: 'WT-0003A' })).status === 400);
    const swapped = await P(`/api/water/meters/${m3}/replace`, {
      meterNumber: 'WT-0003A', finalReading: 5200, openingReading: 0, replacedOn: swapOn, readerName: 'Suite',
    });
    ok('A meter is replaced', swapped.status < 300 && !!swapped.body?.newMeterId, `HTTP ${swapped.status}`);
    const oldMeter = await row(`SELECT status, removed_date, removed_reading FROM property.water_meter WHERE id=$1`, [m3]);
    ok('…the old meter is removed, with the reading it came off the wall at',
      oldMeter.status === 'removed' && near(oldMeter.removed_reading, 5200), `${oldMeter.status}, ${oldMeter.removed_reading}`);
    ok('…and that final reading is recorded AS A READING, so the consumption up to the change bills like any other',
      (await val(`SELECT source FROM property.water_reading WHERE id=$1`, [swapped.body?.finalReadingId])) === 'final');
    ok('…the old meter keeps its whole history rather than being renamed',
      n(await val(`SELECT count(*) FROM property.water_reading WHERE meter_id=$1`, [m3])) >= 2);
    const newMeter = await row(`SELECT meter_number, replaces_meter_id, digits, multiplier FROM property.water_meter WHERE id=$1`, [swapped.body?.newMeterId]);
    ok('…and the new one says which meter it replaced', newMeter.replaces_meter_id === m3, String(newMeter.meter_number));
    ok('The new meter starts from its own dial rather than carrying the old one\'s figure forward',
      near(await val(`SELECT reading FROM property.water_reading WHERE meter_id=$1 ORDER BY reading_date LIMIT 1`, [swapped.body?.newMeterId]), 0));
    ok('A meter cannot be replaced twice',
      (await P(`/api/water/meters/${m3}/replace`, { meterNumber: 'WT-0003B', finalReading: 1 })).status === 400);

    /* ===================================================================== */
    section('5. The smart meter import reports what it could not match');

    const smart = await P('/api/water/meters', {
      accountId: acctId, meterNumber: 'WT-SMART', kind: 'smart', digits: 6, multiplier: 1,
      externalSystem: 'Aqualus', externalRef: 'AQ-77001',
    });
    ok('A smart meter carries the platform\'s own reference', smart.status < 300, `HTTP ${smart.status}`);
    ok('An empty import is refused rather than reported as a successful run of nothing',
      (await P('/api/water/readings/import', { system: 'Aqualus', rows: [] })).status === 400);
    const imported = await P('/api/water/readings/import', {
      system: 'Aqualus',
      rows: [
        { externalRef: 'AQ-77001', readingDate: plus(start, 10), reading: 400 },
        { externalRef: 'AQ-77001', readingDate: plus(start, 45), reading: 480 },
        { meterNumber: 'WT-SMART', readingDate: plus(start, 70), reading: 520 },
        { externalRef: 'AQ-NOBODY', readingDate: plus(start, 45), reading: 99 },
        { meterNumber: 'NOT-A-METER', readingDate: plus(start, 45), reading: 12 },
        { externalRef: 'AQ-77001', readingDate: '', reading: 5 },
      ],
    });
    ok('The import accepts the rows it can match, on the platform reference and on the meter number',
      imported.status < 300 && imported.body?.accepted === 3, `${imported.body?.accepted} of ${imported.body?.seen}`);
    ok('…and gives the batch a number, so a round can be found again', /^RB\d{5}$/.test(String(imported.body?.batch)), String(imported.body?.batch));
    ok('…and REPORTS the three it could not match rather than dropping them silently',
      imported.body?.unmatchedCount === 3, `${imported.body?.unmatchedCount} unmatched`);
    ok('…naming each one and why: no such reference, no such meter, no reading date',
      (imported.body?.unmatched || []).some((u) => /reference/i.test(u.why))
      && (imported.body?.unmatched || []).some((u) => /no meter numbered/i.test(u.why))
      && (imported.body?.unmatched || []).some((u) => /no reading date/i.test(u.why)),
      (imported.body?.unmatched || []).map((u) => u.why).join(' | ').slice(0, 150));
    ok('The imported readings carry the batch, so the register can be filtered to one round',
      n(await val(`SELECT count(*) FROM property.water_reading WHERE import_batch=$1`, [imported.body?.batch])) === 3);
    ok('…and are recorded as read by the smart meter rather than by an officer',
      n(await val(`SELECT count(*) FROM property.water_reading WHERE import_batch=$1 AND source='smart'`, [imported.body?.batch])) === 3);
    const byBatch = (await G(`/api/water/readings?batch=${imported.body?.batch}`)).body || [];
    ok('The readings register can be read back by batch', byBatch.length === 3, `${byBatch.length} row(s)`);

    /* ===================================================================== */
    section('6. A billing run refuses rather than guessing');

    const unconfirmed = await P('/api/water/bill-run', { schemeId, periodFrom: d0, periodTo: d1 });
    ok('A run against an UNCONFIRMED tariff is refused, and the refusal names the scheme',
      unconfirmed.status === 400 && /has not been confirmed/i.test(unconfirmed.body?.message || ''),
      String(unconfirmed.body?.message || '').slice(0, 110));

    const confirmed = await P(`/api/water/tariffs/${tariffId}/confirm`);
    ok('A complete tariff confirms', confirmed.status < 300 && confirmed.body?.confirmed === true, `HTTP ${confirmed.status}`);
    ok('…and the confirmation records who and when',
      !!(await val(`SELECT confirmed_by FROM property.water_tariff WHERE id=$1`, [tariffId])));

    const withExceptions = await P('/api/water/bill-run', { schemeId, periodFrom: d0, periodTo: d1 });
    ok('A run over a period with OPEN EXCEPTIONS is refused, and says how many',
      withExceptions.status === 400 && /held as an exception/i.test(withExceptions.body?.message || ''),
      String(withExceptions.body?.message || '').slice(0, 110));

    /* Resolving an exception needs a reason, and then a decision is on the record. */
    ok('An exception cannot be resolved with nothing beside it',
      (await PATCH(`/api/water/readings/${backwards.body?.id}/resolve`, { action: 'discard' })).status === 400);
    const discarded = await PATCH(`/api/water/readings/${backwards.body?.id}/resolve`,
      { action: 'discard', note: 'The reader transposed two digits; the meter was re-read.' });
    ok('…and is resolved once a reason is given', discarded.status < 300, `HTTP ${discarded.status}`);
    const accepted = await PATCH(`/api/water/readings/${huge.body?.id}/resolve`,
      { action: 'accept', note: 'Burst main on the property, confirmed by the plumber. The consumption is real.' });
    ok('An officer who has looked at a burst main can accept the reading and bill it',
      accepted.status < 300, `HTTP ${accepted.status}`);
    ok('No exception is left open in the period',
      n(await val(`SELECT count(*) FROM property.water_reading r JOIN property.water_meter m ON m.id=r.meter_id
                    WHERE m.account_id=$1 AND r.status='exception'`, [acctId])) === 0);

    /* ===================================================================== */
    section('7. The preview computes everything and writes nothing');

    const billsBefore = n(await val(`SELECT count(*) FROM property.water_bill`));
    const runsBefore = n(await val(`SELECT count(*) FROM property.water_bill_run`));
    const preview = await P('/api/water/bill-run/preview', { schemeId, periodFrom: d0, periodTo: d1 });
    ok('The preview answers with the whole run', preview.status < 300 && preview.body?.preview === true && preview.body?.accounts >= 1,
      `${preview.body?.accounts} account(s), ${preview.body?.totals?.billed}`);
    ok('…and writes no bill',
      n(await val(`SELECT count(*) FROM property.water_bill`)) === billsBefore);
    ok('…and no run either, so a preview leaves no trace to explain',
      n(await val(`SELECT count(*) FROM property.water_bill_run`)) === runsBefore);
    const previewTotal = n(preview.body?.totals?.billed);

    /* ===================================================================== */
    section('8. The bill shows its working');

    const run = await P('/api/water/bill-run', { schemeId, periodFrom: d0, periodTo: d1, dueDate: plus(d1, 30) });
    ok('The run raises the bills', run.status < 300 && run.body?.accounts >= 1, `HTTP ${run.status}, ${run.body?.accounts} account(s)`);
    ok('…for exactly what the preview said', near(run.body?.totals?.billed, previewTotal), `${run.body?.totals?.billed} vs ${previewTotal}`);
    const runId = run.body?.runId;

    const bill = await row(`SELECT * FROM property.water_bill WHERE account_id=$1 ORDER BY created_at DESC LIMIT 1`, [acctId]);
    ok('The bill takes its number from the generator', /^WB\d{6}$/.test(String(bill.bill_number)), String(bill.bill_number));
    /* The account holds four meters: 260 + 120 + 0 (discarded) + 50,000 accepted.
       What matters here is that the figures on the bill AGREE with each other. */
    ok('The bill records the consumption, the allocation and the excess, and they add up',
      near(n(bill.excess_kl), Math.max(0, n(bill.consumption_kl) - n(bill.allocation_kl))),
      `${bill.consumption_kl} used, ${bill.allocation_kl} allocated, ${bill.excess_kl} excess`);
    ok('…and the total is the access charge plus the consumption charge, and nothing else',
      near(n(bill.total), n(bill.access_amount) + n(bill.consumption_amount)),
      `${bill.total} = ${bill.access_amount} + ${bill.consumption_amount}`);
    ok('The allocation is PRO-RATED to the period rather than the whole year\'s 200 kL',
      n(bill.allocation_kl) > 0 && n(bill.allocation_kl) < 200, `${bill.allocation_kl} kL for ${92} days`);

    const lines = await rows(`SELECT seq, line_kind, description, quantity, rate, amount FROM property.water_bill_line
                               WHERE bill_id=$1 ORDER BY seq`, [bill.id]);
    ok('The bill carries an access charge line', lines.some((l) => l.line_kind === 'access' && near(l.amount, 60)));
    ok('…a line saying what the allocation included was', lines.some((l) => l.line_kind === 'allocation'));
    ok('…and ONE LINE PER TIER, so a household can check a tiered bill',
      lines.filter((l) => l.line_kind === 'tier').length === 3,
      lines.filter((l) => l.line_kind === 'tier').map((l) => `${l.quantity}kL@${l.rate}`).join(' + '));
    ok('The lines sum to the bill',
      near(lines.reduce((s, l) => s + n(l.amount), 0), n(bill.total)),
      `${lines.reduce((s, l) => s + n(l.amount), 0)} vs ${bill.total}`);
    ok('The bill keeps the tariff it was raised under, so it still explains itself after the tariff changes',
      !!bill.calc_detail && Array.isArray(bill.calc_detail.tiers) && bill.calc_detail.tiers.length === 3);
    ok('The readings it was raised from are now marked billed, so the same water cannot be billed twice',
      n(await val(`SELECT count(*) FROM property.water_reading WHERE status='billed'`)) >= 1);
    ok('The account balance is the bill', near(await val(`SELECT balance FROM property.water_account WHERE id=$1`, [acctId]), n(bill.total)));

    /* The printed bill, and the PDF the global interceptor gives it. */
    const printed = await G(`/api/water/bills/${bill.id}/print`);
    ok('The bill prints', printed.status === 200 && /<html/i.test(printed.text || ''), `HTTP ${printed.status}`);
    ok('…and names the consumption on the page', (printed.text || '').includes('kL'));
    const pdf = await fetch(`${BASE}/api/water/bills/${bill.id}/print?format=pdf`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
    const head = Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString('latin1');
    ok('…and comes out as a real PDF through the same route', pdf.status === 200 && head === '%PDF-', `${pdf.status} ${head}`);

    /* ===================================================================== */
    section('9. The same period cannot be billed twice');

    const again = await P('/api/water/bill-run', { schemeId, periodFrom: d0, periodTo: d1 });
    ok('A second run over the same period raises nothing', again.status < 300 && again.body?.accounts === 0, `${again.body?.accounts} billed`);
    ok('…and reports the account as skipped, naming the bill that already covers it',
      (again.body?.skipped || []).some((s) => /already billed/i.test(s.why || '')),
      JSON.stringify((again.body?.skipped || [])[0] || {}).slice(0, 120));
    ok('…and the skipped row names the account, so the report can be acted on',
      (again.body?.skipped || []).every((s) => !!s.accountNumber));

    /* ===================================================================== */
    section('10. One journal per run, to the scheme\'s own fund');

    const posted = await P(`/api/water/bill-runs/${runId}/post-gl`);
    ok('The run posts to the general ledger', posted.status < 300, `HTTP ${posted.status}`);
    const journal = await row(`SELECT j.id, j.journal_number, j.fund,
                                      (SELECT sum(e.debit) FROM property.gl_entry e WHERE e.journal_id=j.id) AS dr,
                                      (SELECT sum(e.credit) FROM property.gl_entry e WHERE e.journal_id=j.id) AS cr,
                                      (SELECT count(*) FROM property.gl_entry e WHERE e.journal_id=j.id) AS lines
                                 FROM property.gl_journal j
                                WHERE j.id = (SELECT gl_journal_id FROM property.water_bill_run WHERE id=$1)`, [runId]);
    ok('There is one journal for the run', !!journal, String(journal && journal.journal_number));
    ok('…it is in the WATER fund, not the general fund', journal && journal.fund === 'water', String(journal && journal.fund));
    ok('…it balances', journal && near(journal.dr, journal.cr), `${journal && journal.dr} / ${journal && journal.cr}`);
    ok('…and it is SUMMARISED rather than a line per bill', journal && n(journal.lines) <= 4, `${journal && journal.lines} line(s)`);
    ok('Posting the same run twice is refused', (await P(`/api/water/bill-runs/${runId}/post-gl`)).status === 400);

    /* ===================================================================== */
    section('11. Money, oldest first, and what cannot be cancelled');

    const owing = n(await val(`SELECT balance FROM property.water_account WHERE id=$1`, [acctId]));
    const part = await P('/api/water/transactions', { accountId: acctId, txnType: 'payment', amount: 10, method: 'BPAY', reference: 'TEST' });
    ok('A payment posts to the account', part.status < 300, `HTTP ${part.status}`);
    ok('…and the balance is recomputed from the ledger rather than incremented',
      near(await val(`SELECT balance FROM property.water_account WHERE id=$1`, [acctId]), owing - 10),
      `${await val(`SELECT balance FROM property.water_account WHERE id=$1`, [acctId])}`);
    ok('…and it is allocated against the oldest bill, which goes part paid',
      (await val(`SELECT status FROM property.water_bill WHERE id=$1`, [bill.id])) === 'part_paid',
      String(await val(`SELECT status FROM property.water_bill WHERE id=$1`, [bill.id])));

    ok('A bill with money taken against it cannot be cancelled: that would erase a receipt',
      (await P(`/api/water/bills/${bill.id}/cancel`, { reason: 'Trying it on' })).status === 400);
    ok('An adjustment or a write-off with no reason is refused',
      (await P('/api/water/transactions', { accountId: acctId, txnType: 'writeoff', amount: 5 })).status === 400);

    /* And a bill nothing has been paid against CAN be cancelled, with a reason. */
    const d2 = plus(start, 150);
    await P('/api/water/readings', { meterId, readingDate: d2, reading: 1300 });
    const run2 = await P('/api/water/bill-run', { schemeId, periodFrom: plus(d1, 1), periodTo: d2 });
    const bill2 = await row(`SELECT id, bill_number FROM property.water_bill WHERE period_to=$1::date LIMIT 1`, [d2]);
    ok('A second period bills', run2.status < 300 && !!bill2, `HTTP ${run2.status}`);
    ok('Cancelling a bill with no reason is refused', (await P(`/api/water/bills/${bill2.id}/cancel`, {})).status === 400);
    const cancelled = await P(`/api/water/bills/${bill2.id}/cancel`, { reason: 'Raised against the wrong account.' });
    ok('…and with one, the charge is reversed off the account and the bill stays on the register',
      cancelled.status < 300 && (await val(`SELECT status FROM property.water_bill WHERE id=$1`, [bill2.id])) === 'cancelled',
      `HTTP ${cancelled.status}`);
    ok('…by a reversing transaction rather than by deleting the money',
      n(await val(`SELECT count(*) FROM property.water_transaction WHERE bill_id=$1 AND txn_type='adjustment'`, [bill2.id])) === 1);

    /* ===================================================================== */
    section('12. The registers read back what the run wrote');

    const acctDetail = (await G(`/api/water/accounts/${acctId}`)).body || {};
    ok('An account reads back with its meters, its bills, its ledger and its consumption',
      acctDetail.accountNumber === acctNumber && Array.isArray(acctDetail.meters) && acctDetail.meters.length >= 4
      && Array.isArray(acctDetail.bills) && acctDetail.bills.length >= 1
      && Array.isArray(acctDetail.ledger) && acctDetail.ledger.length >= 2
      && Array.isArray(acctDetail.consumption),
      `${(acctDetail.meters || []).length} meters, ${(acctDetail.bills || []).length} bills, ${(acctDetail.ledger || []).length} ledger rows`);
    ok('…and the meters each carry their last reading, which is what a reader needs in the field',
      (acctDetail.meters || []).some((m) => m.lastReading != null && m.lastReadingDate));

    const counted = (await G('/api/water/accounts/count')).body || {};
    ok('The accounts count answers over the WHOLE register, not over the page the list returns',
      counted.total >= 7 && counted.cap > 0, `${counted.total} accounts, cap ${counted.cap}`);
    ok('…and says what is owed across all of them, which is the figure a capped list cannot give',
      counted.totalOwed != null && counted.withBalance >= 1, `${counted.totalOwed} owed on ${counted.withBalance}`);

    const runList = (await G('/api/water/bill-runs')).body || [];
    ok('The billing runs register lists what was raised and whether it reached the ledger',
      runList.length >= 2 && runList.some((r) => r.id === runId && r.journalNumber), `${runList.length} run(s)`);
    const runDetail = (await G(`/api/water/bill-runs/${runId}`)).body || {};
    ok('A run reads back with its totals and the bills it raised',
      runDetail.accountsBilled === 1 && Array.isArray(runDetail.bills) && runDetail.bills.length === 1,
      `${runDetail.accountsBilled} billed, ${(runDetail.bills || []).length} bill(s)`);

    const billList = (await G('/api/water/bills')).body || [];
    ok('The bills register lists them with the payer and whether each is overdue',
      billList.length >= 2 && billList.some((b) => b.id === bill.id), `${billList.length} bill(s)`);
    const overdueOnly = (await G('/api/water/bills?overdueOnly=true')).body || [];
    ok('…and can be narrowed to the overdue ones', overdueOnly.every((b) => b.isOverdue === true), `${overdueOnly.length} overdue`);
    const billDetail = (await G(`/api/water/bills/${bill.id}`)).body || {};
    ok('A bill reads back with its lines and the readings it was raised from',
      billDetail.billNumber === bill.bill_number && (billDetail.lines || []).length === lines.length
      && billDetail.closingReading != null,
      `${(billDetail.lines || []).length} line(s)`);

    /* ===================================================================== */
    section('13. The alerts arrive switched off');

    /* The account needs a payer for an alert to reach anybody, and that is also
       the ratepayer-sync trigger: setting it on the ASSESSMENT must move it. */
    const cust = await val(`SELECT id FROM property.customer WHERE kind='person' ORDER BY customer_number LIMIT 1`);
    await asOfficer(`UPDATE property.rate_assessment SET ratepayer_customer_id=$2 WHERE id=$1`, [asmt.id, cust]);
    ok('THE PAYER FOLLOWS THE RATEPAYER: nominating one on the assessment moves it onto the water account, by trigger',
      (await val(`SELECT customer_id FROM property.water_account WHERE id=$1`, [acctId])) === cust);

    const settings0 = (await G('/api/water/settings')).body || {};
    ok('Consumption alerts are OFF on arrival: installing a release must not start sending mail to residents',
      settings0.alertsEnabled === false, String(settings0.alertsEnabled));
    const sweepOff = await P('/api/water/alerts/run', { sinceDays: 400 });
    ok('…so the sweep sends nothing while they are off', sweepOff.status < 300 && n(sweepOff.body?.raised) === 0);

    const badFactor = await P('/api/water/settings', { highConsumptionFactor: 1 });
    ok('A high-use factor of 1 is refused, because every reading above average would be an alert', badFactor.status === 400);
    await P('/api/water/settings', { alertsEnabled: true, highConsumptionFactor: 2, leakMinKlPerDay: 1 });

    const sweepOn = await P('/api/water/alerts/run', { sinceDays: 400 });
    ok('Switched on, the sweep raises the alerts the readings earned', sweepOn.status < 300 && n(sweepOn.body?.raised) > 0, `${sweepOn.body?.raised} raised`);
    const raised = n(await val(`SELECT count(*) FROM property.water_alert`));
    const sweepTwice = await P('/api/water/alerts/run', { sinceDays: 400 });
    ok('…and running it again raises NOTHING: the register of what was sent is a unique index, not a flag',
      n(sweepTwice.body?.raised) === 0 && n(await val(`SELECT count(*) FROM property.water_alert`)) === raised,
      `${raised} alert(s) still`);
    ok('Each alert names the reading and the kind, which is what makes it unrepeatable',
      n(await val(`SELECT count(*) FROM property.water_alert WHERE reading_id IS NULL`)) === 0);
    ok('A leak alert is raised on continuous flow, which is the one worth sending quickly',
      n(await val(`SELECT count(*) FROM property.water_alert WHERE alert_kind='possible_leak'`)) >= 1);
    const alertList = (await G('/api/water/alerts')).body || [];
    ok('The alerts register reads back what was sent, and to whom', alertList.length === raised, `${alertList.length} row(s)`);

    /* ===================================================================== */
    section('14. Recovery: the arrangement, the approval, and the second person');

    /* Make the bill properly overdue so the account is a candidate. */
    await asOfficer(`UPDATE property.water_bill SET due_date = current_date - 90 WHERE id=$1`, [bill.id]);
    const cand1 = (await G('/api/water/recovery/candidates')).body || {};
    ok('An account 90 days past a due date is a recovery candidate',
      (cand1.candidates || []).some((c) => c.id === acctId), `${(cand1.candidates || []).length} candidate(s)`);
    ok('…and may be escalated while nothing is in place about it',
      (cand1.candidates || []).find((c) => c.id === acctId)?.mayEscalate === true);

    const reminder = await P('/api/water/recovery', { accountId: acctId, stage: 'reminder', note: 'First reminder posted.' });
    ok('A reminder is recorded', reminder.status < 300, `HTTP ${reminder.status}`);

    /* Now put an arrangement in place, which is requirement F501. */
    await asOfficer(
      `INSERT INTO property.payment_arrangement (assessment_id, status, frequency, amount, start_date)
       VALUES ($1,'active','fortnightly',50,current_date)`, [asmt.id]);
    const cand2 = (await G('/api/water/recovery/candidates')).body || {};
    const held = (cand2.candidates || []).find((c) => c.id === acctId);
    ok('An account on an active arrangement is still SHOWN, because the money is still outstanding', !!held);
    ok('…but it may not be escalated, and the row says why',
      held && held.mayEscalate === false && /payment arrangement/i.test(held.heldReason || ''),
      String(held && held.heldReason).slice(0, 90));
    const tryEscalate = await P('/api/water/recovery', { accountId: acctId, stage: 'final_notice', note: 'Trying to escalate.' });
    ok('…and escalating it is RECORDED AS HELD rather than carried out or silently refused',
      tryEscalate.status < 300 && tryEscalate.body?.stage === 'held', `HTTP ${tryEscalate.status}, ${tryEscalate.body?.stage}`);
    ok('…with the arrangement named on the recovery row',
      n(await val(`SELECT count(*) FROM property.water_recovery WHERE account_id=$1 AND stage='held' AND arrangement_id IS NOT NULL`, [acctId])) === 1);
    await asOfficer(`UPDATE property.payment_arrangement SET status='cancelled' WHERE assessment_id=$1`, [asmt.id]);

    const straightToLegal = await P('/api/water/recovery', { accountId: acctId, stage: 'legal', note: 'Straight to court.' });
    ok('Legal action with no approval behind it is refused, in a sentence rather than a database error',
      straightToLegal.status === 400 && /approval/i.test(straightToLegal.body?.message || ''),
      String(straightToLegal.body?.message || '').slice(0, 100));

    const sought = await P('/api/water/recovery', { accountId: acctId, stage: 'approval_sought', note: 'Seeking approval to refer to the council\'s solicitor.' });
    ok('An approval can be sought', sought.status < 300 && !!sought.body?.id, `HTTP ${sought.status}`);
    const selfApprove = await PATCH(`/api/water/recovery/${sought.body?.id}/decide`, { decision: 'approved', note: 'Approving my own request.' });
    ok('WHOEVER ASKED CANNOT ALSO APPROVE: an approval chain one person can finish alone is a record of nothing',
      selfApprove.status === 400 && /cannot also give it/i.test(selfApprove.body?.message || ''),
      String(selfApprove.body?.message || '').slice(0, 90));

    /* A second officer, holding the recovery permission. */
    const gmTok = await mkUser('water_gm', 'Water General Manager', ['water.view', 'water.recovery']);
    ok('A second officer can be given the recovery permission', !!gmTok);
    ok('A decision with no reason recorded is refused',
      (await PATCH(`/api/water/recovery/${sought.body?.id}/decide`, { decision: 'approved' }, gmTok)).status === 400);
    const approved = await PATCH(`/api/water/recovery/${sought.body?.id}/decide`,
      { decision: 'approved', note: 'Approved: eighteen months outstanding and no contact.' }, gmTok);
    ok('…and a second person can approve it', approved.status < 300, `HTTP ${approved.status}`);
    const legal = await P('/api/water/recovery', { accountId: acctId, stage: 'legal', note: 'Referred to the solicitor.' });
    ok('Legal action can now be recorded', legal.status < 300, `HTTP ${legal.status}`);
    ok('…and the legal row itself names the approver and the time, which is what a court asks about',
      n(await val(`SELECT count(*) FROM property.water_recovery
                    WHERE account_id=$1 AND stage='legal' AND approved_by IS NOT NULL AND approved_at IS NOT NULL`, [acctId])) === 1);
    /* And the database would refuse it even if this code did not. */
    let dbRefused = false;
    try {
      await db.query(`INSERT INTO property.water_recovery (account_id, stage, approval_state) VALUES ($1,'legal','approved')`, [acctId]);
    } catch { dbRefused = true; }
    ok('The CONSTRAINT refuses a legal step with no approver on it, not merely the service',
      dbRefused, dbRefused ? 'refused by the check constraint' : 'the database allowed it');

    /* ===================================================================== */
    section('15. Aged balances, and the two halves agreeing');

    const aged = (await G('/api/water/aged')).body || {};
    ok('The aged balance answers in buckets', aged.total != null && aged.d90plus != null, `${aged.total} outstanding`);
    ok('…and says whether the bills and the accounts agree, rather than leaving somebody to notice',
      typeof aged.reconciled === 'boolean' && aged.difference != null, `reconciled ${aged.reconciled}, difference ${aged.difference}`);
    ok('…and lists the largest balances for an officer to work down', Array.isArray(aged.worst));

    const swim = await fetch(`${BASE}/api/water/swim.csv`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
    const csv = await swim.text();
    ok('The state return extracts as a CSV built from the registers', swim.status === 200 && csv.split('\n').length > 2, `HTTP ${swim.status}`);
    ok('…naming the scheme and its connections', csv.includes('WT'), csv.split('\n')[1] || '');

    /* ===================================================================== */
    section('16. Every change to the money carries a name');

    /* SCOPED TO THE WRITES THIS SUITE MADE THROUGH THE API, from `started`
       below. The demonstration seed writes a scheme, six accounts, six meters
       and twelve readings with SQL, which is the server acting on its own behalf
       and carries no officer's name by design — db/attributiontest.js is where
       the seeds are held to account. What this asserts is the thing that matters
       here: an officer who changes a tariff, raises a bill or escalates a debt
       leaves their name on it. */
    const unattributed = await rows(
      `SELECT entity_table, count(*)::int AS n FROM audit.audit_log
        WHERE entity_table LIKE 'water_%' AND changed_by IS NULL AND changed_at > $1 GROUP BY 1`, [started]);
    ok('No audited water write made through the API landed with nobody\'s name on it',
      unattributed.length === 0, unattributed.map((u) => `${u.entity_table}×${u.n}`).join(', '));
    ok('…and the tariff, the bill and the recovery step are all audited',
      n(await val(`SELECT count(DISTINCT entity_table) FROM audit.audit_log WHERE entity_table IN ('water_tariff','water_bill','water_recovery')`)) === 3,
      String(await val(`SELECT string_agg(DISTINCT entity_table, ', ') FROM audit.audit_log WHERE entity_table LIKE 'water_%'`)));

    /* ===================================================================== */
    section('17. A resident erasure reaches every water table that is about them');

    const erasure = await G(`/api/privacy/preview/${cust}`);
    ok('The erasure preview answers', erasure.status === 200, `HTTP ${erasure.status}`);
    const integrity = erasure.body?.planIntegrity || {};
    ok('No water table references a customer without being classified in the erasure plan',
      Array.isArray(integrity.unclassified) && integrity.unclassified.length === 0,
      JSON.stringify(integrity.unclassified || []).slice(0, 180));
    ok('…and no water table holds personal information without somebody having decided about it',
      Array.isArray(integrity.unregistered) && integrity.unregistered.length === 0,
      JSON.stringify(integrity.unregistered || []).slice(0, 180));
    /* THE PLAN'S OWN DECLARATION, read from the source.
       The preview lists an entry only where it has rows to change or is a
       statutory keep, which is right for an officer looking at one resident and
       wrong for this question: "has somebody decided what happens to every water
       table" must be answerable on a resident with no water alerts. The five
       entities and their reasons are read off erasure.plan.ts, which is where the
       decision lives. */
    const planSrc = require('fs').readFileSync(
      require('path').join(__dirname, '..', 'apps', 'api', 'src', 'privacy', 'erasure.plan.ts'), 'utf8');
    const missingFromPlan = ['property.water_account', 'property.water_bill', 'property.water_transaction',
      'property.water_recovery', 'property.water_alert'].filter((e) => !planSrc.includes(`'${e}'`));
    ok('The erasure plan names the water account, its bills, its ledger, its recovery and its alerts',
      missingFromPlan.length === 0, missingFromPlan.join(', '));
    const named = [...(erasure.body?.willErase || []), ...(erasure.body?.willKeep || [])].map((e) => e.entity);
    ok('…and the preview for this resident reaches the ones they have records in',
      named.includes('property.water_bill'), named.filter((t) => t.includes('water')).join(', ') || 'none');
    const census = (erasure.body?.personalDataRegister || []).filter((t) => t.entity.includes('water'));
    ok('…and every water table the census finds carries a reason, not a blank',
      census.length > 0 && census.every((t) => t.disposition !== 'UNCLASSIFIED' && (t.reason || '').length > 40),
      census.map((t) => `${t.entity}=${t.disposition}`).join(', '));

    /* ===================================================================== */
    section('18. Three separated duties, and a module that can be switched off');

    const viewTok = await mkUser('water_view', 'Water Read Only', ['water.view']);
    ok('A water read-only officer can be created and signed in', !!viewTok);
    ok('A water read-only officer can read the register', (await G('/api/water/accounts', viewTok)).status === 200);
    const blocked = [
      ['POST', '/api/water/bill-run', { periodFrom: d0, periodTo: d1 }, 'bill a period', 'water.bill'],
      ['POST', '/api/water/bill-run/preview', { periodFrom: d0, periodTo: d1 }, 'preview a billing run', 'water.bill'],
      ['POST', `/api/water/bills/${bill.id}/cancel`, { reason: 'x' }, 'cancel a bill', 'water.bill'],
      ['POST', '/api/water/transactions', { accountId: acctId, txnType: 'payment', amount: 1 }, 'take money', 'water.receipt'],
      ['POST', '/api/water/recovery', { accountId: acctId, stage: 'reminder' }, 'record a recovery step', 'water.recovery'],
    ];
    const leaked = [];
    for (const [m, p, b, what, perm] of blocked) {
      const r = await api(m, p, b, viewTok);
      if (r.status !== 403) leaked.push(`${what} → ${r.status} (needs ${perm})`);
    }
    ok(`A reader cannot ${blocked.map((b) => b[3]).join(', ')}`, leaked.length === 0, leaked.join(' | '));

    const anon = [['GET', '/api/water/accounts'], ['GET', '/api/water/dashboard'], ['POST', '/api/water/schemes'],
      ['POST', '/api/water/bill-run'], ['GET', '/api/water/swim.csv']];
    const answered = [];
    for (const [m, p] of anon) { const r = await api(m, p, m === 'GET' ? null : {}, null); if (r.status !== 401) answered.push(`${m} ${p} → ${r.status}`); }
    ok(`All ${anon.length} of these routes refuse an unauthenticated caller`, answered.length === 0, answered.join(' | '));

    /* Off means off, not hidden. */
    const overview = (await G('/api/config/modules')).body || {};
    const staffMap = {}; for (const m of (overview.staff || [])) staffMap[m.key] = m.switchedOn;
    const residentMap = {}; for (const m of (overview.resident || [])) residentMap[m.key] = m.switchedOn;
    ok('Water Billing is in the module catalogue a council can switch', 'water' in staffMap);
    await PATCH('/api/config/modules', { staff: { ...staffMap, water: false }, resident: residentMap });
    const offRead = await G('/api/water/accounts');
    const offWrite = await P('/api/water/schemes', { code: 'X', name: 'X' });
    ok('Switched off, the water routes answer 403 rather than merely disappearing from the menu',
      offRead.status === 403 && offWrite.status === 403, `${offRead.status} / ${offWrite.status}`);
    ok('…and the message names the module and says who can switch it back on',
      /Water Billing is switched off/i.test(offRead.body?.message || '') && /administrator/i.test(offRead.body?.message || ''),
      String(offRead.body?.message || '').slice(0, 110));
    await PATCH('/api/config/modules', { staff: { ...staffMap, water: true }, resident: residentMap });
    ok('…and switching it back on restores it', (await G('/api/water/accounts')).status === 200);

    /* ===================================================================== */
    section('19. The go-live checklist asks the two questions that stop a run');

    const ready = await G('/api/migration/readiness');
    const items = JSON.stringify(ready.body || {});
    ok('The checklist asks whether there is a water scheme at all', /modules.water_schemes/.test(items), `HTTP ${ready.status}`);
    ok('…and whether the current year\'s tariff is confirmed, before a quarter is waiting on it',
      /modules.water_tariffs/.test(items));
  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  } finally {
    try { officer.release(); } catch {}
    await db.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  WATER BILLING RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Water is billed from what the meter said, once, under a tariff somebody confirmed.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Water self-test could not run:', e.stack || e.message); process.exit(2); });
