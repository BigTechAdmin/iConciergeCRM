import { ForbiddenException, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * "May THIS officer sign THIS?" — answered from the org chart, not from here.
 *
 * §5 of the specification is unusually specific about this, and it is the
 * sentence the whole module is built around:
 *
 *   "Delegation and authorisation limits (who can sign off a report, at what
 *    level) are read from the staff member's position in the platform rather
 *    than maintained a second time inside the meetings module."
 *
 * So there is no table of approvers in this module. An approval row names a
 * REQUIREMENT — a position, a minimum delegation, "must be a manager", "must be
 * a position the council has authorised to sign reports" — and this service
 * answers it out of property.position (migration 0158), which is the same row a
 * council already maintains for leave approvals, timesheet approvals and
 * purchase delegations. A council that raises a Director's purchase limit has
 * thereby raised what that Director may authorise a report about, in one edit, in
 * the place they already know to make it.
 *
 * ---- THE THREE WAYS AN OFFICER CAN QUALIFY ---------------------------------
 * A delegation structure is not "the incumbent of the seat and nobody else", and
 * a module that assumed it would stop a council dead every time somebody took
 * leave. LGERP already models two kinds of standing-in, and both count here:
 *
 *   self               The officer holds the position themselves
 *                      (property.employee.position_id).
 *   position_delegate  Their position is named as the acting delegate OF another
 *                      position (property.position.acting_delegate_position_id,
 *                      migration 0158) — "when the Coordinator is away, this
 *                      routes to the Manager".
 *   acting_delegate    Another employee has nominated them to act in their place
 *                      for a date range (property.employee.acting_employee_id /
 *                      acting_from / acting_to, migration 0175), so they inherit
 *                      that person's position for the period.
 *
 * Which one was used is RECORDED on the approval (gov_report_approval.decided_via
 * and gov_late_exception.approved_via) together with the position title as it
 * read at the time, because "who authorised this?" asked eighteen months later
 * must not be answered with a title that person did not hold.
 * ===========================================================================*/

export type PositionAuthority = {
  positionId: string;
  title: string;
  purchaseLimit: number;
  isManager: boolean;
  authorisesReports: boolean;
  approvesLateItems: boolean;
  via: 'self' | 'position_delegate' | 'acting_delegate';
};

export type Actor = {
  userId: string | null;
  employeeId: string | null;
  employeeName: string | null;
  positionId: string | null;
  positionTitle: string | null;
  orgUnitId: string | null;
  permissions: string[];
};

export type Requirement = {
  approverPositionId?: string | null;
  minPurchaseLimit?: number | null;
  requiresManager?: boolean;
  requiresReportAuthoriser?: boolean;
  requiresLateItemDelegation?: boolean;
};

@Injectable()
export class StaffAuthorityService {
  constructor(private readonly tenant: TenantService) {}

  /**
   * The staff profile behind a sign-in. Everything the governance module writes
   * is attributed to an EMPLOYEE, not to a login, because §5 wants the author,
   * contributor, reviewer and authoriser to be the same person the rest of the
   * platform already shows with a photo and a position title.
   *
   * An account with no linked staff profile is not an error on its own — an
   * administrator can still read — but any write that has to be attributed will
   * call requireEmployee() and refuse with a message that says what to fix.
   *
   * WHICH employee, when an account is linked to more than one, is
   * property.gov_actor_employee_id (migration 0275) rather than a WHERE clause
   * here. That is not tidying: property.gov_report_may_read has to resolve the
   * same staff profile from the same session for the confidentiality gate it
   * answers, and two copies of "the employee behind a sign-in" are two answers
   * about a terminated employee waiting to happen. This method still does the
   * JOINs it needs for the name, the position and the org unit; the WHICH is read
   * from the one place that decides it.
   */
  async actor(council: string, userId: string | null, permissions: string[] = [], c?: PoolClient): Promise<Actor> {
    const base: Actor = { userId, employeeId: null, employeeName: null, positionId: null, positionTitle: null, orgUnitId: null, permissions };
    if (!userId) return base;
    const sql = `SELECT e.id::text AS "employeeId",
                        trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "employeeName",
                        e.position_id::text AS "positionId", p.title AS "positionTitle",
                        p.org_unit_id::text AS "orgUnitId"
                   FROM property.employee e
                   LEFT JOIN property.position p ON p.id = e.position_id
                  WHERE e.id = property.gov_actor_employee_id($1)`;
    const rows = c ? (await c.query(sql, [userId])).rows : await this.tenant.query<any>(council, sql, [userId]);
    return rows[0] ? { ...base, ...rows[0] } : base;
  }

  requireEmployee(a: Actor): string {
    if (!a.employeeId) {
      throw new ForbiddenException(
        'Your sign-in is not linked to a staff profile, so this cannot be attributed to anybody. Ask an administrator to link your account to your employee record (People → Staff).');
    }
    return a.employeeId;
  }

