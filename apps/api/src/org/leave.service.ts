import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * LEAVE: THE BALANCE, THE ABSENCE, AND THE MOVEMENTS BETWEEN THEM.
 *
 * Until migration 0290 there was no leave data model at all. Leave was a form
 * submission with a from date, a to date and NO QUANTITY, so nothing could be
 * totalled, no balance existed, and the employee-benefits provision that sits in
 * every council's financial statements could not be produced. The STP schema
 * even carried `ytd_paid_leave`, fed from payslip lines the payroll engine never
 * produced — so it reported zero and reconciled perfectly.
 *
 * ========================= HOURS, NOT DAYS ===================================
 *
 * Every quantity here is hours. A council pays leave against an award with a
 * 38-hour week and part-timers on every pattern there is, so "four days" is not
 * a quantity until you know whose days. Every award calculation in this product
 * is already in hours and leave joins it rather than introducing a second unit
 * that has to be converted at the edges.
 *
 * =================== THE BALANCE IS STORED, AND EXPLAINED ====================
 *
 * `leave_balance` holds the figure and `leave_accrual` holds every movement
 * that made it. Both, deliberately:
 *
 *   * Derived-only would mean a council's opening balances at cutover need a
 *     movement for every hour ever earned, which they do not have.
 *   * Stored-only would mean a payroll officer who disputes a balance is told a
 *     number and cannot be shown where it came from, which is the single most
 *     common argument in a payroll office.
 *
 * So every change goes through `move()`, which writes the movement and the
 * balance in one transaction. Nothing else writes `leave_balance`.
 * ===========================================================================*/
@Injectable()
export class LeaveService {
  constructor(private readonly tenant: TenantService) {}

