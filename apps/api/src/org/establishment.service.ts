import { Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * THE ESTABLISHMENT, AND THE LEAVE, ROLLED UP THE ORGANISATION STRUCTURE.
 *
 * ========================= WHAT ESTABLISHMENT IS =============================
 *
 * The count of positions a council has FUNDED, against how many are filled. It
 * is the number a general manager reports to council, the number a finance
 * director budgets from, and the first question in any organisational review:
 * how many people are we allowed to have, how many have we got, and what is the
 * difference costing or saving us.
 *
 * The product could not answer any of it. There was no funded flag at all, so
 * every active position counted; the org chart counted ROWS, so a 0.5 FTE seat
 * and a full-time one were both "1"; and the per-directorate figures recursed
 * one level, so a position in a section under a branch was in the total and in
 * nobody's directorate.
 *
 * ================== WHY VACANT AND UNFUNDED ARE TWO COLUMNS ==================
 *
 * They answer different questions and a council acts on them differently. A
 * FUNDED VACANCY is a seat to recruit to and a cost that will land. An UNFUNDED
 * VACANCY is a seat held open against a saving — real, on the structure, and
 * deliberately not being filled. Reporting them as one number ("11 vacancies")
 * tells a council to recruit to four posts it has already decided not to, and
 * tells its finance director to expect a cost that is not coming.
 *
 * ===================== WHY EVERY FIGURE IS FTE AND A COUNT ===================
 *
 * Both, always, side by side, because they are used for different things and
 * neither substitutes. HEADS are what a manager rosters, what a WHS officer
 * counts and what a payroll officer pays. FTE is what the budget is built from.
 * A branch of twelve part-timers is twelve people and maybe seven FTE, and a
 * report that shows one of those numbers is wrong for whoever wanted the other.
 *
 * =========================== THE ROLL-UP ====================================
 *
 * property.org_unit_descendants (migration 0290) walks the tree to any depth, in
 * the database, once. Every figure on this screen is "this unit and everything
 * under it", which is what a director means when they ask about their
 * directorate — and it is the same walk the leave report uses, so the two
 * cannot disagree about who is in which part of the organisation.
 * ===========================================================================*/
@Injectable()
export class EstablishmentService {
  constructor(private readonly tenant: TenantService) {}

  /**
   * The establishment, unit by unit, rolled up.
   *
   * `asAt` matters: a position funded out of a one-year grant is establishment
   * this year and not next, and a council planning next year's budget asks this
   * question about a future date.
   */
  async establishment(council: string, opts: { asAt?: string; structureId?: string } = {}) {
    const asAt = opts.asAt || new Date().toISOString().slice(0, 10);

    const rows = await this.tenant.query<any>(council,
      `WITH unit AS (
         SELECT u.id, u.code, u.name, u.kind, u.parent_id, u.cost_centre, u.sort_order
           FROM property.org_unit u
          WHERE u.is_active
            AND ($2::uuid IS NULL OR u.structure_id = $2::uuid)
       ), pos AS (
         SELECT p.id, p.org_unit_id, p.title, p.position_number,
                COALESCE(p.fte, 1.0) AS fte,
                property.position_funded_fte(p.id, $1::date) AS funded_fte,
                (e.id IS NOT NULL) AS filled
           FROM property.position p
           LEFT JOIN property.employee e ON e.position_id = p.id AND e.status <> 'terminated'
          WHERE p.is_active
       )
       SELECT u.id, u.code, u.name, u.kind, u.parent_id AS "parentId", u.cost_centre AS "costCentre", u.sort_order AS "sortOrder",
              /* EVERY FIGURE IS THIS UNIT AND EVERYTHING UNDER IT. The walk is
                 property.org_unit_descendants, the same one the leave report
                 uses, so the two cannot disagree about who is in which part of
                 the organisation. */
              (SELECT count(*)::int FROM pos p WHERE p.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "positions",
              (SELECT count(*)::int FROM pos p WHERE p.filled AND p.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "filled",
              (SELECT COALESCE(sum(p.fte),0)::numeric FROM pos p WHERE p.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "fte",
              (SELECT COALESCE(sum(p.fte),0)::numeric FROM pos p WHERE p.filled AND p.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "filledFte",
              (SELECT COALESCE(sum(p.funded_fte),0)::numeric FROM pos p WHERE p.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "fundedFte",
              (SELECT count(*)::int FROM pos p WHERE NOT p.filled AND p.funded_fte > 0 AND p.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "fundedVacancies",
              (SELECT count(*)::int FROM pos p WHERE NOT p.filled AND p.funded_fte = 0 AND p.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "unfundedVacancies"
         FROM unit u
        ORDER BY u.sort_order, u.name`, [asAt, opts.structureId || null]);

    for (const r of rows) {
      r.fte = Number(r.fte); r.filledFte = Number(r.filledFte); r.fundedFte = Number(r.fundedFte);
      r.vacantFte = Math.round((r.fte - r.filledFte) * 100) / 100;
      /* THE NUMBER A FINANCE DIRECTOR IS ACTUALLY AFTER: funded establishment
         that is not being used. Positive means the budget is carrying seats
         nobody is in; negative means more people than funding, which is a
         different and more urgent conversation. */
      r.fundedButEmptyFte = Math.round((r.fundedFte - r.filledFte) * 100) / 100;
    }

    const [tot] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS positions,
              count(*) FILTER (WHERE e.id IS NOT NULL)::int AS filled,
              COALESCE(sum(COALESCE(p.fte,1.0)),0)::numeric AS fte,
              COALESCE(sum(COALESCE(p.fte,1.0)) FILTER (WHERE e.id IS NOT NULL),0)::numeric AS "filledFte",
              COALESCE(sum(property.position_funded_fte(p.id, $1::date)),0)::numeric AS "fundedFte",
              count(*) FILTER (WHERE e.id IS NULL AND property.position_funded_fte(p.id, $1::date) > 0)::int AS "fundedVacancies",
              count(*) FILTER (WHERE e.id IS NULL AND property.position_funded_fte(p.id, $1::date) = 0)::int AS "unfundedVacancies",
              count(*) FILTER (WHERE p.org_unit_id IS NULL)::int AS "unplaced"
         FROM property.position p
         LEFT JOIN property.employee e ON e.position_id = p.id AND e.status <> 'terminated'
        WHERE p.is_active`, [asAt]);

    const total = {
      positions: Number(tot?.positions || 0),
      filled: Number(tot?.filled || 0),
      fte: Number(tot?.fte || 0),
      filledFte: Number(tot?.filledFte || 0),
      fundedFte: Number(tot?.fundedFte || 0),
      fundedVacancies: Number(tot?.fundedVacancies || 0),
      unfundedVacancies: Number(tot?.unfundedVacancies || 0),
      unplaced: Number(tot?.unplaced || 0),
      vacantFte: 0, fundedButEmptyFte: 0,
    };
    total.vacantFte = Math.round((total.fte - total.filledFte) * 100) / 100;
    total.fundedButEmptyFte = Math.round((total.fundedFte - total.filledFte) * 100) / 100;

    /* A POSITION IN NO UNIT IS IN THE TOTAL AND IN NO ROW OF THE TABLE, and
       that is a real thing a council's data does rather than a fault to hide.
       It is named, with its own number, so a reader who adds the column up and
       gets a different answer knows why instead of mistrusting the report. */
    return {
      asAt,
      total,
      units: rows,
      note: total.unplaced
        ? `${total.unplaced} active position${total.unplaced === 1 ? ' is' : 's are'} not attached to any part of the structure, so ${total.unplaced === 1 ? 'it is' : 'they are'} in the totals above and in none of the rows below. Place ${total.unplaced === 1 ? 'it' : 'them'} on the Positions screen and the two will agree.`
        : null,
    };
  }

  /**
   * LEAVE, ROLLED UP THE SAME TREE.
   *
   * The report a council asks for by name, and the reason the leave tables
   * exist. Three things, per part of the organisation:
   *
   *   WHAT IS OWED — the balance of the leave types that are paid out on
   *     termination, in hours and in dollars. This is the employee-benefits
   *     provision in the financial statements, and it is an audited number.
   *   WHAT IS BUILDING UP — balances above a threshold. Excessive annual leave
   *     is both a cost that grows with every pay rise and a WHS matter, and it
   *     is managed per team by a manager who has to be able to see it.
   *   WHAT WAS TAKEN — hours taken in the period, which is what tells a manager
   *     whether their team is actually having its leave.
   *
   * DOLLARS ARE AT TODAY'S RATE, not the rate the hours were earned at. That is
   * the right answer for a provision — the council will pay the balance out at
   * whatever the rate is then — and it is why the figure moves when an award
   * increase lands, which surprises people and should.
   */
  async leaveAnalysis(council: string, opts: { from?: string; to?: string; excessiveHours?: number; structureId?: string } = {}) {
    const to = opts.to || new Date().toISOString().slice(0, 10);
    const from = opts.from || `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`;
    /* 304 hours is eight weeks on a 38-hour week, which is the point the Local
       Government (State) Award and most councils' own policies call excessive
       annual leave. A council that uses a different figure passes it. */
    const excessive = Number(opts.excessiveHours ?? 304);

    const units = await this.tenant.query<any>(council,
      `WITH unit AS (
         SELECT u.id, u.code, u.name, u.kind, u.parent_id, u.sort_order
           FROM property.org_unit u
          WHERE u.is_active AND ($4::uuid IS NULL OR u.structure_id = $4::uuid)
       ), emp AS (
         SELECT e.id, p.org_unit_id, COALESCE(r.hourly_rate, 0) AS hourly_rate
           FROM property.employee e
           JOIN property.position p ON p.id = e.position_id
           LEFT JOIN property.pay_rate r ON r.award = p.award AND r.grade = p.grade AND r.step = p.step
          WHERE e.status <> 'terminated'
       )
       SELECT u.id, u.code, u.name, u.kind, u.parent_id AS "parentId", u.sort_order AS "sortOrder",
              (SELECT count(*)::int FROM emp WHERE emp.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "employees",
              /* OWED: the liability types only, and only positive balances —
                 leave taken in advance is not an asset. */
              (SELECT COALESCE(sum(b.balance_hours),0)::numeric
                 FROM property.leave_balance b
                 JOIN property.leave_type t ON t.id=b.leave_type_id AND t.is_liability
                 JOIN emp ON emp.id = b.employee_id
                WHERE b.balance_hours > 0 AND emp.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "owedHours",
              (SELECT COALESCE(sum(b.balance_hours * emp.hourly_rate),0)::numeric
                 FROM property.leave_balance b
                 JOIN property.leave_type t ON t.id=b.leave_type_id AND t.is_liability
                 JOIN emp ON emp.id = b.employee_id
                WHERE b.balance_hours > 0 AND emp.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "owedDollars",
              (SELECT count(DISTINCT b.employee_id)::int
                 FROM property.leave_balance b
                 JOIN property.leave_type t ON t.id=b.leave_type_id AND t.code='ANNUAL'
                 JOIN emp ON emp.id = b.employee_id
                WHERE b.balance_hours > $3::numeric AND emp.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "excessiveCount",
              (SELECT COALESCE(sum(lr.hours),0)::numeric
                 FROM property.leave_request lr
                 JOIN emp ON emp.id = lr.employee_id
                WHERE lr.status IN ('approved','taken') AND lr.start_date >= $1::date AND lr.start_date <= $2::date
                  AND emp.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "takenHours",
              (SELECT count(*)::int
                 FROM property.leave_request lr
                 JOIN emp ON emp.id = lr.employee_id
                WHERE lr.status = 'submitted'
                  AND emp.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "awaitingApproval",
              /* WF-D7: PLANNED, approved or asked for, that has not started yet. */
              (SELECT COALESCE(sum(lr.hours),0)::numeric
                 FROM property.leave_request lr
                 JOIN emp ON emp.id = lr.employee_id
                WHERE lr.status IN ('approved','submitted') AND lr.start_date > current_date
                  AND emp.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)) AS "plannedHours"
         FROM unit u
        ORDER BY u.sort_order, u.name`, [from, to, excessive, opts.structureId || null]);

    for (const u of units) {
      u.owedHours = Math.round(Number(u.owedHours) * 100) / 100;
      u.owedDollars = Math.round(Number(u.owedDollars) * 100) / 100;
      u.takenHours = Math.round(Number(u.takenHours) * 100) / 100;
      u.owedPerEmployee = u.employees ? Math.round((u.owedHours / u.employees) * 10) / 10 : 0;
      u.plannedHours = Math.round(Number(u.plannedHours) * 100) / 100;
    }
    /* WF-D7: the planned leave by team, month by month for the next twelve
       months, by the month each request starts in. */
    const forecastRows = await this.tenant.query<any>(council,
      `SELECT p.org_unit_id AS "unitId", to_char(date_trunc('month', lr.start_date), 'YYYY-MM') AS month,
              COALESCE(sum(lr.hours),0)::numeric AS hours, count(*)::int AS requests,
              count(*) FILTER (WHERE lr.status='submitted')::int AS "notYetApproved"
         FROM property.leave_request lr JOIN property.employee e ON e.id = lr.employee_id JOIN property.position p ON p.id = e.position_id
        WHERE lr.status IN ('approved','submitted') AND lr.start_date > current_date AND lr.start_date < (current_date + interval '12 months')
        GROUP BY 1, 2 ORDER BY 2`);
    const unitName = new Map(units.map((u: any) => [u.id, u.name]));
    const forecast = forecastRows.map((r: any) => ({ unitId: r.unitId, unit: unitName.get(r.unitId) || null, month: r.month, hours: Math.round(Number(r.hours) * 100) / 100, requests: r.requests, notYetApproved: r.notYetApproved }));

    const byType = await this.tenant.query<any>(council,
      `SELECT t.code, t.name, t.is_liability AS "isLiability",
              COALESCE(sum(b.balance_hours) FILTER (WHERE b.balance_hours > 0),0)::numeric AS "balanceHours",
              count(DISTINCT b.employee_id)::int AS "employees"
         FROM property.leave_type t
         LEFT JOIN property.leave_balance b ON b.leave_type_id = t.id
         LEFT JOIN property.employee e ON e.id = b.employee_id AND e.status <> 'terminated'
        WHERE t.is_active AND (b.id IS NULL OR e.id IS NOT NULL)
        GROUP BY t.id, t.code, t.name, t.is_liability, t.sort_order
        ORDER BY t.sort_order`);
    for (const t of byType) t.balanceHours = Math.round(Number(t.balanceHours) * 100) / 100;

    const totals = units.reduce((a: any, u: any) => ({
      owedHours: a.owedHours + (u.parentId ? 0 : u.owedHours),
      owedDollars: a.owedDollars + (u.parentId ? 0 : u.owedDollars),
      takenHours: a.takenHours + (u.parentId ? 0 : u.takenHours),
    }), { owedHours: 0, owedDollars: 0, takenHours: 0 });

    return {
      from, to, excessiveHours: excessive,
      /* Totalled over the ROOTS only. Every row is already a roll-up of
         everything beneath it, so adding every row would count a branch once
         for itself, once for its directorate and once for the executive — which
         is the classic way a hierarchy report triples a council's leave
         liability and gets quietly believed. */
      total: {
        owedHours: Math.round(totals.owedHours * 100) / 100,
        owedDollars: Math.round(totals.owedDollars * 100) / 100,
        takenHours: Math.round(totals.takenHours * 100) / 100,
      },
      units, byType, forecast,
      note: 'Dollars are the balance at today\'s hourly rate, which is what the council would pay it out at. '
        + 'On-costs (superannuation, leave loading, payroll tax) are not included: they are a council-level percentage '
        + 'applied in the notes to the financial statements, not a per-employee figure.',
    };
  }
}
