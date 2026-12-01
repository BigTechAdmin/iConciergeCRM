import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { CacheService } from '../common/cache.service';
import { JobService } from './job.service';

/**
 * What the sweep actually needs from a client: the ability to run a statement.
 * Narrower than PoolClient on purpose — the sweep is handed a savepointing
 * wrapper (see MaintenanceService.savepointed), not the connection itself, so it
 * cannot accidentally BEGIN, COMMIT or release the thing it is running inside.
 */
type SweepClient = { query: PoolClient['query'] };

/**
 * The periodic housekeeping the system needs once it runs for months rather than
 * an afternoon, and the piece that makes running more than one API instance safe.
 *
 * ## Why leader election, and why an advisory lock
 *
 * Every instance runs this timer, but the work must happen once per tick, not
 * once per instance — five instances all deleting expired sessions is four times
 * the write load for the same result, and the pattern gets worse with every
 * instance added. So each tick opens a transaction and asks Postgres for a
 * transaction-scoped advisory lock: exactly one instance gets it, does the work,
 * and the lock is released by the commit. Nothing to lease, nothing to renew,
 * nothing left holding a lock if the instance dies mid-tick.
 *
 * `pg_try_advisory_xact_lock` (try, not wait) is the important detail — the
 * instances that lose simply skip this tick instead of queueing up behind the
 * winner.
 *
 * ## What it does
 *
 *  - **Expired sessions.** Neither `app_session` nor `portal_session` was ever
 *    pruned. With 100k residents on 14-day sessions across multiple devices this
 *    grows without bound; the index bloats and every login writes into a table
 *    that is mostly dead rows.
 *  - **Idempotency keys.** Previously pruned on the request path, on essentially
 *    every mutation — so under load the system spent its time deleting.
 *  - **Stale and finished jobs.** Reclaim work whose worker died; drop completed
 *    jobs past their retention.
 *  - **Login events.** Two rows per staff session, kept forever.
 *  - **Audit history and notification deliveries.** The two tables that hold
 *    personal information indefinitely — a full copy of every audited row
 *    change, and one row per resident per message per channel carrying the
 *    address it was sent to. Retention defaults to seven years and two years
 *    respectively, and both are deleted in bounded batches. See the settings
 *    below for why those numbers.
 *
 * ## Cache signals
 *
 * The signal refresh is deliberately NOT leader-gated: every instance has its own
 * caches, so every instance must poll. It is one small indexed read per council.
 */