  types(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, accrues, annual_hours AS "annualHours", is_liability AS "isLiability",
              allow_negative AS "allowNegative", paid, requires_certificate_after_days AS "certificateAfterDays",
              sort_order AS "sortOrder", is_active AS "isActive", eligible_employment_types AS "eligibleEmploymentTypes",
              min_service_months AS "minServiceMonths", council_defined AS "councilDefined"
         FROM property.leave_type WHERE is_active ORDER BY sort_order, name`);
  }

  /** WF-B12: a council's own leave type, with its accrual and who may take it. */
  async saveType(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toUpperCase(), name = String(dto.name || '').trim();
    if (!/^[A-Z][A-Z0-9_]{1,19}$/.test(code)) throw new BadRequestException('Give the leave type a short code of letters, for example WELLBEING.');
    if (!name) throw new BadRequestException('Give the leave type a name.');
    const annual = Number(dto.annualHours || 0);
    if (!(annual >= 0 && annual <= 400)) throw new BadRequestException('The yearly entitlement is a number of hours.');
    const types = Array.isArray(dto.eligibleEmploymentTypes) && dto.eligibleEmploymentTypes.length ? dto.eligibleEmploymentTypes : null;
    const ok = ['full_time', 'part_time', 'casual', 'fixed_term', 'trainee'];
    if (types && types.some((t: string) => !ok.includes(t))) throw new BadRequestException('Eligible employment types are full time, part time, casual, fixed term or trainee.');
    const months = Number(dto.minServiceMonths || 0);
    if (!(months >= 0 && months <= 600)) throw new BadRequestException('The minimum service is a number of months.');
    const cert = dto.certificateAfterDays != null && dto.certificateAfterDays !== '' ? Number(dto.certificateAfterDays) : null;
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT id, council_defined FROM property.leave_type WHERE code=$1`, [code])).rows[0];
      if (cur && !cur.council_defined) throw new BadRequestException(`${code} is one of the statutory leave types and is changed through the award rules, not here.`);
      const r = await c.query(
        `INSERT INTO property.leave_type (code, name, accrues, annual_hours, is_liability, allow_negative, paid, requires_certificate_after_days, sort_order, eligible_employment_types, min_service_months, council_defined, is_active)
         VALUES ($1,$2,$3,$4,$5,false,$6,$7,200,$8,$9,true,$10)
         ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, accrues=EXCLUDED.accrues, annual_hours=EXCLUDED.annual_hours, is_liability=EXCLUDED.is_liability, paid=EXCLUDED.paid,
           requires_certificate_after_days=EXCLUDED.requires_certificate_after_days, eligible_employment_types=EXCLUDED.eligible_employment_types, min_service_months=EXCLUDED.min_service_months, is_active=EXCLUDED.is_active
         RETURNING id`,
        [code, name, annual > 0 && dto.accrues !== false, annual, !!dto.isLiability, dto.paid !== false, cert, types, months, dto.isActive !== false]);
      return { id: r.rows[0].id, code };
    });
  }

  /** One employee's balances, with what each type is for. */
  balances(council: string, employeeId: string) {
    return this.tenant.query(council,
      `SELECT t.id AS "leaveTypeId", t.code, t.name, t.is_liability AS "isLiability", t.allow_negative AS "allowNegative",
              COALESCE(b.accrued_hours,0)::numeric AS "accruedHours",
              COALESCE(b.taken_hours,0)::numeric AS "takenHours",
              COALESCE(b.balance_hours,0)::numeric AS "balanceHours",
              b.as_at AS "asAt"
         FROM property.leave_type t
         LEFT JOIN property.leave_balance b ON b.leave_type_id = t.id AND b.employee_id = $1
        WHERE t.is_active ORDER BY t.sort_order, t.name`, [employeeId]);
  }

  /** The movements behind one balance, newest first — the answer to "why". */
  movements(council: string, employeeId: string, leaveTypeId?: string) {
    return this.tenant.query(council,
      `SELECT a.id, a.movement, a.hours::numeric, a.effective_date AS "effectiveDate", a.source, a.note,
              t.code AS "leaveTypeCode", t.name AS "leaveTypeName", a.created_at AS "createdAt"
         FROM property.leave_accrual a
         JOIN property.leave_type t ON t.id = a.leave_type_id
        WHERE a.employee_id = $1 AND ($2::uuid IS NULL OR a.leave_type_id = $2::uuid)
        ORDER BY a.effective_date DESC, a.created_at DESC
        LIMIT 500`, [employeeId, leaveTypeId || null]);
  }

  /* =========================================================================
   * THE ONE PLACE A BALANCE CHANGES.
   *
   * Writes the movement and the balance together. `taken` is negative to the
   * balance and positive to taken_hours, which is why the sign is decided here
   * rather than by each caller — a caller that got the sign wrong would produce
   * a balance that grows every time somebody has a holiday, and it would be
   * believed for months.
   * ======================================================================= */
  private async move(c: PoolClient, employeeId: string, leaveTypeId: string,
                     movement: string, hours: number, opts: { date?: string; source?: string; note?: string; requestId?: string; userId?: string | null } = {}) {
    const type = (await c.query(`SELECT code, allow_negative FROM property.leave_type WHERE id=$1`, [leaveTypeId])).rows[0];
    if (!type) throw new NotFoundException('That leave type is not on the register.');

    const takes = movement === 'taken' || movement === 'cashed_out' || movement === 'forfeited' || movement === 'paid_on_termination';
    const delta = takes ? -Math.abs(hours) : hours;

    await c.query(
      `INSERT INTO property.leave_balance (employee_id, leave_type_id, accrued_hours, taken_hours, balance_hours, as_at)
       VALUES ($1,$2,0,0,0,CURRENT_DATE)
       ON CONFLICT (employee_id, leave_type_id) DO NOTHING`, [employeeId, leaveTypeId]);

    const current = (await c.query(
      `SELECT balance_hours FROM property.leave_balance WHERE employee_id=$1 AND leave_type_id=$2 FOR UPDATE`,
      [employeeId, leaveTypeId])).rows[0];
    const after = Number(current.balance_hours) + delta;

    /* A TYPE THAT MAY NOT GO NEGATIVE, DOES NOT. Long service leave taken in
       advance is not a thing, and a balance that silently goes below zero is
       money the council will never get back if the person leaves. Annual leave
       is allowed to, because councils genuinely grant it in advance. */
    if (after < 0 && !type.allow_negative && takes) {
      throw new BadRequestException(
        `${Math.abs(delta)} hours of ${type.code === 'LSL' ? 'long service leave' : 'this leave'} would take the balance to ${after.toFixed(2)}, `
        + `and this type cannot go into advance. The balance is ${Number(current.balance_hours).toFixed(2)} hours.`);
    }

    await c.query(
      `INSERT INTO property.leave_accrual (employee_id, leave_type_id, movement, hours, effective_date, source, note, leave_request_id, created_by)
       VALUES ($1,$2,$3,$4::numeric,COALESCE($5::date, CURRENT_DATE),$6,$7,$8,$9)`,
      [employeeId, leaveTypeId, movement, delta, opts.date || null, opts.source || null, opts.note || null,
       opts.requestId || null, opts.userId || null]);

    /* EVERY $3 IS CAST. Postgres infers a parameter's type from the context it
       first appears in, and `CASE WHEN $3 > 0` against an integer literal makes
       it an integer — so an accrual of 12.6667 hours (a month of annual leave
       at 1.0 FTE) was rejected by the database as "invalid input syntax for
       type integer". Leave is fractional by nature; nothing in this table is
       ever a whole number. */
    await c.query(
      `UPDATE property.leave_balance
          SET accrued_hours = accrued_hours + CASE WHEN $3::numeric > 0 THEN $3::numeric ELSE 0 END,
              taken_hours   = taken_hours   + CASE WHEN $3::numeric < 0 THEN -$3::numeric ELSE 0 END,
              balance_hours = balance_hours + $3::numeric,
              as_at = CURRENT_DATE, updated_at = now()
        WHERE employee_id=$1 AND leave_type_id=$2`, [employeeId, leaveTypeId, delta]);

    return { balanceHours: after };
  }

  /** An opening balance, for a council loading what their old system held. */
  async setOpening(council: string, user: string | null, dto: any) {
    if (!dto?.employeeId || !dto?.leaveTypeId) throw new BadRequestException('An employee and a leave type are both needed.');
    const hours = Number(dto.hours);
    if (!Number.isFinite(hours)) throw new BadRequestException('Hours must be a number.');
    return this.tenant.withUser(council, user, async (c) => {
      const existing = (await c.query(
        `SELECT 1 FROM property.leave_accrual WHERE employee_id=$1 AND leave_type_id=$2 AND movement='opening'`,
        [dto.employeeId, dto.leaveTypeId])).rows[0];
      if (existing) {
        throw new BadRequestException(
          'An opening balance has already been recorded for this person and this leave type. '
          + 'Adjust it instead, so the correction is on the record rather than replacing the figure the council came across with.');
      }
      return this.move(c, dto.employeeId, dto.leaveTypeId, 'opening', hours,
        { date: dto.asAt, source: dto.source || 'Opening balance at cutover', note: dto.note, userId: user });
    });
  }

  /** A correction, which is a movement rather than an edit. */
  async adjust(council: string, user: string | null, dto: any) {
    const hours = Number(dto?.hours);
    if (!Number.isFinite(hours) || hours === 0) throw new BadRequestException('An adjustment needs a number of hours, positive or negative.');
    if (!dto?.note) throw new BadRequestException('An adjustment needs a reason — a balance that moved with no reason against it is the one nobody can defend.');
    return this.tenant.withUser(council, user, async (c) =>
      this.move(c, dto.employeeId, dto.leaveTypeId, 'adjustment', hours,
        { date: dto.effectiveDate, source: 'Manual adjustment', note: dto.note, userId: user }));
  }

  // ---- Requests ------------------------------------------------------------
  requests(council: string, opts: { employeeId?: string; status?: string } = {}) {
    return this.tenant.query(council,
      `SELECT r.id, r.reference, r.employee_id AS "employeeId", r.start_time AS "startTime", r.end_time AS "endTime",
              (SELECT count(*)::int FROM property.leave_request_evidence ev WHERE ev.leave_request_id=r.id) AS "evidenceCount",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName",
              t.code AS "leaveTypeCode", t.name AS "leaveTypeName", r.leave_type_id AS "leaveTypeId",
              r.start_date AS "startDate", r.end_date AS "endDate", r.hours::numeric, r.status, r.reason,
              r.approved_at AS "approvedAt", r.decline_reason AS "declineReason",
              u.name AS "orgUnitName"
         FROM property.leave_request r
         JOIN property.employee e ON e.id = r.employee_id
         JOIN property.leave_type t ON t.id = r.leave_type_id
         LEFT JOIN property.position p ON p.id = e.position_id
         LEFT JOIN property.org_unit u ON u.id = p.org_unit_id
        WHERE ($1::uuid IS NULL OR r.employee_id = $1::uuid)
          AND ($2::text IS NULL OR r.status = $2::text)
        ORDER BY r.start_date DESC LIMIT 500`, [opts.employeeId || null, opts.status || null]);
  }

  async saveRequest(council: string, user: string | null, dto: any) {
    if (!dto?.employeeId || !dto?.leaveTypeId) throw new BadRequestException('An employee and a leave type are both needed.');
    if (!dto.startDate || !dto.endDate) throw new BadRequestException('A leave request needs a start and an end date.');
    if (dto.endDate < dto.startDate) throw new BadRequestException('The leave ends before it starts.');
    const hours = Number(dto.hours);
    if (!Number.isFinite(hours) || hours <= 0) {
      throw new BadRequestException(
        'A leave request needs its length IN HOURS. A start and an end date are not a quantity: '
        + 'a part-timer\'s week and a full-timer\'s week are different numbers of hours over the same dates, '
        + 'and a balance cannot be reduced by a date range.');
    }
    /* WF-D1: part of a day carries its times, on one date, and its hours are
       the time between them less any break given. */
    const st = dto.startTime != null && dto.startTime !== '' ? Number(dto.startTime) : null, et = dto.endTime != null && dto.endTime !== '' ? Number(dto.endTime) : null;
    if ((st == null) !== (et == null)) throw new BadRequestException('Part of a day needs both a start and a finish time.');
    if (st != null) {
      if (dto.startDate !== dto.endDate) throw new BadRequestException('Start and finish times are for leave on a single day.');
      if (!(st >= 0 && et! <= 1440 && et! > st)) throw new BadRequestException('The leave must finish after it starts.');
      if (hours > (et! - st) / 60 + 0.001) throw new BadRequestException(`${hours} hours does not fit between the start and finish times.`);
    }
    return this.tenant.withUser(council, user, async (c) => {
      /* WF-B12: who a council's own leave type is for. */
      const elig = (await c.query(
        `SELECT t.name, t.eligible_employment_types AS types, t.min_service_months AS months, e.employment_type, COALESCE(e.lg_commencement_date, e.start_date) AS since
           FROM property.leave_type t, property.employee e WHERE t.id=$1 AND e.id=$2`, [dto.leaveTypeId, dto.employeeId])).rows[0];
      if (elig?.types?.length && !elig.types.includes(elig.employment_type)) throw new BadRequestException(`${elig.name} is for ${elig.types.map((x: string) => x.replace('_', ' ')).join(', ')} staff.`);
      if (elig?.months > 0 && (!elig.since || new Date(elig.since).getTime() > new Date(dto.startDate).getTime() - elig.months * 30.44 * 86400000))
        throw new BadRequestException(`${elig.name} needs ${elig.months} months of service.`);
      /* WF-B6: a flexi day is for staff on a flexi scheme, within the
         scheme's allowance for the settlement period. */
      const ftype = (await c.query(`SELECT code FROM property.leave_type WHERE id=$1`, [dto.leaveTypeId])).rows[0]?.code;
      if (ftype === 'FLEXI') {
        const fs = (await c.query(`SELECT s.settlement_weeks, s.anchor_date::text AS anchor, s.flexi_days_per_period AS n FROM property.flexi_scheme s JOIN property.employee e ON e.flexi_scheme_id=s.id WHERE e.id=$1`, [dto.employeeId])).rows[0];
        if (!fs) throw new BadRequestException('A flexi day is for staff on a flexi scheme.');
        const len = Number(fs.settlement_weeks) * 7, t0 = new Date(fs.anchor + 'T00:00:00Z').getTime();
        const k = Math.floor((new Date(dto.startDate + 'T00:00:00Z').getTime() - t0) / 86400000 / len);
        const ps = new Date(t0 + k * len * 86400000).toISOString().slice(0, 10), pe = new Date(t0 + ((k + 1) * len - 1) * 86400000).toISOString().slice(0, 10);
        const used = (await c.query(`SELECT count(*)::int AS n FROM property.leave_request lr JOIN property.leave_type t ON t.id=lr.leave_type_id
           WHERE lr.employee_id=$1 AND t.code='FLEXI' AND lr.status IN ('submitted','approved','taken') AND lr.start_date BETWEEN $2 AND $3 AND lr.id IS DISTINCT FROM $4::uuid`, [dto.employeeId, ps, pe, dto.id || null])).rows[0].n;
        if (used >= Number(fs.n)) throw new BadRequestException(`Only ${fs.n} flexi day${Number(fs.n) === 1 ? '' : 's'} may be taken in the period ${ps} to ${pe}.`);
      }
      if (dto.id) {
        const cur = (await c.query(`SELECT status FROM property.leave_request WHERE id=$1`, [dto.id])).rows[0];
        if (!cur) throw new NotFoundException('That leave request could not be found.');
        if (cur.status === 'approved' || cur.status === 'taken') {
          throw new BadRequestException('This leave has been approved and the balance has already moved. Cancel it to put the hours back, then raise it again.');
        }
        await c.query(
          `UPDATE property.leave_request SET leave_type_id=$2, start_date=$3, end_date=$4, hours=$5, reason=$6, start_time=$7, end_time=$8, updated_at=now()
            WHERE id=$1`, [dto.id, dto.leaveTypeId, dto.startDate, dto.endDate, hours, dto.reason || null, st, et]);
        return { id: dto.id };
      }
      const ref = (await c.query(`SELECT meta.next_ref('seq_leave_request','LV',6) AS ref`)).rows[0].ref;
      const r = await c.query(
        `INSERT INTO property.leave_request (reference, employee_id, leave_type_id, start_date, end_date, hours, status, reason, created_by, start_time, end_time)
         VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7,'submitted'),$8,$9,$10,$11) RETURNING id`,
        [ref, dto.employeeId, dto.leaveTypeId, dto.startDate, dto.endDate, hours, dto.status || null, dto.reason || null, user, st, et]);
      return { id: r.rows[0].id, reference: ref };
    });
  }

  /**
   * APPROVING IS WHAT MOVES THE BALANCE, and only once.
   *
   * Not submitting: a request somebody raised and nobody has decided has not
   * reduced anything, and a balance that drops on submission is a balance that
   * is wrong for every request awaiting a decision. Not on the date either: a
   * manager needs the balance to reflect approved leave the moment they approve
   * it, or two people get the same last week of December.
   */
  async decide(council: string, user: string | null, id: string, dto: any) {
    const approve = dto?.approve === true;
    if (!approve && !dto?.reason) throw new BadRequestException('Declining leave needs a reason — it is the only thing the person will be told.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(
        `SELECT id, employee_id, leave_type_id, hours, status, reference FROM property.leave_request WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new NotFoundException('That leave request could not be found.');
      if (r.status !== 'submitted') {
        throw new BadRequestException(`This request is already ${r.status}. It cannot be decided twice — if it was approved in error, cancel it, which puts the hours back.`);
      }
      /* NOBODY APPROVES THEIR OWN LEAVE (WP04.10). Declining your own is a
         cancellation and is left alone. */
      if (approve) {
        const me = (await c.query(`SELECT property.gov_actor_employee_id($1)::text AS id`, [user])).rows[0]?.id;
        if (me && me === String(r.employee_id)) {
          throw new ForbiddenException('This is your own leave, so somebody else has to approve it.');
        }
      }
      if (!approve) {
        await c.query(`UPDATE property.leave_request SET status='declined', decline_reason=$2, updated_at=now() WHERE id=$1`, [id, dto.reason]);
        return { id, status: 'declined' };
      }
      /* WF-D2: a type that requires a certificate after so many days is not
         approved without evidence on the request. */
      const cert = (await c.query(
        `SELECT t.name, t.requires_certificate_after_days AS n, lr.start_date::text AS sd, lr.end_date::text AS ed,
                (SELECT count(*)::int FROM property.leave_request_evidence ev WHERE ev.leave_request_id=lr.id) AS docs
           FROM property.leave_request lr JOIN property.leave_type t ON t.id=lr.leave_type_id WHERE lr.id=$1`, [id])).rows[0];
      if (cert?.n != null) {
        let days = 0;
        for (let d = new Date(cert.sd + 'T00:00:00Z'); d <= new Date(cert.ed + 'T00:00:00Z'); d = new Date(d.getTime() + 86400000)) if (d.getUTCDay() % 6 !== 0) days++;
        if (days > Number(cert.n) && !cert.docs) throw new BadRequestException(`${cert.name} of more than ${cert.n} day${Number(cert.n) === 1 ? '' : 's'} needs a medical certificate or other evidence attached before it is approved.`);
      }
      const after = await this.move(c, r.employee_id, r.leave_type_id, 'taken', Number(r.hours),
        { date: dto.effectiveDate, source: `Leave ${r.reference}`, requestId: id, userId: user });
      await c.query(
        `UPDATE property.leave_request SET status='approved', approved_at=now(),
                approved_by_employee_id=(SELECT id FROM property.employee WHERE app_user_id=$2 AND status<>'terminated' LIMIT 1),
                updated_at=now()
          WHERE id=$1`, [id, user]);
      return { id, status: 'approved', balanceHours: after.balanceHours };
    });
  }

  /** Cancelling approved leave puts the hours back, as its own movement. */
  async cancel(council: string, user: string | null, id: string, reason?: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(
        `SELECT id, employee_id, leave_type_id, hours, status, reference FROM property.leave_request WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new NotFoundException('That leave request could not be found.');
      if (r.status === 'cancelled') throw new BadRequestException('This leave is already cancelled.');
      if (r.status === 'approved' || r.status === 'taken') {
        /* THE HOURS GO BACK AS A MOVEMENT, not by deleting the one that took
           them. Both are on the record, so a balance that went down and came
           back up can be explained, and a cancellation nobody expected can be
           traced to who did it and when. */
        await this.move(c, r.employee_id, r.leave_type_id, 'adjustment', Number(r.hours),
          { source: `Leave ${r.reference} cancelled`, note: reason || 'Cancelled', requestId: id, userId: user });
      }
      await c.query(`UPDATE property.leave_request SET status='cancelled', updated_at=now() WHERE id=$1`, [id]);
      return { id, status: 'cancelled' };
    });
  }

  /**
   * THE PERIODIC ACCRUAL, run for everybody at once.
   *
   * Pro-rata on the position's FTE, because a half-time officer accrues half
   * the leave, and that is the single commonest thing a hand-built leave
   * spreadsheet gets wrong.
   *
   * IDEMPOTENT PER PERIOD. It records the period it ran for and refuses to run
   * the same one twice, because an accrual run twice is a council paying out
   * leave nobody earned, and it is invisible: every balance simply looks a
   * little generous.
   */
  async runAccrual(council: string, user: string | null, dto: any) {
    const period = String(dto?.period || '').trim();           // 'YYYY-MM'
    if (!/^\d{4}-\d{2}$/.test(period)) throw new BadRequestException('Give the period to accrue as YYYY-MM, e.g. 2026-10.');
    const asAt = `${period}-01`;
    return this.tenant.withUser(council, user, async (c) => {
      const already = (await c.query(
        `SELECT count(*)::int AS n FROM property.leave_accrual WHERE movement='accrual' AND source=$1`, [`Accrual ${period}`])).rows[0];
      if (Number(already.n) > 0) {
        throw new BadRequestException(`Leave has already been accrued for ${period} — ${already.n} movement(s) are on the record. Running it twice would give everybody leave they have not earned, and nothing on a balance would look wrong.`);
      }
      const staff = (await c.query(
        `SELECT e.id, COALESCE(p.fte, 1.0) AS fte
           FROM property.employee e
           LEFT JOIN property.position p ON p.id = e.position_id
          WHERE e.status NOT IN ('terminated')`)).rows;
      const types = (await c.query(
        `SELECT id, code, annual_hours FROM property.leave_type WHERE is_active AND accrues AND annual_hours > 0`)).rows;

      let movements = 0;
      for (const e of staff) {
        for (const t of types) {
          const hours = Math.round((Number(t.annual_hours) / 12) * Number(e.fte) * 10000) / 10000;
          if (hours <= 0) continue;
          await this.move(c, e.id, t.id, 'accrual', hours,
            { date: asAt, source: `Accrual ${period}`, note: `${t.code} at ${Number(e.fte)} FTE`, userId: user });
          movements++;
        }
      }
      return {
        period, employees: staff.length, types: types.length, movements,
        detail: `${movements} accrual movement(s) across ${staff.length} employee(s), pro-rata on each position's FTE. `
          + `Running ${period} again is refused.`,
      };
    });
  }

  /* ---- WF-D6: the balance projected to the leave date ------------------------------ */
  /** The balance now, plus the monthly accruals still to run before the date,
   *  and what it would be if the requests still waiting were approved. Approved
   *  leave has already come off the balance, so it is not taken off again. */
  async projection(council: string, employeeId: string, leaveTypeId: string, date: string) {
    if (!employeeId || !leaveTypeId) throw new BadRequestException('Choose the person and the leave type.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new BadRequestException('Give the date of the leave.');
    const [t] = await this.tenant.query<any>(council, `SELECT code, name, accrues, annual_hours FROM property.leave_type WHERE id=$1`, [leaveTypeId]);
    if (!t) throw new NotFoundException('That leave type is not on the register.');
    const [e] = await this.tenant.query<any>(council, `SELECT COALESCE(p.fte,1.0) AS fte FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id WHERE e.id=$1`, [employeeId]);
    if (!e) throw new NotFoundException('That employee is not on the register.');
    const [b] = await this.tenant.query<any>(council, `SELECT balance_hours FROM property.leave_balance WHERE employee_id=$1 AND leave_type_id=$2`, [employeeId, leaveTypeId]);
    const balance = Number(b?.balance_hours || 0);
    const perMonth = t.accrues && Number(t.annual_hours) > 0 ? Math.round((Number(t.annual_hours) / 12) * Number(e.fte) * 10000) / 10000 : 0;
    const done = new Set((await this.tenant.query<any>(council, `SELECT DISTINCT source FROM property.leave_accrual WHERE movement='accrual' AND source LIKE 'Accrual %'`)).map((r) => String(r.source).slice(8)));
    const today = new Date().toISOString().slice(0, 10);
    const months: string[] = [];
    let y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
    for (let i = 0; i < 120; i++) {
      const period = `${y}-${String(m).padStart(2, '0')}`;
      const first = `${period}-01`;
      if (first > date) break;
      if (!done.has(period) && first >= today.slice(0, 8) + '01') months.push(period);
      m++; if (m > 12) { m = 1; y++; }
    }
    const future = perMonth * months.length;
    const [pend] = await this.tenant.query<any>(council, `SELECT COALESCE(sum(hours),0) AS h FROM property.leave_request WHERE employee_id=$1 AND leave_type_id=$2 AND status='submitted'`, [employeeId, leaveTypeId]);
    const r = (v: number) => Math.round(v * 100) / 100;
    return { leaveType: t.name, date, balanceNow: r(balance), accrualPerMonth: r(perMonth), accrualsToCome: months, projected: r(balance + future), pendingHours: r(Number(pend.h)), projectedIfPendingApproved: r(balance + future - Number(pend.h)) };
  }

  /* =========================================================================
   * WP08.11: LONG SERVICE LEAVE, CALCULATED FROM SERVICE (migration 0406)
   * ======================================================================= */
  async lslScheme(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT name, qualifying_years AS "qualifyingYears", entitlement_weeks AS "entitlementWeeks", pro_rata_after_years AS "proRataAfterYears",
              excluded_reasons AS "excludedReasons", default_weekly_hours AS "defaultWeeklyHours" FROM property.lsl_scheme WHERE id=1`);
    return s ? { ...s, qualifyingYears: Number(s.qualifyingYears), entitlementWeeks: Number(s.entitlementWeeks), proRataAfterYears: s.proRataAfterYears == null ? null : Number(s.proRataAfterYears), defaultWeeklyHours: Number(s.defaultWeeklyHours) }
      : { name: 'WA local government', qualifyingYears: 10, entitlementWeeks: 13, proRataAfterYears: 7, excludedReasons: ['misconduct'], defaultWeeklyHours: 38 };
  }
  async saveLslScheme(council: string, user: string | null, dto: any) {
    const n = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
    const q = n(dto.qualifyingYears), w = n(dto.entitlementWeeks), p = dto.proRataAfterYears === null ? null : n(dto.proRataAfterYears), h = n(dto.defaultWeeklyHours);
    if ((q !== null && !(q > 0)) || (w !== null && !(w > 0)) || (h !== null && !(h > 0))) throw new BadRequestException('The qualifying years, the weeks and the weekly hours are all more than nothing.');
    if (p !== null && dto.proRataAfterYears !== undefined && !(p >= 0)) throw new BadRequestException('The pro rata period is a number of years, or left empty for none.');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`INSERT INTO property.lsl_scheme (id) VALUES (1) ON CONFLICT DO NOTHING`);
      await c.query(
        `UPDATE property.lsl_scheme SET name=COALESCE($1,name), qualifying_years=COALESCE($2,qualifying_years), entitlement_weeks=COALESCE($3,entitlement_weeks),
                pro_rata_after_years=CASE WHEN $4::boolean THEN $5::numeric ELSE pro_rata_after_years END,
                excluded_reasons=COALESCE($6::text[], excluded_reasons), default_weekly_hours=COALESCE($7,default_weekly_hours), updated_at=now() WHERE id=1`,
        [dto.name || null, q, w, dto.proRataAfterYears !== undefined, p, Array.isArray(dto.excludedReasons) ? dto.excludedReasons.map(String) : null, h]);
      return this.lslScheme(council);
    });
  }
  private async lslType(c: { query: any }) {
    const t = (await c.query(`SELECT id FROM property.leave_type WHERE code='LSL' LIMIT 1`)).rows[0];
    if (!t) throw new BadRequestException('There is no long service leave type (code LSL) on the leave types register.');
    return t.id as string;
  }
  /** Service, entitlement and liability for one employee as at a date. */
  async lslPosition(council: string, employeeId: string, asAt?: string, reason?: string) {
    const date = asAt && /^\d{4}-\d{2}-\d{2}$/.test(asAt) ? asAt : new Date().toISOString().slice(0, 10);
    const sch = await this.lslScheme(council);
    const [e] = await this.tenant.query<any>(council,
      `SELECT e.id, e.employee_number AS "employeeNumber", NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS name, e.start_date AS "startDate", e.termination_date AS "terminationDate",
              e.lsl_prior_service_years AS "priorYears", e.lsl_prior_employer AS "priorEmployer", e.ordinary_weekly_hours AS "weeklyHours", COALESCE(p.fte, 1.0) AS fte
         FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id WHERE e.id=$1`, [employeeId]);
    if (!e) throw new NotFoundException('That employee is not on the register.');
    if (!e.startDate) throw new BadRequestException(`${e.name || e.employeeNumber} has no start date, so their service cannot be counted.`);
    const start = String(e.startDate instanceof Date ? e.startDate.toISOString() : e.startDate).slice(0, 10);
    const ownYears = Math.max(0, (new Date(date + 'T00:00:00Z').getTime() - new Date(start + 'T00:00:00Z').getTime()) / (365.25 * 86400000));
    const years = Math.round((ownYears + Number(e.priorYears || 0)) * 10000) / 10000;
    const weekly = Number(e.weeklyHours) > 0 ? Number(e.weeklyHours) : sch.defaultWeeklyHours * Number(e.fte);
    const rate = sch.entitlementWeeks / sch.qualifyingYears;               // weeks per year of service
    const accruedWeeks = Math.round(years * rate * 10000) / 10000;
    const vested = years >= sch.qualifyingYears;
    const excluded = !!reason && (sch.excludedReasons || []).includes(reason);
    const proRata = !vested && sch.proRataAfterYears != null && years >= sch.proRataAfterYears && !excluded;
    const lslTypeId = await this.lslType({ query: (q: string, p?: any[]) => this.tenant.query(council, q, p).then((rows) => ({ rows })) });
    const [bal] = await this.tenant.query<any>(council, `SELECT balance_hours FROM property.leave_balance WHERE employee_id=$1 AND leave_type_id=$2`, [employeeId, lslTypeId]);
    const [taken] = await this.tenant.query<any>(council, `SELECT COALESCE(-sum(hours) FILTER (WHERE movement IN ('taken','cashed_out','paid_on_termination')),0) AS t, COALESCE(sum(hours) FILTER (WHERE movement IN ('opening','accrual','adjustment')),0) AS a FROM property.leave_accrual WHERE employee_id=$1 AND leave_type_id=$2`, [employeeId, lslTypeId]);
    const r2h = (v: number) => Math.round(v * 100) / 100;
    return {
      employeeId, employeeNumber: e.employeeNumber, name: e.name, asAt: date, startDate: start, priorServiceYears: Number(e.priorYears || 0), priorEmployer: e.priorEmployer,
      serviceYears: Math.round(years * 100) / 100, weeklyHours: weekly, scheme: sch,
      accruedWeeks: Math.round(accruedWeeks * 100) / 100, accruedHours: r2h(accruedWeeks * weekly), vested,
      entitledHours: vested ? r2h(accruedWeeks * weekly) : 0, recognisedHours: r2h(Number(taken?.a || 0)), takenHours: r2h(Number(taken?.t || 0)), balanceHours: r2h(Number(bal?.balance_hours || 0)),
      payableOnTermination: vested || proRata ? r2h(Math.max(0, accruedWeeks * weekly - Number(taken?.t || 0))) : 0,
      proRataOnTermination: proRata, excludedReason: excluded ? reason : null,
    };
  }
  /** Bring each vested employee's long service leave balance up to what their
   *  service entitles them to, as an accrual movement for the difference. */
  async lslRecognise(council: string, user: string | null, dto: any = {}) {
    const asAt = dto.asAt && /^\d{4}-\d{2}-\d{2}$/.test(dto.asAt) ? dto.asAt : new Date().toISOString().slice(0, 10);
    const staff = await this.tenant.query<any>(council, `SELECT id FROM property.employee WHERE status NOT IN ('terminated') AND start_date IS NOT NULL`);
    let moved = 0, hours = 0;
    for (const s of staff) {
      const p = await this.lslPosition(council, s.id, asAt);
      if (!p.vested) continue;
      const delta = Math.round((p.entitledHours - p.recognisedHours) * 100) / 100;
      if (delta <= 0.004) continue;
      await this.tenant.withUser(council, user, async (c) => {
        const t = await this.lslType(c);
        await this.move(c, s.id, t, 'accrual', delta, { date: asAt, source: `LSL ${asAt}`, note: `${p.serviceYears} years of service under the ${p.scheme.name} scheme`, userId: user });
      });
      moved++; hours += delta;
    }
    return { asAt, employees: moved, hours: Math.round(hours * 100) / 100 };
  }
  /** The long service leave liability for every employee, vested or not. */
  async lslLiability(council: string, asAt?: string) {
    const staff = await this.tenant.query<any>(council, `SELECT id FROM property.employee WHERE status NOT IN ('terminated') AND start_date IS NOT NULL ORDER BY employee_number`);
    const rows: any[] = [];
    for (const s of staff) {
      const p = await this.lslPosition(council, s.id, asAt);
      rows.push({ employeeId: p.employeeId, employeeNumber: p.employeeNumber, name: p.name, serviceYears: p.serviceYears, vested: p.vested, accruedHours: p.accruedHours, takenHours: p.takenHours, liabilityHours: Math.round(Math.max(0, p.accruedHours - p.takenHours) * 100) / 100 });
    }
    const t = (k: string, f?: (r: any) => boolean) => Math.round(rows.filter(f || (() => true)).reduce((a, r) => a + r[k], 0) * 100) / 100;
    return { asAt: asAt || new Date().toISOString().slice(0, 10), rows, totals: { liabilityHours: t('liabilityHours'), vestedHours: t('liabilityHours', (r) => r.vested), unvestedHours: t('liabilityHours', (r) => !r.vested) } };
  }
  /** Recognised service from another council: years, and where. */
  async setLslPriorService(council: string, user: string | null, employeeId: string, dto: any) {
    const y = Number(dto.priorServiceYears);
    if (!(y >= 0) || y > 60) throw new BadRequestException('Recognised prior service is a number of years.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.employee SET lsl_prior_service_years=$2, lsl_prior_employer=$3, updated_at=now() WHERE id=$1 RETURNING id`, [employeeId, y, String(dto.priorEmployer || '').trim() || null]);
      if (!r.rows[0]) throw new NotFoundException('That employee is not on the register.');
      return { employeeId, priorServiceYears: y };
    });
  }
  /** On termination: pay out what is owed, full or pro rata, or nothing where
   *  the reason is excluded or the service is too short. */
  async lslTermination(council: string, user: string | null, employeeId: string, dto: any) {
    const reason = String(dto.reason || '').trim();
    if (!reason) throw new BadRequestException('Give the reason the employment ended: whether long service leave is owed depends on it.');
    const date = dto.date && /^\d{4}-\d{2}-\d{2}$/.test(dto.date) ? dto.date : new Date().toISOString().slice(0, 10);
    const p = await this.lslPosition(council, employeeId, date, reason);
    const already = await this.tenant.query<any>(council, `SELECT 1 FROM property.leave_accrual a JOIN property.leave_type t ON t.id=a.leave_type_id WHERE a.employee_id=$1 AND t.code='LSL' AND a.movement='paid_on_termination'`, [employeeId]);
    if (already.length) throw new BadRequestException('Long service leave has already been paid out on termination for this employee.');
    if (p.payableOnTermination <= 0) {
      return { ...p, paidHours: 0, why: p.excludedReason ? `Nothing is owed: the scheme excludes a termination for ${p.excludedReason}.` : `Nothing is owed: ${p.serviceYears} years of service is short of the ${p.scheme.proRataAfterYears ?? p.scheme.qualifyingYears} years the scheme needs.` };
    }
    await this.tenant.withUser(council, user, async (c) => {
      const t = await this.lslType(c);
      const top = Math.round((p.payableOnTermination - p.balanceHours) * 100) / 100;
      if (top > 0.004) await this.move(c, employeeId, t, 'accrual', top, { date, source: 'LSL on termination', note: p.proRataOnTermination ? `Pro rata, ${p.serviceYears} years of service` : `${p.serviceYears} years of service`, userId: user });
      await this.move(c, employeeId, t, 'paid_on_termination', p.payableOnTermination, { date, source: 'LSL paid on termination', note: reason, userId: user });
    });
    return { ...p, paidHours: p.payableOnTermination, why: p.proRataOnTermination ? 'Paid pro rata on termination.' : 'Paid in full on termination.' };
  }

  /* ---- WF-D3: amending approved leave ------------------------------------------------ */
  /** Changing leave already approved puts its hours back as a movement, keeps
   *  what it was and why it changed, and sends it for approval again. */
  async amend(council: string, user: string | null, id: string, dto: any) {
    const reason = String(dto.reason || '').trim();
    if (!reason) throw new BadRequestException('Say why the leave is changing.');
    const hours = Number(dto.hours);
    if (!dto.startDate || !dto.endDate || dto.endDate < dto.startDate || !(hours > 0)) throw new BadRequestException('Give the new dates and hours.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT * FROM property.leave_request WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new NotFoundException('That leave request could not be found.');
      if (!['approved', 'taken', 'submitted'].includes(r.status)) throw new BadRequestException(`Leave that is ${r.status} cannot be amended.`);
      const before = { startDate: String(r.start_date instanceof Date ? r.start_date.toISOString().slice(0, 10) : r.start_date).slice(0, 10), endDate: String(r.end_date instanceof Date ? r.end_date.toISOString().slice(0, 10) : r.end_date).slice(0, 10), hours: Number(r.hours), status: r.status };
      if (r.status !== 'submitted') {
        await this.move(c, r.employee_id, r.leave_type_id, 'adjustment', Number(r.hours), { source: `Leave ${r.reference} amended`, note: reason, requestId: id, userId: user });
      }
      await c.query(`UPDATE property.leave_request SET start_date=$2, end_date=$3, hours=$4, start_time=NULL, end_time=NULL, status='submitted', approved_at=NULL, approved_by_employee_id=NULL, updated_at=now() WHERE id=$1`, [id, dto.startDate, dto.endDate, hours]);
      const after = { startDate: dto.startDate, endDate: dto.endDate, hours, status: 'submitted' };
      await c.query(`INSERT INTO property.leave_request_amendment (leave_request_id, before, after, reason, amended_by) VALUES ($1,$2,$3,$4,$5)`, [id, JSON.stringify(before), JSON.stringify(after), reason, user]);
      return { id, status: 'submitted', hoursReturned: r.status !== 'submitted' ? Number(r.hours) : 0 };
    });
  }
  amendments(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT a.before, a.after, a.reason, u.display_name AS "amendedBy", a.amended_at AS "amendedAt" FROM property.leave_request_amendment a LEFT JOIN platform.app_user u ON u.id=a.amended_by WHERE a.leave_request_id=$1 ORDER BY a.amended_at`, [id]);
  }

  /* ---- WF-D4: the team leave calendar ------------------------------------------------ */
  /** Planned and approved absences for everyone in a part of the organisation
   *  (and the parts under it), day by day across the span. */
  async calendar(council: string, q: any) {
    const D = /^\d{4}-\d{2}-\d{2}$/;
    if (!D.test(q.from || '') || !D.test(q.to || '') || q.to < q.from) throw new BadRequestException('Give the span, from and to.');
    const rows = await this.tenant.query<any>(council,
      `WITH RECURSIVE units AS (SELECT id FROM property.org_unit WHERE ($1::uuid IS NULL AND parent_id IS NULL) OR id=$1::uuid
                                 UNION SELECT u.id FROM property.org_unit u JOIN units ON u.parent_id=units.id)
       SELECT e.id AS "employeeId", e.employee_number AS "employeeNumber", NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS name, ou.name AS unit,
              lr.id, lr.reference, t.name AS "leaveType", lr.start_date::text AS "startDate", lr.end_date::text AS "endDate", lr.hours, lr.status, lr.start_time AS "startTime", lr.end_time AS "endTime"
         FROM property.leave_request lr JOIN property.employee e ON e.id=lr.employee_id JOIN property.leave_type t ON t.id=lr.leave_type_id
         LEFT JOIN property.position p ON p.id=e.position_id LEFT JOIN property.org_unit ou ON ou.id=p.org_unit_id
        WHERE lr.status IN ('submitted','approved','taken') AND lr.start_date <= $3 AND lr.end_date >= $2
          AND ($1::uuid IS NULL OR p.org_unit_id IN (SELECT id FROM units))
        ORDER BY ou.name, e.last_name, lr.start_date`, [q.orgUnitId || null, q.from, q.to]);
    const days: Record<string, number> = {};
    for (const r of rows) for (let d = r.startDate < q.from ? q.from : r.startDate; d <= (r.endDate > q.to ? q.to : r.endDate); d = new Date(new Date(d + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10)) days[d] = (days[d] || 0) + 1;
    const people = new Map<string, any>();
    for (const r of rows) { const p = people.get(r.employeeId) || { employeeId: r.employeeId, employeeNumber: r.employeeNumber, name: r.name, unit: r.unit, leave: [] as any[] }; p.leave.push({ id: r.id, reference: r.reference, leaveType: r.leaveType, startDate: r.startDate, endDate: r.endDate, hours: Number(r.hours), status: r.status, startTime: r.startTime, endTime: r.endTime }); people.set(r.employeeId, p); }
    return { from: q.from, to: q.to, people: [...people.values()], awayByDay: days };
  }

  /* ---- WF-D2: evidence ---------------------------------------------------------------- */
  async linkEvidence(council: string, user: string | null, id: string, documentId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`INSERT INTO property.leave_request_evidence (leave_request_id, hr_document_id, added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, documentId, user]);
      return { id, documentId };
    });
  }
  evidence(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT d.id, d.filename, d.content_type AS "contentType", d.byte_size AS "byteSize", ev.added_at AS "addedAt", ('/api/org/documents/' || d.id) AS url
         FROM property.leave_request_evidence ev JOIN property.hr_document d ON d.id=ev.hr_document_id WHERE ev.leave_request_id=$1 ORDER BY ev.added_at`, [id]);
  }
  async requestOwner(council: string, id: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT employee_id FROM property.leave_request WHERE id=$1`, [id]);
    if (!r) throw new NotFoundException('That leave request could not be found.');
    return r.employee_id as string;
  }
}
