import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { randomUUID } from 'node:crypto';

/**
 * TimeService — Time & Attendance. A timesheet holds a week of clock entries
 * (minutes-from-midnight) for an employee; the award-interpretation engine below
 * turns those raw clockings into ordinary / overtime / penalty hours under the
 * Local Government (State) Award (illustrative), which is the module's key
 * feature. Submitting a timesheet routes an approval to the employee's manager.
 */
@Injectable()
export class TimeService {
  constructor(private readonly tenant: TenantService, private readonly storage: AttachmentStorageService,
              private readonly records: RecordMetadataService) {}

  // ---- award interpretation engine -----------------------------------------
  private static readonly DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  private static readonly WEEKLY_ORDINARY = 38; // ordinary hours before overtime
  private static readonly OT_FIRST_TIER = 2;     // first 2 overtime hours at x1.5
  private static r2(n: number): number { return Math.round(n * 100) / 100; }

  /** Which weekend days are part of this employee's ordinary roster. */
  private static ordinaryWeekend(ordinaryDays?: string): { sat: boolean; sun: boolean } {
    const s = (ordinaryDays || 'mon-fri').toLowerCase();
    return { sat: /sat|sun|7/.test(s), sun: /sun|7/.test(s) };
  }

  /**
   * Interpret a week of entries (already ordered by work_date) under the LG
   * (State) Award. Weekday work is ordinary until the running weekly ordinary
   * total passes 38h, after which it is overtime (first 2 OT hours x1.5, the
   * rest x2). For a Mon–Fri worker, weekend work is OVERTIME (Saturday 1.5→2x,
   * Sunday all x2); a rostered 7-day worker instead attracts the ordinary-hours
   * weekend penalties (Saturday +25%, Sunday +50%). Weekend/holiday hours are
   * summarised as "penalty" (premium) hours. The Payroll module is authoritative
   * for the exact pay; here the figures mirror the maintainable award_rule table.
   */
  interpret(entries: any[], ordinaryDays = 'mon-fri') {
    const wknd = TimeService.ordinaryWeekend(ordinaryDays);
    let ordinaryRun = 0;                       // running weekly ordinary hours
    let ordinaryHours = 0, overtimeHours = 0, penaltyHours = 0;
    /* Build 46 (demo P1): a fortnightly sheet works overtime out per week. The
       run of ordinary hours and the first overtime tier start again each Monday. */
    let weekKey = ''; let weekOt = 0;
    const rows = (entries || []).map((e) => {
      const wd = new Date(String(e.workDate).slice(0, 10) + 'T00:00:00Z');
      const key = new Date(wd.getTime() + ((7 - wd.getUTCDay()) % 7) * 86400000).toISOString().slice(0, 10);
      if (key !== weekKey) { weekKey = key; ordinaryRun = 0; weekOt = 0; }
      const worked = (e.startMin == null || e.endMin == null)
        ? 0 : Math.max(0, Number(e.endMin) - Number(e.startMin) - Number(e.breakMin ?? 0));
      const hours = e.isAbsent ? 0 : TimeService.r2(worked / 60);
      const dow = new Date(String(e.workDate) + 'T00:00:00Z').getUTCDay();
      const dayName = TimeService.DAY[dow];
      let kind: 'ordinary' | 'overtime' | 'penalty', flag: string, multiplier: number;
      if (e.isAbsent) {                        // marked "not in" for the day
        kind = 'ordinary'; multiplier = 0; flag = e.note ? `Away — ${e.note}` : 'Away — not in';
      } else if (dow === 0) {                  // Sunday
        kind = 'penalty'; penaltyHours += hours;
        if (wknd.sun) { multiplier = 1.5; flag = 'Sunday penalty · +50%'; }
        else { multiplier = 2.0; flag = 'Sunday overtime · x2'; }
      } else if (dow === 6) {                  // Saturday
        kind = 'penalty'; penaltyHours += hours;
        if (wknd.sat) { multiplier = 1.25; flag = 'Saturday penalty · +25%'; }
        else { multiplier = 1.5; flag = 'Saturday overtime · 1.5→2x'; }
      } else {                                 // weekday
        const prior = ordinaryRun;
        const after = prior + hours;
        if (after <= TimeService.WEEKLY_ORDINARY) {
          kind = 'ordinary'; multiplier = 1.0; flag = 'ordinary';
          ordinaryHours += hours; ordinaryRun = after;
        } else {
          const ordinaryPart = Math.max(0, TimeService.WEEKLY_ORDINARY - prior);
          const overtimePart = hours - ordinaryPart;
          const otBefore = weekOt;             // overtime hours accrued this week before this entry
          ordinaryHours += ordinaryPart; ordinaryRun = TimeService.WEEKLY_ORDINARY;
          overtimeHours += overtimePart; weekOt += overtimePart;
          kind = 'overtime';
          multiplier = otBefore < TimeService.OT_FIRST_TIER ? 1.5 : 2.0;
          flag = otBefore < TimeService.OT_FIRST_TIER ? 'Overtime · x1.5' : 'Overtime · x2';
        }
      }
      return {
        id: e.id, workDate: e.workDate, dayName,
        startMin: e.startMin, endMin: e.endMin, breakMin: e.breakMin ?? 0,
        hours, kind, flag, multiplier, note: e.note ?? '', isAbsent: e.isAbsent === true,
        crewEntryId: e.crewEntryId ?? null, workerResponse: e.workerResponse ?? null, workerNote: e.workerNote ?? null,
        lineKind: e.kind || 'work', workType: e.workType ?? null, location: e.location ?? null, jobId: e.jobId ?? null, costCentreCode: e.costCentreCode ?? null, higherDuties: !!e.higherDuties, instrumentId: e.instrumentId ?? null, documentCount: e.documentCount ?? 0, requestNumber: e.requestNumber ?? null, serviceRequestId: e.serviceRequestId ?? null, stockIssues: e.stockIssues || [],
      };
    });
    return {
      entries: rows,
      summary: {
        ordinaryHours: TimeService.r2(ordinaryHours),
        overtimeHours: TimeService.r2(overtimeHours),
        penaltyHours: TimeService.r2(penaltyHours),
      },
    };
  }

