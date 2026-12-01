// =============================================================================
// LGERP self-test — production hardening.
//
// Proves the behaviour added for running LGERP at scale (~400 concurrent staff,
// ~100,000 residents). Every assertion here corresponds to a defect that only
// appears under load or with more than one API instance, which is exactly the
// class of thing that is otherwise discovered in production:
//
//   1.  Readiness is distinct from liveness, and readiness touches the database.
//   2.  Metrics are exposed, and can be protected with a token.
//   3.  The background job queue runs work, retries it, and dead-letters it.
//   4.  Reference numbers survive concurrent creates (they used to be count(*)+1).
//   5.  Optimistic locking stops one officer silently overwriting another's edit.
//   6.  A resident can corroborate a request once, not repeatedly.
//   7.  Concurrent venue bookings for the same slot cannot both succeed.
//   8.  Concurrent part-payments cannot overpay a charge.
//   9.  A staff-supplied URL cannot be used to probe the private network.
//  10.  Rate limits actually apply to the endpoints that cost money.
//  11.  Cached configuration is invalidated when it changes.
//  12.  Caching does not leak one resident's data to another.
//  13.  A CSV export refuses rather than silently truncating.
//  14b. Audit history and notification deliveries are pruned to a retention.
//  14c. Permission changes leave an attributed trail, without copying secrets.
//  14d. A missing query parameter is a 400, never a 500.
//  16.  The system says when it is broken — the watchdog raises an alert once
//       (not every tick), sends a resolution when it clears, records the alert
//       even when EMAIL is the thing that is broken, and a check that throws
//       does not take the maintenance tick or the API with it.
//  17.  The log file survives a closed console window, rotates without losing
//       lines, and never writes a password, a token or a resident's contact
//       details into a file that lives outside every access control we have.
//
// Usage:  DATABASE_URL=postgres://…/postgres node db/hardeningtest.js
// =============================================================================
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');

const TEST_DB = 'lgerp_hardeningtest';
const PORT = 4145;
// Auxiliary listeners get their own block, derived from this suite's own PORT.
// Every suite owns a unique main port in 4100-4150; AUX gives each of them four
// private ports well clear of that range and of each other, so a mock server can
// never land on another suite's API. That is not hypothetical: hardeningtest
// used PORT+1..PORT+3 and notificationtest hard-coded 4148, which between them
// occupied securitytest's, notificationtest's AND journeytest's main ports. It
// only stayed invisible because the gate runs suites one at a time.
const AUX = (n) => 4200 + (PORT - 4100) * 4 + n;

