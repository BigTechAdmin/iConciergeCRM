import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import * as os from 'os';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { APP_BUILD } from '../version';

/** The service levels (docs/LGERP-service-levels.md). */
export const AVAILABILITY_TARGET = 99.9;
/** Planned maintenance is excluded only when the council was told this long before. */
export const NOTICE_DAYS = 7;
/** Response and restoration targets by priority, in minutes. null: no target. */
export const TARGETS: Record<string, { respond: number; restore: number | null; label: string }> = {
  P1: { respond: 30, restore: 240, label: 'Priority 1: the system is down or unusable for the council' },
  P2: { respond: 60, restore: 480, label: 'Priority 2: a module or a key process is down, with no workaround' },
  P3: { respond: 240, restore: 4320, label: 'Priority 3: a fault with a workaround' },
  P4: { respond: 1440, restore: null, label: 'Priority 4: a question or a minor fault' },
};

/**
 * AVAILABILITY, MEASURED (WF-H1) AND INCIDENTS AGAINST TARGETS (WF-H2,
 * BR-E12). Migration 0336.
 *
 * Every running API records, on each maintenance tick, that it is up: one
 * span per unbroken run. Time no span covers is downtime. A month's figure is
 * the share of the month (from when measuring began, up to now) that was
 * covered, after taking out planned maintenance notified at least seven days
 * ahead. Nothing else is excluded.
 */
@Injectable()
export class AvailabilityService implements OnModuleInit {
  private readonly log = new Logger('Availability');
  private readonly host = `${os.hostname()}:${process.env.PORT || 3000}`;
  constructor(private readonly tenant: TenantService, private readonly maintenance: MaintenanceService) {}

  onModuleInit() {
    this.maintenance.onCouncilTick('availability', (council) => this.heartbeat(council));
  }

  /** "Still up." Extends this host's current span, or starts a new one after a gap. */
  async heartbeat(council: string) {
    const ext = await this.tenant.query<any>(council,
      `UPDATE platform.uptime_span SET last_seen_at = now()
        WHERE id = (SELECT id FROM platform.uptime_span WHERE host=$1 ORDER BY last_seen_at DESC LIMIT 1)
          AND last_seen_at > now() - interval '3 minutes' AND build IS NOT DISTINCT FROM $2
        RETURNING id`, [this.host, APP_BUILD]);
    if (!ext.length) await this.tenant.query(council, `INSERT INTO platform.uptime_span (host, build) VALUES ($1,$2)`, [this.host, APP_BUILD]);
  }

  /** The last twelve months, month by month, and the outages of the last ninety days. */
  async report(council: string) {
    const months = await this.tenant.query<any>(council, `
      WITH up AS (SELECT coalesce(range_agg(tstzrange(started_at, last_seen_at + interval '90 seconds')), '{}'::tstzmultirange) AS r FROM platform.uptime_span),
           firstseen AS (SELECT min(started_at) AS f FROM platform.uptime_span),
           maint AS (SELECT coalesce(range_agg(tstzrange(starts_at, ends_at)), '{}'::tstzmultirange) AS r
                       FROM platform.maintenance_window WHERE notified_at <= starts_at - make_interval(days => $1)),
           m AS (SELECT generate_series(date_trunc('month', now()) - interval '11 months', date_trunc('month', now()), interval '1 month') AS s)
      SELECT to_char(m.s, 'YYYY-MM') AS month,
             w.win IS NOT NULL AS measured,
             platform.mr_seconds(tstzmultirange(w.win) - maint.r) AS "measuredSeconds",
             platform.mr_seconds((up.r * tstzmultirange(w.win)) - maint.r) AS "upSeconds",
             platform.mr_seconds(tstzmultirange(w.win) * maint.r) AS "maintenanceSeconds"
        FROM m CROSS JOIN up CROSS JOIN maint CROSS JOIN firstseen
        CROSS JOIN LATERAL (SELECT CASE WHEN firstseen.f IS NULL OR greatest(m.s, firstseen.f) >= least(m.s + interval '1 month', now()) THEN NULL
                                        ELSE tstzrange(greatest(m.s, firstseen.f), least(m.s + interval '1 month', now())) END AS win) w
       ORDER BY m.s`, [NOTICE_DAYS]);
    const out = months.map((r) => {
      const measured = Number(r.measuredSeconds), up = Number(r.upSeconds);
      const pct = measured > 0 ? Math.min(100, (up / measured) * 100) : null;
      return { month: r.month, measured: r.measured, availability: pct == null ? null : Math.floor(pct * 1000) / 1000,
        downtimeMinutes: measured > 0 ? Math.max(0, Math.round((measured - up) / 60)) : 0,
        maintenanceMinutes: Math.round(Number(r.maintenanceSeconds) / 60),
        met: pct == null ? null : pct >= AVAILABILITY_TARGET };
    });
    const outages = await this.tenant.query<any>(council, `
      WITH up AS (SELECT coalesce(range_agg(tstzrange(started_at, last_seen_at + interval '90 seconds')), '{}'::tstzmultirange) AS r FROM platform.uptime_span),
           firstseen AS (SELECT min(started_at) AS f FROM platform.uptime_span),
           maint AS (SELECT coalesce(range_agg(tstzrange(starts_at, ends_at)), '{}'::tstzmultirange) AS r
                       FROM platform.maintenance_window WHERE notified_at <= starts_at - make_interval(days => $1))
      SELECT lower(g) AS "from", upper(g) AS "to", round(extract(epoch FROM upper(g) - lower(g)) / 60)::int AS minutes
        FROM up, maint, firstseen,
             unnest((tstzmultirange(tstzrange(greatest(now() - interval '90 days', firstseen.f), now())) - up.r) - maint.r) g
       WHERE firstseen.f IS NOT NULL AND upper(g) - lower(g) >= interval '2 minutes'
       ORDER BY lower(g) DESC LIMIT 100`, [NOTICE_DAYS]);
    const measuredMonths = out.filter((m) => m.availability != null);
    const since = (await this.tenant.query<any>(council, `SELECT min(started_at) AS f FROM platform.uptime_span`))[0]?.f || null;
    return { target: AVAILABILITY_TARGET, noticeDays: NOTICE_DAYS, measuringSince: since, months: out, outages,
      monthsMeasured: measuredMonths.length, monthsMet: measuredMonths.filter((m) => m.met).length };
  }