  // ---- who am I -------------------------------------------------------------
  /** The acting user's own employee (via app_user_id), or null when the account
   *  is not linked to an employee. Never falls back to an arbitrary employee —
   *  that would expose another person's time records to an unlinked account. */
  private async actingEmployee(council: string, user: string | null): Promise<any | null> {
    if (!user) return null;
    return (await this.tenant.query<any>(council,
      `SELECT id, first_name, last_name, position_id FROM property.employee
        WHERE app_user_id=$1 AND status <> 'terminated' ORDER BY employee_number LIMIT 1`, [user]))[0] || null;
  }

  // ---- list -----------------------------------------------------------------
  async timesheets(council: string, user: string | null, opts: { scope?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.scope === 'mine') {
      const me = await this.actingEmployee(council, user);
      if (!me) return [];
      params.push(me.id); where.push(`t.employee_id = $${params.length}`);
    }
    return this.tenant.query<any>(council,
      `SELECT t.id, t.employee_id AS "employeeId", t.week_ending AS "weekEnding", t.status,
              COALESCE(t.period_start, t.week_ending - 6)::text AS "periodStart", t.period_days AS "periodDays",
              t.verified_at AS "verifiedAt", t.captured_from AS "capturedFrom", t.supervisor_signed AS "supervisorSigned",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName",
              COALESCE((SELECT round(sum(GREATEST(te.end_min - te.start_min - te.break_min, 0))::numeric / 60, 2)
                          FROM property.timesheet_entry te WHERE te.timesheet_id = t.id), 0) AS "totalHours"
         FROM property.timesheet t
         LEFT JOIN property.employee e ON e.id = t.employee_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY t.week_ending DESC`, params);
  }

  // ---- detail (with interpreted entries + summary) --------------------------
  async timesheet(council: string, id: string) {
    const t = (await this.tenant.query<any>(council,
      `SELECT t.id, t.employee_id AS "employeeId", t.week_ending AS "weekEnding", t.status,
              t.submitted_at AS "submittedAt", t.approval_id AS "approvalId",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName",
              e.employee_number AS "employeeNumber", e.ordinary_days AS "ordinaryDays", p.title AS "positionTitle"
         FROM property.timesheet t
         LEFT JOIN property.employee e ON e.id = t.employee_id
         LEFT JOIN property.position p ON p.id = e.position_id
        WHERE t.id = $1`, [id]))[0];
    if (!t) throw new NotFoundException('Timesheet not found');
    const raw = await this.tenant.query<any>(council,
      `SELECT id, work_date AS "workDate", start_min AS "startMin", end_min AS "endMin", break_min AS "breakMin", note, is_absent AS "isAbsent",
              kind AS "kind", work_type AS "workType", location, job_id AS "jobId", cost_centre_code AS "costCentreCode", higher_duties AS "higherDuties", instrument_id AS "instrumentId",
              crew_entry_id AS "crewEntryId", worker_response AS "workerResponse", worker_note AS "workerNote",
              (SELECT count(*)::int FROM property.timesheet_entry_document l WHERE l.entry_id = timesheet_entry.id) AS "documentCount",
              request_number AS "requestNumber", service_request_id AS "serviceRequestId",
              (SELECT COALESCE(json_agg(json_build_object('issueNumber', si.issue_number, 'state', si.state, 'value', si.total_value) ORDER BY si.created_at), '[]'::json)
                 FROM property.stock_issue si WHERE si.timesheet_entry_id = timesheet_entry.id) AS "stockIssues"
         FROM property.timesheet_entry WHERE timesheet_id = $1 ORDER BY work_date`, [id]);
    const { entries, summary } = this.interpret(raw, t.ordinaryDays);
    t.entries = entries;
    t.summary = summary;
    t.totalHours = TimeService.r2(summary.ordinaryHours + summary.overtimeHours + summary.penaltyHours);
    t.documents = await this.listDocuments(council, id);
    /* WF-D5: approved leave in the week shows on the timesheet, so it is not
       entered again as work or as an absence. */
    const we = String(t.weekEnding instanceof Date ? t.weekEnding.toISOString() : t.weekEnding).slice(0, 10);
    t.leave = await this.tenant.query(council,
      `SELECT lr.id, lr.reference, lt.name AS "leaveType", lr.start_date::text AS "startDate", lr.end_date::text AS "endDate", lr.hours, lr.start_time AS "startTime", lr.end_time AS "endTime", lr.status
         FROM property.leave_request lr JOIN property.leave_type lt ON lt.id=lr.leave_type_id
        WHERE lr.employee_id=$1 AND lr.status IN ('approved','taken') AND lr.start_date <= $2::date AND lr.end_date >= ($2::date - ($3::int - 1)) ORDER BY lr.start_date`, [t.employeeId, we, Number(t.periodDays || 7)]);
    return t;
  }

  // ---- create ---------------------------------------------------------------
  /** WF-F4: a timesheet in a pay period that has been locked (sent to
   *  payroll) is not edited; an approved one is corrected through payroll. */
  private async assertOpen(c: any, employeeId: string, weekEnding: string) {
    const r = (await c.query(
      `SELECT pc.period_start::text AS s, pc.period_end::text AS e FROM property.pay_calendar pc JOIN property.employee em ON em.id=$1
        WHERE pc.status='locked' AND $2::date BETWEEN pc.period_start AND pc.period_end AND (pc.pay_group_id IS NULL OR pc.pay_group_id = em.pay_group_id) LIMIT 1`, [employeeId, weekEnding])).rows[0];
    if (r) throw new BadRequestException(`The pay period ${r.s} to ${r.e} is locked because it has gone to payroll. Ask payroll to correct the timesheet instead.`);
  }

  /** The period a new sheet covers: a week ending on the date given, or the
   *  pay group's period containing it when sheets follow the pay group. */
  async periodFor(c: any, employeeId: string, date: string): Promise<{ start: string; end: string; days: number }> {
    const mode = (await c.query(`SELECT timesheet_period FROM property.payroll_settings LIMIT 1`)).rows[0]?.timesheet_period;
    if (mode === 'pay_group') {
      const cal = (await c.query(
        `SELECT pc.period_start::text AS s, pc.period_end::text AS e FROM property.pay_calendar pc JOIN property.employee em ON em.id=$1
          WHERE pc.pay_group_id = em.pay_group_id AND $2::date BETWEEN pc.period_start AND pc.period_end ORDER BY pc.period_start LIMIT 1`, [employeeId, date])).rows[0];
      if (cal) {
        const days = Math.round((new Date(cal.e + 'T00:00:00Z').getTime() - new Date(cal.s + 'T00:00:00Z').getTime()) / 86400000) + 1;
        if (days >= 1 && days <= 31) return { start: cal.s, end: cal.e, days };
      }
    }
    const end = String(date).slice(0, 10);
    return { start: new Date(new Date(end + 'T00:00:00Z').getTime() - 6 * 86400000).toISOString().slice(0, 10), end, days: 7 };
  }