@Injectable()
export class MaintenanceService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Maintenance');
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private running = false;

  /** Distinct constant so this lock can never collide with another feature's. */
  private static readonly LOCK_KEY = 728_411_901;

  private readonly enabled = (process.env.MAINTENANCE ?? 'true') !== 'false';
  private readonly intervalMs = Number(process.env.MAINTENANCE_INTERVAL_MS ?? 60_000);
  private readonly signalIntervalMs = Number(process.env.CACHE_SIGNAL_POLL_MS ?? 5_000);
  private readonly sessionGraceDays = Number(process.env.SESSION_RETENTION_DAYS ?? 7);
  private readonly jobRetentionDays = Number(process.env.JOB_RETENTION_DAYS ?? 14);
  private readonly loginEventDays = Number(process.env.LOGIN_EVENT_RETENTION_DAYS ?? 365);
  private readonly staleJobMs = Number(process.env.JOB_STALE_MS ?? 300_000);

  /* -------------------------------------------------------------------------
   * RETENTION FOR THE TWO TABLES THAT GREW FOREVER
   *
   * Everything else this service prunes is operational exhaust. These two are
   * personal information, and they were kept indefinitely because nothing ever
   * deleted them:
   *
   *   audit.audit_log — a full jsonb copy of the BEFORE and AFTER of every
   *     change to every audited row. On a 100,000-customer council that becomes
   *     a second copy of every version of every resident record the council has
   *     ever held, in one table, growing with every edit. Seven years is the
   *     default because that is the horizon a council's records-retention
   *     schedule and its auditors generally work to, and because an audit trail
   *     shorter than the period somebody might be asked about is not much of an
   *     audit trail. It is a default, not a rule: set AUDIT_RETENTION_DAYS to
   *     whatever the council's own schedule says.
   *
   *   property.notification_delivery — one row per resident per message per
   *     channel, and `sent_to` records the email address or mobile number as it
   *     was at the moment of sending. Left alone it becomes a permanent archive
   *     of how to contact every resident, including the addresses they have
   *     since changed and asked the council to stop using. Two years keeps a
   *     sensible "what were they sent, and did it arrive" window for a complaint
   *     or a dispute, and stops the archive.
   *
   * DELETED IN BOUNDED BATCHES. The first tick after an upgrade on an old
   * database could otherwise be a single DELETE of many millions of rows: one
   * enormous transaction, a lock held for minutes and a WAL spike, on a
   * background timer nobody is watching. A capped batch per council per tick
   * works the backlog off over hours instead, at a rate the database does not
   * notice; each tick either finishes the job or leaves the rest for the next.
   *
   * 0 (or anything not a positive number) turns a sweep OFF, so a council that
   * must keep everything can say so without editing code.
   * ---------------------------------------------------------------------- */
  private readonly auditRetentionDays = Number(process.env.AUDIT_RETENTION_DAYS ?? 2557);              // ≈ 7 years
  private readonly notificationRetentionDays = Number(process.env.NOTIFICATION_RETENTION_DAYS ?? 730); // 2 years
  private readonly retentionBatch = Number(process.env.RETENTION_BATCH ?? 20_000);

  /** Alert history (platform.ops_event). Long enough to answer "how often has
   *  this been happening?", short enough not to grow forever. */
  private readonly opsEventRetentionDays = Number(process.env.OPS_EVENT_RETENTION_DAYS ?? 180);

  /** How long the raw bytes of an upload nobody ever started are kept before
   *  they are thrown away. A week is long enough that "I'll finish it Monday" is
   *  safe and short enough that a 512 MB false start does not live for ever. */
  private readonly abandonedUploadDays = Number(process.env.ABANDONED_UPLOAD_DAYS ?? 7);

  /* -------------------------------------------------------------------------
   * THE MIGRATION LEDGER — the shadow copy of the whole council
   *
   * imports.import_row.raw is every row of every file a council ever loaded, as
   * jsonb, indefinitely. On a cutover that is a complete second copy of the
   * resident register, the employee register and the staff-account file, held
   * outside every access control that protects the real tables and with no
   * foreign key back to them — so nothing that protects a resident's record
   * protects this copy of it.
   *
   * WHAT THE LEDGER IS FOR is re-run, revert and per-row error review, and a
   * council does all three in the DAYS after a load, not the years. So:
   *
   *   ledgerRetentionDays (30) — a finished batch's APPLIED, skipped and
   *     reverted rows lose `raw`, `mapped` and `error_message`, and
   *     imports.import_artifact loses `before_data`. What survives is everything
   *     a re-run needs and everything an audit of the load needs: the row
   *     number, the natural key, the verdict, whether it inserted or updated,
   *     and which record it produced. A batch past this point can no longer be
   *     reverted, and the batch says so.
   *
   *   ledgerErrorRetentionDays (90) — an ERROR row keeps its text longer,
   *     because it is the one verdict a person still has to read: "row 41,207
   *     was rejected" means nothing without the row. Three hundred rejected rows
   *     out of eighty thousand is weeks of work in a council, not days.
   *
   * Both are defaults, not answers. A council whose records manager says the
   * load file is itself a record with its own retention sets them higher, or to
   * 0, which turns the sweep off — an explicit decision rather than the silence
   * of nothing ever running.
   * ---------------------------------------------------------------------- */
  private readonly ledgerRetentionDays = Number(process.env.MIGRATION_LEDGER_RETENTION_DAYS ?? 30);
  private readonly ledgerErrorRetentionDays = Number(process.env.MIGRATION_ERROR_RETENTION_DAYS ?? 90);

  /* -------------------------------------------------------------------------
   * MEETING TRANSCRIPTS
   *
   * A transcript is the verbatim record of everything said in a council
   * chamber, INCLUDING the closed session: a named officer's personnel matter
   * under s.10A(2)(a), a named ratepayer's personal hardship under s.10A(2)(b),
   * legal advice the council is privileged in. It is retained deliberately, as a
   * searchable reference — but it is NOT the statutory record. The MINUTES are,
   * and they are kept permanently.
   *
   * The transcript's purpose is drafting the minutes and defending the wording
   * if it is challenged, and that purpose ends when the minutes are CONFIRMED by
   * resolution at a later meeting. The clock runs from confirmation rather than
   * from the meeting, so a transcript for minutes nobody has confirmed is never
   * disposed of here: the thing it exists to support has not finished happening.
   *
   * Then the words go and the transcript ROW stays, recording that a transcript
   * existed, where it came from, who filed it, how large it was and when it was
   * disposed of. That is the difference between a disposal and a gap.
   * ---------------------------------------------------------------------- */
  private readonly transcriptRetentionDays = Number(process.env.GOV_TRANSCRIPT_RETENTION_DAYS ?? 730);

  /* -------------------------------------------------------------------------
   * WHAT THE AUDIT SWEEP MUST NOT TAKE
   *
   * audit.audit_log is pruned at seven years because it is otherwise a second
   * copy of every version of every resident record ever held. That is right for
   * a service request and wrong for a council meeting: the governance module's
   * requirement is "a full audit log of every edit, approval and status change",
   * the records it audits — minutes, resolutions, reports, declared interests —
   * are retained permanently under the local government disposal authority, and
   * an audit trail that expires before the record it is about is not an audit
   * trail. It is a seven-year wait after which the wording of a confirmed minute
   * can be changed with the evidence already swept up behind it.
   *
   * So these entity tables are exempt from the audit retention, BY NAME and with
   * the reason. Everything else is pruned exactly as before. The list is the set
   * of tables the governance and permission migrations actually put an audit
   * trigger on, not a guess — and a test asserts that a row on one of them
   * survives a sweep that removes an ordinary row of the same age.
   * ---------------------------------------------------------------------- */
  static readonly AUDIT_RETENTION_EXEMPT: Array<{ table: string; why: string }> = [
    { table: 'gov_minutes', why: 'Minutes are kept permanently (LGA 1993 s.375; FA450). Their edit history has to outlive them, not expire first.' },
    { table: 'gov_minute_item', why: 'The official wording of a minute — the exact thing an unlogged edit would change.' },
    { table: 'gov_minute_amendment', why: 'What an amendment to draft minutes changed, and who moved it.' },
    { table: 'gov_resolution', why: 'What the council resolved. The record of the decision itself.' },
    { table: 'gov_vote', why: 'How each councillor voted. LGA 1993 s.375A makes a planning division public.' },
    { table: 'gov_interest_declaration', why: 'Declared pecuniary and non-pecuniary interests — what makes a division lawful, and the first thing an Ombudsman or ICAC enquiry asks for.' },
    { table: 'gov_meeting', why: 'The meeting itself: when it was held, whether notice was given, whether it was closed.' },
    { table: 'agenda_item', why: 'The business before the council, and the s.10A ground on which an item was closed.' },
    { table: 'gov_report', why: 'A report to council and its determination — the advice a decision was taken on.' },
    { table: 'gov_report_section', why: 'The body of a council report. An edit to the text of an AUTHORISED report is the exact event this module exists to make impossible to do quietly.' },
    { table: 'gov_report_approval', why: 'Who signed what, at which stage of the authorisation chain.' },
    { table: 'gov_report_contributor', why: 'Who was given the ability to write which section.' },
    { table: 'gov_late_exception', why: 'The signed exception admitting business to an agenda after the statutory cut-off.' },
    { table: 'gov_publication', why: 'What was published, when and at what visibility — the evidence the council met its publication obligations.' },
    { table: 'gov_action', why: 'Actions arising from a resolution, and whether they were done.' },
    { table: 'councillor', why: 'The elected members register — who held office, in which ward, for what term.' },
    { table: 'gov_approval_chain', why: 'The authorisation chain a report had to pass. Changing it changes who may sign.' },
    { table: 'gov_approval_chain_step', why: 'A step in that chain, and the delegation it requires.' },
    { table: 'report_template', why: 'The template a council report was built from.' },
    { table: 'report_template_section', why: 'A section of that template, including its guidance.' },
    { table: 'governance_ruleset', why: 'The statutory rules the module applies — notice periods, quorum. Changing them changes what the system will allow.' },
    { table: 'gov_settings', why: 'Governance configuration, including the transcription seam.' },
    { table: 'gov_records_config', why: 'The connection to the council\'s records system, which is where these artefacts are archived.' },
    // Not governance, and exempt for the same reason: an access-control change
    // is the answer to "who was allowed to do this, and when were they allowed?"
    { table: 'role', why: 'Permission changes. Migration 0188 added this trail precisely because a role could be granted a power, used, and quietly narrowed again with no record that it had happened.' },
    { table: 'role_permission', why: 'Which permission was granted to which role, and when.' },
    { table: 'user_role', why: 'Who was given which role.' },
  ];

  private signalTimer: NodeJS.Timeout | null = null;

  readonly counters = { ticks: 0, ledTicks: 0, sessionsPurged: 0, jobsReaped: 0, jobsPurged: 0, auditPurged: 0, notificationsPurged: 0, credentialsPurged: 0, uploadChunksPurged: 0, uploadsAbandoned: 0, ledgerRowsRedacted: 0, ledgerBatchesRedacted: 0, ledgerErrorBatchesRedacted: 0, ledgerSweepFailures: 0, transcriptsDisposed: 0, hookFailures: 0 };

  /* -------------------------------------------------------------------------
   * PERIODIC WORK OWNED BY OTHER MODULES
   *
   * The health watchdog needs to run on a timer, once per council, forever —
   * which is precisely this timer. Giving it its own would mean a second set of
   * timers to reason about, a second thing to disable, and two schedules
   * drifting against each other.
   *
   * It registers here rather than being injected, for the same reason
   * JobRegistry exists: this module is Global and imported by everything, so a
   * direct dependency on a feature service would make the module graph circular
   * the moment that service touched anything (the watchdog needs EmailService,
   * which needs JobService, which lives here). A hook keeps the arrow pointing
   * one way.
   *
   * A hook is NOT leader-gated — hooks decide that for themselves, because a
   * check like "is the disk full" is about THIS machine and must run on every
   * instance. A hook that throws is counted and skipped: the housekeeping above
   * has already happened by then, and a broken health check must never stop
   * sessions being pruned.
   * ---------------------------------------------------------------------- */
  private readonly councilHooks: Array<{ name: string; run: (council: string) => Promise<void> }> = [];

  /** Run `fn` for each council on every maintenance tick. */
  onCouncilTick(name: string, run: (council: string) => Promise<void>): void {
    this.councilHooks.push({ name, run });
  }

  constructor(
    private readonly tenant: TenantService,
    private readonly cache: CacheService,
    private readonly jobs: JobService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.enabled) { this.log.log('Maintenance disabled (MAINTENANCE=false).'); return; }
    this.scheduleMaintenance();
    this.scheduleSignalPoll();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.signalTimer) clearTimeout(this.signalTimer);
  }

  private scheduleMaintenance(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => { void this.tick().finally(() => this.scheduleMaintenance()); }, this.intervalMs);
    this.timer.unref?.();
  }

  private scheduleSignalPoll(): void {
    if (this.stopped) return;
    this.signalTimer = setTimeout(() => {
      void this.cache.refreshSignals().catch(() => undefined).finally(() => this.scheduleSignalPoll());
    }, this.signalIntervalMs);
    this.signalTimer.unref?.();
  }

  private async tick(): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    this.counters.ticks++;
    try {
      for (const council of this.tenant.councils()) {
        try { await this.sweep(council); } catch (e: any) { this.log.debug?.(`sweep failed for ${council}: ${e.message}`); }
      }
    } finally {
      this.running = false;
    }
  }

  /**
   * Every statement in the sweep, wrapped in its own SAVEPOINT.
   *
   * THE BUG THIS EXISTS TO STOP. The sweep is one transaction, and roughly twenty
   * of its statements end in `.catch(() => undefined)` — deliberately, because a
   * database that has not reached the migration adding `imports.import_credential`
   * must not turn housekeeping into a crash loop. But in PostgreSQL a statement
   * that ERRORS aborts the whole transaction: every statement after it fails with
   * `25P02 current transaction is aborted`, those failures are swallowed by their
   * own `.catch()`, and `COMMIT` on an aborted transaction returns the command tag
   * ROLLBACK rather than raising. So `withUser` returns normally, the tick is
   * recorded as successful, and NOTHING the sweep does after the first failure has
   * happened — not the session prune, not the audit retention, not the
   * notification retention. Every sixty seconds, silently, for ever.
   *
   * That is not a hypothetical ordering: the migration-ledger redaction sits in
   * the middle of the sweep and issues an UPDATE over every row of up to
   * twenty-five finished import batches, with no LIMIT. One cutover-sized load is
   * enough for that statement to hit `statement_timeout` — and from that tick on,
   * the council's sessions, audit log and notification deliveries are never pruned
   * again, with nothing in the log above debug level to say so.
   *
   * A SAVEPOINT per statement makes `.catch()` mean what it was written to mean:
   * this one statement did not happen, the transaction is still good, carry on.
   * Two extra round trips per statement, on a timer that runs once a minute.
   */
  private savepointed(c: PoolClient): SweepClient {
    let n = 0;
    return {
      query: (async (...args: any[]) => {
        const sp = `sweep_${++n}`;
        await c.query(`SAVEPOINT ${sp}`);
        try {
          const r = await (c.query as any)(...args);
          await c.query(`RELEASE SAVEPOINT ${sp}`);
          return r;
        } catch (e) {
          // Back to the savepoint, so the transaction is usable again. The error
          // still propagates: a caller that did not opt into "this may fail"
          // keeps the behaviour it had.
          await c.query(`ROLLBACK TO SAVEPOINT ${sp}`).catch(() => undefined);
          throw e;
        }
      }) as PoolClient['query'],
    };
  }

  /** One council's housekeeping, guarded so only one instance performs it. */
  private async sweep(council: string): Promise<void> {
    await this.tenant.withUser(council, null, async (raw) => {
      const got = await raw.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [MaintenanceService.LOCK_KEY]);
      if (!got.rows[0]?.ok) return;                       // another instance is doing this tick
      this.counters.ledTicks++;
      // From here on every statement is savepointed — see `savepointed` above for
      // the failure this prevents.
      const c = this.savepointed(raw);

      // Expired sessions, kept for a short grace period so "who was online"
      // reporting and any in-flight support question still have something to
      // look at, then removed.
      const staff = await c.query(
        `DELETE FROM platform.app_session WHERE expires_at < now() - ($1 || ' days')::interval`,
        [String(this.sessionGraceDays)]);
      const resident = await c.query(
        `DELETE FROM property.portal_session WHERE expires_at < now() - ($1 || ' days')::interval`,
        [String(this.sessionGraceDays)]);
      this.counters.sessionsPurged += (staff.rowCount ?? 0) + (resident.rowCount ?? 0);

      // Idempotency keys: same retention the request-path prune used, just no
      // longer paid for by whoever happened to be submitting a form.
      await c.query(`DELETE FROM platform.idempotency_key WHERE created_at < now() - interval '48 hours'`)
        .catch(() => undefined);

      await c.query(
        `DELETE FROM platform.login_event WHERE at < now() - ($1 || ' days')::interval`,
        [String(this.loginEventDays)]).catch(() => undefined);

      /* ---- The two things a migration leaves behind ----------------------
       *
       * ONE-TIME PASSWORDS. imports.import_credential holds the list a staff
       * sign-in load generated. It is deleted as it is READ, and that read also
       * clears anything already expired — which is a complete answer only for
       * the lists somebody comes back for. Nobody collects the list from a load
       * that went wrong, so nobody calls that endpoint again, so the row simply
       * stayed: plaintext one-time passwords in the database and in every backup
       * taken afterwards, long past the hour they were good for. What the module
       * promises is "it expires by itself whether or not anybody collects it",
       * and this line is what actually keeps that promise.
       *
       * ABANDONED UPLOADS. imports.import_chunk holds the raw file while it is
       * being uploaded, and a load deletes it once the rows are staged. An
       * upload that was never started — browser closed, wrong file, operator
       * changed their mind — kept every byte for ever, and the ceiling on one of
       * those is half a gigabyte. Only slices of a batch still sitting in
       * 'uploading' and untouched for a week are swept, so an upload in progress
       * and a load waiting to be resumed are both safe. The batch is then closed
       * as `cancelled` — deleting the bytes without saying so left it reported as
       * still running for ever; see the note on that statement.
       * ------------------------------------------------------------------ */
      const creds = await c.query(
        `DELETE FROM imports.import_credential WHERE expires_at < now()`).catch(() => undefined);
      this.counters.credentialsPurged += creds?.rowCount ?? 0;
      if (this.abandonedUploadDays > 0) {
        const chunks = await c.query(
          `DELETE FROM imports.import_chunk ch
            USING imports.import_batch b
            WHERE b.id = ch.batch_id
              AND b.upload_complete = false
              AND b.status = 'uploading'
              AND COALESCE(b.heartbeat_at, b.received_at) < now() - ($1 || ' days')::interval`,
          [String(this.abandonedUploadDays)]).catch(() => undefined);
        this.counters.uploadChunksPurged += chunks?.rowCount ?? 0;

        /* …and then say so on the BATCH, which the delete above did not.
         *
         * Deleting the chunks left the row in 'uploading', which is not in
         * TERMINAL_BATCH_STATUSES — so as far as every caller was concerned the
         * upload was still going. The migration wizard reads exactly that list
         * to decide what is "still running", so it went on offering to reattach
         * to a batch whose bytes this sweep had already deleted, for ever, and
         * one more accumulated every time somebody closed the browser mid-upload.
         * An upload we have just made unresumable must SAY it is over.
         *
         * `cancelled` is the honest terminal value — the operator abandoned it,
         * which is precisely what the status means — and `error_message` carries
         * a reason a person can read rather than an empty cancelled row they have
         * to guess at. Same predicate as the delete above, run after it, so the
         * two can never disagree about which batches were swept. */
        const abandoned = await c.query(
          `UPDATE imports.import_batch b
              SET status = 'cancelled',
                  stage = 'abandoned',
                  processed_at = COALESCE(b.processed_at, now()),
                  error_message = 'Upload abandoned. No slice of this file arrived for '
                    || $1 || ' days, so the partial upload was discarded and the batch closed. '
                    || 'Nothing was loaded. Upload the file again to start a new load.'
            WHERE b.upload_complete = false
              AND b.status = 'uploading'
              AND COALESCE(b.heartbeat_at, b.received_at) < now() - ($1 || ' days')::interval`,
          [String(this.abandonedUploadDays)]).catch(() => undefined);
        this.counters.uploadsAbandoned += abandoned?.rowCount ?? 0;

        /* The OTHER way the bytes survive, and the one the abandoned-upload
         * sweep above cannot see. A load deletes its chunks at the END of
         * staging — after the rows are written. A batch that fails DURING
         * parsing never reaches that line: an empty file, a file with no header
         * row, a wrong delimiter, a worker killed mid-parse. It then sits in
         * 'failed' (or 'cancelled', which never staged at all), which is not
         * 'uploading', so nothing above matches it and the raw text of a
         * council's customer extract stays in the database for ever because the
         * file was slightly wrong.
         *
         * A batch in a terminal state is never going to be parsed again — the
         * wizard re-uploads rather than resumes one — so its slices go on the
         * same short window. */
        const stranded = await c.query(
          `DELETE FROM imports.import_chunk ch
            USING imports.import_batch b
            WHERE b.id = ch.batch_id
              AND b.status IN ('failed','cancelled','completed','partially_completed','reverted')
              AND COALESCE(b.processed_at, b.heartbeat_at, b.received_at) < now() - ($1 || ' days')::interval`,
          [String(this.abandonedUploadDays)]).catch(() => undefined);
        this.counters.uploadChunksPurged += stranded?.rowCount ?? 0;
      }

      /* SEAL the audit rows written since the last tick (migration 0326), so a
         change is under the hash chain within about a minute of being made. */
      await c.query(`SELECT audit.seal(20000)`).catch(() => undefined);

      await this.sweepMigrationLedger(c);
      await this.sweepTranscripts(c);

      // Retention on the two tables that hold personal information forever —
      // see the note on the settings above. Batched by primary key through a
      // subselect so one tick can never turn into an unbounded delete.
      if (this.auditRetentionDays > 0) {
        // The exemption is applied in the SUBSELECT, so an exempt row is never
        // even a candidate — it is not selected and then filtered out, which is
        // the version that quietly starves the sweep once a council has a lot of
        // governance history.
        /* Through audit.purge (migration 0326), the one function the append-only
           guard lets delete: it seals first, removes only sealed rows, and leaves
           each removed row's sequence number and hash in audit.audit_purged so
           the chain can still be checked end to end. */
        const r = await c.query(
          `SELECT audit.purge($1::int, $2::int, $3::text[]) AS n`,
          [this.auditRetentionDays, this.retentionBatch,
           MaintenanceService.AUDIT_RETENTION_EXEMPT.map((e) => e.table)]).catch(() => undefined);
        this.counters.auditPurged += Number(r?.rows?.[0]?.n ?? 0);
      }
      if (this.notificationRetentionDays > 0) {
        const r = await c.query(
          `DELETE FROM property.notification_delivery
            WHERE id IN (SELECT id FROM property.notification_delivery
                          WHERE created_at < now() - ($1 || ' days')::interval
                          ORDER BY created_at LIMIT $2)`,
          [String(this.notificationRetentionDays), this.retentionBatch]).catch(() => undefined);
        this.counters.notificationsPurged += r?.rowCount ?? 0;
      }

      // Alert history. Not personal information, but it is one row per alert
      // forever, and a system that alerts is a system that will eventually have
      // alerted a great many times.
      if (this.opsEventRetentionDays > 0) {
        await c.query(
          `DELETE FROM platform.ops_event
            WHERE id IN (SELECT id FROM platform.ops_event
                          WHERE at < now() - ($1 || ' days')::interval
                          ORDER BY id LIMIT $2)`,
          [String(this.opsEventRetentionDays), this.retentionBatch]).catch(() => undefined);
      }
    });

    // Job housekeeping runs outside the lock transaction: both statements are
    // idempotent and safe to race, and keeping them out keeps the locked
    // transaction as short as possible.
    this.counters.jobsReaped += await this.jobs.reapStale(council, this.staleJobMs).catch(() => 0);
    this.counters.jobsPurged += await this.jobs.purgeFinished(council, this.jobRetentionDays).catch(() => 0);

    // Registered work last, and individually guarded. The health watchdog runs
    // from here; if it fails, the tick it is attached to must still be a
    // successful tick.
    for (const hook of this.councilHooks) {
      try {
        await hook.run(council);
      } catch (e: any) {
        this.counters.hookFailures++;
        this.log.warn(`Maintenance hook '${hook.name}' failed for ${council}: ${e?.message || e}`);
      }
    }
  }

  /**
   * The migration ledger retention.
   *
   * ERASE THE COPY, KEEP THE LEDGER — the same sentence the resident erasure is
   * built on, applied to a table that is not about one person but about all of
   * them. What survives every pass is the row number, the natural key, the
   * verdict, the action and the record the row produced, which is exactly what a
   * re-run and an audit of the load need. What goes is the copy of the register.
   *
   * IDEMPOTENT BY CONSTRUCTION. Each phase selects only batches it has not
   * already marked, does one bounded pass over them, and marks them. Running it
   * every sixty seconds for a year touches a finished batch twice in total. The
   * marker also carries a second meaning the operator can read: a batch with
   * ledger_redacted_at set can no longer be reverted, because the before-values
   * revert would need went with the redaction.
   */
  private async sweepMigrationLedger(c: SweepClient): Promise<void> {
    if (!(this.ledgerRetentionDays > 0)) return;
    const NOTICE = JSON.stringify({ erased: true, reason: 'migration ledger retention' });

    // ---- PHASE 1: the applied rows of a finished batch ---------------------
    // 'processing' and 'validating' are deliberately absent: a load that is
    // still running, or is stopped half way and waiting to be resumed, still
    // needs its raw text. Only a batch that has finished is a candidate.
    const due = await c.query(
      `SELECT id FROM imports.import_batch
        WHERE ledger_redacted_at IS NULL
          AND status IN ('completed','partially_completed','failed','cancelled','reverted')
          AND COALESCE(processed_at, heartbeat_at, received_at) < now() - ($1 || ' days')::interval
        ORDER BY COALESCE(processed_at, heartbeat_at, received_at)
        LIMIT 25`,
      [String(this.ledgerRetentionDays)]).catch(() => undefined);
    const ids: string[] = (due?.rows ?? []).map((r: any) => r.id);
    if (ids.length) {
      /* BOUNDED, for the same reason the audit and notification sweeps above are.
       *
       * This used to be one unbounded `UPDATE … WHERE batch_id = ANY(…)` over
       * every row of up to twenty-five finished batches. On a cutover that is not
       * a tidy-up, it is a rewrite of the whole shadow copy of the council in one
       * statement: measured on this hardware at ~1.1s per 100,000 rows, so
       * twenty-five cutover-sized batches is ~28s against a 30s
       * `statement_timeout` — before any interactive traffic is competing for the
       * same two cores. And the failure is not "it takes a while": the statement
       * errors, the sweep's transaction is poisoned, and every sweep after it in
       * the same transaction silently stops happening (see `savepointed`).
       *
       * It is also a multi-gigabyte WAL burst and a full table's worth of dead
       * rows produced by a background timer nobody is watching.
       *
       * So: one capped pass per tick, and a batch is only MARKED once it has no
       * unredacted rows left. Idempotency is unchanged — the marker still means
       * "this batch is done" — it just now means it honestly. A backlog works off
       * over a few minutes of ticks instead of in one statement. */
      const rows = await c.query(
        `WITH todo AS (
            SELECT id FROM imports.import_row
             WHERE batch_id = ANY($1::uuid[]) AND status <> 'error'
               AND raw IS DISTINCT FROM $2::jsonb
             ORDER BY id LIMIT $3)
         UPDATE imports.import_row r
            SET raw = $2::jsonb, mapped = '{}'::jsonb, error_message = NULL
           FROM todo WHERE r.id = todo.id`,
        [ids, NOTICE, this.retentionBatch]).catch(() => undefined);
      // The undo log's copy of what a load overwrote. The artifact row stays —
      // which record was written, by which batch, insert or update — because
      // that is the audit of the load; only the prior VALUES go. Bounded on the
      // same budget, and for the same reason.
      const arts = await c.query(
        `WITH todo AS (
            SELECT id FROM imports.import_artifact
             WHERE batch_id = ANY($1::uuid[]) AND before_data IS NOT NULL
               AND before_data IS DISTINCT FROM $2::jsonb
             ORDER BY id LIMIT $3)
         UPDATE imports.import_artifact a SET before_data = $2::jsonb
           FROM todo WHERE a.id = todo.id`,
        [ids, NOTICE, this.retentionBatch]).catch(() => undefined);
      // Any slices that outlived their parse, belt and braces with the sweep above.
      await c.query(`DELETE FROM imports.import_chunk WHERE batch_id = ANY($1::uuid[])`, [ids])
        .catch(() => undefined);
      // Only the batches this pass actually finished. A batch still carrying an
      // unredacted row keeps ledger_redacted_at NULL, so it is picked up again on
      // the next tick — and, just as importantly, is not yet reported to an
      // operator as un-revertable while its before-values are still there.
      const done = await c.query(
        `UPDATE imports.import_batch b SET ledger_redacted_at = now()
          WHERE b.id = ANY($1::uuid[])
            AND NOT EXISTS (SELECT 1 FROM imports.import_row r
                             WHERE r.batch_id = b.id AND r.status <> 'error'
                               AND r.raw IS DISTINCT FROM $2::jsonb)
            AND NOT EXISTS (SELECT 1 FROM imports.import_artifact a
                             WHERE a.batch_id = b.id AND a.before_data IS NOT NULL
                               AND a.before_data IS DISTINCT FROM $2::jsonb)`,
        [ids, NOTICE]).catch(() => undefined);
      this.counters.ledgerRowsRedacted += (rows?.rowCount ?? 0) + (arts?.rowCount ?? 0);
      this.counters.ledgerBatchesRedacted += done?.rowCount ?? 0;
    }

    // ---- PHASE 2: the error rows, on the longer window --------------------
    // An error row is the one verdict somebody still has to read, so it outlives
    // the applied rows — and then expires on its own rather than waiting for
    // anybody to remember it.
    //
    // AND ITS MESSAGE GOES WITH IT. Phase 1 clears `error_message` only for rows
    // that are NOT errors, and phase 2 used to clear `raw` and `mapped` and stop
    // there — so the one field that quotes the file survived both windows. These
    // messages are not abstract: `Street "Example, Sampletown" is not in the
    // register`, `"J Citizen" matches more than one customer`. That is a fragment
    // of the council's extract, outliving by design the retention that exists to
    // remove it, and sitting in every backup taken in between.
    //
    // The meaning is what is worth keeping, so it is kept: every double-quoted
    // fragment is replaced with `"…"` and the rest of the sentence — which row,
    // which rule, what to do about it — is left intact. The loaders quote data
    // and only data, by convention, so `Street "…" is not in the register — load
    // Streets first` still tells an operator exactly what failed and why. Bare
    // natural keys (`Property 41200 is not in the register`) stay, because the
    // ledger keeps each row's natural key anyway; redacting it from the sentence
    // while it sits in the column next to it would be theatre.
    if (!(this.ledgerErrorRetentionDays > 0)) return;
    const dueErrors = await c.query(
      `SELECT id FROM imports.import_batch
        WHERE ledger_redacted_at IS NOT NULL
          AND ledger_error_redacted_at IS NULL
          AND COALESCE(processed_at, heartbeat_at, received_at) < now() - ($1 || ' days')::interval
        ORDER BY ledger_redacted_at
        LIMIT 25`,
      [String(this.ledgerErrorRetentionDays)]).catch(() => undefined);
    const errIds: string[] = (dueErrors?.rows ?? []).map((r: any) => r.id);
    if (errIds.length) {
      /* BOUNDED AND CONDITIONAL — phase 1's shape, for phase 1's reason and one
       * worse one.
       *
       * This was the old unbounded `UPDATE … WHERE batch_id = ANY(…)`, over the
       * error rows of up to twenty-five batches, followed by a statement that
       * marked all twenty-five error-redacted whatever happened. On a cutover
       * batch with 80,000 rejected rows the UPDATE exceeds `statement_timeout`,
       * `savepointed` rolls it back and rethrows, the `.catch` swallowed it —
       * and the very next statement, on a transaction that is still perfectly
       * healthy, wrote the marker and committed. The selector above requires
       * `ledger_error_redacted_at IS NULL`, so those batches were never looked
       * at again.
       *
       * What that leaves behind is not abstract: `raw`, `mapped` and the quoted
       * fragments of the council's own extract in `error_message` survive
       * permanently, in the database and in every backup taken afterwards, while
       * the batch reports itself as redacted. A retention that says it destroyed
       * something it still holds is worse than no retention, because it is the
       * answer somebody gives to a resident.
       *
       * So: one capped pass per tick, and a batch is MARKED only once it has no
       * unredacted error row left. `raw` is the progress marker for exactly the
       * reason it is in phase 1 — it and the marker are written by the same
       * statement, so a row whose `raw` is the notice has had its message
       * redacted too. A backlog works off over a few ticks instead of in one
       * statement, and the marker means what it says. */
      const rows = await c.query(
        `WITH todo AS (
            SELECT id FROM imports.import_row
             WHERE batch_id = ANY($1::uuid[]) AND status = 'error'
               AND raw IS DISTINCT FROM $2::jsonb
             ORDER BY id LIMIT $3)
         UPDATE imports.import_row r
            SET raw = $2::jsonb, mapped = '{}'::jsonb,
                error_message = regexp_replace(r.error_message, '"[^"]*"', '"…"', 'g')
           FROM todo WHERE r.id = todo.id`,
        [errIds, NOTICE, this.retentionBatch]).catch((e: any) => {
          /* RECORDED, not swallowed. A `.catch(() => undefined)` that is then
           * followed by a "this is done" marker is the shape of the defect
           * above; the marker is conditional now, so a failure here can no
           * longer lie, but a retention that quietly fails every tick for a
           * month is still a retention nobody is doing. It surfaces on /ops
           * alongside the other maintenance counters. */
          this.counters.ledgerSweepFailures++;
          this.log.warn(
            `Migration ledger error-row redaction failed for ${errIds.length} batch(es); ` +
            `they keep ledger_error_redacted_at NULL and are retried next tick: ${e?.message || e}`);
          return undefined;
        });
      const done = await c.query(
        `UPDATE imports.import_batch b SET ledger_error_redacted_at = now()
          WHERE b.id = ANY($1::uuid[])
            AND NOT EXISTS (SELECT 1 FROM imports.import_row r
                             WHERE r.batch_id = b.id AND r.status = 'error'
                               AND r.raw IS DISTINCT FROM $2::jsonb)`,
        [errIds, NOTICE]).catch(() => undefined);
      this.counters.ledgerRowsRedacted += rows?.rowCount ?? 0;
      this.counters.ledgerErrorBatchesRedacted += done?.rowCount ?? 0;
    }
  }

  /**
   * The meeting transcript retention.
   *
   * The clock runs from CONFIRMATION of the minutes, not from the meeting: a
   * transcript exists to draft the minutes and to defend their wording, and
   * neither of those is finished until the council has confirmed them. A meeting
   * whose minutes were never confirmed keeps its transcript, and that is the
   * right answer rather than an oversight — the disposal is tied to the event
   * that ends the purpose.
   *
   * The segments are DELETED (they are the words, split up) and the transcript
   * row is KEPT with `disposed_at` set (it is the record that a transcript was
   * held and disposed of, which a deletion would replace with silence).
   */
  private async sweepTranscripts(c: SweepClient): Promise<void> {
    if (!(this.transcriptRetentionDays > 0)) return;
    const due = await c.query(
      `SELECT t.id FROM property.gov_transcript t
         JOIN property.gov_minutes m ON m.meeting_id = t.meeting_id
        WHERE t.disposed_at IS NULL
          AND m.status = 'confirmed'
          AND m.confirmed_at IS NOT NULL
          AND m.confirmed_at < now() - ($1 || ' days')::interval
        ORDER BY m.confirmed_at
        LIMIT 25`,
      [String(this.transcriptRetentionDays)]).catch(() => undefined);
    const ids: string[] = (due?.rows ?? []).map((r: any) => r.id);
    if (!ids.length) return;
    await c.query(`DELETE FROM property.gov_transcript_segment WHERE transcript_id = ANY($1::uuid[])`, [ids])
      .catch(() => undefined);
    // `byte_size` is deliberately NOT cleared. It is not the words: it is one of
    // the facts the surviving row exists to state, alongside where the transcript
    // came from, who filed it, and when it was destroyed — migration 0208 says so
    // in as many words ("how large it was"). Zeroing it turned "we destroyed
    // 4.2 MB of verbatim closed-session transcript on this date" into "we
    // destroyed nothing", which is the one thing a disposal record must not be
    // able to say. The words are gone either way; the size is evidence, not text.
    const r = await c.query(
      `UPDATE property.gov_transcript
          SET raw_text = NULL, disposed_at = now(),
              status_detail = 'Disposed of under the transcript retention: the minutes of this meeting were confirmed more than the retention period ago, so the verbatim text and its segments have been destroyed. This row is the record that a transcript was held and disposed of — including how large it was. The minutes themselves are unaffected and are retained permanently.'
        WHERE id = ANY($1::uuid[])`, [ids]).catch(() => undefined);
    this.counters.transcriptsDisposed += r?.rowCount ?? 0;
  }
}
