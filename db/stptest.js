/* =============================================================================
 * LGERP Single Touch Payroll (STP Phase 2) self-test.
 *
 * Approves a pay run, then prepares and inspects the STP pay event: the Phase 2
 * disaggregated gross (gross residual / overtime / allowances), the income type,
 * tax treatment code and employment basis, the year-to-date figures, the
 * register and the finalisation declaration.
 *
 * ---- WHAT SECTION 4 IS FOR, AND WHAT IT USED TO PROVE ----------------------
 * This suite used to assert `status === 'lodged'` and `!!submission_id`, and it
 * reported "Single Touch Payroll (Phase 2) works end to end". Both assertions
 * passed, and both were true of code that did nothing but write two columns:
 * LGERP has never transmitted anything to the ATO, and the submission id was a
 * gen_random_uuid() sitting where the ATO's receipt reference belongs. A green
 * suite asserting that a flag got set proves only that the flag got set.
 *
 * Section 4 now tests the opposite property: that the product REFUSES to claim a
 * lodgement it cannot observe. Nothing anywhere invents an identifier, recording
 * a lodgement demands the reference the ATO actually gave the council, and the
 * register can tell an officer in words that nothing has been reported yet.
 *
 * Run:  node stptest.js   (needs DATABASE_URL, like the other suites)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_stptest';
const PORT = 4139;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const near = (a, b, tol = 0.02) => Math.abs(Number(a) - Number(b)) <= tol;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(600);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const dbDir = __dirname;
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP STP self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: dbDir, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: dbDir, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const mainJs = path.join(dbDir, '..', 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  try {
    const lr = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' }, body: JSON.stringify({ username: 'gloria', password: 'lgerp' }) });
    const lb = await lr.json();
    if (lb?.token) H['Authorization'] = 'Bearer ' + lb.token; else { console.error('Could not sign in.'); await cleanup(admin); process.exit(2); }
  } catch (e) { console.error('Sign-in failed:', e.message); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    // -----------------------------------------------------------------------
    section('1. Payer registration');
    let r = await api('GET', '/api/stp/payer');
    ok('Payer configured', r.status === 200 && !!r.body?.abn, `status ${r.status}`);
    ok('Payer has a BMS id', !!r.body?.bmsId);

    // approve the pay run so payslips are persisted (STP reports finalised amounts)
    const tsId = (await tdb.query(`SELECT t.id FROM property.timesheet t JOIN property.employee e ON e.id=t.employee_id WHERE e.employee_number='E0500' AND t.week_ending=DATE '2026-07-05'`)).rows[0].id;
    await api('POST', `/api/time/timesheets/${tsId}/submit`);
    const runId = (await tdb.query(`SELECT id FROM property.pay_run WHERE reference='PR-2026-14'`)).rows[0].id;
    r = await api('POST', `/api/payroll/runs/${runId}/approve`);
    ok('Pay run approved (payslips persisted)', (r.status === 200 || r.status === 201) && r.body?.ok, `status ${r.status}`);

    // -----------------------------------------------------------------------
    section('2. Phase 2 pay-event preview (disaggregated gross + codes)');
    r = await api('GET', `/api/stp/runs/${runId}/preview`);
    ok('Preview ok', r.status === 200, `status ${r.status}`);
    ok('Financial year is 2026-27', r.body?.financialYear === '2026-27', r.body?.financialYear);
    const previewPayees = r.body?.payees || [];
    const dc = previewPayees.find((p) => p.name === 'Daniel Cross');
    ok('Daniel Cross is a payee', !!dc);
    ok('Income type SAW', dc?.incomeType === 'SAW', dc?.incomeType);
    ok('Tax treatment code RTXXXX (scale 2)', dc?.taxTreatmentCode === 'RTXXXX', dc?.taxTreatmentCode);
    ok('Employment basis F (permanent)', dc?.employmentBasis === 'F', dc?.employmentBasis);
    ok('TFN is masked to last 3 (…782)', /782$/.test(dc?.tfnMasked || ''), dc?.tfnMasked);
    ok('YTD gross = $2,244.55', near(dc?.ytd?.gross, 2244.55), `got ${dc?.ytd?.gross}`);
    ok('YTD overtime = $960.12 (Sat 114.30+388.62 + Sun 457.20)', near(dc?.ytd?.overtime, 960.12, 0.03), `got ${dc?.ytd?.overtime}`);
    ok('YTD allowances = $28.40 (first aid)', near(dc?.ytd?.allowances, 28.40), `got ${dc?.ytd?.allowances}`);
    ok('YTD gross residual = $1,256.03 (ordinary)', near(dc?.ytd?.grossResidual, 1256.03, 0.03), `got ${dc?.ytd?.grossResidual}`);
    ok('Disaggregation reconciles to gross', near((dc?.ytd?.grossResidual || 0) + (dc?.ytd?.overtime || 0) + (dc?.ytd?.allowances || 0) + (dc?.ytd?.paidLeave || 0), dc?.ytd?.gross, 0.03));
    ok('YTD PAYG = $354', near(dc?.ytd?.payg, 354), `got ${dc?.ytd?.payg}`);
    ok('YTD super = $269.35', near(dc?.ytd?.super, 269.35), `got ${dc?.ytd?.super}`);

    // -----------------------------------------------------------------------
    section('3. Prepare → register → detail → payload');
    r = await api('POST', `/api/stp/runs/${runId}/prepare`);
    ok('Prepare ok', (r.status === 200 || r.status === 201) && r.body?.id, `status ${r.status}`);
    const evId = r.body?.id;
    r = await api('GET', '/api/stp/events');
    ok('Register lists the event', r.status === 200 && (r.body || []).some((e) => e.id === evId));
    const reg = (r.body || []).find((e) => e.id === evId);
    ok('Register shows status prepared', reg?.status === 'prepared', reg?.status);
    /* THE REGISTER ROW IS THE WHOLE EVENT, not one payee. It used to equal
       Daniel Cross's own $2,244.55 by coincidence — he was the only person a
       pay run could contain, because the run was driven entirely off timesheets
       and salaried staff could not be paid at all (migration 0291). Now that a
       council's directors and office are in the run too, asserting the single
       figure would be asserting the old defect. So it is checked against the
       SUM of the event's own payees, which is what the number means, and
       Daniel Cross's own YTD is asserted on its own above and is unchanged. */
    const eventTotal = (previewPayees || []).reduce((t, p) => t + Number(p?.ytd?.gross || 0), 0);
    ok('Register YTD gross carries through — the whole event, not one payee',
      near(reg?.ytdGross, eventTotal, 0.05),
      `register ${reg?.ytdGross} against ${(previewPayees || []).length} payee(s) summing to ${eventTotal.toFixed(2)}`);
    r = await api('GET', `/api/stp/events/${evId}`);
    ok('Detail returns payees with tax codes', r.status === 200 && r.body?.payees?.[0]?.taxTreatmentCode === 'RTXXXX');
    r = await api('GET', `/api/stp/events/${evId}/payload`);
    ok('Payload is Phase 2 pay event', r.status === 200 && /Pay event/.test(r.body?.messageType || ''), r.body?.messageType);
    ok('Payload payer ABN present', !!r.body?.payer?.abn);
    ok('Payload payee YTD reconciles', near(r.body?.payees?.[0]?.ytd?.grossTotal, r.body?.payees?.[0]?.ytd?.grossResidual + r.body?.payees?.[0]?.ytd?.overtime + r.body?.payees?.[0]?.ytd?.allowances + r.body?.payees?.[0]?.ytd?.paidLeave, 0.03));
    ok('Payload carries NO submission id', !('submissionId' in (r.body || {})), JSON.stringify(Object.keys(r.body || {})));
    ok('Payload states LGERP did not lodge it', r.body?.lodgedThroughLgerp === false);
    ok('Payload declaration says LGERP does not transmit', /does not transmit/i.test(r.body?.declaration || ''), r.body?.declaration);

    // -----------------------------------------------------------------------
    section('4. The product refuses to claim a lodgement it did not make');
    // A prepared event says so, and offers nothing that reads as an ATO receipt.
    r = await api('GET', '/api/stp/events');
    let reg2 = (r.body || []).find((e) => e.id === evId);
    ok('A prepared event is NOT marked lodged', reg2?.status === 'prepared', reg2?.status);
    ok('A prepared event has no ATO receipt reference', reg2?.atoReceiptReference == null, String(reg2?.atoReceiptReference));

    // The column that held the fabricated UUID is gone from the schema, so no
    // future edit can start writing to it again by accident.
    const cols = (await tdb.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='property' AND table_name='stp_pay_event'`)).rows.map((c) => c.column_name);
    ok('The submission_id column no longer exists', !cols.includes('submission_id'), cols.join(','));
    ok('An ato_receipt_reference column does exist', cols.includes('ato_receipt_reference'));

    // The worksheet: the half of the job the product can honestly do.
    r = await api('GET', `/api/stp/events/${evId}/worksheet`);
    ok('Worksheet produced', r.status === 200 && typeof r.body?.csv === 'string', `status ${r.status}`);
    ok('Worksheet names itself a lodgement worksheet', /lodgement worksheet/i.test(r.body?.csv || ''));
    ok('Worksheet says LGERP does not transmit', /does not transmit/i.test(r.body?.csv || ''));
    ok('Worksheet carries the payer ABN', (r.body?.csv || '').includes('Payer ABN'));
    ok('Worksheet has a row per payee', Number(r.body?.rowCount) >= 1, `got ${r.body?.rowCount}`);
    ok('Worksheet carries the Phase 2 disaggregated gross columns',
      /YTD gross residual/.test(r.body?.csv || '') && /YTD overtime/.test(r.body?.csv || '') && /YTD PAYG withholding/.test(r.body?.csv || ''));

    // Recording a lodgement demands the things only a person who lodged can know.
    r = await api('POST', `/api/stp/events/${evId}/record-lodgement`, {});
    ok('Recording with nothing at all is rejected', r.status === 400, `status ${r.status}`);
    ok('…and the message asks for the ATO receipt reference', /receipt reference/i.test(r.body?.message || ''), r.body?.message);
    r = await api('POST', `/api/stp/events/${evId}/record-lodgement`, { atoReceiptReference: '   ' });
    ok('A blank receipt reference is rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', `/api/stp/events/${evId}/record-lodgement`, { atoReceiptReference: 'ATO-RCPT-99001' });
    ok('A receipt with no channel is rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', `/api/stp/events/${evId}/record-lodgement`, { atoReceiptReference: 'ATO-RCPT-99001', lodgementChannel: 'carrier_pigeon', lodgedOn: '2026-07-06' });
    ok('An unknown lodgement channel is rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', `/api/stp/events/${evId}/record-lodgement`, { atoReceiptReference: 'ATO-RCPT-99001', lodgementChannel: 'ato_online' });
    ok('A lodgement with no date is rejected', r.status === 400, `status ${r.status}`);
    r = await api('POST', `/api/stp/events/${evId}/record-lodgement`, { atoReceiptReference: 'ATO-RCPT-99001', lodgementChannel: 'ato_online', lodgedOn: '2099-01-01' });
    ok('A lodgement dated in the future is rejected', r.status === 400, `status ${r.status}`);

    // The honest recording, with everything supplied.
    r = await api('POST', `/api/stp/events/${evId}/record-lodgement`,
      { atoReceiptReference: 'ATO-RCPT-99001', lodgementChannel: 'ato_online', lodgedOn: '2026-07-06', note: 'Keyed in by the payroll officer.' });
    ok('A complete lodgement record is accepted', (r.status === 200 || r.status === 201) && r.body?.ok === true, `status ${r.status}`);
    ok('…and it states LGERP did not transmit it', r.body?.transmittedByLgerp === false);
    ok('…and it echoes the reference the council supplied', r.body?.atoReceiptReference === 'ATO-RCPT-99001', r.body?.atoReceiptReference);
    const st = (await tdb.query(
      `SELECT status, status_detail, ato_receipt_reference AS ref, lodgement_channel AS chan, lodged_at FROM property.stp_pay_event WHERE id=$1`, [evId])).rows[0];
    ok('Status is recorded_lodged, never "lodged"', st.status === 'recorded_lodged', st.status);
    ok('The stored reference is exactly what the officer typed', st.ref === 'ATO-RCPT-99001', st.ref);
    ok('The channel is stored', st.chan === 'ato_online', st.chan);
    // lodged_at is a timestamptz, so pg hands back a Date. Compared as a calendar
    // day: the point is that it is the officer's back-dated day and not today.
    const lodgedDay = new Date(st.lodged_at).toISOString().slice(0, 10);
    ok('The lodgement date is the officer\'s date, not today', lodgedDay === '2026-07-06', lodgedDay);
    ok('The detail says LGERP did not transmit it', /did not transmit/i.test(st.status_detail || ''), st.status_detail);

    // Nothing in the register invents an identifier of its own.
    r = await api('GET', '/api/stp/events');
    reg2 = (r.body || []).find((e) => e.id === evId);
    ok('The register shows the real receipt', reg2?.atoReceiptReference === 'ATO-RCPT-99001', reg2?.atoReceiptReference);
    ok('The register exposes no submissionId field', !('submissionId' in (reg2 || {})), JSON.stringify(Object.keys(reg2 || {})));

    r = await api('POST', `/api/stp/events/${evId}/record-lodgement`,
      { atoReceiptReference: 'ATO-RCPT-99002', lodgementChannel: 'ato_online', lodgedOn: '2026-07-06' });
    ok('Recording a second lodgement over the first is rejected', r.status === 400, `status ${r.status}`);

    // The route that used to fabricate the id is gone, not merely unused: a
    // council upgrading from an older build must not find it still answering.
    r = await api('POST', `/api/stp/events/${evId}/lodge`);
    ok('The old /lodge route no longer exists', r.status === 404, `status ${r.status}`);

    // -----------------------------------------------------------------------
    section('5. Year-end finalisation declaration');
    r = await api('POST', '/api/stp/finalise', { financialYear: '2026-27' });
    ok('Finalise ok', (r.status === 200 || r.status === 201) && r.body?.isFinalisation === true, `status ${r.status}`);
    ok('Finalisation covers the paid employee', Number(r.body?.recordCount) >= 1, `got ${r.body?.recordCount}`);
    const finId = r.body?.id;
    r = await api('GET', `/api/stp/events/${finId}/payload`);
    ok('Finalisation payload flags the final event indicator', r.body?.finalEventIndicator === true);
    ok('Finalisation payload is a finalisation declaration', /Finalisation/.test(r.body?.messageType || ''), r.body?.messageType);
    r = await api('POST', '/api/stp/finalise', { financialYear: 'not-a-year' });
    ok('Bad financial year is rejected', r.status === 400, `status ${r.status}`);

    // -----------------------------------------------------------------------
    section('6. Guards');
    // preview requires an approved run
    const draftRun = (await tdb.query(`INSERT INTO property.pay_run (reference, period_start, period_end, status) VALUES ('PR-DRAFT', DATE '2026-05-01', DATE '2026-05-14', 'draft') RETURNING id`)).rows[0].id;
    r = await api('GET', `/api/stp/runs/${draftRun}/preview`);
    ok('Preview refuses an unapproved run', r.status === 400, `status ${r.status}`);
    const noAuth = await fetch(BASE + '/api/stp/events', { headers: { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' } });
    ok('STP requires authentication', noAuth.status === 401, `status ${noAuth.status}`);

    // The database refuses the old word outright. Every screen and route could be
    // rewritten and one forgotten UPDATE would put it back, so the constraint is
    // the last line rather than a convention.
    let refusedLodged = false;
    try { await tdb.query(`UPDATE property.stp_pay_event SET status='lodged' WHERE id=$1`, [evId]); }
    catch { refusedLodged = true; }
    ok('The database refuses to store the status "lodged"', refusedLodged);

    // And it refuses a lodgement with no receipt against it, which is precisely
    // the row the old code wrote thousands of times.
    let refusedBareLodgement = false;
    try {
      await tdb.query(
        `INSERT INTO property.stp_pay_event (financial_year, pay_date, event_type, payer_abn, payer_branch, bms_id, status)
         VALUES ('2026-27', DATE '2026-07-05', 'submit', '11111111111', '001', 'bms', 'recorded_lodged')`);
    } catch { refusedBareLodgement = true; }
    ok('The database refuses a recorded lodgement with no ATO receipt reference', refusedBareLodgement);

    // -----------------------------------------------------------------------
    section('7. Two officers at once');
    /*
     * ---- WHY THIS SECTION HOLDS A ROW OPEN --------------------------------
     *
     * Both defects below are races, and a race that is left to chance is a test
     * that passes on a fast machine and proves nothing. So the interleaving is
     * FORCED: this suite opens its own transaction, takes the pay event row
     * under `SELECT ... FOR UPDATE`, and only then fires the two requests. Both
     * of them get as far as their first write and stop there, held by this
     * suite, which is exactly the window a double-click lands in. Releasing the
     * row lets both continue, one after the other, every time.
     *
     * Run against the build before the fix, the first of these two sections
     * reported TWO successful lodgements of one pay event, and the register held
     * one officer's receipt reference beside the other's date.
     */
    const holdRow = async (sql, params) => {
      const holder = await tdb.connect();
      await holder.query('BEGIN');
      await holder.query(sql, params);
      return async () => { try { await holder.query('COMMIT'); } finally { holder.release(); } };
    };

    // ---- Recording a lodgement, twice, at the same moment -------------------
    // A fresh prepared event for the same run: the one above is recorded now.
    const raceEvId = (await api('POST', `/api/stp/runs/${runId}/prepare`)).body?.id;
    ok('A second prepare of a recorded run gives a new prepared event', !!raceEvId && raceEvId !== evId);

    let release = await holdRow(`SELECT id FROM property.stp_pay_event WHERE id=$1 FOR UPDATE`, [raceEvId]);
    const lodgeA = api('POST', `/api/stp/events/${raceEvId}/record-lodgement`,
      { atoReceiptReference: 'ATO-RCPT-AAAA', lodgementChannel: 'ato_online', lodgedOn: '2026-07-06', note: 'Recorded by officer A.' });
    const lodgeB = api('POST', `/api/stp/events/${raceEvId}/record-lodgement`,
      { atoReceiptReference: 'ATO-RCPT-BBBB', lodgementChannel: 'registered_agent', lodgedOn: '2026-07-08', note: 'Recorded by officer B.' });
    await sleep(700);   // both are now past the read and waiting on the write
    await release();
    const [la, lb] = await Promise.all([lodgeA, lodgeB]);

    const winners = [la, lb].filter((x) => x.status === 200 || x.status === 201);
    const losers = [la, lb].filter((x) => x.status === 400);
    ok('Exactly ONE of two simultaneous lodgement records is accepted',
      winners.length === 1 && losers.length === 1, `statuses ${la.status}/${lb.status}`);
    ok('…and the one that lost is told a lodgement is already recorded',
      /already been recorded/i.test(losers[0]?.body?.message || ''), losers[0]?.body?.message);

    const raced = (await tdb.query(
      `SELECT status, ato_receipt_reference AS ref, lodgement_channel AS chan, lodged_at, status_detail
         FROM property.stp_pay_event WHERE id=$1`, [raceEvId])).rows[0];
    /*
     * The point of the whole section, and the check below it is the one that
     * catches the real harm. Row locking means the second UPDATE lands whole, so
     * the register is at least internally consistent either way; what the old
     * code did was accept BOTH officers, tell both of them yes, and keep only
     * the second one's statement. The first officer walked away believing the
     * receipt reference they held was the one on the register, and it was not,
     * and nothing anywhere recorded that a second statement had replaced it.
     */
    const officer = raced.ref === 'ATO-RCPT-AAAA' ? 'A' : 'B';
    ok('Every field of the record belongs to the same officer',
      raced.ref === (officer === 'A' ? 'ATO-RCPT-AAAA' : 'ATO-RCPT-BBBB')
      && raced.chan === (officer === 'A' ? 'ato_online' : 'registered_agent')
      && new Date(raced.lodged_at).toISOString().slice(0, 10) === (officer === 'A' ? '2026-07-06' : '2026-07-08')
      && raced.status_detail.includes(`Recorded by officer ${officer}.`),
      `${raced.ref} / ${raced.chan} / ${raced.lodged_at} / ${raced.status_detail}`);
    ok('…and it is the statement of the officer the product told "yes"',
      winners[0]?.body?.atoReceiptReference === raced.ref,
      `told ${winners[0]?.body?.atoReceiptReference}, stored ${raced.ref}`);

    // ---- Preparing one pay run, twice, at the same moment -------------------
    // The backstop is the database's, because prepare() is DELETE-then-INSERT
    // and that only replaces the prior event while one caller is doing it.
    const idxRows = (await tdb.query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname='property' AND indexname='uq_stp_event_prepared_run'`)).rows;
    ok('At most one PREPARED pay event per pay run, enforced by the database', idxRows.length === 1);
    ok('…and only over prepared events, so a run can be prepared again after one is lodged',
      /status = 'prepared'/.test(idxRows[0]?.indexdef || ''), idxRows[0]?.indexdef);

    // A prepared event already on the run, which is the row both prepares will
    // try to DELETE first. Holding it is what parks them both in the same window.
    const seedPrepared = (await tdb.query(
      `INSERT INTO property.stp_pay_event (pay_run_id, financial_year, pay_date, event_type, payer_abn, payer_branch, bms_id, status)
       VALUES ($1,'2026-27', DATE '2026-07-05','submit','11111111111','001','bms','prepared') RETURNING id`, [runId])).rows[0].id;

    release = await holdRow(`SELECT id FROM property.stp_pay_event WHERE id=$1 FOR UPDATE`, [seedPrepared]);
    const prepA = api('POST', `/api/stp/runs/${runId}/prepare`);
    await sleep(150);
    const prepB = api('POST', `/api/stp/runs/${runId}/prepare`);
    await sleep(700);
    await release();
    const [pa, pb] = await Promise.all([prepA, prepB]);

    const preparedForRun = (await tdb.query(
      `SELECT id FROM property.stp_pay_event WHERE pay_run_id=$1 AND status='prepared'`, [runId])).rows;
    ok('Two simultaneous prepares of one pay run leave ONE prepared event',
      preparedForRun.length === 1, `${preparedForRun.length} prepared events`);
    ok('…and neither officer is shown a 500 or an index name',
      [pa, pb].every((x) => x.status < 500 && !/uq_stp_event|constraint/i.test(JSON.stringify(x.body || ''))),
      `statuses ${pa.status}/${pb.status}`);
    const refused = [pa, pb].find((x) => x.status === 400);
    if (refused) {
      ok('…and a refused prepare says in words that somebody else prepared the run',
        /already a prepared pay event/i.test(refused.body?.message || ''), refused.body?.message);
    } else {
      ok('…and both were accepted because the writes did not overlap', true);
    }

    // The index must not stand in the way of the year-end declarations, which
    // carry no pay run at all. NULLs are distinct in a unique index; this is
    // here so that stays true if anybody ever reaches for NULLS NOT DISTINCT.
    r = await api('POST', '/api/stp/finalise', { financialYear: '2026-27' });
    ok('A second finalisation declaration is still allowed (no pay run on it)',
      (r.status === 200 || r.status === 201) && r.body?.isFinalisation === true, `status ${r.status}`);

  } catch (e) {
    console.error('\nUnexpected error during tests:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally { try { await tdb.end(); } catch {} }

  console.log(`\n==================================================`);
  console.log(`  STP RESULT:  ${pass} passed,  ${fail} failed`);
  // Not "works end to end". LGERP does not lodge, so there is no end to end, and
  // a suite that says there is is how the fabricated submission id survived.
  if (fail === 0) console.log('  ✅  STP Phase 2 pay events are prepared correctly, and the product does not claim to have lodged them.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Fatal:', e); process.exit(2); });
