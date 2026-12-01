/* =============================================================================
 * LGERP Building & Planning / Development Assessment self-test.
 *
 * Builds a throwaway database, then proves the assessment lifecycle end to end:
 *   • reference data (statuses, types, referral bodies, condition library);
 *   • lodge → accept, with the application number prefixed by the type;
 *   • the STATUTORY CLOCK counts net assessment days, and "request info" STOPS
 *     the clock while "info received" resumes it (paused days don't count);
 *   • public notification stamps the exhibition window;
 *   • referrals can be raised and responded to; conditions drawn from the
 *     library; public submissions recorded;
 *   • a determination (approve) stamps the consent + lapse dates, closes the
 *     clock and lands on the public register;
 *   • DA fees post to the GL when receipted (income reconciles);
 *   • determinations are gated by planning.determine;
 *   • the NSW Planning Portal ingest is config-gated and stores the PAN.
 *
 * Run it with Test.bat (recommended) or:  node planningtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_DB = 'lgerp_plantest';
const PORT = 4118;

/* -----------------------------------------------------------------------------
 * Encryption at rest for the NSW Planning Portal API key.
 *
 * The key that opens a sealed secret is deliberately NOT in the database — that
 * is the whole control — so it lives in a keyring file outside it. This suite
 * PINS that file to a temporary path of its own and hands the same path to the
 * API through LGERP_SECRET_KEY_FILE, for two reasons:
 *
 *   1. so the test process can open what the API sealed, which is the only way
 *      to prove the ciphertext really is the key and not merely forty bytes of
 *      something; and
 *   2. so this suite does not race any other suite over creating the shared
 *      default keyring. The file is created on first use if it is absent, and
 *      two processes deciding that at the same moment is how one of them ends up
 *      holding a key that is not the one in the file.
 * -------------------------------------------------------------------------- */
const KEYRING = path.join(os.tmpdir(), `lgerp-plantest-keyring-${process.pid}.json`);
/** A second keyring, holding a key this council never had. Used to prove the
 *  reader FAILS CLOSED rather than returning something it could not verify. */
const WRONG_KEYRING = path.join(os.tmpdir(), `lgerp-plantest-wrongkey-${process.pid}.json`);
/** Stands in for a council that was already running before the key was ever
 *  encrypted: their key is sitting in the column in clear text. */
