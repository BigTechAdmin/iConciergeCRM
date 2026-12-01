/* =============================================================================
 * sla.service.ts: service levels on the council's business hours (CRM-03).
 *
 * The arithmetic lives in the database (migration 0441) so the due date the
 * request is given, the pause and resume, the sweep below and the report all
 * read one implementation. This service is the configuration, the sweep that
 * warns, notifies at breach and escalates, and the report.
 *
 * THE SWEEP FIRES EACH THING ONCE. A warning, a breach and an escalation are
 * each a row in sr_sla_event, unique on (request, target, kind, due date). The
 * row is written first and the email goes only for a row that was actually
 * inserted, so a sweep that runs every minute, on two servers, or twice after
 * a restart, still sends one of each. A due date that MOVES (an officer adjusts
 * the service level, or the clock was stopped) is a new due date, and the
 * warning for it can fire again, which is right: it is a new promise.
 * ===========================================================================*/
import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { MaintenanceService } from '../jobs/maintenance.service';

const UNITS = ['business_hours', 'business_days', 'calendar_hours', 'calendar_days'];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const NEXT_PRIORITY: Record<string, string> = { low: 'normal', normal: 'high', high: 'urgent', urgent: 'urgent' };

function esc(s: any): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function emails(v: any): string[] {
  const list = Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/);
  const out = list.map((x) => String(x || '').trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  return [...new Set(out)];
}
function numOrNull(v: any): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new BadRequestException('A service level target must be a number of zero or more.');
  return n;
}
function unitOrNull(v: any, amount: number | null): string | null {
  if (amount === null) return null;
  if (!UNITS.includes(String(v))) throw new BadRequestException('Choose business hours, business days, calendar hours or calendar days.');
  return String(v);
}
function hhmm(v: any): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new BadRequestException('Times are written as HH:MM, for example 08:30.');
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

@Injectable()
export class SlaService implements OnModuleInit {
  private readonly log = new Logger('Sla');
  constructor(
    private readonly tenant: TenantService,
    private readonly email: EmailService,
    private readonly maintenance: MaintenanceService,
  ) {}

  onModuleInit() {
    /* Every maintenance tick. The sweep is a handful of indexed queries over
       open requests, and firing once is guaranteed by the event table, not by
       how often this runs. */
    this.maintenance.onCouncilTick('sla.sweep', async (council) => { await this.sweep(council); });
  }

