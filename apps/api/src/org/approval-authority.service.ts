import { BadRequestException, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { StaffAuthorityService } from '../governance/staff-authority.service';

/* =============================================================================
 * MAY THIS OFFICER DECIDE THIS, AND BY WHAT RIGHT?
 *
 * One answer for every approval in the product: the approvals inbox, purchase
 * requisitions and purchase orders. It is read from the organisation chart,
 * never from a list kept here, so a council that changes a position's
 * purchase limit or names an acting delegate has changed who may approve, in
 * the one place they already maintain.
 *
 * An officer can act in a position in four ways, checked in this order so the
 * strongest is the one recorded:
 *
 *   self                They hold the position.
 *   position_delegate   Their position is the acting delegate of a position
 *                       nobody is filling today (the holder is on leave or gone).
 *   acting_delegate     The holder named them as acting staff member for dates
 *                       that include today (Manage My Profile, Acting Details).
 *   planned_delegation  The holder delegated their approvals to them for a date
 *                       range, optionally only some kinds and up to an amount.
 *
 * Two further routes exist and are always recorded as what they are:
 *
 *   override            The officer holds approvals.override and gave a reason.
 *                       For the day the chart is wrong and the work cannot wait.
 *   raiser_with_reason  The council has said one person may raise and approve
 *                       (a small council with one finance officer), and this
 *                       officer gave a reason. Off by default.
 *
 * Raising and approving the same thing is refused before any of this is
 * looked at, unless the council has switched that on.
 * ===========================================================================*/

export type Via = 'self' | 'position_delegate' | 'acting_delegate' | 'planned_delegation' | 'override' | 'raiser_with_reason';

export type ActingPosition = {
  positionId: string;
  title: string;
  limit: number;            // the purchase limit this officer may use in that seat
  via: Via;
  onBehalfOf?: string | null;
};

export type ApprovalSettings = {
  /** 'separate' refuses the raiser; 'with_reason' lets them approve with a reason recorded. */
  raiseAndApprove: 'separate' | 'with_reason';
  /** 'enforce' refuses an approver whose delegation does not cover the value; 'warn' records it. */
  delegationLimits: 'enforce' | 'warn';
  /** Email the approver when something arrives, and the requester when it is decided or returned. */
  notifyByEmail: boolean;
  /** Changes held for approval before they are written (migration 0329). Every one ships off. */
  hold: HoldSettings;
  /** Pay run approval follows the 'pay_run' approval path, not only payroll.approve (WP04.23). */
  payRunDelegation: boolean;
  /** Every how many days each person's manager confirms their access; null is off (WP04.19). */
  accessReviewEveryDays: number | null;
  /** When the last periodic access review was raised. */
  lastAccessReviewAt: string | null;
  /** Remind staff who have not submitted this week's timesheet (WF-E2); null is off. */
  timesheetReminder: { weekEndsOn: number; hoursBefore: number } | null;
};
export type HoldSettings = {
  /** An employee's bank details, salary, pay basis or super fund. */
  payrollChange: boolean;
  /** Any change to an existing position: FTE, funding, grade and step, reporting line, delegation. */
  positionChange: boolean;
  /** A supplier's bank details. */
  supplierBank: boolean;
  /** Capitalising work in progress. */
  capitalisation: boolean;
  /** Debt write-offs at or over this amount; null is off, 0 is every write-off. */
  writeOffOver: number | null;
};

export const DEFAULT_APPROVAL_SETTINGS: ApprovalSettings = {
  raiseAndApprove: 'separate', delegationLimits: 'enforce', notifyByEmail: true,
  hold: { payrollChange: false, positionChange: false, supplierBank: false, capitalisation: false, writeOffOver: null },
  payRunDelegation: false, accessReviewEveryDays: null, lastAccessReviewAt: null, timesheetReminder: null,
};

const RANK: Record<string, number> = { self: 0, position_delegate: 1, acting_delegate: 2, planned_delegation: 3 };

@Injectable()
export class ApprovalAuthorityService {
  constructor(private readonly tenant: TenantService, private readonly staff: StaffAuthorityService) {}

  async settings(council: string, c?: PoolClient): Promise<ApprovalSettings> {
    const sql = `SELECT settings->'approvals' AS s FROM platform.council ORDER BY created_at LIMIT 1`;
    const row = c ? (await c.query(sql)).rows[0] : (await this.tenant.query<any>(council, sql))[0];
    const s = row?.s || {};
    return {
      raiseAndApprove: s.raiseAndApprove === 'with_reason' ? 'with_reason' : 'separate',
      delegationLimits: s.delegationLimits === 'warn' ? 'warn' : 'enforce',
      notifyByEmail: s.notifyByEmail !== false,
      hold: {
        payrollChange: s.hold?.payrollChange === true,
        positionChange: s.hold?.positionChange === true,
        supplierBank: s.hold?.supplierBank === true,
        capitalisation: s.hold?.capitalisation === true,
        writeOffOver: s.hold?.writeOffOver != null && Number.isFinite(Number(s.hold.writeOffOver)) && Number(s.hold.writeOffOver) >= 0 ? Number(s.hold.writeOffOver) : null,
      },
      payRunDelegation: s.payRunDelegation === true,
      accessReviewEveryDays: Number(s.accessReviewEveryDays) >= 7 ? Math.round(Number(s.accessReviewEveryDays)) : null,
      lastAccessReviewAt: typeof s.lastAccessReviewAt === 'string' ? s.lastAccessReviewAt : null,
      timesheetReminder: s.timesheetReminder && Number.isInteger(Number(s.timesheetReminder.weekEndsOn)) && Number(s.timesheetReminder.weekEndsOn) >= 0 && Number(s.timesheetReminder.weekEndsOn) <= 6
        ? { weekEndsOn: Number(s.timesheetReminder.weekEndsOn), hoursBefore: Math.max(1, Math.min(168, Number(s.timesheetReminder.hoursBefore) || 24)) } : null,
    };
  }

  async updateSettings(council: string, user: string | null, body: any): Promise<ApprovalSettings> {
    const patch: any = {};
    if (body?.raiseAndApprove !== undefined) {
      if (!['separate', 'with_reason'].includes(body.raiseAndApprove)) throw new BadRequestException('raiseAndApprove must be separate or with_reason');
      patch.raiseAndApprove = body.raiseAndApprove;
    }
    if (body?.delegationLimits !== undefined) {
      if (!['enforce', 'warn'].includes(body.delegationLimits)) throw new BadRequestException('delegationLimits must be enforce or warn');
      patch.delegationLimits = body.delegationLimits;
    }
    if (body?.notifyByEmail !== undefined) patch.notifyByEmail = body.notifyByEmail === true;
    if (body?.payRunDelegation !== undefined) patch.payRunDelegation = body.payRunDelegation === true;
    if (body?.accessReviewEveryDays !== undefined) {
      const d = body.accessReviewEveryDays;
      if (d === null || d === '') patch.accessReviewEveryDays = null;
      else if (!(Number(d) >= 7 && Number(d) <= 730)) throw new BadRequestException('Access reviews run every 7 to 730 days, or not at all.');
      else patch.accessReviewEveryDays = Math.round(Number(d));
    }
    if (body?.timesheetReminder !== undefined) {
      const t = body.timesheetReminder;
      if (t === null) patch.timesheetReminder = null;
      else {
        const w = Number(t?.weekEndsOn); const h = Number(t?.hoursBefore);
        if (!Number.isInteger(w) || w < 0 || w > 6) throw new BadRequestException('Say which day the timesheet week ends: 0 for Sunday to 6 for Saturday.');
        if (!(h >= 1 && h <= 168)) throw new BadRequestException('Remind between 1 and 168 hours before the week ends.');
        patch.timesheetReminder = { weekEndsOn: w, hoursBefore: Math.round(h) };
      }
    }
    if (body?.hold !== undefined) {
      const cur = (await this.settings(council)).hold;
      const h = body.hold || {};
      const next: HoldSettings = { ...cur };
      for (const k of ['payrollChange', 'positionChange', 'supplierBank', 'capitalisation'] as const) {
        if (h[k] !== undefined) next[k] = h[k] === true;
      }
      if (h.writeOffOver !== undefined) {
        if (h.writeOffOver === null || h.writeOffOver === '') next.writeOffOver = null;
        else if (!(Number(h.writeOffOver) >= 0)) throw new BadRequestException('Write-offs are held at or over an amount of 0 or more, or not at all.');
        else next.writeOffOver = Math.round(Number(h.writeOffOver) * 100) / 100;
      }
      patch.hold = next;
    }
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE platform.council
          SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{approvals}',
                COALESCE(settings->'approvals','{}'::jsonb) || $1::jsonb, true)`,
      [JSON.stringify(patch)]));
    return this.settings(council);
  }

  /** Recorded by the access review run, inside its own transaction. */
  async markAccessReviewRun(c: PoolClient) {
    await c.query(
      `UPDATE platform.council
          SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{approvals}',
                COALESCE(settings->'approvals','{}'::jsonb) || jsonb_build_object('lastAccessReviewAt', now()::text), true)`);
  }

  /** The staff profile behind a sign-in, with a name for the record. */
  async actorEmployee(c: PoolClient, userId: string | null): Promise<{ id: string | null; name: string | null }> {
    if (!userId) return { id: null, name: null };
    const r = (await c.query(
      `SELECT e.id::text AS id, trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS name
         FROM property.employee e WHERE e.id = property.gov_actor_employee_id($1)`, [userId])).rows[0];
    if (r) return r;
    const u = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [userId])).rows[0];
    return { id: null, name: u?.display_name || null };
  }

  /**
   * Every seat this employee can decide in today, for this kind and amount.
   * Planned delegations are filtered by their kinds and their ceiling here, so
   * a delegation "leave and timesheets only, up to $5,000" never surfaces for a
   * $40,000 purchase.
   */
  async positionsFor(c: PoolClient, employeeId: string, kind?: string | null, amount?: number | null): Promise<ActingPosition[]> {
    const standing = await this.staff.positionsFor(c, employeeId);
    const out: ActingPosition[] = standing.map((p) => ({ positionId: p.positionId, title: p.title, limit: p.purchaseLimit, via: p.via }));
    const planned = (await c.query(
      `SELECT p.id::text AS "positionId", p.title, p.purchase_limit AS "limit", d.max_amount AS "max",
              trim(coalesce(f.preferred_name, f.first_name) || ' ' || f.last_name) AS "onBehalfOf"
         FROM property.approval_delegation d
         JOIN property.employee f ON f.id = d.from_employee_id
         JOIN property.position p ON p.id = f.position_id AND p.is_active
        WHERE d.to_employee_id = $1 AND d.revoked_at IS NULL
          AND CURRENT_DATE BETWEEN d.starts_on AND d.ends_on
          AND ($2::text IS NULL OR d.kinds IS NULL OR $2 = ANY(d.kinds))
          AND ($3::numeric IS NULL OR d.max_amount IS NULL OR $3 <= d.max_amount)`,
      [employeeId, kind || null, amount ?? null])).rows;
    for (const p of planned) {
      const limit = p.max == null ? Number(p.limit || 0) : Math.min(Number(p.limit || 0), Number(p.max));
      out.push({ positionId: p.positionId, title: p.title, limit, via: 'planned_delegation', onBehalfOf: p.onBehalfOf });
    }
    // strongest route per seat
    const best = new Map<string, ActingPosition>();
    for (const p of out) {
      const cur = best.get(p.positionId);
      if (!cur || RANK[p.via] < RANK[cur.via]) best.set(p.positionId, p);
    }
    return [...best.values()].sort((a, b) => RANK[a.via] - RANK[b.via]);
  }

  /** The seat ids an employee can decide in today; used by "my approvals". */
  async seatIds(c: PoolClient, employeeId: string): Promise<string[]> {
    return (await this.positionsFor(c, employeeId)).map((p) => p.positionId);
  }

  /**
   * The highest purchase limit this officer can use today for a purchase of
   * this amount, and the seat and route it comes from.
   */
  async purchaseAuthority(c: PoolClient, employeeId: string | null, amount: number): Promise<ActingPosition | null> {
    if (!employeeId) return null;
    const seats = await this.positionsFor(c, employeeId, 'purchase', amount);
    if (!seats.length) return null;
    const covering = seats.filter((s) => s.limit >= amount).sort((a, b) => RANK[a.via] - RANK[b.via]);
    if (covering.length) return covering[0];
    return seats.sort((a, b) => b.limit - a.limit)[0];
  }

  /** The first position up the line from this one whose limit covers the amount. */
  async coveringPosition(c: PoolClient, startPositionId: string | null, amount: number): Promise<{ id: string; title: string; limit: number } | null> {
    let posId = startPositionId; let last: any = null;
    for (let i = 0; i < 12 && posId; i++) {
      const p = (await c.query(`SELECT id::text, title, reports_to_id::text AS up, purchase_limit FROM property.position WHERE id=$1`, [posId])).rows[0];
      if (!p) break;
      last = p;
      if (Number(p.purchase_limit || 0) >= amount) return { id: p.id, title: p.title, limit: Number(p.purchase_limit || 0) };
      posId = p.up;
    }
    return last ? { id: last.id, title: last.title, limit: Number(last.purchase_limit || 0) } : null;
  }

  /** The smallest active position limit that covers the amount, for a refusal that says who can. */
  async whoCan(c: PoolClient, amount: number): Promise<string | null> {
    const r = (await c.query(
      `SELECT title, purchase_limit FROM property.position
        WHERE is_active AND purchase_limit >= $1 ORDER BY purchase_limit, title LIMIT 1`, [amount])).rows[0];
    return r ? `${r.title} (limit $${Number(r.purchase_limit).toLocaleString('en-AU')})` : null;
  }
}
