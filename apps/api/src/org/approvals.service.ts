import { ModuleRef } from '@nestjs/core';
import { Injectable, BadRequestException, NotFoundException, ForbiddenException, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PushService } from '../push/push.service';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { hasPermission } from '../auth/auth.decorators';
import { ApprovalAuthorityService, Via } from './approval-authority.service';

/**
 * ApprovalsService, the routing engine every module that needs a decision
 * feeds into.
 *
 * An approval_request is routed to a POSITION. Who may decide it is answered
 * by ApprovalAuthorityService from the organisation chart: the holder, the
 * acting delegate position while the seat is empty, the acting staff member
 * the holder named, or a planned delegation. Anybody else is refused, unless
 * they hold approvals.override and say why, and that is recorded as an
 * override.
 *
 * The officer who raised a request does not approve it (WP04.10). A council
 * with one officer for a function can allow it with a recorded reason.
 *
 * The council's paths live in property.approval_kind (migration 0327): who a
 * kind goes to first, when a second person has to sign as well, how long the
 * approver has, and who it escalates to when they have not acted.
 */

export type Decision = 'approved' | 'declined' | 'returned';

type Mail = { to: string; subject: string; text: string; dedupeKey: string };

const VIA_WORDS: Record<string, string> = {
  self: 'as the position holder',
  position_delegate: 'as acting delegate position while the seat was not filled',
  acting_delegate: 'as the acting staff member the holder named',
  planned_delegation: 'under a planned delegation',
  override: 'as an override, outside the routing',
  raiser_with_reason: 'by the officer who raised it, with a reason',
};

/* A held change carries bank details. The inbox shows that they change and
   their last three digits, never the whole number, to anybody. */
const MASK_KEYS = /(bsb|account_number|accountnumber|bank_account$|bankaccount$)/i;
function maskChange(o: any) {
  if (!o || typeof o !== 'object') return o;
  const out: any = {};
  for (const [k, v] of Object.entries(o)) {
    out[k] = MASK_KEYS.test(k) && typeof v === 'string' && v.length > 3 ? '•••' + v.slice(-3) : v;
  }
  return out;
}

