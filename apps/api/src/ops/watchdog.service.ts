import { BadRequestException } from '@nestjs/common';
import { transportFaults } from '../common/transport-policy';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { hostname } from 'os';
import { readdirSync, statfsSync, statSync } from 'fs';
import { join } from 'path';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { EmailService } from '../email/email.service';
import { AI_BREAKER } from '../servicerequests/ai.breaker';
import { APP_BUILD } from '../version';
import { logStatus } from '../logging/file-logger';
import { redact } from '../logging/redact';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { AttachmentConsistencyService } from '../storage/attachment-consistency.service';
import { SecuritySettingsService } from '../storage/security-settings.service';
import { MalwareScanService } from '../storage/malware-scan.service';

/**
 * The watchdog: the part of LGERP that tells somebody it is broken, before a
 * resident does.
 *
 * ## What was wrong
 *
 * `/metrics` and `/metrics.json` are good, and on a single council box there is
 * nothing scraping them, so they help nobody. Meanwhile every one of these
 * failures was completely silent: the job queue dead-lettering (so a resident's
 * confirmation email is never sent, and the queue looks clean); email
 * misconfigured (so every notification fails); the disk filling; and last
 * night's backup not running. The last one is the expensive one — a backup that
 * silently stopped two months ago is not noticed until the day it is needed,
 * and on that day it is worth more than everything else on this list combined.
 *
 * ## Where it runs, and why there
 *
 * On the existing maintenance tick (see MaintenanceService.onCouncilTick). That
 * timer already exists, already runs once a minute per council, already knows
 * how to survive a database outage, and already has a leader-election pattern.
 * A second timer would have been a second thing to disable, a second thing to
 * get wrong, and two schedules drifting against each other.
 *
 * Evaluation happens on every instance (some checks, like free disk space, are
 * about THIS machine). Recording and alerting happen under a Postgres advisory
 * lock, so five instances produce one alert, not five.
 *
 * ## Three rules that this stands or falls on
 *
 * 1. **An alert storm is worse than no alerting.** A check that fails every
 *    tick must email once. See `reconcile` — the state and the cool-down live in
 *    the database, so they survive a restart, and everything due in one tick is
 *    sent as ONE message rather than one per check.
 * 2. **Every alert gets a resolution.** An alert with no "resolved" is an alert
 *    people learn to ignore, and then the alerting is decorative.
 * 3. **Nothing here may break the tick or a request.** Every check is
 *    individually guarded; a check that throws becomes a failing check with a
 *    sentence saying so, never an exception.
 *
 * ## And when the broken thing IS email?
 *
 * An alert about email failing, sent by email, is a joke. So: the alert is
 * recorded in `platform.ops_event` with `delivered=false` and the delivery
 * error BEFORE anything is sent, the failure to send is recorded in
 * `platform.ops_alert_status`, both are shown on Administration → System Health
 * (which needs no email at all), and the same text goes to the log file. The
 * screen is the answer; email is the convenience.
 *
 * Alerts are also sent DIRECTLY, never via `sendQueued` — an alert about a dead
 * job queue must not be put in the dead job queue.
 */

/** One check's answer. `detail` is a sentence a person can read; `advice` says
 *  what to do about it, because a stack trace is not an action. */
export type CheckResult = {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
  advice?: string;
  info?: Record<string, any>;
};

type StateRow = {
  check_key: string; label: string | null; ok: boolean; detail: string | null;
  since: string; last_run_at: string | null; last_ok_at: string | null; last_fail_at: string | null;
  fail_count: number; last_alert_at: string | null; alert_count: number;
};

const num = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) ? n : fallback;
};

@Injectable()
export class WatchdogService implements OnApplicationBootstrap {
  private readonly log = new Logger('Watchdog');

  /** Its own advisory lock: distinct from the maintenance sweep's so the two
   *  can never block each other, and distinct from every other feature's. */
  private static readonly LOCK_KEY = 728_411_902;

  private readonly enabled = (process.env.WATCHDOG ?? 'true') !== 'false';

  /** Where alerts go. Unset = no email is ever sent; the checks still run and
   *  the System Health screen still shows everything. Quiet by default. */
  private readonly recipients = (process.env.OPS_ALERT_EMAIL || '')
    .split(',').map((s) => s.trim()).filter((s) => s.includes('@'));

  /* -- thresholds, all with defaults chosen to be quiet on a healthy system -- */
  private readonly failThreshold = Math.max(1, num('WATCHDOG_FAIL_THRESHOLD', 2));
  private readonly cooldownMs = Math.max(60_000, num('WATCHDOG_ALERT_COOLDOWN_MINUTES', 360) * 60_000);
  private readonly dbTimeoutMs = num('WATCHDOG_DB_TIMEOUT_MS', 5_000);
  private readonly stuckJobMs = num('WATCHDOG_STUCK_JOB_MS', 900_000);       // 15 min
  private readonly backlogMs = num('WATCHDOG_BACKLOG_MS', 900_000);          // 15 min
  private readonly deadLetterMax = num('WATCHDOG_DEAD_LETTER_MAX', 0);
  private readonly diskMinPct = num('WATCHDOG_DISK_MIN_PCT', 10);
  private readonly diskMinMb = num('WATCHDOG_DISK_MIN_MB', 500);
  private readonly poolWaitingMax = num('WATCHDOG_POOL_WAITING_MAX', 5);
  private readonly backupMaxHours = num('WATCHDOG_BACKUP_MAX_HOURS', 36);
  private readonly dbMaxGb = num('OPS_DB_MAX_GB', 0);                        // 0 = don't watch size
  private readonly backupDir = (process.env.BACKUP_DIR || '').trim();

  /** Visible in /metrics.json and on the health screen. */
  readonly counters = { runs: 0, ledRuns: 0, checksFailed: 0, alertsSent: 0, alertsUndeliverable: 0, recoveriesSent: 0 };