  // ---- planned maintenance --------------------------------------------------
  windows(council: string) {
    return this.tenant.query(council,
      `SELECT w.id, w.starts_at AS "startsAt", w.ends_at AS "endsAt", w.reason, w.notified_at AS "notifiedAt",
              (w.notified_at <= w.starts_at - make_interval(days => $1)) AS excluded, u.display_name AS "createdBy"
         FROM platform.maintenance_window w LEFT JOIN platform.app_user u ON u.id = w.created_by
        ORDER BY w.starts_at DESC LIMIT 100`, [NOTICE_DAYS]);
  }
  async addWindow(council: string, user: string | null, b: any) {
    const s = new Date(b?.startsAt), e = new Date(b?.endsAt), n = b?.notifiedAt ? new Date(b.notifiedAt) : new Date();
    if ([s, e, n].some((d) => isNaN(d.getTime()))) throw new BadRequestException('Give the start, the end and when the council was told, as dates and times.');
    if (e <= s) throw new BadRequestException('The window must end after it starts.');
    if (n.getTime() > Date.now() + 60_000) throw new BadRequestException('The council cannot have been told in the future.');
    const reason = String(b?.reason || '').trim();
    if (!reason) throw new BadRequestException('Say what the maintenance is for.');
    const id = (await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO platform.maintenance_window (starts_at, ends_at, reason, notified_at, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [s, e, reason.slice(0, 1000), n, user])).rows[0].id));
    const excluded = n.getTime() <= s.getTime() - NOTICE_DAYS * 86_400_000;
    return { id: Number(id), excluded, note: excluded ? 'Excluded from availability: notified in time.' : `Not excluded: the council must be told at least ${NOTICE_DAYS} days before. It still counts as downtime.` };
  }

  // ---- incidents --------------------------------------------------------------
  private mins(a: any, b: any) { return a && b ? Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000) : null; }
  private shape(r: any) {
    const t = TARGETS[r.priority];
    const respondMins = this.mins(r.openedAt, r.respondedAt), restoreMins = this.mins(r.openedAt, r.restoredAt);
    const ageMins = this.mins(r.openedAt, new Date());
    return { ...r, id: Number(r.id), target: t,
      respondMinutes: respondMins, restoreMinutes: restoreMins,
      responseMet: respondMins == null ? (ageMins! > t.respond ? false : null) : respondMins <= t.respond,
      restoreMet: t.restore == null ? null : restoreMins == null ? (ageMins! > t.restore ? false : null) : restoreMins <= t.restore,
      rcaRequired: r.priority === 'P1', rcaComplete: !!(r.rootCause && r.resolution && r.prevention) };
  }
  private incSelect = `SELECT id, reference, priority, summary, reported_by AS "reportedBy", opened_at AS "openedAt", responded_at AS "respondedAt",
           restored_at AS "restoredAt", closed_at AS "closedAt", impact, root_cause AS "rootCause", resolution, prevention, owner_name AS "ownerName"
      FROM platform.incident`;

  async incidents(council: string) {
    return (await this.tenant.query<any>(council, `${this.incSelect} ORDER BY opened_at DESC LIMIT 200`)).map((r) => this.shape(r));
  }
  async incident(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `${this.incSelect} WHERE id=$1`, [Number(id) || 0]))[0];
    if (!r) throw new NotFoundException('No such incident.');
    return this.shape(r);
  }

  async openIncident(council: string, user: string | null, b: any) {
    const priority = String(b?.priority || '');
    if (!TARGETS[priority]) throw new BadRequestException('Choose the priority: P1, P2, P3 or P4.');
    const summary = String(b?.summary || '').trim();
    if (!summary) throw new BadRequestException('Say what is wrong.');
    const opened = b?.openedAt ? new Date(b.openedAt) : new Date();
    if (isNaN(opened.getTime()) || opened.getTime() > Date.now() + 60_000) throw new BadRequestException('When it was reported must be a time that has passed.');
    const id = await this.tenant.withUser(council, user, async (c) => {
      const n = Number((await c.query(`SELECT count(*)::int + 1 AS n FROM platform.incident WHERE date_trunc('year', opened_at) = date_trunc('year', $1::timestamptz)`, [opened])).rows[0].n);
      const ref = `INC-${opened.getFullYear()}-${String(n).padStart(4, '0')}`;
      return (await c.query(
        `INSERT INTO platform.incident (reference, priority, summary, reported_by, opened_at, impact, owner_name, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [ref, priority, summary.slice(0, 2000), b?.reportedBy || null, opened, b?.impact || null, b?.ownerName || null, user])).rows[0].id;
    });
    return this.incident(council, String(id));
  }

  async updateIncident(council: string, user: string | null, id: string, b: any) {
    const cur = await this.incident(council, id);
    if (cur.closedAt) throw new BadRequestException('This incident is closed.');
    const at = (k: string) => {
      if (b?.[k] === undefined || b[k] === null || b[k] === '') return undefined;
      const d = b[k] === 'now' ? new Date() : new Date(b[k]);
      if (isNaN(d.getTime()) || d.getTime() > Date.now() + 60_000) throw new BadRequestException('Times must be times that have passed.');
      if (d < new Date(cur.openedAt)) throw new BadRequestException('A time cannot be before the incident was reported.');
      return d;
    };
    const responded = at('respondedAt'), restored = at('restoredAt');
    const closing = b?.close === true;
    const next = {
      rootCause: b?.rootCause ?? cur.rootCause, resolution: b?.resolution ?? cur.resolution, prevention: b?.prevention ?? cur.prevention,
      restoredAt: restored ?? cur.restoredAt, respondedAt: responded ?? cur.respondedAt,
    };
    if (closing) {
      if (!next.restoredAt) throw new BadRequestException('Record when service was restored before closing.');
      if (cur.priority === 'P1' && !(String(next.rootCause || '').trim() && String(next.resolution || '').trim() && String(next.prevention || '').trim())) {
        throw new BadRequestException('A Priority 1 incident is closed only with its root cause report: the cause, what fixed it, and what stops it happening again.');
      }
    }
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE platform.incident SET
          responded_at = COALESCE($2, responded_at), restored_at = COALESCE($3, restored_at),
          impact = COALESCE($4, impact), root_cause = COALESCE($5, root_cause), resolution = COALESCE($6, resolution),
          prevention = COALESCE($7, prevention), owner_name = COALESCE($8, owner_name),
          closed_at = CASE WHEN $9 THEN now() ELSE closed_at END, updated_at = now()
        WHERE id=$1`,
      [Number(id), responded ?? null, restored ?? null, b?.impact ?? null, b?.rootCause ?? null, b?.resolution ?? null, b?.prevention ?? null, b?.ownerName ?? null, closing]));
    return this.incident(council, id);
  }

  /** The root cause report, as a document to send the council. */
  async rcaReport(council: string, id: string) {
    const i = await this.incident(council, id);
    const f = (d: any) => (d ? new Date(d).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'not recorded');
    const m = (n: number | null) => (n == null ? 'not recorded' : n < 120 ? `${n} minutes` : `${(n / 60).toFixed(1)} hours`);
    const met = (v: boolean | null) => (v === true ? 'met' : v === false ? 'NOT met' : 'open');
    return [
      `Root cause report: ${i.reference}`, '',
      `Priority:      ${i.priority} (${i.target.label})`,
      `Summary:       ${i.summary}`,
      `Reported:      ${f(i.openedAt)}${i.reportedBy ? ` by ${i.reportedBy}` : ''}`,
      `Responded:     ${f(i.respondedAt)} (${m(i.respondMinutes)}; target ${m(i.target.respond)}: ${met(i.responseMet)})`,
      `Restored:      ${f(i.restoredAt)} (${m(i.restoreMinutes)}${i.target.restore != null ? `; target ${m(i.target.restore)}: ${met(i.restoreMet)}` : ''})`,
      `Closed:        ${f(i.closedAt)}`,
      `Owner:         ${i.ownerName || 'not recorded'}`, '',
      'Impact', i.impact || '(not recorded)', '',
      'Root cause', i.rootCause || '(not recorded)', '',
      'What restored service', i.resolution || '(not recorded)', '',
      'What will stop it happening again', i.prevention || '(not recorded)', '',
    ].join('\r\n');
  }
}