@Injectable()
export class ApprovalsService implements OnApplicationBootstrap {
  private readonly log = new Logger('Approvals');
  private readonly lastSweep = new Map<string, number>();
  constructor(
    private readonly tenant: TenantService,
    private readonly authority: ApprovalAuthorityService,
    private readonly email: EmailService,
    private readonly maintenance: MaintenanceService,
    private readonly push: PushService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /* WP08.19: an approved timesheet's job-coded hours are costed to their jobs,
     with the labour on-cost, straight away rather than when somebody remembers
     to. Resolved lazily so the org module does not import the plant module.
     A costing that fails is logged and left for the manual action: the
     approval itself has already been made and must stand. */
  private async costApprovedSheets(council: string, user: string | null, ids: string[]): Promise<number> {
    if (!ids.length) return 0;
    const [cfg] = await this.tenant.query<any>(council, `SELECT cost_labour_on_approval FROM property.job_settings WHERE id=1`).catch(() => [] as any[]);
    if (cfg && cfg.cost_labour_on_approval === false) return 0;
    let plant: any;
    try {
      /* Required here, not imported at the top: plant.service imports the
         finance service, which imports this one, and a top-level import made
         the finance service undefined when the plant module was wired. */
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { PlantService } = require('../plant/plant.service');
      plant = this.moduleRef.get(PlantService, { strict: false });
    } catch { return 0; }
    let n = 0;
    for (const id of ids) {
      const todo = await this.tenant.query<any>(council,
        `SELECT 1 FROM property.timesheet_cost tc JOIN property.timesheet_entry en ON en.id=tc.timesheet_entry_id
          WHERE en.timesheet_id=$1 AND tc.job_id IS NOT NULL AND tc.labour_journal_id IS NULL LIMIT 1`, [id]).catch(() => [] as any[]);
      if (!todo.length) continue;
      try { await plant.recoverTimesheet(council, user, id); n++; }
      catch (e: any) { this.log.warn(`Costing approved timesheet ${id} to its jobs: ${e?.message || e}`); }
    }
    return n;
  }

  /* Reminders and escalation ride the maintenance tick, at most every five
     minutes per council. The advisory lock in sweep() makes several API
     instances produce one sweep. */
  onApplicationBootstrap(): void {
    this.maintenance.onCouncilTick('approvals.sweep', async (council) => {
      const now = Date.now();
      if (now - (this.lastSweep.get(council) || 0) < 5 * 60 * 1000) return;
      this.lastSweep.set(council, now);
      await this.sweep(council).catch((e) => this.log.warn(`Approvals sweep for ${council}: ${e?.message || e}`));
    });
  }

  /** The signed-in user's employee id (for a personal "my approvals" inbox). */
  private async myEmployeeId(council: string, user: string | null): Promise<string | null> {
    if (!user) return null;
    const r = (await this.tenant.query<any>(council,
      `SELECT property.gov_actor_employee_id($1)::text AS id`, [user]))[0];
    return r?.id || null;
  }

  // ===========================================================================
  //  READING
  // ===========================================================================

  async inbox(council: string, user: string | null, opts: { scope?: string; status?: string; kind?: string } = {}) {
    const status = opts.status || 'pending';
    const params: any[] = [];
    const where: string[] = [];
    if (status !== 'all') { params.push(status); where.push(`a.status = $${params.length}`); }
    if (opts.kind && opts.kind !== 'all') { params.push(opts.kind); where.push(`a.kind = $${params.length}`); }
    /* "mine" is every seat the signed-in officer can decide in TODAY: their
       own, the one they act in, and any planned delegation to them. Before
       this it was their own seat only, so an acting Director saw nothing. */
    if (opts.scope === 'mine') {
      const empId = await this.myEmployeeId(council, user);
      if (!empId) return [];
      const seats = await this.tenant.withUser(council, user, (c) => this.authority.seatIds(c, empId));
      if (!seats.length) return [];
      params.push(seats);
      where.push(`a.approver_position_id = ANY($${params.length}::uuid[])`);
    }
    /* "raised" is what this officer sent, so a returned item can be found
       and fixed by the person it was returned to. */
    if (opts.scope === 'raised') {
      const empId = await this.myEmployeeId(council, user);
      params.push(user); const u = params.length;
      params.push(empId); const e = params.length;
      where.push(`(a.created_by = $${u} OR ($${e}::uuid IS NOT NULL AND a.requester_employee_id = $${e}::uuid))`);
    }
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id, a.reference, a.kind, k.label AS "kindLabel", a.title, a.detail, a.amount, a.status,
              a.step, a.steps, a.due_at AS "dueAt", a.created_at AS "createdAt",
              a.return_reason AS "returnReason", a.returned_at AS "returnedAt", a.times_returned AS "timesReturned",
              a.escalated_at AS "escalatedAt", ef.title AS "escalatedFromTitle",
              a.decided_via AS "decidedVia", a.decided_at AS "decidedAt", a.decision_note AS "decisionNote",
              NULLIF(trim(concat(rq.first_name,' ',rq.last_name)),'') AS "requesterName",
              ap.id AS "approverPositionId", ap.title AS "approverTitle",
              inc.id AS "approverEmployeeId", inc.status AS "approverStatus",
              NULLIF(trim(concat(inc.first_name,' ',inc.last_name)),'') AS "approverName",
              act.title AS "actingTitle",
              (a.status = 'pending' AND a.due_at IS NOT NULL AND a.due_at < now()) AS "overdue",
              a.budget_warning AS "budgetWarning", (a.final_position_id IS NOT NULL AND a.step = a.steps) AS "isVerification", k.final_label AS "verificationLabel",
              ((SELECT count(*)::int FROM property.hr_document d WHERE d.entity_code='approval' AND d.record_id=a.id)
               /* Build 59: and the quotes and contracts on the requisition or order being decided. */
               + (SELECT count(*)::int FROM property.attachment x WHERE (x.entity_code='purchase_requisition' AND x.record_id IN (SELECT id FROM property.purchase_requisition WHERE approval_id=a.id))
                                                                  OR (x.entity_code='purchase_order' AND x.record_id IN (SELECT id FROM property.purchase_order WHERE approval_id=a.id)))
               + (SELECT count(*)::int FROM property.document_link x WHERE x.removed_at IS NULL AND ((x.entity_code='purchase_requisition' AND x.record_id IN (SELECT id FROM property.purchase_requisition WHERE approval_id=a.id))
                                                                  OR (x.entity_code='purchase_order' AND x.record_id IN (SELECT id FROM property.purchase_order WHERE approval_id=a.id))))) AS "docCount",
              (SELECT jsonb_build_object('kind', h.kind, 'summary', h.summary, 'recordLabel', h.record_label, 'before', h.before, 'after', h.after, 'status', h.status)
                 FROM property.held_change h WHERE h.approval_id = a.id ORDER BY h.created_at LIMIT 1) AS "change"
         FROM property.approval_request a
         LEFT JOIN property.approval_kind k ON k.code = a.kind
         LEFT JOIN property.employee rq ON rq.id = a.requester_employee_id
         LEFT JOIN property.position ap ON ap.id = a.approver_position_id
         LEFT JOIN LATERAL (SELECT * FROM property.employee e
                             WHERE e.position_id = ap.id AND e.status <> 'terminated'
                             ORDER BY (e.status = 'active') DESC, e.created_at LIMIT 1) inc ON true
         LEFT JOIN property.position act ON act.id = ap.acting_delegate_position_id
         LEFT JOIN property.position ef ON ef.id = a.escalated_from_position_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY a.created_at`, params);
    return rows.map((r) => ({
      ...r,
      change: r.change ? { ...r.change, before: maskChange(r.change.before), after: maskChange(r.change.after) } : null,
      onLeave: r.approverStatus === 'on_leave',
      route: r.approverStatus === 'on_leave' && r.actingTitle ? `Acting approver: ${r.actingTitle}` : `Approver: ${r.approverTitle || '(no position)'}`,
      stepLabel: r.steps > 1 ? `Step ${r.step} of ${r.steps}` : null,
    }));
  }

  async summary(council: string, user: string | null, opts: { scope?: string } = {}) {
    const list = await this.inbox(council, user, { scope: opts.scope, status: 'pending' });
    const byKind: Record<string, number> = {};
    let overdue = 0; let oldest: string | null = null;
    for (const a of list) {
      byKind[a.kind] = (byKind[a.kind] || 0) + 1;
      if (a.overdue) overdue++;
      if (!oldest || a.createdAt < oldest) oldest = a.createdAt;
    }
    const oldestDays = oldest ? Math.max(0, Math.floor((Date.now() - new Date(oldest).getTime()) / 86400000)) : 0;
    const returned = opts.scope === 'mine'
      ? (await this.inbox(council, user, { scope: 'raised', status: 'returned' })).length : undefined;
    return { total: list.length, overdue, oldestDays, byKind, ...(returned !== undefined ? { returnedToMe: returned } : {}) };
  }

  async get(council: string, id: string) {
    const a = (await this.inbox(council, null, { status: 'all' })).find((x) => x.id === id);
    if (!a) throw new NotFoundException('Approval not found');
    return a;
  }

  /** The story of one request, oldest first. "Raised" is read from the request itself. */
  async history(council: string, id: string) {
    const a = (await this.tenant.query<any>(council,
      `SELECT a.id, a.reference, a.created_at, a.created_by, a.first_position_id, p.title AS first_title,
              coalesce(u.display_name, NULLIF(trim(concat(rq.first_name,' ',rq.last_name)),'')) AS raiser
         FROM property.approval_request a
         LEFT JOIN platform.app_user u ON u.id = a.created_by
         LEFT JOIN property.employee rq ON rq.id = a.requester_employee_id
         LEFT JOIN property.position p ON p.id = a.first_position_id
        WHERE a.id::text = $1`, [id]))[0];
    if (!a) throw new NotFoundException('Approval not found');
    const events = await this.tenant.query<any>(council,
      `SELECT ev.id, ev.at, ev.action, ev.step, ev.actor_name AS "actorName", ev.via, ev.position_title AS "positionTitle",
              tp.title AS "toPositionTitle", ev.note
         FROM property.approval_event ev
         LEFT JOIN property.position tp ON tp.id = ev.to_position_id
        WHERE ev.approval_id = $1 ORDER BY ev.at, ev.id`, [a.id]);
    return {
      reference: a.reference,
      events: [
        { id: null, at: a.created_at, action: 'raised', step: 1, actorName: a.raiser || null, via: null, viaWords: null,
          positionTitle: null, toPositionTitle: a.first_title || null, note: null },
        ...events.map((e: any) => ({ ...e, viaWords: e.via ? VIA_WORDS[e.via] || e.via : null })),
      ],
    };
  }

  // ===========================================================================
  //  RAISING
  // ===========================================================================

  private async kindRow(c: PoolClient, code: string) {
    const k = (await c.query(`SELECT * FROM property.approval_kind WHERE code=$1`, [code])).rows[0];
    if (!k) throw new BadRequestException(`"${code}" is not an approval kind this council has set up. Administration, Approval Paths lists them.`);
    if (!k.is_active) throw new BadRequestException(`${k.label} approvals are switched off in Approval Paths.`);
    return k;
  }

  /** Up a structure from a position until one holds the purchase authority for the amount. */
  private async climbFor(c: PoolClient, structureId: string | null, from: string | null, amount: number, includeSelf: boolean): Promise<string | null> {
    let pos = from; let guard = 0;
    if (pos && !includeSelf) pos = (await c.query(`SELECT property.structure_up($1, $2)::text AS p`, [structureId, pos])).rows[0]?.p || null;
    while (pos && guard++ < 20) {
      const lim = (await c.query(`SELECT purchase_limit FROM property.position WHERE id=$1`, [pos])).rows[0]?.purchase_limit;
      if (lim != null && Number(lim) >= amount) return pos;
      pos = (await c.query(`SELECT property.structure_up($1, $2)::text AS p`, [structureId, pos])).rows[0]?.p || null;
    }
    return from;
  }

  private async reportsTo(c: PoolClient, positionId: string | null): Promise<string | null> {
    if (!positionId) return null;
    return (await c.query(`SELECT reports_to_id::text AS up FROM property.position WHERE id=$1`, [positionId])).rows[0]?.up || null;
  }

  /**
   * WHERE THE FIRST STEP GOES (build 50, Changes v13). The approver named, or
   * the nominee (where the kind allows one), or the path's rule from the
   * requester's position: a named position, the manager, or up the structure to
   * the first position whose purchase limit covers the amount. Over a nominee's
   * limit it carries on up the structure.
   */
  async routeFirst(c: PoolClient, kind: any, amount: number | null, requesterPositionId: string | null, nominatedEmployeeId: string | null, approverPositionIdIn: string | null): Promise<{ approverPositionId: string | null; nominee: string | null; nomineePositionId: string | null }> {
    let approverPositionId: string | null = approverPositionIdIn || null;
    let nominee: string | null = null; let np: string | null = null;
    if (!approverPositionId && nominatedEmployeeId && kind.allow_nominate) {
      np = (await c.query(`SELECT position_id::text AS p FROM property.employee WHERE id=$1 AND status <> 'terminated'`, [nominatedEmployeeId])).rows[0]?.p || null;
      if (!np) throw new BadRequestException('The nominated approver has no position, so nothing can be routed to them.');
      nominee = String(nominatedEmployeeId);
      approverPositionId = kind.route_rule === 'purchase_limit' && amount != null ? await this.climbFor(c, kind.structure_id, np, amount, true) : np;
    }
    if (!approverPositionId && requesterPositionId) {
      const up = (await c.query(`SELECT property.structure_up($1, $2)::text AS p`, [kind.structure_id, requesterPositionId])).rows[0]?.p || null;
      approverPositionId = kind.route_rule === 'position' ? kind.route_position_id
        : kind.route_rule === 'purchase_limit' && amount != null ? await this.climbFor(c, kind.structure_id, up, amount, true) : up;
    }
    if (!approverPositionId && kind.route_rule === 'position') approverPositionId = kind.route_position_id;
    if (!approverPositionId) approverPositionId = await this.reportsTo(c, requesterPositionId);
    return { approverPositionId, nominee, nomineePositionId: np };
  }

  /**
   * WHO WOULD APPROVE IT, AND WHETHER THEIR DELEGATION COVERS IT (build 50).
   * What a requisitioner sees before submitting: the position the request
   * would go to, who holds it, its purchase limit, and plain warnings when the
   * nominee's limit, or everyone's, falls short of the amount.
   */
  async previewRoute(council: string, user: string | null, dto: { kind?: string; amount?: number | null; nominatedEmployeeId?: string | null }) {
    return this.tenant.withUser(council, user, async (c) => {
      const kind = await this.kindRow(c, String(dto.kind || 'purchase'));
      const amount = dto.amount != null && Number.isFinite(Number(dto.amount)) ? Number(dto.amount) : null;
      const actor = await this.authority.actorEmployee(c, user);
      const reqPos = actor.id ? (await c.query(`SELECT position_id::text AS p FROM property.employee WHERE id=$1`, [actor.id])).rows[0]?.p || null : null;
      if (!reqPos) return { approverPosition: null, approver: null, limit: null, covers: false, warnings: ['Your sign-in is not linked to a position in the Org Structure, so there is nowhere for the approval to go. Ask an administrator to link your account to your employee record.'] };
      const r = await this.routeFirst(c, kind, amount, reqPos, dto.nominatedEmployeeId || null, null);
      const pos = async (id: string | null) => id ? (await c.query(
        `SELECT p.title, p.purchase_limit, (SELECT a.display_name FROM property.employee e JOIN platform.app_user a ON a.id=e.app_user_id WHERE e.position_id=p.id AND e.status <> 'terminated' LIMIT 1) AS who,
                (SELECT e.first_name || ' ' || e.last_name FROM property.employee e WHERE e.position_id=p.id AND e.status <> 'terminated' LIMIT 1) AS emp
           FROM property.position p WHERE p.id=$1`, [id])).rows[0] : null;
      const ap = await pos(r.approverPositionId);
      const money = (n: number) => '$' + Number(n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const limit = ap?.purchase_limit != null ? Number(ap.purchase_limit) : null;
      const covers = amount == null || kind.route_rule !== 'purchase_limit' ? true : (limit != null && limit >= amount);
      const warnings: string[] = [];
      if (dto.nominatedEmployeeId && !kind.allow_nominate) {
        warnings.push(`${kind.label} approvals do not take a nominated approver in Approval Paths, so this goes through the Org Structure${ap ? ` to ${ap.who || ap.emp || ap.title} (${ap.title})` : ''} instead.`);
      }
      if (r.nomineePositionId && amount != null && kind.route_rule === 'purchase_limit') {
        const np = await pos(r.nomineePositionId);
        const nl = np?.purchase_limit != null ? Number(np.purchase_limit) : 0;
        if (nl < amount) warnings.push(`Your nominated approver, ${np?.who || np?.emp || np?.title}, has a delegation of ${money(nl)}, which is less than this requisition's ${money(amount)}.${covers && ap ? ` It will go past them to ${ap.who || ap.emp || ap.title} (${ap.title}), whose delegation of ${money(limit || 0)} covers it.` : ''}`);
      }
      if (!covers) warnings.push(`Nobody above you in the Org Structure has a delegation that covers ${money(amount!)}${ap ? `: the highest reached is ${ap.who || ap.emp || ap.title} (${ap.title}) with ${money(limit || 0)}` : ''}. The requisition cannot be submitted until a position with enough delegation is set up, or the amount is reduced.`);
      return { approverPositionId: r.approverPositionId, approverPosition: ap?.title || null, approver: ap?.who || ap?.emp || null, limit, covers, amount, warnings };
    });
  }

  /** Create an approval, routed by the kind's path. */
  async create(council: string, user: string | null, dto: any) {
    const out = await this.tenant.withUser(council, user, (c) => this.raiseWithin(c, council, user, dto));
    await this.send(council, out.mail);
    return out.result;
  }

  /**
   * Raise a request inside a transaction somebody else opened, so a module
   * that holds something back for approval (a journal, say) writes the thing
   * and its request together or not at all. The caller sends the mail after
   * its transaction commits, with sendRaised().
   */
  async raiseWithin(c: PoolClient, council: string, user: string | null, dto: any): Promise<{ result: any; mail: any[] }> {
    {
      if (!dto?.title) throw new BadRequestException('A title is required.');
      if (!dto?.kind) throw new BadRequestException('A kind is required.');
      const kind = await this.kindRow(c, String(dto.kind));
      const amount = dto.amount != null && dto.amount !== '' ? Number(dto.amount) : null;
      if (amount != null && !Number.isFinite(amount)) throw new BadRequestException('The amount is not a number.');
      let requesterPositionId: string | null = null;
      if (dto.requesterEmployeeId) {
        requesterPositionId = (await c.query(`SELECT position_id::text AS p FROM property.employee WHERE id=$1`, [dto.requesterEmployeeId])).rows[0]?.p || null;
      }
      /* Build 50: the routing is one function, so the preview a requisitioner
         sees before submitting is exactly where the request then goes. */
      const routed = await this.routeFirst(c, kind, amount, requesterPositionId, dto.nominatedEmployeeId || null, dto.approverPositionId || null);
      let approverPositionId: string | null = routed.approverPositionId;
      const nominee: string | null = routed.nominee;
      /* THE SECOND PERSON, BY RULE (WF-E1, WP04.17). Over the kind's
         threshold a second step is added: the next level up from the first
         approver, or a named position. */
      let steps = 1; let secondPositionId: string | null = null;
      if (kind.second_over != null && amount != null && amount > Number(kind.second_over)) {
        secondPositionId = kind.second_rule === 'position' ? kind.second_position_id : await this.reportsTo(c, approverPositionId);
        if (secondPositionId && secondPositionId !== approverPositionId) steps = 2;
        else secondPositionId = null;
      }
      /* Build 46: a verification step after the approvers (payroll checks a
         timesheet after the manager). It is the last step, always. */
      const finalPositionId: string | null = kind.final_position_id && kind.final_position_id !== approverPositionId ? kind.final_position_id : null;
      if (finalPositionId) steps += 1;
      const ref = (await c.query(`SELECT meta.next_ref('seq_approval_request','APR-',4) AS ref`)).rows[0].ref;
      const r = await c.query(
        `INSERT INTO property.approval_request (reference, kind, title, detail, amount, requester_employee_id,
                approver_position_id, first_position_id, second_position_id, steps, status, due_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,'pending', now() + make_interval(days => $10::int), $11) RETURNING id`,
        [ref, kind.code, dto.title, dto.detail || null, amount, dto.requesterEmployeeId || null,
         approverPositionId, secondPositionId, steps, Number(kind.due_days || 3), user]);
      const id = r.rows[0].id;
      if (finalPositionId || nominee || dto.budgetWarning) {
        await c.query(`UPDATE property.approval_request SET final_position_id=$2, nominated_employee_id=$3, budget_warning=$4 WHERE id=$1`,
          [id, finalPositionId, nominee, dto.budgetWarning ? String(dto.budgetWarning).slice(0, 600) : null]);
      }
      const mail = await this.mailForApprover(c, council, id, 'raised');
      return { result: { id, reference: ref, approverPositionId, steps, secondPositionId }, mail };
    }
  }

  /**
   * Withdraw a request inside the caller's transaction. Used by a module whose
   * own record was withdrawn by the person who raised it (a journal), so the
   * request does not sit in somebody's inbox asking for a decision on nothing.
   */
  async withdrawWithin(c: PoolClient, id: string, user: string | null, reason: string) {
    const r = await c.query(
      `UPDATE property.approval_request
          SET status='withdrawn', decided_by=$2, decided_at=now(), decision_note=$3, updated_at=now()
        WHERE id=$1 AND status IN ('pending','returned') RETURNING id`, [id, user, reason]);
    if (r.rowCount) {
      await c.query(
        `INSERT INTO property.approval_event (approval_id, action, actor_user_id, actor_name, note) VALUES ($1,'withdrawn',$2::uuid,(SELECT display_name FROM platform.app_user WHERE id=$2::uuid),$3)`,
        [id, user, reason]);
    }
    return (r.rowCount || 0) > 0;
  }

  // ===========================================================================
  //  CHANGES HELD FOR APPROVAL (migration 0329)
  // ===========================================================================

  /**
   * Each module that holds a change registers how to apply it. The approvals
   * engine does not import those modules (several of them import this one, by
   * way of Finance), so they hand it a function when they start. The function
   * runs inside the decision's transaction, so the change is applied together
   * with the approval or not at all.
   */
  private readonly appliers = new Map<string, (c: PoolClient, change: any, user: string | null) => Promise<void>>();
  /** Build 46: modules told after a decision has committed (a requisition becoming an order). */
  private readonly decidedListeners: Array<(council: string, user: string | null, approvalId: string, decision: string) => Promise<any>> = [];
  onDecided(fn: (council: string, user: string | null, approvalId: string, decision: string) => Promise<any>) { this.decidedListeners.push(fn); }
  registerApplier(kind: string, fn: (c: PoolClient, change: any, user: string | null) => Promise<void>) {
    this.appliers.set(kind, fn);
  }

  /**
   * Hold a change and raise its request, inside the caller's transaction.
   * Refuses when the officer has no staff profile (the request would have
   * nowhere to go) and when a change of the same kind to the same record is
   * already waiting (two, approved out of order, would leave the older one in
   * force). The caller sends the returned mail after it commits.
   */
  async holdChange(c: PoolClient, council: string, user: string | null, spec: {
    kind: string; recordId: string; recordLabel?: string | null; summary: string;
    before: any; after: any; amount?: number | null; title: string; detail?: string | null;
    /** Build 50: route the first step here rather than from the requester (a budget
     *  variation goes to the manager of the cost centre's unit). */
    approverPositionId?: string | null;
  }): Promise<{ result: { id: string; approvalId: string; reference: string }; mail: any[] }> {
    const waiting = (await c.query(
      `SELECT h.id, a.reference FROM property.held_change h LEFT JOIN property.approval_request a ON a.id = h.approval_id
        WHERE h.kind=$1 AND h.record_id=$2 AND h.status='pending'`, [spec.kind, spec.recordId])).rows[0];
    if (waiting) {
      throw new BadRequestException(`A change to this ${spec.recordLabel ? `record (${spec.recordLabel})` : 'record'} is already waiting for approval under ${waiting.reference}. It has to be decided, or withdrawn, before another one can be made.`);
    }
    const actor = await this.authority.actorEmployee(c, user);
    if (!actor.id) {
      throw new BadRequestException('Your council approves this kind of change before it is made, and the request is routed from your position. Your sign-in is not linked to a staff profile, so it has nowhere to go. Ask an administrator to link your account to your employee record (People, Staff).');
    }
    const raised = await this.raiseWithin(c, council, user, {
      kind: spec.kind, title: spec.title, amount: spec.amount ?? null, requesterEmployeeId: actor.id, approverPositionId: spec.approverPositionId || null,
      detail: spec.detail || `${spec.summary} Raised by ${actor.name || 'an officer'}. Nothing changes until it is approved.`,
    });
    const h = (await c.query(
      `INSERT INTO property.held_change (kind, record_id, record_label, summary, before, after, amount, approval_id, raised_by)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9) RETURNING id`,
      [spec.kind, spec.recordId, spec.recordLabel || null, spec.summary, JSON.stringify(spec.before || {}),
       JSON.stringify(spec.after || {}), spec.amount ?? null, raised.result.id, user])).rows[0];
    return { result: { id: h.id, approvalId: raised.result.id, reference: raised.result.reference }, mail: raised.mail };
  }

  /** The change waiting on a record, if any, for a screen to say so. */
  async pendingChange(council: string, kind: string, recordId: string) {
    return (await this.tenant.query<any>(council,
      `SELECT h.id, h.summary, h.created_at AS "createdAt", a.reference, a.id AS "approvalId"
         FROM property.held_change h LEFT JOIN property.approval_request a ON a.id = h.approval_id
        WHERE h.kind=$1 AND h.record_id::text=$2 AND h.status='pending'`, [kind, recordId]))[0] || null;
  }

  /**
   * Withdraw a request: the person who raised it, or an officer with the
   * override permission, with a reason. Whatever it was holding (a journal,
   * a change) is withdrawn with it and never applied.
   */
  async withdraw(council: string, user: string | null, id: string, reason: string | undefined, perms: string[] = []) {
    const why = (reason || '').trim();
    if (!why) throw new BadRequestException('Please say why it is being withdrawn.');
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT * FROM property.approval_request WHERE id::text=$1 FOR UPDATE`, [id])).rows[0];
      if (!a) throw new NotFoundException('Approval not found');
      if (!['pending', 'returned'].includes(a.status)) throw new BadRequestException('That request has already been decided.');
      const actor = await this.authority.actorEmployee(c, user);
      const raiser = (!!user && a.created_by === user) || (!!actor.id && actor.id === a.requester_employee_id);
      if (!raiser && !hasPermission(perms, 'approvals.override')) throw new ForbiddenException('Only the officer who raised this request can withdraw it.');
      await this.withdrawWithin(c, a.id, user, why);
      await c.query(`UPDATE property.held_change SET status='withdrawn', decided_at=now() WHERE approval_id=$1 AND status='pending'`, [a.id]);
      await c.query(`UPDATE property.gl_journal SET approval_status='withdrawn' WHERE approval_id=$1 AND status='draft' AND approval_status='pending'`, [a.id]);
      return { ok: true, status: 'withdrawn' };
    });
  }

  /** Send the mail raiseWithin() prepared, once the caller has committed. */
  async sendRaised(council: string, mail: any[]) { await this.send(council, mail); }

  // ===========================================================================
  //  DECIDING
  // ===========================================================================

  /**
   * Approve, decline or return. Declining and returning need a reason. A
   * request with two steps stays pending after the first approval and moves
   * to the second approver, who must be a different person.
   */
  async decide(council: string, user: string | null, id: string, decision: Decision, note?: string,
      perms: string[] = [], opts: { quietMail?: boolean } = {}) {
    if (!['approved', 'declined', 'returned'].includes(decision)) throw new BadRequestException('Invalid decision');
    const why = (note || '').trim();
    if (decision === 'declined' && !why) throw new BadRequestException('Please add a reason when declining.');
    if (decision === 'returned' && !why) throw new BadRequestException('Please say what needs correcting. It is the only thing the person will be told.');
    const out = await this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT * FROM property.approval_request WHERE id::text=$1 FOR UPDATE`, [id])).rows[0];
      if (!a) throw new NotFoundException('Approval not found');
      if (a.status === 'returned') throw new BadRequestException('That request was returned for correction and is waiting for the person who raised it.');
      if (a.status !== 'pending') throw new BadRequestException('That request has already been decided.');
      const settings = await this.authority.settings(council, c);
      const actor = await this.authority.actorEmployee(c, user);

      /* ---- RAISING AND APPROVING ARE TWO PEOPLE (WP04.10) ----------------
         Only approving is refused. Declining or returning your own request
         is the same as withdrawing it, and stopping that helps nobody. */
      const raiser = (!!user && a.created_by === user) || (!!actor.id && actor.id === a.requester_employee_id);
      let decidedAs: 'approver' | 'raiser' = 'approver';
      /* A journal is the one case the council setting cannot relax: the
         preparer and the approver of a journal are two people (WP04.04). */
      if (decision === 'approved' && raiser && a.kind === 'journal') {
        throw new ForbiddenException('You prepared this journal, so somebody else has to approve it.');
      }
      if (decision === 'approved' && raiser) {
        if (settings.raiseAndApprove !== 'with_reason') {
          throw new ForbiddenException('You raised this request, so somebody else has to approve it. A council with one officer for this work can allow it, with a reason, in Approval Paths, Settings.');
        }
        if (!why) throw new ForbiddenException('You raised this request. Your council allows that, but only with a reason, so add one.');
        decidedAs = 'raiser';
      }
      if (decision === 'approved' && a.step > 1 && a.first_decided_by && a.first_decided_by === user) {
        throw new ForbiddenException('You gave the first approval. The second has to be a different person.');
      }

      /* ---- BY WHAT RIGHT -------------------------------------------------- */
      const amount = a.amount != null ? Number(a.amount) : null;
      const seats = actor.id ? await this.authority.positionsFor(c, actor.id, a.kind, amount) : [];
      const seat = seats.find((s) => s.positionId === a.approver_position_id);
      let via: Via; let seatTitle: string | null = null;
      if (seat) { via = seat.via; seatTitle = seat.title; }
      else if (hasPermission(perms, 'approvals.override')) {
        if (!why) {
          throw new ForbiddenException('This request is routed to somebody else. You can decide it as an override, outside the routing, but only with a reason, so add one.');
        }
        via = 'override';
      } else {
        const title = a.approver_position_id
          ? (await c.query(`SELECT title FROM property.position WHERE id=$1`, [a.approver_position_id])).rows[0]?.title : null;
        throw new ForbiddenException(actor.id
          ? `This request is routed to ${title || 'a position'}, and you do not hold that position, act in it, or have a delegation from it today.`
          : 'Your sign-in is not linked to a staff profile, so nothing can be routed to you. Ask an administrator to link your account to your employee record (People, Staff).');
      }
      const ev = async (action: string, extra: { to?: string | null; step?: number } = {}) => c.query(
        `INSERT INTO property.approval_event (approval_id, action, step, actor_user_id, actor_employee_id, actor_name, via, position_title, to_position_id, note)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [a.id, action, extra.step ?? a.step, user, actor.id, actor.name, via, seatTitle, extra.to || null,
         (decidedAs === 'raiser' ? `Raised and approved by the same officer: ${why}` : why) || null]);

      /* ---- FIRST OF TWO --------------------------------------------------- */
      if (decision === 'approved' && a.step < a.steps) {
        const toVerify = !!a.final_position_id && a.step + 1 === a.steps;
        const next = toVerify ? a.final_position_id : (a.second_position_id || await this.reportsTo(c, a.approver_position_id));
        /* Build 46: a timesheet with its approvals given now waits on payroll. */
        if (toVerify) await c.query(`UPDATE property.timesheet SET status='verifying', updated_at=now() WHERE approval_id=$1 AND status='submitted'`, [a.id]);
        const due = (await c.query(`SELECT due_days FROM property.approval_kind WHERE code=$1`, [a.kind])).rows[0]?.due_days || 3;
        await c.query(
          `UPDATE property.approval_request
              SET step = step + 1, approver_position_id = $2, first_decided_by = $3, first_decided_at = now(),
                  first_decided_via = $4, due_at = now() + make_interval(days => $5::int),
                  reminded_at = NULL, escalated_at = NULL, auto_chase = true, updated_at = now()
            WHERE id = $1`, [a.id, next, user, via, Number(due)]);
        await ev('approved_step', { to: next, step: a.step });
        const mail = opts.quietMail ? [] : await this.mailForApprover(c, council, a.id, 'second');
        const title = next ? (await c.query(`SELECT title FROM property.position WHERE id=$1`, [next])).rows[0]?.title : null;
        return { result: { ok: true, status: 'pending', step: a.step + 1, via, nextApprover: title || null }, mail };
      }

      /* ---- RETURNED FOR CORRECTION (WF-E4) -------------------------------- */
      if (decision === 'returned') {
        const hrForm = (await c.query(`SELECT 1 FROM property.hr_form_submission WHERE approval_id=$1 LIMIT 1`, [a.id])).rows[0];
        const variation = (await c.query(`SELECT 1 FROM property.contract_variation WHERE approval_id=$1 LIMIT 1`, [a.id])).rows[0];
        const journal = (await c.query(`SELECT 1 FROM property.gl_journal WHERE approval_id=$1 LIMIT 1`, [a.id])).rows[0]
          || (await c.query(`SELECT 1 FROM property.held_change WHERE approval_id=$1 LIMIT 1`, [a.id])).rows[0]
          || (await c.query(`SELECT 1 FROM property.access_review WHERE approval_id=$1 LIMIT 1`, [a.id])).rows[0];
        if (hrForm || variation || journal) {
          throw new BadRequestException(hrForm
            ? 'An HR form cannot be sent back to be edited, because what the employee signed is the record. Decline it with the reason, and they submit a new one.'
            : journal
              ? 'This cannot be sent back to be edited, because what was submitted is what would be applied. Decline it with the reason, and it is made again.'
              : 'A contract variation cannot be sent back to be edited, because the submitted variation is the record. Decline it with the reason, and the officer raises a further one.');
        }
        await c.query(
          `UPDATE property.approval_request
              SET status='returned', returned_at=now(), return_reason=$2, times_returned = times_returned + 1, updated_at=now()
            WHERE id=$1`, [a.id, why]);
        const sheets = await c.query(
          `UPDATE property.timesheet SET status='draft', returned_reason=$2, returned_at=now(), updated_at=now()
            WHERE approval_id=$1 AND status IN ('submitted','verifying')`, [a.id, why]);
        /* Build 46: a requisition returned for correction is a draft again. */
        await c.query(`UPDATE property.purchase_requisition SET status='draft', rejected_reason=$2, updated_at=now() WHERE approval_id=$1 AND status='submitted'`, [a.id, why]);
        await ev('returned');
        const mail = opts.quietMail ? [] : await this.mailForRequester(c, council, a.id, 'returned', why);
        return { result: { ok: true, status: 'returned', via, ...(sheets.rowCount ? { timesheetsReturned: sheets.rowCount } : {}) }, mail };
      }

      /* ---- FINAL ---------------------------------------------------------- */
      /* A journal held for approval posts now, as prepared, unless the period
         it is dated in has been closed since. Then nothing is approved: the
         approver is told, and the request stays where it is. */
      if (decision === 'approved') {
        const closed = (await c.query(
          `SELECT j.journal_number, p.name
             FROM property.gl_journal j
             JOIN property.gl_period p ON j.journal_date BETWEEN p.start_date AND p.end_date
            WHERE j.approval_id = $1 AND j.status = 'draft' AND p.status = 'closed'
            LIMIT 1`, [a.id])).rows[0];
        if (closed) {
          throw new BadRequestException(`Journal ${closed.journal_number} is dated in ${closed.name}, which has been closed since it was prepared. Reopen the period, or decline this and prepare the journal again in an open period.`);
        }
      }
      await c.query(
        `UPDATE property.approval_request
            SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4, decided_via=$5, decided_as=$6, updated_at=now()
          WHERE id=$1`,
        [a.id, decision, user, why || null, via, decidedAs]);
      await ev(decision);
      /* ----------------------------------------------------------------------
       * AND THE DECISION REACHES THE THING IT WAS ABOUT.
       *
       * A timesheet records the approval it raised (`timesheet.approval_id`).
       * Before this was written, a timesheet a manager had DECLINED stayed
       * 'submitted', and the pay run selects submitted and approved sheets, so
       * it was paid in full. Scoped to 'submitted' so a decision cannot reopen
       * a timesheet somebody has since reworked.
       * ------------------------------------------------------------------- */
      const sheets = await c.query(
        `UPDATE property.timesheet
            SET status = CASE WHEN $2 = 'approved' THEN 'approved' ELSE 'rejected' END,
                verified_by = CASE WHEN status = 'verifying' AND $2 = 'approved' THEN $3::uuid ELSE verified_by END,
                verified_at = CASE WHEN status = 'verifying' AND $2 = 'approved' THEN now() ELSE verified_at END,
                updated_at = now()
          WHERE approval_id = $1 AND status IN ('submitted','verifying') RETURNING id`,
        [a.id, decision, user]);
      /* The same for a contract variation. The contract's current value is
         maintained by a trigger from the variation table, so approving the
         variation is all that has to happen for the contract to be worth more. */
      const variations = await c.query(
        `UPDATE property.contract_variation
            SET state = CASE WHEN $2 = 'approved' THEN 'approved' ELSE 'declined' END,
                decided_at = now(), decided_by = $3, decision_note = $4, updated_by = $3
          WHERE approval_id = $1 AND state = 'submitted'`,
        [a.id, decision, user, why || null]);
      /* And a journal (with the reversal of an accrual, if it had one) posts or
         is set aside. Scoped to drafts still pending, so a decision cannot
         touch a journal that was withdrawn. */
      const journals = await c.query(
        `UPDATE property.gl_journal
            SET status = CASE WHEN $2 = 'approved' THEN 'posted' ELSE status END,
                approval_status = CASE WHEN $2 = 'approved' THEN 'approved' ELSE 'declined' END,
                approved_by = CASE WHEN $2 = 'approved' THEN $3 ELSE NULL END,
                approved_at = CASE WHEN $2 = 'approved' THEN now() ELSE NULL END,
                approved_via = CASE WHEN $2 = 'approved' THEN $4 ELSE NULL END,
                posted_at = CASE WHEN $2 = 'approved' THEN now() ELSE posted_at END
          WHERE approval_id = $1 AND status = 'draft' AND approval_status = 'pending'`,
        [a.id, decision, user, via]);
      /* And a held change is applied by the module that owns the record, or
         set aside. An applier that refuses (the record has moved on since)
         throws, and the whole decision is rolled back with it. */
      const held = (await c.query(`SELECT * FROM property.held_change WHERE approval_id=$1 AND status='pending' FOR UPDATE`, [a.id])).rows;
      for (const h of held) {
        if (decision === 'approved') {
          const fn = this.appliers.get(h.kind);
          if (!fn) throw new BadRequestException(`Nothing in this build knows how to apply a ${h.kind} change, so it cannot be approved.`);
          await fn(c, h, user);
          await c.query(`UPDATE property.held_change SET status='applied', decided_at=now(), applied_by=$2 WHERE id=$1`, [h.id, user]);
        } else {
          await c.query(`UPDATE property.held_change SET status='declined', decided_at=now() WHERE id=$1`, [h.id]);
        }
      }
      /* Build 46 (demo C1): a requisition raised through the engine is approved
         or declined by the decision on it. */
      await c.query(
        /* Build 59 (Changes v19): a declined requisition goes back to the requisitioner
           as a draft to amend, with the reason on it, rather than ending there. */
        `UPDATE property.purchase_requisition
            SET status = CASE WHEN $2 = 'approved' THEN 'approved' ELSE 'draft' END,
                rejected_at = CASE WHEN $2 = 'approved' THEN rejected_at ELSE now() END,
                rejected_by = CASE WHEN $2 = 'approved' THEN rejected_by ELSE $3::uuid END,
                times_rejected = times_rejected + CASE WHEN $2 = 'approved' THEN 0 ELSE 1 END,
                approved_by = CASE WHEN $2 = 'approved' THEN $3::uuid ELSE approved_by END,
                approved_at = CASE WHEN $2 = 'approved' THEN now() ELSE approved_at END,
                approved_via = CASE WHEN $2 = 'approved' THEN $4 ELSE approved_via END,
                approved_position = CASE WHEN $2 = 'approved' THEN $5 ELSE approved_position END,
                rejected_reason = CASE WHEN $2 = 'approved' THEN rejected_reason ELSE $6 END, updated_by = $3
          WHERE approval_id = $1 AND status = 'submitted'`, [a.id, decision, user, `approval ${a.reference}`, seatTitle, why || null]);
      /* An access review (WP04.19, WP04.22): approved means the access is
         right for what the person does now; declined means it needs to
         change, and a user administrator is shown it to act on. */
      await c.query(
        `UPDATE property.access_review
            SET status = CASE WHEN $2 = 'approved' THEN 'confirmed' ELSE 'change_needed' END,
                decided_at = now(), decided_by = $3, note = $4
          WHERE approval_id = $1 AND status = 'pending'`, [a.id, decision, user, why || null]);
      const mail = opts.quietMail ? [] : await this.mailForRequester(c, council, a.id, decision, why);
      return {
        result: {
          ok: true, status: decision, via,
          ...(journals.rowCount ? { journalsUpdated: journals.rowCount } : {}),
          ...(held.length ? { changesApplied: decision === 'approved' ? held.length : 0 } : {}),
          ...(decidedAs === 'raiser' ? { decidedAs: 'raiser' } : {}),
          ...(sheets.rowCount ? { timesheetsUpdated: sheets.rowCount } : {}),
          ...(variations.rowCount ? { variationsUpdated: variations.rowCount } : {}),
        },
        mail,
        approvedSheets: decision === 'approved' ? sheets.rows.map((r: any) => r.id as string) : [],
      };
    });
    await this.send(council, out.mail);
    let after: any = null;
    for (const fn of this.decidedListeners) { try { after = (await fn(council, user, id, decision)) || after; } catch { /* a follow-on never undoes the decision */ } }
    if (after && out.result && typeof out.result === 'object') Object.assign(out.result, after);
    const costed = await this.costApprovedSheets(council, user, (out as any).approvedSheets || []);
    return costed ? { ...out.result, labourCosted: costed } : out.result;
  }

  /** The person it was returned to sends it back, with what they changed. */
  async resubmit(council: string, user: string | null, id: string, note?: string, perms: string[] = []) {
    const out = await this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT * FROM property.approval_request WHERE id::text=$1 FOR UPDATE`, [id])).rows[0];
      if (!a) throw new NotFoundException('Approval not found');
      if (a.status !== 'returned') throw new BadRequestException('Only a request that was returned for correction can be resubmitted.');
      const actor = await this.authority.actorEmployee(c, user);
      const raiser = (!!user && a.created_by === user) || (!!actor.id && actor.id === a.requester_employee_id);
      if (!raiser && !hasPermission(perms, 'approvals.override')) {
        throw new ForbiddenException('Only the person who raised this request, or the person it is for, can resubmit it.');
      }
      const timesheet = (await c.query(`SELECT id FROM property.timesheet WHERE approval_id=$1 LIMIT 1`, [a.id])).rows[0];
      if (timesheet) {
        throw new BadRequestException('This is a timesheet. Fix it on the timesheet and submit it again from there, and it comes back to this same request with its history.');
      }
      await this.reopen(c, a, user, actor, note);
      const mail = await this.mailForApprover(c, council, a.id, 'resubmitted');
      return { result: { ok: true, status: 'pending', step: 1 }, mail };
    });
    await this.send(council, out.mail);
    return out.result;
  }

  /** Put a returned request back to its first approver, keeping its history. */
  private async reopen(c: PoolClient, a: any, user: string | null, actor: { id: string | null; name: string | null }, note?: string) {
    const due = (await c.query(`SELECT due_days FROM property.approval_kind WHERE code=$1`, [a.kind])).rows[0]?.due_days || 3;
    const first = a.first_position_id || a.approver_position_id;
    await c.query(
      `UPDATE property.approval_request
          SET status='pending', step=1, auto_chase=true, approver_position_id=$2, first_decided_by=NULL, first_decided_at=NULL,
              first_decided_via=NULL, due_at = now() + make_interval(days => $3::int),
              reminded_at=NULL, escalated_at=NULL, escalated_from_position_id=NULL, updated_at=now()
        WHERE id=$1`, [a.id, first, Number(due)]);
    await c.query(
      `INSERT INTO property.approval_event (approval_id, action, step, actor_user_id, actor_employee_id, actor_name, to_position_id, note)
       VALUES ($1,'resubmitted',1,$2,$3,$4,$5,$6)`,
      [a.id, user, actor.id, actor.name, first, (note || '').trim() || null]);
  }

  /** Used by the timesheet module: a returned sheet resubmitted reopens the same request. */
  async reopenForTimesheet(c: PoolClient, approvalId: string, user: string | null): Promise<boolean> {
    const a = (await c.query(`SELECT * FROM property.approval_request WHERE id=$1 FOR UPDATE`, [approvalId])).rows[0];
    if (!a || a.status !== 'returned') return false;
    const actor = await this.authority.actorEmployee(c, user);
    await this.reopen(c, a, user, actor, 'Timesheet corrected and submitted again.');
    return true;
  }

  // ===========================================================================
  //  BULK (WF-E6): the clean ones together, the exceptions held back
  // ===========================================================================

  async bulkApprove(council: string, user: string | null, ids: string[], note: string | undefined, perms: string[]) {
    if (!Array.isArray(ids) || !ids.length) throw new BadRequestException('Choose the requests to approve.');
    if (ids.length > 200) throw new BadRequestException('Approve at most 200 at a time.');
    const approved: any[] = []; const held: any[] = [];
    const facts = await this.tenant.query<any>(council,
      `SELECT a.id::text, a.reference, a.kind, a.amount, a.times_returned, k.bulk_hold_over,
              EXISTS (SELECT 1 FROM property.timesheet t JOIN property.timesheet_entry te ON te.timesheet_id = t.id
                       WHERE t.approval_id = a.id AND extract(dow FROM te.work_date) IN (0,6)
                         AND coalesce(te.end_min,0) - coalesce(te.start_min,0) - coalesce(te.break_min,0) > 0) AS weekend,
              coalesce((SELECT sum(greatest(coalesce(te.end_min,0) - coalesce(te.start_min,0) - coalesce(te.break_min,0), 0))
                          FROM property.timesheet t JOIN property.timesheet_entry te ON te.timesheet_id = t.id
                         WHERE t.approval_id = a.id), 0) / 60.0 AS hours
         FROM property.approval_request a
         LEFT JOIN property.approval_kind k ON k.code = a.kind
        WHERE a.id::text = ANY($1::text[])`, [ids.map(String)]);
    const byId = new Map(facts.map((f: any) => [f.id, f]));
    for (const id of ids.map(String)) {
      const f: any = byId.get(id);
      if (!f) { held.push({ id, reference: null, reason: 'Not found.' }); continue; }
      const reason =
        f.bulk_hold_over != null && f.amount != null && Number(f.amount) >= Number(f.bulk_hold_over)
          ? `At or over $${Number(f.bulk_hold_over).toLocaleString('en-AU')}, which this council has said is looked at one at a time.`
        : f.weekend ? 'Has weekend hours, which attract penalty rates. Look at it on its own.'
        : Number(f.hours) > 38 ? `Has ${Number(f.hours).toFixed(1)} hours, which is overtime. Look at it on its own.`
        : Number(f.times_returned) > 0 ? 'Was returned for correction before. Check the correction on its own.'
        : null;
      if (reason) { held.push({ id, reference: f.reference, reason }); continue; }
      try {
        const r: any = await this.decide(council, user, id, 'approved', note, perms);
        approved.push({ id, reference: f.reference, status: r.status, step: r.step || null });
      } catch (e: any) {
        held.push({ id, reference: f.reference, reason: e?.response?.message || e?.message || 'Could not be approved.' });
      }
    }
    return { approved, held };
  }

  // ===========================================================================
  //  THE COUNCIL'S PATHS (WP04.12, WF-E1)
  // ===========================================================================

  async kinds(council: string) {
    return this.tenant.query<any>(council,
      `SELECT k.code, k.label, k.is_active AS "isActive", k.is_system AS "isSystem",
              k.route_rule AS "routeRule", k.route_position_id AS "routePositionId", rp.title AS "routePositionTitle",
              k.second_over AS "secondOver", k.second_rule AS "secondRule", k.second_position_id AS "secondPositionId",
              sp.title AS "secondPositionTitle",
              k.due_days AS "dueDays", k.remind_before_hours AS "remindBeforeHours",
              k.escalate_after_days AS "escalateAfterDays", k.escalate_rule AS "escalateRule",
              k.escalate_position_id AS "escalatePositionId", ep.title AS "escalatePositionTitle",
              k.bulk_hold_over AS "bulkHoldOver",
              k.structure_id AS "structureId", ks.name AS "structureName", k.allow_nominate AS "allowNominate",
              k.final_position_id AS "finalPositionId", fp.title AS "finalPositionTitle", k.final_label AS "finalLabel",
              (SELECT count(*)::int FROM property.approval_request a WHERE a.kind = k.code AND a.status = 'pending') AS "pending"
         FROM property.approval_kind k
         LEFT JOIN property.org_structure ks ON ks.id = k.structure_id
         LEFT JOIN property.position fp ON fp.id = k.final_position_id
         LEFT JOIN property.position rp ON rp.id = k.route_position_id
         LEFT JOIN property.position sp ON sp.id = k.second_position_id
         LEFT JOIN property.position ep ON ep.id = k.escalate_position_id
        ORDER BY k.is_system DESC, k.label`);
  }

  async saveKind(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(code)) throw new BadRequestException('A code is lower-case letters, digits and underscores, starting with a letter, for example plant_requisition.');
    const label = String(dto?.label || '').trim();
    if (!label) throw new BadRequestException('Give the kind a name people will recognise.');
    const route = dto.routeRule || 'manager';
    if (!['manager', 'position', 'purchase_limit'].includes(route)) throw new BadRequestException('The first approver is the manager, a named position, or by purchase limit.');
    if (route === 'position' && !dto.routePositionId) throw new BadRequestException('Choose the position this kind goes to.');
    const num = (v: any) => (v === null || v === undefined || v === '' ? null : Number(v));
    const second = dto.secondRule || 'next_level';
    if (!['next_level', 'position'].includes(second)) throw new BadRequestException('The second approver is the next level up or a named position.');
    if (second === 'position' && num(dto.secondOver) != null && !dto.secondPositionId) throw new BadRequestException('Choose the position that gives the second approval.');
    const esc = dto.escalateRule || 'next_level';
    if (!['next_level', 'position'].includes(esc)) throw new BadRequestException('Escalation goes to the next level up or a named position.');
    if (esc === 'position' && num(dto.escalateAfterDays) != null && !dto.escalatePositionId) throw new BadRequestException('Choose the position overdue requests escalate to.');
    const dueDays = num(dto.dueDays) ?? 3;
    if (!Number.isInteger(dueDays) || dueDays < 1 || dueDays > 60) throw new BadRequestException('Days to decide is between 1 and 60.');
    const escDays = num(dto.escalateAfterDays);
    if (escDays != null && (!Number.isInteger(escDays) || escDays < 0 || escDays > 60)) throw new BadRequestException('Escalate after is between 0 and 60 days past due, or blank for never.');
    const remind = num(dto.remindBeforeHours) ?? 24;
    if (!Number.isInteger(remind) || remind < 0 || remind > 336) throw new BadRequestException('The reminder is between 0 and 336 hours before it is due.');
    for (const [k, v] of [['second approval threshold', num(dto.secondOver)], ['bulk limit', num(dto.bulkHoldOver)]] as const) {
      if (v != null && (!Number.isFinite(v) || v < 0)) throw new BadRequestException(`The ${k} is an amount of zero or more, or blank.`);
    }
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.approval_kind (code, label, is_active, route_rule, route_position_id, second_over, second_rule,
              second_position_id, due_days, remind_before_hours, escalate_after_days, escalate_rule, escalate_position_id,
              bulk_hold_over, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now())
       ON CONFLICT (code) DO UPDATE SET label=EXCLUDED.label, is_active=EXCLUDED.is_active, route_rule=EXCLUDED.route_rule,
              route_position_id=EXCLUDED.route_position_id, second_over=EXCLUDED.second_over, second_rule=EXCLUDED.second_rule,
              second_position_id=EXCLUDED.second_position_id, due_days=EXCLUDED.due_days,
              remind_before_hours=EXCLUDED.remind_before_hours, escalate_after_days=EXCLUDED.escalate_after_days,
              escalate_rule=EXCLUDED.escalate_rule, escalate_position_id=EXCLUDED.escalate_position_id,
              bulk_hold_over=EXCLUDED.bulk_hold_over, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [code, label, dto.isActive !== false, route, route === 'position' ? dto.routePositionId : null,
       num(dto.secondOver), second, second === 'position' ? dto.secondPositionId || null : null,
       dueDays, remind, escDays, esc, esc === 'position' ? dto.escalatePositionId || null : null,
       num(dto.bulkHoldOver), user]));
    /* Build 46: the structure the kind follows, nomination and the verification step. */
    if (dto.structureId !== undefined || dto.allowNominate !== undefined || dto.finalPositionId !== undefined || dto.finalLabel !== undefined) {
      await this.tenant.withUser(council, user, (c) => c.query(
        `UPDATE property.approval_kind SET structure_id = CASE WHEN $2 THEN $3::uuid ELSE structure_id END, allow_nominate = COALESCE($4, allow_nominate),
                final_position_id = CASE WHEN $5 THEN $6::uuid ELSE final_position_id END, final_label = CASE WHEN $7 THEN $8 ELSE final_label END WHERE code=$1`,
        [code, dto.structureId !== undefined, dto.structureId || null, typeof dto.allowNominate === 'boolean' ? dto.allowNominate : null,
         dto.finalPositionId !== undefined, dto.finalPositionId || null, dto.finalLabel !== undefined, dto.finalLabel ? String(dto.finalLabel).slice(0, 80) : null]));
    }
    return (await this.kinds(council)).find((k: any) => k.code === code);
  }

  // ===========================================================================
  //  PLANNED DELEGATIONS (WF-E5)
  // ===========================================================================

  async delegations(council: string, user: string | null, scope: string | undefined, perms: string[]) {
    const emp = await this.myEmployeeId(council, user);
    const all = scope === 'all' && hasPermission(perms, 'approvals.configure');
    if (!all && !emp) return [];
    return this.tenant.query<any>(council,
      `SELECT d.id, d.from_employee_id AS "fromEmployeeId", d.to_employee_id AS "toEmployeeId",
              trim(coalesce(f.preferred_name, f.first_name) || ' ' || f.last_name) AS "fromName", fp.title AS "fromPosition",
              trim(coalesce(t.preferred_name, t.first_name) || ' ' || t.last_name) AS "toName", tp.title AS "toPosition",
              d.starts_on::text AS "startsOn", d.ends_on::text AS "endsOn", d.kinds, d.max_amount AS "maxAmount",
              d.reason, d.created_at AS "createdAt", d.revoked_at AS "revokedAt",
              (d.revoked_at IS NULL AND CURRENT_DATE BETWEEN d.starts_on AND d.ends_on) AS "inForce",
              CASE WHEN d.revoked_at IS NOT NULL THEN 'revoked'
                   WHEN CURRENT_DATE > d.ends_on THEN 'ended'
                   WHEN CURRENT_DATE < d.starts_on THEN 'planned'
                   ELSE 'in_force' END AS "state"
         FROM property.approval_delegation d
         JOIN property.employee f ON f.id = d.from_employee_id
         JOIN property.employee t ON t.id = d.to_employee_id
         LEFT JOIN property.position fp ON fp.id = f.position_id
         LEFT JOIN property.position tp ON tp.id = t.position_id
        WHERE ($1::boolean OR d.from_employee_id = $2::uuid OR d.to_employee_id = $2::uuid)
        ORDER BY d.starts_on DESC, d.created_at DESC
        LIMIT 500`, [all, emp]);
  }

  async createDelegation(council: string, user: string | null, dto: any, perms: string[]) {
    return this.tenant.withUser(council, user, async (c) => {
      const me = await this.authority.actorEmployee(c, user);
      const from = dto?.fromEmployeeId || me.id;
      if (!from) throw new BadRequestException('Your sign-in is not linked to a staff profile, so there is nothing of yours to delegate.');
      if (from !== me.id && !hasPermission(perms, 'approvals.configure')) {
        throw new ForbiddenException('You can delegate your own approvals. Setting up a delegation for somebody else needs the approval paths permission.');
      }
      const to = dto?.toEmployeeId;
      if (!to) throw new BadRequestException('Choose who will decide the approvals.');
      if (to === from) throw new BadRequestException('A delegation is to somebody else.');
      const people = (await c.query(
        `SELECT id::text, status, position_id FROM property.employee WHERE id::text = ANY($1::text[])`, [[String(from), String(to)]])).rows;
      const toRow = people.find((p: any) => p.id === to); const fromRow = people.find((p: any) => p.id === from);
      if (!fromRow || !toRow) throw new BadRequestException('One of those staff members could not be found.');
      if (toRow.status === 'terminated') throw new BadRequestException('That staff member has left.');
      if (!fromRow.position_id) throw new BadRequestException('The person delegating does not hold a position, so they have no approvals to hand over.');
      const starts = String(dto?.startsOn || ''); const ends = String(dto?.endsOn || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(starts) || !/^\d{4}-\d{2}-\d{2}$/.test(ends)) throw new BadRequestException('Give the first and last day, as dates.');
      if (ends < starts) throw new BadRequestException('The last day is before the first.');
      const kinds = Array.isArray(dto?.kinds) && dto.kinds.length ? dto.kinds.map(String) : null;
      if (kinds) {
        const known = (await c.query(`SELECT code FROM property.approval_kind WHERE code = ANY($1)`, [kinds])).rows.map((r: any) => r.code);
        const bad = kinds.filter((k: string) => !known.includes(k));
        if (bad.length) throw new BadRequestException(`Not an approval kind: ${bad.join(', ')}.`);
      }
      const max = dto?.maxAmount === undefined || dto?.maxAmount === null || dto?.maxAmount === '' ? null : Number(dto.maxAmount);
      if (max != null && (!Number.isFinite(max) || max < 0)) throw new BadRequestException('The ceiling is an amount of zero or more, or blank for the delegator\'s own limit.');
      const r = await c.query(`SELECT ($1::date + 366) >= $2::date AS ok`, [starts, ends]);
      if (!r.rows[0]?.ok) throw new BadRequestException('A delegation runs for at most a year.');
      const ins = await c.query(
        `INSERT INTO property.approval_delegation (from_employee_id, to_employee_id, starts_on, ends_on, kinds, max_amount, reason, created_by)
         VALUES ($1,$2,$3::date,$4::date,$5,$6,$7,$8) RETURNING id`,
        [from, to, starts, ends, kinds, max, (dto?.reason || '').trim() || null, user]);
      return { id: ins.rows[0].id };
    });
  }

  async revokeDelegation(council: string, user: string | null, id: string, perms: string[]) {
    return this.tenant.withUser(council, user, async (c) => {
      const d = (await c.query(`SELECT * FROM property.approval_delegation WHERE id::text=$1`, [id])).rows[0];
      if (!d) throw new NotFoundException('Delegation not found');
      const me = await this.authority.actorEmployee(c, user);
      if (d.from_employee_id !== me.id && !hasPermission(perms, 'approvals.configure')) {
        throw new ForbiddenException('Only the person who delegated, or an officer with the approval paths permission, can end a delegation.');
      }
      if (d.revoked_at) return { ok: true, alreadyRevoked: true };
      await c.query(`UPDATE property.approval_delegation SET revoked_at=now(), revoked_by=$2 WHERE id=$1`, [d.id, user]);
      return { ok: true };
    });
  }

  // ===========================================================================
  //  REMINDERS AND ESCALATION (WF-E2, WF-E3), on the maintenance tick
  // ===========================================================================

  async sweep(council: string): Promise<{ reminded: number; escalated: number; timesheetReminders?: number }> {
    const out = await this.tenant.withUser(council, null, async (c) => {
      const lock = (await c.query(`SELECT pg_try_advisory_xact_lock(hashtext('approvals.sweep')) AS ok`)).rows[0];
      if (!lock?.ok) return { counts: { reminded: 0, escalated: 0, timesheetReminders: 0 }, mail: [] as Mail[] };
      const mail: Mail[] = [];
      /* ESCALATION FIRST, so a request that is both overdue past its limit and
         unreminded goes to the next level rather than reminding the person
         who has not acted. */
      const late = (await c.query(
        `SELECT a.id, a.approver_position_id::text AS approver, a.kind, k.escalate_rule, k.escalate_position_id::text AS esc_pos,
                k.due_days, p.reports_to_id::text AS up
           FROM property.approval_request a
           JOIN property.approval_kind k ON k.code = a.kind
           LEFT JOIN property.position p ON p.id = a.approver_position_id
          WHERE a.status = 'pending' AND a.auto_chase AND a.escalated_at IS NULL AND k.escalate_after_days IS NOT NULL
            AND a.due_at IS NOT NULL AND a.due_at + make_interval(days => k.escalate_after_days) <= now()
          ORDER BY a.due_at LIMIT 200 FOR UPDATE OF a SKIP LOCKED`)).rows;
      let escalated = 0;
      for (const a of late) {
        const to = a.escalate_rule === 'position' ? a.esc_pos : a.up;
        if (!to || to === a.approver) {
          // Nowhere higher to go. Marked, so it is not looked at every minute.
          await c.query(`UPDATE property.approval_request SET escalated_at = now() WHERE id=$1`, [a.id]);
          continue;
        }
        await c.query(
          `UPDATE property.approval_request
              SET escalated_from_position_id = approver_position_id, approver_position_id = $2, escalated_at = now(),
                  due_at = now() + make_interval(days => $3::int), reminded_at = NULL, updated_at = now()
            WHERE id = $1`, [a.id, to, Number(a.due_days || 3)]);
        await c.query(
          `INSERT INTO property.approval_event (approval_id, action, actor_name, to_position_id, note)
           VALUES ($1,'escalated','iConciergeCRM',$2,'Not decided by the escalation date, so it went to the next approver.')`, [a.id, to]);
        mail.push(...await this.mailForApprover(c, council, a.id, 'escalated'));
        escalated++;
      }
      const due = (await c.query(
        `SELECT a.id FROM property.approval_request a
           JOIN property.approval_kind k ON k.code = a.kind
          WHERE a.status = 'pending' AND a.auto_chase AND a.reminded_at IS NULL AND a.due_at IS NOT NULL
            AND a.due_at - make_interval(hours => k.remind_before_hours) <= now()
          ORDER BY a.due_at LIMIT 500 FOR UPDATE OF a SKIP LOCKED`)).rows;
      for (const a of due) {
        await c.query(`UPDATE property.approval_request SET reminded_at = now() WHERE id=$1`, [a.id]);
        await c.query(`INSERT INTO property.approval_event (approval_id, action, actor_name) VALUES ($1,'reminded','iConciergeCRM')`, [a.id]);
        mail.push(...await this.mailForApprover(c, council, a.id, 'reminder'));
      }
      /* STAFF WHO HAVE NOT SUBMITTED THIS WEEK'S TIMESHEET (WF-E2). From the
         council's chosen number of hours before the week ends, everybody paid
         from a timesheet who has not submitted one for this week is emailed,
         once. The week ends on the council's chosen day; this week's ending is
         today or the next such day. */
      let timesheets = 0;
      const ts = (await this.authority.settings(council, c)).timesheetReminder;
      if (ts) {
        const due2 = (await c.query(
          `WITH wk AS (SELECT (current_date + ((($1::int - extract(dow FROM current_date)::int) + 7) % 7))::date AS week_ending)
           SELECT e.id, wk.week_ending::text AS week_ending, lower(coalesce(e.email, u.email)) AS email,
                  coalesce(e.preferred_name, e.first_name) AS first_name
             FROM property.employee e
             CROSS JOIN wk
             LEFT JOIN platform.app_user u ON u.id = e.app_user_id
            WHERE e.status = 'active' AND coalesce(e.pay_basis, 'timesheet') = 'timesheet'
              AND coalesce(e.email, u.email) IS NOT NULL
              AND now() >= (wk.week_ending + 1)::timestamp - make_interval(hours => $2::int)
              AND NOT EXISTS (SELECT 1 FROM property.timesheet t WHERE t.employee_id = e.id AND t.week_ending = wk.week_ending AND t.status IN ('submitted','approved'))
              AND NOT EXISTS (SELECT 1 FROM property.timesheet_reminder r WHERE r.employee_id = e.id AND r.week_ending = wk.week_ending)
            LIMIT 2000`, [ts.weekEndsOn, ts.hoursBefore])).rows;
        for (const e of due2) {
          await c.query(`INSERT INTO property.timesheet_reminder (employee_id, week_ending) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [e.id, e.week_ending]);
          const [y, m, d] = e.week_ending.split('-');
          mail.push({
            to: e.email,
            subject: `Your timesheet for the week ending ${d}/${m}/${y}`,
            text: `Hi ${e.first_name || 'there'}\n\nYour timesheet for the week ending ${d}/${m}/${y} has not been submitted yet. Please submit it in iConciergeCRM (My Workspace, Timesheets) so it can be approved before the pay run.\n\nIf you have already sent it to your manager another way, you can ignore this.\n\nLGERP`,
            dedupeKey: `timesheet-reminder:${e.id}:${e.week_ending}`,
          });
          timesheets++;
        }
      }
      return { counts: { reminded: due.length, escalated, timesheetReminders: timesheets }, mail };
    });
    await this.send(council, out.mail);
    return out.counts;
  }

  // ===========================================================================
  //  NOTIFICATIONS (WF-E7): email to whoever can act, and to the requester
  // ===========================================================================

  /** Everybody who can decide in this seat today, with an email address. */
  private async approverEmails(c: PoolClient, positionId: string | null): Promise<string[]> {
    if (!positionId) return [];
    const rows = (await c.query(
      `SELECT DISTINCT lower(coalesce(e.email, u.email)) AS email
         FROM property.employee e
         LEFT JOIN platform.app_user u ON u.id = e.app_user_id
        WHERE e.status = 'active' AND (
              e.position_id = $1
           OR e.position_id = (SELECT acting_delegate_position_id FROM property.position WHERE id=$1
                                AND NOT EXISTS (SELECT 1 FROM property.employee h WHERE h.position_id=$1 AND h.status='active'))
           OR e.id IN (SELECT h.acting_employee_id FROM property.employee h
                        WHERE h.position_id = $1 AND h.acting_employee_id IS NOT NULL
                          AND coalesce(h.acting_from, CURRENT_DATE) <= CURRENT_DATE AND coalesce(h.acting_to, CURRENT_DATE) >= CURRENT_DATE)
           OR e.id IN (SELECT d.to_employee_id FROM property.approval_delegation d JOIN property.employee h ON h.id = d.from_employee_id
                        WHERE h.position_id = $1 AND d.revoked_at IS NULL AND CURRENT_DATE BETWEEN d.starts_on AND d.ends_on))
          AND coalesce(e.email, u.email) IS NOT NULL`, [positionId])).rows;
    return rows.map((r: any) => r.email).filter(Boolean);
  }

  private async mailForApprover(c: PoolClient, council: string, id: string, why: 'raised' | 'second' | 'resubmitted' | 'escalated' | 'reminder'): Promise<Mail[]> {
    const s = await this.authority.settings(council, c);
    if (!s.notifyByEmail) return [];
    const a = (await c.query(
      `SELECT a.reference, a.title, a.amount, a.due_at, a.step, a.steps, a.approver_position_id, k.label
         FROM property.approval_request a LEFT JOIN property.approval_kind k ON k.code = a.kind WHERE a.id=$1`, [id])).rows[0];
    if (!a) return [];
    const to = await this.approverEmails(c, a.approver_position_id);
    if (!to.length) return [];
    const head = {
      raised: 'is waiting for your approval',
      second: 'has had its first approval and needs yours as the second',
      resubmitted: 'was corrected and sent back for your approval',
      escalated: 'was not decided in time and has come to you',
      reminder: 'is due for a decision',
    }[why];
    const due = a.due_at ? new Date(a.due_at).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' }) : null;
    const text = [
      `${a.label || 'Approval'} ${a.reference} ${head}.`,
      '', a.title,
      a.amount != null ? `Amount: $${Number(a.amount).toLocaleString('en-AU', { minimumFractionDigits: 2 })}` : null,
      a.steps > 1 ? `Step ${a.step} of ${a.steps}.` : null,
      due ? `Due: ${due}.` : null,
      '', 'Open Approvals in iConciergeCRM to decide it.',
    ].filter((x) => x !== null).join('\n');
    await c.query(`INSERT INTO property.approval_event (approval_id, action, actor_name, note) VALUES ($1,'notified','iConciergeCRM',$2)`,
      [id, `Emailed ${to.length} approver${to.length === 1 ? '' : 's'} (${why}).`]);
    const stamp = Math.floor(Date.now() / 60000);
    return to.map((addr) => ({ to: addr, subject: `${a.reference}: ${a.title}`.slice(0, 180), text, dedupeKey: `approval:${id}:${why}:${a.step}:${addr}:${stamp}` }));
  }

  private async mailForRequester(c: PoolClient, council: string, id: string, what: Decision, why: string): Promise<Mail[]> {
    const s = await this.authority.settings(council, c);
    if (!s.notifyByEmail) return [];
    const a = (await c.query(
      `SELECT a.reference, a.title, lower(coalesce(e.email, eu.email, u.email)) AS email
         FROM property.approval_request a
         LEFT JOIN property.employee e ON e.id = a.requester_employee_id
         LEFT JOIN platform.app_user eu ON eu.id = e.app_user_id
         LEFT JOIN platform.app_user u ON u.id = a.created_by
        WHERE a.id=$1`, [id])).rows[0];
    if (!a?.email) return [];
    const head = { approved: 'was approved', declined: 'was declined', returned: 'was returned to you for correction' }[what];
    const lines: string[] = [`${a.reference}, ${a.title}, ${head}.`];
    if (why) lines.push('', what === 'returned' ? `What needs correcting: ${why}` : `The note: ${why}`);
    if (what === 'returned') lines.push('', 'Make the correction and submit it again. It keeps its reference and its history.');
    /* Build 59: a declined requisition is back with the requisitioner to amend. */
    if (what === 'declined' && (await c.query(`SELECT 1 FROM property.purchase_requisition WHERE approval_id=$1`, [id])).rowCount) lines.push('', 'The requisition is back with you as a draft. Amend it and submit it again.');
    await c.query(`INSERT INTO property.approval_event (approval_id, action, actor_name, note) VALUES ($1,'notified','iConciergeCRM',$2)`,
      [id, `Emailed the requester (${what}).`]);
    const stamp = Math.floor(Date.now() / 60000);
    return [{ to: a.email, subject: `${a.reference} ${head}`.slice(0, 180), text: lines.join('\n'), dedupeKey: `approval:${id}:${what}:${stamp}` }];
  }

  private async send(council: string, mail: Mail[]) {
    for (const m of mail || []) {
      try {
        const esc = m.text.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[ch]);
        await this.email.sendQueued(council,
          { to: m.to, subject: m.subject, text: m.text, html: `<pre style="font:15px/1.55 Arial,sans-serif;white-space:pre-wrap">${esc}</pre>` },
          { dedupeKey: m.dedupeKey });
      } catch (e: any) {
        // A notice that could not be queued must not undo a decision that was made.
        this.log.warn(`Approval email to ${m.to} not queued: ${e?.message || e}`);
      }
      /* WF-E7: and a push to the same person's devices, if they have turned
         notifications on. The subject line only: the detail is behind the
         sign-in, not on a lock screen. */
      try {
        await this.push.sendToStaffEmail(council, m.to, {
          v: 1, title: m.subject.slice(0, 120), body: 'Open Approvals in iConciergeCRM to see it.',
          tag: `lgerp-approval-${String(m.dedupeKey || '').slice(0, 60)}`, screen: 'approvals',
        });
      } catch (e: any) {
        this.log.warn(`Approval push to ${m.to} not sent: ${e?.message || e}`);
      }
    }
  }
}
