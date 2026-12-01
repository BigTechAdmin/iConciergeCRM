import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { ApService } from '../ap/ap.service';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';

import { round2 } from '../common/money';
/* =============================================================================
 * CONTRACT MANAGEMENT.
 *
 * The register already existed: a council must publish its contracts at or above
 * the GIPA threshold, and `property.procurement_contract` answers that. This
 * service is everything else, and it is built around two ideas.
 *
 * ---- 1. A CONTRACT'S VALUE IS A CALCULATION ------------------------------
 *
 * `value` is the ORIGINAL awarded value and is never edited after award.
 * `current_value` is original plus approved variations, maintained by the
 * trigger in migration 0304 and never written from here. So "what did this
 * contract start at, what is it now, and who approved the difference" is three
 * answerable questions rather than one field that has lost two of them.
 *
 * ---- 2. A COMPLIANCE DOCUMENT THAT HAS EXPIRED IS A REFUSAL --------------
 *
 * `engagementCheck` answers "may this contractor be engaged or paid" with the
 * reasons attached, computed from the expiry dates against today and from the
 * council's own list of what every contractor must hold. The requirement is
 * explicit that an expired or MISSING document must restrict further engagement,
 * and "missing" is only computable because the requirement list exists: without
 * it a contractor with no certificate at all looks compliant, because nothing
 * they hold has expired.
 *
 * Whether it REFUSES or only warns is a council's setting, because councils
 * genuinely differ and a product that chose would either be overridden on the
 * first day or would stop a works crew at eight in the morning.
 *
 * ---- WHAT IS DELIBERATELY NOT HERE ---------------------------------------
 *
 * NO SEPARATE APPROVAL MECHANISM FOR A VARIATION. A variation goes through
 * `property.approval_request`, the same inbox a leave request, a timesheet and a
 * purchase go through, routed up the reporting line to the first position whose
 * delegation covers the amount. The decision reaches the variation through the
 * `approval_id` link, in `ApprovalsService.decide`, which is where the decision
 * exists. A second approval mechanism is a second place for an approval to go
 * missing, and this product has already had that defect once with timesheets.
 * ===========================================================================*/

const num = (v: any) => (v == null || v === '' ? 0 : Number(v));
const CONTRACTS_CAP = 500;

/** The five criteria a contractor is scored on, and the column each one is in. */
const SCORES: Array<[string, string]> = [
  ['quality', 'Quality of work'], ['timeliness', 'Timeliness'], ['safety', 'Safety'],
  ['cost_control', 'Cost control'], ['communication', 'Communication'],
];

@Injectable()
export class ContractsService {
  private readonly log = new Logger('ContractsService');

  constructor(
    private readonly tenant: TenantService,
    private readonly email: EmailService,
    private readonly ap: ApService,
  ) {}

  /** Pay a released cash retention or deposit back to the contractor as an AP
   *  bill (M07 WP02.14), debiting the account it was held in. A bank guarantee or
   *  insurance bond is not money and is simply returned. */
  private async payReleaseThroughAp(c: PoolClient, user: string | null, s: any, amount: number, securityId: string) {
    if (!['retention', 'security_deposit', 'cash_bond'].includes(s.kind)) throw new BadRequestException('Only cash held (a retention, security deposit or cash bond) is paid back; a guarantee or bond is returned, not paid.');
    const k = (await c.query<any>(`SELECT contractor_creditor_id, contract_number, title FROM property.procurement_contract WHERE id=$1`, [s.contract_id])).rows[0];
    if (!k?.contractor_creditor_id) throw new BadRequestException('Link the contractor\'s creditor record to the contract first; a retention is paid back only to a creditor.');
    const bill = await this.ap.createInvoiceTx(c, user, { creditorId: k.contractor_creditor_id, supplierRef: `${k.contract_number || ''} retention`.trim(),
      description: `Release of ${s.kind.replace('_', ' ')} on ${k.contract_number || ''} ${k.title || ''}`.trim().slice(0, 200),
      lines: [{ description: `Release of ${s.kind.replace('_', ' ')}${s.reference ? ` ${s.reference}` : ''}`, amount, taxable: false, expenseAccountCode: s.held_account_code || '2500' }] });
    await c.query(`UPDATE property.contract_security SET ap_invoice_id=$2, bill_number=$3 WHERE id=$1`, [securityId, bill.id, bill.billNumber]);
    return bill.billNumber as string;
  }

  private async settings(c: PoolClient) {
    const [s] = (await c.query<any>(
      `SELECT default_notice_days, security_notice_days, compliance_notice_days,
              po_tolerance_percent, records_notify_email, compliance_blocks_orders
         FROM property.contract_settings WHERE id=1`)).rows;
    return s || {};
  }

  /* =========================================================================
   * 1. SETTINGS, TYPES AND THE COMPLIANCE LIST
   * ===================================================================== */