const LEGACY_KEY = 'nswpp_live_legacy_9f2b7c41';
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
const near = (a, b, eps = 0.01) => Math.abs(n(a) - n(b)) <= eps;
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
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
  // The keyrings hold real key material. They are this suite's own, they live in
  // the temp directory, and they go with it.
  for (const f of [KEYRING, WRONG_KEYRING]) { try { fs.unlinkSync(f); } catch {} }
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Building & Planning self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  /* ---------------------------------------------------------------------------
   * Stage the UPGRADE case, before the API has ever run against this database.
   *
   * This has to happen here rather than inside a section, because the one-time
   * encryption sweep is memoised per council for the life of the API process:
   * whichever request first touches a protected secret converts everything and
   * stamps the marker, and nothing runs it again. A "what happens to an existing
   * plaintext key" test written half way down the suite would therefore be
   * testing a process that had already decided the answer.
   *
   * So the database is put into the exact state an upgrading council is in — a
   * plaintext Planning Portal key, and platform.secret_state.migrated_at already
   * stamped by the PREVIOUS build, which knew about five secrets and not this
   * one — and then migration 0196 is applied to it by hand. 0196 is the only
   * reason the sixth key ever gets converted on such a council: without it the
   * marker stays set, the sweep never runs again, and a strict reader would
   * report a perfectly good key as unreadable forever.
   * ------------------------------------------------------------------------- */
  let markerBefore = null, markerAfter = null;
  try {
    const pre = quietPool({ connectionString: testUrl.toString() });
    await pre.query(`UPDATE property.planning_portal_config SET api_key=$1 WHERE id=1`, [LEGACY_KEY]);
    await pre.query(`UPDATE platform.secret_state SET migrated_at=now(), key_id='previous-build' WHERE id=1`);
    markerBefore = (await pre.query(`SELECT migrated_at FROM platform.secret_state WHERE id=1`)).rows[0].migrated_at;
    await pre.query(fs.readFileSync(path.join(__dirname, 'migrations', '0196_planning_portal_key_encryption.sql'), 'utf8'));
    markerAfter = (await pre.query(`SELECT migrated_at FROM platform.secret_state WHERE id=1`)).rows[0].migrated_at;
    await pre.end();
  } catch (e) { console.error('Could not stage the encryption-upgrade case:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  // LGERP_SECRET_KEY_FILE pins the API to this suite's own keyring — see the
  // note beside KEYRING at the top of the file.
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);

  try {
    section('1. Reference data');
    const statuses = (await G('/api/planning/statuses')).body || [];
    const types = (await G('/api/planning/types')).body || [];
    const bodies = (await G('/api/planning/referral-bodies')).body || [];
    const lib = (await G('/api/planning/condition-library')).body || [];
    ok('Lifecycle statuses are seeded (incl. a stop-the-clock state)', statuses.length >= 10 && statuses.some((s) => s.stopsClock));
    ok('Application-type catalogue covers DA/CDC/subdivision/certificates', types.some((t) => t.code === 'DA') && types.some((t) => t.code === 'CDC') && types.some((t) => t.code === 'SC') && types.some((t) => t.code === 'OC'));
    ok('Referral bodies (internal + external concurrence) are available', bodies.length >= 5 && bodies.some((b) => b.isConcurrence));
    ok('A standard condition-of-consent library is available', lib.length >= 5);
    const daType = types.find((t) => t.code === 'DA');
    ok('The DA type carries a 40-day statutory period', n(daType?.statutoryDays) === 40);

    section('2. Lodge → accept');
    const prop = (await tdb.query(`SELECT id FROM property.property ORDER BY property_number LIMIT 1`)).rows[0]?.id;
    const cust = (await tdb.query(`SELECT id FROM property.customer LIMIT 1`)).rows[0]?.id;
    let r = await P('/api/planning/applications', {
      typeId: daType.id, propertyId: prop, applicantCustomerId: cust, ownerCustomerId: cust,
      applicantName: 'Test Applicant', ownerConsent: true,
      description: 'New two-storey dwelling', estimatedCost: 750000, numberOfDwellings: 1, numberOfStoreys: 2,
    });
    const appId = r.body?.id;
    ok('Lodge a development application', !!appId && /^DA-\d{4}\/\d{4}$/.test(r.body?.applicationNumber || ''), r.body?.applicationNumber);
    let app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('A lodged application starts in the "lodged" status', app?.statusCode === 'lodged');
    ok('The lodgement fee is seeded from the type default (if any) — fee list present', Array.isArray(app?.fees));
    ok('Lodgement writes an initial history row', (app?.history || []).length >= 1);
    ok('Accept moves the application under assessment', (await P(`/api/planning/applications/${appId}/accept`)).status < 300);
    app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('Accepted application records the acceptance date + assessment status', !!app?.acceptedDate && app?.statusCode === 'under_assessment');

    section('3. The statutory clock (backdated lodgement to exercise elapsed days)');
    // backdate lodgement 30 days so the clock has meaningful elapsed days
    await tdb.query(`UPDATE property.da_application SET lodged_date = current_date - 30 WHERE id=$1`, [appId]);
    app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('Net elapsed days reflect the backdated lodgement (~30)', near(app?.clockElapsed, 30, 1.5), `elapsed=${app?.clockElapsed}`);
    ok('Days remaining = statutory − elapsed (~10)', near(app?.clockRemaining, 10, 1.5), `remaining=${app?.clockRemaining}`);
    ok('The application is not yet overdue', app?.isOverdue === false);

    section('4. Stop the clock — request further information');
    ok('Request-info stops the clock', (await P(`/api/planning/applications/${appId}/request-info`, { note: 'Need a BASIX certificate' })).status < 300);
    app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('Status moves to awaiting information', app?.statusCode === 'awaiting_info' && app?.statusStopsClock === true);
    const elapsedAtStop = n(app?.clockElapsed);   // ~30 at the moment the clock stops
    // simulate 10 CALENDAR days passing WHILE paused: lodgement is now 40 days ago,
    // and the pause has been running for the last 10 of those. Net elapsed must
    // stay ~30 — the 10 paused days do not count.
    await tdb.query(`UPDATE property.da_application SET lodged_date = current_date - 40, clock_stopped_since = current_date - 10 WHERE id=$1`, [appId]);
    app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('While paused, elapsed days do NOT advance (10 calendar days pass, elapsed stays ~30)', near(app?.clockElapsed, elapsedAtStop, 1.5), `still ${app?.clockElapsed}`);
    ok('Information received resumes the clock', (await P(`/api/planning/applications/${appId}/info-received`)).status < 300);
    app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('The 10 paused days are accrued into stop-the-clock', near(app?.clockStoppedDays, 10, 1), `stopped=${app?.clockStoppedDays}`);
    ok('Elapsed days are still ~30 net of the pause (not 40)', near(app?.clockElapsed, 30, 1.5), `elapsed=${app?.clockElapsed}`);
    ok('Back under assessment', app?.statusCode === 'under_assessment');

    section('5. Notification, referrals, conditions & submissions');
    ok('Place on public notification', (await P(`/api/planning/applications/${appId}/notify`, { days: 14 })).status < 300);
    app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('Notification window is stamped', !!app?.notificationStart && !!app?.notificationEnd && app?.statusCode === 'on_notification');
    const healthBody = bodies.find((b) => b.code === 'HEALTH');
    r = await P(`/api/planning/applications/${appId}/referrals`, { referralBodyId: healthBody.id });
    const refId = r.body?.id;
    ok('Raise an internal referral', !!refId);
    ok('Respond to the referral', (await P(`/api/planning/referrals/${refId}/respond`, { response: 'no_objection', comments: 'No health concerns' })).status < 300);
    r = await P(`/api/planning/applications/${appId}/conditions`, { libraryId: lib[0].id });
    ok('Add a condition from the library', !!r.body?.id);
    r = await P(`/api/planning/applications/${appId}/submissions`, { submitterName: 'A. Neighbour', kind: 'objection', summary: 'Overshadowing' });
    ok('Record a public submission', !!r.body?.id);
    app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('Detail view aggregates referrals, conditions and submissions', (app.referrals||[]).length >= 1 && (app.conditions||[]).length >= 1 && (app.submissions||[]).length >= 1);
    ok('The referral response is recorded as no_objection', app.referrals.find((x) => x.id === refId)?.response === 'no_objection');

    section('6. DA fees post to the GL when receipted');
    r = await P(`/api/planning/applications/${appId}/fees`, { description: 'DA lodgement fee', amount: 4120 });
    const feeId = r.body?.id;
    ok('Add a DA fee', !!feeId);
    const tbBefore = (await G('/api/finance/trial-balance')).body;
    const payRes = await P(`/api/planning/fees/${feeId}/pay`, {});
    ok('Receipt (mark paid) the DA fee', payRes.status < 300);
    const income = Number((await tdb.query(`SELECT COALESCE(sum(e.credit-e.debit),0) v FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE a.code='4400'`)).rows[0].v);
    ok('The fee income is posted to User Charges & Fees (4400)', income >= 4120 - 0.01, `income credit=${income}`);
    ok('The GL still balances after the planning receipt', (await G('/api/finance/trial-balance')).body?.balanced === true && tbBefore?.balanced === true);
    const paidFee = (await G(`/api/planning/applications/${appId}`)).body.fees.find((f) => f.id === feeId);
    ok('The fee shows as paid', paidFee?.isPaid === true);
    ok('The DA fee receipt appears in the unified Payments register (module linkage)', paidFee?.paymentReceipt && paidFee?.paymentTransactionId);
    const payReg = (await G(`/api/payments/transactions?q=${encodeURIComponent(paidFee.paymentReceipt)}`)).body || [];
    ok('The planning receipt is a real payment-register transaction for this application', payReg.some((t) => t.councilReceipt === paidFee.paymentReceipt && near(t.amount, 4120)));

    section('6c. A card, and giving it back — planning had neither');
    /* Until now the ONLY way to receipt a planning fee was `markFeePaid` above:
       an officer, at the counter, with no card and no way to give one back. That
       was survivable while an officer was the only person who could see an
       application. It stops being survivable the moment an applicant can watch
       their own application in the app and read "$1,240 outstanding" — a figure
       they can see and cannot pay is a bill and a telephone number. */
    const cardApp = (await P('/api/planning/applications', {
      typeId: daType.id, propertyId: prop, applicantCustomerId: cust, applicantName: 'Card Applicant', ownerConsent: true,
      description: 'Carport, paid by card', estimatedCost: 30000,
    })).body;
    ok('A second application to take a card against', !!cardApp?.id, cardApp?.applicationNumber);
    await P(`/api/planning/applications/${cardApp.id}/fees`, { description: 'DA lodgement fee', amount: 1240 });
    await P(`/api/planning/applications/${cardApp.id}/fees`, { description: 'Advertising fee', amount: 310 });

    let fin = (await G(`/api/planning/applications/${cardApp.id}/finance`)).body;
    ok('Finance reads what is owing across every unpaid fee on the application',
      near(fin?.outstanding, 1550), `outstanding=${fin?.outstanding}`);
    ok('…and says a card can be taken, with the surcharge the one council setting decides',
      fin?.canPay === true && near(fin?.totalToCharge, 1550 + Number(fin?.surcharge || 0)),
      `canPay=${fin?.canPay} surcharge=${fin?.surcharge} total=${fin?.totalToCharge}`);
    ok('…and nothing can be refunded on an application nobody has paid for', fin?.canRefund === false);

    const declined = await P(`/api/planning/applications/${cardApp.id}/pay`,
      { cardNumber: '4000000000000008', cvn: '123', expiryMonth: '12', expiryYear: '34', cardHolder: 'Card Applicant' });
    ok('A declined card is refused rather than quietly doing nothing', declined.status >= 400, `status=${declined.status}`);
    const declinedRows = (await tdb.query(
      `SELECT status, amount FROM property.payment_transaction
        WHERE module_code='planning' AND source_record_id=$1 AND status='declined'`, [cardApp.id])).rows;
    ok('…and the attempt is recorded, because "my card was refused" is a thing a resident rings about',
      declinedRows.length === 1 && near(declinedRows[0].amount, 1550));
    ok('…and nothing was posted to the ledger for it: no money moved',
      (await G('/api/finance/trial-balance')).body?.balanced === true
      && near((await G(`/api/planning/applications/${cardApp.id}/finance`)).body?.outstanding, 1550));

    const paid = await P(`/api/planning/applications/${cardApp.id}/pay`,
      { cardNumber: '4111111111111111', cvn: '123', expiryMonth: '12', expiryYear: '34', cardHolder: 'Card Applicant' });
    ok('A card pays every outstanding fee on the application in one receipt',
      paid.status < 300 && paid.body?.feesPaid === 2 && near(paid.body?.amount, 1550),
      `status=${paid.status} fees=${paid.body?.feesPaid} amount=${paid.body?.amount}`);
    ok('…and only the card type and the last four digits are kept',
      !!paid.body?.cardLast4 && paid.body.cardLast4.length === 4
      && !JSON.stringify(paid.body).includes('4111111111111111'));
    fin = (await G(`/api/planning/applications/${cardApp.id}/finance`)).body;
    ok('…so the application owes nothing afterwards', near(fin?.outstanding, 0) && fin?.canPay === false);
    ok('…and the ledger still balances', (await G('/api/finance/trial-balance')).body?.balanced === true);

    /* PART THEN THE REST. This is the shape that produced a real defect on the
       permits path — $20 of a $120 fee and then the remaining $100 returned
       every cent while the fee still showed as paid, because neither call looked
       like the whole payment on its own. Asserted here from the start. */
    const part = await P(`/api/planning/applications/${cardApp.id}/refund`, { amount: 50, reason: 'Pro rata' });
    ok('Part of a payment can be given back', part.status < 300 && near(part.body?.refunded, 50), `status=${part.status}`);
    ok('…and a PART refund leaves the fee receipted, because a planning fee is paid in full',
      part.body?.whole === false && near(part.body?.finance?.outstanding, 0));
    const rest = await P(`/api/planning/applications/${cardApp.id}/refund`, { amount: 1500, reason: 'The rest' });
    ok('…and the rest of it can be given back too', rest.status < 300 && near(rest.body?.refunded, 1500));
    ok('…and NOW the fees are outstanding again, so the application can be paid a second time',
      rest.body?.whole === true && near(rest.body?.finance?.outstanding, 1550),
      `whole=${rest.body?.whole} outstanding=${rest.body?.finance?.outstanding}`);
    ok('…and a third refund is refused rather than inventing money',
      (await P(`/api/planning/applications/${cardApp.id}/refund`, { amount: 10 })).status >= 400);
    ok('The ledger balances after the refunds', (await G('/api/finance/trial-balance')).body?.balanced === true);

    section('6b. Parties, properties, inspections & checklist (linked records)');
    // parties were seeded from the applicant/owner at lodgement
    ok('Lodgement seeds the party list from the applicant/owner', (app.parties || []).length >= 1 && app.parties.some((p) => p.role === 'applicant'));
    r = await P(`/api/planning/applications/${appId}/parties`, { role: 'builder', name: 'Test Builder Pty Ltd', licenceNumber: 'BL-9001', notifyPreference: 'email' });
    const partyId = r.body?.id;
    ok('Add a builder party with a licence number', !!partyId);
    ok('Update the party', (await P(`/api/planning/parties/${partyId}`, { phone: '0267 000 000' })).status < 300);
    // additional (neighbour) property
    const prop2 = (await tdb.query(`SELECT id FROM property.property WHERE id<>$1 ORDER BY property_number LIMIT 1`, [prop])).rows[0]?.id;
    ok('Add a neighbouring parcel to the application', (await P(`/api/planning/applications/${appId}/properties`, { propertyId: prop2, role: 'neighbour' })).status < 300);
    app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('The neighbour parcel is recorded with its role', (app.properties || []).some((p) => p.role === 'neighbour'));
    ok('The party list now includes the builder', (app.parties || []).some((p) => p.id === partyId));
    // inspection
    r = await P(`/api/planning/applications/${appId}/inspections`, { inspectionType: 'site', scheduledDate: '2026-08-01', notes: 'Initial site check' });
    const inspId = r.body?.id;
    ok('Book an inspection', !!inspId);
    ok('Record the inspection outcome', (await P(`/api/planning/inspections/${inspId}/record`, { outcome: 'pass', notes: 'Satisfactory' })).status < 300);
    app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('The inspection outcome is recorded', (app.inspections || []).find((i) => i.id === inspId)?.outcome === 'pass');
    // checklist gating
    ok('The application has a materialised lodgement checklist', (app.checklist || []).length >= 3);
    const unsat = (app.checklist || []).filter((i) => i.isRequired && !i.isSatisfied);
    ok('The DA has outstanding required checklist items', unsat.length >= 1);
    ok('Determination is BLOCKED while required checklist items are outstanding', (await P(`/api/planning/applications/${appId}/determine`, { determination: 'approved' })).status >= 400);
    for (const item of unsat) { const rr = await P(`/api/planning/checklist-items/${item.id}`, { satisfied: true }); if (rr.status >= 300) console.log('    satisfy failed', item.label, rr.status, rr.text); }
    app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('Once all required items are satisfied, the checklist is complete', app.checklistComplete === true, `still_unsat=${JSON.stringify((app.checklist || []).filter((i) => i.isRequired && !i.isSatisfied).map((i) => i.label))}`);

    section('6d. The linked records come off again, and the register counts itself');
    /* THE ROUTE RATCHET'S PLANNING CLUSTER, taken on in one go. Ten routes in
       this module were named by no suite at all, seven of them WRITES — and a
       write nothing names is a write nobody has ever watched behave. Every
       removal below is driven against a record created FOR the removal, so
       nothing later in this suite is pulled out from under itself. */
    const tmpParty = (await P(`/api/planning/applications/${appId}/parties`,
      { role: 'other', name: 'Added in error' })).body;
    ok('A party added in error can be taken off', !!tmpParty?.id
      && (await P(`/api/planning/parties/${tmpParty.id}/remove`, {})).status < 300);
    ok('…and it is gone from the file rather than merely hidden',
      !((await G(`/api/planning/applications/${appId}`)).body.parties || []).some((x) => x.id === tmpParty.id));

    const prop3 = (await tdb.query(`SELECT id FROM property.property WHERE id<>$1 ORDER BY property_number DESC LIMIT 1`, [prop])).rows[0]?.id;
    await P(`/api/planning/applications/${appId}/properties`, { propertyId: prop3, role: 'neighbour' });
    const linkRow = ((await G(`/api/planning/applications/${appId}`)).body.properties || []).find((x) => x.propertyId === prop3);
    ok('A parcel linked to the application can be unlinked', !!linkRow?.id
      && (await P(`/api/planning/application-properties/${linkRow.id}/remove`, {})).status < 300);
    ok('…and the parcel itself still exists: unlinking is not deleting somebody’s property',
      (await tdb.query(`SELECT count(*)::int n FROM property.property WHERE id=$1`, [prop3])).rows[0].n === 1);

    const tmpInsp = (await P(`/api/planning/applications/${appId}/inspections`,
      { inspectionType: 'site', scheduledDate: '2026-09-09' })).body;
    ok('An inspection booked by mistake can be removed', !!tmpInsp?.id
      && (await P(`/api/planning/inspections/${tmpInsp.id}/remove`, {})).status < 300);

    const tmpCond = (await P(`/api/planning/applications/${appId}/conditions`,
      { title: 'Typed twice', text: 'Duplicate of the condition above.' })).body;
    ok('A condition can be taken off while the application is still being assessed', !!tmpCond?.id
      && (await P(`/api/planning/conditions/${tmpCond.id}/remove`, {})).status < 300);
    ok('…and the conditions that belong there are untouched',
      ((await G(`/api/planning/applications/${appId}`)).body.conditions || []).length >= 1);

    const tmpChk = await P(`/api/planning/applications/${appId}/checklist`,
      { label: 'Bush fire assessment report', isRequired: false });
    ok('An officer can add a checklist item this application needs and the template did not have',
      tmpChk.status < 300
      && ((await G(`/api/planning/applications/${appId}`)).body.checklist || []).some((i) => /Bush fire assessment/.test(String(i.label))));

    const officer = (await tdb.query(
      `SELECT id, display_name FROM platform.app_user WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    const assigned = await P(`/api/planning/applications/${appId}/assign`, { officerId: officer.id });
    ok('An application can be assigned to an assessing officer', assigned.status < 300, `HTTP ${assigned.status}`);
    ok('…and the register says who has it',
      (await G(`/api/planning/applications/${appId}`)).body?.assessingOfficerId === officer.id);

    /* THE TWO READS NOTHING NAMED EITHER. A count endpoint that disagrees with
       the list it counts is the defect this shape exists to prevent, so it is
       asserted against the list rather than against a number. */
    const byProp = (await G(`/api/planning/by-property/${prop}`)).body || [];
    ok('Every application against a property can be listed from the property',
      Array.isArray(byProp) && byProp.some((x) => x.id === appId), `${byProp.length} on this parcel`);
    const scaleList = (await G('/api/planning/fee-scales')).body || [];
    ok('One fee scale can be opened on its own, with the bands that make it up',
      scaleList.length >= 1 && (await G(`/api/planning/fee-scales/${scaleList[0].id}`)).status < 300
      && Array.isArray((await G(`/api/planning/fee-scales/${scaleList[0].id}`)).body?.bands));

    section('7. Determination — approve, with consent + lapse dates');
    r = await P(`/api/planning/applications/${appId}/determine`, { determination: 'approved', conditionLibraryIds: [lib[1].id] });
    ok('Approve the application', r.status < 300 && r.body?.determination === 'approved', `clockDay=${r.body?.clockDay}`);
    ok('A consent date and a 5-year lapse date are stamped', !!r.body?.consentDate && !!r.body?.lapseDate);
    app = (await G(`/api/planning/applications/${appId}`)).body;
    ok('The application is now final (approved)', app?.determination === 'approved' && app?.isFinal === true);
    ok('The determination-time condition was added', (app.conditions || []).length >= 2);
    ok('A determined application cannot change status', (await P(`/api/planning/applications/${appId}/status`, { status: 'under_assessment' })).status >= 400);
    ok('A determined application cannot be determined again', (await P(`/api/planning/applications/${appId}/determine`, { determination: 'refused', refusalReason: 'x' })).status >= 400);

    section('7b. Child certificates, appeals & breaches');
    // create a Construction Certificate from the approved DA
    const ccType = types.find((t) => t.code === 'CC');
    r = await P(`/api/planning/applications/${appId}/certificate`, { typeId: ccType.id });
    const certId = r.body?.id;
    ok('Create a Construction Certificate from the approved DA', !!certId && /^CC-\d{4}\/\d{4}$/.test(r.body?.applicationNumber || ''), r.body?.applicationNumber);
    const cert = (await G(`/api/planning/applications/${certId}`)).body;
    ok('The certificate copies the property and parties from the parent', cert?.propertyId === app.propertyId && (cert.parties || []).length >= 1);
    const related = (await G(`/api/planning/applications/${appId}/related`)).body || [];
    ok('The DA and its certificate are linked as related applications', related.some((x) => x.id === certId) && related.some((x) => x.id === appId));
    // appeal against the determination
    r = await P(`/api/planning/applications/${appId}/appeals`, { appealType: 'court', courtReference: 'LEC 2026/123', grounds: 'Merit review of conditions' });
    const appealId = r.body?.id;
    ok('Lodge an appeal against the determination', !!appealId);
    ok('Record the appeal outcome', (await P(`/api/planning/appeals/${appealId}`, { outcome: 'dismissed' })).status < 300);
    ok('The appeal outcome is stored with a date', !!(await G(`/api/planning/applications/${appId}`)).body.appeals.find((a) => a.id === appealId)?.outcomeDate);
    // breach of a consent condition
    const cond = (await G(`/api/planning/applications/${appId}`)).body.conditions[0];
    r = await P(`/api/planning/applications/${appId}/breaches`, { description: 'Works outside approved hours', breachType: 'condition', conditionId: cond?.id });
    const breachId = r.body?.id;
    ok('Record a breach of consent', !!breachId);
    ok('Resolve the breach', (await P(`/api/planning/breaches/${breachId}`, { rectifiedDate: '2026-08-10', outcome: 'Rectified', isResolved: true })).status < 300);
    ok('The breach is marked resolved', (await G(`/api/planning/applications/${appId}`)).body.breaches.find((b) => b.id === breachId)?.isResolved === true);

    section('8. Public register & statistics');
    const reg = (await G('/api/planning/register')).body || [];
    ok('The approved application appears on the public register', reg.some((x) => x.id === appId && x.determination === 'approved'));
    /* THE COUNT BESIDE THE LIST, asserted against the list rather than against a
       number somebody remembered. A count endpoint that disagrees with the list
       it counts is the whole reason a count endpoint is a risk: the register is
       capped at 500 rows and the count is what tells an officer there are more,
       so the two drifting apart is a register that lies about its own size.
       Driven HERE rather than before the determination, where both were zero and
       the comparison would have passed by meaning nothing. */
    const regCount = (await G('/api/planning/register/count')).body;
    ok('…and the register counts itself, with the count agreeing with the list it counts',
      reg.length >= 1 && Number(regCount?.total) === reg.length,
      `count=${JSON.stringify(regCount)} list=${reg.length}`);
    const stats = (await G('/api/planning/statistics')).body || {};
    ok('Statistics report an approval rate and mean assessment days', 'approvalRate' in stats && 'meanAssessmentDays' in stats);
    const dash = (await G('/api/planning/dashboard')).body || {};
    ok('The dashboard exposes a clock watchlist and KPIs', Array.isArray(dash.watchlist) && 'overdue' in dash && 'openApplications' in dash);

    section('9. Refuse & withdraw paths');
    // a fresh application to refuse
    r = await P('/api/planning/applications', { typeId: daType.id, propertyId: prop, applicantName: 'Refuse Me', ownerConsent: true, description: 'Overheight fence', estimatedCost: 5000 });
    const refuseId = r.body?.id;
    ok('Refusal requires a reason', (await P(`/api/planning/applications/${refuseId}/determine`, { determination: 'refused' })).status >= 400);
    ok('Refuse with a reason succeeds', (await P(`/api/planning/applications/${refuseId}/determine`, { determination: 'refused', refusalReason: 'Does not comply with the DCP' })).status < 300);
    ok('The refused application records the reason', (await G(`/api/planning/applications/${refuseId}`)).body?.refusalReason?.length > 0);
    r = await P('/api/planning/applications', { typeId: daType.id, propertyId: prop, applicantName: 'Withdraw Me', ownerConsent: true, description: 'Shed', estimatedCost: 8000 });
    const wId = r.body?.id;
    ok('Withdraw an open application', (await P(`/api/planning/applications/${wId}/withdraw`, {})).status < 300);
    ok('The withdrawn application is closed', (await G(`/api/planning/applications/${wId}`)).body?.determination === 'withdrawn');

    section('10. Determinations are gated by planning.determine');
    const roleId = (await P('/api/roles', { name: 'Planning Assessor', permissions: ['planning.view', 'planning.edit'] })).body?.id;
    // See the note in srtest: a fixture that signs straight in opts out of the
    // forced first-password change, which is tested where it belongs.
    await P('/api/users', { username: 'assessor2', password: 'assess234', displayName: 'Planning Assessor', roleId, mustChangePassword: false });
    const tok2 = (await api('POST', '/api/auth/login', { username: 'assessor2', password: 'assess234' })).body?.token;
    r = await P('/api/planning/applications', { typeId: daType.id, propertyId: prop, applicantName: 'Gate Test', ownerConsent: true, description: 'Carport', estimatedCost: 12000 });
    const gateId = r.body?.id;
    const assessorLodge = await api('POST', '/api/planning/applications', { typeId: daType.id, propertyId: prop, applicantName: 'Assessor Lodge', ownerConsent: true, description: 'Deck', estimatedCost: 9000 }, tok2);
    ok('An assessor (planning.edit) CAN lodge an application', assessorLodge.status < 300);
    const assessorDetermine = await api('POST', `/api/planning/applications/${gateId}/determine`, { determination: 'approved' }, tok2);
    ok('An assessor WITHOUT planning.determine is refused the determination', assessorDetermine.status === 403);
    // clear the gate app's required checklist so the determination isn't blocked on it
    const gateApp = (await G(`/api/planning/applications/${gateId}`)).body;
    for (const item of (gateApp.checklist || []).filter((i) => i.isRequired && !i.isSatisfied)) { await P(`/api/planning/checklist-items/${item.id}`, { satisfied: true }); }
    ok('An administrator CAN determine', (await P(`/api/planning/applications/${gateId}/determine`, { determination: 'approved' })).status < 300);

    section('11. NSW Planning Portal ingest is config-gated');
    ok('Portal ingest is refused while the integration is disabled', (await P('/api/planning/portal/ingest', { portalReference: 'PAN-999001', address: '' })).status >= 400);
    ok('Enable the portal integration', (await P('/api/planning/portal/config', { enabled: true, councilRef: 'DEMO-COUNCIL' })).status < 300);
    /* `ownerConsent: true` is now part of this fixture, and it has to be. The
       seeded DA type requires the owner's consent, and portalIngest no longer
       reads a missing field as a yes (see 11b) — so a payload silent about it is
       refused on that type, which is the guard working. A portal payload that
       carries the consent is what a conforming Portal sends. */
    r = await P('/api/planning/portal/ingest', { portalReference: 'PAN-999001', typeCode: 'DA', applicantName: 'Portal Applicant', description: 'Portal-lodged dwelling', estimatedCost: 400000, propertyId: prop, ownerConsent: true });
    ok('A portal payload creates a source=portal application storing the PAN', r.status < 300 && r.body?.created === true, r.body?.applicationNumber);
    const ingestedId = r.body?.id;
    app = (await G(`/api/planning/applications/${ingestedId}`)).body;
    ok('The ingested application carries the PAN and portal source', app?.portalReference === 'PAN-999001' && app?.source === 'portal');
    const reingest = await P('/api/planning/portal/ingest', { portalReference: 'PAN-999001', description: 'Updated description' });
    ok('Re-sending the same PAN updates rather than duplicating', reingest.body?.updated === true && reingest.body?.id === ingestedId);
    const panCount = Number((await tdb.query(`SELECT count(*) c FROM property.da_application WHERE portal_reference='PAN-999001'`)).rows[0].c);
    ok('Only one application exists for the PAN', panCount === 1);

    /* -------------------------------------------------------------------------
     * 11b. A Portal payload that says nothing about the owner's consent does not
     * get to claim it.
     *
     * `ownerConsent` was read as `payload.ownerConsent !== false`, so ABSENCE was
     * read as YES. The NSW Planning Portal is a third-party system this council
     * does not control, and a payload from a version of it that does not carry
     * the field arrived recorded as HOLDING the landowner's consent. Two things
     * follow, and the second is the one that matters.
     *
     * The register asserted the box was ticked when nobody had ticked it. And
     * the guard in `lodge` refuses only on an explicit false, so a type that
     * REQUIRES the owner's consent accepted an application without it — the
     * guard could not fire, because the value reaching it had already been
     * turned into a yes.
     *
     * Owner's consent is a statutory prerequisite under the EP&A Regulation, and
     * a consent granted on an application that never had it is challengeable.
     * The council's own record must not be the thing that misleads them about
     * whether they have it. It now reads `=== true`, which is what the column's
     * DEFAULT false and the counter lodgement at the same line already said. */
    // On a type that does NOT require consent, so what is measured here is what
    // gets RECORDED rather than whether the lodgement is allowed. (The seeded
    // Occupation Certificate is the one type of the seven that does not require
    // it; every other type is covered by the refusal further down.)
    const noConsent = await P('/api/planning/portal/ingest', {
      portalReference: 'PAN-999002', typeCode: 'OC', applicantName: 'Silent Portal', description: 'Portal payload with no consent field', propertyId: prop,
    });
    ok('A portal payload with no ownerConsent field is ingested', noConsent.status < 300 && noConsent.body?.created === true, `status ${noConsent.status}`);
    ok('…and the application records the owner’s consent as NOT held, because a field nobody sent is not a landowner’s signature',
      (await G(`/api/planning/applications/${noConsent.body.id}`)).body?.ownerConsent === false,
      String((await G(`/api/planning/applications/${noConsent.body.id}`)).body?.ownerConsent));
    ok('…and that is what is on the row the register is built from, not only in the read model',
      (await tdb.query(`SELECT owner_consent FROM property.da_application WHERE portal_reference='PAN-999002'`)).rows[0]?.owner_consent === false);

    // The other half: a payload that DOES carry consent is believed, or the check
    // above would pass on a field that had simply stopped being read.
    const withConsent = await P('/api/planning/portal/ingest', {
      portalReference: 'PAN-999003', typeCode: 'OC', applicantName: 'Consenting Portal', description: 'Portal payload stating consent', propertyId: prop, ownerConsent: true,
    });
    ok('A portal payload that DOES carry the owner’s consent is recorded as holding it',
      withConsent.status < 300 && (await G(`/api/planning/applications/${withConsent.body.id}`)).body?.ownerConsent === true,
      `status ${withConsent.status}`);

    // …and the guard that could not fire now fires, on a type that requires it.
    const consentType = await P('/api/planning/types', {
      code: 'PCONSENT', prefix: 'PC', name: 'Portal type requiring owner consent', category: 'development',
      statutoryDays: 40, requiresOwnerConsent: true, defaultFee: 0, isActive: true, sortOrder: 90,
    });
    ok('A type that requires the owner’s consent is configured and reachable through the portal by its code', consentType.status < 300 && !!consentType.body?.id, `status ${consentType.status}`);
    const refused = await P('/api/planning/portal/ingest', {
      portalReference: 'PAN-999004', typeCode: 'PCONSENT', applicantName: 'Silent Portal', description: 'No consent, on a type that needs it', propertyId: prop,
    });
    ok('…and a Portal payload silent about consent is REFUSED on that type, rather than lodged with the box ticked for it',
      refused.status === 400 && /owner's consent/i.test(refused.body?.message || ''), `status ${refused.status} ${refused.body?.message}`);
    ok('…and nothing was created for that PAN',
      Number((await tdb.query(`SELECT count(*) c FROM property.da_application WHERE portal_reference='PAN-999004'`)).rows[0].c) === 0);
    const allowed = await P('/api/planning/portal/ingest', {
      portalReference: 'PAN-999005', typeCode: 'PCONSENT', applicantName: 'Consenting Portal', description: 'Consent stated, on a type that needs it', propertyId: prop, ownerConsent: true,
    });
    ok('…while the same payload WITH consent lodges, so the refusal is the guard and not the type being unusable',
      allowed.status < 300 && allowed.body?.created === true, `status ${allowed.status} ${allowed.body?.message || ''}`);

    /* =========================================================================
     * 11a. The Planning Portal API key is encrypted at rest.
     *
     * It was the SIXTH secret in this database still held in clear text, after
     * migration 0195 sealed the other five. It belongs in the same set for the
     * same reason: Backup.bat writes an unencrypted pg_dump into .\backups
     * fourteen times over, so "somebody with a database dump" is in practice
     * "somebody who can read a folder" — and this particular credential can
     * lodge and amend development applications in the council's name.
     *
     * Five things are proved, and each of them is a different way the feature
     * could be present and still worthless:
     *   • what lands in the column is an envelope, not the key;
     *   • the envelope really is the key — decrypted here, with the same keyring
     *     the API used, rather than merely "not equal to the plaintext";
     *   • the key never reaches the browser, on any field of the response;
     *   • an existing council's plaintext is converted, not stranded;
     *   • and a value this server cannot verify FAILS CLOSED, both when it was
     *     sealed under another key and when it was sealed for another row.
     * ====================================================================== */
    section('11a. The NSW Planning Portal key is sealed at rest');
    // Constructed against KEYRING explicitly rather than using the module's
    // process-wide `vault`: that one resolves LGERP_SECRET_KEY_FILE from THIS
    // process's environment, which does not have it — only the API child does —
    // and would quietly read the shared default keyring instead. Two vaults
    // holding different keys is exactly the failure this suite is here to
    // detect, so it must not be the thing the suite itself is built on.
    const { SecretVault } = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'identity', 'secret-vault.js'));
    const testVault = new SecretVault(KEYRING);
    const keyRef = { council: 'DEMO', table: 'property.planning_portal_config', column: 'api_key', rowKey: '1' };
    const storedKey = async () => (await tdb.query(`SELECT api_key FROM property.planning_portal_config WHERE id=1`)).rows[0].api_key;

    // --- The upgrade path -------------------------------------------------
    ok('Migration 0196 re-opens the one-time sweep for a council already converted under the previous build',
      !!markerBefore && markerAfter === null);
    // The API has been running for the whole suite and section 11 above read the
    // portal config, so the sweep has certainly run by now.
    const converted = await storedKey();
    ok('The plaintext key an upgrading council was holding is now an lgs1 envelope',
      typeof converted === 'string' && converted.startsWith('lgs1.') && converted.split('.').length === 5,
      String(converted).slice(0, 22) + '…');
    ok('…and it still decrypts to exactly the key that council had',
      testVault.open(converted, keyRef) === LEGACY_KEY);
    ok('The marker is stamped again once the sweep has run, so it does not re-run every request',
      !!(await tdb.query(`SELECT migrated_at FROM platform.secret_state WHERE id=1`)).rows[0].migrated_at);

    // --- Saving a new key --------------------------------------------------
    const NEW_KEY = 'nswpp_live_rotated_4c81ad3e';
    ok('Save a new Planning Portal key', (await P('/api/planning/portal/config', { enabled: true, apiBase: 'https://api.planningportal.nsw.gov.au', councilRef: 'DEMO-COUNCIL', apiKey: NEW_KEY })).status < 300);
    const sealed = await storedKey();
    ok('The column holds an envelope, and the key appears nowhere in it',
      typeof sealed === 'string' && sealed.startsWith('lgs1.') && !sealed.includes(NEW_KEY));
    ok('The envelope decrypts, through the same keyring the API used, to the key that was saved',
      testVault.open(sealed, keyRef) === NEW_KEY);

    // --- It never reaches the browser -------------------------------------
    // Checked over the SERIALISED response rather than field by field, because
    // the defect being guarded against is a field nobody thought about — the
    // shape this endpoint would take the next time a column is added to the
    // table and somebody reaches for SELECT *.
    const cfgRes = await G('/api/planning/portal/config');
    ok('The settings endpoint reports that a key is stored…', cfgRes.body?.hasApiKey === true);
    ok('…says it can be read…', cfgRes.body?.keyUnreadable === false);
    ok('…and returns neither the key nor its ciphertext, on any field',
      !cfgRes.text.includes(NEW_KEY) && !cfgRes.text.includes('lgs1.') && !cfgRes.text.includes(LEGACY_KEY));

    // --- Blank means keep, and removing one is deliberate -------------------
    ok('Saving other settings with an empty key box keeps the stored key',
      (await P('/api/planning/portal/config', { councilRef: 'DEMO-COUNCIL-2', apiKey: '' })).status < 300
      && (await storedKey()) === sealed);

    // --- Fails closed ------------------------------------------------------
    // A key sealed with a keyring this server does not have. The tag cannot
    // verify, and the ONLY safe answer is "unreadable" — never a best-effort
    // plaintext, which for an outbound credential would mean authenticating to
    // the NSW Planning Portal with forty bytes of noise, once per call.
    const wrongVault = new SecretVault(WRONG_KEYRING);
    await tdb.query(`UPDATE property.planning_portal_config SET api_key=$1 WHERE id=1`, [wrongVault.seal(NEW_KEY, keyRef)]);
    let bad = (await G('/api/planning/portal/config')).body;
    ok('A key sealed with a keyring this server does not have is reported unreadable, not guessed at',
      bad?.hasApiKey === true && bad?.keyUnreadable === true);

    // The AAD row binding. Sealed with the RIGHT key but naming another council,
    // which is what a ciphertext copied between rows or tenants looks like.
    await tdb.query(`UPDATE property.planning_portal_config SET api_key=$1 WHERE id=1`,
      [testVault.seal(NEW_KEY, { ...keyRef, council: 'OTHER' })]);
    bad = (await G('/api/planning/portal/config')).body;
    ok('A key sealed for a different council is refused even though the key is right (the AAD binds it to its row)',
      bad?.hasApiKey === true && bad?.keyUnreadable === true);

    // And a value written straight into the column behind the application's
    // back. After the sweep the reader is strict on purpose: treating plaintext
    // as usable would mean one stray UPDATE could quietly return a council to
    // clear text forever with nothing to notice.
    await tdb.query(`UPDATE property.planning_portal_config SET api_key='sk-typed-straight-into-the-database' WHERE id=1`);
    bad = (await G('/api/planning/portal/config')).body;
    ok('A plaintext value written directly to the column is an error, not a silent fallback',
      bad?.hasApiKey === true && bad?.keyUnreadable === true);

    // --- Clearing it -------------------------------------------------------
    const cleared = await P('/api/planning/portal/config/clear-key', {});
    ok('The key can be deliberately removed', cleared.status < 300 && cleared.body?.hasApiKey === false && (await storedKey()) === null);
    ok('Removing the key leaves the rest of the portal settings alone',
      cleared.body?.enabled === true && cleared.body?.councilRef === 'DEMO-COUNCIL-2');

    section('12. Type catalogue is configurable');
    r = await P('/api/planning/types', { code: 'TREE', prefix: 'TA', name: 'Tree Removal Application', category: 'approval', statutoryDays: 30 });
    ok('Create a new application type', !!r.body?.id);
    r = await P('/api/planning/types', { id: r.body.id, code: 'TREE', prefix: 'TA', name: 'Tree Removal Application', category: 'approval', statutoryDays: 21, notificationRequired: false, requiresOwnerConsent: true, defaultFee: 0, isActive: true, sortOrder: 80 });
    ok('Edit an application type (statutory days → 21)', r.status < 300);
    ok('The edited type reflects the new statutory period', (await G('/api/planning/types')).body.find((t) => t.code === 'TREE')?.statutoryDays === 21);

    section('13. Statutory fee-scale calculation + saved quotes');
    const scales = (await G('/api/planning/fee-scales')).body || [];
    ok('The NSW development fee scale is seeded', scales.some((s) => s.code === 'DA-STD' && Number(s.bandCount) >= 5));
    // $685,000 development: band 500k–1m → base 1745 + 1.64 × ceil(185000/1000=185) = 1745 + 303.40 = 2048.40
    let calc = (await G('/api/planning/calculate-fee?cost=685000&category=development')).body;
    ok('The fee scale calculates the band fee for a $685k development', near(calc?.fee, 2048.40, 0.01), `fee=${calc?.fee}`);
    // $3,000 development → first band, flat $110
    calc = (await G('/api/planning/calculate-fee?cost=3000&category=development')).body;
    ok('A small development lands in the first band ($110 flat)', near(calc?.fee, 110, 0.01), `fee=${calc?.fee}`);
    // quote against the approved DA and apply it
    r = await P(`/api/planning/applications/${appId}/quote`, { cost: 685000, description: 'DA assessment fee' });
    const quoteId = r.body?.id;
    ok('Prepare and save a fee quote (recallable number)', !!quoteId && /^FQ\d{5}$/.test(r.body?.quoteNumber || '') && near(r.body?.computedFee, 2048.40, 0.01), r.body?.quoteNumber);
    ok('The saved quote is listed against the application', ((await G(`/api/planning/applications/${appId}/quotes`)).body || []).some((x) => x.id === quoteId));
    const applyRes = await P(`/api/planning/quotes/${quoteId}/apply`, {});
    ok('Applying the quote raises a fee on the application', applyRes.status < 300 && near(applyRes.body?.amount, 2048.40, 0.01));
    ok('Re-applying the same quote is refused', (await P(`/api/planning/quotes/${quoteId}/apply`, {})).status >= 400);
    ok('The applied fee appears in the application fee list', ((await G(`/api/planning/applications/${appId}`)).body.fees || []).some((f) => near(f.amount, 2048.40, 0.01)));

    section('14. s7.11 developer-contributions register');
    const plans = (await G('/api/contributions/plans')).body || [];
    ok('A demo s7.11 contribution plan is seeded', plans.some((p) => p.code === 'CP2019' && p.planType === 's7.11'));
    const planId = plans.find((p) => p.code === 'CP2019')?.id;
    const planFull = (await G(`/api/contributions/plans/${planId}`)).body;
    ok('The plan carries a rate schedule', (planFull?.rates || []).length >= 2);
    ok('The plan reports received / spent / restricted balance', 'received' in planFull && 'spent' in planFull && 'balance' in planFull);
    const rate = planFull.rates.find((x) => x.basis === 'per_dwelling');
    // levy the per-dwelling rate against the approved DA (1 dwelling), amount = rate.amount
    r = await P(`/api/contributions/applications/${appId}/levy`, { rateId: rate.id, quantity: 1 });
    const levyId = r.body?.id;
    ok('Levy a contribution against the determined DA', !!levyId && near(r.body?.amount, rate.amount, 0.01), `amount=${r.body?.amount}`);
    ok('The levy shows against the application', ((await G(`/api/contributions/by-application/${appId}`)).body || []).some((l) => l.id === levyId));
    ok('The linked contribution also surfaces on the application detail (module linkage)', ((await G(`/api/planning/applications/${appId}`)).body?.contributions || []).some((l) => l.id === levyId && l.planCode));
    const tbBefore2 = (await G('/api/finance/trial-balance')).body;
    const receivedBefore = Number((await G(`/api/contributions/plans/${planId}`)).body.received);
    ok('Receipt (pay) the contribution', (await P(`/api/contributions/levies/${levyId}/pay`, {})).status < 300);
    const contribIncome = Number((await tdb.query(`SELECT COALESCE(sum(e.credit-e.debit),0) v FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE a.code='4500' AND e.journal_id IN (SELECT id FROM property.gl_journal WHERE source='contributions')`)).rows[0].v);
    ok('The contribution income posts to Grants & Contributions (4500)', near(contribIncome, rate.amount, 0.01), `income=${contribIncome}`);
    ok('The GL still balances after the contribution receipt', (await G('/api/finance/trial-balance')).body?.balanced === true && tbBefore2?.balanced === true);
    const receivedAfter = Number((await G(`/api/contributions/plans/${planId}`)).body.received);
    ok('The plan received total increases by the receipted amount', near(receivedAfter - receivedBefore, rate.amount, 0.01));
    // expenditure drawdown
    const balBefore = Number((await G(`/api/contributions/plans/${planId}`)).body.balance);
    ok('Record expenditure (drawdown) against the plan', (await P(`/api/contributions/plans/${planId}/expenditure`, { description: 'Skate park stage 1', amount: 5000 })).status < 300);
    const balAfter = Number((await G(`/api/contributions/plans/${planId}`)).body.balance);
    ok('The restricted balance falls by the expenditure', near(balBefore - balAfter, 5000, 0.01), `before=${balBefore} after=${balAfter}`);
    const cdash = (await G('/api/contributions/dashboard')).body || {};
    ok('The contributions dashboard totals received/outstanding/spent/balance', 'totalReceived' in cdash && 'totalBalance' in cdash);
    // waive path
    r = await P(`/api/contributions/applications/${appId}/levy`, { rateId: planFull.rates.find((x) => x.basis === 'per_lot')?.id, quantity: 2 });
    ok('Waive an outstanding contribution', (await P(`/api/contributions/levies/${r.body.id}/waive`, { reason: 'Affordable housing exemption' })).status < 300);
    ok('A receipted contribution cannot be removed', (await P(`/api/contributions/levies/${levyId}/remove`, {})).status >= 400);
    /* Indexation: a contribution levied in an earlier quarter is indexed to the
     * payment date. Both dates are worked out rather than typed. The levy sits
     * two years back — inside the twelve quarters db/seed/0049 now generates
     * relative to the install date — and the payment is made TODAY, which is
     * both the realistic case and a date inside the open financial year. The
     * literals they replace ('2024-07-01', '2026-04-15') were right when this
     * was written and became, respectively, a date the index no longer reached
     * and a date in a CLOSED period, as soon as the calendar moved on. */
    const idxToday = new Date();
    const isoDay = (d) => d.toISOString().slice(0, 10);
    const idxLevied = new Date(idxToday); idxLevied.setFullYear(idxLevied.getFullYear() - 2);
    const idxLevy = await P(`/api/contributions/applications/${appId}/levy`, { rateId: rate.id, quantity: 1, leviedDate: isoDay(idxLevied), amount: 100000 });
    const idxLevyId = idxLevy.body?.id;
    const payable = (await G(`/api/contributions/levies/${idxLevyId}/payable?asAt=${isoDay(idxToday)}`)).body;
    ok('An outstanding contribution shows an indexed payable above its levied amount', n(payable.indexFactor) > 1 && n(payable.payable) > 100000, `factor=${payable.indexFactor}`);
    const idxPay = await P(`/api/contributions/levies/${idxLevyId}/pay`, { paidDate: isoDay(idxToday) });
    ok('Paying indexes the contribution between consent and payment', idxPay.status < 300 && n(idxPay.body?.indexFactor) > 1 && near(n(idxPay.body?.paidAmount), 100000 * n(idxPay.body?.indexFactor), 0.1));
    const idxIncome = Number((await tdb.query(`SELECT paid_amount FROM property.contribution_levy WHERE id=$1`, [idxLevyId])).rows[0].paid_amount);
    ok('The indexed (higher) amount is what was collected & posted', idxIncome > 100000);

    section('14b. Contributions works schedule + annual statement');
    let wk = await P(`/api/contributions/plans/${planId}/works`, { description: 'New district playground', category: 'open_space', expectedYear: '2026/27', contributionFunded: 25000, estimatedCost: 40000, status: 'planned' });
    ok('Add a work to the plan works schedule', wk.status < 300 && !!wk.body?.id);
    const works = (await G(`/api/contributions/plans/${planId}/works`)).body || [];
    ok('The works schedule lists the work with its contribution-funded amount', works.some((w) => w.id === wk.body.id && near(n(w.contributionFunded), 25000)));
    const curFy = (() => { const d = new Date(); const y = d.getUTCFullYear(); const sy = d.getUTCMonth() >= 6 ? y : y - 1; return `${sy}/${String((sy + 1) % 100).padStart(2, '0')}`; })();
    let st = (await G(`/api/contributions/annual-statement?year=${curFy}`)).body;
    const cp = st.plans.find((p) => p.code === 'CP2019');
    ok('The annual statement reports opening/received/interest/spent/closing per plan', cp && 'opening' in cp && 'closing' in cp && near(cp.closing, cp.opening + cp.received + cp.interest - cp.spent, 0.02));
    ok('Closing (held) = opening + received + interest − expended reconciles across all plans', near(st.totals.closing, st.totals.opening + st.totals.received + st.totals.interest - st.totals.spent, 0.05));
    ok('This year’s receipt + expenditure show in the statement', n(cp.received) > 0 && n(cp.spent) >= 5000);
    await P(`/api/contributions/plans/${planId}/interest`, { financialYear: curFy, amount: 1234.56 });
    st = (await G(`/api/contributions/annual-statement?year=${curFy}`)).body;
    const cp2 = st.plans.find((p) => p.code === 'CP2019');
    ok('Recorded interest flows into the statement and lifts the closing balance', near(cp2.interest, 1234.56, 0.01) && near(cp2.closing, cp2.opening + cp2.received + cp2.interest - cp2.spent, 0.02));
    const stHtml = await fetch(BASE + `/api/contributions/annual-statement/print?year=${curFy}`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
    ok('The annual Contributions Statement renders as HTML (works schedule + held balances)', stHtml.status === 200 && /Annual Statement of Contributions/.test(await stHtml.text()));

    section('14c. Clone an application (same details, fresh lodgement)');
    const srcApp = (await G(`/api/planning/applications/${appId}`)).body;
    const srcParties = (srcApp.parties || []).length;
    const cl = await P(`/api/planning/applications/${appId}/clone`, {});
    ok('Clone returns a new application with its own number', cl.status < 300 && !!cl.body?.id && cl.body.applicationNumber !== srcApp.applicationNumber, `new ${cl.body?.applicationNumber}`);
    const clone = (await G(`/api/planning/applications/${cl.body.id}`)).body;
    ok('The clone copies the type, property, proposal & applicant', clone.typeName === srcApp.typeName && clone.propertyId === srcApp.propertyId && clone.description === srcApp.description && clone.applicantName === srcApp.applicantName);
    ok('The clone is a fresh lodgement — not the source’s determined state', clone.statusCode === 'lodged' && !clone.determinationDate);
    ok('The clone copies the full party list (applicant, owner, builder, certifier…)', (clone.parties || []).length === srcParties, `clone ${(clone.parties || []).length} src ${srcParties}`);
    ok('The source application is untouched by the clone', (await G(`/api/planning/applications/${appId}`)).body.applicationNumber === srcApp.applicationNumber);

    section('15. Conditions library is editable');
    r = await P('/api/planning/condition-library', { category: 'during_works', title: 'Dust control', text: 'Dust must be suppressed during demolition and construction.' });
    const condLibId = r.body?.id;
    ok('Create a standard condition (auto-coded)', !!condLibId);
    ok('The new condition appears in the library', ((await G('/api/planning/condition-library')).body || []).some((c) => c.id === condLibId && c.title === 'Dust control'));
    ok('Edit the condition', (await P('/api/planning/condition-library', { id: condLibId, category: 'during_works', title: 'Dust & noise control', text: 'Dust and noise must be controlled during works.' })).status < 300);
    ok('Retire (soft-delete) the condition', (await P(`/api/planning/condition-library/${condLibId}/remove`, {})).status < 300);
    ok('A retired condition is hidden from the active list but visible with all=true', !((await G('/api/planning/condition-library')).body || []).some((c) => c.id === condLibId) && ((await G('/api/planning/condition-library?all=true')).body || []).some((c) => c.id === condLibId));

    section('16. Custom fields on an application');
    ok('The da_application entity is registered for custom fields', ((await G('/api/metadata/entities/da_application/fields')).body?.fields || []).some((f) => f.isCustom));
    ok('Save custom-field values on the application', (await P(`/api/planning/applications/${appId}/custom-fields`, { customData: { integrated_development: true, heritage_item: 'Local heritage item' } })).status < 300);
    const withCf = (await G(`/api/planning/applications/${appId}`)).body;
    ok('The custom-field values are stored and returned', withCf?.custom_data?.integrated_development === true && withCf?.custom_data?.heritage_item === 'Local heritage item');

    section('17. Notify associated parties (default all, opt-out)');
    const recips = (await G(`/api/planning/applications/${appId}/notify-recipients`)).body || [];
    ok('Notification recipients list all parties, each with a default-selected flag', recips.length >= 2 && recips.every((p) => 'defaultSelected' in p));
    const notifyIds = recips.slice(0, recips.length - 1).map((p) => p.partyId);   // opt one party out
    r = await P(`/api/planning/applications/${appId}/notify-parties`, { partyIds: notifyIds, subject: `${app.applicationNumber} — update`, message: 'Your application is progressing.' });
    ok('Notify the selected parties (one opted out)', r.status < 300 && r.body?.notified === notifyIds.length, `notified=${r.body?.notified}`);
    const comms = Number((await tdb.query(`SELECT count(*) c FROM property.communication WHERE entity_code='da_application' AND record_id=$1`, [appId])).rows[0].c);
    ok('A communication is logged on the application for each notified party', comms >= notifyIds.length);
    ok('The notification is recorded in the application history', ((await G(`/api/planning/applications/${appId}`)).body.history || []).some((h) => (h.note || '').startsWith('Notified')));

    /* =========================================================================
     * 18. WHAT THE COUNCIL SENT IS A RECORD ON THE FILE.
     *
     * Section 17 proves the notification is LOGGED. That was the whole of it:
     * a subject and a body as text, and a status-history breadcrumb. Neighbour
     * notification is the part of a development application most likely to be
     * challenged, and the challenge is always about one neighbour on one date —
     * "I was never told". A timeline row is the council's own note that it
     * happened. It is not the letter, it does not say what the letter said, and
     * it cannot be produced.
     *
     * So every send now generates the document that went out, stores it through
     * the ORDINARY attachment path (encrypted, relocatable, described, and
     * sentenced like a scanned plan), and links it from the timeline row through
     * property.communication.attachment_id.
     *
     * What is proved here, in the order it would be asked at a hearing:
     *   • one document per RECIPIENT per send, linked from the timeline;
     *   • what is on it is what was sent — the recipient, the application
     *     number, the date and the body, in the stored bytes;
     *   • one neighbour's letter does not name another;
     *   • it is described as a record and sentenced under the application's own
     *     disposal class, not under nothing;
     *   • a re-send is a SECOND document, not an overwrite;
     *   • nobody to tell produces no letter and no empty communication;
     *   • a letter that cannot be rendered does not lose the notification, and
     *     the gap is visible rather than silent;
     *   • and only somebody with planning.view can read one.
     * ====================================================================== */
    section('18. The letter as sent is a document on the file');

    // The number of THIS application, read back rather than reused: `app` has
    // pointed at the portal-ingested application since section 11, and an
    // assertion that quietly checked the wrong application number would pass on
    // a subject line this suite had written itself.
    const appNo = (await G(`/api/planning/applications/${appId}`)).body.applicationNumber;

    const attCount = async () => Number((await tdb.query(
      `SELECT count(*) c FROM property.attachment WHERE entity_code='planning_application' AND record_id=$1`, [appId])).rows[0].c);
    const docBytes = async (id) => {
      const res = await fetch(BASE + `/api/attachments/${id}/download`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
      return { status: res.status, text: await res.text() };
    };
    /** dd/mm/yyyy for today — what the letter says, and what a council writes. */
    const todayAu = (() => { const d = new Date().toISOString().slice(0, 10); return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`; })();

    /* --- The council's decision about this KIND of record, made FIRST -------
     * A letter generated before the mapping exists is described under the
     * register default, which is exactly right and is not what this section is
     * about: the claim being tested is that a generated letter inherits the
     * development application's own class, so the mapping has to be in place
     * before the send, the way it is for a council that configured its records
     * before it started notifying. */
    const daClassification = (await tdb.query(
      `SELECT cl.id, cl.number, c.class_no
         FROM disposal.classification cl
         JOIN disposal.class c ON c.id = cl.class_id AND c.is_active AND NOT c.is_heading
        WHERE cl.number = '450.09.08'`)).rows[0];
    const mapped = await P('/api/disposal/mapping', {
      entityCode: 'application_type', typeKey: daType.code, classificationId: daClassification?.id,
      edrmsRecordType: 'Development Application',
    });
    ok('The DA application type is mapped to a real disposal class (as a records manager would)',
      mapped.status < 300 && mapped.body?.applied === true, `${daClassification?.number} → ${daClassification?.class_no}`);

    /* AND IT DOES NOT DRAG THE DOCUMENTS ALREADY ON A DETERMINED APPLICATION.
     *
     * This application was determined earlier in the suite, so an outcome rule
     * has already decided its class and every document on its file — sentenced
     * at capture — is filed under that outcome class. A TYPE mapping is a lower
     * precedence answer than an outcome (disposal.class_for_record arm 1 versus
     * arm 0, migration 0233), so saving one must leave those documents alone.
     *
     * It used to move them, and the damage was the one 0233's header names: the
     * file ends up half on the outcome's class and half on the type's, the
     * documents are DESCRIBED under one and SENTENCED under the other, and a
     * disposal run destroys the short half and leaves the rest. It also showed
     * up as this suite failing on the line above once documents began being
     * sentenced at capture: two already-filed records suddenly made this an
     * unconfirmed retention change, and the shortening gate — correctly —
     * refused it. The gate was right. Moving the records was the bug. */
    ok('…without dragging the documents already filed under the application\'s OUTCOME class with it',
      mapped.body?.resentenced === 0 && (mapped.body?.totals?.outcomeHeld ?? 0) >= 1,
      `resentenced=${mapped.body?.resentenced} outcomeHeld=${mapped.body?.totals?.outcomeHeld}`);
    const stillOnOutcome = (await tdb.query(
      `SELECT count(*)::int AS n
         FROM disposal.record_sentence s
         JOIN disposal.record_outcome ro
           ON ro.entity_code = 'planning_application' AND ro.record_id = $1::uuid
        WHERE s.class_id = ro.class_id
          AND (s.blob_table, s.row_id) IN (
              SELECT 'property.attachment', a.id FROM property.attachment a
               WHERE a.entity_code = 'planning_application' AND a.record_id = $1::uuid)`,
      [appId])).rows[0]?.n;
    ok('…so the file is not left half on one class and half on another',
      Number(stillOnOutcome) >= 1, `${stillOnOutcome} document(s) still on the outcome's class`);

    // --- One document per recipient, linked from the timeline ---------------
    const twoIds = recips.slice(0, 2).map((p) => p.partyId);
    const twoNames = recips.slice(0, 2).map((p) => p.name);
    const beforeDocs = await attCount();
    const MSG = 'The application has been placed on public notification until 30 September. Submissions may be made in writing.';
    const SUBJ = `${appNo} — notification of a development application`;
    r = await P(`/api/planning/applications/${appId}/notify-parties`,
      { partyIds: twoIds, subject: SUBJ, message: MSG, channel: 'letter', event: 'notification' });
    ok('Notifying two parties generates exactly one document per recipient',
      r.status < 300 && r.body?.notified === 2 && r.body?.documents === 2 && r.body?.documentsFailed === 0,
      `notified=${r.body?.notified} documents=${r.body?.documents} failed=${r.body?.documentsFailed}`);
    ok('…and exactly two documents landed on the application', (await attCount()) - beforeDocs === 2,
      `${beforeDocs} → ${await attCount()}`);

    const sentRows = (await tdb.query(
      `SELECT id, subject, attachment_id FROM property.communication
        WHERE entity_code='da_application' AND record_id=$1 AND subject LIKE $2
        ORDER BY created_at`, [appId, `${SUBJ}%`])).rows;
    ok('Every timeline entry for the send points at the document generated for it',
      sentRows.length === 2 && sentRows.every((x) => !!x.attachment_id),
      sentRows.map((x) => (x.attachment_id ? 'linked' : 'NOT LINKED')).join(', '));
    ok('…and the two recipients got two DIFFERENT documents, not one shared letter',
      new Set(sentRows.map((x) => x.attachment_id)).size === 2);

    // The customer's own record shows the same letter, not a second copy of it.
    const custLinked = (await tdb.query(
      `SELECT attachment_id FROM property.communication
        WHERE entity_code='customer' AND subject=$1 AND attachment_id IS NOT NULL`, [SUBJ])).rows;
    ok('Where the party is a linked customer, their record points at the SAME document (one letter, one object)',
      custLinked.length >= 1 && custLinked.every((x) => sentRows.some((s) => s.attachment_id === x.attachment_id)));

    // --- What is on it is what went out -------------------------------------
    const letterA = await docBytes(sentRows[0].attachment_id);
    const nameA = twoNames[0];
    ok('The stored document downloads', letterA.status === 200 && letterA.text.length > 200, `${letterA.text.length} bytes`);
    ok('…and carries the RECIPIENT', letterA.text.includes(nameA), nameA);
    ok('…and the application number', letterA.text.includes(appNo));
    ok('…and the date it was sent', letterA.text.includes(todayAu), todayAu);
    ok('…and the body exactly as sent', letterA.text.includes(MSG));
    ok('…and the channel it went by, and the council', /Letter \(post\)/.test(letterA.text) && /Application/.test(letterA.text));

    // --- Resident privacy: one neighbour's letter does not name another -----
    const letterB = await docBytes(sentRows[1].attachment_id);
    ok('A recipient\'s letter does not name the other recipient (a notification names a neighbour)',
      !letterA.text.includes(twoNames[1]) && !letterB.text.includes(twoNames[0]),
      `${twoNames[0]} | ${twoNames[1]}`);

    // --- It is a record, described and sentenced like any other -------------
    const metaA = (await tdb.query(
      `SELECT title, register_code, document_type, document_date::text AS document_date, record_class, disposal_class, metadata_source
         FROM platform.record_metadata WHERE blob_table='property.attachment' AND row_id=$1`,
      [sentRows[0].attachment_id])).rows[0];
    ok('The generated letter is described as a record at the moment it is stored',
      metaA?.metadata_source === 'captured' && metaA?.register_code === 'planning_application');
    ok('…under a document type a council can classify separately from lodged plans',
      metaA?.document_type === 'Notification letter', metaA?.document_type);
    ok('…with a title that names the correspondence, the application and the recipient',
      String(metaA?.title || '').includes(appNo) && String(metaA?.title || '').includes(nameA), metaA?.title);
    ok('…dated the day it was sent, not merely the day it was filed',
      String(metaA?.document_date || '').slice(0, 10) === new Date().toISOString().slice(0, 10), String(metaA?.document_date));
    /* THE CLASS THE APPLICATION IS ACTUALLY FILED UNDER, WHICH IS NOT ALWAYS THE
     * ONE ITS TYPE IS MAPPED TO. This application was DETERMINED earlier in this
     * suite, and FA450 classes a development application by what happened to it
     * (db/migrations/0233, db/outcomesentencingtest.js): a determined
     * application is re-sentenced onto its outcome class, and everything on its
     * file — this letter included — follows. The claim being tested here is
     * unchanged and is the one that matters: a generated letter inherits the
     * DEVELOPMENT APPLICATION'S class rather than the register catch-all. What
     * that class is comes from the application, not from a constant in a test. */
    const daFiledUnder = (await tdb.query(
      `SELECT COALESCE(oc.class_no, $2) AS class_no
         FROM (SELECT 1) x
         LEFT JOIN disposal.record_outcome ro
                ON ro.entity_code = 'planning_application' AND ro.record_id = $1
         LEFT JOIN disposal.class oc ON oc.id = ro.class_id`,
      [appId, daClassification?.class_no])).rows[0]?.class_no;
    ok('…and described under the development application\'s OWN disposal class',
      metaA?.disposal_class === daFiledUnder, `${metaA?.disposal_class} (expected ${daFiledUnder})`);

    await P('/api/disposal/sentence/pass?limit=500', {});
    const sentence = (await tdb.query(
      `SELECT c.class_no, s.state FROM disposal.record_sentence s
         JOIN disposal.class c ON c.id=s.class_id WHERE s.row_id=$1`, [sentRows[0].attachment_id])).rows[0];
    ok('The letter is SENTENCED under that class — a generated document a council keeps for ever is the gap this closes',
      sentence?.class_no === daFiledUnder, `${sentence?.class_no} (${sentence?.state}, expected ${daFiledUnder})`);
    ok('…and it is DESCRIBED under the same class it is SENTENCED under — never one class on the screen and another on the certificate',
      metaA?.disposal_class === sentence?.class_no, `${metaA?.disposal_class} vs ${sentence?.class_no}`);

    // --- The bytes are in the pluggable store, not a private one ------------
    const storeRow = (await tdb.query(
      `SELECT storage, byte_size, checksum_sha256, mime_type FROM property.attachment WHERE id=$1`,
      [sentRows[0].attachment_id])).rows[0];
    ok('The letter went through the ordinary attachment store, so it can be moved off the database with everything else',
      ['database', 'filesystem', 'object_store'].includes(storeRow?.storage) && Number(storeRow?.byte_size) > 0
      && /^[0-9a-f]{64}$/.test(String(storeRow?.checksum_sha256 || '')),
      `${storeRow?.storage} · ${storeRow?.byte_size} bytes`);
    const storeStatus = (await G('/api/admin/attachments/storage')).body;
    ok('…and the relocation counts it, because it is a property.attachment like any other document',
      (storeStatus?.columns || []).some((col) => col.table === 'property.attachment' && col.column === 'content'
        && (col.inDatabase + (col.onFilesystem || 0) + (col.inObjectStore || 0)) >= 2));

    // --- A re-send is a second letter, not an overwrite ---------------------
    const beforeResend = await attCount();
    const resend = await P(`/api/planning/applications/${appId}/notify-parties`,
      { partyIds: [twoIds[0]], subject: SUBJ, message: 'Second notice — the exhibition period has been extended.', channel: 'letter', event: 'notification' });
    ok('Notifying the same party again produces a SECOND document, not an overwrite',
      resend.body?.documents === 1 && (await attCount()) - beforeResend === 1);
    const bothForA = (await tdb.query(
      `SELECT attachment_id FROM property.communication
        WHERE entity_code='da_application' AND record_id=$1 AND subject LIKE $2 AND attachment_id IS NOT NULL`,
      [appId, `${SUBJ}%`])).rows;
    ok('…and BOTH letters are still there, so a council that notified twice can show both',
      new Set(bothForA.map((x) => x.attachment_id)).size === 3
      && (await docBytes(sentRows[0].attachment_id)).text.includes(MSG),
      `${new Set(bothForA.map((x) => x.attachment_id)).size} documents`);

    // --- Nobody to tell is not an event -------------------------------------
    const emptyBefore = await attCount();
    const emptyComms = Number((await tdb.query(
      `SELECT count(*) c FROM property.communication WHERE entity_code='da_application' AND record_id=$1`, [appId])).rows[0].c);
    const none = await P(`/api/planning/applications/${appId}/notify-parties`, { partyIds: [], subject: 'Nobody', message: 'x' });
    ok('Notifying nobody produces no document and no empty communication',
      none.status < 300 && none.body?.notified === 0 && (await attCount()) === emptyBefore
      && Number((await tdb.query(`SELECT count(*) c FROM property.communication WHERE entity_code='da_application' AND record_id=$1`, [appId])).rows[0].c) === emptyComms);

    /* --- A letter that cannot be rendered must not lose the notification ----
     *
     * The choice was: refuse the whole call, or record the notification with no
     * document and say so loudly. This endpoint does not transmit anything — it
     * records what an officer has ALREADY done, so by the time it is called the
     * neighbour has been told. Refusing would throw away the council's record of
     * a real event because a template row was missing, and the officer's next
     * move would be to write it down somewhere else, which is the drift that
     * made this work necessary in the first place.
     *
     * So the notification stands, attachment_id stays NULL (0226 made it
     * nullable for exactly this), and the shortfall is reported to the officer,
     * on the application's history and in the log. A VISIBLE gap is a different
     * thing from the silent one this work exists to close — and it is
     * repairable, because sending again once the template is back produces the
     * document.
     *
     * The failure injected is the real one: a council retired its notification
     * letter. Nothing invents a wording of LGERP's own to stand in for it —
     * putting words a council never approved onto a document that is evidence
     * would be worse than the gap. */
    await tdb.query(`UPDATE property.document_template SET is_active=false WHERE correspondence_kind='da_notification'`);
    const brokeBefore = await attCount();
    const broke = await P(`/api/planning/applications/${appId}/notify-parties`,
      { partyIds: [twoIds[0]], subject: `${appNo} — no template`, message: 'Sent while the template was retired.', channel: 'letter' });
    ok('With no active template the notification is STILL recorded — the send already happened in the world',
      broke.status < 300 && broke.body?.notified === 1);
    ok('…the officer is told, in words, that the letter is not on the file',
      broke.body?.documentsFailed === 1 && /template/i.test(String(broke.body?.documentWarning || '')),
      String(broke.body?.documentWarning || '').slice(0, 90));
    ok('…no document was written, and no half-written one either', (await attCount()) === brokeBefore);
    const brokeRow = (await tdb.query(
      `SELECT attachment_id FROM property.communication WHERE entity_code='da_application' AND record_id=$1 AND subject LIKE $2`,
      [appId, `${appNo} — no template%`])).rows[0];
    ok('…the timeline entry exists with no document linked, which is what the nullable column is for',
      !!brokeRow && brokeRow.attachment_id === null);
    ok('…and the shortfall is on the application\'s own history, not only in a log nobody reads',
      ((await G(`/api/planning/applications/${appId}`)).body.history || []).some((h) => /could NOT be generated/.test(h.note || '')));
    await tdb.query(`UPDATE property.document_template SET is_active=true WHERE correspondence_kind='da_notification'`);
    const repaired = await P(`/api/planning/applications/${appId}/notify-parties`,
      { partyIds: [twoIds[0]], subject: `${appNo} — re-issued`, message: 'Re-issued once the template was restored.', channel: 'letter' });
    ok('Once the template is back, sending again produces the document — the gap is repairable',
      repaired.body?.documents === 1 && repaired.body?.documentsFailed === 0);
    // Switching a template off is reversible, and was just proved to be. DELETING
    // one is not: it would silently turn every future notification into a
    // timeline row with no letter, and would destroy the wording the letters
    // already sent were generated from.
    const tplId = (await tdb.query(`SELECT id FROM property.document_template WHERE correspondence_kind='da_notification'`)).rows[0]?.id;
    const delTpl = await api('DELETE', `/api/document-templates/${tplId}`, null, tok);
    ok('A correspondence template cannot be deleted, only switched off — letters already sent came from its wording',
      delTpl.status >= 400 && /switch it off/i.test(delTpl.text || ''), `status=${delTpl.status}`);
    ok('…and it is still there, and still active', (await tdb.query(
      `SELECT is_active FROM property.document_template WHERE id=$1`, [tplId])).rows[0]?.is_active === true);

    /* ---- BUILDING A TEMPLATE FROM THE WORD FILE A COUNCIL ALREADY HAS -----
     *
     * Two writes the coverage ratchet found nothing driving, and together they
     * are how a council gets its own letters into this product. Every council
     * has its notification letters as .docx files that somebody has been
     * editing for fifteen years; retyping them into a text box is how a
     * migration stalls, and retyping them is also how a legally worded
     * paragraph quietly changes.
     * ---------------------------------------------------------------------- */
    const plainExtract = await P('/api/document-templates/extract', {
      fileBase64: Buffer.from('<p>Dear {{owner_name}},</p><p>About {{property_address}}.</p>').toString('base64'),
      fileName: 'notice.html',
    });
    ok('A council can lift the wording out of a file it already has',
      plainExtract.status < 300 && /owner_name/.test(plainExtract.body?.body || ''),
      String(plainExtract.body?.body || '').slice(0, 70));
    ok('…and the merge fields come through intact, because they are the part that must not be retyped',
      /\{\{property_address\}\}/.test(plainExtract.body?.body || ''));
    const oldDoc = await P('/api/document-templates/extract', {
      fileBase64: Buffer.from('anything').toString('base64'), fileName: 'ancient.doc',
    });
    ok('The old .doc format is refused with what to do about it, rather than read as rubbish',
      oldDoc.status === 400 && /save as \.docx|paste the text/i.test(oldDoc.body?.message || ''),
      (oldDoc.body?.message || '').slice(0, 80));
    const noFile = await P('/api/document-templates/extract', { fileName: 'empty.html' });
    ok('…and extracting from no file at all is refused', noFile.status === 400, `status ${noFile.status}`);
    const notWord = await P('/api/document-templates/extract', {
      fileBase64: Buffer.from('this is not a zip and so not a docx').toString('base64'), fileName: 'broken.docx',
    });
    ok('A .docx that is not really one says so in a sentence rather than throwing a stack trace',
      notWord.status === 400 && /Word file/i.test(notWord.body?.message || ''),
      (notWord.body?.message || '').slice(0, 70));

    const madeTpl = await P('/api/document-templates', {
      name: 'Suite letterhead test', category: 'planning',
      body: plainExtract.body?.body,
    });
    ok('…and the wording can then be saved as a template of the council\'s own',
      madeTpl.status < 300 && !!madeTpl.body?.id, `status ${madeTpl.status}`);
    ok('…and it appears in the library, under the category it was filed in',
      ((await G('/api/document-templates')).body || [])
        .some((t) => t.id === madeTpl.body.id && t.category === 'planning'),
      JSON.stringify(((await G('/api/document-templates')).body || []).map((t) => t.name)).slice(0, 120));
    ok('…with the wording it was given, so nothing was lost between the file and the library',
      /owner_name/.test(String((await tdb.query(
        `SELECT body FROM property.document_template WHERE id=$1`, [madeTpl.body.id])).rows[0]?.body || '')));
    ok('A template with no name is refused, because a template nobody can find is not usable',
      (await P('/api/document-templates', { body: 'x' })).status === 400);
    ok('Saving a template needs a session',
      (await api('POST', '/api/document-templates', { name: 'x' })).status === 401);

    // --- The other kinds of statutory correspondence ------------------------
    const detNotice = await P(`/api/planning/applications/${appId}/notify-parties`,
      { partyIds: [twoIds[0]], subject: `${appNo} — determination`, message: 'Please find the determination enclosed.', channel: 'letter', event: 'determination' });
    ok('A determination notice is generated from its own template and filed as its own document type',
      detNotice.body?.documents === 1);
    const detId = (await tdb.query(
      `SELECT attachment_id FROM property.communication WHERE entity_code='da_application' AND record_id=$1 AND subject LIKE $2`,
      [appId, `${appNo} — determination%`])).rows[0]?.attachment_id;
    const detText = (await docBytes(detId)).text;
    ok('…and it says what was determined, and when',
      /NOTICE OF DETERMINATION/.test(detText) && /approved/.test(detText), detId ? 'stored' : 'missing');
    ok('…under a document type of its own, so a council can sentence it separately',
      (await tdb.query(`SELECT document_type FROM platform.record_metadata WHERE row_id=$1`, [detId])).rows[0]?.document_type === 'Notice of determination');

    // A referral is the council telling a public authority something, on a date,
    // with a date by which an answer is required. It used to leave a da_referral
    // row and nothing else.
    const refBody = bodies.find((b) => b.code === 'HEALTH');
    const refRes = await P(`/api/planning/applications/${appId}/referrals`, { referralBodyId: refBody.id, days: 21, comments: 'Please advise on effluent disposal.' });
    ok('Referring an application generates the referral request as a document', !!refRes.body?.documentId && !refRes.body?.documentWarning);
    const refText = (await docBytes(refRes.body.documentId)).text;
    ok('…naming the authority it went to, the application, and the date a response is due',
      refText.includes(refBody.name) && refText.includes(appNo) && /response is requested by/i.test(refText));
    ok('…and the referral appears on the application timeline pointing at that document',
      (await tdb.query(`SELECT attachment_id FROM property.communication WHERE id=$1`, [refRes.body.communicationId])).rows[0]?.attachment_id === refRes.body.documentId);

    /* --- A notification names a neighbour, so who can read one matters ------
     * The generated letter is a property.attachment under the planning
     * register, which means the attachments controller authorises it against
     * planning.view and nothing else serves it. The resident portal has no route
     * to property.attachment at all — its only file route is the service-request
     * photograph one, scoped to the signed-in resident's own request. */
    const anon = await fetch(BASE + `/api/attachments/${sentRows[0].attachment_id}/download`, { headers: { ...H } });
    ok('An unauthenticated request cannot read a notification letter', anon.status === 401 || anon.status === 403, `status=${anon.status}`);
    const clerkRole = (await P('/api/roles', { name: 'Records Clerk (no planning)', permissions: ['customers.view'] })).body?.id;
    await P('/api/users', { username: 'clerk18', password: 'clerk1234', displayName: 'Records Clerk', roleId: clerkRole, mustChangePassword: false });
    const clerkTok = (await api('POST', '/api/auth/login', { username: 'clerk18', password: 'clerk1234' })).body?.token;
    const clerkRead = await fetch(BASE + `/api/attachments/${sentRows[0].attachment_id}/download`, { headers: { ...H, Authorization: 'Bearer ' + clerkTok } });
    ok('A staff user without planning.view is refused it — the letter names a private individual',
      clerkRead.status === 403, `status=${clerkRead.status}`);

    // What a notification-heavy council actually accumulates, printed rather
    // than guessed at, so the volume claim in the handover is a measurement.
    const avg = Number((await tdb.query(
      `SELECT COALESCE(avg(byte_size), 0)::int AS b FROM property.attachment
        WHERE entity_code='planning_application' AND record_id=$1`, [appId])).rows[0].b);
    console.log(`     · a generated letter is ${avg} bytes; 20 sends on each of 900 applications a year ≈ ${((avg * 20 * 900) / (1024 * 1024)).toFixed(1)} MB/year`);


    /* ---- THE SIX CONTRIBUTIONS ROUTES NOTHING NAMED -------------------
       Developer contributions (s7.11 / s7.12). This module also came through
       the sweep clean: all three of its removes already read their row count,
       which is what makes the nineteen that did not a finding rather than a
       blanket statement about the product. */
    section('Z. The six contributions routes nothing named');
    const NOPEC = '00000000-0000-4000-8000-000000000000';
    let z = await G('/api/contributions/levies');
    ok('The levy register reads', z.status === 200 && (Array.isArray(z.body) || Array.isArray(z.body?.rows)), `status ${z.status}`);
    z = await G('/api/contributions/levies/count');
    ok('…and the count beside it reads a number',
      z.status === 200 && Number.isFinite(Number(z.body?.total ?? z.body?.count ?? z.body)), JSON.stringify(z.body));

    const plan = ((await G('/api/contributions/plans')).body?.rows || (await G('/api/contributions/plans')).body || [])[0];
    ok('There is a contributions plan to work on', !!plan?.id);
    const covRate = await P(`/api/contributions/plans/${plan.id}/rates`, { description: 'Coverage use', basis: 'per_lot', amount: 1234.56, unitLabel: 'lot' });
    ok('A contribution rate can be added to a plan', covRate.status < 300, `status ${covRate.status} ${String(covRate.text || '').slice(0, 160)}`);
    const rateId = covRate.body?.id || (Array.isArray(covRate.body) ? covRate.body.find((x) => x.description === 'Coverage use')?.id : null);
    ok('A rate with no description is refused by name',
      (await P(`/api/contributions/plans/${plan.id}/rates`, { basis: 'fixed', amount: 10 })).status === 400);
    /* A RATE WITH NO CODE WAS A 500. `contribution_rate.code` is NOT NULL with
       no default and the insert passed null into it, so leaving the Code box
       empty produced "Something went wrong. Please try again" — which
       guarantees an identical second failure and never names the empty box.
       The code is now derived from the description, the way this product
       already derives one in three other places. */
    const noCode = await P(`/api/contributions/plans/${plan.id}/rates`, { description: 'No code given', basis: 'fixed', amount: 99 });
    ok('A rate with no code is accepted rather than falling over, with the code derived from the description',
      noCode.status < 300, `status ${noCode.status} ${String(noCode.text || '').slice(0, 140)}`);
    const derived = ((await G(`/api/contributions/plans/${plan.id}`)).body?.rates || [])
      .find((x) => x.description === 'No code given');
    ok('…and the derived code is readable and made from the description, rather than blank',
      /^NO_CODE_GIVEN$/.test(String(derived?.code || '')), JSON.stringify(derived?.code));
    ok('…while a description with nothing to make a code from is refused by name instead of crashing',
      (await P(`/api/contributions/plans/${plan.id}/rates`, { description: '!!!', basis: 'fixed', amount: 1 })).status === 400);
    ok('A rate on a plan that is not there is refused',
      (await P(`/api/contributions/plans/${NOPEC}/rates`, { description: 'Nowhere', amount: 1 })).status === 404);
    ok('Removing a rate that is not there is refused', (await P(`/api/contributions/rates/${NOPEC}/remove`, {})).status === 404);
    if (rateId) ok('…and removing one that is there still works',
      (await P(`/api/contributions/rates/${rateId}/remove`, {})).status < 300);
    ok('Removing a works-schedule item that is not there is refused',
      (await P(`/api/contributions/works/${NOPEC}/remove`, {})).status === 404);
    ok('Removing an expenditure that is not there is refused',
      (await P(`/api/contributions/expenditure/${NOPEC}/remove`, {})).status === 404);

  } catch (e) {
    console.error('\nUnexpected error during the planning self-test:', e);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
    await cleanup(admin);
  }

  console.log(`\n${'='.repeat(60)}\nBuilding & Planning self-test: ${pass} passed, ${fail} failed.`);
  if (fail) { console.log('Failed:\n  - ' + fails.join('\n  - ')); process.exit(1); }
  console.log('All Building & Planning checks passed. ✔');
  process.exit(0);
})();