  async create(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.weekEnding) throw new BadRequestException('A week-ending date is required.');
      let employeeId: string | null = dto.employeeId || null;
      if (!employeeId) {
        const me = await this.actingEmployee(council, user);
        employeeId = me?.id || null;
      }
      if (!employeeId) throw new BadRequestException('No employee to record time against.');
      await this.assertOpen(c, employeeId, dto.weekEnding);
      /* Build 46 (demo P1): with "timesheets follow the pay group" on, one sheet
         covers the pay group's whole period (a fortnight): one submission, one
         approval, both weeks on the one sheet. */
      const per = await this.periodFor(c, employeeId, dto.weekEnding);
      const r = await c.query(
        `INSERT INTO property.timesheet (employee_id, week_ending, status, created_by, period_start, period_days)
         VALUES ($1,$2,'draft',$3,$4,$5)
         ON CONFLICT (employee_id, week_ending) DO UPDATE SET updated_at = now()
         RETURNING id`,
        [employeeId, per.end, user, per.start, per.days]);
      return { id: r.rows[0].id, periodStart: per.start, periodEnd: per.end, periodDays: per.days };
    });
  }

  // ---- upsert an entry ------------------------------------------------------
  async saveEntry(council: string, user: string | null, timesheetId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const ts = (await c.query(`SELECT id, status, employee_id, week_ending::text AS we FROM property.timesheet WHERE id=$1`, [timesheetId])).rows[0];
      if (!ts) throw new NotFoundException('Timesheet not found');
      await this.assertOpen(c, ts.employee_id, ts.we);
      if (!dto?.workDate) throw new BadRequestException('A work date is required.');
      const isAbsent = dto.isAbsent === true;
      const startMin = isAbsent || dto.startMin == null ? null : Number(dto.startMin);
      const endMin = isAbsent || dto.endMin == null ? null : Number(dto.endMin);
      /* WF-D5: NOT COUNTED TWICE. A day of approved leave is not also worked;
         part-day leave is not worked in the same hours. */
      if (!isAbsent) {
        const lv = (await c.query(
          `SELECT lr.reference, lr.start_time, lr.end_time FROM property.leave_request lr
            WHERE lr.employee_id=$1 AND lr.status IN ('approved','taken') AND $2::date BETWEEN lr.start_date AND lr.end_date`, [ts.employee_id, dto.workDate])).rows;
        for (const l of lv) {
          if (l.start_time == null) throw new BadRequestException(`${dto.workDate} is approved leave (${l.reference}). It cannot also be entered as work; amend the leave if the day was worked.`);
          if (startMin != null && endMin != null && startMin < l.end_time && l.start_time < endMin) throw new BadRequestException(`These hours overlap the part-day leave ${l.reference} on ${dto.workDate}.`);
        }
      }
      const breakMin = isAbsent || dto.breakMin == null ? 0 : Number(dto.breakMin);
      const note = dto.note != null ? String(dto.note).slice(0, 500) : null;
      /* WF-C2 and WF-B9: what kind of line it is, what work, where, and what it
         is costed to, on the line itself. */
      const kind = dto.kind || 'work';
      if (!['work', 'callout', 'standby'].includes(kind)) throw new BadRequestException('A line is work, a call-out or standby.');
      const extra = [kind, dto.workType ? String(dto.workType).slice(0, 80) : null, dto.location ? String(dto.location).slice(0, 120) : null, dto.jobId || null, dto.costCentreCode || null, !!dto.higherDuties];
      /* WP08.04: which of the employee's instruments the hours were worked under. */
      if (dto.instrumentId && !(await c.query(`SELECT 1 FROM property.employee_instrument WHERE id=$1 AND employee_id=$2`, [dto.instrumentId, ts.employee_id])).rowCount) {
        throw new BadRequestException('That instrument does not cover this employee.');
      }
      const instrSet = 'instrumentId' in (dto || {}); const instrId = dto.instrumentId || null;
      /* WP12.14: the request the hours were for, by its number. A number that
         matches a service request is linked to it; another system's number is
         kept as typed. */
      const reqSet = 'requestNumber' in (dto || {});
      const reqNo = dto.requestNumber ? String(dto.requestNumber).trim().slice(0, 40) : null;
      const reqId = reqNo ? ((await c.query(`SELECT id FROM property.service_request WHERE upper(reference_number)=upper($1)`, [reqNo])).rows[0]?.id || null) : null;
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.timesheet_entry SET work_date=$3, start_min=$4, end_min=$5, break_min=$6, note=$7, is_absent=$8, kind=$9, work_type=$10, location=$11, job_id=$12, cost_centre_code=$13, higher_duties=$14,
                  instrument_id = CASE WHEN $15::boolean THEN $16::uuid ELSE instrument_id END,
                  request_number = CASE WHEN $17::boolean THEN $18 ELSE request_number END,
                  service_request_id = CASE WHEN $17::boolean THEN $19::uuid ELSE service_request_id END
            WHERE id=$1 AND timesheet_id=$2 RETURNING id`,
          [dto.id, timesheetId, dto.workDate, startMin, endMin, breakMin, note, isAbsent, ...extra, instrSet, instrId, reqSet, reqNo, reqId]);
        if (!r.rowCount) throw new NotFoundException('Entry not found');
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min, note, is_absent, kind, work_type, location, job_id, cost_centre_code, higher_duties, instrument_id, request_number, service_request_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
        [timesheetId, dto.workDate, startMin, endMin, breakMin, note, isAbsent, ...extra, instrId, reqNo, reqId]);
      return { id: r.rows[0].id };
    });
  }

  /* ---- WF-C3, WF-C10: fill a timesheet from the roster, the last one, or a standard week ---- */
  /** Days already entered are left alone, and a day of approved leave is
   *  skipped by the same check an entry typed by hand goes through. */
  async prefill(council: string, user: string | null, timesheetId: string, dto: any) {
    const from = String(dto?.from || '');
    if (!['roster', 'previous', 'template'].includes(from)) throw new BadRequestException('Fill the timesheet from the roster, the previous timesheet or the standard week.');
    const [ts] = await this.tenant.query<any>(council, `SELECT id, status, employee_id, week_ending::text AS we, period_days FROM property.timesheet WHERE id=$1`, [timesheetId]);
    if (!ts) throw new NotFoundException('Timesheet not found');
    if (ts.status !== 'draft') throw new BadRequestException('Only a draft timesheet can be filled in.');
    const span = Math.max(1, Number(ts.period_days || 7));
    const weStart = new Date(new Date(ts.we + 'T00:00:00Z').getTime() - (span - 1) * 86400000).toISOString().slice(0, 10);
    const have = new Set((await this.tenant.query<any>(council, `SELECT work_date::text AS d FROM property.timesheet_entry WHERE timesheet_id=$1`, [timesheetId])).map((r) => r.d));
    let lines: any[] = [];
    if (from === 'roster') {
      lines = (await this.tenant.query<any>(council,
        `SELECT work_date::text AS "workDate", start_min AS "startMin", end_min AS "endMin", break_min AS "breakMin", location, role
           FROM property.roster_shift WHERE employee_id=$1 AND status='published' AND work_date BETWEEN $2::date AND $3::date ORDER BY work_date, start_min`, [ts.employee_id, weStart, ts.we]))
        .map((r) => ({ ...r, note: r.role ? `Rostered: ${r.role}` : 'Rostered' }));
    } else if (from === 'previous') {
      const [prev] = await this.tenant.query<any>(council, `SELECT id, week_ending::text AS we FROM property.timesheet WHERE employee_id=$1 AND week_ending < $2::date ORDER BY week_ending DESC LIMIT 1`, [ts.employee_id, ts.we]);
      if (!prev) throw new BadRequestException('There is no earlier timesheet to copy.');
      const shift = Math.round((new Date(ts.we + 'T00:00:00Z').getTime() - new Date(prev.we + 'T00:00:00Z').getTime()) / 86400000);
      lines = (await this.tenant.query<any>(council,
        `SELECT (work_date + $2::int)::text AS "workDate", start_min AS "startMin", end_min AS "endMin", break_min AS "breakMin", kind, work_type AS "workType", location, job_id AS "jobId", cost_centre_code AS "costCentreCode", higher_duties AS "higherDuties"
           FROM property.timesheet_entry WHERE timesheet_id=$1 AND NOT is_absent AND kind='work' ORDER BY work_date, start_min`, [prev.id, shift]))
        .filter((r) => r.workDate >= weStart && r.workDate <= ts.we);
    } else {
      const [t] = await this.tenant.query<any>(council, `SELECT entries FROM property.timesheet_template WHERE employee_id=$1`, [ts.employee_id]);
      if (!t || !(t.entries || []).length) throw new BadRequestException('No standard week has been saved for this person. Save one from a timesheet first.');
      for (let i = 0; i < span; i++) {
        const d = new Date(new Date(weStart + 'T00:00:00Z').getTime() + i * 86400000);
        for (const e of t.entries.filter((x: any) => Number(x.weekday) === d.getUTCDay())) lines.push({ ...e, workDate: d.toISOString().slice(0, 10) });
      }
    }
    const added: string[] = [], skipped: Array<{ date: string; why: string }> = [];
    for (const l of lines) {
      if (have.has(l.workDate)) { skipped.push({ date: l.workDate, why: 'already entered' }); continue; }
      try { await this.saveEntry(council, user, timesheetId, l); added.push(l.workDate); }
      catch (e: any) { skipped.push({ date: l.workDate, why: e?.message || String(e) }); }
    }
    return { from, added: added.length, days: [...new Set(added)], skipped };
  }
  /** Save a timesheet's worked days as the person's standard week. */
  async saveTemplate(council: string, user: string | null, timesheetId: string) {
    const [ts] = await this.tenant.query<any>(council, `SELECT employee_id FROM property.timesheet WHERE id=$1`, [timesheetId]);
    if (!ts) throw new NotFoundException('Timesheet not found');
    const rows = await this.tenant.query<any>(council,
      `SELECT EXTRACT(dow FROM work_date)::int AS weekday, start_min AS "startMin", end_min AS "endMin", break_min AS "breakMin", work_type AS "workType", location, job_id AS "jobId", cost_centre_code AS "costCentreCode"
         FROM property.timesheet_entry WHERE timesheet_id=$1 AND NOT is_absent AND kind='work' AND start_min IS NOT NULL ORDER BY work_date, start_min`, [timesheetId]);
    if (!rows.length) throw new BadRequestException('There are no worked days on this timesheet to make a standard week from.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.timesheet_template (employee_id, entries, updated_by) VALUES ($1,$2::jsonb,$3)
       ON CONFLICT (employee_id) DO UPDATE SET entries=EXCLUDED.entries, updated_by=EXCLUDED.updated_by, updated_at=now()`, [ts.employee_id, JSON.stringify(rows), user]));
    return { employeeId: ts.employee_id, days: rows.length };
  }

  // ---- delete an entry ------------------------------------------------------
  async deleteEntry(council: string, user: string | null, timesheetId: string, entryId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const ts = (await c.query(`SELECT status, employee_id, week_ending::text AS we FROM property.timesheet WHERE id=$1`, [timesheetId])).rows[0];
      if (!ts) throw new NotFoundException('Timesheet not found');
      await this.assertOpen(c, ts.employee_id, ts.we);
      if (ts.status !== 'draft') throw new BadRequestException('Only a draft timesheet can be edited.');
      const r = await c.query(`DELETE FROM property.timesheet_entry WHERE id=$1 AND timesheet_id=$2`, [entryId, timesheetId]);
      if (!r.rowCount) throw new NotFoundException('Entry not found');
      return { ok: true };
    });
  }

  // ---- submit (routes an approval to the manager) ---------------------------
  /* ---- WF-B13: the checks the council sets ------------------------------------------ */
  checksConfig(council: string) {
    return this.tenant.query(council, `SELECT code, label, value, severity, is_active AS "isActive" FROM property.timesheet_check ORDER BY code`)
      .then((rows: any[]) => rows.map((r) => ({ ...r, value: r.value == null ? null : Number(r.value) })));
  }
  async saveCheck(council: string, user: string | null, code: string, dto: any) {
    if (dto.severity && !['block', 'warn'].includes(dto.severity)) throw new BadRequestException('A check either stops the timesheet or warns.');
    const v = dto.value == null || dto.value === '' ? null : Number(dto.value);
    if (v != null && !(v > 0 && v <= 24)) throw new BadRequestException('The figure is a number of hours, up to 24.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.timesheet_check SET value=COALESCE($2, value), severity=COALESCE($3, severity), is_active=COALESCE($4, is_active), updated_by=$5, updated_at=now() WHERE code=$1 RETURNING code`,
        [code, v, dto.severity || null, dto.isActive == null ? null : !!dto.isActive, user]);
      if (!r.rowCount) throw new NotFoundException('There is no such check.');
      return { code };
    });
  }
  /** Run the council's checks over a timesheet. */
  async runChecks(c: any, timesheetId: string): Promise<{ blocks: any[]; warnings: any[] }> {
    const checks = new Map<string, any>((await c.query(`SELECT code, value, severity FROM property.timesheet_check WHERE is_active`)).rows.map((r: any) => [r.code, r]));
    const out = { blocks: [] as any[], warnings: [] as any[] };
    if (!checks.size) return out;
    const ts = (await c.query(`SELECT employee_id, week_ending::text AS we FROM property.timesheet WHERE id=$1`, [timesheetId])).rows[0];
    const lines = (await c.query(
      `SELECT id, work_date::text AS d, start_min AS s, end_min AS e, COALESCE(break_min,0) AS b, COALESCE(kind,'work') AS kind, job_id, cost_centre_code, higher_duties AS hd
         FROM property.timesheet_entry WHERE timesheet_id=$1 AND NOT COALESCE(is_absent,false) AND start_min IS NOT NULL AND end_min IS NOT NULL ORDER BY work_date, start_min`, [timesheetId])).rows;
    const say = (code: string, day: string | null, text: string) => { const k = checks.get(code); (k.severity === 'block' ? out.blocks : out.warnings).push({ code, day, problem: text }); };
    const hrs = (l: any) => Math.max(0, (l.e - l.s - l.b) / 60);
    const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
    const byDay = new Map<string, any[]>(); for (const l of lines) { if (!byDay.has(l.d)) byDay.set(l.d, []); byDay.get(l.d)!.push(l); }
    if (checks.has('break_after_hours')) { const lim = Number(checks.get('break_after_hours').value || 5);
      for (const l of lines) if (l.kind === 'work' && (l.e - l.s) / 60 > lim && l.b < 30) say('break_after_hours', l.d, `${l.d}: ${hm(l.s)} to ${hm(l.e)} is longer than ${lim} hours with ${l.b ? `a ${l.b} minute break` : 'no break'}.`); }
    if (checks.has('max_daily_hours')) { const lim = Number(checks.get('max_daily_hours').value || 12);
      for (const [d, ls] of byDay) { const t = ls.reduce((a, l) => a + hrs(l), 0); if (t > lim) say('max_daily_hours', d, `${d}: ${Math.round(t * 100) / 100} hours, more than ${lim}.`); } }
    if (checks.has('overlap')) for (const [d, ls] of byDay) for (let i = 1; i < ls.length; i++) if (ls[i].s < ls[i - 1].e) say('overlap', d, `${d}: ${hm(ls[i].s)} starts before the line ending ${hm(ls[i - 1].e)} has finished.`);
    if (checks.has('min_rest_hours')) { const lim = Number(checks.get('min_rest_hours').value || 10); const days = [...byDay.keys()].sort();
      for (let i = 1; i < days.length; i++) { const prev = byDay.get(days[i - 1])!, cur = byDay.get(days[i])!;
        const gapDays = (Date.parse(days[i]) - Date.parse(days[i - 1])) / 86400000; if (gapDays !== 1) continue;
        const finish = Math.max(...prev.filter((l: any) => l.kind === 'work').map((l: any) => l.e), -1), start = Math.min(...cur.filter((l: any) => l.kind === 'work').map((l: any) => l.s), 99999);
        if (finish < 0 || start > 9999) continue;
        const rest = (1440 - finish + start) / 60; if (rest < lim) say('min_rest_hours', days[i], `${days[i]}: ${Math.round(rest * 100) / 100} hours' rest after finishing at ${hm(finish)} the day before, less than ${lim}.`); } }
    if (checks.has('cost_code_required')) for (const l of lines) if (l.kind === 'work' && !l.job_id && !l.cost_centre_code) say('cost_code_required', l.d, `${l.d}: ${hm(l.s)} to ${hm(l.e)} has no job or cost centre.`);
    if (checks.has('higher_duties_approved') && ts) for (const l of lines.filter((x: any) => x.hd)) {
      const ok = (await c.query(`SELECT 1 FROM property.higher_duties WHERE employee_id=$1 AND status='approved' AND $2::date BETWEEN from_date AND to_date`, [ts.employee_id, l.d])).rowCount;
      if (!ok) say('higher_duties_approved', l.d, `${l.d}: higher duties are claimed with no approved higher duties period covering the day.`);
    }
    return out;
  }
  async checks(council: string, timesheetId: string) {
    return this.tenant.withUser(council, null, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.timesheet WHERE id=$1`, [timesheetId])).rowCount) throw new NotFoundException('Timesheet not found');
      return this.runChecks(c, timesheetId);
    });
  }

  async submit(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(
        `SELECT t.id, t.status, t.week_ending, t.period_days, t.approval_id, e.position_id, pos.reports_to_id AS approver_position_id,
                NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS employee_name, e.id AS employee_id
           FROM property.timesheet t
           LEFT JOIN property.employee e ON e.id = t.employee_id
           LEFT JOIN property.position pos ON pos.id = e.position_id
          WHERE t.id=$1`, [id])).rows[0];
      if (!t) throw new NotFoundException('Timesheet not found');
      if (t.status !== 'draft') throw new BadRequestException('Only a draft timesheet can be submitted for approval.');
      const disputed = (await c.query(`SELECT count(*)::int AS n FROM property.timesheet_entry WHERE timesheet_id=$1 AND worker_response='disputed'`, [id])).rows[0].n;
      if (disputed) throw new BadRequestException('A crew entry on this timesheet is disputed. Settle it with the supervisor before submitting.');
      const checked = await this.runChecks(c, id);
      if (checked.blocks.length) throw new BadRequestException(`This timesheet cannot be submitted yet: ${checked.blocks.map((b) => b.problem).join(' ')}`);
      if (t.employee_id) await this.assertOpen(c, t.employee_id, String(t.week_ending instanceof Date ? t.week_ending.toISOString().slice(0, 10) : t.week_ending).slice(0, 10));

      /* A TIMESHEET THAT WAS RETURNED FOR CORRECTION goes back to the SAME
         approval request (migration 0327), so the approver sees what they
         asked for, the correction and the whole history on one reference,
         rather than a fresh request with no memory of the first. */
      if (t.approval_id) {
        const prior = (await c.query(
          `SELECT id, reference, kind, status, first_position_id, approver_position_id FROM property.approval_request WHERE id=$1 FOR UPDATE`,
          [t.approval_id])).rows[0];
        if (prior?.status === 'returned') {
          const due = (await c.query(`SELECT due_days FROM property.approval_kind WHERE code=$1`, [prior.kind])).rows[0]?.due_days || 3;
          const first = prior.first_position_id || prior.approver_position_id;
          await c.query(
            `UPDATE property.approval_request
                SET status='pending', step=1, auto_chase=true, approver_position_id=$2, first_decided_by=NULL, first_decided_at=NULL,
                    first_decided_via=NULL, due_at = now() + make_interval(days => $3::int),
                    reminded_at=NULL, escalated_at=NULL, escalated_from_position_id=NULL, updated_at=now()
              WHERE id=$1`, [prior.id, first, Number(due)]);
          const actor = (await c.query(
            `SELECT e.id, trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS name
               FROM property.employee e WHERE e.id = property.gov_actor_employee_id($1)`, [user])).rows[0];
          await c.query(
            `INSERT INTO property.approval_event (approval_id, action, step, actor_user_id, actor_employee_id, actor_name, to_position_id, note)
             VALUES ($1,'resubmitted',1,$2,$3,$4,$5,'Timesheet corrected and submitted again.')`,
            [prior.id, user, actor?.id || null, actor?.name || null, first]);
          await c.query(
            `UPDATE property.timesheet SET status='submitted', submitted_at=now(), updated_at=now() WHERE id=$1`, [id]);
          return { id, status: 'submitted', approvalId: prior.id, reference: prior.reference, resubmitted: true };
        }
      }

      // APR-#### from the shared approval sequence. Timesheets are submitted in a
      // burst at the end of a pay week, which is exactly when count(*)+1 hands two
      // submitters the same reference and one of them 500s on the unique column;
      // deleting any approval also winds the count back onto a used number.
      // Format is unchanged.
      const ref = (await c.query(`SELECT meta.next_ref('seq_approval_request','APR-',4) AS ref`)).rows[0].ref;
      const title = Number(t.period_days || 7) > 7 ? `Timesheet — ${t.period_days} days ending ${t.week_ending}` : `Timesheet — week ending ${t.week_ending}`;
      /* Build 46 (Changes v11): the same routing as every other approval. The
         Timesheet kind in Approval Paths can follow another structure, let the
         employee's nominated approver decide, and end with payroll verifying. */
      const route = (await c.query(
        `SELECT k.structure_id, k.allow_nominate, k.final_position_id, k.due_days,
                (SELECT ne.position_id FROM property.employee ne JOIN property.employee me ON me.nominated_approver_id = ne.id
                  WHERE me.id = $1 AND ne.status <> 'terminated' AND ne.position_id IS NOT NULL) AS nominee_position,
                (SELECT me.nominated_approver_id FROM property.employee me WHERE me.id = $1) AS nominee
           FROM property.approval_kind k WHERE k.code='timesheet'`, [t.employee_id || null])).rows[0] || {};
      let approverPos: string | null = t.approver_position_id || null; let nominee: string | null = null;
      if (route.allow_nominate && route.nominee_position) { approverPos = route.nominee_position; nominee = route.nominee; }
      else if (route.structure_id && t.position_id) approverPos = (await c.query(`SELECT property.structure_up($1,$2) AS p`, [route.structure_id, t.position_id])).rows[0]?.p || approverPos;
      const finalPos = route.final_position_id && route.final_position_id !== approverPos ? route.final_position_id : null;
      const ar = await c.query(
        `INSERT INTO property.approval_request (reference, kind, title, detail, requester_employee_id, approver_position_id, first_position_id, steps, final_position_id, nominated_employee_id, status, due_at, created_by)
         VALUES ($1,'timesheet',$2,$3,$4,$5,$5,$7,$8,$9,'pending', now() + make_interval(days => $10::int), $6) RETURNING id`,
        [ref, title, t.employee_name ? `${t.employee_name} · timesheet for approval` : 'Timesheet for approval',
         t.employee_id || null, approverPos, user, finalPos ? 2 : 1, finalPos, nominee, Number(route.due_days || 3)]);
      const approvalId = ar.rows[0].id;

      await c.query(
        `UPDATE property.timesheet SET status='submitted', submitted_at=now(), approval_id=$2, updated_at=now() WHERE id=$1`,
        [id, approvalId]);
      return { id, status: 'submitted', approvalId, reference: ref };
    });
  }

  // ---- documents (entity_code='timesheet'; downloaded via GET /api/org/documents/:id)
  private static readonly DOC_MAX = 12 * 1024 * 1024;
  private docAllowed(ct: string): boolean {
    const c = (ct || '').toLowerCase();
    return c.startsWith('image/') || c === 'application/pdf' || c.startsWith('text/')
      || c === 'application/msword' || c === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      || c === 'application/vnd.ms-excel' || c === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      || c === 'text/csv' || c === 'application/octet-stream';
  }
  listDocuments(council: string, timesheetId: string) {
    return this.tenant.query(council,
      `SELECT id, doc_type AS "docType", filename, content_type AS "contentType", byte_size AS "byteSize",
              is_verified AS "isVerified", uploaded_name AS "uploadedBy", created_at AS "createdAt",
              -- A file on the share leaves the data column NULL, so this can no
              -- longer be a test of that column alone. See org.service.ts.
              (data IS NOT NULL OR storage_key IS NOT NULL) AS "hasFile", ('/api/org/documents/' || id) AS "url",
              (SELECT l.entry_id FROM property.timesheet_entry_document l WHERE l.document_id = d.id LIMIT 1) AS "entryId"
         FROM property.hr_document d WHERE entity_code='timesheet' AND record_id=$1 ORDER BY created_at`,
      [timesheetId]);
  }
  async addDocument(council: string, user: string | null, timesheetId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const ts = (await c.query(`SELECT id FROM property.timesheet WHERE id=$1`, [timesheetId])).rows[0];
      if (!ts) throw new NotFoundException('Timesheet not found');
      /* WF-C9: a docket, call-out note or photo for one line. */
      if (dto?.entryId && !(await c.query(`SELECT 1 FROM property.timesheet_entry WHERE id=$1 AND timesheet_id=$2`, [dto.entryId, timesheetId])).rowCount) {
        throw new BadRequestException('That line is not on this timesheet.');
      }
      if (dto?.docType && !['medical_certificate', 'docket', 'callout_note', 'photo', 'other'].includes(dto.docType)) throw new BadRequestException('A file is a medical certificate, a docket, a call-out note, a photo or other.');
      const b64 = String(dto?.dataBase64 || dto?.data || '').replace(/^data:[^;]+;base64,/, '');
      const buf = b64 ? Buffer.from(b64, 'base64') : null;
      if (buf && buf.length > TimeService.DOC_MAX) throw new BadRequestException('That file is larger than the 12 MB limit');
      const ct = dto.contentType || 'application/octet-stream';
      if (buf && !this.docAllowed(ct)) throw new BadRequestException(`Files of type ${ct} are not accepted`);
      const me = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0] : null;
      // Third of the three writers into property.hr_document, sealed on exactly
      // the same terms as the other two (see org.service.ts) — with the id minted
      // here so the ciphertext is bound to its row. All three are read back
      // through OrgService.getDocument, which is where the decryption lives.
      const docId = randomUUID();
      // Through AttachmentStorageService, like the other two writers, so
      // ATTACHMENT_STORAGE applies here as well. A null buffer (a document row
      // created before the file arrives) never reaches the store.
      const placed = buf
        ? await this.storage.put({ council, table: 'property.hr_document', column: 'data', rowKey: docId }, 'hr', buf, ct)
        : { storage: 'database' as const, key: null, inline: null, sealedKeyId: null };
      const r = await c.query(
        `INSERT INTO property.hr_document (id, entity_code, record_id, doc_type, filename, content_type, byte_size, data, storage, storage_key, storage_sealed, uploaded_by, uploaded_name)
         VALUES ($1,'timesheet',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [docId, timesheetId, dto.docType || null, String(dto.filename || 'file').slice(0, 200), ct,
         buf ? buf.length : null,
         placed.inline, placed.storage, placed.key, placed.sealedKeyId,
         user, me?.display_name || dto.uploadedName || null]);
      // The third writer into property.hr_document, describing its documents on
      // exactly the same terms as the other two. Timesheet attachments land in
      // the 'timesheet' register (from `entity_code`), which a council's records
      // manager can give its own retention answer.
      if (buf) {
        await this.records.capture(council, {
          blobTable: 'property.hr_document', blobColumn: 'data', rowId: docId,
          documentType: dto.docType || null, registeredBy: user, metadataSource: 'captured', client: c,
        });
      }
      if (dto?.entryId) await c.query(`INSERT INTO property.timesheet_entry_document (entry_id, document_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [dto.entryId, docId]);
      return { id: r.rows[0].id, entryId: dto?.entryId || null };
    });
  }

  /* ===================== CREW ENTRY (WF-C4) =====================
   * One set of hours for a crew, written to each worker's own draft timesheet
   * for the week, marked as entered for them. Each worker confirms or disputes
   * it; a disputed line holds their timesheet back until it is settled. */
  async crewEntry(council: string, user: string | null, dto: any) {
    const ids: string[] = Array.isArray(dto.employeeIds) ? [...new Set(dto.employeeIds as string[])] : [];
    if (!ids.length) throw new BadRequestException('Choose the crew.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.workDate || '')) throw new BadRequestException('Give the date worked.');
    const st = Number(dto.startMin), en = Number(dto.endMin), br = Number(dto.breakMin || 0);
    if (!(st >= 0 && en <= 1440 && en > st && br >= 0 && br < en - st)) throw new BadRequestException('Give a start and finish, and a break shorter than the shift.');
    const d = new Date(dto.workDate + 'T00:00:00Z');
    const we = new Date(d.getTime() + ((7 - d.getUTCDay()) % 7) * 86400000).toISOString().slice(0, 10);
    return this.tenant.withUser(council, user, async (c) => {
      const crew = (await c.query(`INSERT INTO property.crew_entry (work_date, start_min, end_min, break_min, work_type, location, job_id, note, entered_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [dto.workDate, st, en, br, dto.workType || null, dto.location || null, dto.jobId || null, dto.note || null, user])).rows[0].id;
      const done: any[] = [], skipped: any[] = [];
      for (const emp of ids) {
        await this.assertOpen(c, emp, we);
        const per = await this.periodFor(c, emp, dto.workDate <= we && (await c.query(`SELECT timesheet_period FROM property.payroll_settings LIMIT 1`)).rows[0]?.timesheet_period === 'pay_group' ? dto.workDate : we);
        const t = (await c.query(`INSERT INTO property.timesheet (employee_id, week_ending, status, created_by, period_start, period_days) VALUES ($1,$2,'draft',$3,$4,$5)
                                  ON CONFLICT (employee_id, week_ending) DO UPDATE SET updated_at=now() RETURNING id, status`, [emp, per.end, user, per.start, per.days])).rows[0];
        if (t.status !== 'draft') { skipped.push({ employeeId: emp, reason: `the timesheet is ${t.status}` }); continue; }
        const lv = (await c.query(`SELECT 1 FROM property.leave_request WHERE employee_id=$1 AND status IN ('approved','taken') AND $2::date BETWEEN start_date AND end_date AND start_time IS NULL`, [emp, dto.workDate])).rowCount;
        if (lv) { skipped.push({ employeeId: emp, reason: 'on approved leave that day' }); continue; }
        await c.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min, note, kind, work_type, location, job_id, crew_entry_id)
                       VALUES ($1,$2,$3,$4,$5,$6,'work',$7,$8,$9,$10)`, [t.id, dto.workDate, st, en, br, dto.note || null, dto.workType || null, dto.location || null, dto.jobId || null, crew]);
        done.push({ employeeId: emp, timesheetId: t.id });
      }
      return { crewEntryId: crew, weekEnding: we, entered: done, skipped };
    });
  }
  async crewResponse(council: string, employeeId: string, entryId: string, dto: any) {
    const resp = dto.response;
    if (!['confirmed', 'disputed'].includes(resp)) throw new BadRequestException('Confirm the hours or dispute them.');
    if (resp === 'disputed' && !String(dto.note || '').trim()) throw new BadRequestException('Say what is wrong with the hours.');
    const r = await this.tenant.query<any>(council,
      `UPDATE property.timesheet_entry te SET worker_response=$3, worker_note=$4 FROM property.timesheet t
        WHERE te.id=$1 AND t.id=te.timesheet_id AND t.employee_id=$2 AND te.crew_entry_id IS NOT NULL AND t.status='draft' RETURNING te.id`, [entryId, employeeId, resp, dto.note || null]);
    if (!r.length) throw new NotFoundException('There is no crew entry of yours waiting on a draft timesheet.');
    return { id: entryId, response: resp };
  }
  crewEntries(council: string, q: any) {
    return this.tenant.query(council,
      `SELECT ce.id, ce.work_date::text AS "workDate", ce.start_min AS "startMin", ce.end_min AS "endMin", ce.break_min AS "breakMin", ce.work_type AS "workType", ce.location,
              u.display_name AS "enteredBy", ce.entered_at AS "enteredAt",
              json_agg(json_build_object('employeeNumber', e.employee_number, 'name', e.first_name || ' ' || e.last_name, 'response', te.worker_response, 'note', te.worker_note) ORDER BY e.last_name) AS crew
         FROM property.crew_entry ce JOIN property.timesheet_entry te ON te.crew_entry_id=ce.id JOIN property.timesheet t ON t.id=te.timesheet_id JOIN property.employee e ON e.id=t.employee_id
         LEFT JOIN platform.app_user u ON u.id=ce.entered_by
        WHERE ($1::date IS NULL OR ce.work_date >= $1::date) GROUP BY ce.id, u.display_name ORDER BY ce.work_date DESC LIMIT 100`, [q.from || null]);
  }

  /* ===================== THE PAY PERIOD (WF-C1) =====================
   * Timesheets are kept by week, and shown, started and submitted by the pay
   * period of the employee's pay group from the council's pay calendar. With
   * no calendar row for the date, the period is the week. */
  async payPeriod(council: string, employeeId: string, date?: string) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date! : new Date().toISOString().slice(0, 10);
    const [cal] = await this.tenant.query<any>(council,
      `SELECT pc.period_start::text AS s, pc.period_end::text AS e, pc.pay_date::text AS pay, pc.status FROM property.pay_calendar pc JOIN property.employee em ON em.id=$1
        WHERE pc.pay_group_id = em.pay_group_id AND $2::date BETWEEN pc.period_start AND pc.period_end LIMIT 1`, [employeeId, d]);
    const dt = new Date(d + 'T00:00:00Z');
    const weekEnd = new Date(dt.getTime() + ((7 - dt.getUTCDay()) % 7) * 86400000).toISOString().slice(0, 10);
    const start = cal?.s || new Date(new Date(weekEnd + 'T00:00:00Z').getTime() - 6 * 86400000).toISOString().slice(0, 10), end = cal?.e || weekEnd;
    const weeks: string[] = [];
    for (let w = new Date(start + 'T00:00:00Z'); w <= new Date(end + 'T00:00:00Z'); w = new Date(w.getTime() + 86400000)) if (w.getUTCDay() === 0) weeks.push(w.toISOString().slice(0, 10));
    if (!weeks.length || weeks[weeks.length - 1] < end) weeks.push(new Date(new Date(end + 'T00:00:00Z').getTime() + ((7 - new Date(end + 'T00:00:00Z').getUTCDay()) % 7) * 86400000).toISOString().slice(0, 10));
    /* Build 46 (demo P1): one sheet for the whole period when sheets follow the pay group. */
    const [ps] = await this.tenant.query<any>(council, `SELECT timesheet_period AS m FROM property.payroll_settings LIMIT 1`);
    if (ps?.m === 'pay_group' && cal) { weeks.length = 0; weeks.push(end); }
    const sheets = await this.tenant.query<any>(council, `SELECT id, week_ending::text AS we, status FROM property.timesheet WHERE employee_id=$1 AND week_ending = ANY($2::date[])`, [employeeId, weeks]);
    const out: any[] = [];
    let total = 0;
    for (const we of weeks) {
      const t = sheets.find((x) => x.we === we);
      let hours = 0;
      if (t) { const full = await this.timesheet(council, t.id); hours = full.totalHours || 0; }
      total += hours;
      out.push({ weekEnding: we, timesheetId: t?.id || null, status: t?.status || 'not started', hours });
    }
    return { from: start, to: end, payDate: cal?.pay || null, fromCalendar: !!cal, locked: cal?.status === 'locked', weeks: out, totalHours: TimeService.r2(total) };
  }
  async startPayPeriod(council: string, user: string | null, employeeId: string, date?: string) {
    const p = await this.payPeriod(council, employeeId, date);
    for (const w of p.weeks.filter((x: any) => !x.timesheetId)) await this.create(council, user, { employeeId, weekEnding: w.weekEnding });
    return this.payPeriod(council, employeeId, date);
  }
  async submitPayPeriod(council: string, user: string | null, employeeId: string, date?: string) {
    const p = await this.payPeriod(council, employeeId, date);
    const results: any[] = [];
    for (const w of p.weeks) {
      if (w.status !== 'draft') { results.push({ weekEnding: w.weekEnding, result: w.status }); continue; }
      try { await this.submit(council, user, w.timesheetId); results.push({ weekEnding: w.weekEnding, result: 'submitted' }); }
      catch (e: any) { results.push({ weekEnding: w.weekEnding, result: 'not submitted', reason: e?.message || String(e) }); }
    }
    return { from: p.from, to: p.to, results };
  }
}
