import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/** The recovery objectives the council has been given (docs/LGERP-disaster-recovery.md). */
export const RPO_HOURS = 24;
export const RTO_HOURS = 8;
/** WF-H3: a restore test at least every quarter; WP18.11: a full DR test at least every year. */
export const RESTORE_TEST_EVERY_DAYS = 92;
/** ML-43 (13e): with continuous WAL archiving on, no more than an hour of work is at risk. */
export const CONTINUOUS_RPO_MINUTES = 60;

/**
 * Restore tests (migration 0334). Restore-Test.bat records its own runs; a
 * restore rehearsed by hand, such as the annual DR exercise on another
 * machine, is recorded here from System Health.
 */
@Injectable()
export class RecoveryService {
  constructor(private readonly tenant: TenantService) {}

  async list(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT t.id, t.tested_at AS "testedAt", t.method, t.backup_file AS "backupFile", t.backup_taken_at AS "backupTakenAt",
              t.backup_age_hours::float AS "backupAgeHours", t.restore_minutes::float AS "restoreMinutes",
              t.tables_restored AS "tablesRestored", t.tables_expected AS "tablesExpected", t.checks, t.outcome,
              t.rpo_met AS "rpoMet", t.rto_met AS "rtoMet", t.host, t.notes, u.display_name AS "recordedBy"
         FROM platform.restore_test t LEFT JOIN platform.app_user u ON u.id = t.recorded_by
        ORDER BY t.tested_at DESC LIMIT 40`);
    const lastPass = rows.find((r) => r.outcome === 'pass');
    const daysSince = lastPass ? Math.floor((Date.now() - new Date(lastPass.testedAt).getTime()) / 86_400_000) : null;
    const continuous = await this.continuous(council);
    return {
      continuous,
      rpoHours: RPO_HOURS, rtoHours: RTO_HOURS, everyDays: RESTORE_TEST_EVERY_DAYS,
      lastPassAt: lastPass?.testedAt || null, daysSinceLastPass: daysSince,
      due: daysSince === null || daysSince > RESTORE_TEST_EVERY_DAYS,
      tests: rows.map((r) => ({ ...r, id: Number(r.id) })),
    };
  }

  /**
   * Continuous archiving (ML-43). The nightly backup alone can lose up to a
   * day; with WAL archiving on, the database ships each completed log segment
   * to the backup store as it fills or after archive_timeout, so a restore can
   * be taken to any minute (point in time recovery). This reads what the
   * database itself says: whether archiving is on, how often it forces a
   * segment out, when it last archived one, and whether the last attempt
   * failed. The objective is met only when all of that adds up to an hour or
   * less. deploy/lgerp-wal-archiving.sh switches it on; RUNBOOK.md 7.4 has the
   * restore.
   */
  async continuous(council: string) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT current_setting('archive_mode') AS mode, current_setting('archive_timeout') AS timeout,
              a.archived_count AS archived, a.last_archived_time AS "lastArchivedAt", a.last_failed_time AS "lastFailedAt", a.failed_count AS failed
         FROM pg_stat_archiver a`).catch(() => [] as any[]);
    if (!r) return { on: false, met: false, objectiveMinutes: CONTINUOUS_RPO_MINUTES, text: 'The database did not say whether continuous archiving is on.' };
    const on = r.mode === 'on' || r.mode === 'always';
    const secs = (() => { const m = String(r.timeout || '0').match(/^(\d+)\s*(ms|s|min|h)?$/); if (!m) return 0; const n = Number(m[1]); return m[2] === 'min' ? n * 60 : m[2] === 'h' ? n * 3600 : m[2] === 'ms' ? n / 1000 : n; })();
    const minsSince = r.lastArchivedAt ? Math.floor((Date.now() - new Date(r.lastArchivedAt).getTime()) / 60000) : null;
    const failedSince = !!(r.lastFailedAt && (!r.lastArchivedAt || new Date(r.lastFailedAt) > new Date(r.lastArchivedAt)));
    const met = on && secs > 0 && secs <= CONTINUOUS_RPO_MINUTES * 60 && minsSince !== null && minsSince <= CONTINUOUS_RPO_MINUTES && !failedSince;
    const text = !on
      ? 'Continuous archiving is off, so a restore goes back to the last nightly backup. Switch it on with deploy/lgerp-wal-archiving.sh to bring the recovery point to an hour.'
      : failedSince ? `Continuous archiving is on but the last attempt failed (${new Date(r.lastFailedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC). Check the archive location has space and is reachable.`
      : !(secs > 0 && secs <= CONTINUOUS_RPO_MINUTES * 60) ? `Continuous archiving is on, but archive_timeout is ${r.timeout}, so a quiet hour may not be archived. Set it to 5min.`
      : minsSince === null ? 'Continuous archiving is on and nothing has been archived yet.'
      : minsSince > CONTINUOUS_RPO_MINUTES ? `Continuous archiving is on, but the last segment was archived ${minsSince} minutes ago.`
      : `Continuous archiving is on: the last segment was archived ${minsSince} minute${minsSince === 1 ? '' : 's'} ago, so no more than an hour of work is at risk.`;
    return { on, met, objectiveMinutes: CONTINUOUS_RPO_MINUTES, archiveTimeoutSeconds: secs, archived: Number(r.archived || 0), failed: Number(r.failed || 0),
      lastArchivedAt: r.lastArchivedAt, lastFailedAt: r.lastFailedAt, minutesSinceLastArchive: minsSince, text };
  }

  async recordManual(council: string, user: string | null, b: any) {
    const outcome = String(b?.outcome || '');
    if (!['pass', 'fail', 'partial'].includes(outcome)) throw new BadRequestException('Say whether the restore passed, failed or partly worked.');
    const testedAt = b?.testedAt ? new Date(b.testedAt) : new Date();
    if (isNaN(testedAt.getTime()) || testedAt.getTime() > Date.now() + 3_600_000) throw new BadRequestException('The date of the test is not a date in the past.');
    const num = (v: any) => (v === '' || v === null || v === undefined ? null : Number(v));
    const age = num(b?.backupAgeHours), mins = num(b?.restoreMinutes);
    if ((age !== null && (isNaN(age) || age < 0)) || (mins !== null && (isNaN(mins) || mins < 0))) throw new BadRequestException('The backup age and the restore time are numbers of hours and minutes.');
    const notes = String(b?.notes || '').trim();
    if (!notes) throw new BadRequestException('Describe the test: where it was restored to and what was checked.');
    const row = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO platform.restore_test (tested_at, method, backup_file, backup_age_hours, restore_minutes, outcome, rpo_met, rto_met, host, notes, recorded_by)
       VALUES ($1,'manual',$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [testedAt, b?.backupFile || null, age, mins, outcome,
       age === null ? null : age <= RPO_HOURS, mins === null ? null : mins <= RTO_HOURS * 60,
       b?.host || null, notes.slice(0, 4000), user])).rows[0]);
    return { id: Number(row.id) };
  }
}