  constructor(
    private readonly tenant: TenantService,
    private readonly maintenance: MaintenanceService,
    private readonly email: EmailService,
    private readonly attachments: AttachmentStorageService,
    private readonly attachmentCheck: AttachmentConsistencyService,
    private readonly security: SecuritySettingsService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.enabled) { this.log.log('Watchdog disabled (WATCHDOG=false).'); return; }
    this.maintenance.onCouncilTick('watchdog', async (council) => { await this.runFor(council); });
    this.log.log(this.recipients.length
      ? `Watching system health; alerts go to ${this.recipients.length} address(es).`
      : 'Watching system health. No OPS_ALERT_EMAIL is set, so nothing will be emailed — Administration → System Health shows the results.');
  }

  // ===========================================================================
  // THE CHECKS
  // ===========================================================================

  /**
   * Evaluate everything. Never throws: each check is wrapped, and a check that
   * blows up becomes a failing check that says so. That is the honest answer —
   * "the disk check itself is broken" is a real problem — and it is what stops
   * one bad check from taking the maintenance tick with it.
   */
  async evaluate(council: string): Promise<CheckResult[]> {
    const checks: Array<[string, () => Promise<CheckResult>]> = [
      ['database', () => this.checkDatabase(council)],
      ['job_queue', () => this.checkJobQueue(council)],
      ['email', () => this.checkEmail(council)],
      ['backup', () => this.checkBackup(council)],
      ['disk', () => this.checkDisk()],
      ['database_size', () => this.checkDatabaseSize(council)],
      ['db_pool', () => this.checkPool(council)],
      ['attachment_store', () => this.checkAttachmentStore(council)],
      ['ai_provider', () => this.checkAiProvider()],
      ['malware_scanner', () => this.checkMalwareScanner(council)],
      ['outside_connections', () => this.checkOutsideConnections(council)],
      ['siem', () => this.checkSiem(council)],
      ['transport_security', async () => this.checkTransportSecurity()],
    ];
    const out: CheckResult[] = [];
    for (const [key, run] of checks) {
      try {
        out.push(await run());
      } catch (e: any) {
        out.push({
          key, label: key, ok: false,
          detail: `This check could not be run: ${redact(String(e?.message || e)).slice(0, 300)}`,
          advice: 'This usually means the database was unreachable at that moment, or a configured folder no longer exists.',
        });
      }
    }
    return out;
  }

  /**
   * Build 34 (item 24). Uploads are held while the scanner cannot be reached,
   * so a scanner that is down is something residents and officers feel at once.
   * A harmful file refused in the last day is shown too, so it is seen.
   */
  /** Build 56 (remediation plan SEC-01, SEC-04): what start-up found about how
   *  this server is reached and what it connects with. See common/transport-policy.ts. */
  private checkTransportSecurity(): CheckResult {
    const faults = transportFaults();
    if (!faults.length) return { key: 'transport_security', label: 'TLS, CORS and secrets', ok: true, detail: 'The API is reached over TLS or through a declared TLS proxy, and its database password is not a well-known default.' };
    return { key: 'transport_security', label: 'TLS, CORS and secrets', ok: false, detail: faults.map((f) => f.message).join(' '), advice: faults.map((f) => f.fix).join(' '), info: { codes: faults.map((f) => f.code) } };
  }

  private async checkMalwareScanner(council: string): Promise<CheckResult> {
    const s = await this.security.get(council);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE kind='infected' AND at > now() - interval '24 hours')::int AS infected,
              count(*) FILTER (WHERE kind='scanner_unavailable' AND at > now() - interval '1 hour')::int AS held
         FROM platform.malware_event`);
    if (!s.scanEnabled || !s.scanHost) {
      return { key: 'malware_scanner', label: 'Malware scanning', ok: true, detail: 'Malware scanning of uploads is switched off.', info: { enabled: false } };
    }
    const alive = await MalwareScanService.ping(s.scanHost, s.scanPort, 4000);
    const ok = alive && !r?.infected;
    return {
      key: 'malware_scanner', label: 'Malware scanning', ok,
      detail: !alive
        ? `The scanner at ${s.scanHost}:${s.scanPort} is not answering, so uploads are being held${r?.held ? ` (${r.held} in the last hour)` : ''}.`
        : r?.infected ? `The scanner is answering. ${r.infected} harmful file${r.infected === 1 ? ' was' : 's were'} refused in the last 24 hours.`
        : 'The scanner is answering and every upload is being checked.',
      advice: ok ? undefined : !alive
        ? 'Start the ClamAV daemon (clamd) on the server named in Administration, Security settings, and check the port. Uploads go through again as soon as it answers.'
        : 'Each refused file is listed under Administration, Security settings, with who sent it and where. Nothing harmful was stored.',
      info: { enabled: true, answering: alive, infected24h: r?.infected ?? 0, held1h: r?.held ?? 0 },
    };
  }

  /** Build 34 (items 20 and 21). Messages to outside systems, the field service system among them, and SFTP deliveries that are failing. */
  private async checkOutsideConnections(council: string): Promise<CheckResult> {
    const [r] = await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.agency_message WHERE status IN ('failed','gave_up','rejected') AND COALESCE(completed_at, last_attempt_at, created_at) > now() - interval '24 hours') AS msgs,
              (SELECT string_agg(DISTINCT channel, ', ') FROM property.agency_message WHERE status IN ('failed','gave_up','rejected') AND COALESCE(completed_at, last_attempt_at, created_at) > now() - interval '24 hours') AS channels,
              (SELECT count(*)::int FROM property.sftp_delivery WHERE status IN ('failed','gave_up') AND created_at > now() - interval '7 days') AS files`).catch(() => [{ msgs: 0, files: 0 }]);
    const ok = !r?.msgs && !r?.files;
    const parts: string[] = [];
    if (r?.msgs) parts.push(`${r.msgs} message${r.msgs === 1 ? '' : 's'} to outside systems (${r.channels}) failed or were refused in the last 24 hours`);
    if (r?.files) parts.push(`${r.files} SFTP deliver${r.files === 1 ? 'y has' : 'ies have'} failed in the last 7 days`);
    return {
      key: 'outside_connections', label: 'Outside connections and SFTP', ok,
      detail: ok ? 'Messages to outside systems and SFTP deliveries are going through.' : `${parts.join('; ')}.`,
      advice: ok ? undefined : 'Open Administration, Outside Connections. Each failure shows the reason; failed messages are tried again automatically and can be sent again by hand once the cause is fixed.',
      info: { failedMessages24h: r?.msgs ?? 0, failedFiles7d: r?.files ?? 0 },
    };
  }

  /** Build 34 (item 22). Security events reaching the council's SIEM. */
  private async checkSiem(council: string): Promise<CheckResult> {
    const rows = await this.tenant.query<any>(council,
      `SELECT name, last_sent_at, last_error, last_error_at FROM platform.siem_destination WHERE is_active`).catch(() => [] as any[]);
    if (!rows.length) return { key: 'siem', label: 'SIEM forwarding', ok: true, detail: 'No SIEM destination is set up.', info: { destinations: 0 } };
    const failing = rows.filter((d) => d.last_error);
    const ok = !failing.length;
    return {
      key: 'siem', label: 'SIEM forwarding', ok,
      detail: ok
        ? `Security events are being forwarded to ${rows.map((d) => d.name).join(', ')}.`
        : failing.map((d) => `${d.name}: ${redact(String(d.last_error)).slice(0, 200)}`).join('; '),
      advice: ok ? undefined : 'Events are kept and sent from where they stopped once the destination answers again. Check the address, the certificate or the app registration under Administration, SIEM forwarding.',
      info: { destinations: rows.length, failing: failing.length },
    };
  }

  /** Can we reach the database at all, and how long did it take? */
  private async checkDatabase(council: string): Promise<CheckResult> {
    const t0 = Date.now();
    const ok = await this.tenant.ping(council, this.dbTimeoutMs);
    const ms = Date.now() - t0;
    return {
      key: 'database', label: 'Database', ok,
      detail: ok
        ? `The ${council} database answered in ${ms} ms.`
        : `The ${council} database did not answer within ${this.dbTimeoutMs} ms.`,
      advice: ok ? undefined
        : 'Nothing in LGERP works while this is true. Check that the PostgreSQL service is running on the database server, and that this machine can reach it.',
      info: { responseMs: ms },
    };
  }

  /**
   * The queue in one check: dead letters, work stuck in flight, and a backlog
   * that is not draining. Three ways for background work to stop, all of them
   * silent — a dead-lettered email job is a notice a resident never received,
   * and the queue looks empty afterwards.
   */
  private async checkJobQueue(council: string): Promise<CheckResult> {
    const rows = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status='failed' AND dismissed_at IS NULL)::int AS dead,
              count(*) FILTER (WHERE status='running' AND locked_at < now() - ($1 || ' milliseconds')::interval)::int AS stuck,
              count(*) FILTER (WHERE status='queued'  AND run_at   < now() - ($2 || ' milliseconds')::interval)::int AS backlog,
              count(*) FILTER (WHERE status='queued')::int  AS queued,
              count(*) FILTER (WHERE status='running')::int AS running,
              (SELECT queue || ': ' || COALESCE(last_error,'(no message)')
                 FROM platform.job WHERE status='failed' AND dismissed_at IS NULL ORDER BY finished_at DESC NULLS LAST LIMIT 1) AS worst
         FROM platform.job`,
      [String(this.stuckJobMs), String(this.backlogMs)]);
    const r = rows[0] || { dead: 0, stuck: 0, backlog: 0, queued: 0, running: 0, worst: null };
    const problems: string[] = [];
    if (r.dead > this.deadLetterMax) problems.push(`${r.dead} job${r.dead === 1 ? ' has' : 's have'} failed permanently and will not be retried`);
    if (r.stuck > 0) problems.push(`${r.stuck} job${r.stuck === 1 ? ' has' : 's have'} been running for more than ${Math.round(this.stuckJobMs / 60_000)} minutes`);
    if (r.backlog > 0) problems.push(`${r.backlog} job${r.backlog === 1 ? ' is' : 's are'} overdue by more than ${Math.round(this.backlogMs / 60_000)} minutes`);
    const ok = problems.length === 0;
    return {
      key: 'job_queue', label: 'Background job queue', ok,
      detail: ok
        ? `The queue is healthy — ${r.queued} waiting, ${r.running} running, no dead letters.`
        : `${problems.join('; ')}. Most recent failure — ${redact(String(r.worst || 'unknown')).slice(0, 300)}.`,
      advice: ok ? undefined
        : 'Background work includes every emailed notice and receipt, so anything stuck here is something a resident did not receive. Open Administration → System Health for the detail; jobs stay in the queue and can be retried once the cause is fixed.',
      info: { dead: r.dead, stuck: r.stuck, backlog: r.backlog, queued: r.queued, running: r.running },
    };
  }

  /**
   * Is email actually working?
   *
   * Built on the pattern EmailService already established: a queued email that
   * cannot be sent FAILS rather than completing quietly, so it dead-letters with
   * the provider's reason attached. Counting those is a direct measure of
   * "notices the council believes it sent and did not".
   */
  private async checkEmail(council: string): Promise<CheckResult> {
    const rows = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS failed,
              max(finished_at) AS last_failed_at,
              (array_agg(last_error ORDER BY finished_at DESC))[1] AS last_error
         FROM platform.job
        WHERE queue='email' AND status='failed' AND dismissed_at IS NULL AND COALESCE(finished_at, now()) > now() - interval '24 hours'`);
    const r = rows[0] || { failed: 0, last_error: null };
    const cfg = await this.email.settingsForUi(council).catch(() => null as any);
    const configured = !!cfg?.enabled && !!cfg?.fromEmail
      && (cfg.provider === 'graph' ? !!(cfg.tenantId && cfg.clientId && cfg.hasClientSecret && cfg.senderUpn) : !!cfg.host);

    // Alerting that cannot be delivered is itself a fault worth showing, even
    // though (by definition) it cannot be emailed to anyone.
    if (this.recipients.length && !configured) {
      return {
        key: 'email', label: 'Email', ok: false,
        detail: `Alerts are addressed to ${this.recipients.length} recipient(s) but email sending is not set up, so no alert can ever be delivered.`,
        advice: 'Set up email under Administration → Integrations → All Integrations → Email account, then send a test message. Until then this screen is the only place alerts appear.',
        info: { configured, failedLast24h: r.failed },
      };
    }
    const ok = r.failed === 0;
    return {
      key: 'email', label: 'Email', ok,
      detail: ok
        ? (configured ? 'Email is set up and no send has failed in the last 24 hours.' : 'Email is not set up. Nothing is trying to send, so nothing is failing.')
        : `${r.failed} email${r.failed === 1 ? '' : 's'} failed to send in the last 24 hours. Last reason: ${redact(String(r.last_error || 'unknown')).slice(0, 300)}`,
      advice: ok ? undefined
        : 'Check the mailbox password or app registration under Administration → Integrations → All Integrations → Email account. Failed messages are kept and can be retried once it is fixed.',
      info: { configured, failedLast24h: r.failed, lastFailedAt: r.last_failed_at || null },
    };
  }

  /**
   * BACKUP FRESHNESS — the check that matters most for its size.
   *
   * `backup-windows.ps1` now records each successful dump in
   * `platform.backup_run` (and writes `last-backup.json` beside the dumps).
   * Before that, "did last night's backup work?" was a question the system
   * simply could not answer, and a backup that stopped running in March would
   * be discovered in May, by someone who needed it.
   *
   * When nothing has EVER been recorded we do not shout on day one: the age is
   * measured from the install date (the first applied migration), so a brand new
   * system says nothing until it has gone a backup cycle without one.
   */
  private async checkBackup(council: string): Promise<CheckResult> {
    const rows = await this.tenant.query<any>(council,
      `SELECT (SELECT max(finished_at) FROM platform.backup_run WHERE status='success' AND removed_at IS NULL) AS last_ok,
              (SELECT file_name FROM platform.backup_run WHERE status='success' AND removed_at IS NULL ORDER BY finished_at DESC LIMIT 1) AS file_name,
              (SELECT size_bytes FROM platform.backup_run WHERE status='success' AND removed_at IS NULL ORDER BY finished_at DESC LIMIT 1) AS size_bytes,
              -- Whether the most recent successful dump was a WHOLE backup. It
              -- is NULL for a backup taken before the script recorded it, false
              -- when attachment bytes live outside the database and are
              -- therefore not in that file.
              (SELECT attachments_covered FROM platform.backup_run WHERE status='success' AND removed_at IS NULL ORDER BY finished_at DESC LIMIT 1) AS attachments_covered,
              (SELECT external_files FROM platform.backup_run WHERE status='success' AND removed_at IS NULL ORDER BY finished_at DESC LIMIT 1) AS external_files,
              (SELECT attachment_location FROM platform.backup_run WHERE status='success' AND removed_at IS NULL ORDER BY finished_at DESC LIMIT 1) AS attachment_location,
              (SELECT min(applied_at) FROM public.schema_migrations) AS installed_at`);
    const r = rows[0] || {};
    const fromFolder = this.newestBackupFile();
    const dbAt = r.last_ok ? new Date(r.last_ok).getTime() : 0;
    const fileAt = fromFolder?.at ?? 0;
    const lastAt = Math.max(dbAt, fileAt);
    const source = lastAt === 0 ? null : (fileAt > dbAt ? 'backup folder' : 'recorded by the backup script');
    const referenceAt = lastAt || (r.installed_at ? new Date(r.installed_at).getTime() : Date.now());
    const ageHours = (Date.now() - referenceAt) / 3_600_000;
    const fresh = ageHours <= this.backupMaxHours;
    // A FRESH BACKUP THAT IS NOT A WHOLE BACKUP IS STILL A FAILING CHECK, and
    // this is the point of recording coverage at all. While attachments were
    // bytea, "the dump ran last night" and "we can restore" were the same
    // sentence. They stop being the same sentence the moment bytes live on a
    // share, and the gap is invisible until the day somebody needs it — which is
    // exactly the failure this whole check was written to prevent, one level up.
    const halfBackup = r.attachments_covered === false;
    const ok = fresh && !halfBackup;
    const ago = ageHours < 48 ? `${Math.round(ageHours)} hours` : `${Math.round(ageHours / 24)} days`;
    return {
      key: 'backup', label: 'Database backup', ok,
      detail: !fresh
        ? (lastAt
            ? `The last successful backup was ${ago} ago. Everything entered since then would be lost.`
            : `No backup has EVER been recorded, and this system was installed ${ago} ago. There is nothing to restore from.`)
        : halfBackup
          ? `The last backup ran ${Math.round(ageHours)} hours ago, but it is NOT a complete backup: ` +
            `${r.external_files ?? 'some'} attachment file(s) live outside the database (${r.attachment_location || 'an external store'}) ` +
            'and are not in that dump.'
          : (lastAt
              ? `The last successful backup was ${Math.round(ageHours)} hours ago (${fromFolder?.name || r.file_name || 'file name not recorded'})` +
                (r.attachments_covered === true ? ', and it covers the attachment files as well.' : '.')
              : 'No backup has been recorded yet. This system was installed recently, so that is expected for now.'),
      advice: ok ? undefined
        : halfBackup
          ? 'Restoring this dump on its own would give you rows pointing at photographs, certificates and documents that are not there. ' +
            'Back the attachment store up on the same schedule as the database and keep the two copies together, or move the ' +
            'attachments back into the database (POST /api/admin/attachments/relocate with direction "database") so one file is the whole backup again. RUNBOOK section 7.3.'
          : 'Run Backup.bat now, then check the scheduled task that runs it out of hours. Unless you have moved them, attachments live ' +
            'in the database, so this file is the only copy of every resident photo and document too. Copy the folder somewhere off this machine.',
      info: {
        lastSuccessAt: lastAt ? new Date(lastAt).toISOString() : null,
        ageHours: Math.round(ageHours * 10) / 10,
        fileName: fromFolder?.name || r.file_name || null,
        sizeBytes: fromFolder?.size ?? (r.size_bytes != null ? Number(r.size_bytes) : null),
        source,
        maxAgeHours: this.backupMaxHours,
        attachmentsCovered: r.attachments_covered ?? null,
        externalFiles: r.external_files != null ? Number(r.external_files) : null,
        attachmentLocation: r.attachment_location ?? null,
      },
    };
  }

  /** Newest `lgerp_*.dump` in BACKUP_DIR, when one is configured. A second,
   *  independent witness: it still answers if the recording step ever fails. */
  private newestBackupFile(): { name: string; at: number; size: number } | null {
    if (!this.backupDir) return null;
    try {
      let best: { name: string; at: number; size: number } | null = null;
      for (const name of readdirSync(this.backupDir)) {
        if (!name.startsWith('lgerp_') || !name.endsWith('.dump')) continue;
        const st = statSync(join(this.backupDir, name));
        if (!best || st.mtimeMs > best.at) best = { name, at: st.mtimeMs, size: st.size };
      }
      return best;
    } catch {
      return null;   // folder gone or unreadable — the database record still answers
    }
  }

  /**
   * Free space where attachments and logs are written.
   *
   * Attachments are `bytea` in the database by default, so on a standard install
   * the thing that fills up is the PostgreSQL data directory rather than this
   * folder — which is why `database_size` is a separate check. This one watches
   * the volumes we can actually see from here: the attachment folder if
   * filesystem storage is configured, the log folder, the backup folder, and the
   * working directory.
   */
  private async checkDisk(): Promise<CheckResult> {
    const paths = [...new Set([
      process.env.ATTACHMENT_STORAGE === 'filesystem' ? (process.env.ATTACHMENT_DIR || '') : '',
      process.env.LOG_DIR || '',
      this.backupDir,
      process.cwd(),
    ].map((p) => p.trim()).filter(Boolean))];

    const volumes: Array<{ path: string; freeMb: number; totalMb: number; freePct: number }> = [];
    const unreadable: string[] = [];
    for (const p of paths) {
      try {
        const s = statfsSync(p);
        const free = Number(s.bavail) * Number(s.bsize);
        const total = Number(s.blocks) * Number(s.bsize);
        volumes.push({
          path: p,
          freeMb: Math.round(free / 1_048_576),
          totalMb: Math.round(total / 1_048_576),
          freePct: total > 0 ? Math.round((free / total) * 1000) / 10 : 0,
        });
      } catch (e: any) {
        unreadable.push(`${p} (${String(e?.code || e?.message || e)})`);
      }
    }
    const tight = volumes.filter((v) => v.freePct < this.diskMinPct || v.freeMb < this.diskMinMb);
    const ok = tight.length === 0 && unreadable.length === 0;
    return {
      key: 'disk', label: 'Disk space', ok,
      detail: ok
        ? (volumes.length ? `${volumes.map((v) => `${v.path}: ${v.freeMb} MB free (${v.freePct}%)`).join('; ')}.` : 'There are no folders to check.')
        : [
            ...tight.map((v) => `${v.path} has only ${v.freeMb} MB free (${v.freePct}%)`),
            ...unreadable.map((u) => `${u} could not be read`),
          ].join('; ') + '.',
      advice: ok ? undefined
        : 'A full disk stops PostgreSQL writing, which stops LGERP. Clear space, or move backups and logs to another drive (BACKUP_DIR, LOG_DIR).',
      info: { volumes, minPct: this.diskMinPct, minMb: this.diskMinMb },
    };
  }

  /**
   * How big the database has become. Reported always, alerted only when
   * OPS_DB_MAX_GB says what "too big" is here — we cannot see the size of the
   * volume the database server sits on, so any built-in threshold would be a
   * guess, and a guess that alerts is a guess that gets ignored.
   */
  private async checkDatabaseSize(council: string): Promise<CheckResult> {
    const rows = await this.tenant.query<any>(council, `SELECT pg_database_size(current_database())::bigint AS bytes`);
    // Attachments are the fastest-growing thing in there, so the number is worth
    // splitting out — but a database that predates the table must not turn a
    // size report into a failing check, hence the separate, forgiving query.
    const att = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(pg_column_size(data)),0)::bigint AS bytes FROM property.sr_attachment WHERE data IS NOT NULL`)
      .catch(() => [] as any[]);
    const bytes = Number(rows[0]?.bytes || 0);
    const attach = Number(att[0]?.bytes || 0);
    const gb = Math.round((bytes / 1_073_741_824) * 100) / 100;
    const ok = this.dbMaxGb <= 0 || gb < this.dbMaxGb;
    return {
      key: 'database_size', label: 'Database size', ok,
      detail: ok
        ? `The database is ${gb} GB, of which ${Math.round((attach / 1_073_741_824) * 100) / 100} GB is attachments held inside it.`
        : `The database has reached ${gb} GB, past the ${this.dbMaxGb} GB you asked to be told about.`,
      advice: ok ? undefined
        : 'Attachments are stored in the database by default, so this usually grows with uploaded photos and documents. ATTACHMENT_STORAGE=filesystem or object_store ' +
          'sends NEW files elsewhere, and POST /api/admin/attachments/relocate moves the ones already here — read RUNBOOK section 7.3 first, because a council that does ' +
          'this takes on backing up two things instead of one.',
      info: { bytes, gb, attachmentBytes: attach },
    };
  }

  /**
   * THE ATTACHMENT STORE — reachable, and still agreeing with the database.
   *
   * This check exists because moving attachment bytes out of the database
   * creates two failure modes that nothing else in this file can see, and both
   * of them are currently found by a resident rather than by us:
   *
   *   1. THE STORE IS DOWN. A share unmounts, a bucket credential is rotated, a
   *      firewall rule changes. Every photograph, certificate and HR document
   *      stops opening, and the only symptom is an error on somebody's screen.
   *      The probe is a real write and read-back, not a stat, because a mount
   *      that has gone read-only passes a stat and fails an upload.
   *
   *   2. THE STORE AND THE DATABASE HAVE DRIFTED APART. This is the one that
   *      matters more, because it is silent even when everything is up: restore
   *      the database to Tuesday with the share at Thursday and you get rows
   *      pointing at files that are not there. It is not re-run here — the check
   *      is bounded and deliberate and belongs on its own schedule — so what
   *      this reads is the LAST RECORDED RESULT. A council that never runs it
   *      gets told that, once, rather than a green light it has not earned.
   *
   * On a council storing attachments in the database (the default) this check
   * is a single "nothing to do" and costs nothing, because there is no external
   * store to be down and no two clocks to disagree.
   */
  private async checkAttachmentStore(council: string): Promise<CheckResult> {
    const probe = await this.attachments.probe();
    const external = await this.externalAttachmentCount(council);

    // The dangerous middle case, and the reason this is not just a probe: the
    // instance is configured for database storage while rows say their bytes are
    // elsewhere. Every one of those files is unreadable from here and nothing
    // else would say so — the probe passes, because there is no store to fail.
    if (probe.kind === 'database' && external > 0) {
      return {
        key: 'attachment_store', label: 'Attachment store', ok: false,
        detail: `${external} file(s) are recorded as living outside the database, but this server has no attachment store configured. ` +
          'None of those files can be opened from here.',
        advice: 'ATTACHMENT_STORAGE (and ATTACHMENT_DIR or the S3 settings) has been removed or changed since those files were stored. ' +
          'Put it back to what it was and restart — the files themselves are almost certainly fine. ' +
          'If the store is genuinely gone, restore it; the rows record exactly which files are expected.',
        info: { store: probe.kind, externalFiles: external },
      };
    }

    if (!probe.ok) {
      return {
        key: 'attachment_store', label: 'Attachment store', ok: false,
        detail: probe.detail,
        advice: 'Every uploaded photo, certificate and document is on this store, so while it is unreachable none of them will open — ' +
          'for staff or for residents. Check that the share is mounted (or the bucket reachable) from the machine running LGERP, ' +
          'that it is not full, and that it is not read-only. Nothing has been lost: the files are where the rows say they are.',
        info: { store: probe.kind, location: probe.location, externalFiles: external },
      };
    }

    if (probe.kind === 'database') {
      return {
        key: 'attachment_store', label: 'Attachment store', ok: true,
        detail: 'Attachments are stored in the database, so one backup covers everything and a row and its file cannot disagree.',
        info: { store: 'database', externalFiles: 0 },
      };
    }

    // Up. Now: does anyone know whether the files are actually all there?
    const last = await this.attachmentCheck.lastCheck(council).catch(() => null as any);
    const maxAgeHours = num('WATCHDOG_ATTACHMENT_CHECK_MAX_HOURS', 24 * 8);
    const ranAt = last?.ranAt ? new Date(last.ranAt).getTime() : 0;
    const ageHours = ranAt ? (Date.now() - ranAt) / 3_600_000 : Infinity;

    if (last && last.ok === false && ranAt) {
      return {
        key: 'attachment_store', label: 'Attachment store', ok: false,
        detail: `The store answers, but the last consistency check (${Math.round(ageHours)} hours ago) found ` +
          `${last.missing} file(s) missing and ${last.mismatches} of the wrong size.`,
        advice: 'The database and the file store have drifted apart — usually because one of them was restored to a different point in time than the other. ' +
          'GET /api/admin/attachments/storage lists exactly which rows are affected. See RUNBOOK section 7.3.',
        info: { store: probe.kind, location: probe.location, externalFiles: external, lastCheck: last },
      };
    }

    if (!ranAt || ageHours > maxAgeHours) {
      return {
        key: 'attachment_store', label: 'Attachment store', ok: false,
        detail: ranAt
          ? `The store answers, but nothing has checked that the files it holds still match the database for ${Math.round(ageHours / 24)} days.`
          : 'The store answers, but nothing has ever checked that the files it holds still match the database.',
        advice: 'With attachments outside the database, one pg_dump is no longer a whole backup and nothing notices when the two drift apart. ' +
          'Run POST /api/admin/attachments/storage/check and put it on a schedule.',
        info: { store: probe.kind, location: probe.location, externalFiles: external, lastCheckAt: last?.ranAt ?? null },
      };
    }

    return {
      key: 'attachment_store', label: 'Attachment store', ok: true,
      detail: `${external} file(s) are held on ${probe.kind} storage (${probe.location}); the store answered a write and read it back, ` +
        `and the last consistency check ${Math.round(ageHours)} hours ago found nothing wrong.`,
      info: { store: probe.kind, location: probe.location, externalFiles: external, lastCheck: last },
    };
  }

  /** How many files this council holds outside the database. Cheap: one count
   *  over a partial index per table, and zero rows to touch on a default install. */
  private async externalAttachmentCount(council: string): Promise<number> {
    const tables: Array<[string, string, string]> = [
      ['property.sr_attachment', 'storage', 'storage_key'],
      ['property.attachment', 'storage', 'storage_path'],
      ['property.hr_document', 'storage', 'storage_key'],
      ['property.waste_attachment', 'storage', 'storage_key'],
      ['property.kb_attachment', 'storage', 'storage_key'],
      ['property.venue_booking', 'insurance_storage', 'insurance_storage_key'],
    ];
    let n = 0;
    for (const [t, sc, kc] of tables) {
      try {
        const r = await this.tenant.query<any>(council,
          `SELECT count(*)::int AS n FROM ${t} WHERE ${sc} <> 'database' AND ${kc} IS NOT NULL`);
        n += r[0]?.n ?? 0;
      } catch { /* a table this install has not migrated */ }
    }
    return n;
  }

  /** Pool saturation — /metrics.json already computes it, and a pool that is
   *  permanently exhausted is an outage that looks like slowness. */
  private async checkPool(council: string): Promise<CheckResult> {
    const stats = this.tenant.poolStats().find((p) => p.council === council.toUpperCase());
    const waiting = stats?.waiting ?? 0;
    const ok = waiting <= this.poolWaitingMax;
    return {
      key: 'db_pool', label: 'Database connection pool', ok,
      detail: ok
        ? `${stats ? `${stats.total} connections open, ${stats.idle} idle, ${waiting} waiting.` : 'No connections opened yet.'}`
        : `${waiting} requests are queued waiting for a database connection (limit ${this.poolWaitingMax}). Everything feels slow when this is true.`,
      advice: ok ? undefined
        : 'Either a query is holding connections open, or there are more staff than the pool allows. PG_POOL_MAX raises the ceiling; the slow query is usually the real cause.',
      info: stats || { total: 0, idle: 0, waiting: 0 },
    };
  }

  /** The AI intake provider's circuit breaker. Open means resident free-text is
   *  being classified by the on-device matcher instead — degraded, not down. */
  private async checkAiProvider(): Promise<CheckResult> {
    const b = AI_BREAKER.snapshot();
    const ok = b.state !== 'open';
    return {
      key: 'ai_provider', label: 'AI intake provider', ok,
      detail: ok
        ? `The AI provider is available (${b.calls} calls made).`
        : `Calls to the AI provider are failing, so resident requests are being classified on-device instead (${b.shortCircuited} skipped).`,
      advice: ok ? undefined
        : 'Residents can still report everything; classification is just less precise. Check the key and endpoint under the AI Intake settings, and that this machine can reach the provider.',
      info: b,
    };
  }

  // ===========================================================================
  // STATE, COOL-DOWN AND ALERTING
  // ===========================================================================

  /**
   * One pass: evaluate, record, and alert on whatever is due.
   *
   * Called from the maintenance tick, which already guards it. Anything thrown
   * here (a database that went away mid-pass) is counted there and the next tick
   * tries again.
   */
  async runFor(council: string): Promise<{ due: CheckResult[]; recovered: CheckResult[] } | null> {
    if (!this.enabled) return null;
    this.counters.runs++;
    const results = await this.evaluate(council);
    this.counters.checksFailed += results.filter((r) => !r.ok).length;

    const decision = await this.reconcile(council, results);
    if (!decision) return null;                        // another instance is leading this tick
    this.counters.ledRuns++;

    if (decision.due.length) await this.sendAlert(council, decision.due, 'alert');
    if (decision.recovered.length) await this.sendAlert(council, decision.recovered, 'recovered');
    return decision;
  }

  /**
   * THE COOL-DOWN, and where it lives.
   *
   * All of this happens in ONE transaction holding a transaction-scoped advisory
   * lock, so with several instances exactly one of them decides, and the loser
   * skips rather than queueing behind the winner.
   *
   * The rules, in the order they were reasoned about:
   *
   *  - A check must fail `WATCHDOG_FAIL_THRESHOLD` times IN A ROW (default 2)
   *    before anyone is told. One slow database ping at 3am is not an incident,
   *    and an alerting system that cries wolf on blips is switched off within a
   *    fortnight — after which it protects nothing.
   *  - Once alerted, the same failing check is not mentioned again for
   *    `WATCHDOG_ALERT_COOLDOWN_MINUTES` (default 6 hours). Long, deliberately:
   *    the alert has already been sent, the screen has the live picture, and a
   *    reminder every minute is how people learn to filter the sender.
   *  - `last_alert_at` is written BEFORE the email is attempted. If the process
   *    dies mid-send we lose one alert; the alternative ordering loses the
   *    cool-down and sends forever. Losing one is the cheaper mistake.
   *  - Recovery is only sent if we actually alerted. Nobody wants "resolved" for
   *    something they were never told about.
   *  - Everything due in one tick goes out as ONE email. When a database goes
   *    away, eight checks fail at once; eight emails would be the storm this is
   *    supposed to prevent.
   */
  private async reconcile(council: string, results: CheckResult[]): Promise<{ due: CheckResult[]; recovered: CheckResult[] } | null> {
    return this.tenant.withUser(council, null, async (c) => {
      const got = await c.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [WatchdogService.LOCK_KEY]);
      if (!got.rows[0]?.ok) return null;

      const prior = new Map<string, StateRow>();
      for (const row of (await c.query<StateRow>('SELECT * FROM platform.ops_check_state')).rows) prior.set(row.check_key, row);

      const due: CheckResult[] = [];
      const recovered: CheckResult[] = [];
      const now = Date.now();

      for (const r of results) {
        const was = prior.get(r.key);
        const wasFailing = was ? !was.ok : false;

        if (!r.ok) {
          const failCount = wasFailing ? was!.fail_count + 1 : 1;
          const lastAlertAt = was?.last_alert_at ? new Date(was.last_alert_at).getTime() : 0;
          const shouldAlert = failCount >= this.failThreshold
            && (!lastAlertAt || now - lastAlertAt >= this.cooldownMs);
          if (shouldAlert) due.push(r);
          await c.query(
            `INSERT INTO platform.ops_check_state
                 (check_key, label, ok, detail, since, last_run_at, last_fail_at, fail_count, last_alert_at, alert_count, updated_at)
             VALUES ($1,$2,false,$3, now(), now(), now(), $4, CASE WHEN $5 THEN now() ELSE NULL END, CASE WHEN $5 THEN 1 ELSE 0 END, now())
             ON CONFLICT (check_key) DO UPDATE SET
                 label = EXCLUDED.label,
                 ok = false,
                 detail = EXCLUDED.detail,
                 -- "since" only moves when the state actually CHANGES, so an
                 -- alert can say "failing since 02:14" rather than "since now".
                 since = CASE WHEN platform.ops_check_state.ok THEN now() ELSE platform.ops_check_state.since END,
                 last_run_at = now(),
                 last_fail_at = now(),
                 fail_count = $4,
                 last_alert_at = CASE WHEN $5 THEN now() ELSE platform.ops_check_state.last_alert_at END,
                 alert_count = platform.ops_check_state.alert_count + CASE WHEN $5 THEN 1 ELSE 0 END,
                 updated_at = now()`,
            [r.key, r.label, r.detail.slice(0, 2000), failCount, shouldAlert]);
        } else {
          if (wasFailing && (was!.alert_count > 0)) recovered.push(r);
          await c.query(
            `INSERT INTO platform.ops_check_state
                 (check_key, label, ok, detail, since, last_run_at, last_ok_at, fail_count, alert_count, updated_at)
             VALUES ($1,$2,true,$3, now(), now(), now(), 0, 0, now())
             ON CONFLICT (check_key) DO UPDATE SET
                 label = EXCLUDED.label,
                 ok = true,
                 detail = EXCLUDED.detail,
                 since = CASE WHEN platform.ops_check_state.ok THEN platform.ops_check_state.since ELSE now() END,
                 last_run_at = now(),
                 last_ok_at = now(),
                 fail_count = 0,
                 -- Cleared on recovery so the NEXT failure alerts immediately
                 -- rather than sitting inside the old cool-down.
                 last_alert_at = NULL,
                 alert_count = 0,
                 updated_at = now()`,
            [r.key, r.label, r.detail.slice(0, 2000)]);
        }
      }
      return { due, recovered };
    });
  }

  /**
   * Send one message covering everything due, and record it either way.
   *
   * The recording is not a nicety. If email is what is broken — the exact case
   * this whole feature exists for — the send fails and this row is the ONLY
   * trace. It is written whether the send worked, failed, or was never possible
   * because no recipient is configured.
   */
  private async sendAlert(council: string, checks: CheckResult[], kind: 'alert' | 'recovered'): Promise<void> {
    const subject = kind === 'alert'
      ? `[LGERP ${council}] ${checks.length === 1 ? checks[0].label : `${checks.length} checks`} — action needed`
      : `[LGERP ${council}] Resolved: ${checks.map((c) => c.label).join(', ')}`;
    const text = this.composeBody(council, checks, kind);

    let delivered = false;
    let error: string | null = null;
    if (!this.recipients.length) {
      error = 'No OPS_ALERT_EMAIL is configured, so this alert was not emailed to anyone.';
    } else {
      try {
        // DIRECT, never sendQueued. An alert about a dead job queue must not be
        // placed in the dead job queue, and an alert delayed until the worker
        // recovers is not an alert.
        const r = await this.email.send(council, {
          to: this.recipients.join(','),
          subject,
          text,
          html: `<pre style="font:13px/1.5 Consolas,monospace;white-space:pre-wrap">${text.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch] as string))}</pre>`,
        }, { logComms: false });        // an ops alert is not a customer communication
        delivered = !!r?.sent;
        if (!delivered) error = r?.reason || 'The email was not sent.';
      } catch (e: any) {
        error = String(e?.message || e).slice(0, 500);
      }
    }

    if (delivered) {
      if (kind === 'alert') this.counters.alertsSent++; else this.counters.recoveriesSent++;
      this.log.log(`${kind === 'alert' ? 'Alert' : 'Recovery notice'} emailed for: ${checks.map((c) => c.key).join(', ')}`);
    } else {
      if (kind === 'alert') this.counters.alertsUndeliverable++;
      // The log file is the third place this survives, after the event table and
      // the health screen — and the one that is still there after a restart when
      // the database is the thing that broke.
      this.log.error(`${kind === 'alert' ? 'ALERT' : 'RECOVERY'} could not be emailed (${redact(error || 'unknown')}). It is recorded in Administration → System Health:\n${text}`);
    }

    // Best-effort. If the database is the thing that is broken we have already
    // written what we can to the log; failing here must not throw.
    try {
      await this.tenant.withUser(council, null, async (c) => {
        for (const check of checks) {
          await c.query(
            `INSERT INTO platform.ops_event (check_key, kind, detail, delivered, delivery_error)
             VALUES ($1,$2,$3,$4,$5)`,
            [check.key, kind, check.detail.slice(0, 2000), delivered, error ? redact(error).slice(0, 500) : null]);
        }
        await c.query(
          `UPDATE platform.ops_alert_status
              SET last_attempt_at = now(),
                  last_success_at = CASE WHEN $1 THEN now() ELSE last_success_at END,
                  last_error = $2,
                  recipients = $3
            WHERE id = 1`,
          [delivered, error ? redact(error).slice(0, 500) : null, this.recipients.join(', ') || null]);
      });
    } catch (e: any) {
      this.log.error(`Could not record the alert in the database: ${e?.message || e}`);
    }
  }

  /**
   * The message body. What broke, since when, and what to do — in that order,
   * in sentences. No stack traces: the person reading this at 7am on a phone
   * needs to know whether to drive in, not which line of TypeScript threw.
   */
  private composeBody(council: string, checks: CheckResult[], kind: 'alert' | 'recovered'): string {
    const when = new Date().toLocaleString('en-AU', { dateStyle: 'full', timeStyle: 'short' });
    const lines: string[] = [];
    lines.push(kind === 'alert'
      ? `LGERP has a problem that needs attention.`
      : `LGERP has recovered.`);
    lines.push('');
    lines.push(`Council:  ${council}`);
    lines.push(`Server:   ${hostname()}`);
    lines.push(`Build:    ${APP_BUILD}`);
    lines.push(`Checked:  ${when}`);
    lines.push('');
    for (const c of checks) {
      lines.push(`${kind === 'alert' ? '✗' : '✓'} ${c.label}`);
      lines.push(`    ${c.detail}`);
      if (kind === 'alert' && c.advice) lines.push(`    What to do: ${c.advice}`);
      lines.push('');
    }
    if (kind === 'alert') {
      lines.push(`You will not be told about these again for ${Math.round(this.cooldownMs / 60_000)} minutes while they are still failing,`);
      lines.push(`and you will get a "Resolved" message when they clear.`);
    }
    lines.push('');
    lines.push('The live picture is in LGERP under Administration → System Health.');
    return lines.join('\n');
  }

  // ===========================================================================
  // WHAT THE SCREEN READS
  // ===========================================================================

  /**
   * Everything Administration → System Health needs, in one call.
   *
   * This is also the answer to "what if the broken thing is email": it needs no
   * mail server, no scraper and no internet, and it reports the delivery failure
   * of the alerts themselves.
   */
  /** Build 51: acknowledge a failing check, with the reason, for up to 30 days. */
  async acknowledge(council: string, user: string | null, key: string, note: string, days?: number) {
    const why = String(note || '').trim();
    if (why.length < 5) throw new BadRequestException('Say why this check can be set aside (for example "Email is not used until go-live").');
    const d = Math.min(Math.max(Number(days) || 7, 1), 30);
    const [st] = await this.tenant.query<any>(council, `SELECT ok FROM platform.ops_check_state WHERE check_key=$1`, [key]);
    if (!st) throw new BadRequestException('There is no such check.');
    if (st.ok) throw new BadRequestException('That check is passing: there is nothing to acknowledge.');
    await this.tenant.query(council, `INSERT INTO platform.ops_check_ack (check_key, acknowledged_by, acknowledged_at, note, expires_at) VALUES ($1,$2,now(),$3, now() + ($4 || ' days')::interval)
      ON CONFLICT (check_key) DO UPDATE SET acknowledged_by=EXCLUDED.acknowledged_by, acknowledged_at=now(), note=EXCLUDED.note, expires_at=EXCLUDED.expires_at`, [key, user, why.slice(0, 500), String(d)]);
    await this.tenant.query(council, `INSERT INTO platform.ops_event (check_key, kind, detail, delivered) VALUES ($1,'acknowledged',$2,true)`, [key, `Acknowledged for ${d} days: ${why}`.slice(0, 500)]).catch(() => undefined);
    return this.health(council);
  }
  async unacknowledge(council: string, key: string) {
    await this.tenant.query(council, `DELETE FROM platform.ops_check_ack WHERE check_key=$1`, [key]);
    return this.health(council);
  }
  /** Build 51: dead letters an administrator has looked at and set aside. They are
   *  kept (with who and why), and no longer count against the queue or email. */
  async dismissDeadLetters(council: string, user: string | null, dto: { queue?: string; note?: string }) {
    const why = String(dto?.note || '').trim();
    if (why.length < 5) throw new BadRequestException('Say why these failed jobs can be set aside (for example "Test emails sent before Microsoft 365 was connected").');
    const rows = await this.tenant.query<any>(council, `UPDATE platform.job SET dismissed_at=now(), dismissed_by=$1, dismissed_note=$2 WHERE status='failed' AND dismissed_at IS NULL AND ($3::text IS NULL OR queue=$3) RETURNING id`,
      [user, why.slice(0, 500), dto?.queue || null]);
    await this.tenant.query(council, `INSERT INTO platform.ops_event (check_key, kind, detail, delivered) VALUES ('job_queue','dismissed',$1,true)`, [`${rows.length} dead letter${rows.length === 1 ? '' : 's'}${dto?.queue ? ` in ${dto.queue}` : ''} set aside: ${why}`.slice(0, 500)]).catch(() => undefined);
    await this.runFor(council).catch(() => undefined);
    return { dismissed: rows.length, health: await this.health(council) };
  }
  /** Put dead letters back in the queue, once the cause is fixed. */
  async retryDeadLetters(council: string, dto: { queue?: string }) {
    const rows = await this.tenant.query<any>(council, `UPDATE platform.job SET status='queued', attempts=0, run_at=now(), last_error=NULL, finished_at=NULL, locked_at=NULL, locked_by=NULL WHERE status='failed' AND dismissed_at IS NULL AND ($1::text IS NULL OR queue=$1) RETURNING id`, [dto?.queue || null]);
    return { retried: rows.length, health: await this.health(council) };
  }
  async health(council: string): Promise<any> {
    const [states, events, alertStatus, queues, backup] = await Promise.all([
      this.tenant.query<StateRow>(council, 'SELECT * FROM platform.ops_check_state ORDER BY ok, check_key').catch(() => [] as StateRow[]),
      this.tenant.query<any>(council, 'SELECT at, check_key, kind, detail, delivered, delivery_error FROM platform.ops_event ORDER BY at DESC LIMIT 25').catch(() => []),
      this.tenant.query<any>(council, 'SELECT * FROM platform.ops_alert_status WHERE id=1').catch(() => []),
      this.tenant.query<any>(council,
        `SELECT queue, status, count(*)::int AS n FROM platform.job
          WHERE status IN ('queued','running') OR (status='failed' AND dismissed_at IS NULL) GROUP BY queue, status ORDER BY queue, status`).catch(() => []),
      this.checkBackup(council).catch(() => null),
    ]);
    /* Build 51 (Changes v14): an administrator may acknowledge a failing check,
       with a reason, so the page is clean before go-live. The acknowledgement
       holds for this failure only: if the check passes and then fails again, or
       the acknowledgement expires, it shows red again. */
    const acks = await this.tenant.query<any>(council, `SELECT a.check_key, a.note, a.acknowledged_at, a.expires_at, u.display_name AS who FROM platform.ops_check_ack a LEFT JOIN platform.app_user u ON u.id=a.acknowledged_by`).catch(() => [] as any[]);
    const ackBy = new Map(acks.map((a: any) => [a.check_key, a]));
    const ackFor = (s: StateRow) => { const a: any = ackBy.get(s.check_key); if (!a || s.ok) return null;
      if (a.expires_at && new Date(a.expires_at).getTime() < Date.now()) return null;
      if (s.since && new Date(s.since).getTime() > new Date(a.acknowledged_at).getTime()) return null;
      return { note: a.note, at: a.acknowledged_at, by: a.who || null, expiresAt: a.expires_at }; };
    const failing = states.filter((s) => !s.ok && !ackFor(s));
    return {
      build: APP_BUILD,
      council,
      host: hostname(),
      generatedAt: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      watchdog: { enabled: this.enabled, ...this.counters, failThreshold: this.failThreshold, cooldownMinutes: Math.round(this.cooldownMs / 60_000) },
      healthy: failing.length === 0,
      checks: states.map((s) => ({
        key: s.check_key,
        label: s.label || s.check_key,
        ok: s.ok,
        detail: s.detail,
        since: s.since,
        lastRunAt: s.last_run_at,
        lastOkAt: s.last_ok_at,
        lastFailAt: s.last_fail_at,
        failCount: s.fail_count,
        lastAlertAt: s.last_alert_at,
        alertCount: s.alert_count,
        acknowledged: ackFor(s),
      })),
      backup: backup?.info ?? null,
      backupOk: backup?.ok ?? null,
      backupDetail: backup?.detail ?? null,
      queues,
      deadLetters: queues.filter((q: any) => q.status === 'failed').reduce((n: number, q: any) => n + q.n, 0),
      queueDepth: queues.filter((q: any) => q.status === 'queued').reduce((n: number, q: any) => n + q.n, 0),
      alerting: {
        configured: this.recipients.length > 0,
        recipients: this.recipients.join(', ') || null,
        lastAttemptAt: alertStatus[0]?.last_attempt_at ?? null,
        lastSuccessAt: alertStatus[0]?.last_success_at ?? null,
        lastError: alertStatus[0]?.last_error ?? null,
        // The banner the screen shows: alerts exist but are not reaching anyone.
        deliverable: !alertStatus[0]?.last_error,
      },
      events,
      logging: logStatus(),
      pools: this.tenant.poolStats(),
    };
  }
}
