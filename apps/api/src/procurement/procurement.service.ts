import { resolveTracking, saveTracking, trackingOf } from '../finance/tracking';
import { Injectable, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { resolveAccountString } from '../finance/account-string';
import { ApprovalAuthorityService } from '../org/approval-authority.service';
import { ApprovalsService } from '../org/approvals.service';
import { PoDocumentsService } from './po-documents.service';
import { OnModuleInit, Optional } from '@nestjs/common';
import { hasPermission } from '../auth/auth.decorators';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { ApService } from '../ap/ap.service';
import { JobCostingService } from '../jobcosting/jobcosting.service';
import { ContractsService } from '../contracts/contracts.service';
import { RegisterCount } from '../common/register-cap';

import { round2 } from '../common/money';
/* =============================================================================
 * ProcurementService — the spend-control chain:
 *   Requisition → Purchase Order → Goods Receipt → 3-way match → AP bill.
 *
 * GL commitment accounting: approving a PO reserves budget by writing a
 * gl_commitment per line (budget-vs-actual already subtracts open commitments),
 * and the commitment is liquidated as matched invoices post the real expense.
 * ===========================================================================*/

const GST_RATE = 0.10;
/* The row ceilings the tender and contract registers apply, named once so each
   list read and the count endpoint beside it cannot drift apart. */
const TENDERS_CAP = 500;
const CONTRACTS_CAP = 500;

@Injectable()
export class ProcurementService implements OnModuleInit {
  constructor(
    private readonly tenant: TenantService,
    private readonly finance: FinanceService,
    private readonly ap: ApService,
    /* THE JOB BUDGET CHECK (F219). A purchase order line can now carry a job, so
       approving one has to be able to say that it would take that job over its
       budget. The check lives in the job costing module because the arithmetic
       (budget less actual less open commitments, over the job's whole subtree)
       is the same one its screens report, and two implementations of that would
       eventually disagree in front of an approver. */
    private readonly jobCosting: JobCostingService,
    /* WHO MAY APPROVE, read from the organisation chart (M01 block 2). */
    private readonly authority: ApprovalAuthorityService,
    /* WP05.25: a supplier's insurances and licences are checked when an order
       against it is approved, from the contractor compliance register. */
    private readonly contracts: ContractsService,
    /* Build 46 (demo C1, C2): a submitted requisition raises its approval in the engine. */
    @Optional() private readonly approvals?: ApprovalsService,
    @Optional() private readonly docs?: PoDocumentsService,
  ) {}

  onModuleInit() {
    /* Build 48: an order sent through Approvals is approved when its request is. */
    this.approvals?.onDecided((council, user, approvalId, decision) => this.onPurchaseOrderDecided(council, user, approvalId, decision));
    /* C2: an approved requisition can become an approved order by itself. */
    this.approvals?.onDecided(async (council, user, approvalId, decision) => {
      if (decision !== 'approved') return null;
      const [r] = await this.tenant.query<any>(council, `SELECT id, req_number, suggested_creditor_id, COALESCE(requested_by, created_by) AS raiser FROM property.purchase_requisition WHERE approval_id::text=$1 OR approval_id = (SELECT id FROM property.approval_request WHERE reference=$1 LIMIT 1)`, [approvalId]).catch(() => [] as any[]);
      if (!r) return null;
      const cfg = await this.settings(council);
      if (!cfg.autoPoOnApproval) return { requisitionApproved: r.req_number };
      if (!r.suggested_creditor_id) return { requisitionApproved: r.req_number, purchaseOrderNote: 'No supplier was suggested on the requisition, so it waits for a buyer to raise the order.' };
      try {
        /* The order is the requisitioner's, raised from their requisition, so the
           officer who approved the requisition approves the order as a second person. */
        const po = await this.convertRequisitionToPo(council, r.raiser || user, r.id, {});
        try { await this.approvePurchaseOrder(council, user, po.id, { reason: 'Approved with requisition ' + r.req_number }, []); return { requisitionApproved: r.req_number, purchaseOrder: po.poNumber, purchaseOrderStatus: 'approved' }; }
        catch (e: any) { return { requisitionApproved: r.req_number, purchaseOrder: po.poNumber, purchaseOrderStatus: 'draft', purchaseOrderNote: String(e?.message || e) }; }
      } catch (e: any) { return { requisitionApproved: r.req_number, purchaseOrderNote: String(e?.message || e) }; }
    });
  }

  /**
   * The cost centre's budget for the year against what the requisition asks
   * for: budget less actual less open commitments. A sentence for the
   * approver when the requisition is over, otherwise null. It warns; it does
   * not stop (Block over budget still stops an order, at the order).
   */
  async budgetWarning(c: any, reqId: string): Promise<string | null> {
    const lines = (await c.query(
      `SELECT COALESCE(l.cost_centre_id, r.cost_centre_id) AS cc, sum(l.line_total) AS amt FROM property.purchase_requisition_line l
         JOIN property.purchase_requisition r ON r.id=l.requisition_id WHERE l.requisition_id=$1 GROUP BY 1`, [reqId])).rows;
    const fy = (await c.query(`SELECT id, start_date, end_date FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
    if (!fy) return null;
    const out: string[] = [];
    for (const l of lines) {
      if (!l.cc) continue;
      const bud = (await c.query(
        `SELECT COALESCE(sum(l.amount),0) AS b FROM property.budget_line l JOIN property.gl_account a ON a.id=l.account_id
          WHERE l.cost_centre_id=$1 AND a.account_type='expense'
            AND l.version_id = (SELECT id FROM property.budget_version WHERE financial_year_id=$2 AND round='budget' ORDER BY pushed_at DESC NULLS LAST, created_at DESC LIMIT 1)`, [l.cc, fy.id])).rows[0];
      if (!(Number(bud?.b) > 0)) continue;
      const act = (await c.query(
        `SELECT COALESCE(sum(e.debit-e.credit),0) AS a FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
          WHERE e.cost_centre_id=$1 AND j.status<>'draft' AND a.account_type='expense' AND j.journal_date BETWEEN $2 AND $3`, [l.cc, fy.start_date, fy.end_date])).rows[0];
      const com = (await c.query(`SELECT COALESCE(sum(cm.amount),0) AS c FROM property.gl_commitment cm JOIN property.purchase_order_line pl ON pl.commitment_id=cm.id WHERE cm.status='open' AND cm.financial_year_id=$2 AND pl.cost_centre_id=$1`, [l.cc, fy.id])).rows[0];
      const available = round2(Number(bud.b) - Number(act.a) - Number(com?.c || 0));
      if (Number(l.amt) > available + 0.005) {
        const cc = (await c.query(`SELECT code, name FROM property.gl_cost_centre WHERE id=$1`, [l.cc])).rows[0];
        out.push(`This requisition asks for $${round2(l.amt).toLocaleString('en-AU')} against ${cc ? `${cc.code} ${cc.name}` : 'its cost centre'}, which has $${available.toLocaleString('en-AU')} left of its budget this year.`);
      }
    }
    return out.length ? out.join(' ') : null;
  }

  /** Raise a draft order on a transaction the caller holds (an RFQ turned
   *  into an order uses this). */
  createPoTx(c: any, user: string | null, dto: any) { return this.createPoRow(c, user, dto); }

  /* ===========================================================================
   * MAY THIS OFFICER APPROVE A PURCHASE OF THIS VALUE (WP04.06, 07, 10)
   *
   * Two questions, in this order:
   *
   *   1. Did they raise it? Raising and approving the same purchase are two
   *      people, unless the council has said one officer may do both with a
   *      reason (Approval Paths, Settings).
   *   2. Does their delegation cover it? The purchase limit on their position,
   *      or on a position they are acting in today, or delegated to them, has
   *      to be at least the value. An officer holding approvals.override can
   *      approve outside that with a reason, and it is recorded as an override.
   *      A council can set delegation limits to warn instead of refuse.
   *
   * What it answers is stamped on the requisition or order, so "by what right
   * was this approved?" is answered from the record and not from memory.
   * ========================================================================= */
  private async authorisePurchase(c: any, council: string, user: string | null, perms: string[],
      p: { amount: number; raisedBy: string | null; requestedBy?: string | null; reason?: string; what: string }) {
    const settings = await this.authority.settings(council, c);
    const actor = await this.authority.actorEmployee(c, user);
    const reason = (p.reason || '').trim();
    const raiser = !!user && (p.raisedBy === user || p.requestedBy === user);
    if (raiser) {
      if (settings.raiseAndApprove !== 'with_reason') {
        throw new ForbiddenException(`You raised this ${p.what}, so somebody else has to approve it.`);
      }
      if (!reason) throw new ForbiddenException(`You raised this ${p.what}. Your council allows that, but only with a reason, so add one.`);
    }
    const money = (n: number) => `$${Number(n).toLocaleString('en-AU', { maximumFractionDigits: 2 })}`;
    const seat = await this.authority.purchaseAuthority(c, actor.id, p.amount);
    /* Nothing to delegate: a requisition with no priced lines yet commits no
       money, so the limit question does not arise. Raising and approving are
       still two people (above). */
    if (!(p.amount > 0)) return { via: 'no_value', position: seat?.title || null, reason: reason || null, warning: null as string | null };
    if (seat && seat.limit >= p.amount) {
      return { via: raiser ? 'raiser_with_reason' : seat.via, position: seat.title, reason: reason || null, warning: null as string | null };
    }
    if (hasPermission(perms, 'approvals.override') && reason) {
      return { via: 'override', position: seat?.title || null, reason, warning: null };
    }
    const who = await this.authority.whoCan(c, p.amount);
    const short = seat
      ? `This ${p.what} is ${money(p.amount)}. Your delegation as ${seat.title} is ${money(seat.limit)}.`
      : `This ${p.what} is ${money(p.amount)}, and your sign-in is not linked to a staff profile with a position, so no delegation can be read for you.`;
    if (settings.delegationLimits === 'warn') {
      return { via: seat?.via || 'override', position: seat?.title || null, reason: reason || null, warning: `${short} Approved anyway, because this council warns rather than refuses.` };
    }
    throw new ForbiddenException(`${short} ${who ? `It needs ${who} or above.` : 'No position has a limit that covers it.'}${hasPermission(perms, 'approvals.override') ? ' You can approve it as an override, with a reason.' : ''}`);
  }

  // ---- settings -------------------------------------------------------------
  async settings(council: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT requisition_required_over AS "requisitionRequiredOver", dual_approval_over AS "dualApprovalOver",
              match_tolerance_percent AS "matchTolerancePercent", default_terms_days AS "defaultTermsDays",
              block_over_budget AS "blockOverBudget", tender_threshold AS "tenderThreshold", gipa_threshold AS "gipaThreshold",
              require_coi AS "requireCoi", requisition_approval AS "requisitionApproval", auto_po_on_approval AS "autoPoOnApproval",
              po_email_mode AS "poEmailMode", po_layout AS "poLayout", po_terms AS "poTerms", receipt_signatures_required AS "receiptSignaturesRequired",
              po_approval AS "poApproval"
         FROM property.procurement_settings WHERE id=1`))[0];
    return s || { requisitionRequiredOver: 5000, dualApprovalOver: 50000, matchTolerancePercent: 5, defaultTermsDays: 30, blockOverBudget: false, tenderThreshold: 250000, gipaThreshold: 150000 };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.procurement_settings SET requisition_required_over=COALESCE($1,requisition_required_over),
           dual_approval_over=COALESCE($2,dual_approval_over), match_tolerance_percent=COALESCE($3,match_tolerance_percent),
           default_terms_days=COALESCE($4,default_terms_days), block_over_budget=COALESCE($5,block_over_budget),
           tender_threshold=COALESCE($6,tender_threshold), gipa_threshold=COALESCE($7,gipa_threshold),
           require_coi=COALESCE($8,require_coi) WHERE id=1`,
        [dto.requisitionRequiredOver ?? null, dto.dualApprovalOver ?? null, dto.matchTolerancePercent ?? null,
         dto.defaultTermsDays ?? null, typeof dto.blockOverBudget === 'boolean' ? dto.blockOverBudget : null,
         dto.tenderThreshold ?? null, dto.gipaThreshold ?? null, typeof dto.requireCoi === 'boolean' ? dto.requireCoi : null]);
      /* Build 46: requisition approval, straight-through orders, the order's layout and email. */
      if (dto.poEmailMode != null && !['auto', 'manual', 'hold'].includes(dto.poEmailMode)) throw new BadRequestException('Orders are emailed automatically, by hand, or held by the requisitioner.');
      if (dto.poLayout != null && !['portrait', 'landscape'].includes(dto.poLayout)) throw new BadRequestException('An order prints portrait or landscape.');
      const b = (v: any) => typeof v === 'boolean' ? v : null;
      await c.query(
        `UPDATE property.procurement_settings SET requisition_approval=COALESCE($1, requisition_approval), auto_po_on_approval=COALESCE($2, auto_po_on_approval),
           po_email_mode=COALESCE($3, po_email_mode), po_layout=COALESCE($4, po_layout), po_terms=CASE WHEN $5 THEN $6 ELSE po_terms END,
           receipt_signatures_required=COALESCE($7, receipt_signatures_required) WHERE id=1`,
        [b(dto.requisitionApproval), b(dto.autoPoOnApproval), dto.poEmailMode ?? null, dto.poLayout ?? null, dto.poTerms !== undefined, dto.poTerms ? String(dto.poTerms).slice(0, 4000) : null, b(dto.receiptSignaturesRequired)]);
      /* Build 48: purchase orders through Approvals, up the Org Structure. */
      if (b(dto.poApproval) !== null) await c.query(`UPDATE property.procurement_settings SET po_approval=$1 WHERE id=1`, [dto.poApproval]);
      return this.settings(council);
    });
  }

  // ---- reference ------------------------------------------------------------
  listCreditors(council: string) {
    return this.tenant.query(council,
      `SELECT id, creditor_number AS "creditorNumber", name FROM property.ap_creditor WHERE is_active ORDER BY name`);
  }
  listAccounts(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, account_type AS "accountType" FROM property.gl_account WHERE account_type IN ('expense','asset') AND NOT is_control ORDER BY code`);
  }
  listCostCentres(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name FROM property.gl_cost_centre WHERE is_active ORDER BY code`).catch(() => []);
  }

  /** Build 50: a line's coding, from the four-part account number or its separate parts. */
  private async lineCoding(c: any, l: any): Promise<{ accId: string | null; ccId: string | null; projectId: string | null; subProjectId: string | null }> {
    if (l.accountString) {
      try {
        const r = await resolveAccountString(c, l.accountString);
        return { accId: r.accountId, ccId: r.costCentreId, projectId: r.projectId, subProjectId: r.subProjectId };
      } catch (e: any) { throw new BadRequestException(`"${l.description || 'A line'}": ${e.message}`); }
    }
    const accId = await this.resolveAccountId(c, l);
    let ccId: string | null = l.costCentreId || null;
    if (!ccId && l.costCentreCode) ccId = (await c.query(`SELECT id FROM property.gl_cost_centre WHERE code=$1`, [String(l.costCentreCode).padStart(4, '0')])).rows[0]?.id || null;
    const p = await this.finance.projectCoding(c, l);
    return { accId, ccId, ...p };
  }
  private async resolveAccountId(c: any, line: any): Promise<string | null> {
    if (line.accountId) return line.accountId;
    if (line.accountCode) return (await c.query(`SELECT id FROM property.gl_account WHERE code=$1`, [line.accountCode])).rows[0]?.id || null;
    return null;
  }
  private lineTotals(lines: any[]) {
    let subtotal = 0, gst = 0;
    for (const l of lines) {
      const net = round2(Number(l.quantity || 0) * Number(l.unitPrice || 0));
      subtotal = round2(subtotal + net);
      if (l.taxable !== false) gst = round2(gst + round2(net * GST_RATE));
    }
    return { subtotal, gst, total: round2(subtotal + gst) };
  }

  // ==========================================================================
  //  Requisitions
  // ==========================================================================
  listRequisitions(council: string, opts: { status?: string; q?: string } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`r.status=$${params.length}`); }
    if (opts.q) { params.push(`%${opts.q}%`); where.push(`(r.req_number ILIKE $${params.length} OR r.title ILIKE $${params.length})`); }
    return this.tenant.query(council,
      `SELECT r.id, r.req_number AS "reqNumber", r.title, r.status, r.required_date AS "requiredDate",
              r.estimated_total AS "estimatedTotal", r.requested_name AS "requestedBy", cc.name AS "costCentre",
              cr.name AS "suggestedCreditor", r.converted_po_id AS "convertedPoId", r.created_at AS "createdAt",
              COALESCE(ou.department, ou.name, r.department) AS "department", ou.path AS "orgUnitPath"
         FROM property.purchase_requisition r
         LEFT JOIN property.gl_cost_centre cc ON cc.id=r.cost_centre_id
         LEFT JOIN property.ap_creditor cr ON cr.id=r.suggested_creditor_id
         LEFT JOIN property.v_org_unit_slots ou ON ou.id=r.org_unit_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.created_at DESC`, params);
  }
  /* ---- WP03.10 The codes a requisitioning officer may use ------------------
     The account ranges a role journals within (migration 0328) and the cost
     centre ranges it buys within (migration 0349). None means not limited. */
  private async scopes(c: any, user: string | null): Promise<{ accounts: string[] | null; costCentres: string[] | null }> {
    if (!user || !/^[0-9a-f-]{36}$/i.test(user)) return { accounts: null, costCentres: null };
    const [r] = (await c.query(`SELECT platform.user_gl_scope($1::uuid) AS a, platform.user_cost_centre_scope($1::uuid) AS cc`, [user])).rows;
    return { accounts: r?.a || null, costCentres: r?.cc || null };
  }
  private async assertCoding(c: any, user: string | null, lines: any[], headerCostCentreId?: string | null) {
    const sc = await this.scopes(c, user);
    if (!sc.accounts && !sc.costCentres) return;
    const accIds: string[] = []; const ccIds: string[] = headerCostCentreId ? [headerCostCentreId] : [];
    for (const l of lines) {
      const a = await this.resolveAccountId(c, l); if (a) accIds.push(a);
      if (l.costCentreId) ccIds.push(l.costCentreId);
    }
    if (sc.accounts && accIds.length) {
      const bad = (await c.query(`SELECT code, name FROM property.gl_account WHERE id = ANY($1::uuid[])`, [accIds])).rows
        .filter((a: any) => !sc.accounts!.some((p) => String(a.code).startsWith(p)));
      if (bad.length) throw new ForbiddenException(`Your role buys against accounts starting ${sc.accounts.join(', ')}, so ${bad.map((a: any) => `${a.code} ${a.name}`).join(', ')} cannot go on this order. Ask the budget holder for that area.`);
    }
    if (sc.costCentres && ccIds.length) {
      const bad = (await c.query(`SELECT code, name FROM property.gl_cost_centre WHERE id = ANY($1::uuid[])`, [ccIds])).rows
        .filter((x: any) => !sc.costCentres!.some((p) => String(x.code).startsWith(p)));
      if (bad.length) throw new ForbiddenException(`Your role buys for cost centres starting ${sc.costCentres.join(', ')}, so ${bad.map((x: any) => `${x.code} ${x.name}`).join(', ')} cannot be charged. Ask the budget holder for that area.`);
    }
  }
  /** The accounts and cost centres this officer is offered on a requisition. */
  async codingOptions(council: string, user: string | null) {
    return this.tenant.withUser(council, user, async (c) => {
      const sc = await this.scopes(c, user);
      const accounts = (await c.query(
        `SELECT id, code, name, account_type AS "accountType" FROM property.gl_account
          WHERE COALESCE(is_active, true) AND account_type IN ('expense', 'asset') AND NOT COALESCE(is_control, false)
            AND ($1::text[] IS NULL OR EXISTS (SELECT 1 FROM unnest($1::text[]) p WHERE code LIKE p || '%'))
          ORDER BY code`, [sc.accounts])).rows;
      const costCentres = (await c.query(
        `SELECT id, code, name FROM property.gl_cost_centre
          WHERE COALESCE(is_active, true) AND ($1::text[] IS NULL OR EXISTS (SELECT 1 FROM unnest($1::text[]) p WHERE code LIKE p || '%'))
          ORDER BY code`, [sc.costCentres])).rows;
      /* Build 48: the units of the Org Structure, and the officer's own. */
      const orgUnits = (await c.query(`SELECT id, name, path, kind FROM property.v_org_unit_slots WHERE is_active AND structure_id = property.approval_structure('purchase') ORDER BY path`)).rows;
      const myUnit = user && /^[0-9a-f-]{36}$/i.test(user) ? (await c.query(`SELECT property.user_org_unit_in($1::uuid, property.approval_structure('purchase')) AS u`, [user])).rows[0]?.u || null : null;
      return { accounts, costCentres, limitedAccounts: sc.accounts, limitedCostCentres: sc.costCentres, orgUnits, myOrgUnitId: myUnit };
    });
  }

  async getRequisition(council: string, id: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT r.*, r.req_number AS "reqNumber", r.requested_name AS "requestedBy", r.estimated_total AS "estimatedTotal",
              r.required_date AS "requiredDate", r.suggested_creditor_id AS "suggestedCreditorId", r.converted_po_id AS "convertedPoId",
              cc.name AS "costCentre", cr.name AS "suggestedCreditor",
              ab.display_name AS "approvedByName",
              /* Build 59: why it was rejected, when, and how many times, while it is back with the requisitioner. */
              r.rejected_reason AS "rejectedReason", r.rejected_at AS "rejectedAt", r.times_rejected AS "timesRejected",
              /* Build 48: the requisition's unit of the Org Structure, and where its approval is now. */
              r.org_unit_id AS "orgUnitId", ou.name AS "orgUnit", ou.path AS "orgUnitPath", COALESCE(ou.department, ou.name, r.department) AS "departmentName",
              ar.reference AS "approvalReference", ar.status AS "approvalStatus", ap.title AS "approverPosition",
              (SELECT a2.display_name FROM property.employee e2 JOIN platform.app_user a2 ON a2.id=e2.app_user_id WHERE e2.position_id=ar.approver_position_id AND e2.status <> 'terminated' LIMIT 1) AS "approverName"
         FROM property.purchase_requisition r
         LEFT JOIN property.gl_cost_centre cc ON cc.id=r.cost_centre_id
         LEFT JOIN property.ap_creditor cr ON cr.id=r.suggested_creditor_id
         LEFT JOIN platform.app_user ab ON ab.id=r.approved_by
         LEFT JOIN property.v_org_unit_slots ou ON ou.id=r.org_unit_id
         LEFT JOIN property.approval_request ar ON ar.id=r.approval_id
         LEFT JOIN property.position ap ON ap.id=ar.approver_position_id
        WHERE r.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('Requisition not found');
    r.lines = await this.tenant.query(council,
      `SELECT l.id, l.line_no AS "lineNo", l.description, l.quantity, l.unit, l.unit_price AS "unitPrice",
              l.account_id AS "accountId", a.code AS "accountCode", a.name AS "accountName",
              l.cost_centre_id AS "costCentreId", l.project_id AS "projectId", l.sub_project_id AS "subProjectId",
              CASE WHEN l.cost_centre_id IS NOT NULL AND l.account_id IS NOT NULL THEN property.gl_account_string(l.cost_centre_id, l.account_id, l.project_id, l.sub_project_id) END AS "accountString",
              l.taxable, l.line_total AS "lineTotal"
         FROM property.purchase_requisition_line l LEFT JOIN property.gl_account a ON a.id=l.account_id
        WHERE l.requisition_id=$1 ORDER BY l.line_no`, [id]);
    { const tg = await this.tenant.withUser(council, null, (c) => trackingOf(c, 'REQ', r.lines.map((l: any) => l.id))); for (const l of r.lines) l.tracking = tg.get(l.id) || {}; }
    return r;
  }
  /** Build 50: who a requisition of this amount would go to, and whether their delegation covers it. */
  async requisitionApprovalPreview(council: string, user: string | null, dto: any) {
    if (!this.approvals) return { warnings: [] };
    const lines: any[] = (dto?.lines || []).filter((l: any) => l?.description || Number(l?.unitPrice));
    const amount = dto?.amount != null ? Number(dto.amount) : this.lineTotals(lines).total;
    return this.approvals.previewRoute(council, user, { kind: 'purchase', amount, nominatedEmployeeId: dto?.nominatedApproverId || null });
  }
  async saveRequisition(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const lines: any[] = (dto.lines || []).filter((l: any) => l.description);
      await this.assertCoding(c, user, lines, dto.costCentreId || null);
      const { total } = this.lineTotals(lines);
      const me = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0] : null;
      let reqId = dto.id;
      if (reqId) {
        const cur = (await c.query(`SELECT status, approval_id FROM property.purchase_requisition WHERE id=$1 FOR UPDATE`, [reqId])).rows[0];
        if (!cur) throw new NotFoundException('Requisition not found');
        /* Build 59 (Changes v19): a requisition can be edited until it becomes an order.
           Editing one that was submitted or approved takes it back out of approval: the
           waiting request is withdrawn and the requisition is a draft again, to be
           submitted again once it is right. */
        if (['converted', 'cancelled'].includes(cur.status)) throw new BadRequestException(cur.status === 'converted' ? 'This requisition is already a purchase order. Edit the purchase order instead.' : 'A cancelled requisition cannot be edited.');
        if (cur.status !== 'draft') {
          if (cur.approval_id) {
            const w = await c.query(`UPDATE property.approval_request SET status='withdrawn', updated_at=now() WHERE id=$1 AND status IN ('pending','returned') RETURNING id`, [cur.approval_id]);
            if (w.rowCount) await c.query(`INSERT INTO property.approval_event (approval_id, action, actor_user_id, note) VALUES ($1,'withdrawn',$2,'The requisition was edited, so it was taken back out of approval.')`, [cur.approval_id, user]).catch(() => undefined);
          }
          await c.query(`UPDATE property.purchase_requisition SET status='draft', approved_by=NULL, approved_at=NULL, approved_via=NULL, approved_position=NULL WHERE id=$1`, [reqId]);
        }
        await c.query(
          `UPDATE property.purchase_requisition SET title=$2, cost_centre_id=$3, department=$4, required_date=$5,
             justification=$6, suggested_creditor_id=$7, estimated_total=$8, notes=$9, updated_by=$10 WHERE id=$1`,
          [reqId, dto.title || null, dto.costCentreId || null, dto.department || null, dto.requiredDate || null,
           dto.justification || null, dto.suggestedCreditorId || null, total, dto.notes || null, user]);
      } else {
        const num = (await c.query(`SELECT meta.next_sequence_value('REQUISITION_NUMBER') AS n`)).rows[0].n;
        reqId = (await c.query(
          `INSERT INTO property.purchase_requisition (req_number, title, requested_by, requested_name, cost_centre_id, department,
             required_date, justification, suggested_creditor_id, estimated_total, notes, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12) RETURNING id`,
          [num, dto.title || null, user, me?.display_name || null, dto.costCentreId || null, dto.department || null,
           dto.requiredDate || null, dto.justification || null, dto.suggestedCreditorId || null, total, dto.notes || null, user])).rows[0].id;
      }
      /* Build 48 (Changes v12): the unit of the Org Structure the requisition is
         for. Chosen on the form, or else where the person raising it sits. The
         free-text department is kept in step with it for older reports. */
      {
        const chosen = dto.orgUnitId ? String(dto.orgUnitId) : null;
        if (chosen && !(await c.query(`SELECT 1 FROM property.org_unit WHERE id::text=$1 AND structure_id = property.approval_structure('purchase')`, [chosen])).rowCount) {
          throw new BadRequestException('Choose a unit of the Org Structure (People & Payroll, Org Structure).');
        }
        await c.query(
          `UPDATE property.purchase_requisition q SET org_unit_id = COALESCE($2::uuid, q.org_unit_id, property.user_org_unit_in(COALESCE(q.requested_by, q.created_by), property.approval_structure('purchase')))
            WHERE q.id=$1`, [reqId, chosen]);
        await c.query(
          `UPDATE property.purchase_requisition q SET department = COALESCE((SELECT COALESCE(s.department, s.name) FROM property.v_org_unit_slots s WHERE s.id = q.org_unit_id), q.department)
            WHERE q.id=$1`, [reqId]);
      }
      /* Build 46: the approver the requisitioner nominates, where the purchase kind allows it. */
      if (dto.nominatedApproverId !== undefined) await c.query(`UPDATE property.purchase_requisition SET nominated_approver_id=$2 WHERE id=$1`, [reqId, dto.nominatedApproverId || null]);
      await c.query(`DELETE FROM property.purchase_requisition_line WHERE requisition_id=$1`, [reqId]);
      let seq = 0;
      for (const l of lines) {
        seq += 1;
        const net = round2(Number(l.quantity || 0) * Number(l.unitPrice || 0));
        const cd = await this.lineCoding(c, l);
        const rlId = (await c.query(
          `INSERT INTO property.purchase_requisition_line (requisition_id, line_no, description, quantity, unit, unit_price, account_id, cost_centre_id, taxable, line_total, notes, project_id, sub_project_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
          [reqId, seq, l.description, Number(l.quantity || 0), l.unit || null, Number(l.unitPrice || 0), cd.accId, cd.ccId, l.taxable !== false, net, l.notes || null, cd.projectId, cd.subProjectId])).rows[0].id;
        if (l.tracking) await saveTracking(c, 'REQ', rlId, await resolveTracking(c, l.tracking, `"${l.description || 'A line'}"`));   // build 52
      }
      return { id: reqId };
    });
  }
  async setRequisitionStatus(council: string, user: string | null, id: string, action: 'submit' | 'approve' | 'reject' | 'cancel', dto: any = {}, perms: string[] = []) {
    let mail: any[] = [];
    const res = await this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT status, estimated_total, created_by, requested_by FROM property.purchase_requisition WHERE id=$1`, [id])).rows[0];
      if (!r) throw new NotFoundException('Requisition not found');
      if (action === 'submit') {
        if (r.status !== 'draft') throw new BadRequestException('Only a draft can be submitted');
        await c.query(`UPDATE property.purchase_requisition SET status='submitted', updated_by=$2 WHERE id=$1`, [id, user]);
        /* Build 46 (demo C1, Changes v11): with requisition approval on, the
           requisition raises a purchase approval: the nominated approver if the
           kind allows one, otherwise up the structure to a position whose
           purchase limit covers it. The approver is told if it is over the cost
           centre's budget. A returned requisition goes back to the same request. */
        const cfg = (await c.query(`SELECT requisition_approval FROM property.procurement_settings WHERE id=1`)).rows[0];
        if (cfg?.requisition_approval && this.approvals) {
          const full = (await c.query(`SELECT req_number, title, approval_id, nominated_approver_id, estimated_total FROM property.purchase_requisition WHERE id=$1`, [id])).rows[0];
          const warning = await this.budgetWarning(c, id);
          const prior = full.approval_id ? (await c.query(`SELECT id, status, first_position_id, approver_position_id, reference FROM property.approval_request WHERE id=$1 FOR UPDATE`, [full.approval_id])).rows[0] : null;
          if (prior?.status === 'returned') {
            await c.query(`UPDATE property.approval_request SET status='pending', step=1, approver_position_id=COALESCE(first_position_id, approver_position_id), first_decided_by=NULL, first_decided_at=NULL,
                             due_at=now() + interval '3 days', reminded_at=NULL, escalated_at=NULL, budget_warning=$2, amount=$3, updated_at=now() WHERE id=$1`, [prior.id, warning, Number(full.estimated_total || 0)]);
            await c.query(`INSERT INTO property.approval_event (approval_id, action, step, actor_user_id, note) VALUES ($1,'resubmitted',1,$2,'Requisition corrected and submitted again.')`, [prior.id, user]);
            return { id, status: 'submit', approval: prior.reference, resubmitted: true, budgetWarning: warning };
          }
          const actor = await this.authority.actorEmployee(c, user);
          if (!actor.id) throw new BadRequestException('Requisitions are approved through Approvals, routed from your position, and your sign-in is not linked to a staff profile. Ask an administrator to link your account to your employee record (People, Staff).');
          /* Build 50 (Changes v13): whoever receives it must hold a delegation that
             covers the whole requisition, and so must a nominated approver. A
             nominee below it is passed (the request carries on up the structure)
             and the requisitioner is told; when nobody above has enough, it is
             not submitted at all. */
          const amount = Number(full.estimated_total || 0);
          const kindRow = (await c.query(`SELECT * FROM property.approval_kind WHERE code='purchase'`)).rows[0];
          const reqPos = (await c.query(`SELECT position_id::text AS p FROM property.employee WHERE id=$1`, [actor.id])).rows[0]?.p || null;
          const delegation: string[] = [];
          if (kindRow && kindRow.route_rule === 'purchase_limit') {
            const route = await this.approvals.routeFirst(c, kindRow, amount, reqPos, full.nominated_approver_id || null, null);
            const lim = async (pid: string | null) => pid ? (await c.query(`SELECT p.title, p.purchase_limit, (SELECT a.display_name FROM property.employee e JOIN platform.app_user a ON a.id=e.app_user_id WHERE e.position_id=p.id AND e.status <> 'terminated' LIMIT 1) AS who FROM property.position p WHERE p.id=$1`, [pid])).rows[0] : null;
            const ap = await lim(route.approverPositionId);
            const m = (n: number) => '$' + Number(n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            if (!ap || ap.purchase_limit == null || Number(ap.purchase_limit) < amount) {
              throw new BadRequestException(`This requisition is for ${m(amount)}, and nobody above you in the Org Structure has a delegation that covers it${ap ? ` (the highest reached is ${ap.who || ap.title}, ${ap.title}, with ${m(Number(ap.purchase_limit || 0))})` : ''}. It has not been submitted. Reduce the amount, or ask for a position with enough delegation to be set up in People & Payroll.`);
            }
            if (route.nomineePositionId && route.nomineePositionId !== route.approverPositionId) {
              const np = await lim(route.nomineePositionId);
              delegation.push(`Your nominated approver, ${np?.who || np?.title}, has a delegation of ${m(Number(np?.purchase_limit || 0))}, which is less than this requisition's ${m(amount)}, so it has gone to ${ap.who || ap.title} (${ap.title}), whose delegation of ${m(Number(ap.purchase_limit))} covers it.`);
            }
          }
          const raised = await this.approvals.raiseWithin(c, council, user, {
            kind: 'purchase', title: `Requisition ${full.req_number}${full.title ? `: ${full.title}` : ''}`, amount,
            requesterEmployeeId: actor.id, nominatedEmployeeId: full.nominated_approver_id || undefined, budgetWarning: warning,
            detail: `Requisition ${full.req_number} raised by ${actor.name || 'an officer'}.${warning ? ` ${warning}` : ''}`,
          });
          await c.query(`UPDATE property.purchase_requisition SET approval_id=$2 WHERE id=$1`, [id, raised.result.id]);
          mail = raised.mail;
          return { id, status: 'submit', approval: raised.result.reference, budgetWarning: warning, delegationWarning: delegation.join(' ') || null };
        }
      } else if (action === 'approve') {
        if (r.status !== 'submitted') throw new BadRequestException('Only a submitted requisition can be approved');
        const pend = (await c.query(`SELECT a.reference FROM property.purchase_requisition q JOIN property.approval_request a ON a.id=q.approval_id WHERE q.id=$1 AND a.status IN ('pending','returned')`, [id])).rows[0];
        if (pend) throw new BadRequestException(`This requisition is waiting in Approvals under ${pend.reference}. It is decided there.`);
        const ok = await this.authorisePurchase(c, council, user, perms, {
          amount: Number(r.estimated_total || 0), raisedBy: r.created_by, requestedBy: r.requested_by, reason: dto?.reason, what: 'requisition' });
        await c.query(
          `UPDATE property.purchase_requisition SET status='approved', approved_by=$2, approved_at=now(), updated_by=$2,
                  approved_via=$3, approved_position=$4, approval_reason=$5 WHERE id=$1`,
          [id, user, ok.via, ok.position, ok.reason]);
        return { id, status: 'approve', approvedVia: ok.via, approvedAs: ok.position, ...(ok.warning ? { warning: ok.warning } : {}) };
      } else if (action === 'reject') {
        if (!['submitted', 'approved'].includes(r.status)) throw new BadRequestException('Only a submitted/approved requisition can be rejected');
        /* Build 59 (Changes v19): a rejected requisition goes back to the requisitioner
           to amend, as a draft with the reason on it, and they are emailed. */
        const why = String(dto?.reason || '').trim();
        if (!why) throw new BadRequestException('Say why the requisition is rejected, so the requisitioner knows what to change.');
        await c.query(`UPDATE property.purchase_requisition SET status='draft', rejected_reason=$2, rejected_at=now(), rejected_by=$3, times_rejected=times_rejected+1, updated_by=$3 WHERE id=$1`, [id, why, user]);
        /* Rejected here rather than in Approvals: the waiting request is declined too, so it
           does not sit in an approver's inbox for a requisition that is back in draft. */
        const ap = (await c.query(`UPDATE property.approval_request SET status='declined', decided_at=now(), updated_at=now()
            WHERE id=(SELECT approval_id FROM property.purchase_requisition WHERE id=$1) AND status IN ('pending','returned') RETURNING id`, [id])).rows[0];
        if (ap) await c.query(`INSERT INTO property.approval_event (approval_id, action, actor_user_id, note) VALUES ($1,'declined',$2,$3)`, [ap.id, user, `Rejected in Procurement: ${why}`]).catch(() => undefined);
        const who = (await c.query(`SELECT q.req_number, q.title, lower(u.email) AS email FROM property.purchase_requisition q LEFT JOIN platform.app_user u ON u.id=COALESCE(q.requested_by, q.created_by) WHERE q.id=$1`, [id])).rows[0];
        if (who?.email) mail = [{ to: who.email, subject: `Requisition ${who.req_number} was rejected`, dedupeKey: `requisition:${id}:rejected:${Math.floor(Date.now() / 60000)}`,
          text: [`Requisition ${who.req_number}${who.title ? `, ${who.title},` : ''} was rejected.`, '', `The reason: ${why}`, '', 'It is back with you as a draft. Amend it and submit it again.'].join('\n') }];
        return { id, status: 'returned to the requisitioner', emailed: !!who?.email };
      } else if (action === 'cancel') {
        if (['converted'].includes(r.status)) throw new BadRequestException('A converted requisition cannot be cancelled');
        await c.query(`UPDATE property.purchase_requisition SET status='cancelled', updated_by=$2 WHERE id=$1`, [id, user]);
      }
      return { id, status: action };
    });
    if (mail.length) await this.approvals?.sendRaised(council, mail).catch(() => undefined);
    return res;
  }
  /** Turn an approved requisition into a draft PO (lines copied). */
  async convertRequisitionToPo(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT * FROM property.purchase_requisition WHERE id=$1`, [id])).rows[0];
      if (!r) throw new NotFoundException('Requisition not found');
      if (r.status !== 'approved') throw new BadRequestException('Only an approved requisition can become a purchase order');
      const creditorId = dto.creditorId || r.suggested_creditor_id;
      if (!creditorId) throw new BadRequestException('Choose a supplier for the purchase order');
      const reqLines = (await c.query(`SELECT * FROM property.purchase_requisition_line WHERE requisition_id=$1 ORDER BY line_no`, [id])).rows;
      const po = await this.createPoRow(c, user, {
        creditorId, requisitionId: id, requiredDate: r.required_date,
        lines: await (async () => { const tg = await trackingOf(c, 'REQ', reqLines.map((l: any) => l.id)); return reqLines.map((l: any) => ({ description: l.description, quantity: Number(l.quantity), unit: l.unit, unitPrice: Number(l.unit_price), accountId: l.account_id, costCentreId: l.cost_centre_id, projectId: l.project_id, subProjectId: l.sub_project_id, taxable: l.taxable, jobId: l.job_id, ...(tg.get(l.id) ? { tracking: tg.get(l.id) } : {}) })); })(),
        notes: r.justification,
      });
      await c.query(`UPDATE property.purchase_requisition SET status='converted', converted_po_id=$2, updated_by=$3 WHERE id=$1`, [id, po.id, user]);
      return po;
    });
  }

  // ==========================================================================
  //  Purchase orders
  // ==========================================================================
  private async createPoRow(c: any, user: string | null, dto: any) {
    const lines: any[] = (dto.lines || []).filter((l: any) => l.description);
    if (!dto.creditorId) throw new BadRequestException('Choose a supplier');
    if (!lines.length) throw new BadRequestException('Add at least one line');
    const { subtotal, gst, total } = this.lineTotals(lines);
    /* WP05.28: the officer raising the order declares whether they have a
       conflict of interest with the supplier. Required where the council says
       so; a declared conflict needs the details. */
    const coiReq = (await c.query(`SELECT require_coi FROM property.procurement_settings WHERE id=1`)).rows[0]?.require_coi;
    if (coiReq && dto.coiDeclared !== true) throw new BadRequestException('Declare whether you have a conflict of interest with this supplier before raising the order.');
    if (dto.coiDeclared === true && dto.coiHasConflict === true && !String(dto.coiDetails || '').trim()) throw new BadRequestException('Describe the conflict of interest you are declaring.');
    const sup = (await c.query(`SELECT status, name FROM property.ap_creditor WHERE id=$1`, [dto.creditorId])).rows[0];
    if (sup && sup.status && sup.status !== 'active') throw new BadRequestException(`${sup.name} is ${sup.status}, so no order can be raised against it.`);
    const fy = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
    const num = (await c.query(`SELECT meta.next_sequence_value('PURCHASE_ORDER_NUMBER') AS n`)).rows[0].n;
    const poId = (await c.query(
      `INSERT INTO property.purchase_order (po_number, creditor_id, requisition_id, order_date, required_date, financial_year_id,
         delivery_to, delivery_instructions, terms_days, subtotal, gst, total, notes, created_by, updated_by)
       VALUES ($1,$2,$3,current_date,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13) RETURNING id`,
      [num, dto.creditorId, dto.requisitionId || null, dto.requiredDate || null, fy?.id || null,
       dto.deliveryTo || null, dto.deliveryInstructions || null, Number(dto.termsDays || 30), subtotal, gst, total, dto.notes || null, user])).rows[0].id;
    let seq = 0;
    for (const l of lines) {
      seq += 1;
      const net = round2(Number(l.quantity || 0) * Number(l.unitPrice || 0));
      const cd = await this.lineCoding(c, l);
      const plId = (await c.query(
        `INSERT INTO property.purchase_order_line (po_id, line_no, description, quantity, unit, unit_price, account_id, cost_centre_id, taxable, line_total, job_id, plant_id, stock_item_id, project_id, sub_project_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [poId, seq, l.description, Number(l.quantity || 0), l.unit || null, Number(l.unitPrice || 0), cd.accId, cd.ccId, l.taxable !== false, net, l.jobId || null, l.plantId || null, l.stockItemId || null, cd.projectId, cd.subProjectId])).rows[0].id;
      if (l.tracking) await saveTracking(c, 'PO', plId, await resolveTracking(c, l.tracking, `"${l.description || 'A line'}"`));   // build 52
    }
    if (dto.coiDeclared === true || dto.tenderId) await c.query(`UPDATE property.purchase_order SET coi_declared=$2, coi_has_conflict=$3, coi_details=$4, coi_declared_by=$5, coi_declared_at=CASE WHEN $2 THEN now() END, tender_id=$6 WHERE id=$1`,
      [poId, dto.coiDeclared === true, dto.coiDeclared === true ? dto.coiHasConflict === true : null, dto.coiDetails || null, dto.coiDeclared === true ? user : null, dto.tenderId || null]);
    return { id: poId, poNumber: num, total };
  }

  listPurchaseOrders(council: string, opts: { status?: string; q?: string; creditorId?: string } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`po.status=$${params.length}`); }
    if (opts.creditorId) { params.push(opts.creditorId); where.push(`po.creditor_id=$${params.length}`); }
    if (opts.q) { params.push(`%${opts.q}%`); where.push(`(po.po_number ILIKE $${params.length} OR cr.name ILIKE $${params.length})`); }
    return this.tenant.query(council,
      `SELECT po.id, po.po_number AS "poNumber", po.status, po.order_date AS "orderDate", po.required_date AS "requiredDate",
              po.total, po.subtotal, po.gst, cr.name AS "creditor", cr.id AS "creditorId", po.carried_forward AS "carriedForward",
              (SELECT COALESCE(sum(amount),0) FROM property.gl_commitment WHERE purchase_order_id=po.id AND status='open') AS "committed"
         FROM property.purchase_order po JOIN property.ap_creditor cr ON cr.id=po.creditor_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY po.created_at DESC`, params);
  }
  async getPurchaseOrder(council: string, id: string) {
    const po = (await this.tenant.query<any>(council,
      `SELECT po.*, po.po_number AS "poNumber", po.order_date AS "orderDate", po.required_date AS "requiredDate",
              po.financial_year_id AS "financialYearId", po.delivery_to AS "deliveryTo", po.delivery_instructions AS "deliveryInstructions",
              po.terms_days AS "termsDays", po.requisition_id AS "requisitionId", po.carried_forward AS "carriedForward", po.email_hold AS "emailHold",
              cr.name AS "creditor", cr.creditor_number AS "creditorNumber", req.req_number AS "reqNumber",
              a1.display_name AS "firstApprovedBy", po.first_approved_at AS "firstApprovedAt",
              a2.display_name AS "secondApprovedBy", po.second_approved_at AS "secondApprovedAt",
              /* Build 48: where its approval is in Approvals, up the Org Structure. */
              ar.reference AS "approvalReference", ar.status AS "approvalStatus", ap.title AS "approverPosition",
              (SELECT ax.display_name FROM property.employee ex JOIN platform.app_user ax ON ax.id=ex.app_user_id WHERE ex.position_id=ar.approver_position_id AND ex.status <> 'terminated' LIMIT 1) AS "approverName"
         FROM property.purchase_order po
         JOIN property.ap_creditor cr ON cr.id=po.creditor_id
         LEFT JOIN property.purchase_requisition req ON req.id=po.requisition_id
         LEFT JOIN platform.app_user a1 ON a1.id=po.first_approved_by
         LEFT JOIN platform.app_user a2 ON a2.id=po.second_approved_by
         LEFT JOIN property.approval_request ar ON ar.id=po.approval_id
         LEFT JOIN property.position ap ON ap.id=ar.approver_position_id
        WHERE po.id=$1`, [id]))[0];
    if (!po) throw new NotFoundException('Purchase order not found');
    po.lines = await this.tenant.query(council,
      `SELECT l.id, l.line_no AS "lineNo", l.description, l.quantity, l.unit, l.unit_price AS "unitPrice",
              l.account_id AS "accountId", a.code AS "accountCode", a.name AS "accountName", l.cost_centre_id AS "costCentreId",
              l.project_id AS "projectId", l.sub_project_id AS "subProjectId",
              CASE WHEN l.cost_centre_id IS NOT NULL AND l.account_id IS NOT NULL THEN property.gl_account_string(l.cost_centre_id, l.account_id, l.project_id, l.sub_project_id) END AS "accountString",
              l.taxable, l.line_total AS "lineTotal", l.quantity_received AS "quantityReceived", l.quantity_invoiced AS "quantityInvoiced",
              COALESCE(cm.amount,0) AS "committed", cm.status AS "commitmentStatus",
              l.plant_id AS "plantId", (SELECT pl.plant_number FROM property.plant pl WHERE pl.id=l.plant_id) AS "plantNumber"
         FROM property.purchase_order_line l
         LEFT JOIN property.gl_account a ON a.id=l.account_id
         LEFT JOIN property.gl_commitment cm ON cm.id=l.commitment_id
        WHERE l.po_id=$1 ORDER BY l.line_no`, [id]);
    { const tg = await this.tenant.withUser(council, null, (c) => trackingOf(c, 'PO', po.lines.map((l: any) => l.id))); for (const l of po.lines) l.tracking = tg.get(l.id) || {}; }
    po.receipts = await this.tenant.query(council,
      `SELECT g.id, g.grn_number AS "grnNumber", g.received_date AS "receivedDate", g.received_name AS "receivedBy", g.docket_ref AS "docketRef", g.status,
              (SELECT json_agg(json_build_object('poLineId', gl.po_line_id, 'quantity', gl.quantity)) FROM property.goods_receipt_line gl WHERE gl.grn_id=g.id) AS lines
         FROM property.goods_receipt g WHERE g.po_id=$1 ORDER BY g.received_date, g.created_at`, [id]);
    po.invoices = await this.tenant.query(council,
      `SELECT i.id, i.bill_number AS "billNumber", i.invoice_date AS "invoiceDate", i.total, i.balance, i.status, i.supplier_ref AS "supplierRef"
         FROM property.ap_invoice i WHERE i.purchase_order_id=$1 ORDER BY i.invoice_date, i.created_at`, [id]);
    return po;
  }
  savePurchaseOrder(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      await this.assertCoding(c, user, (dto.lines || []).filter((l: any) => l.description));
      if (dto.id) {
        const cur = (await c.query(`SELECT status, approval_id FROM property.purchase_order WHERE id=$1 FOR UPDATE`, [dto.id])).rows[0];
        if (!cur) throw new NotFoundException('Purchase order not found');
        /* Build 59 (Changes v19): an order can be amended until goods are received or a
           bill is matched to it. An amended order goes back to draft, its approval is
           withdrawn, and it is approved (and sent) again. */
        if (cur.status !== 'draft') {
          if (!['pending_second', 'approved', 'sent'].includes(cur.status)) throw new BadRequestException('This purchase order has goods received or a bill matched to it, or it is closed or cancelled, so it cannot be amended. Raise a new order for any change.');
          const moved = (await c.query(`SELECT 1 FROM property.purchase_order_line WHERE po_id=$1 AND (COALESCE(quantity_received,0) > 0 OR COALESCE(quantity_invoiced,0) > 0) LIMIT 1`, [dto.id])).rowCount;
          if (moved) throw new BadRequestException('Goods have been received or a bill matched against this purchase order, so it cannot be amended. Raise a new order for any change.');
          if (cur.approval_id) await c.query(`UPDATE property.approval_request SET status='withdrawn', updated_at=now() WHERE id=$1 AND status IN ('pending','returned')`, [cur.approval_id]);
          await c.query(`UPDATE property.purchase_order SET status='draft', amended_at=now(), times_amended=times_amended+1 WHERE id=$1`, [dto.id]);
        }
        const lines: any[] = (dto.lines || []).filter((l: any) => l.description);
        if (!lines.length) throw new BadRequestException('Add at least one line');
        const { subtotal, gst, total } = this.lineTotals(lines);
        await c.query(
          `UPDATE property.purchase_order SET creditor_id=$2, required_date=$3, delivery_to=$4, delivery_instructions=$5,
             terms_days=$6, subtotal=$7, gst=$8, total=$9, notes=$10, updated_by=$11 WHERE id=$1`,
          [dto.id, dto.creditorId, dto.requiredDate || null, dto.deliveryTo || null, dto.deliveryInstructions || null,
           Number(dto.termsDays || 30), subtotal, gst, total, dto.notes || null, user]);
        await c.query(`DELETE FROM property.purchase_order_line WHERE po_id=$1`, [dto.id]);
        let seq = 0;
        for (const l of lines) {
          seq += 1;
          const net = round2(Number(l.quantity || 0) * Number(l.unitPrice || 0));
          const cd = await this.lineCoding(c, l);
          const plId = (await c.query(
            `INSERT INTO property.purchase_order_line (po_id, line_no, description, quantity, unit, unit_price, account_id, cost_centre_id, taxable, line_total, job_id, project_id, sub_project_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
            [dto.id, seq, l.description, Number(l.quantity || 0), l.unit || null, Number(l.unitPrice || 0), cd.accId, cd.ccId, l.taxable !== false, net, l.jobId || null, cd.projectId, cd.subProjectId])).rows[0].id;
          if (l.tracking) await saveTracking(c, 'PO', plId, await resolveTracking(c, l.tracking, `"${l.description || 'A line'}"`));   // build 52
        }
        return { id: dto.id };
      }
      return this.createPoRow(c, user, dto);
    });
  }

  /**
   * BUILD 48 (Changes v12): a purchase order goes through Approvals, routed up
   * the Org Structure. The request starts at the manager of the person who
   * raised the order (the position theirs reports to) and climbs until it
   * reaches a position whose purchase limit covers the order; the Purchase
   * approval path's reminders and escalation to the next level apply. When it
   * is approved the order is approved by that person, with every check the
   * Approve button makes. Over the second-approval amount a second request
   * goes up from the first approver.
   */
  async sendPurchaseOrderForApproval(council: string, user: string | null, id: string, dto: any = {}) {
    const cfg: any = await this.settings(council);
    if (cfg.poApproval === false) throw new BadRequestException('Purchase orders are approved in Procurement here: Procurement Settings has sending them through Approvals switched off.');
    if (!this.approvals) throw new BadRequestException('Approvals is not available.');
    const out = await this.tenant.withUser(council, user, async (c) => {
      const po = (await c.query(`SELECT * FROM property.purchase_order WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!po) throw new NotFoundException('Purchase order not found');
      if (!['draft', 'pending_second'].includes(po.status)) throw new BadRequestException('Only an order waiting for approval can be sent for approval.');
      if (po.approval_id) {
        const prior = (await c.query(`SELECT reference, status FROM property.approval_request WHERE id=$1`, [po.approval_id])).rows[0];
        if (prior && ['pending', 'returned'].includes(prior.status)) throw new BadRequestException(`This order is already waiting in Approvals under ${prior.reference}.`);
      }
      const raiser = po.status === 'pending_second' ? po.first_approved_by : (po.created_by || user);
      const emp = (await c.query(`SELECT e.id, e.position_id FROM property.employee e WHERE e.app_user_id=$1 AND e.status <> 'terminated' ORDER BY e.start_date DESC NULLS LAST LIMIT 1`, [raiser])).rows[0];
      if (!emp?.position_id) throw new BadRequestException('The person the approval goes up from has no position in the Org Structure, so there is nowhere to send it. Give them a position in People & Payroll, Org Structure.');
      const approverPositionId = await this.coveringUp(c, emp.position_id, Number(po.total));
      if (!approverPositionId) throw new BadRequestException(`Nobody above in the Org Structure has a purchase limit that covers $${Number(po.total).toLocaleString('en-AU')}.`);
      const cred = (await c.query(`SELECT name FROM property.ap_creditor WHERE id=$1`, [po.creditor_id])).rows[0]?.name || 'the supplier';
      const raised = await this.approvals!.raiseWithin(c, council, user, {
        kind: 'purchase', title: `Purchase order ${po.po_number}${po.status === 'pending_second' ? ' (second approval)' : ''}`,
        amount: Number(po.total), requesterEmployeeId: emp.id, approverPositionId,
        detail: `${cred}, $${Number(po.total).toLocaleString('en-AU', { minimumFractionDigits: 2 })} including GST.${dto?.note ? ` ${String(dto.note).slice(0, 400)}` : ''} Approving it here approves the order in Procurement.`,
      });
      await c.query(`UPDATE property.purchase_order SET approval_id=$2, updated_by=$3 WHERE id=$1`, [id, raised.result.id, user]);
      const ap = (await c.query(`SELECT p.title, (SELECT a.display_name FROM property.employee e JOIN platform.app_user a ON a.id=e.app_user_id WHERE e.position_id=p.id AND e.status <> 'terminated' LIMIT 1) AS who FROM property.position p WHERE p.id=$1`, [approverPositionId])).rows[0];
      return { result: { id, approval: raised.result.reference, approvalId: raised.result.id, approverPosition: ap?.title || null, approver: ap?.who || null }, mail: raised.mail };
    });
    await this.approvals.sendRaised(council, out.mail).catch(() => undefined);
    return out.result;
  }
  /** Up the Org Structure from a position (not including it) to the first whose purchase limit covers the amount. */
  private async coveringUp(c: any, fromPosition: string, amount: number): Promise<string | null> {
    let pos: string | null = (await c.query(`SELECT property.structure_up(property.approval_structure('purchase'), $1)::text AS p`, [fromPosition])).rows[0]?.p || null;
    for (let guard = 0; pos && guard < 20; guard++) {
      const lim = (await c.query(`SELECT purchase_limit FROM property.position WHERE id=$1`, [pos])).rows[0]?.purchase_limit;
      if (lim != null && Number(lim) >= amount) return pos;
      pos = (await c.query(`SELECT property.structure_up(property.approval_structure('purchase'), $1)::text AS p`, [pos])).rows[0]?.p || null;
    }
    return null;
  }
  /** An order's approval in Approvals was decided. */
  private async onPurchaseOrderDecided(council: string, user: string | null, approvalId: string, decision: string) {
    const [po] = await this.tenant.query<any>(council, `SELECT id, po_number, status FROM property.purchase_order WHERE approval_id::text=$1 OR approval_id = (SELECT id FROM property.approval_request WHERE reference=$1 LIMIT 1)`, [approvalId]).catch(() => [] as any[]);
    if (!po) return null;
    if (decision !== 'approved') return { purchaseOrder: po.po_number, purchaseOrderStatus: po.status, purchaseOrderNote: 'The order stays waiting for approval in Procurement.' };
    try {
      const r: any = await this.approvePurchaseOrder(council, user, po.id, { reason: 'Approved in Approvals', fromApproval: true }, []);
      if (r?.status === 'pending_second') {
        const second = await this.sendPurchaseOrderForApproval(council, user, po.id).catch((e: any) => ({ error: String(e?.message || e) }));
        return { purchaseOrder: po.po_number, purchaseOrderStatus: 'pending_second', secondApproval: second };
      }
      return { purchaseOrder: po.po_number, purchaseOrderStatus: r?.status || 'approved' };
    } catch (e: any) {
      return { purchaseOrder: po.po_number, purchaseOrderStatus: po.status, purchaseOrderNote: String(e?.message || e) };
    }
  }

  /** Approve a PO. Enforces the requisition-required and dual-approval thresholds,
   *  optionally blocks over-budget, and on FINAL approval reserves the budget by
   *  writing a gl_commitment per line. */
  async approvePurchaseOrder(council: string, user: string | null, id: string, dto: any = {}, perms: string[] = []) {
    const cfg = await this.settings(council);
    const out = await this.tenant.withUser(council, user, async (c) => {
      const po = (await c.query(`SELECT * FROM property.purchase_order WHERE id=$1`, [id])).rows[0];
      if (!po) throw new NotFoundException('Purchase order not found');
      if (!['draft', 'pending_second'].includes(po.status)) throw new BadRequestException('This purchase order is not awaiting approval');
      const total = Number(po.total);
      /* Carried out of the draft check below and back to the approver, so a
         warning is something a person is told rather than something written to
         a log nobody reads. */
      let jobWarnings: string[] = [];
      let authority: { via: string; position: string | null; reason: string | null; warning: string | null } | null = null;
      if (po.status === 'draft') {
        /* THE ENGAGEMENT CHECK (WP05.25). A council that has set compliance to
           block orders cannot approve one against a supplier whose mandatory
           insurances or licences are not current; otherwise the approver is
           told, and an override is kept with its reason. */
        const eng = await this.contracts.engagementCheck(council, po.creditor_id, { contractId: po.contract_id || undefined });
        if (eng.blocked) {
          if (!String(dto?.engagementOverrideReason || '').trim()) throw new BadRequestException(eng.message || 'The supplier is not compliant.');
          await c.query(`UPDATE property.purchase_order SET engagement_override_reason=$2 WHERE id=$1`, [id, String(dto.engagementOverrideReason).trim()]);
        } else if (!eng.compliant && eng.message) jobWarnings.push(eng.message);
        authority = await this.authorisePurchase(c, council, user, perms, {
          amount: total, raisedBy: po.created_by, reason: dto?.reason, what: 'purchase order' });
        /* An order made from an accepted quote (po.tender_id) was sourced through the RFQ, which stands in for the requisition. */
        if (total > Number(cfg.requisitionRequiredOver) && !po.requisition_id && !po.tender_id) {
          throw new BadRequestException(`A purchase order over $${Number(cfg.requisitionRequiredOver).toLocaleString()} must be raised from an approved requisition.`);
        }
        if (cfg.blockOverBudget) await this.assertWithinBudget(c, id, po.financial_year_id);
        /* AND THE JOB BUDGET (F219), which is a different question from the GL
           budget above: two jobs can share an account, so an account with room
           in it says nothing about whether this job has any. It WARNS by
           default rather than refusing, because a works manager committing the
           last of a job's budget on purpose is the ordinary end of a financial
           year; a council that wants it refused sets block_over_job_budget. */
        const jobCheck = await this.jobCosting.jobBudgetWarnings(c, id);
        if (jobCheck.block) {
          throw new BadRequestException(
            `This purchase order would take a job over its budget. ${jobCheck.warnings.join(' ')}`);
        }
        jobWarnings = jobCheck.warnings;
      }
      // dual approval above the threshold
      if (total > Number(cfg.dualApprovalOver)) {
        if (po.status === 'draft') {
          await c.query(
            `UPDATE property.purchase_order SET status='pending_second', first_approved_by=$2, first_approved_at=now(), updated_by=$2,
                    first_approved_via=$3, first_approved_position=$4, approval_reason=$5 WHERE id=$1`,
            [id, user, authority!.via, authority!.position, authority!.reason]);
          return { id, status: 'pending_second', needsSecondApproval: true, jobWarnings, approvedVia: authority!.via,
                   ...(authority!.warning ? { warning: authority!.warning } : {}) };
        }
        // second approval must be a DIFFERENT user
        if (po.first_approved_by && po.first_approved_by === user) throw new BadRequestException('A second, different approver is required for this value.');
        // ...and not the officer who raised it, which the first check above does not cover
        if (po.created_by && po.created_by === user) throw new ForbiddenException('You raised this purchase order, so the second approval has to be somebody else.');
        await c.query(`UPDATE property.purchase_order SET second_approved_by=$2, second_approved_at=now() WHERE id=$1`, [id, user]);
      } else {
        await c.query(
          `UPDATE property.purchase_order SET first_approved_by=COALESCE(first_approved_by,$2), first_approved_at=COALESCE(first_approved_at,now()), updated_by=$2,
                  first_approved_via=COALESCE(first_approved_via,$3), first_approved_position=COALESCE(first_approved_position,$4),
                  approval_reason=COALESCE(approval_reason,$5) WHERE id=$1`,
          [id, user, authority?.via || null, authority?.position || null, authority?.reason || null]);
      }
      await this.commitPurchaseOrder(c, id, po);
      await c.query(`UPDATE property.purchase_order SET status='approved', updated_by=$2 WHERE id=$1`, [id, user]);
      return { id, status: 'approved', jobWarnings, ...(authority ? { approvedVia: authority.via } : {}),
               ...(authority?.warning ? { warning: authority.warning } : {}) };
    });
    /* Build 48: approved here directly by someone with the authority, so a
       request waiting in Approvals for the same order is withdrawn, not left in
       an inbox asking for a decision on nothing. */
    if (!dto?.fromApproval && this.approvals) {
      await this.tenant.withUser(council, user, async (c) => {
        const a = (await c.query(`SELECT approval_id FROM property.purchase_order WHERE id=$1`, [id])).rows[0]?.approval_id;
        if (a) await this.approvals!.withdrawWithin(c, a, user, 'Approved directly in Procurement.');
      }).catch(() => undefined);
    }
    /* Build 46 (demo C4): sent to the supplier by itself, or held, as the council chose. */
    if ((out as any)?.status === 'approved' && this.docs) {
      const sent = await this.docs.afterApproval(council, user, id).catch((e: any) => ({ status: 'failed', reason: String(e?.message || e) }));
      if (sent && sent.status !== 'manual') (out as any).email = sent;
    }
    return out;
  }
  /** Reserve budget: one open gl_commitment per line (net of GST). */
  private async commitPurchaseOrder(c: any, poId: string, po: any) {
    const lines = (await c.query(`SELECT * FROM property.purchase_order_line WHERE po_id=$1`, [poId])).rows;
    for (const l of lines) {
      if (l.commitment_id || !l.account_id) continue;
      const amt = round2(Number(l.line_total));
      if (amt <= 0) continue;
      const cm = await c.query(
        `INSERT INTO property.gl_commitment (reference, account_id, financial_year_id, description, amount, original_amount, purchase_order_id, purchase_order_line_id, job_id, status, cost_centre_id, project_id, sub_project_id)
         VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,'open',$9,$10,$11) RETURNING id`,
        [po.po_number, l.account_id, po.financial_year_id, `PO ${po.po_number} — ${l.description}`.slice(0, 200), amt, poId, l.id, l.job_id || null, l.cost_centre_id || null, l.project_id || null, l.sub_project_id || null]);
      await c.query(`UPDATE property.purchase_order_line SET commitment_id=$2 WHERE id=$1`, [l.id, cm.rows[0].id]);
    }
  }
  private async assertWithinBudget(c: any, poId: string, fyId: string) {
    // Sum this PO's per-account net, and compare to available (budget − actual − open commitments) for each account.
    const lines = (await c.query(`SELECT account_id, sum(line_total) AS amt FROM property.purchase_order_line WHERE po_id=$1 GROUP BY account_id`, [poId])).rows;
    for (const l of lines) {
      if (!l.account_id) continue;
      const bud = (await c.query(`SELECT COALESCE((SELECT amount FROM property.gl_budget WHERE account_id=$1 AND financial_year_id=$2 AND period_no IS NULL),0) AS budget`, [l.account_id, fyId])).rows[0];
      const act = (await c.query(`SELECT COALESCE(sum(e.debit-e.credit),0) AS a FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id WHERE e.account_id=$1 AND j.financial_year_id=$2 AND j.status<>'draft'`, [l.account_id, fyId])).rows[0];
      const com = (await c.query(`SELECT COALESCE(sum(amount),0) AS c FROM property.gl_commitment WHERE account_id=$1 AND financial_year_id=$2 AND status='open'`, [l.account_id, fyId])).rows[0];
      const available = round2(Number(bud.budget) - Number(act.a) - Number(com.c));
      if (round2(Number(l.amt)) > available + 0.005) {
        const acc = (await c.query(`SELECT code, name FROM property.gl_account WHERE id=$1`, [l.account_id])).rows[0];
        throw new BadRequestException(`This purchase order would exceed the available budget for ${acc?.code} ${acc?.name} (available $${available.toLocaleString()}).`);
      }
    }
  }

  /** Build 46 (demo C4): the requisitioner holds the order's email, or releases it. */
  async setEmailHold(council: string, user: string | null, id: string, hold: boolean) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.purchase_order SET email_hold=$2, updated_by=$3 WHERE id=$1 RETURNING id`, [id, hold, user]));
    if (!r.rowCount) throw new NotFoundException('Purchase order not found');
    return { id, emailHold: hold };
  }
  async sendPurchaseOrder(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const po = (await c.query(`SELECT status FROM property.purchase_order WHERE id=$1`, [id])).rows[0];
      if (!po) throw new NotFoundException('Purchase order not found');
      if (po.status !== 'approved') throw new BadRequestException('Only an approved purchase order can be sent to the supplier');
      await c.query(`UPDATE property.purchase_order SET status='sent', sent_at=now(), updated_by=$2 WHERE id=$1`, [id, user]);
      return { id, status: 'sent' };
    });
  }
  async cancelPurchaseOrder(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const po = (await c.query(`SELECT status FROM property.purchase_order WHERE id=$1`, [id])).rows[0];
      if (!po) throw new NotFoundException('Purchase order not found');
      if (['invoiced', 'closed', 'cancelled'].includes(po.status)) throw new BadRequestException('This purchase order can no longer be cancelled');
      const inv = (await c.query(`SELECT COALESCE(sum(quantity_invoiced),0) AS q FROM property.purchase_order_line WHERE po_id=$1`, [id])).rows[0];
      if (Number(inv.q) > 0) throw new BadRequestException('This purchase order has been part-invoiced — close it instead of cancelling.');
      await this.releaseCommitments(c, id);
      await c.query(`UPDATE property.purchase_order SET status='cancelled', cancelled_reason=$2, updated_by=$3 WHERE id=$1`, [id, dto.reason || null, user]);
      return { id, status: 'cancelled' };
    });
  }
  /** Close a PO — release any remaining (un-invoiced) commitment back to budget. */
  async closePurchaseOrder(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const po = (await c.query(`SELECT status FROM property.purchase_order WHERE id=$1`, [id])).rows[0];
      if (!po) throw new NotFoundException('Purchase order not found');
      if (['closed', 'cancelled', 'draft'].includes(po.status)) throw new BadRequestException('This purchase order cannot be closed');
      await this.releaseCommitments(c, id);
      await c.query(`UPDATE property.purchase_order SET status='closed', closed_at=now(), updated_by=$2 WHERE id=$1`, [id, user]);
      return { id, status: 'closed' };
    });
  }
  private async releaseCommitments(c: any, poId: string) {
    await c.query(`UPDATE property.gl_commitment SET amount=0, status='cancelled' WHERE purchase_order_id=$1 AND status='open'`, [poId]);
  }

  // ---- Goods / services receipt ---------------------------------------------
  async receiveGoods(council: string, user: string | null, poId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const po = (await c.query(`SELECT * FROM property.purchase_order WHERE id=$1`, [poId])).rows[0];
      if (!po) throw new NotFoundException('Purchase order not found');
      if (!['approved', 'sent', 'part_received', 'received', 'part_invoiced'].includes(po.status)) throw new BadRequestException('Goods can only be received against an approved/sent purchase order');
      const inLines: any[] = (dto.lines || []).filter((l: any) => Number(l.quantity) > 0);
      if (!inLines.length) throw new BadRequestException('Enter a received quantity on at least one line');
      const me = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0] : null;
      // validate quantities do not exceed the outstanding ordered amount
      for (const il of inLines) {
        const pl = (await c.query(`SELECT quantity, quantity_received FROM property.purchase_order_line WHERE id=$1 AND po_id=$2`, [il.poLineId, poId])).rows[0];
        if (!pl) throw new BadRequestException('A receipt line does not belong to this purchase order');
        if (round2(Number(pl.quantity_received) + Number(il.quantity)) > round2(Number(pl.quantity)) + 0.0001) {
          throw new BadRequestException('You cannot receive more than the quantity ordered on a line.');
        }
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('GOODS_RECEIPT_NUMBER') AS n`)).rows[0].n;
      const grnId = (await c.query(
        `INSERT INTO property.goods_receipt (grn_number, po_id, received_date, received_by, received_name, docket_ref, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$4) RETURNING id`,
        [num, poId, dto.receivedDate || new Date().toISOString().slice(0, 10), user, me?.display_name || null, dto.docketRef || null, dto.notes || null])).rows[0].id;
      for (const il of inLines) {
        await c.query(`INSERT INTO property.goods_receipt_line (grn_id, po_line_id, quantity, notes) VALUES ($1,$2,$3,$4)`, [grnId, il.poLineId, Number(il.quantity), il.notes || null]);
        await c.query(`UPDATE property.purchase_order_line SET quantity_received = quantity_received + $2 WHERE id=$1`, [il.poLineId, Number(il.quantity)]);
      }
      await this.refreshPoStatus(c, poId);
      return { id: grnId, grnNumber: num };
    });
  }

  // ---- 3-way match → AP bill -------------------------------------------------
  /** Match an invoice to the PO + receipts and post the AP bill, then liquidate
   *  the commitment by the invoiced value. Enforces received-before-invoiced and
   *  the price tolerance. */
  async matchAndBill(council: string, user: string | null, poId: string, dto: any, perms: string[] = []) {
    /* Build 46 (demo C6): direct non-order lines, or lines from other orders, go through the full matcher. */
    if ((dto?.directLines || []).length || dto?.lines?.some((l: any) => l.poId && l.poId !== poId) || dto?.lines?.some((l: any) => l.expenseAccountCode || (l.gstAmount != null && l.gstAmount !== '') || l.taxable != null)) {
      return this.matchInvoice(council, user, { ...dto, lines: (dto.lines || []).map((l: any) => ({ ...l, poId: l.poId || poId })) }, perms);
    }
    const cfg = await this.settings(council);
    const tol = Number(cfg.matchTolerancePercent) / 100;
    return this.tenant.withUser(council, user, async (c) => {
      const po = (await c.query(`SELECT * FROM property.purchase_order WHERE id=$1`, [poId])).rows[0];
      if (!po) throw new NotFoundException('Purchase order not found');
      if (!['approved', 'sent', 'part_received', 'received', 'part_invoiced'].includes(po.status)) throw new BadRequestException('This purchase order cannot be invoiced');
      const creditorId = dto.creditorId || po.creditor_id;
      if (creditorId !== po.creditor_id) throw new BadRequestException('The invoice supplier must match the purchase order supplier.');
      const inLines: any[] = (dto.lines || []).filter((l: any) => Number(l.quantity) > 0);
      if (!inLines.length) throw new BadRequestException('Enter an invoiced quantity on at least one line');

      const apLines: any[] = [];
      const toLiquidate: Array<{ commitmentId: string; lineId: string; qty: number; net: number }> = [];
      for (const il of inLines) {
        const pl = (await c.query(`SELECT l.*, a.code AS account_code, (SELECT code FROM property.gl_cost_centre WHERE id=l.cost_centre_id) AS cc_code FROM property.purchase_order_line l LEFT JOIN property.gl_account a ON a.id=l.account_id WHERE l.id=$1 AND l.po_id=$2`, [il.poLineId, poId])).rows[0];
        if (!pl) throw new BadRequestException('An invoice line does not belong to this purchase order');
        const qty = Number(il.quantity);
        // 3-way: cannot invoice more than has been RECEIVED (net of already invoiced)
        const invoiceable = round2(Number(pl.quantity_received) - Number(pl.quantity_invoiced));
        if (qty > invoiceable + 0.0001) throw new BadRequestException(`Line "${pl.description}": only ${invoiceable} received-but-not-invoiced; cannot invoice ${qty}.`);
        // price tolerance
        const price = il.unitPrice != null && il.unitPrice !== '' ? Number(il.unitPrice) : Number(pl.unit_price);
        if (price > Number(pl.unit_price) * (1 + tol) + 0.0001) {
          throw new BadRequestException(`Line "${pl.description}": invoiced price $${price} exceeds the PO price $${pl.unit_price} beyond the ${cfg.matchTolerancePercent}% tolerance.`);
        }
        const net = round2(qty * price);
        /* THE JOB TRAVELS FROM THE ORDER LINE ONTO THE BILL, which is what makes
           a purchase against a job show up as that job's actual cost rather than
           only as the account's. Without this the commitment would be liquidated
           and nothing would replace it on the job. */
        apLines.push({ description: pl.description, amount: net, taxable: pl.taxable, expenseAccountCode: pl.account_code, jobId: pl.job_id || null, poLineId: pl.id,
                       ...(pl.cc_code ? { costCentreCode: pl.cc_code } : {}), ...(pl.project_id ? { projectId: pl.project_id, subProjectId: pl.sub_project_id || null } : {}) });
        toLiquidate.push({ commitmentId: pl.commitment_id, lineId: pl.id, qty, net });
      }
      // Post the AP bill on THIS transaction (atomic with the PO update).
      const bill = await this.ap.createInvoiceTx(c, user, {
        creditorId, supplierRef: dto.supplierRef || null, invoiceDate: dto.invoiceDate || null,
        description: dto.description || `PO ${po.po_number}`, purchaseOrderId: poId, lines: apLines,
      });
      // Update PO lines + liquidate the commitment by the invoiced net amount.
      for (const t of toLiquidate) {
        await c.query(`UPDATE property.purchase_order_line SET quantity_invoiced = quantity_invoiced + $2 WHERE id=$1`, [t.lineId, t.qty]);
        if (t.commitmentId) {
          const cm = (await c.query(`SELECT amount FROM property.gl_commitment WHERE id=$1`, [t.commitmentId])).rows[0];
          const remaining = round2(Math.max(0, Number(cm.amount) - t.net));
          await c.query(`UPDATE property.gl_commitment SET amount=$2, status=$3 WHERE id=$1`, [t.commitmentId, remaining, remaining <= 0.005 ? 'liquidated' : 'open']);
        }
      }
      await this.refreshPoStatus(c, poId);
      return bill;
    });
  }

  /** WP05.04, WP05.05: one supplier invoice matched against lines of one or
   *  more orders for that supplier, with the received-before-invoiced rule and
   *  the price tolerance on every line. An officer holding procurement.recode
   *  (or finance.edit) may correct the account, the taxable flag or the GST a
   *  line carries from its order, giving the reason; each correction is kept. */
  async matchInvoice(council: string, user: string | null, dto: any, perms: string[] = []) {
    const cfg = await this.settings(council);
    const tol = Number(cfg.matchTolerancePercent) / 100;
    const inLines: any[] = (dto.lines || []).filter((l: any) => Number(l.quantity) > 0);
    if (!inLines.length) throw new BadRequestException('Enter an invoiced quantity on at least one line');
    const mayRecode = hasPermission(perms, 'procurement.recode') || hasPermission(perms, 'finance.edit');
    return this.tenant.withUser(council, user, async (c) => {
      const apLines: any[] = []; const overrides: any[] = []; const pos = new Set<string>();
      const toLiquidate: Array<{ commitmentId: string; lineId: string; qty: number; net: number }> = [];
      let creditorId: string | null = dto.creditorId || null;
      for (const il of inLines) {
        const pl = (await c.query(`SELECT l.*, a.code AS account_code, po.creditor_id, po.status AS po_status, po.po_number FROM property.purchase_order_line l JOIN property.purchase_order po ON po.id=l.po_id LEFT JOIN property.gl_account a ON a.id=l.account_id WHERE l.id=$1`, [il.poLineId])).rows[0];
        if (!pl || (il.poId && pl.po_id !== il.poId)) throw new BadRequestException('An invoice line does not belong to the order named.');
        if (!['approved', 'sent', 'part_received', 'received', 'part_invoiced'].includes(pl.po_status)) throw new BadRequestException(`Order ${pl.po_number} cannot be invoiced.`);
        if (creditorId && pl.creditor_id !== creditorId) throw new BadRequestException('Every order matched to one invoice must be with the same supplier.');
        creditorId = pl.creditor_id; pos.add(pl.po_id);
        const qty = Number(il.quantity);
        const invoiceable = round2(Number(pl.quantity_received) - Number(pl.quantity_invoiced));
        if (qty > invoiceable + 0.0001) throw new BadRequestException(`Line "${pl.description}" on ${pl.po_number}: only ${invoiceable} received but not invoiced; cannot invoice ${qty}.`);
        const price = il.unitPrice != null && il.unitPrice !== '' ? Number(il.unitPrice) : Number(pl.unit_price);
        if (price > Number(pl.unit_price) * (1 + tol) + 0.0001) throw new BadRequestException(`Line "${pl.description}" on ${pl.po_number}: invoiced price $${price} exceeds the order price $${pl.unit_price} beyond the ${cfg.matchTolerancePercent}% tolerance.`);
        const net = round2(qty * price);
        let acct = pl.account_code, taxable = pl.taxable, gstAmount: any = undefined;
        const changes: Array<[string, any, any]> = [];
        if (il.expenseAccountCode && il.expenseAccountCode !== pl.account_code) changes.push(['account', pl.account_code, il.expenseAccountCode]);
        if (il.taxable != null && il.taxable !== pl.taxable) changes.push(['taxable', pl.taxable, il.taxable]);
        if (il.gstAmount != null && il.gstAmount !== '' && Math.abs(round2(il.gstAmount) - (pl.taxable ? round2(net * 0.1) : 0)) > 0.004) changes.push(['gst', pl.taxable ? round2(net * 0.1) : 0, round2(il.gstAmount)]);
        if (changes.length) {
          if (!mayRecode) throw new ForbiddenException('Only an officer authorised to recode may change the account or GST carried from the order.');
          if (!String(dto.recodeReason || '').trim()) throw new BadRequestException('Give the reason for changing the coding or GST carried from the order.');
          for (const [field, from, to] of changes) overrides.push({ poLineId: pl.id, field, from, to });
          if (il.expenseAccountCode) acct = il.expenseAccountCode;
          if (il.taxable != null) taxable = il.taxable;
          if (il.gstAmount != null && il.gstAmount !== '') gstAmount = round2(il.gstAmount);
        }
        /* Build 52: the order line's cost centre, project and sub project, and its
           tracking tags, travel onto the bill line with it. */
        const plCc = pl.cost_centre_id ? (await c.query(`SELECT code FROM property.gl_cost_centre WHERE id=$1`, [pl.cost_centre_id])).rows[0]?.code : null;
        apLines.push({ description: pl.description, amount: net, taxable, gstAmount, expenseAccountCode: acct, jobId: pl.job_id || null, plantId: il.plantId || pl.plant_id || null, stockItemId: il.stockItemId || pl.stock_item_id || null, purchaseOrderId: pl.po_id, poLineId: pl.id,
          ...(plCc ? { costCentreCode: plCc } : {}), ...(pl.project_id ? { projectId: pl.project_id, subProjectId: pl.sub_project_id || null } : {}) });
        toLiquidate.push({ commitmentId: pl.commitment_id, lineId: pl.id, qty, net });
      }
      /* Build 46 (demo C6): lines on the same invoice that are not on any order,
         coded straight to an account, cost centre or job. */
      const direct: any[] = (dto.directLines || []).filter((l: any) => String(l.description || '').trim() && Number(l.amount) > 0);
      for (const l of direct) {
        if (!l.accountCode) throw new BadRequestException(`Give the account for the direct line "${l.description}".`);
        const cc = l.costCentreId ? (await c.query(`SELECT code FROM property.gl_cost_centre WHERE id=$1`, [l.costCentreId])).rows[0]?.code : null;
        if (l.costCentreId && !cc) throw new BadRequestException(`The cost centre on "${l.description}" is not in the chart.`);
        apLines.push({ description: l.description, amount: round2(l.amount), taxable: l.taxable !== false, expenseAccountCode: l.accountCode, jobId: l.jobId || null, costCentreCode: cc || null, ...(l.tracking ? { tracking: l.tracking } : {}) });
      }
      const poList = [...pos];
      if (!poList.length) throw new BadRequestException('Match at least one order line. An invoice with no order is entered as a bill.');
      const nums = (await c.query(`SELECT string_agg(po_number, ', ' ORDER BY po_number) AS n FROM property.purchase_order WHERE id = ANY($1::uuid[])`, [poList])).rows[0].n;
      const bill = await this.ap.createInvoiceTx(c, user, {
        creditorId, supplierRef: dto.supplierRef || null, invoiceDate: dto.invoiceDate || null, issuedToCouncil: dto.issuedToCouncil,
        description: dto.description || `PO ${nums}`, purchaseOrderId: poList.length === 1 ? poList[0] : null, lines: apLines, gstOverride: overrides.length > 0, checkDuplicate: true,
        duplicateOverrideReason: dto.duplicateOverrideReason,
      });
      for (const l of direct) await c.query(`INSERT INTO property.ap_invoice_direct_line (invoice_id, description, amount, account_code, cost_centre_id, job_id) VALUES ($1,$2,$3,$4,$5,$6)`,
        [bill.id, l.description, round2(l.amount), l.accountCode, l.costCentreId || null, l.jobId || null]);
      for (const o of overrides) await c.query(`INSERT INTO property.ap_match_override (invoice_id, po_line_id, field, from_value, to_value, reason, changed_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [bill.id, o.poLineId, o.field, String(o.from), String(o.to), dto.recodeReason, user]);
      for (const t of toLiquidate) {
        await c.query(`UPDATE property.purchase_order_line SET quantity_invoiced = quantity_invoiced + $2 WHERE id=$1`, [t.lineId, t.qty]);
        if (t.commitmentId) {
          const cm = (await c.query(`SELECT amount FROM property.gl_commitment WHERE id=$1`, [t.commitmentId])).rows[0];
          const remaining = round2(Math.max(0, Number(cm.amount) - t.net));
          await c.query(`UPDATE property.gl_commitment SET amount=$2, status=$3 WHERE id=$1`, [t.commitmentId, remaining, remaining <= 0.005 ? 'liquidated' : 'open']);
        }
      }
      for (const p of poList) await this.refreshPoStatus(c, p);
      return { ...bill, orders: poList.length, overrides: overrides.length, directLines: direct.length };
    });
  }

  /** Recompute the PO status from its line receipt/invoice progress. */
  private async refreshPoStatus(c: any, poId: string) {
    const po = (await c.query(`SELECT status FROM property.purchase_order WHERE id=$1`, [poId])).rows[0];
    if (!po || ['cancelled', 'closed'].includes(po.status)) return;
    const agg = (await c.query(
      `SELECT COALESCE(sum(quantity),0) AS ordered, COALESCE(sum(quantity_received),0) AS received, COALESCE(sum(quantity_invoiced),0) AS invoiced
         FROM property.purchase_order_line WHERE po_id=$1`, [poId])).rows[0];
    const ordered = Number(agg.ordered), received = Number(agg.received), invoiced = Number(agg.invoiced);
    let status = po.status;
    if (invoiced >= ordered - 0.0001 && ordered > 0) status = 'invoiced';
    else if (invoiced > 0) status = 'part_invoiced';
    else if (received >= ordered - 0.0001 && ordered > 0) status = 'received';
    else if (received > 0) status = 'part_received';
    // don't regress a 'sent' PO back to 'approved'
    else status = po.status === 'sent' ? 'sent' : po.status;
    await c.query(`UPDATE property.purchase_order SET status=$2 WHERE id=$1`, [poId, status]);
  }

  // ---- Year-end: carry forward open commitments -----------------------------
  /** Carry open purchase-order commitments into the next financial year (the
   *  "committed brought forward" a council runs at year end). */
  async carryForwardCommitments(council: string, user: string | null, dto: { fromYearId?: string; toYearId?: string }) {
    return this.tenant.withUser(council, user, async (c) => {
      const from = dto.fromYearId || (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0]?.id;
      const to = dto.toYearId;
      if (!from || !to) throw new BadRequestException('Choose the year to carry from and to');
      const pos = (await c.query(
        `SELECT DISTINCT po.id FROM property.purchase_order po
           JOIN property.gl_commitment cm ON cm.purchase_order_id=po.id AND cm.status='open' AND cm.amount>0
          WHERE po.financial_year_id=$1 AND po.status IN ('approved','sent','part_received','received','part_invoiced')`, [from])).rows;
      let moved = 0;
      for (const p of pos) {
        await c.query(`UPDATE property.gl_commitment SET financial_year_id=$2 WHERE purchase_order_id=$1 AND status='open'`, [p.id, to]);
        await c.query(`UPDATE property.purchase_order SET financial_year_id=$2, carried_forward=true, updated_by=$3 WHERE id=$1`, [p.id, to, user]);
        moved += 1;
      }
      return { carriedForward: moved };
    });
  }

  // ---- Dashboard ------------------------------------------------------------
  async dashboard(council: string) {
    const q = (sql: string, p: any[] = []) => this.tenant.query<any>(council, sql, p);
    const counts = (await q(
      `SELECT
         count(*) FILTER (WHERE status='draft') AS draft,
         count(*) FILTER (WHERE status='pending_second') AS pending_second,
         count(*) FILTER (WHERE status IN ('approved','sent','part_received','received','part_invoiced')) AS open,
         count(*) FILTER (WHERE status='invoiced') AS invoiced
       FROM property.purchase_order`))[0];
    const reqCounts = (await q(`SELECT count(*) FILTER (WHERE status='submitted') AS submitted FROM property.purchase_requisition`))[0];
    const committed = (await q(`SELECT COALESCE(sum(amount),0) AS c FROM property.gl_commitment WHERE status='open' AND purchase_order_id IS NOT NULL`))[0];
    const pendingApprovals = await q(
      `SELECT po.id, po.po_number AS "poNumber", cr.name AS "creditor", po.total, po.status
         FROM property.purchase_order po JOIN property.ap_creditor cr ON cr.id=po.creditor_id
        WHERE po.status IN ('draft','pending_second') ORDER BY po.created_at DESC LIMIT 12`);
    const topCommitted = await q(
      `SELECT a.code, a.name, COALESCE(sum(cm.amount),0) AS committed
         FROM property.gl_commitment cm JOIN property.gl_account a ON a.id=cm.account_id
        WHERE cm.status='open' AND cm.purchase_order_id IS NOT NULL GROUP BY a.code, a.name ORDER BY committed DESC LIMIT 8`);
    return {
      openPurchaseOrders: Number(counts.open || 0),
      draftPurchaseOrders: Number(counts.draft || 0),
      awaitingApproval: Number(counts.draft || 0) + Number(counts.pending_second || 0),
      submittedRequisitions: Number(reqCounts.submitted || 0),
      totalCommitted: round2(Number(committed.c || 0)),
      pendingApprovals, topCommitted,
    };
  }

  /** Budget availability for expense accounts, incl. committed (from finance). */
  async budgetAvailability(council: string, yearId?: string) {
    const fy = yearId || (await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0]?.id;
    if (!fy) return { financialYearId: null, accounts: [] };
    const all = (await this.finance.budgetVsActual(council, fy)).filter((a: any) => a.accountType === 'expense');
    // budgetVsActual only lists accounts with a budget or postings; also surface
    // expense accounts we've committed against (even unbudgeted) so nothing hides.
    const seen = new Set(all.map((a: any) => a.code));
    const extra = await this.tenant.query<any>(council,
      `SELECT a.code, a.name, COALESCE(sum(cm.amount),0) AS committed
         FROM property.gl_commitment cm JOIN property.gl_account a ON a.id=cm.account_id
        WHERE cm.financial_year_id=$1 AND cm.status='open' AND a.account_type='expense'
        GROUP BY a.code, a.name`, [fy]);
    for (const e of extra) {
      if (seen.has(e.code)) continue;
      const committed = round2(Number(e.committed));
      all.push({ code: e.code, name: e.name, accountType: 'expense', budget: 0, actual: 0, committed, available: round2(-committed), variance: 0, variancePct: null });
    }
    return { financialYearId: fy, accounts: all.filter((a: any) => a.budget || a.committed || a.actual) };
  }

  // ---- Tendering / quotations (LG Act s55) ----------------------------------
  private readonly TENDER_METHODS = new Set(['quote', 'selective_tender', 'open_tender', 'expression_of_interest']);
  /** Whether a method satisfies s55 for a given value: at/above the tender
   *  threshold a formal tender (open/selective) is required, not quotes. */
  private methodCompliant(method: string, value: number, threshold: number): boolean {
    if (value < threshold) return true;
    return method === 'open_tender' || method === 'selective_tender';
  }
  /* One predicate for the tender register and the count beside it, so the heading
     can never describe a different set from the rows. */
  private tendersWhere(status?: string) {
    const params: any[] = []; const where: string[] = [];
    if (status) { params.push(status); where.push(`t.status=$${params.length}`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  async listTenders(council: string, status?: string) {
    const { wsql, params } = this.tendersWhere(status);
    return this.tenant.query(council,
      `SELECT t.id, t.tender_number AS "tenderNumber", t.title, t.category, t.method, t.estimated_value AS "estimatedValue",
              t.status, t.close_date AS "closeDate", t.s55_required AS "s55Required", t.compliant,
              t.awarded_value AS "awardedValue", t.contract_id AS "contractId", cr.name AS "awardedTo",
              (SELECT count(*)::int FROM property.procurement_tender_response r WHERE r.tender_id=t.id) AS "responseCount"
         FROM property.procurement_tender t
         LEFT JOIN property.ap_creditor cr ON cr.id=t.awarded_creditor_id
        ${wsql}
        ORDER BY t.created_at DESC LIMIT ${TENDERS_CAP}`, params);
  }

  /**
   * How many tenders and quotations the filters really match, and the value
   * awarded across all of them, against the 500 the register shows.
   *
   * This register is the evidence that the council followed s55 of the Local
   * Government Act, and it also carries the `compliant` flag that says where it
   * did not. So the two numbers that matter most are the ones the cap was hiding:
   * how many procurements there were, and how many of them were non-compliant. A
   * non-compliance rate computed over the most recent 500 of 1,800 is not a rate
   * of anything, and it is the figure an internal auditor asks this screen for.
   *
   * `nonCompliant` is therefore counted in the database over the whole filtered
   * set, alongside the awarded value. There is no clever way to be wrong about a
   * count of breaches: a smaller number reads as a better council.
   */
  async tendersCount(council: string, status?: string): Promise<RegisterCount & { totalAwarded: number; nonCompliant: number }> {
    const { wsql, params } = this.tendersWhere(status);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(t.awarded_value),0) AS awarded,
              count(*) FILTER (WHERE t.compliant = false)::int AS breaches
         FROM property.procurement_tender t
        ${wsql}`, params);
    return {
      total: Number(r?.n || 0), cap: TENDERS_CAP,
      totalAwarded: round2(Number(r?.awarded || 0)),
      nonCompliant: Number(r?.breaches || 0),
    };
  }
  async getTender(council: string, id: string) {
    const t = (await this.tenant.query<any>(council,
      `SELECT t.*, t.tender_number AS "tenderNumber", t.estimated_value AS "estimatedValue", t.close_date AS "closeDate",
              t.s55_required AS "s55Required", t.awarded_creditor_id AS "awardedCreditorId", t.awarded_value AS "awardedValue",
              t.contract_id AS "contractId", cr.name AS "awardedTo"
         FROM property.procurement_tender t LEFT JOIN property.ap_creditor cr ON cr.id=t.awarded_creditor_id WHERE t.id=$1`, [id]))[0];
    if (!t) throw new NotFoundException('Tender not found');
    t.responses = await this.tenant.query(council,
      `SELECT r.id, r.creditor_id AS "creditorId", r.supplier_name AS "supplierName", r.amount, r.submitted_date AS "submittedDate",
              r.is_recommended AS "isRecommended", r.notes
         FROM property.procurement_tender_response r WHERE r.tender_id=$1 ORDER BY r.amount NULLS LAST`, [id]);
    return t;
  }
  async saveTender(council: string, user: string | null, dto: any) {
    if (!dto.title) throw new BadRequestException('A tender needs a title');
    const method = this.TENDER_METHODS.has(dto.method) ? dto.method : 'quote';
    const value = round2(Number(dto.estimatedValue || 0));
    const st = await this.settings(council);
    const threshold = Number(st.tenderThreshold || 250000);
    const s55Required = value >= threshold;
    const compliant = this.methodCompliant(method, value, threshold);
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.procurement_tender SET title=$2, category=$3, method=$4, estimated_value=$5,
                  close_date=$6, s55_required=$7, compliant=$8, notes=$9, updated_at=now()
            WHERE id=$1 AND status NOT IN ('awarded') RETURNING id`,
          [dto.id, dto.title, dto.category || null, method, value, dto.closeDate || null, s55Required, compliant, dto.notes || null]);
        if (!r.rowCount) throw new BadRequestException('An awarded tender cannot be edited.');
        return { id: dto.id, s55Required, compliant };
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('TENDER_NUMBER') AS n`)).rows[0].n;
      const r = await c.query(
        `INSERT INTO property.procurement_tender (tender_number, title, category, method, estimated_value, status, close_date, s55_required, compliant, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10) RETURNING id`,
        [num, dto.title, dto.category || null, method, value, dto.closeDate || null, s55Required, compliant, dto.notes || null, user]);
      return { id: r.rows[0].id, tenderNumber: num, s55Required, compliant };
    });
  }
  async setTenderStatus(council: string, user: string | null, id: string, status: string) {
    if (!['draft', 'invited', 'evaluating', 'declined', 'cancelled'].includes(status)) throw new BadRequestException('Invalid status');
    return this.tenant.withUser(council, user, async (c) => {
      /* TWO CASES, TWO ANSWERS. The single guarded UPDATE could not tell a
         tender that is awarded from a tender that is not there, and answered
         both with "An awarded tender cannot change status." An officer who had
         the wrong id then went looking for an award that did not exist. The
         row is read first so the refusal names what is actually wrong. */
      const t = (await c.query(`SELECT status FROM property.procurement_tender WHERE id=$1`, [id])).rows[0];
      if (!t) throw new NotFoundException('Tender not found');
      if (t.status === 'awarded') throw new BadRequestException('An awarded tender cannot change status.');
      await c.query(`UPDATE property.procurement_tender SET status=$2, updated_at=now() WHERE id=$1`, [id, status]);
      return { id, status };
    });
  }
  async addTenderResponse(council: string, user: string | null, tenderId: string, dto: any) {
    if (!dto.supplierName && !dto.creditorId) throw new BadRequestException('A response needs a supplier');
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT id FROM property.procurement_tender WHERE id=$1`, [tenderId])).rows[0];
      if (!t) throw new NotFoundException('Tender not found');
      let name = dto.supplierName;
      if (!name && dto.creditorId) name = (await c.query(`SELECT name FROM property.ap_creditor WHERE id=$1`, [dto.creditorId])).rows[0]?.name || 'Supplier';
      const r = await c.query(
        `INSERT INTO property.procurement_tender_response (tender_id, creditor_id, supplier_name, amount, submitted_date, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [tenderId, dto.creditorId || null, name, round2(Number(dto.amount || 0)), dto.submittedDate || null, dto.notes || null, user]);
      await c.query(`UPDATE property.procurement_tender SET status=CASE WHEN status='draft' THEN 'evaluating' ELSE status END, updated_at=now() WHERE id=$1`, [tenderId]);
      return { id: r.rows[0].id };
    });
  }
  async removeTenderResponse(council: string, user: string | null, responseId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.procurement_tender_response WHERE id=$1`, [responseId]);
      if (!r.rowCount) throw new NotFoundException('Response not found');
      return { removed: responseId };
    });
  }
  /** Award a tender to a response → creates a contract in the register. Blocks a
   *  non-compliant award (a value at/above the s55 threshold sourced by quotes)
   *  unless explicitly overridden with a recorded reason. */
  async awardTender(council: string, user: string | null, tenderId: string, dto: { responseId?: string; creditorId?: string; amount?: number; startDate?: string; endDate?: string; override?: boolean; overrideReason?: string }) {
    const st = await this.settings(council);
    const tenderThreshold = Number(st.tenderThreshold || 250000);
    const gipaThreshold = Number(st.gipaThreshold || 150000);
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT * FROM property.procurement_tender WHERE id=$1`, [tenderId])).rows[0];
      if (!t) throw new NotFoundException('Tender not found');
      if (t.status === 'awarded') throw new BadRequestException('This tender is already awarded.');
      let creditorId = dto.creditorId || null, amount = dto.amount != null ? round2(Number(dto.amount)) : null, supplierName: string | null = null;
      if (dto.responseId) {
        const resp = (await c.query(`SELECT * FROM property.procurement_tender_response WHERE id=$1 AND tender_id=$2`, [dto.responseId, tenderId])).rows[0];
        if (!resp) throw new NotFoundException('Response not found');
        creditorId = resp.creditor_id; amount = round2(Number(resp.amount)); supplierName = resp.supplier_name;
      }
      if (amount == null) throw new BadRequestException('Choose the winning response or enter an award amount');
      // s55 compliance: an award value at/above the threshold sourced by quotes is non-compliant.
      const compliant = this.methodCompliant(t.method, amount, tenderThreshold);
      if (!compliant && !dto.override) {
        throw new BadRequestException(`This award of $${amount.toFixed(2)} is at or above the s55 tender threshold ($${tenderThreshold.toFixed(2)}) but was sourced by "${t.method}". A formal open or selective tender is required. Override only with a recorded reason and delegation.`);
      }
      if (!supplierName && creditorId) supplierName = (await c.query(`SELECT name FROM property.ap_creditor WHERE id=$1`, [creditorId])).rows[0]?.name || null;
      const cnum = (await c.query(`SELECT meta.next_sequence_value('CONTRACT_NUMBER') AS n`)).rows[0].n;
      const publishable = amount >= gipaThreshold;
      const contract = await c.query(
        `INSERT INTO property.procurement_contract (contract_number, tender_id, title, category, contractor_creditor_id, contractor_name, value, start_date, end_date, status, gipa_publishable, awarded_date, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',$10,current_date,$11,$12) RETURNING id`,
        [cnum, tenderId, t.title, t.category, creditorId, supplierName, amount, dto.startDate || null, dto.endDate || null, publishable, dto.overrideReason || null, user]);
      await c.query(
        `UPDATE property.procurement_tender SET status='awarded', awarded_creditor_id=$2, awarded_value=$3, contract_id=$4, compliant=$5, updated_at=now() WHERE id=$1`,
        [tenderId, creditorId, amount, contract.rows[0].id, compliant]);
      if (dto.responseId) await c.query(`UPDATE property.procurement_tender_response SET is_recommended=(id=$1) WHERE tender_id=$2`, [dto.responseId, tenderId]);
      return { contractId: contract.rows[0].id, contractNumber: cnum, value: amount, gipaPublishable: publishable, compliant, overridden: !compliant };
    });
  }

  // ---- Contracts register (GIPA s.27E) --------------------------------------
  /* One predicate for the contracts register and the count beside it. */
  private contractsWhere(opts: { status?: string; publishable?: boolean }) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`k.status=$${params.length}`); }
    if (opts.publishable) where.push(`k.gipa_publishable`);
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  async listContracts(council: string, opts: { status?: string; publishable?: boolean } = {}) {
    const { wsql, params } = this.contractsWhere(opts);
    return this.tenant.query(council,
      `SELECT k.id, k.contract_number AS "contractNumber", k.title, k.category, k.contractor_name AS "contractorName",
              k.value, k.start_date AS "startDate", k.end_date AS "endDate", k.status, k.gipa_publishable AS "gipaPublishable",
              k.awarded_date AS "awardedDate", k.tender_id AS "tenderId", t.tender_number AS "tenderNumber"
         FROM property.procurement_contract k LEFT JOIN property.procurement_tender t ON t.id=k.tender_id
        ${wsql}
        ORDER BY k.awarded_date DESC NULLS LAST, k.created_at DESC LIMIT ${CONTRACTS_CAP}`, params);
  }

  /**
   * How many contracts the filters really match, and their value across all of
   * them, against the 500 the register shows.
   *
   * This register is not only for the council's own use. Section 27E of the GIPA
   * Act requires a council to keep and publish a register of contracts over
   * $150,000, and the `publishable` filter on the list above is what produces it.
   * A capped register meant the published list was the most recent 500 contracts
   * that qualified, presented as the register - a statutory disclosure with older
   * contracts missing and nothing on the page admitting it. That is a different
   * class of defect from an officer not finding a row: it is the council
   * publishing an incomplete statutory register.
   *
   * The value is summed in the database over the whole filtered set, because the
   * total value of contracts on foot is a figure that goes to the audit committee.
   */
  async contractsCount(council: string, opts: { status?: string; publishable?: boolean } = {}): Promise<RegisterCount & { totalValue: number }> {
    const { wsql, params } = this.contractsWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(k.value),0) AS val
         FROM property.procurement_contract k
        ${wsql}`, params);
    return { total: Number(r?.n || 0), cap: CONTRACTS_CAP, totalValue: round2(Number(r?.val || 0)) };
  }
  async getContract(council: string, id: string) {
    const k = (await this.tenant.query<any>(council,
      `SELECT k.*, k.contract_number AS "contractNumber", k.contractor_name AS "contractorName",
              k.start_date AS "startDate", k.end_date AS "endDate", k.gipa_publishable AS "gipaPublishable",
              k.tender_id AS "tenderId", t.tender_number AS "tenderNumber"
         FROM property.procurement_contract k LEFT JOIN property.procurement_tender t ON t.id=k.tender_id WHERE k.id=$1`, [id]))[0];
    if (!k) throw new NotFoundException('Contract not found');
    return k;
  }
  /** Create or update a contract directly (e.g. legacy contracts entered into the register). */
  async saveContract(council: string, user: string | null, dto: any) {
    if (!dto.title) throw new BadRequestException('A contract needs a title');
    const st = await this.settings(council);
    const value = round2(Number(dto.value || 0));
    const publishable = value >= Number(st.gipaThreshold || 150000);
    const status = ['active', 'expired', 'completed', 'terminated'].includes(dto.status) ? dto.status : 'active';
    return this.tenant.withUser(council, user, async (c) => {
      let contractorName = dto.contractorName || null;
      if (!contractorName && dto.contractorCreditorId) contractorName = (await c.query(`SELECT name FROM property.ap_creditor WHERE id=$1`, [dto.contractorCreditorId])).rows[0]?.name || null;
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.procurement_contract SET title=$2, category=$3, contractor_creditor_id=$4, contractor_name=$5,
                  value=$6, start_date=$7, end_date=$8, status=$9, gipa_publishable=$10, description=$11, notes=$12, updated_at=now()
            WHERE id=$1 RETURNING id`,
          [dto.id, dto.title, dto.category || null, dto.contractorCreditorId || null, contractorName, value,
           dto.startDate || null, dto.endDate || null, status, publishable, dto.description || null, dto.notes || null]);
        if (!r.rowCount) throw new NotFoundException('Contract not found');
        return { id: dto.id };
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('CONTRACT_NUMBER') AS n`)).rows[0].n;
      const r = await c.query(
        `INSERT INTO property.procurement_contract (contract_number, title, category, contractor_creditor_id, contractor_name, value, start_date, end_date, status, gipa_publishable, awarded_date, description, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11::date,current_date),$12,$13,$14) RETURNING id`,
        [num, dto.title, dto.category || null, dto.contractorCreditorId || null, contractorName, value, dto.startDate || null,
         dto.endDate || null, status, publishable, dto.awardedDate || null, dto.description || null, dto.notes || null, user]);
      return { id: r.rows[0].id, contractNumber: num, gipaPublishable: publishable };
    });
  }
}