  async settingsFor(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT default_notice_days AS "defaultNoticeDays",
              security_notice_days AS "securityNoticeDays",
              compliance_notice_days AS "complianceNoticeDays",
              po_tolerance_percent AS "poTolerancePercent",
              records_notify_email AS "recordsNotifyEmail",
              compliance_blocks_orders AS "complianceBlocksOrders",
              updated_at AS "updatedAt"
         FROM property.contract_settings WHERE id=1`);
    return s || {};
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const tol = dto?.poTolerancePercent == null ? null : num(dto.poTolerancePercent);
    if (tol != null && tol < 0) throw new BadRequestException('A tolerance is a percentage and cannot be negative.');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.contract_settings
            SET default_notice_days = COALESCE($1, default_notice_days),
                security_notice_days = COALESCE($2, security_notice_days),
                compliance_notice_days = COALESCE($3, compliance_notice_days),
                po_tolerance_percent = COALESCE($4, po_tolerance_percent),
                records_notify_email = COALESCE($5, records_notify_email),
                compliance_blocks_orders = COALESCE($6, compliance_blocks_orders),
                updated_by = $7
          WHERE id = 1`,
        [dto?.defaultNoticeDays == null ? null : Math.max(0, Number(dto.defaultNoticeDays)),
          dto?.securityNoticeDays == null ? null : Math.max(0, Number(dto.securityNoticeDays)),
          dto?.complianceNoticeDays == null ? null : Math.max(0, Number(dto.complianceNoticeDays)),
          tol, dto?.recordsNotifyEmail == null ? null : String(dto.recordsNotifyEmail).trim() || null,
          dto?.complianceBlocksOrders == null ? null : dto.complianceBlocksOrders === true, user]);
      /* Read back on the transaction's own client. Going through the pool reads a
         different connection and answers with the row as it was BEFORE the save,
         to the one person who had just acted: the rule from migration 0300. */
      const [s] = (await c.query<any>(
        `SELECT default_notice_days AS "defaultNoticeDays", security_notice_days AS "securityNoticeDays",
                compliance_notice_days AS "complianceNoticeDays", po_tolerance_percent AS "poTolerancePercent",
                records_notify_email AS "recordsNotifyEmail", compliance_blocks_orders AS "complianceBlocksOrders",
                updated_at AS "updatedAt"
           FROM property.contract_settings WHERE id=1`)).rows;
      return s;
    });
  }

  listTypes(council: string) {
    return this.tenant.query<any>(council,
      `SELECT t.id, t.code, t.name, t.description, t.category,
              t.expects_tender AS "expectsTender", t.notice_days AS "noticeDays",
              t.defects_months AS "defectsMonths", t.retention_percent AS "retentionPercent",
              t.template_text AS "templateText", t.is_active AS "isActive", t.sort_order AS "sortOrder",
              (SELECT count(*)::int FROM property.contract_type_checklist cl
                WHERE cl.contract_type_id = t.id AND cl.phase='planning') AS "planningItems",
              (SELECT count(*)::int FROM property.contract_type_checklist cl
                WHERE cl.contract_type_id = t.id AND cl.phase='closure') AS "closureItems",
              (SELECT count(*)::int FROM property.procurement_contract c WHERE c.contract_type_id = t.id) AS contracts
         FROM property.contract_type t
        ORDER BY t.is_active DESC, t.sort_order, t.code`);
  }

  async getType(council: string, id: string) {
    const [t] = await this.tenant.query<any>(council,
      `SELECT id, code, name, description, category, expects_tender AS "expectsTender",
              notice_days AS "noticeDays", defects_months AS "defectsMonths",
              retention_percent AS "retentionPercent", template_text AS "templateText",
              is_active AS "isActive", sort_order AS "sortOrder"
         FROM property.contract_type WHERE id=$1`, [id]);
    if (!t) throw new NotFoundException('That contract type is not there.');
    const checklist = await this.tenant.query<any>(council,
      `SELECT id, phase, label, detail, is_required AS "isRequired", sort_order AS "sortOrder"
         FROM property.contract_type_checklist WHERE contract_type_id=$1
        ORDER BY phase, sort_order, label`, [id]);
    return { ...t, checklist };
  }

  async saveType(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim();
    const name = String(dto?.name || '').trim();
    if (!code) throw new BadRequestException('A contract type needs a code.');
    if (!name) throw new BadRequestException('A contract type needs a name, which is what the register groups by.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.contract_type
              SET code=$2, name=$3, description=$4, category=$5, expects_tender=$6, notice_days=$7,
                  defects_months=$8, retention_percent=$9, template_text=$10, is_active=$11,
                  sort_order=$12, updated_by=$13
            WHERE id=$1`,
          [dto.id, code, name, dto.description || null, dto.category || null, dto.expectsTender === true,
            Math.max(0, Number(dto.noticeDays ?? 90)), dto.defectsMonths == null ? null : Number(dto.defectsMonths),
            dto.retentionPercent == null ? null : num(dto.retentionPercent), dto.templateText || null,
            dto.isActive !== false, Number(dto.sortOrder ?? 100), user]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.contract_type
           (code, name, description, category, expects_tender, notice_days, defects_months,
            retention_percent, template_text, is_active, sort_order, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12) RETURNING id`,
        [code, name, dto.description || null, dto.category || null, dto.expectsTender === true,
          Math.max(0, Number(dto.noticeDays ?? 90)), dto.defectsMonths == null ? null : Number(dto.defectsMonths),
          dto.retentionPercent == null ? null : num(dto.retentionPercent), dto.templateText || null,
          dto.isActive !== false, Number(dto.sortOrder ?? 100), user]);
      return { id: r.rows[0].id };
    });
  }

  async saveTypeChecklistItem(council: string, user: string | null, dto: any) {
    if (!dto?.contractTypeId) throw new BadRequestException('Which contract type?');
    const label = String(dto?.label || '').trim();
    if (!label) throw new BadRequestException('A checklist item needs to say what has to be done.');
    const phase = dto?.phase === 'closure' ? 'closure' : 'planning';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.contract_type_checklist
              SET phase=$2, label=$3, detail=$4, is_required=$5, sort_order=$6 WHERE id=$1`,
          [dto.id, phase, label, dto.detail || null, dto.isRequired !== false, Number(dto.sortOrder ?? 100)]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.contract_type_checklist
           (contract_type_id, phase, label, detail, is_required, sort_order, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [dto.contractTypeId, phase, label, dto.detail || null, dto.isRequired !== false,
          Number(dto.sortOrder ?? 100), user]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * Remove a checklist item from the TYPE.
   *
   * Nothing already instantiated onto a contract is touched. A council that
   * stops requiring something should not have it disappear from the contracts
   * where somebody has already ticked it, because the tick is the evidence that
   * it was done while it was required.
   */
  async deleteTypeChecklistItem(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.contract_type_checklist WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('That checklist item is not there.');
      return { id, removed: true, note: 'Items already on a contract are left exactly as they are.' };
    });
  }

  listRequirements(council: string) {
    return this.tenant.query<any>(council,
      `SELECT r.id, r.code, r.name, r.description, r.applies_to_category AS "appliesToCategory",
              r.is_mandatory AS "isMandatory", r.notice_days AS "noticeDays",
              r.is_active AS "isActive", r.sort_order AS "sortOrder",
              (SELECT count(*)::int FROM property.contractor_compliance_doc d
                WHERE d.requirement_id = r.id AND d.superseded_by IS NULL) AS documents
         FROM property.compliance_requirement r
        ORDER BY r.is_active DESC, r.sort_order, r.code`);
  }

  async saveRequirement(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim();
    const name = String(dto?.name || '').trim();
    if (!code) throw new BadRequestException('A compliance requirement needs a code.');
    if (!name) throw new BadRequestException('A compliance requirement needs a name.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.compliance_requirement
              SET code=$2, name=$3, description=$4, applies_to_category=$5, is_mandatory=$6,
                  notice_days=$7, is_active=$8, sort_order=$9, updated_by=$10
            WHERE id=$1`,
          [dto.id, code, name, dto.description || null, dto.appliesToCategory || null,
            dto.isMandatory !== false, Math.max(0, Number(dto.noticeDays ?? 30)),
            dto.isActive !== false, Number(dto.sortOrder ?? 100), user]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.compliance_requirement
           (code, name, description, applies_to_category, is_mandatory, notice_days, is_active, sort_order, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`,
        [code, name, dto.description || null, dto.appliesToCategory || null, dto.isMandatory !== false,
          Math.max(0, Number(dto.noticeDays ?? 30)), dto.isActive !== false, Number(dto.sortOrder ?? 100), user]);
      return { id: r.rows[0].id };
    });
  }

  /* =========================================================================
   * 2. THE CONTRACT RECORD
   * ===================================================================== */

  async listContracts(council: string, opts: {
    q?: string; status?: string; procurementStatus?: string; typeId?: string;
    ownerUserId?: string; creditorId?: string; expiringDays?: number; includeClosed?: boolean;
  } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (!opts.includeClosed) where.push(`c.closed_at IS NULL`);
    if (opts.status) { params.push(opts.status); where.push(`c.status = $${params.length}`); }
    if (opts.procurementStatus) { params.push(opts.procurementStatus); where.push(`c.procurement_status = $${params.length}`); }
    if (opts.typeId) { params.push(opts.typeId); where.push(`c.contract_type_id = $${params.length}`); }
    if (opts.ownerUserId) { params.push(opts.ownerUserId); where.push(`c.owner_user_id = $${params.length}`); }
    if (opts.creditorId) { params.push(opts.creditorId); where.push(`c.contractor_creditor_id = $${params.length}`); }
    if (opts.expiringDays != null) {
      params.push(Math.max(0, Number(opts.expiringDays)));
      where.push(`c.end_date IS NOT NULL AND c.end_date >= current_date
                  AND c.end_date <= (current_date + ($${params.length} || ' days')::interval)::date`);
    }
    if (opts.q) {
      params.push(`%${opts.q}%`);
      where.push(`(COALESCE(c.contract_number,'') ILIKE $${params.length} OR c.title ILIKE $${params.length}
                   OR COALESCE(c.contractor_name,'') ILIKE $${params.length}
                   OR COALESCE(c.project_code,'') ILIKE $${params.length})`);
    }
    return this.tenant.query<any>(council,
      `SELECT c.id, c.contract_number AS "contractNumber", c.title, c.category,
              c.contract_type_id AS "contractTypeId", t.code AS "typeCode", t.name AS "typeName",
              c.contractor_creditor_id AS "creditorId", COALESCE(cr.name, c.contractor_name) AS contractor,
              c.value, c.current_value AS "currentValue", c.variation_count AS "variationCount",
              c.start_date AS "startDate", c.end_date AS "endDate",
              c.status, c.procurement_status AS "procurementStatus",
              c.owner_name AS "ownerName", c.owner_user_id AS "ownerUserId",
              u.display_name AS "ownerDisplayName",
              c.gipa_publishable AS "gipaPublishable", c.closed_at AS "closedAt",
              j.job_number AS "jobNumber", g.reference AS "grantReference", c.project_code AS "projectCode",
              (c.end_date - current_date) AS "daysToEnd",
              (SELECT count(*)::int FROM property.contract_variation v
                WHERE v.contract_id = c.id AND v.state = 'submitted') AS "variationsPending",
              (SELECT count(*)::int FROM property.contract_milestone m
                WHERE m.contract_id = c.id AND m.state = 'pending'
                  AND m.due_date IS NOT NULL AND m.due_date < current_date) AS "milestonesOverdue",
              (SELECT count(*)::int FROM property.contract_security s
                WHERE s.contract_id = c.id AND s.released_at IS NULL) AS "securitiesHeld",
              (SELECT COALESCE(sum(s.amount),0) FROM property.contract_security s
                WHERE s.contract_id = c.id AND s.released_at IS NULL) AS "securityHeldValue",
              (SELECT count(*)::int FROM property.contract_communication cm
                WHERE cm.contract_id = c.id AND cm.is_non_compliance AND cm.resolved_at IS NULL) AS "noticesOpen"
         FROM property.procurement_contract c
         LEFT JOIN property.contract_type t ON t.id = c.contract_type_id
         LEFT JOIN property.ap_creditor cr ON cr.id = c.contractor_creditor_id
         LEFT JOIN platform.app_user u ON u.id = c.owner_user_id
         LEFT JOIN property.job j ON j.id = c.job_id
         LEFT JOIN property.grant_award g ON g.id = c.grant_award_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY c.end_date NULLS LAST, c.contract_number
        LIMIT ${CONTRACTS_CAP}`, params);
  }

  async contractsCount(council: string, opts: { status?: string; typeId?: string; includeClosed?: boolean } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (!opts.includeClosed) where.push(`closed_at IS NULL`);
    if (opts.status) { params.push(opts.status); where.push(`status = $${params.length}`); }
    if (opts.typeId) { params.push(opts.typeId); where.push(`contract_type_id = $${params.length}`); }
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS total,
              COALESCE(sum(COALESCE(current_value, value)),0) AS "totalValue",
              COALESCE(sum(CASE WHEN status='active' THEN 1 ELSE 0 END),0)::int AS active,
              COALESCE(sum(CASE WHEN closed_at IS NOT NULL THEN 1 ELSE 0 END),0)::int AS closed
         FROM property.procurement_contract ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`, params);
    return { ...r, totalValue: round2(r?.totalValue), cap: CONTRACTS_CAP };
  }

  /**
   * One contract, with everything that hangs off it.
   *
   * `canSeeComments` decides whether contractor performance COMMENTS come back
   * at all. They are stripped here rather than hidden on screen, because a field
   * a screen declines to draw is still in the response and still in the browser's
   * network log, and the non-functional requirement is about who may SEE them.
   */
  async getContract(council: string, id: string, opts: { canSeeComments?: boolean } = {}) {
    const [c] = await this.tenant.query<any>(council,
      `SELECT c.id, c.contract_number AS "contractNumber", c.title, c.category, c.description,
              c.contract_type_id AS "contractTypeId", t.code AS "typeCode", t.name AS "typeName",
              t.defects_months AS "typeDefectsMonths", t.retention_percent AS "typeRetentionPercent",
              t.template_text AS "typeTemplate",
              c.tender_id AS "tenderId", td.tender_number AS "tenderNumber", td.method AS "tenderMethod",
              c.contractor_creditor_id AS "creditorId", c.contractor_name AS "contractorName",
              cr.name AS "creditorName", cr.creditor_number AS "creditorNumber",
              c.value, c.estimated_value AS "estimatedValue", c.current_value AS "currentValue",
              c.variation_count AS "variationCount",
              c.start_date AS "startDate", c.end_date AS "endDate", c.awarded_date AS "awardedDate",
              c.status, c.procurement_status AS "procurementStatus",
              c.gipa_publishable AS "gipaPublishable",
              c.reporting_obligations AS "reportingObligations",
              c.owner_user_id AS "ownerUserId", u.display_name AS "ownerDisplayName",
              c.owner_name AS "ownerName", c.owner_email AS "ownerEmail",
              c.job_id AS "jobId", j.job_number AS "jobNumber", j.name AS "jobName",
              c.grant_award_id AS "grantAwardId", g.reference AS "grantReference", g.title AS "grantTitle",
              c.project_code AS "projectCode", c.notice_days AS "noticeDays",
              c.practical_completion_date AS "practicalCompletionDate",
              c.defects_until AS "defectsUntil", c.final_completion_date AS "finalCompletionDate",
              c.closed_at AS "closedAt", c.closure_note AS "closureNote",
              cu.display_name AS "closedByName", c.records_notified_at AS "recordsNotifiedAt",
              c.notes, c.created_at AS "createdAt",
              (c.end_date - current_date) AS "daysToEnd"
         FROM property.procurement_contract c
         LEFT JOIN property.contract_type t ON t.id = c.contract_type_id
         LEFT JOIN property.procurement_tender td ON td.id = c.tender_id
         LEFT JOIN property.ap_creditor cr ON cr.id = c.contractor_creditor_id
         LEFT JOIN platform.app_user u ON u.id = c.owner_user_id
         LEFT JOIN platform.app_user cu ON cu.id = c.closed_by
         LEFT JOIN property.job j ON j.id = c.job_id
         LEFT JOIN property.grant_award g ON g.id = c.grant_award_id
        WHERE c.id=$1`, [id]);
    if (!c) throw new NotFoundException('That contract is not there.');

    const checklist = await this.tenant.query<any>(council,
      `SELECT ci.id, ci.phase, ci.label, ci.detail, ci.is_required AS "isRequired",
              ci.is_done AS "isDone", ci.done_at AS "doneAt", ci.note, ci.sort_order AS "sortOrder",
              du.display_name AS "doneByName"
         FROM property.contract_checklist_item ci
         LEFT JOIN platform.app_user du ON du.id = ci.done_by
        WHERE ci.contract_id=$1 ORDER BY ci.phase, ci.sort_order, ci.label`, [id]);
    const milestones = await this.tenant.query<any>(council,
      `SELECT m.id, m.kind, m.name, m.detail, m.due_date AS "dueDate", m.value,
              m.grant_award_id AS "grantAwardId", gm.reference AS "grantReference",
              m.claim_due_date AS "claimDueDate", m.claimed_at AS "claimedAt", m.claimed_amount AS "claimedAmount",
              m.state, m.completed_date AS "completedDate", m.notice_days AS "noticeDays", m.note,
              m.sort_order AS "sortOrder",
              (m.due_date - current_date) AS "daysToDue",
              cb.display_name AS "completedByName"
         FROM property.contract_milestone m
         LEFT JOIN property.grant_award gm ON gm.id = m.grant_award_id
         LEFT JOIN platform.app_user cb ON cb.id = m.completed_by
        WHERE m.contract_id=$1 ORDER BY m.due_date NULLS LAST, m.sort_order`, [id]);
    const variations = await this.tenant.query<any>(council,
      `SELECT v.id, v.variation_number AS "variationNumber", v.kind, v.title, v.description, v.reason,
              v.value_change AS "valueChange", v.time_change_days AS "timeChangeDays",
              v.revised_end_date AS "revisedEndDate", v.state,
              v.requested_at AS "requestedAt", rb.display_name AS "requestedByName",
              v.approval_id AS "approvalId", a.reference AS "approvalReference", a.status AS "approvalStatus",
              v.decided_at AS "decidedAt", db.display_name AS "decidedByName", v.decision_note AS "decisionNote"
         FROM property.contract_variation v
         LEFT JOIN platform.app_user rb ON rb.id = v.requested_by
         LEFT JOIN platform.app_user db ON db.id = v.decided_by
         LEFT JOIN property.approval_request a ON a.id = v.approval_id
        WHERE v.contract_id=$1 ORDER BY v.created_at`, [id]);
    const securities = await this.tenant.query<any>(council,
      `SELECT s.id, s.kind, s.reference, s.institution, s.amount,
              s.held_from AS "heldFrom", s.release_due AS "releaseDue", s.expiry_date AS "expiryDate",
              s.released_at AS "releasedAt", s.released_amount AS "releasedAmount",
              s.release_note AS "releaseNote", s.note,
              rb.display_name AS "releasedByName",
              (s.release_due - current_date) AS "daysToRelease",
              gj.journal_number AS "journalNumber"
         FROM property.contract_security s
         LEFT JOIN platform.app_user rb ON rb.id = s.released_by
         LEFT JOIN property.gl_journal gj ON gj.id = s.gl_journal_id
        WHERE s.contract_id=$1 ORDER BY s.released_at NULLS FIRST, s.release_due NULLS LAST`, [id]);
    const communications = await this.tenant.query<any>(council,
      `SELECT cm.id, cm.happened_at AS "happenedAt", cm.kind, cm.direction, cm.with_whom AS "withWhom",
              cm.subject, cm.detail, cm.is_non_compliance AS "isNonCompliance",
              cm.response_due AS "responseDue", cm.resolved_at AS "resolvedAt",
              cm.resolved_note AS "resolvedNote", cm.officer,
              (SELECT display_name FROM platform.app_user au WHERE au.id = cm.created_by) AS "enteredBy"
         FROM property.contract_communication cm
        WHERE cm.contract_id=$1 ORDER BY cm.happened_at DESC`, [id]);
    const performance = await this.listPerformance(council, { contractId: id, canSeeComments: opts.canSeeComments });
    const lessons = await this.tenant.query<any>(council,
      `SELECT l.id, l.category, l.title, l.what_happened AS "whatHappened",
              l.what_to_change AS "whatToChange", l.changes_template AS "changesTemplate",
              l.template_changed_at AS "templateChangedAt", l.created_at AS "createdAt",
              rb.display_name AS "recordedByName"
         FROM property.contract_lesson l
         LEFT JOIN platform.app_user rb ON rb.id = l.recorded_by
        WHERE l.contract_id=$1 ORDER BY l.created_at DESC`, [id]);

    const financials = await this.financialPosition(council, id);
    const compliance = c.creditorId
      ? await this.complianceFor(council, c.creditorId, { category: c.category, contractId: id })
      : { documents: [], missing: [], expired: [], expiring: [], compliant: true };
    const closure = this.closureBlockers(c, checklist, milestones, variations, securities, performance);

    return {
      ...c,
      checklist: checklist.filter((x) => x.phase === 'planning'),
      closureChecklist: checklist.filter((x) => x.phase === 'closure'),
      milestones, variations, securities, communications, performance, lessons,
      financials, compliance,
      /* WHAT STOPS THIS CONTRACT BEING CLOSED, computed and named here rather
         than discovered when somebody presses the button. */
      closureBlockers: closure,
      canClose: closure.length === 0 && !c.closedAt,
      planningOutstanding: checklist.filter((x) => x.phase === 'planning' && x.isRequired && !x.isDone).length,
    };
  }

  /** What stops a contract being closed. Shared by the screen and by `close`. */
  private closureBlockers(c: any, checklist: any[], milestones: any[], variations: any[],
    securities: any[], performance: any[]): string[] {
    const out: string[] = [];
    if (c.closedAt) return ['This contract is already closed.'];
    const items = checklist.filter((x) => x.phase === 'closure' && x.isRequired && !x.isDone);
    for (const i of items) out.push(`Closure check outstanding: ${i.label}`);
    const held = securities.filter((s) => !s.releasedAt);
    if (held.length) {
      out.push(`${held.length} security still held (${held.map((s: any) => s.reference || s.kind).join(', ')}). `
        + 'A retention or guarantee the council never gave back is the obligation most often missed at closure.');
    }
    const pending = variations.filter((v) => v.state === 'submitted');
    if (pending.length) out.push(`${pending.length} variation still waiting on a decision.`);
    const openMilestones = milestones.filter((m) => m.state === 'pending');
    if (openMilestones.length) {
      out.push(`${openMilestones.length} milestone still pending. Mark each one met, missed or waived: `
        + 'a milestone left pending on a closed contract is a question nobody can answer afterwards.');
    }
    const unclaimed = milestones.filter((m) => m.grantAwardId && m.state === 'met' && !m.claimedAt);
    if (unclaimed.length) {
      out.push(`${unclaimed.length} grant-funded milestone has been met and not yet claimed from the funding body.`);
    }
    if (!performance.length) out.push('Contractor performance has not been scored.');
    return out;
  }

  async saveContract(council: string, user: string | null, dto: any) {
    const title = String(dto?.title || '').trim();
    if (!title) throw new BadRequestException('A contract needs a title.');
    return this.tenant.withUser(council, user, async (c) => {
      const s = await this.settings(c);
      let id: string = dto?.id;
      if (id) {
        const [cur] = (await c.query<any>(
          `SELECT id, closed_at, value FROM property.procurement_contract WHERE id=$1`, [id])).rows;
        if (!cur) throw new NotFoundException('That contract is not there.');
        if (cur.closed_at) {
          throw new BadRequestException(
            'This contract is closed. A closed contract is the record of what happened and is not edited: if '
            + 'something about it is wrong, record a communication saying so.');
        }
        /* THE ORIGINAL VALUE MAY NOT BE CHANGED ONCE THE CONTRACT IS AWARDED.
           It is the number every variation is measured from, and an edit to it
           silently restates the whole history. A change of scope after award is
           a VARIATION, which is the whole point of this module. */
        const newValue = dto?.value == null ? num(cur.value) : num(dto.value);
        const [awarded] = (await c.query<any>(
          `SELECT procurement_status FROM property.procurement_contract WHERE id=$1`, [id])).rows;
        const isAwarded = !['draft', 'planning', 'out_to_market', 'evaluating'].includes(awarded?.procurement_status);
        if (isAwarded && Math.abs(newValue - num(cur.value)) > 0.005) {
          throw new BadRequestException(
            `This contract was awarded at ${num(cur.value)}, and that figure is what every variation is measured `
            + 'from. Raise a variation instead: editing it here would restate the contract\'s whole history and '
            + 'leave nobody able to say what it started at.');
        }
        await c.query(
          `UPDATE property.procurement_contract
              SET title=$2, category=$3, description=$4, contract_type_id=$5,
                  contractor_creditor_id=$6, contractor_name=$7, value=$8, estimated_value=$9,
                  start_date=$10, end_date=$11, status=$12, procurement_status=$13,
                  awarded_date=$14, reporting_obligations=$15, owner_user_id=$16, owner_name=$17,
                  owner_email=$18, job_id=$19, grant_award_id=$20, project_code=$21, notice_days=$22,
                  practical_completion_date=$23, defects_until=$24, final_completion_date=$25,
                  notes=$26, updated_by=$27
            WHERE id=$1`,
          [id, title, dto.category || null, dto.description || null, dto.contractTypeId || null,
            dto.creditorId || null, dto.contractorName || null, newValue,
            dto.estimatedValue == null ? null : num(dto.estimatedValue),
            dto.startDate || null, dto.endDate || null, dto.status || 'active',
            dto.procurementStatus || 'in_delivery', dto.awardedDate || null,
            dto.reportingObligations || null, dto.ownerUserId || null, dto.ownerName || null,
            dto.ownerEmail || null, dto.jobId || null, dto.grantAwardId || null,
            dto.projectCode || null,
            dto.noticeDays == null ? null : Math.max(0, Number(dto.noticeDays)),
            dto.practicalCompletionDate || null, dto.defectsUntil || null, dto.finalCompletionDate || null,
            dto.notes || null, user]);
      } else {
        const number = String(dto?.contractNumber || '').trim()
          || (await c.query<any>(`SELECT meta.next_sequence_value('CONTRACT_NUMBER') AS v`)).rows[0].v;
        const r = await c.query<any>(
          `INSERT INTO property.procurement_contract
             (contract_number, title, category, description, contract_type_id, tender_id,
              contractor_creditor_id, contractor_name, value, estimated_value, start_date, end_date,
              status, procurement_status, awarded_date, reporting_obligations,
              owner_user_id, owner_name, owner_email, job_id, grant_award_id, project_code,
              notice_days, notes, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$25)
           RETURNING id`,
          [number, title, dto.category || null, dto.description || null, dto.contractTypeId || null,
            dto.tenderId || null, dto.creditorId || null, dto.contractorName || null,
            num(dto.value), dto.estimatedValue == null ? null : num(dto.estimatedValue),
            dto.startDate || null, dto.endDate || null, dto.status || 'active',
            dto.procurementStatus || 'draft', dto.awardedDate || null, dto.reportingObligations || null,
            dto.ownerUserId || null, dto.ownerName || null, dto.ownerEmail || null,
            dto.jobId || null, dto.grantAwardId || null, dto.projectCode || null,
            dto.noticeDays == null ? Number(s.default_notice_days ?? 90) : Math.max(0, Number(dto.noticeDays)),
            dto.notes || null, user]);
        id = r.rows[0].id;
      }
      /* THE CHECKLIST THE TYPE REQUIRES, instantiated onto the contract. The
         requirement asks that classifying a contract "automatically present the
         applicable planning checklist", and a copy is what makes a tick a fact
         about THIS contract rather than a change to the council's procedure. */
      const added = dto.contractTypeId ? await this.applyTypeChecklist(c, user, id, dto.contractTypeId) : 0;
      /* And the defects liability date the type implies, where the contract has a
         practical completion date and nobody has set one. Computed rather than
         typed, because it is the date the last retention cannot be released
         before and getting it wrong by a month is a real amount of money. */
      await c.query(
        `UPDATE property.procurement_contract c
            SET defects_until = (c.practical_completion_date + (t.defects_months || ' months')::interval)::date
           FROM property.contract_type t
          WHERE c.id = $1 AND c.contract_type_id = t.id
            AND c.practical_completion_date IS NOT NULL AND t.defects_months IS NOT NULL
            AND c.defects_until IS NULL`, [id]);
      const [out] = (await c.query<any>(
        `SELECT id, contract_number AS "contractNumber", current_value AS "currentValue"
           FROM property.procurement_contract WHERE id=$1`, [id])).rows;
      return { ...out, checklistItemsAdded: added };
    });
  }

  /** Copy the type's checklist onto a contract, skipping what is already there. */
  private async applyTypeChecklist(c: PoolClient, user: string | null, contractId: string, typeId: string) {
    const r = await c.query(
      `INSERT INTO property.contract_checklist_item
         (contract_id, phase, label, detail, is_required, sort_order, created_by, updated_by)
       SELECT $1, cl.phase, cl.label, cl.detail, cl.is_required, cl.sort_order, $3, $3
         FROM property.contract_type_checklist cl
        WHERE cl.contract_type_id = $2
          AND NOT EXISTS (SELECT 1 FROM property.contract_checklist_item x
                           WHERE x.contract_id = $1 AND x.phase = cl.phase AND x.label = cl.label)`,
      [contractId, typeId, user]);
    return r.rowCount || 0;
  }

  async applyChecklist(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const [ct] = (await c.query<any>(
        `SELECT contract_type_id FROM property.procurement_contract WHERE id=$1`, [id])).rows;
      if (!ct) throw new NotFoundException('That contract is not there.');
      if (!ct.contract_type_id) {
        throw new BadRequestException('This contract has no type, so there is no checklist to present. Classify it first.');
      }
      const added = await this.applyTypeChecklist(c, user, id, ct.contract_type_id);
      return { id, added };
    });
  }

  async saveChecklistItem(council: string, user: string | null, dto: any) {
    if (!dto?.id && !dto?.contractId) throw new BadRequestException('Which contract?');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const [cur] = (await c.query<any>(
          `SELECT ci.id, c.closed_at FROM property.contract_checklist_item ci
             JOIN property.procurement_contract c ON c.id = ci.contract_id WHERE ci.id=$1`, [dto.id])).rows;
        if (!cur) throw new NotFoundException('That checklist item is not there.');
        if (cur.closed_at) throw new BadRequestException('This contract is closed, so its checklist is the record of what was done.');
        const done = dto.isDone === true;
        await c.query(
          `UPDATE property.contract_checklist_item
              SET label = COALESCE($2, label), detail = COALESCE($3, detail),
                  is_required = COALESCE($4, is_required),
                  is_done = $5,
                  /* $6::uuid, explicitly. Inside a CASE expression the
                     parameter has nothing to infer its type from, so Postgres
                     reads it as text and refuses: "column done_by is of type
                     uuid but expression is of type text". */
                  done_by = CASE WHEN $5 THEN $6::uuid ELSE NULL END,
                  done_at = CASE WHEN $5 THEN now() ELSE NULL END,
                  note = COALESCE($7, note), updated_by = $6
            WHERE id=$1`,
          [dto.id, dto.label ? String(dto.label).trim() : null, dto.detail ?? null,
            dto.isRequired == null ? null : dto.isRequired !== false, done, user, dto.note ?? null]);
        return { id: dto.id, isDone: done };
      }
      const label = String(dto?.label || '').trim();
      if (!label) throw new BadRequestException('A checklist item needs to say what has to be done.');
      const r = await c.query<any>(
        `INSERT INTO property.contract_checklist_item
           (contract_id, phase, label, detail, is_required, sort_order, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id`,
        [dto.contractId, dto.phase === 'closure' ? 'closure' : 'planning', label, dto.detail || null,
          dto.isRequired !== false, Number(dto.sortOrder ?? 500), user]);
      return { id: r.rows[0].id };
    });
  }

  /* =========================================================================
   * 3. MILESTONES, REVIEWS AND DELIVERABLES
   * ===================================================================== */

  async saveMilestone(council: string, user: string | null, dto: any) {
    if (!dto?.id && !dto?.contractId) throw new BadRequestException('Which contract?');
    const name = String(dto?.name || '').trim();
    if (!dto?.id && !name) throw new BadRequestException('A milestone needs a name.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.contract_milestone
              SET kind = COALESCE($2, kind), name = COALESCE($3, name), detail = $4,
                  due_date = $5, value = $6, grant_award_id = $7, claim_due_date = $8,
                  notice_days = $9, note = $10, sort_order = COALESCE($11, sort_order), updated_by = $12
            WHERE id=$1`,
          [dto.id, dto.kind || null, name || null, dto.detail || null, dto.dueDate || null,
            dto.value == null ? null : num(dto.value), dto.grantAwardId || null, dto.claimDueDate || null,
            dto.noticeDays == null ? null : Math.max(0, Number(dto.noticeDays)), dto.note || null,
            dto.sortOrder == null ? null : Number(dto.sortOrder), user]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.contract_milestone
           (contract_id, kind, name, detail, due_date, value, grant_award_id, claim_due_date,
            notice_days, note, sort_order, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12) RETURNING id`,
        [dto.contractId, dto.kind || 'milestone', name, dto.detail || null, dto.dueDate || null,
          dto.value == null ? null : num(dto.value), dto.grantAwardId || null, dto.claimDueDate || null,
          dto.noticeDays == null ? null : Math.max(0, Number(dto.noticeDays)), dto.note || null,
          Number(dto.sortOrder ?? 100), user]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * Mark a milestone met, missed or waived.
   *
   * Three outcomes rather than a tick, and the difference matters: a milestone
   * MISSED is a fact about the contractor that the performance score and the next
   * tender evaluation both read, and recording it as "met, late" loses it.
   */
  async decideMilestone(council: string, user: string | null, id: string, dto: any) {
    const state = String(dto?.state || '').trim();
    if (!['met', 'missed', 'waived', 'cancelled', 'pending'].includes(state)) {
      throw new BadRequestException('A milestone is met, missed, waived or cancelled. Reopening one makes it pending again.');
    }
    if ((state === 'waived' || state === 'cancelled') && !String(dto?.note || '').trim()) {
      throw new BadRequestException(
        `A milestone ${state === 'waived' ? 'waived' : 'cancelled'} needs a reason, because somebody will ask why `
        + 'the contract was not held to it.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [m] = (await c.query<any>(
        `SELECT m.id, m.name, m.kind, m.value, m.grant_award_id, c.closed_at
           FROM property.contract_milestone m
           JOIN property.procurement_contract c ON c.id = m.contract_id WHERE m.id=$1`, [id])).rows;
      if (!m) throw new NotFoundException('That milestone is not there.');
      if (m.closed_at) throw new BadRequestException('This contract is closed.');
      await c.query(
        `UPDATE property.contract_milestone
            SET state=$2,
                completed_date = CASE WHEN $2 IN ('met','missed') THEN COALESCE($3::date, current_date) ELSE NULL END,
                completed_by = CASE WHEN $2 = 'pending' THEN NULL ELSE $4::uuid END,
                note = COALESCE(NULLIF($5,''), note), updated_by=$4
          WHERE id=$1`,
        [id, state, dto?.completedDate || null, user, String(dto?.note || '').trim()]);
      return {
        id, state,
        /* Said here rather than left on the screen to notice: a met milestone on
           a grant-funded contract is money the council can now ask the funding
           body for, and the claim is a separate act that gets forgotten. */
        claimable: state === 'met' && !!m.grant_award_id && num(m.value) > 0,
      };
    });
  }

  /** Record that the council has claimed a grant-funded milestone from the funder. */
  async claimMilestone(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [m] = (await c.query<any>(
        `SELECT m.id, m.name, m.state, m.value, m.grant_award_id, m.claimed_at
           FROM property.contract_milestone m WHERE m.id=$1`, [id])).rows;
      if (!m) throw new NotFoundException('That milestone is not there.');
      if (!m.grant_award_id) {
        throw new BadRequestException('That milestone is not funded by a grant, so there is nobody to claim it from.');
      }
      if (m.state !== 'met') {
        throw new BadRequestException(
          'A milestone has to be met before it can be claimed. Claiming work that has not been done is what makes a '
          + 'funding body ask for money back.');
      }
      if (m.claimed_at) throw new BadRequestException('That milestone has already been claimed.');
      const amount = dto?.amount == null ? num(m.value) : num(dto.amount);
      await c.query(
        `UPDATE property.contract_milestone SET claimed_at=now(), claimed_amount=$2, updated_by=$3 WHERE id=$1`,
        [id, amount, user]);
      return { id, claimedAmount: round2(amount) };
    });
  }

  /* =========================================================================
   * 4. VARIATIONS
   * ===================================================================== */

  async saveVariation(council: string, user: string | null, dto: any) {
    const title = String(dto?.title || '').trim();
    if (!dto?.id && !dto?.contractId) throw new BadRequestException('Which contract?');
    if (!dto?.id && !title) throw new BadRequestException('A variation needs a title saying what is changing.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const [cur] = (await c.query<any>(
          `SELECT v.id, v.state FROM property.contract_variation v WHERE v.id=$1`, [dto.id])).rows;
        if (!cur) throw new NotFoundException('That variation is not there.');
        if (cur.state !== 'draft') {
          throw new BadRequestException(
            `This variation has been ${cur.state === 'submitted' ? 'submitted for approval' : cur.state}, so it is `
            + 'no longer a draft. A change to what was approved is a further variation, which is how the trail stays '
            + 'readable.');
        }
        await c.query(
          `UPDATE property.contract_variation
              SET kind=$2, title=$3, description=$4, reason=$5, value_change=$6,
                  time_change_days=$7, revised_end_date=$8, updated_by=$9
            WHERE id=$1`,
          [dto.id, dto.kind || 'scope', title || null, dto.description || null, dto.reason || null,
            num(dto.valueChange), Math.trunc(Number(dto.timeChangeDays || 0)),
            dto.revisedEndDate || null, user]);
        return { id: dto.id };
      }
      const [contract] = (await c.query<any>(
        `SELECT id, closed_at, procurement_status FROM property.procurement_contract WHERE id=$1`, [dto.contractId])).rows;
      if (!contract) throw new NotFoundException('That contract is not there.');
      if (contract.closed_at) throw new BadRequestException('This contract is closed. A closed contract cannot be varied.');
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('CONTRACT_VARIATION_NUMBER') AS v`)).rows[0].v;
      const r = await c.query<any>(
        `INSERT INTO property.contract_variation
           (contract_id, variation_number, kind, title, description, reason, value_change,
            time_change_days, revised_end_date, state, requested_by, requested_at, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft',$10,now(),$10,$10) RETURNING id`,
        [dto.contractId, number, dto.kind || 'scope', title, dto.description || null, dto.reason || null,
          num(dto.valueChange), Math.trunc(Number(dto.timeChangeDays || 0)), dto.revisedEndDate || null, user]);
      return { id: r.rows[0].id, variationNumber: number };
    });
  }

  /**
   * Submit a variation for approval (F: route to the appropriate Director or ELT
   * member for review and approval).
   *
   * The approval goes into `property.approval_request` with kind `variation`,
   * which is the one approval mechanism in this product: the same inbox, the same
   * reporting-line routing, the same escalation. The amount it is routed on is
   * the CONTRACT'S NEW TOTAL, not the variation's own value, because the
   * delegation question is "may this person commit the council to a contract of
   * this size" and a $40,000 variation on a $3,000,000 contract is not a $40,000
   * decision.
   */
  async submitVariation(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [v] = (await c.query<any>(
        `SELECT v.*, c.contract_number, c.title AS contract_title, c.value, c.current_value, c.closed_at,
                c.end_date
           FROM property.contract_variation v
           JOIN property.procurement_contract c ON c.id = v.contract_id
          WHERE v.id=$1 FOR UPDATE OF v`, [id])).rows;
      if (!v) throw new NotFoundException('That variation is not there.');
      if (v.closed_at) throw new BadRequestException('This contract is closed.');
      if (v.state !== 'draft') throw new BadRequestException(`That variation is already ${v.state}.`);
      if (!String(v.description || '').trim()) {
        throw new BadRequestException(
          'A variation going to a Director needs the change described. "Additional works" is not something anybody '
          + 'can approve.');
      }
      if (num(v.value_change) === 0 && Number(v.time_change_days) === 0 && v.kind !== 'scope') {
        throw new BadRequestException(
          'This variation changes neither the cost nor the time. If it is a change of scope at no cost, record it as '
          + 'a scope variation so the trail says so.');
      }
      const newTotal = round2(num(v.current_value) + num(v.value_change));
      const detail = [
        `${v.contract_number || 'Contract'}: ${v.contract_title}`,
        `Variation ${v.variation_number} (${String(v.kind).replace(/_/g, ' ')}): ${v.title}`,
        '',
        String(v.description || '').trim(),
        v.reason ? `\nWhy: ${String(v.reason).trim()}` : '',
        '',
        `Contract value now: ${num(v.current_value).toFixed(2)}`,
        `This variation: ${num(v.value_change) >= 0 ? '+' : ''}${num(v.value_change).toFixed(2)}`,
        `Contract value if approved: ${newTotal.toFixed(2)}`,
        Number(v.time_change_days) !== 0
          ? `Time: ${Number(v.time_change_days) > 0 ? '+' : ''}${v.time_change_days} day(s)`
            + (v.revised_end_date ? `, revised end date ${String(v.revised_end_date).slice(0, 10)}` : '')
          : '',
      ].filter((l) => l !== '').join('\n');
      const ref = (await c.query<any>(`SELECT meta.next_ref('seq_approval_request','APR-',4) AS ref`)).rows[0].ref;
      /* The approver: whoever the caller names, or the position whose purchase
         limit covers the contract's new total, walked up from the requester. The
         routing itself belongs to the approvals service, so this asks the same
         question its own `routePurchase` does rather than inventing a second
         answer. */
      let approverPositionId: string | null = dto?.approverPositionId || null;
      if (!approverPositionId && dto?.requesterEmployeeId) {
        approverPositionId = await this.routeByLimit(c, dto.requesterEmployeeId, newTotal);
      }
      const a = await c.query<any>(
        `INSERT INTO property.approval_request
           (reference, kind, title, detail, amount, requester_employee_id, approver_position_id, status, due_at, created_by)
         VALUES ($1,'variation',$2,$3,$4,$5,$6,'pending', now() + interval '5 days', $7) RETURNING id`,
        [ref, `Variation ${v.variation_number}: ${v.title}`.slice(0, 200), detail, newTotal,
          dto?.requesterEmployeeId || null, approverPositionId, user]);
      await c.query(
        `UPDATE property.contract_variation
            SET state='submitted', approval_id=$2, requested_by=COALESCE(requested_by,$3),
                requested_at=COALESCE(requested_at, now()), updated_by=$3
          WHERE id=$1`,
        [id, a.rows[0].id, user]);
      return {
        id, state: 'submitted', approvalId: a.rows[0].id, approvalReference: ref,
        routedOn: newTotal, approverPositionId,
      };
    });
  }

  /** The delegation walk, asked the same way the approvals service asks it. */
  private async routeByLimit(c: PoolClient, requesterEmployeeId: string, amount: number): Promise<string | null> {
    const start = (await c.query<any>(
      `SELECT pos.reports_to_id AS position_id FROM property.employee e
         JOIN property.position pos ON pos.id = e.position_id WHERE e.id=$1`, [requesterEmployeeId])).rows[0];
    let posId: string | null = start?.position_id || null;
    let last: string | null = posId;
    for (let i = 0; i < 12 && posId; i++) {
      const p = (await c.query<any>(
        `SELECT id, reports_to_id, purchase_limit FROM property.position WHERE id=$1`, [posId])).rows[0];
      if (!p) break;
      last = p.id;
      if (num(p.purchase_limit) >= amount) return p.id;
      posId = p.reports_to_id;
    }
    return last;
  }

  /** Withdraw a submitted variation, which also withdraws the approval. */
  async withdrawVariation(council: string, user: string | null, id: string, dto: any = {}) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('A withdrawn variation needs a reason.');
    return this.tenant.withUser(council, user, async (c) => {
      const [v] = (await c.query<any>(
        `SELECT id, state, approval_id FROM property.contract_variation WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!v) throw new NotFoundException('That variation is not there.');
      if (!['draft', 'submitted'].includes(v.state)) {
        throw new BadRequestException(`That variation has been ${v.state} and cannot be withdrawn.`);
      }
      if (v.approval_id) {
        await c.query(
          `UPDATE property.approval_request SET status='withdrawn', decision_note=$2, updated_at=now()
            WHERE id=$1 AND status='pending'`, [v.approval_id, reason]);
      }
      await c.query(
        `UPDATE property.contract_variation
            SET state='withdrawn', decided_at=now(), decided_by=$2, decision_note=$3, updated_by=$2 WHERE id=$1`,
        [id, user, reason]);
      return { id, state: 'withdrawn' };
    });
  }

  /* =========================================================================
   * 5. SECURITIES HELD
   * ===================================================================== */

  async saveSecurity(council: string, user: string | null, dto: any) {
    if (!dto?.id && !dto?.contractId) throw new BadRequestException('Which contract?');
    const amount = num(dto?.amount);
    if (!dto?.id && !(amount > 0)) {
      throw new BadRequestException('A security of nothing is not a security. How much is the council holding?');
    }
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const [cur] = (await c.query<any>(
          `SELECT id, released_at FROM property.contract_security WHERE id=$1`, [dto.id])).rows;
        if (!cur) throw new NotFoundException('That security is not there.');
        if (cur.released_at) {
          throw new BadRequestException(
            'This security has been released, and the record of what was given back and when is not edited.');
        }
        await c.query(
          `UPDATE property.contract_security
              SET kind=$2, reference=$3, institution=$4, amount=$5, held_from=$6,
                  release_due=$7, expiry_date=$8, note=$9, updated_by=$10
            WHERE id=$1`,
          [dto.id, dto.kind || 'retention', dto.reference || null, dto.institution || null, amount,
            dto.heldFrom || null, dto.releaseDue || null, dto.expiryDate || null, dto.note || null, user]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.contract_security
           (contract_id, kind, reference, institution, amount, held_from, release_due, expiry_date, note, created_by, updated_by, held_account_code)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11) RETURNING id`,
        [dto.contractId, dto.kind || 'retention', dto.reference || null, dto.institution || null,
          amount, dto.heldFrom || null, dto.releaseDue || null, dto.expiryDate || null, dto.note || null, user, dto.heldAccountCode || null]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * Release a retention or hand a guarantee back.
   *
   * A PART release is the ordinary case on a construction contract: half the
   * retention at practical completion and half at the end of the defects
   * liability period. So a release that is less than the amount held leaves the
   * remainder held, with the release date moved on, rather than closing the row.
   */
  async releaseSecurity(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [s] = (await c.query<any>(
        `SELECT s.*, c.closed_at FROM property.contract_security s
           JOIN property.procurement_contract c ON c.id = s.contract_id WHERE s.id=$1 FOR UPDATE OF s`, [id])).rows;
      if (!s) throw new NotFoundException('That security is not there.');
      if (s.released_at) throw new BadRequestException('That security has already been released.');
      const amount = dto?.amount == null ? num(s.amount) : num(dto.amount);
      if (!(amount > 0)) throw new BadRequestException('How much is being released?');
      if (amount > num(s.amount) + 0.005) {
        throw new BadRequestException(
          `The council is holding ${num(s.amount).toFixed(2)} and this would release ${amount.toFixed(2)}. `
          + 'Giving back more than was held is not a release.');
      }
      const note = String(dto?.note || '').trim() || null;
      const partial = amount < num(s.amount) - 0.005;
      if (partial) {
        /* The part released becomes its own closed row, and what is left stays
           held with the next release date on it. Two rows rather than a
           part-released state, because "what is the council holding right now"
           then stays a sum over unreleased rows. */
        const part = (await c.query(
          `INSERT INTO property.contract_security
             (contract_id, kind, reference, institution, amount, held_from, release_due,
              released_at, released_by, released_amount, release_note, note, created_by, updated_by, held_account_code)
           VALUES ($1,$2,$3,$4,$5,$6,$7,now(),$8,$5,$9,$10,$8,$8,$11) RETURNING id`,
          [s.contract_id, s.kind, s.reference, s.institution, amount, s.held_from,
            dto?.releasedOn || null, user, note, `Part release of ${s.reference || s.kind}`, s.held_account_code || null])).rows[0];
        const partBill = dto?.payThroughAp === true ? await this.payReleaseThroughAp(c, user, s, amount, part.id) : null;
        await c.query(
          `UPDATE property.contract_security
              SET amount = amount - $2, release_due = COALESCE($3::date, release_due), updated_by=$4
            WHERE id=$1`,
          [id, amount, dto?.remainderDue || null, user]);
        return {
          id, released: amount, stillHeld: round2(num(s.amount) - amount), partial: true, billNumber: partBill,
        };
      }
      await c.query(
        `UPDATE property.contract_security
            SET released_at=now(), released_by=$2, released_amount=$3, release_note=$4, updated_by=$2 WHERE id=$1`,
        [id, user, amount, note]);
      const bill = dto?.payThroughAp === true ? await this.payReleaseThroughAp(c, user, s, amount, id) : null;
      return { id, released: amount, stillHeld: 0, partial: false, billNumber: bill };
    });
  }

  /** Everything the council is holding, across every contract. */
  async securitiesHeld(council: string, opts: { withinDays?: number } = {}) {
    const days = opts.withinDays == null ? null : Math.max(0, Number(opts.withinDays));
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.kind, s.reference, s.institution, s.amount,
              s.held_from AS "heldFrom", s.release_due AS "releaseDue", s.expiry_date AS "expiryDate",
              (s.release_due - current_date) AS "daysToRelease",
              (s.expiry_date - current_date) AS "daysToExpiry",
              c.id AS "contractId", c.contract_number AS "contractNumber", c.title AS "contractTitle",
              COALESCE(cr.name, c.contractor_name) AS contractor,
              c.owner_name AS "ownerName"
         FROM property.contract_security s
         JOIN property.procurement_contract c ON c.id = s.contract_id
         LEFT JOIN property.ap_creditor cr ON cr.id = c.contractor_creditor_id
        WHERE s.released_at IS NULL
          AND ($1::int IS NULL OR (s.release_due IS NOT NULL
               AND s.release_due <= (current_date + ($1 || ' days')::interval)::date))
        ORDER BY s.release_due NULLS LAST`, [days]);
    return {
      held: rows,
      totalHeld: round2(rows.reduce((t, r) => t + num(r.amount), 0)),
      overdue: rows.filter((r) => r.daysToRelease != null && Number(r.daysToRelease) < 0),
      /* A guarantee that expires on its own terms before the council releases it
         is the one case where doing nothing costs the COUNCIL rather than the
         contractor: the security is gone and the obligation it secured is not. */
      expiringBeforeRelease: rows.filter((r) => r.expiryDate && r.releaseDue
        && String(r.expiryDate) < String(r.releaseDue)),
    };
  }

  /* =========================================================================
   * 6. THE COMMUNICATION LOG
   * ===================================================================== */

  async saveCommunication(council: string, user: string | null, dto: any) {
    if (!dto?.id && !dto?.contractId) throw new BadRequestException('Which contract?');
    const subject = String(dto?.subject || '').trim();
    if (!dto?.id && !subject) throw new BadRequestException('What was it about?');
    if (dto?.isNonCompliance === true && !String(dto?.detail || '').trim()) {
      throw new BadRequestException(
        'A non-compliance notice needs the detail written down: what was not complied with, and what the council '
        + 'is asking for. This is the entry read out at a dispute.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.contract_communication
              SET happened_at = COALESCE($2, happened_at), kind=$3, direction=$4, with_whom=$5,
                  subject = COALESCE($6, subject), detail=$7, is_non_compliance=$8,
                  response_due=$9, officer=$10, updated_by=$11
            WHERE id=$1`,
          [dto.id, dto.happenedAt || null, dto.kind || 'note', dto.direction || 'out',
            dto.withWhom || null, subject || null, dto.detail || null, dto.isNonCompliance === true,
            dto.responseDue || null, dto.officer || null, user]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.contract_communication
           (contract_id, happened_at, kind, direction, with_whom, subject, detail,
            is_non_compliance, response_due, officer, created_by, updated_by)
         VALUES ($1, COALESCE($2, now()),$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
        [dto.contractId, dto.happenedAt || null, dto.kind || 'note', dto.direction || 'out',
          dto.withWhom || null, subject, dto.detail || null, dto.isNonCompliance === true,
          dto.responseDue || null, dto.officer || null, user]);
      return { id: r.rows[0].id };
    });
  }

  async resolveCommunication(council: string, user: string | null, id: string, dto: any = {}) {
    const note = String(dto?.note || '').trim();
    if (!note) {
      throw new BadRequestException(
        'Closing out a notice needs the detail of what the contractor did about it, because the notice itself stays '
        + 'on the record and the two are read together.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.contract_communication
            SET resolved_at=now(), resolved_note=$2, updated_by=$3
          WHERE id=$1 AND is_non_compliance AND resolved_at IS NULL`, [id, note, user]);
      if (!r.rowCount) {
        throw new NotFoundException('That is not an open non-compliance notice.');
      }
      return { id, resolved: true };
    });
  }

  /* =========================================================================
   * 7. THE FINANCIAL POSITION
   * ===================================================================== */

  /**
   * The comparison the requirement asks for: the original value against approved
   * variations against purchase orders raised against actual expenditure against
   * claims paid.
   *
   * Every figure comes from the system of record for it. The orders come from
   * `purchase_order`, the expenditure from `ap_invoice`, what is paid from the
   * allocations against those invoices, and the works cost from the general
   * ledger through the job. Nothing here is a total this module keeps, which is
   * why it cannot drift from the finance module's own answer.
   */
  async financialPosition(council: string, id: string) {
    const [c] = await this.tenant.query<any>(council,
      `SELECT c.value, c.current_value AS "currentValue", c.job_id AS "jobId",
              c.contractor_creditor_id AS "creditorId"
         FROM property.procurement_contract c WHERE c.id=$1`, [id]);
    if (!c) throw new NotFoundException('That contract is not there.');
    const [variations] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(CASE WHEN state='approved' THEN value_change ELSE 0 END),0) AS approved,
              COALESCE(sum(CASE WHEN state='submitted' THEN value_change ELSE 0 END),0) AS pending,
              count(*) FILTER (WHERE state='approved')::int AS "approvedCount",
              count(*) FILTER (WHERE state='submitted')::int AS "pendingCount"
         FROM property.contract_variation WHERE contract_id=$1`, [id]);
    const [orders] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS count,
              COALESCE(sum(CASE WHEN po.status <> 'cancelled' THEN po.total ELSE 0 END),0) AS raised,
              COALESCE(sum(CASE WHEN po.status IN ('approved','sent','part_received','received') THEN po.total ELSE 0 END),0) AS open
         FROM property.purchase_order po WHERE po.contract_id=$1`, [id]);
    const [bills] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS count,
              COALESCE(sum(i.total),0) AS invoiced,
              COALESCE(sum(i.total - i.balance),0) AS paid,
              COALESCE(sum(i.balance),0) AS outstanding
         FROM property.ap_invoice i
        WHERE i.status <> 'cancelled'
          AND (i.contract_id = $1 OR i.purchase_order_id IN
                 (SELECT po.id FROM property.purchase_order po WHERE po.contract_id = $1))`, [id]);
    const [claims] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE claimed_at IS NOT NULL)::int AS "claimsMade",
              COALESCE(sum(claimed_amount),0) AS "claimedFromFunders",
              COALESCE(sum(CASE WHEN state='met' AND grant_award_id IS NOT NULL AND claimed_at IS NULL
                            THEN value ELSE 0 END),0) AS "claimableNow"
         FROM property.contract_milestone WHERE contract_id=$1`, [id]);
    /* The works cost from the general ledger, where the contract is coded to a
       job. This is the figure that includes the council's own labour and plant
       on the same work, which the contract's own invoices do not. */
    const [ledger] = c.jobId ? await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit - e.credit),0) AS "jobCost"
         FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id = e.journal_id
         JOIN property.gl_account a ON a.id = e.account_id
        WHERE j.status <> 'draft' AND e.job_id = $1 AND a.account_type = 'expense'`, [c.jobId]) : [{ jobCost: null }];

    const original = round2(c.value);
    const current = round2(c.currentValue ?? c.value);
    const raised = round2(orders?.raised);
    const invoiced = round2(bills?.invoiced);
    return {
      originalValue: original,
      approvedVariations: round2(variations?.approved),
      pendingVariations: round2(variations?.pending),
      approvedVariationCount: Number(variations?.approvedCount || 0),
      pendingVariationCount: Number(variations?.pendingCount || 0),
      currentValue: current,
      /* What the contract would be worth if everything waiting on a Director is
         approved. Shown beside the current value rather than instead of it,
         because a committed-plus-pending figure presented as the contract value
         is a number the council is not yet committed to. */
      valueIfPendingApproved: round2(current + num(variations?.pending)),
      ordersRaised: raised,
      orderCount: Number(orders?.count || 0),
      ordersOpen: round2(orders?.open),
      invoiced,
      invoiceCount: Number(bills?.count || 0),
      paid: round2(bills?.paid),
      outstanding: round2(bills?.outstanding),
      claimsMade: Number(claims?.claimsMade || 0),
      claimedFromFunders: round2(claims?.claimedFromFunders),
      claimableNow: round2(claims?.claimableNow),
      jobCost: ledger?.jobCost == null ? null : round2(ledger.jobCost),
      remaining: round2(current - invoiced),
      /* THE TWO FIGURES A CONTRACT MANAGER IS ACTUALLY WATCHING. */
      committed: round2(raised),
      overCommitted: round2(raised - current) > 0 ? round2(raised - current) : 0,
      spentPercent: current > 0 ? round2((invoiced / current) * 100) : null,
    };
  }

  /**
   * Would a purchase order of this amount take the contract over its value?
   *
   * The requirement asks for a NOTIFICATION to purchasing officers when a new
   * order is going to exceed the contract value, which is a warning rather than a
   * refusal: a council does sometimes order past a contract knowingly, and a
   * product that refused would be worked around by raising the order against no
   * contract at all, which is worse than the thing it was preventing.
   */
  async orderCheck(council: string, id: string, amount: number) {
    const fin = await this.financialPosition(council, id);
    const [s] = await this.tenant.query<any>(council,
      `SELECT po_tolerance_percent FROM property.contract_settings WHERE id=1`);
    const tolerance = num(s?.po_tolerance_percent);
    const headroom = round2(fin.currentValue - fin.ordersRaised);
    const after = round2(fin.ordersRaised + num(amount));
    const allowed = round2(fin.currentValue * (1 + tolerance / 100));
    const exceeds = after > allowed + 0.005;
    const [c] = await this.tenant.query<any>(council,
      `SELECT contract_number AS "contractNumber", title FROM property.procurement_contract WHERE id=$1`, [id]);
    return {
      contractId: id, ...c,
      currentValue: fin.currentValue, ordersRaised: fin.ordersRaised,
      headroom, amount: round2(amount), ordersAfter: after,
      tolerancePercent: tolerance, allowedTo: round2(allowed),
      exceeds,
      warning: exceeds
        ? `${c?.contractNumber || 'This contract'} is worth ${fin.currentValue.toFixed(2)} and already has `
          + `${fin.ordersRaised.toFixed(2)} ordered against it. This order of ${round2(amount).toFixed(2)} would take `
          + `the total to ${after.toFixed(2)}, which is ${round2(after - fin.currentValue).toFixed(2)} over. `
          + 'Either raise a variation first, or record why the council is ordering past the contract.'
        : null,
    };
  }

  /* =========================================================================
   * 8. CONTRACTOR COMPLIANCE
   * ===================================================================== */

  async saveComplianceDoc(council: string, user: string | null, dto: any) {
    if (!dto?.id && !dto?.creditorId) throw new BadRequestException('Which contractor?');
    const name = String(dto?.name || '').trim();
    if (!dto?.id && !name) throw new BadRequestException('What is the document?');
    if (!dto?.id && !dto?.expiryDate) {
      throw new BadRequestException(
        'A compliance document needs its expiry date. Without one the product cannot tell a council the cover has '
        + 'lapsed, which is the only reason to hold the record at all. A document that genuinely never expires is '
        + 'recorded with a far future date and a note saying why.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.contractor_compliance_doc
              SET requirement_id=$2, contract_id=$3, name=COALESCE($4,name), reference=$5, issuer=$6,
                  issued_date=$7, expiry_date=$8, cover_amount=$9, note=$10, updated_by=$11
            WHERE id=$1`,
          [dto.id, dto.requirementId || null, dto.contractId || null, name || null, dto.reference || null,
            dto.issuer || null, dto.issuedDate || null, dto.expiryDate || null,
            dto.coverAmount == null ? null : num(dto.coverAmount), dto.note || null, user]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.contractor_compliance_doc
           (creditor_id, requirement_id, contract_id, name, reference, issuer, issued_date,
            expiry_date, cover_amount, note, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
        [dto.creditorId, dto.requirementId || null, dto.contractId || null, name, dto.reference || null,
          dto.issuer || null, dto.issuedDate || null, dto.expiryDate || null,
          dto.coverAmount == null ? null : num(dto.coverAmount), dto.note || null, user]);
      const id = r.rows[0].id as string;
      /* A RENEWAL SUPERSEDES THE ONE IT REPLACES rather than overwriting it.
         "Were they covered in March" is a question asked after an incident, and
         it needs the certificate that was current in March. */
      if (dto.requirementId && dto?.supersede !== false) {
        await c.query(
          `UPDATE property.contractor_compliance_doc
              SET superseded_by=$1, updated_by=$2
            WHERE creditor_id=$3 AND requirement_id=$4 AND id <> $1 AND superseded_by IS NULL
              AND COALESCE(contract_id::text,'') = COALESCE($5::text,'')
              AND (expiry_date IS NULL OR expiry_date <= $6::date)`,
          [id, user, dto.creditorId, dto.requirementId, dto.contractId || null, dto.expiryDate]);
      }
      return { id };
    });
  }

  /**
   * One contractor's compliance, with what is MISSING as well as what has lapsed.
   *
   * The missing half is the one that matters and the one a product cannot do
   * without the council's own requirement list: a contractor who has never
   * supplied a public liability certificate has nothing expired, so a report over
   * the documents held would show them as perfectly in order.
   */
  async complianceFor(council: string, creditorId: string, opts: { category?: string; contractId?: string } = {}) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT compliance_notice_days, compliance_blocks_orders FROM property.contract_settings WHERE id=1`);
    const notice = Math.max(0, Number(s?.compliance_notice_days ?? 30));
    const documents = await this.tenant.query<any>(council,
      `SELECT d.id, d.name, d.reference, d.issuer, d.issued_date AS "issuedDate",
              d.expiry_date AS "expiryDate", d.cover_amount AS "coverAmount", d.note,
              d.requirement_id AS "requirementId", r.code AS "requirementCode", r.name AS "requirementName",
              r.is_mandatory AS "isMandatory",
              d.contract_id AS "contractId", ct.contract_number AS "contractNumber",
              (d.expiry_date - current_date) AS "daysToExpiry",
              (d.expiry_date IS NOT NULL AND d.expiry_date < current_date) AS "hasExpired"
         FROM property.contractor_compliance_doc d
         LEFT JOIN property.compliance_requirement r ON r.id = d.requirement_id
         LEFT JOIN property.procurement_contract ct ON ct.id = d.contract_id
        WHERE d.creditor_id=$1 AND d.superseded_by IS NULL
        ORDER BY d.expiry_date NULLS LAST`, [creditorId]);
    /* What this contractor must hold. A requirement scoped to a category applies
       only where the contract is of that category, which is why the category is
       passed in: professional indemnity is not a civil contractor's problem. */
    const required = await this.tenant.query<any>(council,
      `SELECT r.id, r.code, r.name, r.description, r.is_mandatory AS "isMandatory",
              r.applies_to_category AS "appliesToCategory"
         FROM property.compliance_requirement r
        WHERE r.is_active
          AND (r.applies_to_category IS NULL
               OR ($1::text IS NOT NULL AND lower(r.applies_to_category) = lower($1)))
        ORDER BY r.sort_order, r.code`, [opts.category || null]);
    const held = new Set(documents.filter((d) => !d.hasExpired).map((d) => d.requirementId).filter(Boolean));
    const missing = required.filter((r) => !held.has(r.id));
    const expired = documents.filter((d) => d.hasExpired);
    const expiring = documents.filter((d) => !d.hasExpired && d.daysToExpiry != null
      && Number(d.daysToExpiry) <= notice);
    const blockingMissing = missing.filter((r) => r.isMandatory);
    const blockingExpired = expired.filter((d) => d.isMandatory !== false && d.requirementId);
    return {
      creditorId, documents, required, missing, expired, expiring,
      noticeDays: notice,
      blocksOrders: s?.compliance_blocks_orders === true,
      compliant: blockingMissing.length === 0 && blockingExpired.length === 0,
      /* The sentences, composed here so the screen, the order check and the
         contract record all say the same thing in the same words. */
      reasons: [
        ...blockingExpired.map((d: any) =>
          `${d.requirementName || d.name} expired on ${String(d.expiryDate).slice(0, 10)}`),
        ...blockingMissing.map((r: any) => `${r.name} has never been supplied`),
      ],
    };
  }

  /**
   * May this contractor be engaged or paid?
   *
   * The requirement says an expired or missing document must RESTRICT further
   * engagement or payment until resolved. Whether it blocks or warns is the
   * council's own setting, and both answers come back either way so the caller
   * can say what it is doing and why rather than just refusing.
   */
  async engagementCheck(council: string, creditorId: string, opts: { category?: string; contractId?: string } = {}) {
    let category = opts.category;
    if (!category && opts.contractId) {
      const [c] = await this.tenant.query<any>(council,
        `SELECT category FROM property.procurement_contract WHERE id=$1`, [opts.contractId]);
      category = c?.category;
    }
    const comp = await this.complianceFor(council, creditorId, { category, contractId: opts.contractId });
    const [cr] = await this.tenant.query<any>(council,
      `SELECT name, creditor_number AS "creditorNumber" FROM property.ap_creditor WHERE id=$1`, [creditorId]);
    const blocked = comp.blocksOrders && !comp.compliant;
    return {
      creditorId, contractor: cr?.name, creditorNumber: cr?.creditorNumber,
      compliant: comp.compliant, blocked,
      reasons: comp.reasons,
      expiring: comp.expiring.map((d: any) =>
        `${d.requirementName || d.name} expires on ${String(d.expiryDate).slice(0, 10)}`),
      message: comp.compliant
        ? null
        : `${cr?.name || 'This contractor'} is not compliant: ${comp.reasons.join('; ')}. `
          + (blocked
            ? 'This council has set stores and procurement to refuse an order against a contractor whose mandatory '
              + 'documents are not current, so the order cannot be raised until the certificate is supplied.'
            : 'The order can still be raised, and the contract owner should chase the certificate before anybody is '
              + 'on site.'),
    };
  }

  /** Every contractor's compliance in one list: the register a council works off. */
  async complianceRegister(council: string, opts: { problemsOnly?: boolean } = {}) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT compliance_notice_days FROM property.contract_settings WHERE id=1`);
    const notice = Math.max(0, Number(s?.compliance_notice_days ?? 30));
    /* Computed in SQL rather than by looping the creditors in JavaScript, because
       a council with four hundred suppliers would otherwise be four hundred round
       trips. The mandatory-missing count is a left join against the requirement
       list, which is the half a document-only report cannot see. */
    const rows = await this.tenant.query<any>(council,
      `WITH engaged AS (
         SELECT DISTINCT cr.id, cr.creditor_number, cr.name,
                (SELECT string_agg(DISTINCT c.category, ', ')
                   FROM property.procurement_contract c
                  WHERE c.contractor_creditor_id = cr.id AND c.closed_at IS NULL) AS categories,
                (SELECT count(*)::int FROM property.procurement_contract c
                  WHERE c.contractor_creditor_id = cr.id AND c.closed_at IS NULL) AS open_contracts
           FROM property.ap_creditor cr
          WHERE cr.is_active
            AND EXISTS (SELECT 1 FROM property.procurement_contract c
                         WHERE c.contractor_creditor_id = cr.id)
       )
       SELECT e.id AS "creditorId", e.creditor_number AS "creditorNumber", e.name,
              e.categories, e.open_contracts AS "openContracts",
              (SELECT count(*)::int FROM property.contractor_compliance_doc d
                WHERE d.creditor_id = e.id AND d.superseded_by IS NULL) AS "documents",
              (SELECT count(*)::int FROM property.contractor_compliance_doc d
                WHERE d.creditor_id = e.id AND d.superseded_by IS NULL
                  AND d.expiry_date IS NOT NULL AND d.expiry_date < current_date) AS "expired",
              (SELECT count(*)::int FROM property.contractor_compliance_doc d
                WHERE d.creditor_id = e.id AND d.superseded_by IS NULL
                  AND d.expiry_date IS NOT NULL AND d.expiry_date >= current_date
                  AND d.expiry_date <= (current_date + ($1 || ' days')::interval)::date) AS "expiring",
              (SELECT count(*)::int FROM property.compliance_requirement r
                WHERE r.is_active AND r.is_mandatory
                  AND (r.applies_to_category IS NULL
                       OR EXISTS (SELECT 1 FROM property.procurement_contract c
                                   WHERE c.contractor_creditor_id = e.id AND c.closed_at IS NULL
                                     AND lower(COALESCE(c.category,'')) = lower(r.applies_to_category)))
                  AND NOT EXISTS (SELECT 1 FROM property.contractor_compliance_doc d
                                   WHERE d.creditor_id = e.id AND d.requirement_id = r.id
                                     AND d.superseded_by IS NULL
                                     AND (d.expiry_date IS NULL OR d.expiry_date >= current_date))) AS "missingMandatory",
              (SELECT min(d.expiry_date) FROM property.contractor_compliance_doc d
                WHERE d.creditor_id = e.id AND d.superseded_by IS NULL
                  AND d.expiry_date >= current_date) AS "nextExpiry"
         FROM engaged e
        ORDER BY e.name`, [notice]);
    const marked = rows.map((r) => ({
      ...r,
      compliant: Number(r.expired) === 0 && Number(r.missingMandatory) === 0,
    }));
    return {
      noticeDays: notice,
      contractors: opts.problemsOnly ? marked.filter((r) => !r.compliant || Number(r.expiring) > 0) : marked,
      notCompliant: marked.filter((r) => !r.compliant).length,
      expiringSoon: marked.filter((r) => Number(r.expiring) > 0).length,
      total: marked.length,
    };
  }

  /* =========================================================================
   * 9. CONTRACTOR PERFORMANCE
   * ===================================================================== */

  async savePerformance(council: string, user: string | null, dto: any) {
    if (!dto?.id && !dto?.creditorId) throw new BadRequestException('Which contractor?');
    const scores = SCORES.map(([col]) => (dto?.[col === 'cost_control' ? 'costControl' : col]));
    if (!dto?.id && !scores.some((v) => v != null && v !== '')) {
      throw new BadRequestException('A performance record with no score on it says nothing. Score at least one criterion.');
    }
    for (const v of scores) {
      if (v != null && v !== '' && (Number(v) < 1 || Number(v) > 5)) {
        throw new BadRequestException('Each criterion is scored from 1 to 5.');
      }
    }
    const given = scores.filter((v) => v != null && v !== '').map((v) => Number(v));
    const overall = given.length ? Math.round((given.reduce((a, b) => a + b, 0) / given.length) * 100) / 100 : null;
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.contractor_performance
              SET contract_id=$2, period_end=COALESCE($3::date, period_end), quality=$4, timeliness=$5,
                  safety=$6, cost_control=$7, communication=$8, overall=$9, would_engage_again=$10,
                  comment=$11, scored_by=$12, scored_at=now(), updated_by=$12
            WHERE id=$1`,
          [dto.id, dto.contractId || null, dto.periodEnd || null,
            dto.quality ?? null, dto.timeliness ?? null, dto.safety ?? null,
            dto.costControl ?? null, dto.communication ?? null, overall,
            dto.wouldEngageAgain == null ? null : dto.wouldEngageAgain === true,
            dto.comment || null, user]);
        return { id: dto.id, overall };
      }
      const r = await c.query<any>(
        `INSERT INTO property.contractor_performance
           (creditor_id, contract_id, period_end, quality, timeliness, safety, cost_control,
            communication, overall, would_engage_again, comment, scored_by, created_by, updated_by)
         VALUES ($1,$2,COALESCE($3::date, current_date),$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$12) RETURNING id`,
        [dto.creditorId, dto.contractId || null, dto.periodEnd || null,
          dto.quality ?? null, dto.timeliness ?? null, dto.safety ?? null,
          dto.costControl ?? null, dto.communication ?? null, overall,
          dto.wouldEngageAgain == null ? null : dto.wouldEngageAgain === true,
          dto.comment || null, user]);
      return { id: r.rows[0].id, overall };
    });
  }

  /**
   * Performance records, WITH THE COMMENT STRIPPED unless the caller holds the
   * performance permission.
   *
   * The non-functional requirement is that sensitive contractor performance
   * comments are visible only to authorised personnel, and the honest way to do
   * that is to not send them: a field a screen declines to draw is still in the
   * response body and still in the browser's network log, and the next person to
   * build a screen off this endpoint will draw it.
   */
  async listPerformance(council: string, opts: {
    creditorId?: string; contractId?: string; canSeeComments?: boolean;
  } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.creditorId) { params.push(opts.creditorId); where.push(`p.creditor_id = $${params.length}`); }
    if (opts.contractId) { params.push(opts.contractId); where.push(`p.contract_id = $${params.length}`); }
    const rows = await this.tenant.query<any>(council,
      `SELECT p.id, p.creditor_id AS "creditorId", cr.name AS contractor,
              p.contract_id AS "contractId", c.contract_number AS "contractNumber", c.title AS "contractTitle",
              p.period_end AS "periodEnd", p.quality, p.timeliness, p.safety,
              p.cost_control AS "costControl", p.communication, p.overall,
              p.would_engage_again AS "wouldEngageAgain", p.comment,
              p.scored_at AS "scoredAt", sb.display_name AS "scoredByName"
         FROM property.contractor_performance p
         JOIN property.ap_creditor cr ON cr.id = p.creditor_id
         LEFT JOIN property.procurement_contract c ON c.id = p.contract_id
         LEFT JOIN platform.app_user sb ON sb.id = p.scored_by
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY p.period_end DESC, cr.name`, params);
    if (opts.canSeeComments) return rows;
    return rows.map((r) => {
      const { comment, ...rest } = r;
      return {
        ...rest,
        commentWithheld: !!comment,
        commentWhy: comment
          ? 'A performance comment is readable on the contractor performance permission only.'
          : null,
      };
    });
  }

  /** The scorecard: every engaged contractor's average, newest period first. */
  async performanceSummary(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT cr.id AS "creditorId", cr.creditor_number AS "creditorNumber", cr.name,
              count(p.id)::int AS "scoreCount",
              round(avg(p.overall), 2) AS "averageOverall",
              round(avg(p.quality), 2) AS "averageQuality",
              round(avg(p.timeliness), 2) AS "averageTimeliness",
              round(avg(p.safety), 2) AS "averageSafety",
              max(p.period_end) AS "latestPeriod",
              count(*) FILTER (WHERE p.would_engage_again = false)::int AS "wouldNotEngageAgain",
              (SELECT count(*)::int FROM property.contract_communication cm
                 JOIN property.procurement_contract c2 ON c2.id = cm.contract_id
                WHERE c2.contractor_creditor_id = cr.id AND cm.is_non_compliance) AS "noticesEver"
         FROM property.ap_creditor cr
         JOIN property.contractor_performance p ON p.creditor_id = cr.id
        GROUP BY cr.id, cr.creditor_number, cr.name
        ORDER BY round(avg(p.overall), 2) DESC NULLS LAST, cr.name`);
    return rows;
  }

  /* =========================================================================
   * 10. LESSONS LEARNED
   * ===================================================================== */

  async saveLesson(council: string, user: string | null, dto: any) {
    const title = String(dto?.title || '').trim();
    if (!dto?.id && !title) throw new BadRequestException('A lesson needs a one line title, which is what gets read.');
    if (!dto?.id && !String(dto?.whatToChange || '').trim()) {
      throw new BadRequestException(
        'A lesson needs to say what to do differently. An account of what went wrong with no change attached is a '
        + 'complaint, and nobody writing the next contract can act on it.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.contract_lesson
              SET category=$2, title=COALESCE($3,title), what_happened=$4, what_to_change=$5,
                  changes_template=$6,
                  template_changed_at = CASE WHEN $7 THEN now() ELSE template_changed_at END,
                  updated_by=$8
            WHERE id=$1`,
          [dto.id, dto.category || 'delivery', title || null, dto.whatHappened || null,
            dto.whatToChange || null, dto.changesTemplate === true, dto?.templateUpdated === true, user]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.contract_lesson
           (contract_id, contract_type_id, category, title, what_happened, what_to_change,
            changes_template, recorded_by, created_by, updated_by)
         VALUES ($1,
                 COALESCE($2, (SELECT contract_type_id FROM property.procurement_contract WHERE id=$1)),
                 $3,$4,$5,$6,$7,$8,$8,$8) RETURNING id`,
        [dto.contractId || null, dto.contractTypeId || null, dto.category || 'delivery', title,
          dto.whatHappened || null, dto.whatToChange || null, dto.changesTemplate === true, user]);
      return { id: r.rows[0].id };
    });
  }

  listLessons(council: string, opts: { contractTypeId?: string; category?: string; q?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.contractTypeId) { params.push(opts.contractTypeId); where.push(`l.contract_type_id = $${params.length}`); }
    if (opts.category) { params.push(opts.category); where.push(`l.category = $${params.length}`); }
    if (opts.q) {
      params.push(`%${opts.q}%`);
      where.push(`(l.title ILIKE $${params.length} OR COALESCE(l.what_happened,'') ILIKE $${params.length}
                   OR COALESCE(l.what_to_change,'') ILIKE $${params.length})`);
    }
    return this.tenant.query<any>(council,
      `SELECT l.id, l.category, l.title, l.what_happened AS "whatHappened",
              l.what_to_change AS "whatToChange", l.changes_template AS "changesTemplate",
              l.template_changed_at AS "templateChangedAt", l.created_at AS "createdAt",
              l.contract_id AS "contractId", c.contract_number AS "contractNumber", c.title AS "contractTitle",
              l.contract_type_id AS "contractTypeId", t.code AS "typeCode", t.name AS "typeName",
              rb.display_name AS "recordedByName"
         FROM property.contract_lesson l
         LEFT JOIN property.procurement_contract c ON c.id = l.contract_id
         LEFT JOIN property.contract_type t ON t.id = l.contract_type_id
         LEFT JOIN platform.app_user rb ON rb.id = l.recorded_by
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY l.created_at DESC LIMIT 300`, params);
  }

  /* =========================================================================
   * 11. CLOSURE
   * ===================================================================== */

  /**
   * Close a contract, and REFUSE while anything is outstanding.
   *
   * The requirement asks for a workflow ensuring outstanding defects, financial
   * obligations and compliance checks are resolved before closure, which means
   * the refusal is the feature. Every blocker is named at once rather than one at
   * a time, because a closure that fails six times in a row with one reason each
   * is six trips to find out what a council already knew.
   */
  async closeContract(council: string, user: string | null, id: string, dto: any = {}) {
    const full = await this.getContract(council, id, { canSeeComments: true });
    if (full.closedAt) throw new BadRequestException('That contract is already closed.');
    if (full.closureBlockers.length && dto?.force !== true) {
      throw new BadRequestException(
        'This contract cannot be closed yet:\n  ' + full.closureBlockers.join('\n  ')
        + '\n\nWork through each one. A contract closed over the top of these is a retention nobody gave back and a '
        + 'performance score nobody recorded, which is exactly what closure is for.');
    }
    const note = String(dto?.note || '').trim();
    if (dto?.force === true && !note) {
      throw new BadRequestException(
        'Closing a contract with outstanding items needs a reason on the record, because the record is what somebody '
        + 'reads when they find the retention still held.');
    }
    const out = await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.procurement_contract
            SET closed_at = now(), closed_by = $2, closure_note = $3,
                procurement_status = 'closed',
                status = CASE WHEN status = 'active' THEN 'completed' ELSE status END,
                final_completion_date = COALESCE($4::date, final_completion_date, current_date),
                updated_by = $2
          WHERE id = $1`,
        [id, user, note || null, dto?.finalCompletionDate || null]);
      /* Every pending milestone on a closed contract becomes cancelled with the
         closure note on it, because a pending milestone on a closed contract is
         a reminder that will fire for ever against work nobody is doing. */
      const stranded = await c.query(
        `UPDATE property.contract_milestone
            SET state='cancelled', note = COALESCE(note || ' | ','') || 'Contract closed', updated_by=$2
          WHERE contract_id=$1 AND state='pending'`, [id, user]);
      return { strandedMilestones: stranded.rowCount || 0 };
    });
    /* AND THE RECORDS OFFICER IS TOLD, which is the requirement. Sent after the
       transaction so a mail failure cannot roll back the closure: the contract is
       closed either way, and the notice is best effort with its own record. */
    const notice = await this.notifyRecordsOfficer(council, user, id);
    return {
      id, closed: true, forced: dto?.force === true,
      blockersAtClosure: dto?.force === true ? full.closureBlockers : [],
      ...out, recordsNotified: notice.sent, recordsNotice: notice.message,
    };
  }

  /**
   * Tell the records officer a contract is closed and its file can be archived.
   *
   * Best effort, and it says so. The address is a council setting, and where
   * there is none the product does not pretend: `records_notified_at` stays null
   * and the contract says the notice could not be sent, which is a visible gap
   * rather than a silent one.
   */
  private async notifyRecordsOfficer(council: string, user: string | null, id: string) {
    const [c] = await this.tenant.query<any>(council,
      `SELECT c.contract_number AS "contractNumber", c.title, c.value, c.current_value AS "currentValue",
              c.start_date AS "startDate", c.end_date AS "endDate", c.closure_note AS "closureNote",
              COALESCE(cr.name, c.contractor_name) AS contractor, c.owner_name AS "ownerName",
              t.name AS "typeName"
         FROM property.procurement_contract c
         LEFT JOIN property.ap_creditor cr ON cr.id = c.contractor_creditor_id
         LEFT JOIN property.contract_type t ON t.id = c.contract_type_id
        WHERE c.id=$1`, [id]);
    const [s] = await this.tenant.query<any>(council,
      `SELECT records_notify_email FROM property.contract_settings WHERE id=1`);
    const to = String(s?.records_notify_email || '').trim();
    if (!to) {
      return {
        sent: false,
        message: 'No records officer address is set in Contracts settings, so nobody has been told this contract is '
          + 'closed and ready to archive. Set the address once in Contracts → Settings.',
      };
    }
    const lines = [
      `${c.contractNumber || 'A contract'} has been closed and its file can be archived.`,
      '',
      `Contract: ${c.contractNumber || ''} ${c.title}`,
      `Contractor: ${c.contractor || 'not recorded'}`,
      c.typeName ? `Type: ${c.typeName}` : '',
      `Term: ${c.startDate ? String(c.startDate).slice(0, 10) : 'not recorded'} to `
        + `${c.endDate ? String(c.endDate).slice(0, 10) : 'not recorded'}`,
      `Value: ${num(c.value).toFixed(2)} awarded, ${num(c.currentValue).toFixed(2)} final`,
      `Contract owner: ${c.ownerName || 'not recorded'}`,
      c.closureNote ? `\nNote on closure: ${c.closureNote}` : '',
      '',
      'The retention period for a contract file runs from its EXPIRY rather than from today, and which class it falls',
      'under depends on whether it came from a tender. Both are in the records classification for the contracts',
      'register, and the authority\'s own note allows the agreement itself to set a longer period.',
    ].filter((l) => l !== '');
    try {
      await this.email.send(council, {
        to, subject: `Contract closed, ready to archive: ${c.contractNumber || c.title}`,
        text: lines.join('\n'),
      } as any);
      await this.tenant.withUser(council, user, async (cl) => {
        await cl.query(`UPDATE property.procurement_contract SET records_notified_at=now() WHERE id=$1`, [id]);
      });
      return { sent: true, message: `The records officer at ${to} has been told.` };
    } catch (e: any) {
      this.log.warn(`Records officer notice for contract ${id} could not be sent: ${e?.message || e}`);
      return {
        sent: false,
        message: `The contract is closed, but the notice to ${to} could not be sent (${e?.message || e}). `
          + 'Nothing about the closure depends on it; the records officer has not been told.',
      };
    }
  }

  /** Send the records notice again, for the case where it failed or the address arrived later. */
  async renotifyRecords(council: string, user: string | null, id: string) {
    const [c] = await this.tenant.query<any>(council,
      `SELECT closed_at FROM property.procurement_contract WHERE id=$1`, [id]);
    if (!c) throw new NotFoundException('That contract is not there.');
    if (!c.closed_at) throw new BadRequestException('That contract is not closed, so there is nothing to archive yet.');
    return this.notifyRecordsOfficer(council, user, id);
  }

  /* =========================================================================
   * 12. THE CONTRACT SUMMARY DOCUMENT
   * ===================================================================== */

  /**
   * The summary the requirement asks for: all contract fields, the financial
   * information, the variations, the communication log and the audit trail, in
   * one document.
   *
   * Returned as HTML, which the product's own interceptor turns into a real PDF
   * on a `.pdf` route. There is one document rather than a screen print, because
   * the thing a council needs is a file it can send to an auditor or file in its
   * EDRMS, and a browser's print dialog is a person choosing a printer.
   */
  async summaryHtml(council: string, id: string, opts: { canSeeComments?: boolean } = {}) {
    const c = await this.getContract(council, id, { canSeeComments: opts.canSeeComments });
    const audit = await this.tenant.query<any>(council,
      `SELECT a.changed_at AS "changedAt", a.entity_table AS "table", a.action,
              COALESCE(u.display_name, 'not recorded') AS who,
              a.changed_keys AS "fields"
         FROM audit.audit_log a
         LEFT JOIN platform.app_user u ON u.id = a.changed_by
        /* audit_log.record_id is TEXT, because the trail covers tables whose key
           is not a uuid. So every id this compares against is cast, rather than
           relying on Postgres to find a comparison that does not exist. */
        WHERE (a.entity_table = 'procurement_contract' AND a.record_id = $1::text)
           OR (a.entity_table IN ('contract_variation','contract_milestone','contract_security',
                                  'contract_communication','contract_checklist_item','contract_lesson')
               AND a.record_id IN (
                 SELECT v.id::text FROM property.contract_variation v WHERE v.contract_id = $1::uuid
                 UNION ALL SELECT m.id::text FROM property.contract_milestone m WHERE m.contract_id = $1::uuid
                 UNION ALL SELECT s.id::text FROM property.contract_security s WHERE s.contract_id = $1::uuid
                 UNION ALL SELECT cm.id::text FROM property.contract_communication cm WHERE cm.contract_id = $1::uuid
                 UNION ALL SELECT ci.id::text FROM property.contract_checklist_item ci WHERE ci.contract_id = $1::uuid
                 UNION ALL SELECT l.id::text FROM property.contract_lesson l WHERE l.contract_id = $1::uuid))
        ORDER BY a.changed_at`, [id]);

    const esc = (v: any) => String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const money = (v: any) => (v == null ? '' : `$${num(v).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    const day = (v: any) => (v ? String(v).slice(0, 10) : '');
    const f = c.financials;
    const field = (label: string, value: any) =>
      `<tr><th>${esc(label)}</th><td>${value == null || value === '' ? '<i>not recorded</i>' : esc(value)}</td></tr>`;

    const rows = (head: string[], body: string[][]) =>
      `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>`
      + `<tbody>${body.length
        ? body.map((r) => `<tr>${r.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')
        : `<tr><td colspan="${head.length}"><i>none</i></td></tr>`}</tbody></table>`;

    return `<!doctype html><html><head><meta charset="utf-8">
<title>Contract summary ${esc(c.contractNumber || '')}</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; font-size: 10pt; color: #1a1a1a; }
  h1 { font-size: 16pt; margin: 0 0 2px; }
  h2 { font-size: 12pt; margin: 18px 0 6px; border-bottom: 1px solid #999; padding-bottom: 2px; }
  .sub { color: #555; margin: 0 0 14px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
  th, td { border: 1px solid #c9ced3; padding: 4px 6px; text-align: left; vertical-align: top; font-size: 9pt; }
  thead th { background: #eef1f3; }
  th { width: 210px; background: #f7f8f9; font-weight: bold; }
  thead th { width: auto; }
  td.n, th.n { text-align: right; }
  .note { color: #555; font-size: 8.5pt; margin: 4px 0 10px; }
</style></head><body>
<h1>${esc(c.contractNumber || 'Contract')} — ${esc(c.title)}</h1>
<p class="sub">Contract summary, produced ${new Date().toISOString().slice(0, 10)}. ${esc(c.closedAt ? 'This contract is closed.' : 'This contract is open.')}</p>

<h2>The contract</h2>
<table>
${field('Contract number', c.contractNumber)}
${field('Title', c.title)}
${field('Type', c.typeName ? `${c.typeCode} ${c.typeName}` : null)}
${field('Category', c.category)}
${field('Description', c.description)}
${field('Contractor', c.creditorName || c.contractorName)}
${field('Procurement status', String(c.procurementStatus || '').replace(/_/g, ' '))}
${field('Register status', c.status)}
${field('Tender', c.tenderNumber ? `${c.tenderNumber} (${String(c.tenderMethod || '').replace(/_/g, ' ')})` : null)}
${field('Awarded', day(c.awardedDate))}
${field('Term', `${day(c.startDate) || 'not recorded'} to ${day(c.endDate) || 'not recorded'}`)}
${field('Practical completion', day(c.practicalCompletionDate))}
${field('Defects liability until', day(c.defectsUntil))}
${field('Final completion', day(c.finalCompletionDate))}
${field('Contract owner', c.ownerDisplayName || c.ownerName)}
${field('Coded to job', c.jobNumber ? `${c.jobNumber} ${c.jobName || ''}` : null)}
${field('Grant', c.grantReference ? `${c.grantReference} ${c.grantTitle || ''}` : null)}
${field('Project code', c.projectCode)}
${field('Reporting obligations', c.reportingObligations)}
${field('Published on the GIPA contracts register', c.gipaPublishable ? 'Yes' : 'No')}
${c.closedAt ? field('Closed', `${String(c.closedAt).slice(0, 10)} by ${c.closedByName || 'not recorded'}`) : ''}
${c.closureNote ? field('Note on closure', c.closureNote) : ''}
${field('Records officer notified', c.recordsNotifiedAt ? String(c.recordsNotifiedAt).slice(0, 10) : 'not yet')}
</table>

<h2>Financial position</h2>
<table>
${field('Original awarded value', money(f.originalValue))}
${field('Approved variations', `${money(f.approvedVariations)} across ${f.approvedVariationCount} variation(s)`)}
${field('Current contract value', money(f.currentValue))}
${f.pendingVariationCount ? field('Waiting on a decision', `${money(f.pendingVariations)} across ${f.pendingVariationCount} variation(s), which would make the contract ${money(f.valueIfPendingApproved)}`) : ''}
${field('Purchase orders raised', `${money(f.ordersRaised)} across ${f.orderCount} order(s)`)}
${field('Invoiced by the contractor', `${money(f.invoiced)} across ${f.invoiceCount} invoice(s)`)}
${field('Paid', money(f.paid))}
${field('Outstanding to pay', money(f.outstanding))}
${field('Remaining against the contract value', money(f.remaining))}
${f.jobCost == null ? '' : field("Total cost on the job, including the council's own labour and plant", money(f.jobCost))}
${f.claimsMade ? field('Claimed from funding bodies', `${money(f.claimedFromFunders)} across ${f.claimsMade} claim(s)`) : ''}
${num(f.claimableNow) > 0 ? field('Met and not yet claimed from the funder', money(f.claimableNow)) : ''}
</table>
${num(f.overCommitted) > 0 ? `<p class="note">Orders raised exceed the current contract value by ${money(f.overCommitted)}.</p>` : ''}

<h2>Variations</h2>
${rows(['Number', 'Kind', 'What', 'Value', 'Days', 'State', 'Decided', 'By'],
    c.variations.map((v: any) => [
      esc(v.variationNumber), esc(String(v.kind).replace(/_/g, ' ')), esc(v.title),
      `<span class="n">${money(v.valueChange)}</span>`, `<span class="n">${v.timeChangeDays || ''}</span>`,
      esc(v.state), esc(day(v.decidedAt)), esc(v.decidedByName || ''),
    ]))}

<h2>Milestones, reviews and deliverables</h2>
${rows(['Kind', 'What', 'Due', 'Value', 'State', 'Completed'],
    c.milestones.map((m: any) => [
      esc(String(m.kind).replace(/_/g, ' ')), esc(m.name), esc(day(m.dueDate)),
      `<span class="n">${money(m.value)}</span>`, esc(m.state), esc(day(m.completedDate)),
    ]))}

<h2>Securities held</h2>
${rows(['Kind', 'Reference', 'Institution', 'Amount', 'Held from', 'Release due', 'Released'],
    c.securities.map((s: any) => [
      esc(String(s.kind).replace(/_/g, ' ')), esc(s.reference || ''), esc(s.institution || ''),
      `<span class="n">${money(s.amount)}</span>`, esc(day(s.heldFrom)), esc(day(s.releaseDue)),
      esc(s.releasedAt ? `${String(s.releasedAt).slice(0, 10)} (${money(s.releasedAmount)})` : 'still held'),
    ]))}

<h2>Communication log</h2>
${rows(['When', 'Kind', 'Direction', 'With', 'Subject', 'Non-compliance'],
    c.communications.map((m: any) => [
      esc(String(m.happenedAt).slice(0, 16).replace('T', ' ')), esc(m.kind), esc(m.direction),
      esc(m.withWhom || ''), esc(m.subject),
      m.isNonCompliance ? esc(m.resolvedAt ? `yes, closed out ${String(m.resolvedAt).slice(0, 10)}` : 'YES, open') : '',
    ]))}

<h2>Planning checklist</h2>
${rows(['Item', 'Required', 'Done', 'By'],
    c.checklist.map((i: any) => [
      esc(i.label), i.isRequired ? 'yes' : 'no',
      esc(i.isDone ? String(i.doneAt || '').slice(0, 10) || 'yes' : 'no'), esc(i.doneByName || ''),
    ]))}

<h2>Closure checklist</h2>
${rows(['Item', 'Required', 'Done', 'By'],
    c.closureChecklist.map((i: any) => [
      esc(i.label), i.isRequired ? 'yes' : 'no',
      esc(i.isDone ? String(i.doneAt || '').slice(0, 10) || 'yes' : 'no'), esc(i.doneByName || ''),
    ]))}

<h2>Contractor performance</h2>
${rows(['Period', 'Quality', 'Timeliness', 'Safety', 'Cost', 'Communication', 'Overall', 'Again?'],
    c.performance.map((p: any) => [
      esc(day(p.periodEnd)), esc(p.quality ?? ''), esc(p.timeliness ?? ''), esc(p.safety ?? ''),
      esc(p.costControl ?? ''), esc(p.communication ?? ''), esc(p.overall ?? ''),
      esc(p.wouldEngageAgain == null ? '' : (p.wouldEngageAgain ? 'yes' : 'no')),
    ]))}
<p class="note">${c.performance.some((p: any) => p.commentWithheld)
    ? 'One or more performance comments are not included: a comment is readable on the contractor performance permission only.'
    : 'Performance comments, where any were recorded, are included with the scores on screen.'}</p>

<h2>Lessons learned</h2>
${rows(['Category', 'Lesson', 'What to change'],
    c.lessons.map((l: any) => [esc(l.category), esc(l.title), esc(l.whatToChange || '')]))}

<h2>Audit trail</h2>
<p class="note">Every change to this contract and to everything hanging off it, with who made it. This is the
fixed trail the audit trigger writes and nothing in the product can edit.</p>
${rows(['When', 'What', 'Action', 'Who'],
    audit.map((a: any) => [
      esc(String(a.changedAt).slice(0, 19).replace('T', ' ')),
      esc(String(a.table).replace(/_/g, ' ')), esc(a.action), esc(a.who),
    ]))}
</body></html>`;
  }

  /* =========================================================================
   * 13. THE DASHBOARD, AND THE PICKERS
   * ===================================================================== */

  /**
   * The role-based dashboard the requirement asks for: assigned contracts,
   * upcoming milestones, pending variations and compliance alerts.
   *
   * "Role-based" is answered by WHO THE CONTRACTS BELONG TO rather than by a
   * second set of permissions: an officer sees their own contracts first and the
   * council's whole position underneath, because a contract officer with four
   * contracts and a director with ninety want the same screen arranged
   * differently rather than two different screens.
   */
  async dashboard(council: string, user: string | null) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT default_notice_days, security_notice_days, compliance_notice_days
         FROM property.contract_settings WHERE id=1`);
    const notice = Math.max(0, Number(s?.default_notice_days ?? 90));
    const [counts] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE closed_at IS NULL)::int AS "open",
              count(*) FILTER (WHERE closed_at IS NOT NULL)::int AS closed,
              count(*) FILTER (WHERE closed_at IS NULL AND owner_user_id = $1)::int AS mine,
              COALESCE(sum(CASE WHEN closed_at IS NULL THEN COALESCE(current_value, value) ELSE 0 END),0) AS "openValue",
              count(*) FILTER (WHERE closed_at IS NULL AND owner_user_id IS NULL AND owner_name IS NULL)::int AS "noOwner",
              count(*) FILTER (WHERE closed_at IS NULL AND contract_type_id IS NULL)::int AS "noType"
         FROM property.procurement_contract`, [user]);
    const expiring = await this.listContracts(council, { expiringDays: notice });
    const [variations] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE state='submitted')::int AS pending,
              count(*) FILTER (WHERE state='draft')::int AS draft,
              COALESCE(sum(CASE WHEN state='submitted' THEN value_change ELSE 0 END),0) AS "pendingValue"
         FROM property.contract_variation v
        WHERE EXISTS (SELECT 1 FROM property.procurement_contract c
                       WHERE c.id = v.contract_id AND c.closed_at IS NULL)`);
    const milestones = await this.tenant.query<any>(council,
      `SELECT m.id, m.kind, m.name, m.due_date AS "dueDate", m.value, m.state,
              (m.due_date - current_date) AS "daysToDue",
              c.id AS "contractId", c.contract_number AS "contractNumber", c.title AS "contractTitle",
              c.owner_name AS "ownerName", c.owner_user_id AS "ownerUserId"
         FROM property.contract_milestone m
         JOIN property.procurement_contract c ON c.id = m.contract_id
        WHERE m.state='pending' AND m.due_date IS NOT NULL AND c.closed_at IS NULL
          AND m.due_date <= (current_date + interval '60 days')::date
        ORDER BY m.due_date LIMIT 25`);
    const securities = await this.securitiesHeld(council, { withinDays: Number(s?.security_notice_days ?? 30) });
    const compliance = await this.complianceRegister(council, { problemsOnly: true });
    const [notices] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "openNotices",
              count(*) FILTER (WHERE response_due IS NOT NULL AND response_due < current_date)::int AS overdue
         FROM property.contract_communication cm
         JOIN property.procurement_contract c ON c.id = cm.contract_id
        WHERE cm.is_non_compliance AND cm.resolved_at IS NULL AND c.closed_at IS NULL`);
    const mine = user ? await this.listContracts(council, { ownerUserId: user }) : [];
    return {
      ...counts, openValue: round2(counts?.openValue),
      noticeDays: notice,
      mineList: mine.slice(0, 15),
      expiring: expiring.length,
      expiringList: expiring.slice(0, 15),
      variationsPending: Number(variations?.pending || 0),
      variationsDraft: Number(variations?.draft || 0),
      variationsPendingValue: round2(variations?.pendingValue),
      milestonesDue: milestones.length,
      milestonesOverdue: milestones.filter((m) => Number(m.daysToDue) < 0).length,
      milestoneList: milestones,
      securitiesHeld: securities.held.length,
      securityHeldValue: securities.totalHeld,
      securitiesOverdue: securities.overdue.length,
      securitiesDueSoon: securities.held.length,
      securityList: securities.held.slice(0, 15),
      contractorsNotCompliant: compliance.notCompliant,
      contractorsExpiringSoon: compliance.expiringSoon,
      complianceList: compliance.contractors.slice(0, 15),
      openNotices: Number(notices?.openNotices || 0),
      noticesOverdue: Number(notices?.overdue || 0),
    };
  }

  /** The register as a file, which is what a council sends its auditor. */
  async registerCsv(council: string, opts: { includeClosed?: boolean } = {}): Promise<string> {
    const rows = await this.listContracts(council, { includeClosed: opts.includeClosed });
    const cell = (v: any) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['Reference', 'Title', 'Type', 'Category', 'Contractor', 'Awarded value',
      'Approved variations', 'Current value', 'Start', 'End', 'Status', 'Stage', 'Owner',
      'Job', 'Grant', 'Variations', 'Securities held', 'Security value', 'Open notices'];
    const out = [header.map(cell).join(',')];
    for (const r of rows) {
      out.push([
        r.contractNumber, r.title, r.typeName || '', r.category || '', r.contractor || '',
        num(r.value).toFixed(2), round2(num(r.currentValue) - num(r.value)).toFixed(2),
        num(r.currentValue).toFixed(2),
        r.startDate ? String(r.startDate).slice(0, 10) : '',
        r.endDate ? String(r.endDate).slice(0, 10) : '',
        r.status, String(r.procurementStatus || '').replace(/_/g, ' '),
        r.ownerDisplayName || r.ownerName || '', r.jobNumber || '', r.grantReference || '',
        r.variationCount, r.securitiesHeld, num(r.securityHeldValue).toFixed(2), r.noticesOpen,
      ].map(cell).join(','));
    }
    return out.join('\n') + '\n';
  }

  /* ---- The pickers the screens need, served by this module ----------------
     For the reason job costing and stores serve their own: a contract officer
     routinely holds no finance, jobs or grants permission, and a dropdown that
     403s is a contract nobody can code. */

  creditors(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, creditor_number AS "creditorNumber", name FROM property.ap_creditor
        WHERE is_active ORDER BY name LIMIT 500`);
  }

  jobs(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, job_number AS "jobNumber", name, level, status FROM property.job
        WHERE status IN ('planning','open','on_hold') AND archived_at IS NULL
        ORDER BY job_number LIMIT 500`);
  }

  grants(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, reference, title, funder, program, amount, status
         FROM property.grant_award ORDER BY reference LIMIT 300`);
  }

  tenders(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, tender_number AS "tenderNumber", title, method, status
         FROM property.procurement_tender ORDER BY tender_number DESC LIMIT 300`);
  }

  owners(council: string) {
    return this.tenant.query<any>(council,
      `SELECT u.id, u.username, u.display_name AS "displayName", u.email
         FROM platform.app_user u
        WHERE u.is_active ORDER BY u.display_name LIMIT 500`);
  }

  /** The employee the caller is, so a variation can be routed up their line. */
  async meAsEmployee(council: string, user: string | null) {
    if (!user) return { employeeId: null };
    const [e] = await this.tenant.query<any>(council,
      `SELECT e.id AS "employeeId", e.position_id AS "positionId",
              p.title AS "positionTitle", p.purchase_limit AS "purchaseLimit"
         FROM property.employee e
         LEFT JOIN property."position" p ON p.id = e.position_id
        WHERE e.app_user_id = $1 LIMIT 1`, [user]);
    return e || { employeeId: null };
  }
}