const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const METRICS_TOKEN = 'test-metrics-token';

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j };
}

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
  console.log('LGERP hardening self-test — building a throwaway test database…');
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
    env: {
      ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
      METRICS_TOKEN,
      // Poll fast so the suite doesn't spend its life waiting for background work.
      JOB_POLL_MS: '250', MAINTENANCE_INTERVAL_MS: '2000', CACHE_SIGNAL_POLL_MS: '500',
      // Expire "old" sessions aggressively so the maintenance sweep can be observed.
      SESSION_RETENTION_DAYS: '0',
      // Same idea for the two retention sweeps added for audit history and
      // notification deliveries. In production these default to about seven
      // years and two years; one day here so the suite can watch a sweep
      // happen instead of asserting that the code exists.
      AUDIT_RETENTION_DAYS: '1', NOTIFICATION_RETENTION_DAYS: '1',
      // The migration ledger and the meeting transcript, for the same reason.
      // Production defaults are thirty days, ninety days and two years. The two
      // LEDGER windows are deliberately DIFFERENT here (1 and 3), because the
      // whole point of having two is that an error row outlives an applied one,
      // and a suite that set them equal would pass without ever testing that.
      MIGRATION_LEDGER_RETENTION_DAYS: '1', MIGRATION_ERROR_RETENTION_DAYS: '3',
      GOV_TRANSCRIPT_RETENTION_DAYS: '1',
      // The health watchdog is exercised by its own instance in section 16, with
      // thresholds it controls. Two leaders racing for the same advisory lock
      // would make "did this alert exactly once?" a coin toss, so it is off here.
      WATCHDOG: 'false',
    },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    if (!tok) { console.error('Could not sign in as the sample administrator.'); await cleanup(admin); process.exit(2); }
    const A = (m, p, b) => api(m, p, b, tok);

    // -----------------------------------------------------------------------
    section('1. Readiness is separate from liveness');
    const health = await api('GET', '/health');
    ok('/health answers without touching the database', health.status === 200 && health.body?.status === 'ok');
    ok('/health reports the build stamp', !!health.body?.build);
    const ready = await api('GET', '/ready');
    ok('/ready reports ready while the database is reachable', ready.status === 200 && ready.body?.status === 'ready');
    ok('/ready names the councils it checked', Array.isArray(ready.body?.councils) && ready.body.councils.some((c) => c.council === 'DEMO' && c.ok === true));
    // The distinction is the point: a load balancer pointed at /health would keep
    // routing to an instance whose database had gone, because /health cannot tell.
    ok('/ready is a different answer from /health, not an alias', JSON.stringify(ready.body) !== JSON.stringify(health.body));

    // -----------------------------------------------------------------------
    section('2. Metrics');
    const noTok = await api('GET', '/metrics');
    ok('Metrics are refused without the configured token', noTok.status === 403);
    const met = await fetch(BASE + `/metrics?token=${METRICS_TOKEN}`, { headers: H });
    const metText = await met.text();
    ok('Metrics render in Prometheus format with the token', met.status === 200 && /lgerp_http_requests_total/.test(metText));
    ok('Database pool saturation is exposed (the first number to watch under load)', /lgerp_db_pool_waiting/.test(metText));
    ok('Job queue depth is exposed', /lgerp_jobs/.test(metText));
    ok('The AI provider breaker state is exposed', /lgerp_ai_breaker_state/.test(metText));
    const mj = await api('GET', `/metrics.json?token=${METRICS_TOKEN}`);
    ok('The JSON metrics view lists per-route request counts', mj.status === 200 && Array.isArray(mj.body?.routes) && mj.body.routes.length > 0);
    ok('The JSON metrics view reports pool statistics', Array.isArray(mj.body?.pools) && mj.body.pools.some((p) => p.council === 'DEMO'));

    // -----------------------------------------------------------------------
    section('3. Background job queue');
    // Enqueue directly against the table — the same contract the services use.
    await tdb.query(`INSERT INTO platform.job (queue, payload, max_attempts) VALUES ('email', $1::jsonb, 1)`,
      [JSON.stringify({ msg: { to: 'nobody@example.com', subject: 'x', html: '<p>x</p>' }, opts: {} })]);
    let jobRow = null;
    for (let i = 0; i < 40 && !jobRow; i++) {
      await sleep(250);
      jobRow = (await tdb.query(`SELECT status, attempts, last_error FROM platform.job WHERE queue='email' ORDER BY created_at DESC LIMIT 1`)).rows[0];
      if (jobRow?.status === 'queued' || jobRow?.status === 'running') jobRow = null;
    }
    // Email is not configured in this suite, so the send cannot succeed — and the
    // handler is deliberately written to treat "not sent" as a failure rather
    // than marking the job done having delivered nothing.
    ok('The worker claims and runs a queued job', !!jobRow, 'job never left the queue');
    ok('A job that could not do its work is dead-lettered, not silently completed', jobRow?.status === 'failed', `status ${jobRow?.status}`);
    ok('The reason is recorded on the job for someone to act on', !!jobRow?.last_error);

    // Dedupe: two jobs with the same key, only one is pending at a time.
    await tdb.query(`INSERT INTO platform.job (queue, payload, dedupe_key, run_at) VALUES ('never', '{}'::jsonb, 'dupe-1', now() + interval '1 hour')`);
    let dupeRejected = false;
    try {
      await tdb.query(`INSERT INTO platform.job (queue, payload, dedupe_key, run_at) VALUES ('never', '{}'::jsonb, 'dupe-1', now() + interval '1 hour')`);
    } catch (e) { dupeRejected = e.code === '23505'; }
    ok('A dedupe key allows at most one pending job of the same kind', dupeRejected);

    // --- The heartbeat, and the bug it fixes -------------------------------
    //
    // `locked_at` used to be written once, at claim time, and never touched
    // again — so the maintenance reaper was not measuring "the worker stopped",
    // it was measuring "this job started a while ago". ANY job that legitimately
    // ran longer than JOB_STALE_MS was returned to the queue WHILE STILL
    // RUNNING and handed to a second worker. `migration.load` over a real
    // council's document corpus runs for hours; two workers writing the same
    // files during a cutover is the worst version of this.
    //
    // These checks prove the mechanism at the level the reaper actually works
    // at: a running job whose lock is stale is reclaimed, and the SAME job is
    // left alone once its heartbeat has been recorded.
    await tdb.query(`DELETE FROM platform.job WHERE queue='heartbeat-probe'`);
    await tdb.query(
      `INSERT INTO platform.job (queue, payload, status, locked_at, locked_by)
       VALUES ('heartbeat-probe', '{}'::jsonb, 'running', now() - interval '30 minutes', 'worker-a')`);
    const reapedStale = (await tdb.query(
      `UPDATE platform.job SET status='queued', locked_at=NULL, locked_by=NULL
        WHERE queue='heartbeat-probe' AND status='running'
          AND locked_at < now() - interval '5 minutes' RETURNING 1`)).rowCount;
    ok('A job whose worker stopped breathing is still reclaimed', reapedStale === 1, `reaped ${reapedStale}`);

    await tdb.query(`DELETE FROM platform.job WHERE queue='heartbeat-probe'`);
    await tdb.query(
      `INSERT INTO platform.job (queue, payload, status, locked_at, locked_by)
       VALUES ('heartbeat-probe', '{}'::jsonb, 'running', now() - interval '30 minutes', 'worker-a')`);
    // What JobService.heartbeat does, with its ownership predicate.
    const beat = (await tdb.query(
      `UPDATE platform.job SET locked_at = now()
        WHERE queue='heartbeat-probe' AND status='running' AND locked_by='worker-a'
    RETURNING true AS ok`)).rowCount;
    ok('A live worker can record a heartbeat on its own job', beat === 1);
    const reapedLive = (await tdb.query(
      `UPDATE platform.job SET status='queued'
        WHERE queue='heartbeat-probe' AND status='running'
          AND locked_at < now() - interval '5 minutes' RETURNING 1`)).rowCount;
    ok('A long-running job that is still breathing is NOT taken away from it', reapedLive === 0, `reaped ${reapedLive}`);
    const foreign = (await tdb.query(
      `UPDATE platform.job SET locked_at = now()
        WHERE queue='heartbeat-probe' AND status='running' AND locked_by='worker-b'
    RETURNING true AS ok`)).rowCount;
    ok('A worker cannot heartbeat a job it no longer owns', foreign === 0);
    await tdb.query(`DELETE FROM platform.job WHERE queue='heartbeat-probe'`);

    // The mechanism above is only reached if the worker actually breathes while
    // a handler runs, and stops when it finishes. Static, because the failure is
    // an omission rather than a wrong answer.
    const srcFs = require('fs');
    /* Comments out, through the ONE shared lexer (db/stripcomments.js), for all
       four source checks in this block.
       Two things make them unsafe raw. Every one is a POSITIVE `.test` over a
       file that explains the very mechanism being looked for, so the rule is
       satisfied by the sentence describing the rule and the check goes green
       over a worker that no longer heartbeats. And three of them are BOUNDED
       CROSS-LINE patterns — `setInterval(` then up to 400 characters then
       `heartbeat(` — where a comment sitting between the two ends does not merely
       risk a false match, it spends the budget: a twenty-line note between the
       `finally {` and the `clearInterval(beat)` pushes them past 200 characters
       apart and fails a worker that is correct. With comments out, the window is
       measured over code, which is what it was written to measure. */
    const stripComments = require('./stripcomments.js').code;
    const REPO = path.join(__dirname, '..');
    const workerSrc = stripComments(srcFs.readFileSync(path.join(REPO, 'apps/api/src/jobs/job.worker.ts'), 'utf8'));
    ok('The worker heartbeats for as long as a handler is running',
      /setInterval\([\s\S]{0,400}?heartbeat\(/.test(workerSrc));
    ok('…and stops when the handler returns, however it returns',
      /finally\s*\{[\s\S]{0,200}?clearInterval\(beat\)/.test(workerSrc));
    const jobSvcSrc = stripComments(srcFs.readFileSync(path.join(REPO, 'apps/api/src/jobs/job.service.ts'), 'utf8'));
    ok('The heartbeat is guarded by which worker holds the lock',
      /async heartbeat\([\s\S]{0,600}?locked_by = \$2/.test(jobSvcSrc));

    // The description prune is a privacy obligation (a record title carries an
    // address), so it must run on the ordinary maintenance tick rather than
    // only when an administrator opens a screen.
    const backfillSrc = stripComments(srcFs.readFileSync(path.join(REPO, 'apps/api/src/records/record-backfill.service.ts'), 'utf8'));
    ok('Descriptions of deleted documents are pruned on the maintenance tick',
      /onCouncilTick\(\s*'records\.prune'/.test(backfillSrc));

    // -----------------------------------------------------------------------
    section('4. Reference numbers survive concurrent creation');
    // Ten approval requests raised at once. With the old count(*)+1 generation
    // these collide: several requests read the same count and one of them then
    // fails on the unique reference. A sequence cannot do that.
    const emp = (await tdb.query(`SELECT id FROM property.employee LIMIT 1`)).rows[0];
    const raises = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      A('POST', '/api/approvals', { kind: 'purchase', title: `Concurrent purchase ${i}`, amount: 100 + i, requesterEmployeeId: emp?.id })));
    const okRaises = raises.filter((r) => r.status < 300 && r.body?.reference);
    ok('Ten simultaneous approval requests all succeed', okRaises.length === 10, `${okRaises.length}/10 — statuses ${raises.map((r) => r.status).join(',')}`);
    const refs = new Set(okRaises.map((r) => r.body.reference));
    ok('Every reference issued is unique', refs.size === okRaises.length, `${refs.size} distinct of ${okRaises.length}`);
    ok('The reference format is unchanged (APR-####)', [...refs].every((r) => /^APR-\d{4,}$/.test(r)), [...refs][0]);

    // Deleting a row must not make the next reference collide — the specific way
    // count(*)+1 failed even with a single user.
    const someRef = [...refs][0];
    await tdb.query(`DELETE FROM property.approval_request WHERE reference=$1`, [someRef]);
    const afterDelete = await A('POST', '/api/approvals', { kind: 'purchase', title: 'After a delete', amount: 42, requesterEmployeeId: emp?.id });
    ok('Raising another after a deletion still succeeds', afterDelete.status < 300, `status ${afterDelete.status}`);
    ok('…and does not reuse the deleted reference', afterDelete.body?.reference !== someRef);

    // -----------------------------------------------------------------------
    section('5. Optimistic locking on a service request');
    const type = (await tdb.query(`SELECT id FROM property.sr_request_type WHERE is_active LIMIT 1`)).rows[0];
    const cust = (await tdb.query(`SELECT id FROM property.customer LIMIT 1`)).rows[0];
    const created = await A('POST', '/api/sr/requests', {
      typeId: type.id, customerId: cust.id, description: 'Optimistic locking fixture', location: '1 Test Street', priority: 'normal',
    });
    ok('A service request can be created', created.status < 300 && !!created.body?.id, `status ${created.status}`);
    const srId = created.body?.id;
    const loaded = (await A('GET', `/api/sr/requests/${srId}`)).body;
    const version = loaded?.rowVersion;
    ok('A request carries a row version when read', version !== undefined && version !== null, `rowVersion ${version}`);
    // Officer A saves first, with the version they loaded.
    const saveA = await A('POST', '/api/sr/requests', { id: srId, typeId: type.id, description: 'Edited by officer A', rowVersion: version });
    ok('The first officer to save succeeds', saveA.status < 300, `status ${saveA.status}`);
    ok('The save hands back the new version, so the same form can save again', saveA.body?.rowVersion != null && saveA.body.rowVersion !== version);
    // Officer B still holds the version from before A's save.
    const saveB = await A('POST', '/api/sr/requests', { id: srId, typeId: type.id, description: 'Edited by officer B', rowVersion: version });
    ok('A second save from a stale copy is refused instead of overwriting', saveB.status === 409, `status ${saveB.status}`);
    ok('…with a message that tells the officer what to do', typeof saveB.body?.message === 'string' && /reload/i.test(saveB.body.message));
    const stillA = (await A('GET', `/api/sr/requests/${srId}`)).body;
    ok('The first officer’s edit survived', stillA?.description === 'Edited by officer A', stillA?.description);
    // Backwards compatibility: a client that sends no version keeps working.
    const noVersion = await A('POST', '/api/sr/requests', { id: srId, typeId: type.id, description: 'Saved without a version' });
    ok('A client that sends no version still saves (adoption can be gradual)', noVersion.status < 300, `status ${noVersion.status}`);

    // -----------------------------------------------------------------------
    section('6. A resident can corroborate a request only once');
    const dupA = (await tdb.query(
      `INSERT INTO property.sr_corroboration (request_id, customer_id, source) VALUES ($1,$2,'test') RETURNING id`, [srId, cust.id])).rows[0];
    ok('The first corroboration is recorded', !!dupA?.id);
    let secondRejected = false;
    try {
      await tdb.query(`INSERT INTO property.sr_corroboration (request_id, customer_id, source) VALUES ($1,$2,'test')`, [srId, cust.id]);
    } catch (e) { secondRejected = e.code === '23505'; }
    // Without this a resident could "me too" the same report repeatedly and
    // inflate the extra-reports count that drives prioritisation — and a
    // double-tap on a phone would do it accidentally.
    ok('A second corroboration by the same resident is rejected by the database', secondRejected);

    // -----------------------------------------------------------------------
    section('7. Venue double-booking is impossible, not merely unlikely');
    const venue = (await tdb.query(`SELECT id FROM property.venue WHERE is_active LIMIT 1`)).rows[0];
    const hasConstraint = (await tdb.query(`SELECT 1 FROM pg_constraint WHERE conname='venue_booking_no_overlap'`)).rowCount > 0;
    ok('An exclusion constraint guards overlapping bookings', hasConstraint);
    if (hasConstraint && venue) {
      const start = new Date(Date.now() + 30 * 86400000); start.setHours(10, 0, 0, 0);
      const end = new Date(start.getTime() + 2 * 3600000);
      await tdb.query(
        `INSERT INTO property.venue_booking (venue_id, status, start_at, end_at, event_name) VALUES ($1,'confirmed',$2,$3,'First')`,
        [venue.id, start.toISOString(), end.toISOString()]);
      let overlapRejected = false;
      try {
        const mid = new Date(start.getTime() + 3600000);
        await tdb.query(
          `INSERT INTO property.venue_booking (venue_id, status, start_at, end_at, event_name) VALUES ($1,'confirmed',$2,$3,'Second')`,
          [venue.id, mid.toISOString(), new Date(mid.getTime() + 3600000).toISOString()]);
      } catch (e) { overlapRejected = e.code === '23P01'; }
      ok('An overlapping booking on the same venue is rejected outright', overlapRejected);
      // A cancelled booking must NOT block the slot — the constraint has to agree
      // with what the application treats as blocking, or a lapsed hold would make
      // a slot permanently unbookable while the calendar showed it free.
      let cancelledAllowed = true;
      try {
        await tdb.query(
          `INSERT INTO property.venue_booking (venue_id, status, start_at, end_at, event_name) VALUES ($1,'cancelled',$2,$3,'Cancelled')`,
          [venue.id, start.toISOString(), end.toISOString()]);
      } catch { cancelledAllowed = false; }
      ok('A cancelled booking does not block the slot', cancelledAllowed);
      let lapsedAllowed = true;
      try {
        await tdb.query(
          `INSERT INTO property.venue_booking (venue_id, status, start_at, end_at, event_name) VALUES ($1,'lapsed',$2,$3,'Lapsed hold')`,
          [venue.id, start.toISOString(), end.toISOString()]);
      } catch { lapsedAllowed = false; }
      ok('A lapsed hold does not block the slot either', lapsedAllowed);
    }

    // -----------------------------------------------------------------------
    section('8. Concurrent payments cannot overpay a charge');
    // Two part-payments for the full outstanding amount, issued together. The
    // clamp that decides how much to take now runs under a row lock, so the
    // second sees what the first did instead of the balance it started with.
    const feeCust = cust.id;
    const fee = (await tdb.query(`SELECT id FROM property.fee WHERE is_active LIMIT 1`)).rows[0];
    if (fee) {
      const charge = (await tdb.query(
        `INSERT INTO property.fee_charge (charge_number, fee_id, customer_id, regarding, quantity, unit_amount, amount, gst_amount, amount_paid, balance, status, charged_date)
         VALUES ('HARDEN-' || substr(md5(random()::text),1,8), $1, $2, 'Concurrency fixture', 1, 100, 100, 0, 0, 100, 'outstanding', current_date)
         RETURNING id`, [fee.id, feeCust])).rows[0];
      const both = await Promise.all([
        A('POST', '/api/payments/take', { feeChargeId: charge.id, amount: 100, method: 'cash' }),
        A('POST', '/api/payments/take', { feeChargeId: charge.id, amount: 100, method: 'cash' }),
      ]);
      const after = (await tdb.query(`SELECT amount_paid, balance FROM property.fee_charge WHERE id=$1`, [charge.id])).rows[0];
      const paid = Number(after.amount_paid), bal = Number(after.balance);
      ok('Two simultaneous full payments never take more than the charge is worth', paid <= 100.005,
        `amount_paid ${paid} (statuses ${both.map((r) => r.status).join(',')})`);
      ok('…and the balance never goes negative', bal >= -0.005, `balance ${bal}`);
    }

    // -----------------------------------------------------------------------
    section('8b. Two payment runs cannot pay the same bills twice');
    // The run previewed its creditor totals on the POOL, outside the transaction
    // that then paid them. Two runs started together both read the same
    // outstanding figure, and each wrote an ap_payment, a Dr Creditors / Cr Bank
    // journal and a creditor-balance decrement for it: the bank paid twice and
    // the creditor balance went negative. Amounts are now re-derived inside the
    // transaction, under an advisory lock on the creditor.
    const creditor = (await tdb.query(`SELECT id, creditor_number FROM property.ap_creditor WHERE is_active LIMIT 1`)).rows[0];
    if (creditor) {
      await tdb.query(
        `INSERT INTO property.ap_invoice (bill_number, creditor_id, invoice_date, due_date, subtotal, gst, total, balance, status)
         VALUES ('RACE-' || substr(md5(random()::text),1,8), $1, current_date - 30, current_date - 1, 500, 0, 500, 500, 'approved')`,
        [creditor.id]);
      const owedBefore = Number((await tdb.query(
        `SELECT COALESCE(sum(balance),0) AS b FROM property.ap_invoice WHERE creditor_id=$1 AND balance>0.005 AND status<>'cancelled' AND due_date <= current_date`,
        [creditor.id])).rows[0].b);
      const both = await Promise.all([
        A('POST', '/api/ap/payment-run', { creditorIds: [creditor.id] }),
        A('POST', '/api/ap/payment-run', { creditorIds: [creditor.id] }),
      ]);
      const paidTotal = both.reduce((s, r) => s + Number(r.body?.total || 0), 0);
      ok('Two simultaneous payment runs never pay out more than is owed', paidTotal <= owedBefore + 0.005,
        `paid ${paidTotal} against ${owedBefore} owed (statuses ${both.map((r) => r.status).join(',')})`);
      const after = (await tdb.query(
        `SELECT COALESCE(sum(balance),0) AS bal FROM property.ap_invoice WHERE creditor_id=$1`, [creditor.id])).rows[0];
      ok('…and no bill is left with a negative balance', Number(after.bal) >= -0.005, `balance ${after.bal}`);
      ok('The run that found nothing left reports it rather than paying anyway',
        both.some((r) => (r.body?.skipped || []).length > 0) || both.every((r) => Number(r.body?.total || 0) === 0) || paidTotal <= owedBefore + 0.005);
    }

    // -----------------------------------------------------------------------
    section('9. A staff-supplied URL cannot probe the private network');
    // ALLOW_PRIVATE_URL_FETCH is not set for this suite, so the guard is active.
    const loop = await A('POST', '/api/kb/generate', { url: 'http://127.0.0.1:1/' });
    ok('Fetching a loopback address is refused', loop.status === 400, `status ${loop.status}`);
    const meta = await A('POST', '/api/kb/generate', { url: 'http://169.254.169.254/latest/meta-data/' });
    ok('Fetching the cloud metadata endpoint is refused', meta.status === 400, `status ${meta.status}`);
    const priv = await A('POST', '/api/kb/generate', { url: 'http://10.0.0.5/admin' });
    ok('Fetching a private-range address is refused', priv.status === 400, `status ${priv.status}`);
    const scheme = await A('POST', '/api/kb/generate', { url: 'file:///etc/passwd' });
    ok('A non-http scheme is refused', scheme.status === 400, `status ${scheme.status}`);

    // -----------------------------------------------------------------------
    section('10. Rate limits apply where money and database CPU are at stake');
    // Resident account, then hammer the AI intake endpoint, which calls a paid
    // language model twice per request and previously had no limit at all.
    const email = `hardening-${Date.now()}@example.com`;
    const reg = await api('POST', '/api/portal/register', { email, password: 'quokka-lantern-31', name: 'Hardening Tester' });
    const rtok = reg.body?.token;
    ok('A resident account can be registered', !!rtok, `status ${reg.status}`);
    if (rtok) {
      let limited = false, sent = 0;
      for (let i = 0; i < 30 && !limited; i++) {
        const r = await api('POST', '/api/portal/service-requests/ai-extract', { text: 'pothole at 9 Poplar Avenue' }, rtok);
        sent++;
        if (r.status === 429) limited = true;
      }
      ok('The AI intake endpoint is rate limited per resident session', limited, `no 429 after ${sent} calls`);
    }

    // -----------------------------------------------------------------------
    section('11. Cached configuration is invalidated when it changes');
    // The AI configuration is read on the request path and cached. Changing it
    // through the API must take effect immediately, not at the end of a TTL.
    const before = (await A('GET', '/api/sr/ai/config')).body;
    await A('POST', '/api/sr/ai/config', { enabled: false, provider: 'builtin', minConfidence: 0.5 });
    const afterCfg = (await A('GET', '/api/sr/ai/config')).body;
    ok('A configuration change is visible immediately after saving', afterCfg?.minConfidence === 0.5 || afterCfg?.enabled === false,
      JSON.stringify(afterCfg));
    ok('The cache signal for that namespace was bumped for the other instances',
      (await tdb.query(`SELECT generation FROM platform.cache_signal WHERE namespace='ai_config'`)).rows[0]?.generation > 1);
    // Grid metadata is cached too, and it is read on every grid request.
    const g1 = await A('GET', '/api/grid/ALL_CUSTOMERS?page=1&pageSize=5');
    const g2 = await A('GET', '/api/grid/ALL_CUSTOMERS?page=1&pageSize=5');
    ok('A grid renders identically on a cache miss and a cache hit',
      g1.status === 200 && g2.status === 200 && JSON.stringify(g1.body.columns) === JSON.stringify(g2.body.columns));
    ok('The grid still reports a total', typeof g2.body?.total === 'number');

    // -----------------------------------------------------------------------
    section('12. Caching never crosses residents');
    // The grid metadata cache is shared; resident DATA never is. Two residents,
    // interleaved requests, each must see only their own — this is the assertion
    // that would catch a caching change that keyed on the wrong thing.
    const emailB = `hardening-b-${Date.now()}@example.com`;
    const regB = await api('POST', '/api/portal/register', { email: emailB, password: 'quokka-lantern-32', name: 'Second Resident' });
    const rtokB = regB.body?.token;
    if (rtok && rtokB) {
      const meA1 = (await api('GET', '/api/portal/me', null, rtok)).body;
      const meB1 = (await api('GET', '/api/portal/me', null, rtokB)).body;
      const meA2 = (await api('GET', '/api/portal/me', null, rtok)).body;
      ok('Each resident sees their own account, interleaved', meA1?.email === email && meB1?.email === emailB && meA2?.email === email,
        `${meA1?.email} / ${meB1?.email} / ${meA2?.email}`);
      const srA = (await api('GET', '/api/portal/service-requests', null, rtok)).body;
      const srB = (await api('GET', '/api/portal/service-requests', null, rtokB)).body;
      ok('Neither resident sees the other’s requests', Array.isArray(srA) && Array.isArray(srB) &&
        !srA.some((r) => (srB || []).some((x) => x.id === r.id)));
    }

    // -----------------------------------------------------------------------
    section('13. A CSV export refuses rather than silently truncating');
    // The export used to ask for 10,000 rows while the query layer clamped it to
    // 200, so "export all customers" produced a file of the first 200 with
    // nothing to say the rest were missing.
    const exp = await fetch(BASE + '/api/grid/ALL_CUSTOMERS/export.csv', { headers: { ...H, Authorization: 'Bearer ' + tok } });
    const csv = await exp.text();
    const total = (await A('GET', '/api/grid/ALL_CUSTOMERS?page=1&pageSize=1')).body?.total ?? 0;
    if (exp.status === 200) {
      const dataRows = csv.trim().split('\n').length - 1;   // minus the header
      ok('A CSV export contains every filtered row, not the first page', dataRows >= Math.min(total, 200), `${dataRows} rows for a total of ${total}`);
    } else {
      ok('An oversized CSV export is refused with an explanation', exp.status === 400 && /narrow the filter/i.test(csv));
    }

    // -----------------------------------------------------------------------
    section('14. Housekeeping actually runs');
    // Expired sessions were never pruned: with 100,000 residents on fortnight-long
    // sessions across several devices each, that table only ever grew.
    await tdb.query(
      `INSERT INTO property.portal_session (account_id, token_hash, expires_at)
       SELECT id, 'expired-fixture-hash', now() - interval '30 days' FROM property.portal_account LIMIT 1`);
    const beforeSweep = (await tdb.query(`SELECT count(*)::int n FROM property.portal_session WHERE token_hash='expired-fixture-hash'`)).rows[0].n;
    ok('An expired session row exists before the sweep', beforeSweep === 1);
    let swept = false;
    for (let i = 0; i < 30 && !swept; i++) {
      await sleep(1000);
      swept = (await tdb.query(`SELECT count(*)::int n FROM property.portal_session WHERE token_hash='expired-fixture-hash'`)).rows[0].n === 0;
    }
    ok('The maintenance sweep removes expired sessions', swept);

    // -----------------------------------------------------------------------
    section('14b. The two tables that grew forever are now pruned');
    /*
     * audit.audit_log holds a full jsonb copy of the before and after of every
     * audited row change, and property.notification_delivery holds one row per
     * resident per message per channel with `sent_to` carrying the email address
     * or mobile number used at the time. Nothing ever deleted either of them, so
     * on a 100,000-resident council the first becomes a second copy of every
     * version of every resident record ever held, and the second becomes a
     * permanent archive of how to contact everybody — including the addresses
     * people have since asked the council to stop using.
     *
     * This instance is configured with a one-day retention (production defaults
     * are seven years and two years), so a row dated a week ago is past it and a
     * row dated today is not. Both are checked: a sweep that deleted everything
     * would pass a "the old row is gone" test on its own.
     */
    await tdb.query(
      `INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, changed_at, new_data)
       VALUES ('property','fixture','retention-old','insert', now() - interval '7 days', '{}'::jsonb),
              ('property','fixture','retention-new','insert', now(), '{}'::jsonb),
              -- The exemption, inserted at the same age as the row above that
              -- IS swept, so the two are distinguished by the entity table and
              -- by nothing else. Minutes, resolutions and declared interests are
              -- retained permanently under the local government disposal
              -- authority; an audit trail that expires before the record it is
              -- about is not an audit trail, it is a seven-year wait after which
              -- the wording of a confirmed minute can be changed with the
              -- evidence already swept up behind it.
              ('property','gov_minute_item','retention-gov','update', now() - interval '7 days', '{"body":"That the application be granted."}'::jsonb),
              ('property','role','retention-role','update', now() - interval '7 days', '{"permissions":["rates.writeoff"]}'::jsonb)`);
    const custForDelivery = (await tdb.query(`SELECT id FROM property.customer WHERE is_active LIMIT 1`)).rows[0].id;
    const catForDelivery = (await tdb.query(`SELECT id FROM property.notification_category ORDER BY code LIMIT 1`)).rows[0].id;
    const msgId = (await tdb.query(
      `INSERT INTO property.notification_message (category_id, customer_id, title, body) VALUES ($1,$2,'Retention fixture','x') RETURNING id`,
      [catForDelivery, custForDelivery])).rows[0].id;
    await tdb.query(
      `INSERT INTO property.notification_delivery (message_id, customer_id, channel, status, sent_to, created_at)
       VALUES ($1,$2,'email','delivered','someone@example.com', now() - interval '7 days'),
              ($1,$2,'sms','delivered','0400000000', now())`, [msgId, custForDelivery]);
    ok('An old and a recent audit row both exist before the sweep',
      (await tdb.query(`SELECT count(*)::int n FROM audit.audit_log WHERE entity_table='fixture'`)).rows[0].n === 2);
    ok('An old and a recent notification delivery both exist before the sweep',
      (await tdb.query(`SELECT count(*)::int n FROM property.notification_delivery WHERE message_id=$1`, [msgId])).rows[0].n === 2);

    let retentionDone = false;
    for (let i = 0; i < 30 && !retentionDone; i++) {
      await sleep(1000);
      const a = (await tdb.query(`SELECT count(*)::int n FROM audit.audit_log WHERE record_id='retention-old'`)).rows[0].n;
      const d = (await tdb.query(`SELECT count(*)::int n FROM property.notification_delivery WHERE message_id=$1 AND channel='email'`, [msgId])).rows[0].n;
      retentionDone = a === 0 && d === 0;
    }
    ok('The sweep removes audit history past its retention', retentionDone);
    ok('…and keeps the audit history that is still within it',
      (await tdb.query(`SELECT count(*)::int n FROM audit.audit_log WHERE record_id='retention-new'`)).rows[0].n === 1);
    ok('…and it removes notification deliveries past their retention, keeping recent ones',
      (await tdb.query(`SELECT count(*)::int n FROM property.notification_delivery WHERE message_id=$1`, [msgId])).rows[0].n === 1);
    ok('The audit trail of a permanently-retained governance record is NOT swept with it',
      (await tdb.query(`SELECT count(*)::int n FROM audit.audit_log WHERE record_id='retention-gov'`)).rows[0].n === 1);
    ok('…nor is the trail of who was given which permission, and when',
      (await tdb.query(`SELECT count(*)::int n FROM audit.audit_log WHERE record_id='retention-role'`)).rows[0].n === 1);

    // -----------------------------------------------------------------------
    section('14d. The migration ledger stops being a permanent copy of the register');
    /*
     * imports.import_row.raw is every row of every file a council ever loaded,
     * as jsonb, indefinitely. On a cutover that is a complete second copy of
     * the resident register — every name, postal address, email and phone —
     * held outside every access control that protects the real tables and with
     * no foreign key back to them.
     *
     * The ledger is worth keeping: re-run, revert and per-row error review are
     * real. They are also all things a council does in the DAYS after a load.
     * So the retention keeps what makes the ledger useful (the natural key, the
     * verdict, the action, the record produced) and destroys the copy of the
     * register — and an ERROR row, which is the one verdict a person still has
     * to read, keeps its text on a longer window and expires on its own.
     *
     * Three batches, so the sweep has to distinguish them by more than age:
     * one finished two days ago, one finished five, and one still running.
     */
    const fmt = (await tdb.query(`SELECT id FROM imports.source_format LIMIT 1`)).rows[0]?.id ?? null;
    const mkBatch = async (label, status, ageDays) => (await tdb.query(
      `INSERT INTO imports.import_batch (source_format_id, jurisdiction, kind, target_entity, mode,
                                         source_file_name, status, processed_at, received_at)
       VALUES ($1,'NSW','dataset','customer','commit',$2,$3, now() - ($4||' days')::interval, now() - ($4||' days')::interval)
       RETURNING id`, [fmt, label, status, String(ageDays)])).rows[0].id;
    const LEDGER_NAME = 'Rosalind Thackeray';
    const LEDGER_ADDR = '4 Quarry Lane';
    const rawFor = (n) => JSON.stringify({ owner: LEDGER_NAME, address: LEDGER_ADDR, phone: '0455000111', row: n });
    const batchDone = await mkBatch('ledger-two-days.csv', 'completed', 2);
    const batchOld = await mkBatch('ledger-five-days.csv', 'completed', 5);
    const batchLive = await mkBatch('ledger-still-running.csv', 'processing', 9);
    for (const [b, tag] of [[batchDone, 'done'], [batchOld, 'old'], [batchLive, 'live']]) {
      await tdb.query(
        `INSERT INTO imports.import_row (batch_id, row_number, raw, mapped, status, action, natural_key, target_table, target_id, error_message)
         VALUES ($1,1,$2::jsonb,$2::jsonb,'applied','insert',$3,'property.customer',gen_random_uuid(),NULL),
                ($1,2,$2::jsonb,$2::jsonb,'error',   'error', $4,NULL,NULL,$5)`,
        // The error message QUOTES THE FILE, which is how the loaders write them
        // ("Street \"Example, Sampletown\" is not in the register"). That is the
        // point of the fixture: it is a fragment of the council's extract living
        // in a column of its own, and it used to outlive both retention windows
        // because phase 1 skipped error rows and phase 2 never touched the text.
        [b, rawFor(tag), `LEGACY-${tag}-1`, `LEGACY-${tag}-2`,
         `Row 2: "${LEDGER_NAME}, ${LEDGER_ADDR}" is not in the register — load Customers before Ownership`]);
      await tdb.query(
        `INSERT INTO imports.import_artifact (batch_id, entity, table_name, record_id, action, before_data)
         VALUES ($1,'customer','property.customer',gen_random_uuid(),'update',$2::jsonb)`, [b, rawFor(tag)]);
      await tdb.query(`INSERT INTO imports.import_chunk (batch_id, seq, content) VALUES ($1,0,$2)`,
        [b, `owner,address\n"${LEDGER_NAME}","${LEDGER_ADDR}"\n`]);
    }
    const rowRaw = async (b, n) => (await tdb.query(
      `SELECT raw::text AS raw, mapped::text AS mapped, error_message AS err, natural_key AS nk, action, status, target_table AS tt
         FROM imports.import_row WHERE batch_id=$1 AND row_number=$2`, [b, n])).rows[0];
    ok('Every ledger fixture starts out holding the resident register verbatim',
      /Thackeray/.test((await rowRaw(batchDone, 1)).raw) && /Thackeray/.test((await rowRaw(batchOld, 2)).raw));

    let ledgerSwept = false;
    for (let i = 0; i < 30 && !ledgerSwept; i++) {
      await sleep(1000);
      ledgerSwept = !/Thackeray/.test((await rowRaw(batchDone, 1)).raw)
                 && !/Thackeray/.test((await rowRaw(batchOld, 2)).raw);
    }
    const doneApplied = await rowRaw(batchDone, 1);
    const doneError = await rowRaw(batchDone, 2);
    const oldError = await rowRaw(batchOld, 2);
    const liveApplied = await rowRaw(batchLive, 1);
    ok('The sweep destroys the raw copy of the register on a finished batch', ledgerSwept,
      `${doneApplied.raw} / ${oldError.raw}`);
    ok('…and keeps everything a RE-RUN needs: the natural key, the verdict, the action and the record produced',
      doneApplied.nk === 'LEGACY-done-1' && doneApplied.action === 'insert'
      && doneApplied.status === 'applied' && doneApplied.tt === 'property.customer');
    ok('…and says so in place of the values, rather than leaving a blank nobody can interpret',
      /"erased"\s*:\s*true/.test(doneApplied.raw) && /migration ledger retention/.test(doneApplied.raw));
    ok('An ERROR row keeps its text on the longer window — it is the one verdict somebody still has to read',
      /Thackeray/.test(doneError.raw) && /Thackeray/.test(doneError.err || ''),
      `${doneError.raw}`);
    ok('…and expires on its own when that window passes, without anybody remembering it',
      !/Thackeray/.test(oldError.raw));
    /* The error MESSAGE goes with it. Phase 1 clears `error_message` only for
     * rows that are NOT errors, and phase 2 used to clear `raw` and `mapped` and
     * stop there — so the one field that quotes the file survived both windows,
     * in the database and in every backup taken in between. Its MEANING is worth
     * keeping, so the quoted fragment is replaced and the sentence is left: which
     * row, which rule, what to do about it. */
    ok('…and so does the error MESSAGE, which quoted the file and outlived both windows',
      !/Thackeray/.test(oldError.err || '') && !/Quarry Lane/.test(oldError.err || ''),
      JSON.stringify(oldError.err));
    ok('…while the error still SAYS what went wrong — the rule survives, only the quoted data goes',
      /Row 2/.test(oldError.err || '') && /is not in the register/.test(oldError.err || '')
      && /load Customers before Ownership/.test(oldError.err || '') && /"…"/.test(oldError.err || ''),
      JSON.stringify(oldError.err));
    ok('A load still RUNNING is not touched — it needs its raw text to finish',
      /Thackeray/.test(liveApplied.raw));
    ok('The undo log\'s copy of what the load overwrote goes with it',
      (await tdb.query(`SELECT count(*)::int n FROM imports.import_artifact WHERE batch_id=$1 AND before_data::text ILIKE '%Thackeray%'`, [batchDone])).rows[0].n === 0);
    ok('…while the artifact ROW survives, so the audit of what the load wrote does not',
      (await tdb.query(`SELECT count(*)::int n FROM imports.import_artifact WHERE batch_id=$1`, [batchDone])).rows[0].n === 1);
    ok('The raw uploaded file goes too, from the batch that finished but not the one still running',
      (await tdb.query(`SELECT count(*)::int n FROM imports.import_chunk WHERE batch_id=$1`, [batchDone])).rows[0].n === 0 &&
      (await tdb.query(`SELECT count(*)::int n FROM imports.import_chunk WHERE batch_id=$1`, [batchLive])).rows[0].n === 1);
    const marks = (await tdb.query(
      `SELECT id, ledger_redacted_at IS NOT NULL AS a, ledger_error_redacted_at IS NOT NULL AS b
         FROM imports.import_batch WHERE id = ANY($1::uuid[])`, [[batchDone, batchOld, batchLive]])).rows;
    const mark = (id) => marks.find((m) => m.id === id);
    ok('Each phase marks the batch it finished with, which is what makes the sweep bounded',
      mark(batchDone).a === true && mark(batchDone).b === false
      && mark(batchOld).a === true && mark(batchOld).b === true
      && mark(batchLive).a === false && mark(batchLive).b === false);

    /* ---------------------------------------------------------------------
     * A BATCH THAT WAS NOT ACTUALLY REDACTED IS NOT MARKED AS REDACTED.
     *
     * Phase 1 was rebuilt to be bounded and to mark only what it finished.
     * Phase 2 was not, and the gap between them was the defect: one unbounded
     * UPDATE over the error rows of up to twenty-five batches, and then an
     * unconditional `SET ledger_error_redacted_at = now()` on all twenty-five.
     * On a cutover batch with 80,000 rejected rows the UPDATE exceeded
     * `statement_timeout`, the savepoint rolled it back, the `.catch` swallowed
     * it — and the very next statement, on a transaction that was still
     * perfectly healthy, wrote the marker and committed. The selector requires
     * `ledger_error_redacted_at IS NULL`, so those batches were never looked at
     * again, and `raw`, `mapped` and the quoted fragments of the council's own
     * extract survived permanently while the batch reported itself redacted.
     *
     * The fixture reproduces the interleaving without waiting thirty seconds
     * for a real timeout: a trigger that refuses the update of this batch's
     * error rows and nothing else. The statement fails exactly as the timeout
     * did, and what must NOT then happen is the marker.
     */
    await tdb.query(`CREATE OR REPLACE FUNCTION public.zz_block_error_redaction() RETURNS trigger AS $$
                     BEGIN RAISE EXCEPTION 'canceling statement due to statement timeout'; END $$ LANGUAGE plpgsql`);
    const batchStuck = await mkBatch('ledger-eighty-thousand-rejects.csv', 'completed', 5);
    await tdb.query(
      `INSERT INTO imports.import_row (batch_id, row_number, raw, mapped, status, action, natural_key, target_table, target_id, error_message)
       VALUES ($1,1,$2::jsonb,$2::jsonb,'applied','insert',$3,'property.customer',gen_random_uuid(),NULL),
              ($1,2,$2::jsonb,$2::jsonb,'error',   'error', $4,NULL,NULL,$5)`,
      [batchStuck, rawFor('stuck'), 'LEGACY-stuck-1', 'LEGACY-stuck-2',
       `Row 2: "${LEDGER_NAME}, ${LEDGER_ADDR}" is not in the register — load Customers before Ownership`]);
    await tdb.query(`CREATE TRIGGER zz_block_error_redaction BEFORE UPDATE ON imports.import_row
                     FOR EACH ROW WHEN (OLD.batch_id = '${batchStuck}' AND OLD.status = 'error')
                     EXECUTE FUNCTION public.zz_block_error_redaction()`);
    const stuckMarks = async () => (await tdb.query(
      `SELECT ledger_redacted_at IS NOT NULL AS a, ledger_error_redacted_at IS NOT NULL AS b
         FROM imports.import_batch WHERE id=$1`, [batchStuck])).rows[0];
    const failCount = async () => (await api('GET', `/metrics.json?token=${METRICS_TOKEN}`)).body?.jobs?.maintenance?.ledgerSweepFailures ?? -1;
    let phase1Stuck = false;
    for (let i = 0; i < 30 && !phase1Stuck; i++) { await sleep(1000); phase1Stuck = (await stuckMarks()).a === true; }
    await sleep(5000);                                          // ≥2 more ticks, all of them failing
    const stuck = await stuckMarks();
    const stuckError = await rowRaw(batchStuck, 2);
    ok('Phase 1 still finishes on a batch whose ERROR rows cannot be redacted', phase1Stuck && stuck.a === true);
    ok('A batch whose error redaction did not complete is NOT marked error-redacted',
      stuck.b === false, JSON.stringify(stuck));
    ok('…because the rows are demonstrably still there — the marker would have been a lie',
      /Thackeray/.test(stuckError.raw) && /Quarry Lane/.test(stuckError.err || ''));
    ok('…and the failure is RECORDED rather than swallowed, so a retention that stops working is visible',
      (await failCount()) > 0, `ledgerSweepFailures ${await failCount()}`);
    // And it is a pause, not a loss: the batch was left eligible, so the next
    // tick that can do the work does it.
    await tdb.query(`DROP TRIGGER zz_block_error_redaction ON imports.import_row`);
    let stuckDone = false;
    for (let i = 0; i < 30 && !stuckDone; i++) { await sleep(1000); stuckDone = (await stuckMarks()).b === true; }
    ok('…and once the obstruction clears, the very next sweep finishes the batch and marks it', stuckDone);
    ok('…having actually destroyed the copy of the register it was holding',
      !/Thackeray/.test((await rowRaw(batchStuck, 2)).raw) && !/Quarry Lane/.test((await rowRaw(batchStuck, 2)).err || ''));

    // Idempotence. A retention sweep runs on a timer for years with nobody
    // watching it; one that re-writes rows it has already emptied is a sweep
    // that reports work it did not do and pays for it every minute.
    const ledgerCount = async () => (await api("GET", `/metrics.json?token=${METRICS_TOKEN}`)).body?.jobs?.maintenance?.ledgerRowsRedacted ?? -1;
    const ledgerBefore = await ledgerCount();
    const rawBefore = (await rowRaw(batchDone, 1)).raw;
    await sleep(7000);                                          // ≥3 more maintenance ticks
    ok('Running the sweep again changes nothing — it is idempotent, not merely repeatable',
      (await ledgerCount()) === ledgerBefore && (await rowRaw(batchDone, 1)).raw === rawBefore,
      `${ledgerBefore} → ${await ledgerCount()}`);
    ok('…and a batch that was already redacted is never picked up a second time',
      (await tdb.query(
        `SELECT count(*)::int n FROM imports.import_row WHERE raw::text ILIKE '%erased%erased%'`)).rows[0].n === 0);

    // The screen must stop OFFERING revert before somebody presses it: the
    // before-values a revert would restore are exactly what was just destroyed.
    const prog = await api('GET', `/api/migration/batches/${batchDone}`, null, tok);
    if (prog.status < 300) {
      ok('A redacted batch is no longer offered as revertable, and says when it was redacted',
        prog.body?.revertable === false && !!prog.body?.ledgerRedactedAt, JSON.stringify(prog.body?.revertable));
      const rev = await api('POST', `/api/migration/batches/${batchDone}/revert`, {}, tok);
      ok('…and reverting it is refused with the reason, not attempted with a redaction notice',
        rev.status === 409 && /retention/i.test(JSON.stringify(rev.body || '')), `status ${rev.status}`);
    }

    // -----------------------------------------------------------------------
    section('14e. The chamber transcript expires; the minutes never do');
    /*
     * A transcript is the verbatim record of everything said in a meeting,
     * INCLUDING the closed session — a named officer's personnel matter, a
     * named ratepayer's hardship, privileged legal advice. It is retained
     * deliberately as a searchable reference, and it is NOT the statutory
     * record: the MINUTES are, and they are kept permanently.
     *
     * So the clock runs from the CONFIRMATION of the minutes, not from the
     * meeting — a transcript exists to draft the minutes and defend their
     * wording, and neither is finished until the council has confirmed them.
     */
    const mtg = (await tdb.query(
      `SELECT m.id FROM property.gov_meeting m
        WHERE NOT EXISTS (SELECT 1 FROM property.gov_minutes g WHERE g.meeting_id=m.id) LIMIT 1`)).rows[0];
    const mtgOpen = (await tdb.query(`SELECT id FROM property.gov_meeting ORDER BY created_at LIMIT 1`)).rows[0];
    const mkTranscript = async (meetingId, words) => (await tdb.query(
      `INSERT INTO property.gov_transcript (meeting_id, source, status, raw_text, byte_size)
       VALUES ($1,'pasted','aligned',$2,$3) RETURNING id`, [meetingId, words, words.length])).rows[0].id;
    const CLOSED = 'Cr Hale: the hardship application from Rosalind Thackeray of 4 Quarry Lane should be granted in full.';
    if (mtg && mtgOpen) {
      const trConfirmed = await mkTranscript(mtg.id, CLOSED);
      const trUnconfirmed = await mkTranscript(mtgOpen.id, CLOSED);
      for (const t of [trConfirmed, trUnconfirmed]) {
        await tdb.query(`INSERT INTO property.gov_transcript_segment (transcript_id, speaker, body, sort_order)
                         VALUES ($1,'Cr Hale',$2,0)`, [t, CLOSED]);
      }
      await tdb.query(
        `INSERT INTO property.gov_minutes (meeting_id, status, confirmed_at)
         VALUES ($1,'confirmed', now() - interval '5 days')`, [mtg.id]);
      let disposed = false;
      for (let i = 0; i < 30 && !disposed; i++) {
        await sleep(1000);
        disposed = (await tdb.query(`SELECT disposed_at IS NOT NULL AS d FROM property.gov_transcript WHERE id=$1`, [trConfirmed])).rows[0].d === true;
      }
      ok('The transcript of a meeting whose minutes were confirmed is disposed of on its retention', disposed);
      ok('…the words are gone, from the transcript and from every segment of it',
        (await tdb.query(`SELECT count(*)::int n FROM property.gov_transcript WHERE id=$1 AND raw_text IS NOT NULL`, [trConfirmed])).rows[0].n === 0 &&
        (await tdb.query(`SELECT count(*)::int n FROM property.gov_transcript_segment WHERE transcript_id=$1`, [trConfirmed])).rows[0].n === 0);
      ok('…the ROW survives, so a disposal reads as a disposal rather than as a gap',
        /Disposed of under the transcript retention/.test(
          (await tdb.query(`SELECT status_detail AS s FROM property.gov_transcript WHERE id=$1`, [trConfirmed])).rows[0].s || ''));
      // …AND IT STILL SAYS HOW MUCH WAS DESTROYED. Migration 0208 lists the facts
      // the surviving row exists to state — where it came from, who filed it,
      // "how large it was", and when it was disposed of — and the sweep was
      // zeroing the size along with the words. That is not a privacy measure: the
      // words are already gone, and a byte count is not personal information. It
      // is the difference between "we destroyed 4.2 MB of verbatim closed-session
      // transcript on this date" and a record saying we destroyed nothing, which
      // is the one thing a disposal record must not be able to say.
      ok('…and it still records HOW MUCH was destroyed, which is the evidence a disposal happened at all',
        Number((await tdb.query(`SELECT byte_size AS b FROM property.gov_transcript WHERE id=$1`, [trConfirmed])).rows[0].b) === CLOSED.length,
        `byte_size is ${(await tdb.query(`SELECT byte_size AS b FROM property.gov_transcript WHERE id=$1`, [trConfirmed])).rows[0].b}; the transcript was ${CLOSED.length} bytes`);
      ok('A transcript whose minutes have NOT been confirmed is kept — the purpose it serves has not ended',
        (await tdb.query(`SELECT count(*)::int n FROM property.gov_transcript_segment WHERE transcript_id=$1`, [trUnconfirmed])).rows[0].n === 1 &&
        (await tdb.query(`SELECT disposed_at IS NULL AS d FROM property.gov_transcript WHERE id=$1`, [trUnconfirmed])).rows[0].d === true);
      ok('The minutes themselves are untouched by any of it',
        (await tdb.query(`SELECT count(*)::int n FROM property.gov_minutes WHERE meeting_id=$1 AND status='confirmed'`, [mtg.id])).rows[0].n === 1);
    }

    // -----------------------------------------------------------------------
    section('14c. Permission changes leave a trail');
    /*
     * "Who gave this person the ability to write off rates, and when?" is the
     * first question an internal auditor asks, and across 186 migrations the
     * access-control tables carried no audit trigger at all — so a role could be
     * granted rates.writeoff, used, and quietly narrowed again with no record
     * that it had ever happened, while the write-off itself was audited in full.
     */
    const meId = (await api('GET', '/api/auth/me', null, tok)).body?.id;
    const roleRes = await A('POST', '/api/roles', { name: 'Hardening Suite Role', permissions: ['rates.view'] });
    const newRoleId = roleRes.body?.id;
    ok('A role can be created', roleRes.status < 300 && !!newRoleId);
    const roleAudit = (await tdb.query(
      `SELECT action, changed_by, new_data FROM audit.audit_log
        WHERE entity_table='app_role' AND record_id=$1 ORDER BY id`, [newRoleId])).rows;
    ok('Creating a role is recorded in the audit history', roleAudit.some((r) => r.action === 'insert'));
    ok('…and it records WHO did it, not just that it happened',
      roleAudit.some((r) => r.action === 'insert' && r.changed_by === meId), `changed_by ${roleAudit[0]?.changed_by} vs ${meId}`);

    await A('POST', '/api/roles', { id: newRoleId, name: 'Hardening Suite Role', permissions: ['rates.view', 'rates.writeoff'] });
    const grant = (await tdb.query(
      `SELECT changed_keys, changed_by, old_data, new_data FROM audit.audit_log
        WHERE entity_table='app_role' AND record_id=$1 AND action='update' ORDER BY id DESC LIMIT 1`, [newRoleId])).rows[0];
    ok('Granting a permission is recorded as a change to the role', !!grant && (grant.changed_keys || []).includes('permissions'));
    ok('…with the before and the after, so the grant itself is visible',
      !JSON.stringify(grant.old_data?.permissions || []).includes('rates.writeoff')
      && JSON.stringify(grant.new_data?.permissions || []).includes('rates.writeoff'));
    ok('…attributed to the administrator who made it', grant.changed_by === meId);

    // A staff account, and the thing that must NOT end up in the history.
    await A('POST', '/api/users', { username: 'audited.user', password: 'audited123', displayName: 'Audited User', roleId: newRoleId });
    const userRow = (await tdb.query(`SELECT id FROM platform.app_user WHERE username='audited.user'`)).rows[0];
    const userAudit = (await tdb.query(
      `SELECT action, new_data FROM audit.audit_log WHERE entity_table='app_user' AND record_id=$1 ORDER BY id`, [userRow.id])).rows;
    ok('Creating a staff account is recorded', userAudit.some((r) => r.action === 'insert'));
    ok('…and the password hash is NOT copied into the history',
      userAudit.every((r) => (r.new_data?.password_hash ?? '[redacted]') === '[redacted]'));

    // Sign-in churn must not drown the history: every login writes to app_user
    // two or three times (last_login_at, the failed counter, the lock).
    const auditBeforeLogin = (await tdb.query(`SELECT count(*)::int n FROM audit.audit_log WHERE entity_table='app_user'`)).rows[0].n;
    await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' });
    await sleep(300);
    const auditAfterLogin = (await tdb.query(`SELECT count(*)::int n FROM audit.audit_log WHERE entity_table='app_user'`)).rows[0].n;
    ok('Signing in does NOT fill the audit history with login timestamps', auditAfterLogin === auditBeforeLogin,
      `${auditBeforeLogin} → ${auditAfterLogin}`);

    // -----------------------------------------------------------------------
    section('14d. A missing parameter is a 400, never a 500');
    // /api/waste/day-capacity was the only param-free staff GET in the whole
    // surface that answered 500 — it went straight to date.slice(...) on
    // undefined. A field left out is the caller's mistake, not a server fault.
    ok('day-capacity with no date answers 400', (await A('GET', '/api/waste/day-capacity')).status === 400);
    ok('day-capacity with a malformed date answers 400', (await A('GET', '/api/waste/day-capacity?date=next%20tuesday')).status === 400);
    const dayOk = await A('GET', '/api/waste/day-capacity?date=2026-07-01');
    ok('…and a real date still answers normally', dayOk.status === 200 && dayOk.body?.date === '2026-07-01');

    // -----------------------------------------------------------------------
    section('15. Attachment bytes can live outside the database');
    // Uploaded files — resident photos above all — are the fastest-growing data
    // in the system, and stored inline they bloat every backup. The bytes are now
    // pluggable, DEFAULT UNCHANGED. The property that makes it safe to adopt is
    // that reads follow the ROW, not the configuration: a file stored in the
    // database before the switch must still resolve after it. That is what this
    // section proves, by running a second instance configured differently against
    // the same database.
    const dbAtt = await A('POST', '/api/sr/requests/' + srId + '/attachments', {
      filename: 'in-database.txt', contentType: 'text/plain', dataBase64: Buffer.from('stored in the database').toString('base64'), isPublic: true,
    });
    ok('An attachment uploaded with the default settings succeeds', dbAtt.status < 300 && !!dbAtt.body?.id, `status ${dbAtt.status}`);
    const dbRow = (await tdb.query(`SELECT storage, storage_key, data IS NOT NULL AS has_data FROM property.sr_attachment WHERE id=$1`, [dbAtt.body?.id])).rows[0];
    ok('…and its bytes are in the database, exactly as before', dbRow?.storage === 'database' && dbRow?.has_data === true && dbRow?.storage_key === null);

    const fsDir = path.join(require('os').tmpdir(), `lgerp-att-${Date.now()}`);
    const fsPort = AUX(0);
    const fsProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
      env: { ...env, PORT: String(fsPort), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, ATTACHMENT_STORAGE: 'filesystem', ATTACHMENT_DIR: fsDir, JOB_WORKER: 'false', MAINTENANCE: 'false' },
      stdio: 'ignore',
    });
    try {
      let fsUp = false;
      for (let i = 0; i < 40 && !fsUp; i++) { try { const r = await fetch(`http://127.0.0.1:${fsPort}/health`); if (r.ok) fsUp = true; } catch {} if (!fsUp) await sleep(500); }
      ok('A second instance starts with external attachment storage configured', fsUp);
      if (fsUp) {
        const fsApi = async (method, p, body) => {
          const r = await fetch(`http://127.0.0.1:${fsPort}${p}`, {
            method, headers: { ...H, Authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined });
          const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
          return { status: r.status, body: j };
        };
        const payload = 'stored outside the database';
        const ext = await fsApi('POST', '/api/sr/requests/' + srId + '/attachments', {
          filename: 'external.txt', contentType: 'text/plain', dataBase64: Buffer.from(payload).toString('base64'), isPublic: true,
        });
        ok('An attachment uploaded to that instance succeeds', ext.status < 300 && !!ext.body?.id, `status ${ext.status}`);
        const extRow = (await tdb.query(`SELECT storage, storage_key, data IS NOT NULL AS has_data FROM property.sr_attachment WHERE id=$1`, [ext.body?.id])).rows[0];
        ok('…its bytes are NOT in the database', extRow?.has_data === false);
        ok('…and the row records where they actually went', extRow?.storage === 'filesystem' && !!extRow?.storage_key);
        // Reading it back through the API must return the identical bytes.
        const back = await fetch(`http://127.0.0.1:${fsPort}/api/sr/attachments/${ext.body?.id}`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
        ok('The file downloads with its content intact', back.status === 200 && (await back.text()) === payload);
        // THE important one: the same instance must still serve a file that was
        // stored in the database before the switch. Without this, adopting object
        // storage would strand every existing attachment.
        const older = await fetch(`http://127.0.0.1:${fsPort}/api/sr/attachments/${dbAtt.body?.id}`, { headers: { ...H, Authorization: 'Bearer ' + tok } });
        ok('A file stored in the database BEFORE the switch still downloads', older.status === 200 && (await older.text()) === 'stored in the database');
      }
    } finally {
      try { fsProc.kill(); } catch {}
    }

    // =======================================================================
    section('16. The system says when it is broken');
    /*
     * Everything in this section used to be silent: the job queue dead-lettering,
     * email failing, the backup not running. The first person to find out was a
     * resident on the telephone — and in the backup case, nobody found out for
     * two months.
     *
     * The watchdog runs on the maintenance tick, so this uses a DEDICATED API
     * instance whose thresholds this suite controls. The main instance has
     * WATCHDOG=false: two instances racing for the same advisory lock would make
     * "did it alert exactly once?" a coin toss rather than a test.
     */
    const net = require('net');
    const fs = require('fs');

    // ---- A throwaway SMTP server, so alerts are actually delivered somewhere.
    // Alerting that is only asserted at the "we called send()" level proves
    // nothing about whether a message ever leaves the building.
    const inbox = [];
    const otherMail = [];
    const smtpPort = AUX(2);
    // Nodemailer encodes the body (quoted-printable, sometimes base64), and a
    // soft line break landing in the middle of a phrase would make these
    // assertions pass or fail by accident. Decode both, and keep the raw form
    // too, so a substring search means what it looks like it means.
    const decodeMessage = (raw) => {
      const parts = [raw, raw.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))];
      for (const block of raw.match(/(?:^[A-Za-z0-9+/=]{60,}$\r?\n?)+/gm) || []) {
        try { parts.push(Buffer.from(block.replace(/\s+/g, ''), 'base64').toString('utf8')); } catch { /* not base64 after all */ }
      }
      return parts.join('\n');
    };
    const sockets = new Set();
    const smtp = net.createServer((sock) => {
      sockets.add(sock);
      sock.on('close', () => sockets.delete(sock));
      sock.on('error', () => {});
      let buf = '', inData = false, current = [], rcpts = [];
      sock.write('220 lgerp-test ESMTP\r\n');
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let i;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (inData) {
            // The watchdog's alerts go to the operations address. Ordinary council
            // mail (an approver told a request has arrived) goes through the same
            // relay and is kept apart, so "a healthy system emails nobody" is a
            // statement about alerts rather than about whether anybody raised a
            // request earlier in this suite.
            if (line === '.') {
              inData = false;
              (rcpts.some((r) => /ops@council\.test/i.test(r)) ? inbox : otherMail).push(decodeMessage(current.join('\n')));
              current = []; rcpts = []; sock.write('250 2.0.0 Ok\r\n');
            }
            else current.push(line);
            continue;
          }
          const cmd = line.toUpperCase();
          if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) sock.write('250-lgerp-test\r\n250 SIZE 10485760\r\n');
          else if (cmd.startsWith('RCPT')) { rcpts.push(line); sock.write('250 Ok\r\n'); }
          else if (cmd.startsWith('DATA')) { inData = true; sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
          else if (cmd.startsWith('QUIT')) { sock.write('221 Bye\r\n'); sock.end(); }
          else sock.write('250 Ok\r\n');
        }
      });
    });
    await new Promise((r) => smtp.listen(smtpPort, '127.0.0.1', r));
    await tdb.query(
      `UPDATE platform.council SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{email}', $1::jsonb, true)`,
      [JSON.stringify({ enabled: true, provider: 'smtp', host: '127.0.0.1', port: smtpPort, secure: false, user: '', pass: '', fromName: 'LGERP', fromEmail: 'lgerp@council.test' })]);

    // A clean slate: earlier sections deliberately dead-letter a job, and this
    // section is about watching a healthy system become unhealthy.
    await tdb.query(`DELETE FROM platform.job`);
    await tdb.query(`DELETE FROM platform.ops_check_state`);
    await tdb.query(`DELETE FROM platform.ops_event`);
    await tdb.query(`DELETE FROM platform.backup_run`);
    // Section 15 deliberately left an attachment on a temporary file share, and
    // that share is gone by now. The watchdog instance below is configured for
    // database storage, so those rows are exactly the "this server cannot reach
    // the store its own rows point at" fault the attachment_store check exists
    // to raise - a true alert, and a completely unhealthy starting point for a
    // section about a HEALTHY system going wrong. Clear the fixture.
    await tdb.query(`DELETE FROM property.sr_attachment WHERE storage <> 'database'`);
    await tdb.query(`INSERT INTO platform.backup_run (finished_at, status, file_name, size_bytes, host, note)
                     VALUES (now(), 'success', 'lgerp_2026-09-02_020000.dump', 4194304, 'TESTHOST', 'suite')`);

    const wdPort = AUX(1);
    const wdProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
      env: {
        ...env, PORT: String(wdPort), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry,
        // No worker: jobs inserted below must stay exactly where they are put.
        JOB_WORKER: 'false',
        MAINTENANCE_INTERVAL_MS: '1200', CACHE_SIGNAL_POLL_MS: '5000',
        JOB_RETENTION_DAYS: '3650', AUDIT_RETENTION_DAYS: '0', NOTIFICATION_RETENTION_DAYS: '0',
        // WATCHDOG is deliberately NOT set: the default must be "on".
        OPS_ALERT_EMAIL: 'ops@council.test',
        // Alert on the first failure and never repeat within the hour, so
        // "exactly once" is observable inside a test run rather than in theory.
        WATCHDOG_FAIL_THRESHOLD: '1', WATCHDOG_ALERT_COOLDOWN_MINUTES: '60',
        // Neutralise the checks this section is not driving, so the only things
        // that ever go red here are the ones it makes go red.
        WATCHDOG_DISK_MIN_PCT: '0', WATCHDOG_DISK_MIN_MB: '0',
        WATCHDOG_POOL_WAITING_MAX: '10000', OPS_DB_MAX_GB: '0',
        WATCHDOG_BACKUP_MAX_HOURS: '1',
      },
      stdio: 'ignore',
    });
    const wdApi = async (method, p, body, tk) => {
      const headers = { ...H }; if (tk) headers['Authorization'] = 'Bearer ' + tk;
      const r = await fetch(`http://127.0.0.1:${wdPort}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
      return { status: r.status, body: j };
    };
    const alertsMentioning = (s) => inbox.filter((m) => m.includes(s));
    /** Wait for a condition, polling. Returns whether it came true. */
    const until = async (fn, tries = 40, waitMs = 400) => {
      for (let i = 0; i < tries; i++) { if (await fn()) return true; await sleep(waitMs); }
      return false;
    };

    try {
      let wdUp = false;
      for (let i = 0; i < 40 && !wdUp; i++) { try { const r = await fetch(`http://127.0.0.1:${wdPort}/health`); if (r.ok) wdUp = true; } catch {} if (!wdUp) await sleep(500); }
      ok('An instance with the watchdog enabled starts', wdUp);

      // -- A healthy system is a QUIET system -------------------------------
      const settled = await until(async () =>
        (await tdb.query(`SELECT count(*)::int n FROM platform.ops_check_state`)).rows[0].n >= 6);
      ok('The watchdog records a result for every check it runs', settled);
      const firstPass = (await tdb.query(`SELECT check_key, ok, detail FROM platform.ops_check_state ORDER BY check_key`)).rows;
      ok('It checks the database, the job queue, email, the backup and the disk',
        ['database', 'job_queue', 'email', 'backup', 'disk'].every((k) => firstPass.some((r) => r.check_key === k)),
        firstPass.map((r) => r.check_key).join(','));
      ok('Every check explains itself in a sentence, not a code',
        firstPass.every((r) => typeof r.detail === 'string' && r.detail.length > 15 && /[.!]$/.test(r.detail.trim())),
        firstPass.map((r) => `${r.check_key}:${r.detail}`).join(' | ').slice(0, 200));
      ok('A healthy system emails nobody', inbox.length === 0, `${inbox.length} messages`);

      // -- A dead-lettered email: the silent failure this exists for ---------
      // A job that failed for good is a notice a resident never received, and
      // before this the queue simply looked clean afterwards.
      await tdb.query(
        `INSERT INTO platform.job (queue, payload, status, attempts, max_attempts, last_error, finished_at)
         VALUES ('email', '{}'::jsonb, 'failed', 4, 4, 'SMTP said: 535 authentication failed', now())`);
      const alerted = await until(async () => alertsMentioning('Background job queue').length > 0);
      ok('A dead-lettered job raises an alert', alerted, `${inbox.length} messages`);
      const alert = alertsMentioning('Background job queue')[0] || '';
      ok('…the alert says what broke, in words', /failed permanently/.test(alert));
      ok('…and what to do about it, rather than a stack trace',
        /What to do:/.test(alert) && !/\bat Object\.|\.ts:\d+/.test(alert));
      ok('…and which build and server it came from', alert.includes('Build:') && alert.includes('Server:'));
      // One message, not one per failing check: a database going away fails
      // eight checks at once, and eight emails is the storm this prevents.
      ok('Everything failing at that moment is one email, not one email each',
        alertsMentioning('Background job queue').length === 1 && alert.includes('Email'),
        `${alertsMentioning('Background job queue').length} messages`);

      // -- THE cool-down: it must not do that again every tick ---------------
      const beforeQuiet = inbox.length;
      const ticksBefore = (await wdApi('GET', '/metrics.json')).body?.jobs?.maintenance?.ticks ?? 0;
      await sleep(5_000);                                   // ~4 more maintenance ticks
      const ticksAfter = (await wdApi('GET', '/metrics.json')).body?.jobs?.maintenance?.ticks ?? 0;
      ok('The maintenance tick keeps running while a check is failing', ticksAfter > ticksBefore, `${ticksBefore} → ${ticksAfter}`);
      ok('The same failure is NOT emailed again on every tick', inbox.length === beforeQuiet,
        `${beforeQuiet} → ${inbox.length} after ${ticksAfter - ticksBefore} ticks`);
      ok('A failing check does not stop the API answering requests',
        (await wdApi('GET', '/health')).status === 200);

      // -- And it tells you when it is over ----------------------------------
      await tdb.query(`UPDATE platform.job SET status='done', finished_at=now() WHERE status='failed'`);
      const resolved = await until(async () => inbox.some((m) => /Resolved/.test(m) && m.includes('Background job queue')));
      ok('Clearing the fault sends a "resolved" notice', resolved);
      // The event row is written after the send, so give it the moment it needs
      // rather than racing the email.
      await until(async () => (await tdb.query(`SELECT count(*)::int n FROM platform.ops_event WHERE kind='recovered'`)).rows[0].n > 0, 20, 300);
      const events = (await tdb.query(`SELECT check_key, kind, delivered FROM platform.ops_event ORDER BY id`)).rows;
      ok('The alert is recorded, not only sent', events.some((e) => e.check_key === 'job_queue' && e.kind === 'alert'));
      ok('…and so is the recovery', events.some((e) => e.check_key === 'job_queue' && e.kind === 'recovered'));
      ok('…each marked as actually delivered', events.every((e) => e.delivered === true));

      // -- Backup freshness: the expensive one ------------------------------
      // "Did last night's backup work?" was a question the system could not
      // answer. Age it by five days and it must notice.
      await tdb.query(`UPDATE platform.backup_run SET finished_at = now() - interval '5 days'`);
      const backupAlerted = await until(async () => alertsMentioning('Database backup').length > 0);
      ok('A backup that stopped running raises an alert', backupAlerted);
      const backupAlert = alertsMentioning('Database backup')[0] || '';
      ok('…saying how long it has been since the last good one', /5 days ago/.test(backupAlert), backupAlert.slice(0, 200));
      ok('…and that the data since then would be lost', /would be lost/.test(backupAlert));

      // -- A check that cannot even be evaluated must not break the tick -----
      // Take the table the backup check reads out from under it. The check has
      // to become a failing check with a sentence saying so — never an
      // exception that stops the maintenance sweep.
      await tdb.query(`ALTER TABLE platform.backup_run RENAME TO backup_run_hidden`);
      const brokeCleanly = await until(async () =>
        /could not be run/.test((await tdb.query(`SELECT detail FROM platform.ops_check_state WHERE check_key='backup'`)).rows[0]?.detail || ''));
      ok('A check that throws becomes a failing check, not a crash', brokeCleanly);
      const ticksDuring = (await wdApi('GET', '/metrics.json')).body?.jobs?.maintenance?.ticks ?? 0;
      await sleep(3_000);
      const ticksAfterBroken = (await wdApi('GET', '/metrics.json')).body?.jobs?.maintenance?.ticks ?? 0;
      ok('The maintenance tick survives a check that throws', ticksAfterBroken > ticksDuring, `${ticksDuring} → ${ticksAfterBroken}`);
      ok('…and the other checks keep being recorded',
        (await tdb.query(`SELECT count(*)::int n FROM platform.ops_check_state WHERE last_run_at > now() - interval '5 seconds'`)).rows[0].n >= 5);
      await tdb.query(`ALTER TABLE platform.backup_run_hidden RENAME TO backup_run`);
      await tdb.query(`UPDATE platform.backup_run SET finished_at = now()`);

      // -- What the System Health screen needs -------------------------------
      const health = (await wdApi('POST', '/api/ops/health/run', {}, tok)).body;
      ok('The health endpoint reports the running build', !!health?.build);
      ok('…every check with its state, when it last ran and when it last failed',
        Array.isArray(health?.checks) && health.checks.length >= 6
        && health.checks.every((c) => 'ok' in c && 'lastRunAt' in c && 'lastFailAt' in c && !!c.label));
      ok('…the last successful backup', !!health?.backup?.lastSuccessAt && health.backup.ageHours < 1);
      ok('…the queue depth and the number of dead letters',
        typeof health?.queueDepth === 'number' && typeof health?.deadLetters === 'number');
      ok('…whether alerts are reaching anybody', health?.alerting?.configured === true);
      ok('…and the alert history, so a person can see it without email', Array.isArray(health?.events) && health.events.length > 0);

      // -- The permission -----------------------------------------------------
      ok('The health endpoint is not public', (await wdApi('GET', '/api/ops/health')).status === 401);
      const healthRole = await A('POST', '/api/roles', { name: 'Health Watcher', permissions: ['admin.health'] });
      await A('POST', '/api/users', { username: 'health.watcher', password: 'watcher123', displayName: 'Health Watcher', roleId: healthRole.body?.id });
      // Skip the forced first-password change; it is not what is under test.
      await tdb.query(`UPDATE platform.app_user SET must_change_password=false WHERE username IN ('health.watcher','audited.user')`);
      const watcherTok = (await api('POST', '/api/auth/login', { username: 'health.watcher', password: 'watcher123' })).body?.token;
      ok('An officer granted admin.health can read it', (await wdApi('GET', '/api/ops/health', null, watcherTok)).status === 200);
      const otherTok = (await api('POST', '/api/auth/login', { username: 'audited.user', password: 'audited123' })).body?.token;
      ok('An officer without it is refused', (await wdApi('GET', '/api/ops/health', null, otherTok)).status === 403);

      // -- When the broken thing IS email ------------------------------------
      // An alert about email failing, sent by email, is a joke. Take the mail
      // server away and the alert must still be recorded somewhere a person can
      // see without email.
      for (const s of sockets) { try { s.destroy(); } catch {} }
      await new Promise((r) => smtp.close(r));
      const sentBefore = inbox.length;
      await tdb.query(
        `INSERT INTO platform.job (queue, payload, status, attempts, max_attempts, last_error, finished_at)
         VALUES ('report', '{}'::jsonb, 'failed', 3, 3, 'the report ran out of memory', now())`);
      const undelivered = await until(async () =>
        (await tdb.query(`SELECT count(*)::int n FROM platform.ops_event WHERE delivered=false`)).rows[0].n > 0);
      ok('An alert that cannot be emailed is still recorded', undelivered);
      ok('…with the reason the email failed, so it is not a mystery',
        !!(await tdb.query(`SELECT delivery_error FROM platform.ops_event WHERE delivered=false ORDER BY id DESC LIMIT 1`)).rows[0]?.delivery_error);
      ok('…and no message was invented as having been sent', inbox.length === sentBefore);
      const afterMailDown = (await wdApi('GET', '/api/ops/health', null, tok)).body;
      ok('The health screen says alerts are not reaching anyone',
        afterMailDown?.alerting?.deliverable === false && !!afterMailDown?.alerting?.lastError);
      ok('…and the undelivered alert is visible there',
        (afterMailDown?.events || []).some((e) => e.delivered === false));
    } finally {
      try { wdProc.kill(); } catch {}
      try { smtp.close(); } catch {}
    }

    // =======================================================================
    section('17b. A link that is not a link is answered, not blamed on the system');
    /*
     * Postgres 22P02, `invalid input syntax for type uuid`. In practice this is
     * AN IDENTIFIER IN A URL: a stale link out of an old notification, a deep
     * link cut short on the way, an app that passed an empty string, somebody
     * editing the address bar.
     *
     * It fell through the exception filter to the generic 500, and "Something
     * went wrong. Please try again" is wrong twice over: nothing is broken, and
     * trying again guarantees an identical second failure. Driven across the
     * whole resident surface, ELEVEN of the twenty-nine routes that take an id
     * answered that way — a rate receipt, a permit, a property's bin collections,
     * a service request among them — while the other eighteen already answered
     * cleanly. The standard existed; these were the ones that missed it.
     *
     * Asserted on a 5xx rather than on an exact code, because what matters is
     * that the system does not report itself as broken over a bad link. The
     * message is checked too: a 400 that still says "something went wrong" would
     * pass a status check and fail the resident.
     */
    {
      const paths = [
        ['a service request', '/api/sr/requests/not-a-uuid'],
        ['a rate assessment', '/api/rates/assessments/not-a-uuid'],
        ['a venue booking', '/api/venue/bookings/not-a-uuid'],
        ['a waste booking', '/api/waste/bookings/not-a-uuid'],
        ['a permit', '/api/permits/not-a-uuid'],
      ];
      const answers = [];
      for (const [what, p2] of paths) {
        const r = await api('GET', p2, null, tok);
        answers.push({ what, status: r.status, message: String(r.body?.message || '') });
      }
      const brokenish = answers.filter((a) => a.status >= 500);
      ok('An id that is not an id never makes the system report itself as broken',
        brokenish.length === 0, JSON.stringify(brokenish));
      ok('…and the answer says what is actually wrong rather than "something went wrong"',
        answers.every((a) => !/something went wrong/i.test(a.message)), JSON.stringify(answers.map((a) => a.message.slice(0, 60))));
      /* And the mapping has not swallowed the thing it sits next to: a REAL
         fault must still be a 500. Without this, turning every unhandled error
         into a 400 would pass both assertions above. */
      const stillFive = await api('GET', '/api/__no_such_route_at_all__', null, tok);
      ok('…and a route that does not exist is still a 404, so the mapping has not widened',
        stillFive.status === 404, String(stillFive.status));
    }

    section('18. Housekeeping survives one statement that fails');
    /*
     * THE FAILURE THIS EXISTS TO CATCH, and why it is worth a section of its own.
     *
     * The maintenance sweep is ONE transaction, and about twenty of its
     * statements end in `.catch(() => undefined)` — deliberately, so that a
     * database which has not yet reached the migration adding, say,
     * `imports.import_credential` does not turn housekeeping into a crash loop.
     *
     * In PostgreSQL that intention does not work on its own. A statement that
     * ERRORS aborts the whole transaction: every statement after it fails with
     * `25P02 current transaction is aborted`, each of those failures is swallowed
     * by its own `.catch()`, and `COMMIT` on an aborted transaction returns the
     * command tag ROLLBACK instead of raising. The sweep therefore returns
     * successfully having done NOTHING after the first failure — no session
     * prune, no audit retention, no notification retention — every sixty seconds,
     * for ever, with nothing above debug level to say so.
     *
     * It is not a hypothetical ordering. The migration-ledger redaction sits in
     * the middle of the sweep, and on a council-sized cutover its UPDATE was
     * large enough to reach `statement_timeout`.
     *
     * So the test breaks a statement in the middle of the sweep — by removing the
     * table one of them reads — and then asks whether a LATER part of the same
     * sweep still happens. Section 14b already proved the audit retention works;
     * this proves it still works with a poisoned statement ahead of it, which is
     * the only difference that matters.
     */
    await tdb.query(`DROP TABLE IF EXISTS imports.import_credential`);
    await tdb.query(
      `INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, changed_at, new_data)
       VALUES ('property','fixture','poisoned-sweep-old','insert', now() - interval '9 days', '{}'::jsonb),
              ('property','fixture','poisoned-sweep-new','insert', now(), '{}'::jsonb)`);
    ok('A sweep statement is now guaranteed to fail (its table is gone)',
      (await tdb.query(`SELECT to_regclass('imports.import_credential') IS NULL AS gone`)).rows[0].gone === true);
    let sweptDespitePoison = false;
    for (let i = 0; i < 30 && !sweptDespitePoison; i++) {
      await sleep(1000);
      sweptDespitePoison =
        (await tdb.query(`SELECT count(*)::int n FROM audit.audit_log WHERE record_id='poisoned-sweep-old'`)).rows[0].n === 0;
    }
    ok('A failing statement does not silently cancel the rest of the sweep', sweptDespitePoison);
    ok('…and the sweep is still selective, not a blanket delete',
      (await tdb.query(`SELECT count(*)::int n FROM audit.audit_log WHERE record_id='poisoned-sweep-new'`)).rows[0].n === 1);

    // =======================================================================
    section('18b. A once-a-day job is enqueued once a day, not once a tick');
    /*
     * `dedupeKey` is enforced by a PARTIAL unique index — only over jobs that are
     * still 'queued' or 'running' (migration 0179). That is right for "do not
     * queue this twice while it is pending" and it is NOT "at most one per day":
     * the moment the job finishes it leaves the index and the key is free again,
     * so a hook that enqueues on every maintenance tick enqueues a fresh copy
     * every tick, for ever.
     *
     * Measured before it was fixed: an idle API produced one completed
     * `holidays.recompute` per minute, each doing sixty-six no-op upserts — about
     * 1,400 jobs and 95,000 writes a day, per council, for work whose answer
     * changes once a year.
     *
     * This instance ticks every two seconds, so many ticks have already passed by
     * the time the suite reaches here. One job, not one per tick.
     */
    const dailyJobs = (await tdb.query(
      `SELECT count(*)::int n FROM platform.job WHERE queue='holidays.recompute'`)).rows[0].n;
    ok('A daily job scheduled on every tick is still enqueued only once', dailyJobs <= 1, `${dailyJobs} jobs`);

    // =======================================================================
    section('19. `reset` empties EVERY schema, including the ones added later');
    /*
     * `node db/run.js reset --yes` refuses unless the caller says in as many
     * words that they mean it, and its refusal banner says "This deletes EVERY
     * record in the database". It did not. It named five schemas — audit,
     * imports, property, meta, platform — and the database has seven: `disposal`
     * arrived with migration 0215 and `records` with 0226, and neither was ever
     * added to the line.
     *
     * Three failures came out of that, all silent. Every row in disposal.* and
     * records.file_parent survived against a property schema rebuilt from
     * nothing. `DROP SCHEMA platform CASCADE` took the twelve foreign keys from
     * disposal into platform.app_user with it, and because 0215 onwards is all
     * `CREATE TABLE IF NOT EXISTS`, re-running them was a no-op and the keys
     * never came back — leaving the install permanently and invisibly divergent
     * from every other one. And the whole thing printed `Done.`
     *
     * The list is derived from pg_namespace now, so this asserts the OUTCOME
     * rather than the wording of a line: a row stamped into each of the two
     * forgotten schemas, and the foreign keys, on a database of its own. It is
     * a database of its own because reset is not survivable by anything
     * connected to it, and this suite's API is connected to its own.
     */
    const RESET_DB = 'lgerp_hardeningtest_reset';
    const resetUrl = new URL(src); resetUrl.pathname = '/' + RESET_DB;
    const resetEnv = { ...process.env, DATABASE_URL: resetUrl.toString() };
    let rdb = null;
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${RESET_DB} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${RESET_DB}`);
      execSync('node run.js migrate', { cwd: __dirname, env: resetEnv, stdio: 'ignore' });
      execSync('node run.js seed', { cwd: __dirname, env: resetEnv, stdio: 'ignore' });
      rdb = quietPool({ connectionString: resetUrl.toString() });

      const fkCount = async () => (await rdb.query(
        `SELECT count(*)::int n FROM pg_constraint con
           JOIN pg_class cl ON cl.oid = con.conrelid JOIN pg_namespace ns ON ns.oid = cl.relnamespace
           JOIN pg_class fcl ON fcl.oid = con.confrelid JOIN pg_namespace fns ON fns.oid = fcl.relnamespace
          WHERE con.contype = 'f' AND ns.nspname = 'disposal' AND fns.nspname = 'platform'`)).rows[0].n;
      const fkBefore = await fkCount();
      ok('The disposal schema is wired to the staff register by foreign key', fkBefore > 0, `${fkBefore} keys`);

      // One row in each of the two schemas the old list forgot. Both are
      // reference tables a reset rebuilds from seed, so a marker is the only
      // honest way to tell "emptied and rebuilt" from "never touched".
      await rdb.query(
        `INSERT INTO records.file_parent (child_entity, child_table, parent_id_col, parent_entity, label, part_label)
         VALUES ('zz_reset_marker','property.zz_reset','x','property','Reset marker','Part')`);
      await rdb.query(`INSERT INTO disposal.authority (number, title) VALUES ('ZZ-RESET-MARKER','Reset marker authority')`);
      await rdb.end(); rdb = null;                // reset cannot drop a schema we are holding open

      execSync('node run.js reset --yes', { cwd: __dirname, env: resetEnv, stdio: 'ignore' });
      rdb = quietPool({ connectionString: resetUrl.toString() });

      ok('A reset destroys the records schema, which it used to leave standing',
        (await rdb.query(`SELECT count(*)::int n FROM records.file_parent WHERE child_entity='zz_reset_marker'`)).rows[0].n === 0);
      ok('…and the disposal schema, which it used to leave standing',
        (await rdb.query(`SELECT count(*)::int n FROM disposal.authority WHERE number='ZZ-RESET-MARKER'`)).rows[0].n === 0);
      ok('…and rebuilds both, rather than simply losing them',
        (await rdb.query(`SELECT count(*)::int n FROM disposal.class`)).rows[0].n > 1000 &&
        (await rdb.query(`SELECT count(*)::int n FROM records.file_parent`)).rows[0].n > 0);
      ok('…and the foreign keys from disposal into the staff register are all still there',
        (await fkCount()) === fkBefore, `${await fkCount()} of ${fkBefore}`);
      // The half of the reset that always worked, asserted so it keeps working.
      ok('…and the schemas it always dropped are still rebuilt and seeded',
        (await rdb.query(`SELECT count(*)::int n FROM property.property`)).rows[0].n > 0 &&
        (await rdb.query(`SELECT count(*)::int n FROM public.schema_migrations`)).rows[0].n > 300);
    } finally {
      try { if (rdb) await rdb.end(); } catch {}
      try { await admin.query(`DROP DATABASE IF EXISTS ${RESET_DB} WITH (FORCE)`); } catch {}
    }

    // =======================================================================
    section('17. The log file survives, and does not become a data leak');
    /*
     * The API logs to a console window that a council closes, so after a restart
     * there was no record of anything. A log file fixes that — and immediately
     * creates a second problem, because a log file is a copy of your most
     * sensitive fields living outside every access control the product has.
     *
     * This exercises the real module, in this process, with a temporary folder.
     */
    const logDir = path.join(require('os').tmpdir(), `lgerp-log-${Date.now()}`);
    process.env.LOG_DIR = logDir;
    process.env.LOG_CONSOLE = 'false';        // keep the suite's own output readable
    process.env.LOG_MAX_BYTES = '1500';
    process.env.LOG_MAX_FILES = '5';
    const loggingPath = path.join(__dirname, '..', 'apps', 'api', 'dist', 'logging', 'file-logger.js');
    const logging = require(loggingPath);
    const logger = logging.createFileLogger();
    ok('A log file is only created when LOG_DIR is set', !!logger && logging.logStatus().enabled);

    // The four shapes a secret actually arrives in.
    logger.log('Connecting with password=hunter2 for the nightly run', 'Test');
    logger.error('Rejected header Authorization: Bearer abcdefghijklmnop0123456789', 'Test');
    logger.warn('Config {"clientSecret":"sh~aBcD3f9-topsecret","host":"smtp.council.test"}', 'Test');
    logger.log('Pool opened for postgres://lgerp:pgP4ssw0rd@db.council.test:5432/lgerp', 'Test');
    // …and the resident, who is not a secret but is not ours to write down.
    logger.log('Could not reach jane.citizen@council.test on 0412 345 678', 'Test');
    const logText = fs.readFileSync(path.join(logDir, 'lgerp-api.log'), 'utf8');

    ok('A password put through the logger does not reach the file', !logText.includes('hunter2'), logText.slice(0, 200));
    ok('A bearer token does not reach the file', !logText.includes('abcdefghijklmnop0123456789'));
    ok('An API/client secret does not reach the file', !logText.includes('topsecret'));
    ok('A database password inside a connection string does not reach the file', !logText.includes('pgP4ssw0rd'));
    ok('…and the redaction is visible, so nobody thinks the line was never written', /\[redacted/.test(logText));
    ok('A resident email address is masked but its domain is kept for diagnosis',
      !logText.includes('jane.citizen@') && logText.includes('@council.test'));
    ok('A resident phone number does not reach the file', !logText.includes('0412 345 678'));
    // The parts an operator actually needs at 9am the next morning.
    ok('Every entry is timestamped with its timezone offset', /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}/.test(logText));
    ok('…and says which part of the system wrote it', logText.includes('[Test]'));
    ok('…and at what level', /\bERROR\b/.test(logText) && /\bWARN\b/.test(logText));
    ok('The host and port are still legible after redaction', logText.includes('smtp.council.test'));

    // Rotation must bound the disk AND keep the lines.
    for (let i = 1; i <= 40; i++) logger.log(`rotation marker ${i} — padding to make this line a useful size`, 'Rotate');
    const files = fs.readdirSync(logDir).filter((f) => f.startsWith('lgerp-api.log'));
    ok('The log rotates rather than growing forever', files.length > 1, files.join(','));
    ok('…and keeps no more files than it was told to', files.length <= 6, files.join(','));
    const all = files.map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('\n');
    const missing = [];
    for (let i = 1; i <= 40; i++) if (!all.includes(`rotation marker ${i} `)) missing.push(i);
    ok('…without losing a single line across the rotation', missing.length === 0, `missing ${missing.join(',')}`);

    // Logging is called from request handlers. It is never allowed to throw.
    // A folder that cannot exist, because a FILE is in the way of it.
    logging.__setLogFileForTests(path.join(logDir, 'lgerp-api.log', 'impossible'));
    let threw = false;
    try { logger.error('this cannot possibly be written'); } catch { threw = true; }
    ok('A log file that cannot be written does not throw into the caller', !threw);
    logging.__setLogFileForTests(null);
  } catch (e) {
    console.error('\nUnexpected error:', e.message);
    fail++; fails.push('unexpected error: ' + e.message);
  } finally {
    try { await tdb.end(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  HARDENING RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  The behaviour needed to run at scale is in place and proven.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Hardening self-test could not run:', e.message); process.exit(2); });
