import { Injectable, BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { TimeService } from '../time/time.service';
import { RosterService } from '../roster/roster.service';
import { PerformanceService } from '../performance/performance.service';
import { HrFormsService } from '../hrforms/hrforms.service';
import { LeaveService } from '../org/leave.service';
import { FlexiService } from '../payroll/flexi.service';

/**
 * SelfServiceService — the employee-facing "My Workspace". Everything here is
 * scoped to the acting user's own linked employee record: their profile, their
 * payslips, leave/forms, performance reviews and a small dashboard summary.
 * No people.edit permission is required — but every WRITE is guarded so a user
 * can only ever touch their OWN records (a timesheet, a draft shift, a leave
 * form or a review that belongs to them), by resolving the acting employee and
 * checking ownership before delegating to the underlying module service.
 */
@Injectable()
export class SelfServiceService {
  constructor(
    private readonly tenant: TenantService,
    private readonly time: TimeService,
    private readonly roster: RosterService,
    private readonly performance: PerformanceService,
    private readonly hrforms: HrFormsService,
    private readonly leave: LeaveService,
    private readonly flexi: FlexiService,
  ) {}

  /* ===================== My leave (WP08.18) =====================
   * A real leave request against a balance, not a form: approving it moves
   * the balance and the pay run pays it. Always the acting employee's own;
   * a request is raised as submitted and only withdrawn while undecided. */
  /** WF-C4: confirming or disputing hours a supervisor entered for me. */
  /** WF-B6: my flexi balance. */
  async meFlexi(council: string, user: string | null) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) return { onScheme: false };
    const on = (await this.tenant.query<any>(council, `SELECT flexi_scheme_id FROM property.employee WHERE id=$1`, [me]))[0]?.flexi_scheme_id;
    if (!on) return { onScheme: false };
    return { onScheme: true, ...(await this.flexi.balance(council, me)) };
  }
  async meCrewEntries(council: string, user: string | null) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) return [];
    return this.tenant.query(council,
      `SELECT te.id, te.work_date::text AS "workDate", te.start_min AS "startMin", te.end_min AS "endMin", te.break_min AS "breakMin", te.work_type AS "workType", te.location,
              te.worker_response AS response, te.worker_note AS note, u.display_name AS "enteredBy", t.status AS "timesheetStatus"
         FROM property.timesheet_entry te JOIN property.timesheet t ON t.id=te.timesheet_id JOIN property.crew_entry ce ON ce.id=te.crew_entry_id LEFT JOIN platform.app_user u ON u.id=ce.entered_by
        WHERE t.employee_id=$1 AND t.status='draft' ORDER BY te.work_date DESC`, [me]);
  }
  async meCrewResponse(council: string, user: string | null, entryId: string, dto: any) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) throw new ForbiddenException('No employee record is linked to your account.');
    return this.time.crewResponse(council, me, entryId, dto);
  }
  async meLeave(council: string, user: string | null) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) return { employeeId: null, balances: [], requests: [], types: [] };
    const [balances, requests, types] = await Promise.all([this.leave.balances(council, me), this.leave.requests(council, { employeeId: me }), this.leave.types(council)]);
    return { employeeId: me, balances, requests, types };
  }
  /** WF-D6: my balance projected to the date of the leave I am planning. */
  async meLeaveProjection(council: string, user: string | null, q: any) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) throw new ForbiddenException('No employee record is linked to your account.');
    return this.leave.projection(council, me, q.leaveTypeId, q.date);
  }
  async meRequestLeave(council: string, user: string | null, dto: any) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) throw new ForbiddenException('No employee record is linked to your account.');
    if (dto?.id) {
      await this.assertOwned(council, user, 'leave_request', dto.id);
      const st = (await this.tenant.query<any>(council, `SELECT status FROM property.leave_request WHERE id=$1`, [dto.id]))[0]?.status;
      if (st !== 'submitted') throw new BadRequestException('Only a request that has not been decided can be changed.');
    }
    return this.leave.saveRequest(council, user, { id: dto?.id, employeeId: me, leaveTypeId: dto?.leaveTypeId, startDate: dto?.startDate, endDate: dto?.endDate, hours: dto?.hours, reason: dto?.reason, status: 'submitted' });
  }
  async meWithdrawLeave(council: string, user: string | null, id: string) {
    await this.assertOwned(council, user, 'leave_request', id);
    const st = (await this.tenant.query<any>(council, `SELECT status FROM property.leave_request WHERE id=$1`, [id]))[0]?.status;
    if (st !== 'submitted') throw new BadRequestException('Approved leave is cancelled by your manager or the payroll team, who put the hours back.');
    return this.leave.cancel(council, user, id, 'Withdrawn by the employee');
  }

  /** Throw unless `column` on `table` row `id` equals the acting employee's id. */
  private async assertOwned(council: string, user: string | null, table: string, id: string, column = 'employee_id') {
    const me = await this.actingEmployeeId(council, user);
    if (!me) throw new ForbiddenException('No employee record is linked to your account.');
    const row = (await this.tenant.query<any>(council, `SELECT ${column} AS owner FROM property.${table} WHERE id=$1`, [id]))[0];
    if (!row) throw new NotFoundException('Not found');
    if (row.owner !== me) throw new ForbiddenException('This isn\'t yours to change.');
    return me;
  }

  // ===================== My Timesheets (edit your own) =====================
  meTimesheets(council: string, user: string | null) { return this.time.timesheets(council, user, { scope: 'mine' }); }
  async meTimesheet(council: string, user: string | null, id: string) {
    await this.assertOwned(council, user, 'timesheet', id);
    return this.time.timesheet(council, id);
  }
  meCreateTimesheet(council: string, user: string | null, dto: any) {
    // never let a self-service call target another employee
    return this.time.create(council, user, { ...dto, employeeId: undefined });
  }
  async meSaveEntry(council: string, user: string | null, id: string, dto: any) {
    await this.assertOwned(council, user, 'timesheet', id);
    return this.time.saveEntry(council, user, id, dto);
  }
  async meDeleteEntry(council: string, user: string | null, id: string, entryId: string) {
    await this.assertOwned(council, user, 'timesheet', id);
    return this.time.deleteEntry(council, user, id, entryId);
  }
  /** WF-C1: my timesheets by pay period. */
  async mePayPeriod(council: string, user: string | null, date?: string) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) throw new ForbiddenException('No employee record is linked to your account.');
    return this.time.payPeriod(council, me, date);
  }
  async meStartPayPeriod(council: string, user: string | null, date?: string) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) throw new ForbiddenException('No employee record is linked to your account.');
    return this.time.startPayPeriod(council, user, me, date);
  }
  async meSubmitPayPeriod(council: string, user: string | null, date?: string) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) throw new ForbiddenException('No employee record is linked to your account.');
    return this.time.submitPayPeriod(council, user, me, date);
  }
  async meSubmitTimesheet(council: string, user: string | null, id: string) {
    await this.assertOwned(council, user, 'timesheet', id);
    return this.time.submit(council, user, id);
  }

  /** My own shifts in a window — ALL statuses (so I can see published ones and
   *  edit my drafts). Published shifts are read-only in the UI. */
  async meRoster(council: string, user: string | null) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) return { employeeId: null, shifts: [] };
    const shifts = await this.tenant.query<any>(council,
      `SELECT s.id, s.work_date::text AS "workDate", s.start_min AS "startMin", s.end_min AS "endMin",
              s.break_min AS "breakMin", s.role, s.location, s.note, s.status,
              round(GREATEST(0, (s.end_min - s.start_min - COALESCE(s.break_min,0)))/60.0, 2) AS hours
         FROM property.roster_shift s
        WHERE s.employee_id=$1 AND s.work_date >= (current_date - 7)
        ORDER BY s.work_date, s.start_min`, [me]);
    for (const s of shifts) s.hours = Number(s.hours);
    return { employeeId: me, shifts };
  }

  // ===================== My Roster (adjust your own draft shifts) ===========
  /** Create/edit one of MY shifts. New shifts are drafts (a manager publishes
   *  the roster); a published shift set by a manager is read-only to me. */
  async meSaveShift(council: string, user: string | null, dto: any) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) throw new ForbiddenException('No employee record is linked to your account.');
    if (dto?.id) {
      const s = (await this.tenant.query<any>(council, `SELECT employee_id AS "employeeId", status FROM property.roster_shift WHERE id=$1`, [dto.id]))[0];
      if (!s) throw new NotFoundException('Shift not found');
      if (s.employeeId !== me) throw new ForbiddenException('This isn\'t your shift.');
      if (s.status === 'published') throw new BadRequestException('This shift has been published by your manager and can\'t be changed here.');
    }
    return this.roster.saveShift(council, user, { ...dto, employeeId: me });
  }
  async meDeleteShift(council: string, user: string | null, id: string) {
    const s = (await this.tenant.query<any>(council, `SELECT employee_id AS "employeeId", status FROM property.roster_shift WHERE id=$1`, [id]))[0];
    if (!s) throw new NotFoundException('Shift not found');
    const me = await this.actingEmployeeId(council, user);
    if (s.employeeId !== me) throw new ForbiddenException('This isn\'t your shift.');
    if (s.status === 'published') throw new BadRequestException('A published shift can\'t be removed here — ask your manager.');
    return this.roster.deleteShift(council, user, id);
  }

  // ===================== My Forms & Leave (submit / withdraw) ===============
  meFormTypes(council: string) { return this.hrforms.types(council); }
  meSubmitForm(council: string, user: string | null, dto: any) { return this.hrforms.submit(council, user, dto); }
  async meWithdrawForm(council: string, user: string | null, id: string) {
    await this.assertOwned(council, user, 'hr_form_submission', id);
    return this.tenant.withUser(council, user, async (c) => {
      const s = (await c.query(`SELECT status FROM property.hr_form_submission WHERE id=$1`, [id])).rows[0];
      if (s.status === 'approved') throw new BadRequestException('An approved form can\'t be withdrawn.');
      await c.query(`UPDATE property.hr_form_submission SET status='withdrawn' WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  // ===================== My Reviews (self-assessment) =======================
  async meReview(council: string, user: string | null, id: string) {
    await this.assertOwned(council, user, 'perf_review', id);
    return this.performance.review(council, id);
  }
  /** Save MY self-comment / capability self-ratings / goal progress. The
   *  manager comment + overall rating are never writable from self-service. */
  async meSaveReview(council: string, user: string | null, id: string, dto: any) {
    await this.assertOwned(council, user, 'perf_review', id);
    return this.performance.saveReview(council, user, id, { selfComment: dto?.selfComment ?? null });
  }
  async meSaveGoal(council: string, user: string | null, id: string, dto: any) {
    await this.assertOwned(council, user, 'perf_review', id);
    return this.performance.saveGoal(council, user, id, dto);
  }
  async meSaveCapability(council: string, user: string | null, id: string, dto: any) {
    await this.assertOwned(council, user, 'perf_review', id);
    return this.performance.saveCapability(council, user, id, dto);
  }
  async meSignReview(council: string, user: string | null, id: string) {
    await this.assertOwned(council, user, 'perf_review', id);
    return this.performance.sign(council, user, id, { who: 'employee' });
  }

  /**
   * Resolve the employee record linked to the signed-in user. Returns null when
   * the account has no linked employee — self-service then shows nothing and every
   * write is denied. NEVER falls back to an arbitrary employee: doing so would let
   * an unlinked account (e.g. a generic admin/IT login) read another named
   * person's payslips and PII and act as them. Access is strictly self-scoped.
   */
  private async actingEmployeeId(council: string, user: string | null): Promise<string | null> {
    if (!user) return null;
    const mine = (await this.tenant.query<any>(council,
      `SELECT id FROM property.employee WHERE app_user_id=$1 AND status <> 'terminated' ORDER BY employee_number LIMIT 1`, [user]))[0];
    return mine?.id || null;
  }

  /** Profile card for the acting employee, incl. position, unit and manager. */
  async me(council: string, user: string | null) {
    const id = await this.actingEmployeeId(council, user);
    if (!id) return { employee: null };
    const employee = (await this.tenant.query<any>(council,
      `SELECT e.id, e.employee_number AS "employeeNumber",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "name",
              e.preferred_name AS "preferredName", e.email, e.phone, e.status,
              e.start_date::text AS "startDate",
              p.title AS "positionTitle", p.grade, p.step,
              ou.name AS "unitName",
              mgr.title AS "managerPosition",
              NULLIF(trim(concat(me.first_name,' ',me.last_name)),'') AS "managerName",
              e.acting_employee_id AS "actingEmployeeId", e.acting_from::text AS "actingFrom", e.acting_to::text AS "actingTo",
              NULLIF(trim(concat(ae.first_name,' ',ae.last_name)),'') AS "actingName"
         FROM property.employee e
         LEFT JOIN property.position p   ON p.id = e.position_id
         LEFT JOIN property.org_unit ou  ON ou.id = p.org_unit_id
         LEFT JOIN property.position mgr ON mgr.id = p.reports_to_id
         LEFT JOIN property.employee me  ON me.position_id = mgr.id AND me.status <> 'terminated'
         LEFT JOIN property.employee ae  ON ae.id = e.acting_employee_id
        WHERE e.id = $1`, [id]))[0] || null;
    return { employee };
  }
  /** Colleagues who can be nominated as the acting staff member (excludes self). */
  async meColleagues(council: string, user: string | null) {
    const id = await this.actingEmployeeId(council, user);
    return this.tenant.query(council,
      `SELECT e.id, NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS name, p.title AS "positionTitle"
         FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id
        WHERE e.status <> 'terminated' AND ($1::uuid IS NULL OR e.id <> $1) ORDER BY name`, [id || null]);
  }
  /** Set (or clear) the acting staff member + the period they act for. */
  async meSetActing(council: string, user: string | null, dto: any) {
    const id = await this.actingEmployeeId(council, user);
    if (!id) throw new BadRequestException('No employee profile is linked to your account.');
    if (dto.actingEmployeeId) {
      if (dto.actingEmployeeId === id) throw new BadRequestException('You cannot nominate yourself as your acting staff member.');
      if (dto.actingFrom && dto.actingTo && dto.actingFrom > dto.actingTo) throw new BadRequestException('The acting end date must be on or after the start date.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.employee SET acting_employee_id=$2, acting_from=$3, acting_to=$4 WHERE id=$1`,
        [id, dto.actingEmployeeId || null, dto.actingEmployeeId ? (dto.actingFrom || null) : null, dto.actingEmployeeId ? (dto.actingTo || null) : null]);
      return { ok: true };
    });
  }

  /** A dashboard summary: upcoming shifts, open leave/forms, payslips, reviews. */
  async summary(council: string, user: string | null) {
    const id = await this.actingEmployeeId(council, user);
    if (!id) return { employeeId: null, upcomingShifts: 0, nextShift: null, payslips: 0, openForms: 0, reviews: 0 };
    const today = new Date().toISOString().slice(0, 10);
    const nextShift = (await this.tenant.query<any>(council,
      `SELECT work_date::text AS "workDate", start_min AS "startMin", end_min AS "endMin", role, location
         FROM property.roster_shift
        WHERE employee_id=$1 AND status='published' AND work_date >= $2
        ORDER BY work_date, start_min LIMIT 1`, [id, today]))[0] || null;
    const upcomingShifts = (await this.tenant.query<any>(council,
      `SELECT count(*)::int n FROM property.roster_shift WHERE employee_id=$1 AND status='published' AND work_date >= $2`, [id, today]))[0]?.n || 0;
    const payslips = (await this.tenant.query<any>(council,
      `SELECT count(*)::int n FROM property.payslip WHERE employee_id=$1`, [id]))[0]?.n || 0;
    const openForms = (await this.tenant.query<any>(council,
      `SELECT count(*)::int n FROM property.hr_form_submission WHERE employee_id=$1 AND status='submitted'`, [id]))[0]?.n || 0;
    const reviews = (await this.tenant.query<any>(council,
      `SELECT count(*)::int n FROM property.perf_review WHERE employee_id=$1`, [id]))[0]?.n || 0;
    return { employeeId: id, upcomingShifts, nextShift, payslips, openForms, reviews };
  }

  /** The acting employee's persisted payslips (from approved/paid runs). */
  async payslips(council: string, user: string | null) {
    const id = await this.actingEmployeeId(council, user);
    if (!id) return { employeeId: null, payslips: [] };
    const payslips = await this.tenant.query<any>(council,
      `SELECT ps.id, ps.gross, ps.deductions, ps.super_amount AS "superAmount", ps.net,
              ps.created_at::text AS "createdAt",
              pr.reference, pr.period_start::text AS "periodStart", pr.period_end::text AS "periodEnd", pr.status
         FROM property.payslip ps
         JOIN property.pay_run pr ON pr.id = ps.pay_run_id
        WHERE ps.employee_id=$1
        ORDER BY pr.period_end DESC, ps.created_at DESC`, [id]);
    for (const p of payslips) { p.gross = Number(p.gross); p.deductions = Number(p.deductions); p.superAmount = Number(p.superAmount); p.net = Number(p.net); }
    return { employeeId: id, payslips };
  }

  /** Individual payslip detail (lines) — only if it belongs to the acting employee. */
  async payslipDetail(council: string, user: string | null, id: string) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) return { payslip: null };
    const slip = (await this.tenant.query<any>(council,
      `SELECT ps.id, ps.gross, ps.deductions, ps.super_amount AS "superAmount", ps.net, ps.employee_id AS "employeeId",
              pr.reference, pr.period_start::text AS "periodStart", pr.period_end::text AS "periodEnd", pr.status, pr.award
         FROM property.payslip ps JOIN property.pay_run pr ON pr.id=ps.pay_run_id
        WHERE ps.id=$1`, [id]))[0];
    if (!slip || slip.employeeId !== me) return { payslip: null };
    const lines = await this.tenant.query<any>(council,
      `SELECT category, description, detail, hours, rate, amount, award_clause AS "awardClause"
         FROM property.payslip_line WHERE payslip_id=$1 ORDER BY category, sort_order`, [id]);
    for (const l of lines) l.amount = Number(l.amount);
    slip.gross = Number(slip.gross); slip.deductions = Number(slip.deductions); slip.superAmount = Number(slip.superAmount); slip.net = Number(slip.net);
    return { payslip: { ...slip, lines } };
  }

  /** The acting employee's own form submissions (leave, expenses, etc.). */
  async forms(council: string, user: string | null) {
    const id = await this.actingEmployeeId(council, user);
    if (!id) return { employeeId: null, forms: [] };
    const forms = await this.tenant.query<any>(council,
      `SELECT s.id, s.reference, s.status, s.data, s.created_at::text AS "createdAt",
              ft.name AS "formType"
         FROM property.hr_form_submission s
         LEFT JOIN property.hr_form_type ft ON ft.id = s.form_type_id
        WHERE s.employee_id=$1
        ORDER BY s.created_at DESC`, [id]);
    return { employeeId: id, forms };
  }

  /** The acting employee's performance reviews. */
  async reviews(council: string, user: string | null) {
    const id = await this.actingEmployeeId(council, user);
    if (!id) return { employeeId: null, reviews: [] };
    const reviews = await this.tenant.query<any>(council,
      `SELECT r.id, r.status, r.overall_rating AS "overallRating", r.self_comment AS "selfComment", r.manager_comment AS "managerComment",
              r.employee_signed_at::text AS "employeeSignedAt", r.manager_signed_at::text AS "managerSignedAt",
              c.name AS "cycleName", c.kind AS "cycleKind"
         FROM property.perf_review r
         LEFT JOIN property.perf_cycle c ON c.id = r.cycle_id
        WHERE r.employee_id=$1
        ORDER BY r.created_at DESC`, [id]);
    return { employeeId: id, reviews };
  }

  async payslipPortal(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT external_payroll, external_system, external_payslip_url FROM property.payroll_settings WHERE id=1`);
    return { external: !!s?.external_payroll, system: s?.external_payroll ? s.external_system : null, url: s?.external_payroll ? s.external_payslip_url || null : null };
  }
}