  // ===========================================================================
  //  CONFIGURATION
  // ===========================================================================
  async config(council: string) {
    const calendars = await this.tenant.query<any>(council,
      `SELECT c.id, c.name, c.is_default AS "isDefault", c.notes,
              COALESCE((SELECT json_agg(json_build_object('isodow', h.isodow, 'opens', to_char(h.opens,'HH24:MI'), 'closes', to_char(h.closes,'HH24:MI')) ORDER BY h.isodow)
                          FROM property.sla_calendar_hours h WHERE h.calendar_id=c.id), '[]') AS hours,
              COALESCE((SELECT json_agg(json_build_object('id', x.id, 'date', x.closure_date::text, 'name', x.name) ORDER BY x.closure_date)
                          FROM property.sla_closure x WHERE x.calendar_id=c.id AND x.closure_date >= current_date - 31), '[]') AS closures
         FROM property.sla_calendar c ORDER BY c.is_default DESC, c.name`);
    const policies = await this.tenant.query<any>(council,
      `SELECT p.id, p.type_id AS "typeId", t.name AS "typeName", p.priority, p.calendar_id AS "calendarId",
              p.response_amount::float AS "responseAmount", p.response_unit AS "responseUnit",
              p.resolution_amount::float AS "resolutionAmount", p.resolution_unit AS "resolutionUnit",
              p.is_active AS "isActive", p.notes
         FROM property.sr_sla_policy p LEFT JOIN property.sr_request_type t ON t.id=p.type_id
        ORDER BY (p.type_id IS NULL) DESC, t.name, p.priority NULLS FIRST`);
    const settings = (await this.tenant.query<any>(council,
      `SELECT response_on_assignment AS "responseOnAssignment", response_on_status_change AS "responseOnStatusChange",
              response_on_public_comment AS "responseOnPublicComment", warn_percent AS "warnPercent",
              escalate_after_hours::float AS "escalateAfterHours", is_enabled AS "isEnabled", breach_reason_mode AS "breachReasonMode"
         FROM property.sr_sla_settings WHERE id=1`))[0];
    const breachReasons = await this.tenant.query<any>(council,
      `SELECT id, code, label, is_active AS "isActive", sort_order AS "sortOrder" FROM property.sr_breach_reason ORDER BY sort_order, label`);
    const rules = await this.tenant.query<any>(council,
      `SELECT r.id, r.name, r.type_id AS "typeId", t.name AS "typeName", r.action_group_id AS "actionGroupId", g.name AS "actionGroupName",
              r.structure_unit_id AS "structureUnitId", o.name AS "structureUnitName", o.path AS "structurePath",
              r.structure_unit_id AS "orgUnitId", o.name AS "orgUnitName", r.follow_structure AS "followStructure",
              r.warn_percent AS "warnPercent", r.warn_officer AS "warnOfficer",
              r.leader_emails AS "leaderEmails", r.manager_emails AS "managerEmails",
              r.escalate_after_hours::float AS "escalateAfterHours", r.raise_priority AS "raisePriority", r.is_active AS "isActive"
         FROM property.sr_sla_escalation_rule r
         LEFT JOIN property.sr_request_type t ON t.id=r.type_id
         LEFT JOIN property.sr_action_group g ON g.id=r.action_group_id
         LEFT JOIN property.v_org_unit_slots o ON o.id=r.structure_unit_id
        ORDER BY r.name`);
    const statuses = await this.tenant.query<any>(council,
      `SELECT id, code, name, stops_clock AS "stopsClock", is_final AS "isFinal" FROM property.sr_status WHERE is_active ORDER BY sort_order`);
    const jurisdiction = (await this.tenant.query<any>(council, `SELECT property.council_state_code() AS s, property.council_timezone() AS tz`))[0];
    return { calendars, policies, settings, rules, statuses, breachReasons, jurisdiction: jurisdiction?.s, timezone: jurisdiction?.tz };
  }

  async saveCalendar(council: string, user: string | null, dto: any) {
    const name = String(dto?.name ?? '').trim();
    if (!name) throw new BadRequestException('Give the calendar a name.');
    const hours: any[] = Array.isArray(dto?.hours) ? dto.hours : [];
    const clean = hours.map((h) => {
      const isodow = Number(h?.isodow);
      if (!Number.isInteger(isodow) || isodow < 1 || isodow > 7) throw new BadRequestException('Each day of the week is 1 (Monday) to 7 (Sunday).');
      const opens = hhmm(h.opens), closes = hhmm(h.closes);
      if (closes <= opens) throw new BadRequestException('A day must close after it opens.');
      return { isodow, opens, closes };
    });
    if (!clean.length) throw new BadRequestException('A calendar needs at least one day the council is open.');
    if (new Set(clean.map((h) => h.isodow)).size !== clean.length) throw new BadRequestException('Each day of the week can appear once.');
    return this.tenant.withUser(council, user, async (c) => {
      let id = dto?.id || null;
      if (id) {
        const r = await c.query(`UPDATE property.sla_calendar SET name=$2, notes=$3, updated_at=now(), updated_by=$4 WHERE id=$1 RETURNING id`, [id, name, dto.notes ?? null, user]);
        if (!r.rowCount) throw new NotFoundException('Calendar not found');
      } else {
        id = (await c.query(`INSERT INTO property.sla_calendar (name, notes, created_by, updated_by) VALUES ($1,$2,$3,$3) RETURNING id`, [name, dto.notes ?? null, user])).rows[0].id;
      }
      if (dto?.isDefault === true) {
        await c.query(`UPDATE property.sla_calendar SET is_default=false WHERE is_default AND id<>$1`, [id]);
        await c.query(`UPDATE property.sla_calendar SET is_default=true WHERE id=$1`, [id]);
      }
      await c.query(`DELETE FROM property.sla_calendar_hours WHERE calendar_id=$1`, [id]);
      for (const h of clean) {
        await c.query(`INSERT INTO property.sla_calendar_hours (calendar_id, isodow, opens, closes) VALUES ($1,$2,$3,$4)`, [id, h.isodow, h.opens, h.closes]);
      }
      return { id };
    });
  }