  /**
   * Every position this employee can act in today, and how. Ordered so that the
   * strongest delegation is considered first, which is what makes the recorded
   * `via` meaningful — an officer who holds a qualifying seat themselves is
   * never recorded as having acted for somebody else.
   */
  async positionsFor(c: PoolClient, employeeId: string): Promise<PositionAuthority[]> {
    const rows = (await c.query(
      `WITH own AS (
         SELECT p.id, p.title, p.purchase_limit, p.is_manager, p.authorises_reports, p.approves_late_items,
                'self'::text AS via
           FROM property.employee e JOIN property.position p ON p.id = e.position_id
          WHERE e.id = $1 AND p.is_active
       ), delegated_position AS (
         -- This employee's own seat is named as the acting delegate of another
         -- seat, so they may act in that other seat — BUT ONLY WHILE THAT SEAT
         -- IS NOT BEING FILLED. property.position.acting_delegate_position_id
         -- carries no dates (migration 0158), and seed 0063 describes it as
         -- "when the Coordinator Payroll is away, approvals route to Manager
         -- Finance". Read without the condition, a standing delegation would
         -- hand the delegate the General Manager's authority permanently — so a
         -- Director could authorise anything, every day, and the delegation
         -- structure the council actually set up would mean nothing. The seat
         -- has to be vacant, or its incumbent on leave or gone.
         SELECT target.id, target.title, target.purchase_limit, target.is_manager,
                target.authorises_reports, target.approves_late_items, 'position_delegate'::text AS via
           FROM property.employee e
           JOIN property.position mine  ON mine.id = e.position_id
           JOIN property.position target ON target.acting_delegate_position_id = mine.id
          WHERE e.id = $1 AND target.is_active
            AND NOT EXISTS (SELECT 1 FROM property.employee holder
                             WHERE holder.position_id = target.id AND holder.status = 'active')
       ), acting_for_person AS (
         -- Another employee nominated this one to act in their place, for a
         -- period that includes today.
         SELECT p.id, p.title, p.purchase_limit, p.is_manager, p.authorises_reports,
                p.approves_late_items, 'acting_delegate'::text AS via
           FROM property.employee absent
           JOIN property.position p ON p.id = absent.position_id
          WHERE absent.acting_employee_id = $1
            AND coalesce(absent.acting_from, CURRENT_DATE) <= CURRENT_DATE
            AND coalesce(absent.acting_to,   CURRENT_DATE) >= CURRENT_DATE
            AND p.is_active
       )
       SELECT DISTINCT ON (id) id::text AS "positionId", title, purchase_limit AS "purchaseLimit",
              is_manager AS "isManager", authorises_reports AS "authorisesReports",
              approves_late_items AS "approvesLateItems", via
         FROM (SELECT * FROM own
               UNION ALL SELECT * FROM delegated_position
               UNION ALL SELECT * FROM acting_for_person) all_positions
        ORDER BY id, CASE via WHEN 'self' THEN 0 WHEN 'position_delegate' THEN 1 ELSE 2 END`,
      [employeeId])).rows;
    return rows.map((r: any) => ({
      positionId: r.positionId, title: r.title, purchaseLimit: Number(r.purchaseLimit || 0),
      isManager: !!r.isManager, authorisesReports: !!r.authorisesReports,
      approvesLateItems: !!r.approvesLateItems,
      via: r.via,
    })).sort((a, b) => (a.via === 'self' ? -1 : b.via === 'self' ? 1 : 0));
  }

  /**
   * Does this employee satisfy the requirement, and by what route? Returns the
   * qualifying position so the caller can stamp it — and its TITLE, so the record
   * survives a restructure.
   *
   * Every clause that is SET must hold. A step that says both "a Director" and
   * "with a limit of at least $200,000" means both, not either.
   */
  async qualify(c: PoolClient, employeeId: string, req: Requirement):
      Promise<{ ok: boolean; position?: PositionAuthority; reason?: string }> {
    const positions = await this.positionsFor(c, employeeId);
    if (!positions.length) {
      return { ok: false, reason: 'Your staff profile does not hold a position on the organisation chart, so no delegation can be read from it.' };
    }
    const failures: string[] = [];
    for (const p of positions) {
      if (req.approverPositionId && p.positionId !== req.approverPositionId) { failures.push(`${p.title} is not the position this step is assigned to`); continue; }
      if (req.requiresManager && !p.isManager) { failures.push(`${p.title} is not a manager position`); continue; }
      if (req.requiresReportAuthoriser && !p.authorisesReports) { failures.push(`${p.title} is not authorised to sign council reports`); continue; }
      if (req.requiresLateItemDelegation && !p.approvesLateItems) { failures.push(`${p.title} does not hold the delegation to admit a late item`); continue; }
      if (req.minPurchaseLimit != null && Number(req.minPurchaseLimit) > 0 && p.purchaseLimit < Number(req.minPurchaseLimit)) {
        failures.push(`${p.title} has a delegation limit of $${p.purchaseLimit.toLocaleString('en-AU')}, and this report needs $${Number(req.minPurchaseLimit).toLocaleString('en-AU')}`);
        continue;
      }
      return { ok: true, position: p };
    }
    return { ok: false, reason: failures[0] || 'Your position does not carry the delegation this step requires.' };
  }

  /** The same question, phrased as a refusal — used by every route that signs. */
  async requireQualified(c: PoolClient, employeeId: string, req: Requirement, what: string): Promise<PositionAuthority> {
    const r = await this.qualify(c, employeeId, req);
    if (!r.ok || !r.position) {
      throw new ForbiddenException(`You cannot ${what}. ${r.reason} Delegations are held against the position on the organisation chart (People → Positions), not in the meetings module.`);
    }
    return r.position;
  }
}