  async addClosure(council: string, user: string | null, calendarId: string, dto: any) {
    const date = String(dto?.date ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('Give the closure date as YYYY-MM-DD.');
    const name = String(dto?.name ?? '').trim() || 'Council closed';
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.sla_closure (calendar_id, closure_date, name, created_by) VALUES ($1,$2,$3,$4)
         ON CONFLICT (calendar_id, closure_date) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [calendarId, date, name, user]);
      return { id: r.rows[0].id };
    });
  }

  async deleteClosure(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.sla_closure WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  async savePolicy(council: string, user: string | null, dto: any) {
    const priority = dto?.priority ? String(dto.priority) : null;
    if (priority && !PRIORITIES.includes(priority)) throw new BadRequestException('Priority is low, normal, high or urgent.');
    const ra = numOrNull(dto?.responseAmount), sa = numOrNull(dto?.resolutionAmount);
    if (ra === null && sa === null) throw new BadRequestException('Set a response target, a resolution target, or both.');
    const ru = unitOrNull(dto?.responseUnit, ra), su = unitOrNull(dto?.resolutionUnit, sa);
    return this.tenant.withUser(council, user, async (c) => {
      const args = [dto?.typeId || null, priority, dto?.calendarId || null, ra, ru, sa, su, dto?.isActive !== false, dto?.notes ?? null, user];
      try {
        if (dto?.id) {
          const r = await c.query(
            `UPDATE property.sr_sla_policy SET type_id=$2, priority=$3, calendar_id=$4, response_amount=$5, response_unit=$6,
                    resolution_amount=$7, resolution_unit=$8, is_active=$9, notes=$10, updated_at=now(), updated_by=$11 WHERE id=$1 RETURNING id`,
            [dto.id, ...args]);
          if (!r.rowCount) throw new NotFoundException('Policy not found');
          return { id: dto.id };
        }
        const r = await c.query(
          `INSERT INTO property.sr_sla_policy (type_id, priority, calendar_id, response_amount, response_unit, resolution_amount, resolution_unit, is_active, notes, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING id`, args);
        return { id: r.rows[0].id };
      } catch (e: any) {
        if (String(e?.code) === '23505') throw new BadRequestException('There is already a policy for that request type and priority. Edit that one instead.');
        throw e;
      }
    });
  }

  async deletePolicy(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.sr_sla_policy WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const warn = dto?.warnPercent === undefined ? null : Number(dto.warnPercent);
    if (warn !== null && (!Number.isInteger(warn) || warn < 1 || warn > 99)) throw new BadRequestException('The warning is a percentage from 1 to 99.');
    const esc8 = dto?.escalateAfterHours === undefined ? null : numOrNull(dto.escalateAfterHours);
    const mode = dto?.breachReasonMode === undefined ? null : String(dto.breachReasonMode);
    if (mode !== null && !['off', 'optional', 'required'].includes(mode)) throw new BadRequestException('A breach reason is off, optional or required.');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.sr_sla_settings SET
            response_on_assignment=COALESCE($1, response_on_assignment),
            response_on_status_change=COALESCE($2, response_on_status_change),
            response_on_public_comment=COALESCE($3, response_on_public_comment),
            warn_percent=COALESCE($4, warn_percent), escalate_after_hours=COALESCE($5, escalate_after_hours),
            is_enabled=COALESCE($6, is_enabled), breach_reason_mode=COALESCE($8, breach_reason_mode), updated_at=now(), updated_by=$7 WHERE id=1`,
        [typeof dto?.responseOnAssignment === 'boolean' ? dto.responseOnAssignment : null,
         typeof dto?.responseOnStatusChange === 'boolean' ? dto.responseOnStatusChange : null,
         typeof dto?.responseOnPublicComment === 'boolean' ? dto.responseOnPublicComment : null,
         warn, esc8, typeof dto?.isEnabled === 'boolean' ? dto.isEnabled : null, user, mode]);
      return { ok: true };
    });
  }

  async saveRule(council: string, user: string | null, dto: any) {
    const name = String(dto?.name ?? '').trim();
    if (!name) throw new BadRequestException('Give the escalation rule a name.');
    const warn = dto?.warnPercent === undefined || dto?.warnPercent === null || dto?.warnPercent === '' ? null : Number(dto.warnPercent);
    if (warn !== null && (!Number.isInteger(warn) || warn < 1 || warn > 99)) throw new BadRequestException('The warning is a percentage from 1 to 99.');
    /* Build 48: a rule is limited to a unit of the Org Structure (People &
       Payroll), not a Service Requests unit, and by default its breaches and
       escalations go up that structure. */
    const unit = dto?.structureUnitId !== undefined ? dto.structureUnitId : dto?.orgUnitId;
    const args = [name, dto?.typeId || null, dto?.actionGroupId || null, unit || null, warn, dto?.warnOfficer !== false,
      emails(dto?.leaderEmails), emails(dto?.managerEmails), numOrNull(dto?.escalateAfterHours), dto?.raisePriority === true, dto?.isActive !== false, user,
      dto?.followStructure !== false];
    return this.tenant.withUser(council, user, async (c) => {
      if (unit && !(await c.query(`SELECT 1 FROM property.org_unit WHERE id::text=$1 AND structure_id = property.workflow_structure('service_requests')`, [String(unit)])).rowCount) {
        throw new BadRequestException('Choose a unit of the Org Structure (People & Payroll, Org Structure).');
      }
      if (dto?.id) {
        const r = await c.query(
          `UPDATE property.sr_sla_escalation_rule SET name=$2, type_id=$3, action_group_id=$4, structure_unit_id=$5, warn_percent=$6, warn_officer=$7,
                  leader_emails=$8, manager_emails=$9, escalate_after_hours=$10, raise_priority=$11, is_active=$12, updated_at=now(), updated_by=$13,
                  follow_structure=$14
            WHERE id=$1 RETURNING id`, [dto.id, ...args]);
        if (!r.rowCount) throw new NotFoundException('Escalation rule not found');
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.sr_sla_escalation_rule (name, type_id, action_group_id, structure_unit_id, warn_percent, warn_officer,
            leader_emails, manager_emails, escalate_after_hours, raise_priority, is_active, created_by, updated_by, follow_structure)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13) RETURNING id`, args);
      return { id: r.rows[0].id };
    });
  }

  async deleteRule(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.sr_sla_escalation_rule WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  async setStopsClock(council: string, user: string | null, statusId: string, stops: boolean) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.sr_status SET stops_clock=$2 WHERE id=$1 AND NOT is_final RETURNING id`, [statusId, stops === true]);
      if (!r.rowCount) throw new BadRequestException('A finalised status cannot stop the clock; it ends it.');
      return { ok: true };
    });
  }

  /** What a request of this type and priority, lodged at `start`, would be given. */
  async preview(council: string, q: any) {
    if (!q?.typeId) throw new BadRequestException('Choose a request type.');
    const start = q?.start ? String(q.start) : new Date().toISOString();
    const r = (await this.tenant.query<any>(council,
      `SELECT t.*, (SELECT name FROM property.sla_calendar WHERE id=t.calendar_id) AS calendar
         FROM property.sr_sla_targets($1, $2, $3::timestamptz) t`, [q.typeId, q.priority || 'normal', start]))[0];
    return { start, policyId: r?.policy_id || null, calendar: r?.calendar || null, responseDue: r?.response_due || null, resolutionDue: r?.resolution_due || null, business: r?.business === true };
  }

  // ===========================================================================
  //  ONE REQUEST
  // ===========================================================================
  async forRequest(council: string, id: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT sr.id, sr.received_date AS "receivedDate", sr.response_due_at AS "responseDue", sr.responded_at AS "respondedAt",
              sr.responded_how AS "respondedHow", sr.due_date AS "resolutionDue", sr.finalised_date AS "finalisedDate",
              sr.sla_paused_at AS "pausedAt", sr.sla_paused_minutes::float AS "pausedMinutes", sr.sla_business AS business,
              sr.sla_overridden AS overridden, sr.priority, cal.name AS calendar,
              CASE WHEN p.id IS NULL THEN NULL ELSE concat_ws(' ', COALESCE(t2.name, 'All request types'), CASE WHEN p.priority IS NULL THEN NULL ELSE '(' || p.priority || ')' END) END AS policy,
              (sr.responded_at IS NOT NULL AND sr.response_due_at IS NOT NULL AND sr.responded_at <= sr.response_due_at) AS "responseMet",
              (sr.finalised_date IS NOT NULL AND sr.due_date IS NOT NULL AND sr.finalised_date <= sr.due_date) AS "resolutionMet"
         FROM property.service_request sr
         LEFT JOIN property.sla_calendar cal ON cal.id = sr.sla_calendar_id
         LEFT JOIN property.sr_sla_policy p ON p.id = sr.sla_policy_id
         LEFT JOIN property.sr_request_type t2 ON t2.id = p.type_id
        WHERE sr.id=$1 AND sr.deleted_at IS NULL`, [id]))[0];
    if (!r) throw new NotFoundException('Service request not found');
    const events = await this.tenant.query<any>(council,
      `SELECT id, target, kind, due_at AS "dueAt", fired_at AS "firedAt", recipients, priority_from AS "priorityFrom", priority_to AS "priorityTo", detail
         FROM property.sr_sla_event WHERE request_id=$1 ORDER BY fired_at, kind`, [id]);
    return { ...r, events };
  }

  // ===========================================================================
  //  THE SWEEP
  // ===========================================================================
  async sweep(council: string): Promise<{ warnings: number; breaches: number; escalations: number }> {
    const out = { warnings: 0, breaches: 0, escalations: 0 };
    const settings = (await this.tenant.query<any>(council, `SELECT * FROM property.sr_sla_settings WHERE id=1`))[0];
    if (!settings || settings.is_enabled === false) return out;

    /* The rule for each candidate: request type, then team, then division,
       then the council-wide rule (all three empty). */
    const ruleJoin = `
      LEFT JOIN LATERAL (
        SELECT r.* FROM property.sr_sla_escalation_rule r
         WHERE r.is_active
           AND (r.type_id IS NULL OR r.type_id = sr.type_id)
           AND (r.action_group_id IS NULL OR r.action_group_id = sr.action_group_id)
           AND (r.structure_unit_id IS NULL OR sr.structure_unit_id IN (SELECT d.id FROM property.org_unit_descendants(r.structure_unit_id) d))
           AND (r.org_unit_id IS NULL OR r.structure_unit_id IS NOT NULL)
         ORDER BY (r.type_id IS NOT NULL) DESC, (r.action_group_id IS NOT NULL) DESC, (r.structure_unit_id IS NOT NULL) DESC, r.created_at
         LIMIT 1) rule ON true
      LEFT JOIN property.sr_action_group ag ON ag.id = sr.action_group_id
      LEFT JOIN property.sr_request_type ty ON ty.id = sr.type_id
      /* Build 48: up the Org Structure. The officer's own manager (the position
         theirs reports to), the manager of the request's unit (or the nearest
         unit above it with one), and the manager above that. */
      LEFT JOIN LATERAL (
        SELECT property.position_holder_email((SELECT p.reports_to_id FROM property.employee e JOIN property.position p ON p.id=e.position_id
                                                WHERE e.app_user_id = sr.officer_user_id AND e.status <> 'terminated' LIMIT 1)) AS line_manager,
               property.position_holder_email(property.unit_manager_position(sr.structure_unit_id)) AS unit_manager,
               property.position_holder_email((SELECT p.reports_to_id FROM property.position p WHERE p.id = property.unit_manager_position(sr.structure_unit_id))) AS next_manager
      ) up ON true`;
    const cols = `sr.id, sr.reference_number AS reference, sr.description, sr.priority, sr.officer_email AS "officerEmail",
                  ag.email AS "groupEmail", ty.name AS "typeName", rule.id AS "ruleId", rule.warn_officer AS "warnOfficer",
                  rule.leader_emails AS "leaderEmails", rule.manager_emails AS "managerEmails", rule.raise_priority AS "raisePriority",
                  COALESCE(rule.follow_structure, true) AS "followStructure",
                  up.line_manager AS "lineManager", up.unit_manager AS "unitManager", up.next_manager AS "nextManager"`;
    const open = `sr.finalised_date IS NULL AND sr.is_draft = false AND sr.deleted_at IS NULL AND sr.sla_paused_at IS NULL`;

    for (const target of ['response', 'resolution'] as const) {
      const dueCol = target === 'response' ? 'sr.response_due_at' : 'sr.due_date';
      const notDone = target === 'response' ? 'AND sr.responded_at IS NULL' : '';

      // ---- warning: the configured share of the time has gone.
      const warnRows = await this.tenant.query<any>(council,
        `SELECT ${cols}, ${dueCol}::text AS due, ${dueCol} AS "dueAt" FROM property.service_request sr ${ruleJoin}
          WHERE ${open} ${notDone} AND ${dueCol} IS NOT NULL AND ${dueCol} > now()
            AND ${dueCol} < now() + interval '60 days'
            AND NOT EXISTS (SELECT 1 FROM property.sr_sla_event e WHERE e.request_id=sr.id AND e.target=$1 AND e.kind='warning' AND e.due_at=${dueCol})
            AND (CASE WHEN sr.sla_business
                      THEN property.sla_business_minutes_between(sr.received_date, now(), sr.sla_calendar_id)
                           >= (COALESCE(rule.warn_percent, $2) / 100.0) * property.sla_business_minutes_between(sr.received_date, ${dueCol}, sr.sla_calendar_id)
                      ELSE now() >= sr.received_date + (${dueCol} - sr.received_date) * (COALESCE(rule.warn_percent, $2) / 100.0) END)
          LIMIT 500`, [target, settings.warn_percent]);
      for (const r of warnRows) {
        const to = r.warnOfficer === false ? [] : emails([r.officerEmail || r.groupEmail]);
        if (await this.fire(council, r, target, 'warning', r.due, r.dueAt, to)) out.warnings++;
      }

      // ---- breach.
      const breachRows = await this.tenant.query<any>(council,
        `SELECT ${cols}, ${dueCol}::text AS due, ${dueCol} AS "dueAt" FROM property.service_request sr ${ruleJoin}
          WHERE ${open} ${notDone} AND ${dueCol} IS NOT NULL AND ${dueCol} <= now()
            AND NOT EXISTS (SELECT 1 FROM property.sr_sla_event e WHERE e.request_id=sr.id AND e.target=$1 AND e.kind='breach' AND e.due_at=${dueCol})
          LIMIT 500`, [target]);
      for (const r of breachRows) {
        const leaders = emails(r.leaderEmails);
        /* The officer's manager and the unit's manager are told as well, by the Org Structure. */
        const structure = r.followStructure ? [r.lineManager, r.unitManager] : [];
        const to = emails([...(leaders.length ? leaders : [r.groupEmail]), r.officerEmail, ...structure]);
        if (await this.fire(council, r, target, 'breach', r.due, r.dueAt, to)) out.breaches++;
      }

      // ---- escalation: still not done a further period after the breach.
      if (target === 'resolution') {
        const escRows = await this.tenant.query<any>(council,
          `SELECT ${cols}, ${dueCol}::text AS due, ${dueCol} AS "dueAt", COALESCE(rule.escalate_after_hours, $1) AS after FROM property.service_request sr ${ruleJoin}
             JOIN property.sr_sla_event b ON b.request_id=sr.id AND b.target='resolution' AND b.kind='breach' AND b.due_at=${dueCol}
            WHERE ${open} AND ${dueCol} IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM property.sr_sla_event e WHERE e.request_id=sr.id AND e.target='resolution' AND e.kind='escalation' AND e.due_at=${dueCol})
              AND (CASE WHEN sr.sla_business
                        THEN property.sla_add_business_minutes(b.fired_at, COALESCE(rule.escalate_after_hours, $1) * 60, sr.sla_calendar_id)
                        ELSE b.fired_at + make_interval(secs => COALESCE(rule.escalate_after_hours, $1) * 3600) END) <= now()
            LIMIT 500`, [settings.escalate_after_hours]);
        for (const r of escRows) {
          const managers = emails(r.managerEmails);
          /* Escalation goes up a level in the Org Structure: the manager above
             the unit's manager (or the unit's manager when they are the top). */
          const up = r.followStructure ? emails([r.nextManager || r.unitManager]) : [];
          const to = managers.length ? emails([...managers, ...up]) : up.length ? up : emails([...(r.leaderEmails || []), r.groupEmail]);
          if (await this.fire(council, r, target, 'escalation', r.due, r.dueAt, to, r.raisePriority === true)) out.escalations++;
        }
      }
    }
    return out;
  }

  /** Record the event, and only if it was newly recorded, tell people. */
  private async fire(council: string, r: any, target: 'response' | 'resolution', kind: 'warning' | 'breach' | 'escalation',
                     due: string, dueAt: Date, to: string[], raise = false): Promise<boolean> {
    /* `due` is the database's own text for the timestamp, microseconds and
       all, so the event row matches the request's due date exactly. A JS Date
       keeps only milliseconds, and an event written from one would never be
       found again by the "already fired" check. */
    const from = r.priority || 'normal';
    const toPriority = raise ? NEXT_PRIORITY[from] || from : null;
    const label = { warning: 'Service level warning', breach: 'Service level breached', escalation: 'Escalated' }[kind];
    const what = target === 'response' ? 'response' : 'resolution';
    const detail = `${label}: ${what} was due ${new Date(dueAt).toISOString()}.`
      + (toPriority && toPriority !== from ? ` Priority raised from ${from} to ${toPriority}.` : '');
    const inserted = await this.tenant.withUser(council, null, async (c) => {
      const ins = await c.query(
        `INSERT INTO property.sr_sla_event (request_id, target, kind, due_at, recipients, priority_from, priority_to, detail)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (request_id, target, kind, due_at) DO NOTHING RETURNING id`,
        [r.id, target, kind, due, to, toPriority ? from : null, toPriority, detail]);
      if (!ins.rowCount) return false;
      if (toPriority && toPriority !== from) {
        await c.query(`UPDATE property.service_request SET priority=$2 WHERE id=$1`, [r.id, toPriority]);
      }
      if (kind !== 'warning') {
        /* An internal row on the request's history (from = to keeps it off the
           resident's timeline), so the escalation is on the request itself as
           well as in the audit trail. */
        await c.query(
          `INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by)
           SELECT id, status_id, status_id, $2, NULL FROM property.service_request WHERE id=$1`, [r.id, detail]);
      }
      return true;
    });
    if (!inserted) return false;
    if (to.length) {
      const subject = `${label}: ${r.reference}${r.typeName ? ' ' + r.typeName : ''}`;
      const html = `<p>${esc(label)} on service request <b>${esc(r.reference)}</b>${r.typeName ? ' (' + esc(r.typeName) + ')' : ''}.</p>`
        + `<p>The ${esc(what)} was due ${esc(new Date(dueAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' }))}.</p>`
        + (r.description ? `<p>${esc(String(r.description).slice(0, 400))}</p>` : '')
        + (toPriority && toPriority !== from ? `<p>Its priority has been raised from ${esc(from)} to ${esc(toPriority)}.</p>` : '')
        + `<p>Open the request in Service Requests to deal with it.</p>`;
      for (const addr of to) {
        try {
          await this.email.sendQueued(council, { to: addr, subject, html }, {
            logComms: false,
            dedupeKey: `sla:${r.id}:${target}:${kind}:${due}:${addr}`,
          });
        } catch (e: any) { this.log.warn(`SLA ${kind} email to ${addr} could not be queued: ${e?.message || e}`); }
      }
    }
    return true;
  }

  // ===========================================================================
  //  THE REPORT
  // ===========================================================================
  async report(council: string, q: any) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(q?.from || '')) ? q.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(q?.to || '')) ? q.to : null;
    const by = ['type', 'team', 'officer'].includes(String(q?.by)) ? String(q.by) : 'type';
    const key = by === 'type' ? `COALESCE(ty.name, 'No type')` : by === 'team' ? `COALESCE(ag.name, 'No team')` : `COALESCE(NULLIF(sr.officer_name,''), sr.officer_email, 'Unassigned')`;
    const where = `sr.is_draft=false AND sr.deleted_at IS NULL
      AND ($1::date IS NULL OR sr.received_date >= ($1::date::timestamp AT TIME ZONE property.council_timezone()))
      AND ($2::date IS NULL OR sr.received_date <  (($2::date + 1)::timestamp AT TIME ZONE property.council_timezone()))`;
    const agg = `
      count(*)::int AS requests,
      count(*) FILTER (WHERE sr.finalised_date IS NOT NULL)::int AS finalised,
      count(*) FILTER (WHERE sr.due_date IS NOT NULL AND sr.finalised_date IS NOT NULL AND sr.finalised_date <= sr.due_date)::int AS "resolutionMet",
      count(*) FILTER (WHERE sr.due_date IS NOT NULL AND ((sr.finalised_date IS NOT NULL AND sr.finalised_date > sr.due_date) OR (sr.finalised_date IS NULL AND sr.due_date < now() AND sr.sla_paused_at IS NULL)))::int AS "resolutionBreached",
      count(*) FILTER (WHERE sr.response_due_at IS NOT NULL AND sr.responded_at IS NOT NULL AND sr.responded_at <= sr.response_due_at)::int AS "responseMet",
      count(*) FILTER (WHERE sr.response_due_at IS NOT NULL AND ((sr.responded_at IS NOT NULL AND sr.responded_at > sr.response_due_at) OR (sr.responded_at IS NULL AND sr.response_due_at < now())))::int AS "responseBreached",
      (SELECT count(*) FROM property.sr_sla_event e WHERE e.kind='escalation' AND e.request_id = ANY(array_agg(sr.id)))::int AS escalations,
      round(avg(CASE WHEN sr.responded_at IS NULL THEN NULL WHEN sr.sla_business
                     THEN property.sla_business_minutes_between(sr.received_date, sr.responded_at, sr.sla_calendar_id) / 60.0
                     ELSE extract(epoch FROM sr.responded_at - sr.received_date) / 3600.0 END)::numeric, 2)::float AS "avgResponseHours",
      round(avg(CASE WHEN sr.finalised_date IS NULL THEN NULL WHEN sr.sla_business
                     THEN property.sla_business_minutes_between(sr.received_date, sr.finalised_date, sr.sla_calendar_id) / 60.0
                     ELSE extract(epoch FROM sr.finalised_date - sr.received_date) / 3600.0 END)::numeric, 2)::float AS "avgResolutionHours"`;
    const base = `FROM property.service_request sr
      LEFT JOIN property.sr_request_type ty ON ty.id = sr.type_id
      LEFT JOIN property.sr_action_group ag ON ag.id = sr.action_group_id
      WHERE ${where}`;
    const rows = await this.tenant.query<any>(council, `SELECT ${key} AS name, ${agg} ${base} GROUP BY 1 ORDER BY 1`, [from, to]);
    const total = (await this.tenant.query<any>(council, `SELECT ${agg} ${base}`, [from, to]))[0];
    const pct = (met: number, breached: number) => (met + breached ? Math.round((1000 * met) / (met + breached)) / 10 : null);
    const shape = (r: any) => ({ ...r, resolutionMetPercent: pct(r.resolutionMet, r.resolutionBreached), responseMetPercent: pct(r.responseMet, r.responseBreached) });
    /* Build 33 (item 15): why targets were missed, by the same grouping and by reason. */
    const reasons = await this.tenant.query<any>(council,
      `SELECT ${key} AS name, COALESCE(br.label, 'No reason given') AS reason, count(*)::int AS requests
         FROM property.service_request sr
         LEFT JOIN property.sr_request_type ty ON ty.id = sr.type_id
         LEFT JOIN property.sr_action_group ag ON ag.id = sr.action_group_id
         LEFT JOIN property.sr_breach_reason br ON br.code = sr.breach_reason_code
        WHERE ${where} AND ((sr.due_date IS NOT NULL AND COALESCE(sr.finalised_date, now()) > sr.due_date)
                          OR (sr.response_due_at IS NOT NULL AND COALESCE(sr.responded_at, now()) > sr.response_due_at))
        GROUP BY 1, 2 ORDER BY 1, 3 DESC`, [from, to]);
    return { by, from, to, rows: rows.map(shape), total: shape(total), reasons };
  }
}
