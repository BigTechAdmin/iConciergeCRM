import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { ArService } from '../ar/ar.service';
import { csvCell } from '../migration/csv';

import { round2 } from '../common/money';
/* =============================================================================
 * JOB COSTING.
 *
 * ============================== WHAT WAS THERE ===============================
 *
 * No cost object other than a general ledger account. A ledger line could carry
 * an account and a cost centre and nothing else, so "what did the Bellevue Road
 * job cost" had no answer in this product: an expense account mixes every job
 * that used it and a cost centre mixes every job in a function.
 *
 * ========================= THE THREE IDEAS IN HERE ==========================
 *
 * 1. THE ACTUAL IS THE LEDGER. `property.gl_entry.job_id` is the job dimension
 *    on a ledger line, so actual expenditure on a job is a sum over the general
 *    ledger and reconciles to the financial statements by construction. There is
 *    no job cost ledger of its own to drift from it. Every read in this file
 *    that reports a cost goes through `actualsSql`, once, for that reason.
 *
 * 2. A JOB IS A TREE AND EVERY FIGURE ROLLS UP. One recursive query
 *    (`SUBTREE_SQL`) answers "this job and everything under it", and every
 *    position, every claim and every recovery uses it. A figure that was right
 *    at the activity and wrong at the job would be worse than no figure.
 *
 * 3. MONEY CLAIMED FROM SOMEBODY ELSE IS A DRAFT UNTIL A PERSON HAS LOOKED AT
 *    IT. A private works recovery and an agency claim are both computed, shown,
 *    and only then turned into a debtor invoice. Neither is ever raised as a
 *    side effect of a cost being posted.
 *
 * ========================== WHAT IT REFUSES, AND WHY ========================
 *
 *   * A WORK ORDER UNDER AN ACTIVITY. The hierarchy is enforced by a trigger in
 *     migration 0301 as well as here, because the tree is walked by recursive
 *     SQL and a cycle in it is a query that never returns.
 *   * AN ACTIVITY CODE THE JOB TYPE DOES NOT OFFER (F200). Refused on save
 *     rather than hidden in the picker: an officer with an old browser tab is
 *     exactly the person who files a cost against the wrong activity.
 *   * A REALLOCATION THAT RAISES THE SCHEDULE'S TOTAL (F210). Moving money
 *     between activities is the council's business; moving more than the agency
 *     approved is not.
 *   * A CLAIM ON A SCHEDULE THAT IS NOT APPROVED, and a second claim over a
 *     period already claimed.
 *   * DELETING A JOB. Nothing in here deletes one. A job that has had a cent
 *     posted to it is part of the ledger's history, so the cleanse is an archive
 *     with a date on it (F202) and everything stays searchable.
 * ===========================================================================*/

const JOBS_CAP = 500;
const num = (v: any) => (v == null ? 0 : Number(v));
const round3 = (v: any) => Math.round((Number(v) || 0) * 1000) / 1000;

/**
 * THE COST TYPE OF A LEDGER LINE, derived from the journal that posted it.
 *
 * Requirement F203 wants labour, plant and materials told apart on a private
 * works job. There is deliberately no cost-type column: the journal already
 * knows where it came from (`gl_journal.source`), and a column would be a second
 * answer to the same question that somebody would eventually set wrongly.
 *
 * The mapping is stated here rather than inline in six queries, and the default
 * is `other` rather than a guess: a cost from a source this product gains next
 * year shows up as other and is visible, instead of being silently counted as
 * materials.
 *
 * ---- A REVERSAL TAKES THE ELEMENT OF WHAT IT REVERSES ----------------------
 *
 * A reversal is posted with the source `reversal` (FinanceService.reverseJournal
 * sets it, and sets `reverses_journal_id` to say what it undoes). Read naively,
 * that put the reversal of a cancelled PLANT recovery into `other`: the job's
 * total came back down correctly, and its plant figure stayed where it was for
 * ever while an equal negative sat under "other". The total was right and both
 * halves of the split were wrong, which is the worst of the three outcomes
 * because nothing looks odd until somebody adds the elements up.
 *
 * So the source is resolved THROUGH the reversal link, once, here. It is a
 * correlated subquery on a primary key, and it is correct for every subledger
 * rather than for the one that noticed.
 */
const COST_TYPE_SQL = `
  CASE COALESCE((SELECT rj.source FROM property.gl_journal rj WHERE rj.id = j.reverses_journal_id), j.source)
    WHEN 'payroll' THEN 'labour'
    WHEN 'labour'  THEN 'labour'
    WHEN 'plant'   THEN 'plant'
    WHEN 'ap'      THEN 'material'
    WHEN 'procurement' THEN 'material'
    WHEN 'stores'  THEN 'material'
    ELSE 'other'
  END`;

/**
 * THE SUBTREE, as one recursive term.
 *
 * `$1` is the job id. Returns the job itself and every descendant, which is what
 * makes a parent job's cost the sum of its work orders without anybody having to
 * remember to add them up. Depth-capped at 10 as a belt to the trigger's brace:
 * the trigger refuses a cycle, and this makes a cycle that somehow exists a
 * truncated answer rather than a server that stops responding.
 */
const SUBTREE_SQL = `
  WITH RECURSIVE tree AS (
    SELECT id, parent_id, 0 AS depth FROM property.job WHERE id = $1
    UNION ALL
    SELECT c.id, c.parent_id, t.depth + 1
      FROM property.job c JOIN tree t ON c.parent_id = t.id
     WHERE t.depth < 10
  )
  SELECT id FROM tree`;

@Injectable()
export class JobCostingService {
  private readonly log = new Logger('JobCostingService');

  constructor(
    private readonly tenant: TenantService,
    private readonly finance: FinanceService,
    private readonly ar: ArService,
  ) {}

  /* =========================================================================
   * 1. THE CATALOGUE: CODES AND TYPES
   * ===================================================================== */

  listCodes(council: string, kind?: string) {
    return this.tenant.query<any>(council,
      `SELECT c.id, c.code, c.name, c.kind, c.unit, c.description, c.is_active AS "isActive", c.sort_order AS "sortOrder",
              (SELECT count(*)::int FROM property.job j WHERE j.activity_code_id = c.id OR j.element_code_id = c.id) AS "jobs"
         FROM property.job_code c
        ${kind ? 'WHERE c.kind = $1' : ''}
        ORDER BY c.kind, c.sort_order, c.code`, kind ? [kind] : []);
  }

  async saveCode(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim();
    const name = String(dto?.name || '').trim();
    if (!code) throw new BadRequestException('A code needs its code, which is what appears on a cost and in a claim.');
    if (!name) throw new BadRequestException('A code needs a name.');
    const kind = dto?.kind === 'element' ? 'element' : 'activity';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.job_code SET code=$2, name=$3, kind=$4, unit=$5, description=$6, is_active=$7, sort_order=$8 WHERE id=$1`,
          [dto.id, code, name, kind, dto.unit || null, dto.description || null, dto.isActive !== false, Number(dto.sortOrder ?? 100)]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.job_code (code, name, kind, unit, description, is_active, sort_order, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [code, name, kind, dto.unit || null, dto.description || null, dto.isActive !== false, Number(dto.sortOrder ?? 100), user]);
      return { id: r.rows[0].id };
    });
  }

  listTypes(council: string) {
    return this.tenant.query<any>(council,
      `SELECT t.id, t.code, t.name, t.description, t.is_private_works AS "isPrivateWorks",
              t.is_contract_claim AS "isContractClaim", t.default_margin_percent AS "defaultMarginPercent", t.is_capital AS "isCapital",
              t.default_account_id AS "defaultAccountId", ga.code AS "defaultAccountCode", ga.name AS "defaultAccountName",
              t.default_cost_centre_id AS "defaultCostCentreId", cc.code AS "defaultCostCentreCode",
              t.recovery_account_id AS "recoveryAccountId", ra.code AS "recoveryAccountCode",
              t.is_active AS "isActive", t.sort_order AS "sortOrder",
              (SELECT count(*)::int FROM property.job j WHERE j.job_type_id = t.id) AS "jobs",
              COALESCE((SELECT json_agg(json_build_object('id', jc.id, 'code', jc.code, 'name', jc.name, 'kind', jc.kind) ORDER BY jc.kind, jc.code)
                          FROM property.job_type_code tc JOIN property.job_code jc ON jc.id = tc.job_code_id
                         WHERE tc.job_type_id = t.id), '[]'::json) AS codes
         FROM property.job_type t
         LEFT JOIN property.gl_account ga ON ga.id = t.default_account_id
         LEFT JOIN property.gl_account ra ON ra.id = t.recovery_account_id
         LEFT JOIN property.gl_cost_centre cc ON cc.id = t.default_cost_centre_id
        ORDER BY t.is_active DESC, t.sort_order, t.name`);
  }

  async saveType(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim();
    const name = String(dto?.name || '').trim();
    if (!code) throw new BadRequestException('A job type needs a code.');
    if (!name) throw new BadRequestException('A job type needs a name.');
    const margin = num(dto?.defaultMarginPercent);
    if (margin < 0 || margin > 500) throw new BadRequestException('A margin is a percentage between 0 and 500.');
    if (dto?.isPrivateWorks === true && !dto?.recoveryAccountId) {
      throw new BadRequestException(
        'A private works type needs the income account its recovery posts to. Without one the invoice '
        + 'has nowhere to credit, which is found out at the moment somebody tries to raise it.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      let id = dto?.id as string | undefined;
      if (id) {
        await c.query(
          `UPDATE property.job_type
              SET code=$2, name=$3, description=$4, is_private_works=$5, is_contract_claim=$6,
                  default_account_id=$7, default_cost_centre_id=$8, recovery_account_id=$9,
                  default_margin_percent=$10, is_active=$11, sort_order=$12
            WHERE id=$1`,
          [id, code, name, dto.description || null, dto.isPrivateWorks === true, dto.isContractClaim === true,
            dto.defaultAccountId || null, dto.defaultCostCentreId || null, dto.recoveryAccountId || null,
            round2(margin), dto.isActive !== false, Number(dto.sortOrder ?? 100)]);
      } else {
        const r = await c.query<any>(
          `INSERT INTO property.job_type
             (code, name, description, is_private_works, is_contract_claim, default_account_id,
              default_cost_centre_id, recovery_account_id, default_margin_percent, is_active, sort_order, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [code, name, dto.description || null, dto.isPrivateWorks === true, dto.isContractClaim === true,
            dto.defaultAccountId || null, dto.defaultCostCentreId || null, dto.recoveryAccountId || null,
            round2(margin), dto.isActive !== false, Number(dto.sortOrder ?? 100), user]);
        id = r.rows[0].id as string;
      }
      /* WP03.01: whether the type's jobs are capital works. Only changed when
         sent, so a screen that does not know the field leaves it alone. */
      if (typeof dto?.isCapital === 'boolean') await c.query(`UPDATE property.job_type SET is_capital=$2 WHERE id=$1`, [id, dto.isCapital]);
      /* The code list is REPLACED rather than merged, because the screen sends
         the whole list and a merge would make removing a code impossible. */
      if (Array.isArray(dto?.codeIds)) {
        await c.query(`DELETE FROM property.job_type_code WHERE job_type_id=$1`, [id]);
        for (const cid of dto.codeIds.filter(Boolean)) {
          await c.query(
            `INSERT INTO property.job_type_code (job_type_id, job_code_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
            [id, cid]);
        }
      }
      return { id };
    });
  }

  /**
   * The codes a job of this type may be coded to (F200).
   *
   * An empty list on the type means EVERY ACTIVE CODE, which is the right answer
   * for a council that has not set the restriction up: the alternative is a
   * product that refuses every save until somebody fills in a join table.
   */
  async codesForType(council: string, jobTypeId?: string) {
    if (!jobTypeId) return this.listCodes(council);
    const [{ n }] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.job_type_code WHERE job_type_id=$1`, [jobTypeId]);
    if (!num(n)) return this.listCodes(council);
    return this.tenant.query<any>(council,
      `SELECT c.id, c.code, c.name, c.kind, c.unit, c.is_active AS "isActive"
         FROM property.job_type_code tc JOIN property.job_code c ON c.id = tc.job_code_id
        WHERE tc.job_type_id = $1 AND c.is_active
        ORDER BY c.kind, c.sort_order, c.code`, [jobTypeId]);
  }

  /** Refuse a code the type does not offer. Shared by saveJob and copyJob. */
  private async assertCodeAllowed(c: PoolClient, jobTypeId: string | null, codeId: string | null, what: string) {
    if (!codeId || !jobTypeId) return;
    const [{ n }] = (await c.query<any>(
      `SELECT count(*)::int AS n FROM property.job_type_code WHERE job_type_id=$1`, [jobTypeId])).rows;
    if (!num(n)) return;                       // no restriction set: every code is allowed
    const [row] = (await c.query<any>(
      `SELECT 1 FROM property.job_type_code WHERE job_type_id=$1 AND job_code_id=$2`, [jobTypeId, codeId])).rows;
    if (!row) {
      const [code] = (await c.query<any>(`SELECT code, name FROM property.job_code WHERE id=$1`, [codeId])).rows;
      const [type] = (await c.query<any>(`SELECT name FROM property.job_type WHERE id=$1`, [jobTypeId])).rows;
      throw new BadRequestException(
        `${code ? `${code.code} ${code.name}` : 'That code'} is not one of the ${what} codes a `
        + `${type?.name || 'job'} may use. The council restricts the codes each job type offers, which is `
        + 'what stops a cost being filed against the wrong activity.');
    }
  }

  /* =========================================================================
   * 2. JOBS
   * ===================================================================== */

  async listJobs(council: string, opts: {
    q?: string; level?: string; status?: string; typeId?: string; parentId?: string;
    assetId?: string; grantId?: string; customerId?: string; includeArchived?: boolean; privateWorksOnly?: boolean;
  } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (!opts.includeArchived) where.push(`j.archived_at IS NULL`);
    if (opts.level) { params.push(opts.level); where.push(`j.level = $${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`j.status = $${params.length}`); }
    if (opts.typeId) { params.push(opts.typeId); where.push(`j.job_type_id = $${params.length}`); }
    if (opts.parentId) { params.push(opts.parentId); where.push(`j.parent_id = $${params.length}`); }
    if (opts.assetId) { params.push(opts.assetId); where.push(`j.asset_id = $${params.length}`); }
    if (opts.grantId) { params.push(opts.grantId); where.push(`j.grant_id = $${params.length}`); }
    if (opts.customerId) { params.push(opts.customerId); where.push(`j.customer_id = $${params.length}`); }
    if (opts.privateWorksOnly) where.push(`j.is_private_works`);
    if (opts.q) {
      params.push(`%${opts.q}%`);
      where.push(`(j.job_number ILIKE $${params.length} OR j.name ILIKE $${params.length}
                   OR COALESCE(j.code,'') ILIKE $${params.length} OR COALESCE(j.description,'') ILIKE $${params.length})`);
    }
    return this.tenant.query<any>(council,
      `SELECT j.id, j.job_number AS "jobNumber", j.code, j.name, j.level, j.status, j.parent_id AS "parentId",
              p.job_number AS "parentNumber", p.name AS "parentName",
              t.name AS "typeName", j.is_private_works AS "isPrivateWorks", j.margin_percent AS "marginPercent",
              ga.code AS "accountCode", cc.code AS "costCentreCode",
              ac.code AS "activityCode", ec.code AS "elementCode",
              j.start_date AS "startDate", j.target_date AS "targetDate", j.completed_date AS "completedDate",
              j.archived_at AS "archivedAt",
              a.asset_number AS "assetNumber", g.reference AS "grantReference", cu.full_name AS "customerName",
              (SELECT count(*)::int FROM property.job ch WHERE ch.parent_id = j.id) AS "children"
         FROM property.job j
         LEFT JOIN property.job p ON p.id = j.parent_id
         LEFT JOIN property.job_type t ON t.id = j.job_type_id
         LEFT JOIN property.gl_account ga ON ga.id = j.account_id
         LEFT JOIN property.gl_cost_centre cc ON cc.id = j.cost_centre_id
         LEFT JOIN property.job_code ac ON ac.id = j.activity_code_id
         LEFT JOIN property.job_code ec ON ec.id = j.element_code_id
         LEFT JOIN property.asset a ON a.id = j.asset_id
         LEFT JOIN property.grant_award g ON g.id = j.grant_id
         LEFT JOIN property.customer cu ON cu.id = j.customer_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY j.job_number
        LIMIT ${JOBS_CAP}`, params);
  }

  async jobsCount(council: string, opts: { level?: string; status?: string; typeId?: string; includeArchived?: boolean } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (!opts.includeArchived) where.push(`archived_at IS NULL`);
    if (opts.level) { params.push(opts.level); where.push(`level = $${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`status = $${params.length}`); }
    if (opts.typeId) { params.push(opts.typeId); where.push(`job_type_id = $${params.length}`); }
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS total,
              COALESCE(sum(CASE WHEN level='job' THEN 1 ELSE 0 END),0)::int AS jobs,
              COALESCE(sum(CASE WHEN level='work_order' THEN 1 ELSE 0 END),0)::int AS "workOrders",
              COALESCE(sum(CASE WHEN level='activity' THEN 1 ELSE 0 END),0)::int AS activities
         FROM property.job ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`, params);
    return { ...r, cap: JOBS_CAP };
  }

  async getJob(council: string, id: string) {
    const [j] = await this.tenant.query<any>(council,
      `SELECT j.id, j.job_number AS "jobNumber", j.code, j.name, j.description, j.level, j.status,
              j.parent_id AS "parentId", p.job_number AS "parentNumber", p.name AS "parentName", p.level AS "parentLevel",
              j.job_type_id AS "jobTypeId", t.name AS "typeName", t.is_private_works AS "typeIsPrivateWorks",
              j.account_id AS "accountId", ga.code AS "accountCode", ga.name AS "accountName",
              j.cost_centre_id AS "costCentreId", cc.code AS "costCentreCode", cc.name AS "costCentreName",
              j.activity_code_id AS "activityCodeId", ac.code AS "activityCode", ac.name AS "activityName",
              j.element_code_id AS "elementCodeId", ec.code AS "elementCode", ec.name AS "elementName",
              j.asset_id AS "assetId", a.asset_number AS "assetNumber", a.name AS "assetName",
              j.grant_id AS "grantId", g.reference AS "grantReference", g.title AS "grantTitle",
              j.customer_id AS "customerId", cu.full_name AS "customerName",
              j.property_id AS "propertyId", pr.formatted_address AS "propertyAddress",
              j.is_private_works AS "isPrivateWorks", j.margin_percent AS "marginPercent",
              j.recovery_account_id AS "recoveryAccountId", rc.code AS "recoveryAccountCode",
              j.start_date AS "startDate", j.target_date AS "targetDate", j.completed_date AS "completedDate",
              j.archived_at AS "archivedAt", j.notes
         FROM property.job j
         LEFT JOIN property.job p ON p.id = j.parent_id
         LEFT JOIN property.job_type t ON t.id = j.job_type_id
         LEFT JOIN property.gl_account ga ON ga.id = j.account_id
         LEFT JOIN property.gl_account rc ON rc.id = j.recovery_account_id
         LEFT JOIN property.gl_cost_centre cc ON cc.id = j.cost_centre_id
         LEFT JOIN property.job_code ac ON ac.id = j.activity_code_id
         LEFT JOIN property.job_code ec ON ec.id = j.element_code_id
         LEFT JOIN property.asset a ON a.id = j.asset_id
         LEFT JOIN property.grant_award g ON g.id = j.grant_id
         LEFT JOIN property.customer cu ON cu.id = j.customer_id
         LEFT JOIN property.property pr ON pr.id = j.property_id
        WHERE j.id = $1`, [id]);
    if (!j) throw new NotFoundException('That job is not there.');
    const children = await this.tenant.query<any>(council,
      `SELECT ch.id, ch.job_number AS "jobNumber", ch.name, ch.level, ch.status,
              (SELECT count(*)::int FROM property.job g2 WHERE g2.parent_id = ch.id) AS "children"
         FROM property.job ch WHERE ch.parent_id = $1 ORDER BY ch.job_number`, [id]);
    const budgets = await this.tenant.query<any>(council,
      `SELECT b.id, b.financial_year_id AS "financialYearId", fy.code AS "yearCode", fy.is_current AS "isCurrent",
              b.amount, b.original_amount AS "originalAmount", b.notes
         FROM property.job_budget b JOIN property.financial_year fy ON fy.id = b.financial_year_id
        WHERE b.job_id = $1 ORDER BY fy.start_date DESC`, [id]);
    const recoveries = await this.tenant.query<any>(council,
      `SELECT r.id, r.state, r.labour_cost AS "labourCost", r.plant_cost AS "plantCost",
              r.material_cost AS "materialCost", r.other_cost AS "otherCost", r.cost_total AS "costTotal",
              r.margin_percent AS "marginPercent", r.markup_amount AS "markupAmount",
              r.recovery_total AS "recoveryTotal", r.costs_to_date AS "costsToDate", r.created_at AS "createdAt",
              r.ar_invoice_id AS "arInvoiceId", inv.invoice_number AS "invoiceNumber", inv.balance AS "invoiceBalance"
         FROM property.job_recovery r
         LEFT JOIN property.ar_invoice inv ON inv.id = r.ar_invoice_id
        WHERE r.job_id = $1 ORDER BY r.created_at DESC`, [id]);
    const position = await this.position(council, id);
    const costs = await this.costsByType(council, id);
    return { ...j, children, budgets, recoveries, position, costs };
  }

  async saveJob(council: string, user: string | null, dto: any) {
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('A job needs a name. A number on its own is not something anybody can find again.');
    const level = ['job', 'work_order', 'activity'].includes(dto?.level) ? dto.level : 'job';
    if (level !== 'job' && !dto?.parentId) {
      throw new BadRequestException(
        level === 'work_order'
          ? 'A work order belongs to a job. Choose the job it is part of.'
          : 'An activity belongs to a work order. Choose the work order it is part of.');
    }
    if (level === 'job' && dto?.parentId) {
      throw new BadRequestException('A job is the top of its own tree. To put this under something, make it a work order.');
    }
    const margin = num(dto?.marginPercent);
    if (margin < 0 || margin > 500) throw new BadRequestException('A margin is a percentage between 0 and 500.');
    return this.tenant.withUser(council, user, async (c) => {
      /* The type's defaults fill in the coding on a NEW job only. Re-applying
         them on every save would undo an officer's own change the next time
         anybody opened the screen. */
      let typeId: string | null = dto?.jobTypeId || null;
      let accountId: string | null = dto?.accountId || null;
      let costCentreId: string | null = dto?.costCentreId || null;
      let recoveryAccountId: string | null = dto?.recoveryAccountId || null;
      let isPrivate = dto?.isPrivateWorks === true;
      let marginPercent = round2(margin);
      if (!dto?.id && typeId) {
        const [t] = (await c.query<any>(
          `SELECT default_account_id, default_cost_centre_id, recovery_account_id, is_private_works, default_margin_percent
             FROM property.job_type WHERE id=$1`, [typeId])).rows;
        if (!t) throw new BadRequestException('That job type is not there.');
        accountId = accountId || t.default_account_id;
        costCentreId = costCentreId || t.default_cost_centre_id;
        recoveryAccountId = recoveryAccountId || t.recovery_account_id;
        if (dto?.isPrivateWorks == null) isPrivate = t.is_private_works === true;
        if (dto?.marginPercent == null) marginPercent = round2(t.default_margin_percent);
      }
      if (isPrivate && !recoveryAccountId) {
        throw new BadRequestException(
          'A private works job needs the income account its recovery posts to, so the invoice has '
          + 'somewhere to credit. It is set on the job type or on the job.');
      }
      /* WP03.01: a council that keeps job costing for capital works only. */
      if (!dto?.id) {
        const [cap] = (await c.query<any>(
          `SELECT s.capital_only, t.is_capital, t.name FROM property.job_settings s LEFT JOIN property.job_type t ON t.id=$1 WHERE s.id=1`, [typeId || null])).rows;
        if (cap?.capital_only && !cap.is_capital) {
          throw new BadRequestException(
            'This council keeps job costing for capital works only, so a new job must be of a capital job type. '
            + 'Operating work is coded straight to the general ledger and its cost centre.');
        }
      }
      await this.assertCodeAllowed(c, typeId, dto?.activityCodeId || null, 'activity');
      await this.assertCodeAllowed(c, typeId, dto?.elementCodeId || null, 'element');

      if (dto?.id) {
        /* THE LEVEL AND THE PARENT ARE NOT EDITABLE HERE, and that is on purpose:
           re-parenting a job moves every cost already posted under it to a
           different place in a council's reports, which is a decision with a
           name on it rather than a field on a form. Moving a job is `reparent`. */
        await c.query(
          `UPDATE property.job
              SET code=$2, name=$3, description=$4, job_type_id=$5, status=$6, account_id=$7, cost_centre_id=$8,
                  activity_code_id=$9, element_code_id=$10, asset_id=$11, grant_id=$12, customer_id=$13,
                  property_id=$14, is_private_works=$15, margin_percent=$16, recovery_account_id=$17,
                  start_date=$18, target_date=$19, notes=$20, updated_by=$21,
                  completed_date = CASE WHEN $6 = 'complete' THEN COALESCE(completed_date, current_date)
                                        ELSE NULL END
            WHERE id=$1`,
          [dto.id, dto.code || null, name, dto.description || null, typeId, this.statusOf(dto?.status), accountId,
            costCentreId, dto.activityCodeId || null, dto.elementCodeId || null, dto.assetId || null,
            dto.grantId || null, dto.customerId || null, dto.propertyId || null, isPrivate, marginPercent,
            recoveryAccountId, dto.startDate || null, dto.targetDate || null, dto.notes || null, user]);
        return { id: dto.id };
      }
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('JOB_NUMBER') AS v`)).rows[0].v;
      const r = await c.query<any>(
        `INSERT INTO property.job
           (job_number, code, name, description, level, parent_id, job_type_id, status, account_id, cost_centre_id,
            activity_code_id, element_code_id, asset_id, grant_id, customer_id, property_id, is_private_works,
            margin_percent, recovery_account_id, start_date, target_date, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$23)
         RETURNING id`,
        [number, dto.code || null, name, dto.description || null, level, dto.parentId || null, typeId,
          this.statusOf(dto?.status), accountId, costCentreId, dto.activityCodeId || null, dto.elementCodeId || null,
          dto.assetId || null, dto.grantId || null, dto.customerId || null, dto.propertyId || null, isPrivate,
          marginPercent, recoveryAccountId, dto.startDate || null, dto.targetDate || null, dto.notes || null, user]);
      return { id: r.rows[0].id, jobNumber: number };
    });
  }

  private statusOf(v: any) {
    return ['planning', 'open', 'on_hold', 'complete', 'cancelled'].includes(v) ? v : 'open';
  }

  /**
   * Copy a job and, optionally, everything under it (F201).
   *
   * The copy takes the coding, the budget and the structure, and takes NO costs,
   * no recoveries and no completion. A copied job that arrived with last year's
   * actuals on it would be a reporting error waiting to be found at the end of
   * the year.
   */
  async copyJob(council: string, user: string | null, id: string, dto: any) {
    const withChildren = dto?.withChildren !== false;
    const withBudget = dto?.withBudget === true;
    return this.tenant.withUser(council, user, async (c) => {
      const [src] = (await c.query<any>(`SELECT * FROM property.job WHERE id=$1`, [id])).rows;
      if (!src) throw new NotFoundException('That job is not there.');
      const copyOne = async (row: any, parentId: string | null, nameOverride?: string): Promise<string> => {
        const number = (await c.query<any>(`SELECT meta.next_sequence_value('JOB_NUMBER') AS v`)).rows[0].v;
        const r = await c.query<any>(
          `INSERT INTO property.job
             (job_number, code, name, description, level, parent_id, job_type_id, status, account_id, cost_centre_id,
              activity_code_id, element_code_id, asset_id, grant_id, customer_id, property_id, is_private_works,
              margin_percent, recovery_account_id, start_date, target_date, notes, created_by, updated_by)
           VALUES ($1,NULL,$2,$3,$4,$5,$6,'planning',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$21)
           RETURNING id`,
          [number, nameOverride || row.name, row.description, row.level, parentId, row.job_type_id,
            row.account_id, row.cost_centre_id, row.activity_code_id, row.element_code_id, row.asset_id,
            row.grant_id, row.customer_id, row.property_id, row.is_private_works, row.margin_percent,
            row.recovery_account_id, dto?.startDate || null, dto?.targetDate || null, row.notes, user]);
        const newId = r.rows[0].id as string;
        if (withBudget && dto?.financialYearId) {
          const [b] = (await c.query<any>(
            `SELECT amount FROM property.job_budget WHERE job_id=$1 ORDER BY created_at DESC LIMIT 1`, [row.id])).rows;
          if (b) {
            await c.query(
              `INSERT INTO property.job_budget (job_id, financial_year_id, amount, original_amount, created_by)
               VALUES ($1,$2,$3,$3,$4) ON CONFLICT (job_id, financial_year_id) DO NOTHING`,
              [newId, dto.financialYearId, round2(b.amount), user]);
          }
        }
        if (withChildren) {
          const kids = (await c.query<any>(`SELECT * FROM property.job WHERE parent_id=$1 ORDER BY job_number`, [row.id])).rows;
          for (const k of kids) await copyOne(k, newId);
        }
        return newId;
      };
      /* `code` is deliberately NOT copied: it is unique, and a copy that tried
         to carry it would either fail or need a suffix nobody asked for. */
      const newId = await copyOne(src, src.parent_id, String(dto?.name || `${src.name} (copy)`).trim());
      return { id: newId, copiedFrom: id };
    });
  }

  /** Move a job under a different parent, which is its own act. */
  async reparentJob(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const [j] = (await c.query<any>(`SELECT id, level, parent_id FROM property.job WHERE id=$1`, [id])).rows;
      if (!j) throw new NotFoundException('That job is not there.');
      if (j.level === 'job') throw new BadRequestException('A job is the top of its own tree and has nothing to move it under.');
      if (!dto?.parentId) throw new BadRequestException('Which job or work order should it move under?');
      /* The trigger in 0301 refuses a wrong level and a cycle; this is here so
         the officer meets a sentence rather than a database error. */
      const [p] = (await c.query<any>(`SELECT level FROM property.job WHERE id=$1`, [dto.parentId])).rows;
      if (!p) throw new NotFoundException('That parent job is not there.');
      const want = j.level === 'work_order' ? 'job' : 'work_order';
      if (p.level !== want) {
        throw new BadRequestException(`A ${j.level.replace('_', ' ')} belongs to a ${want.replace('_', ' ')}, not to a ${p.level.replace('_', ' ')}.`);
      }
      await c.query(`UPDATE property.job SET parent_id=$2, updated_by=$3 WHERE id=$1`, [id, dto.parentId, user]);
      return { id, parentId: dto.parentId };
    });
  }

  /**
   * Archive a job, and refuse to archive one that is still being spent on (F202).
   *
   * Nothing is deleted. A job that has had a cent posted to it is part of the
   * ledger's own history, so "cleanse" here means marking it archived with a
   * date and a name, and it stays searchable with `includeArchived`.
   */
  async archiveJob(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [j] = (await c.query<any>(
        `SELECT j.id, j.job_number, j.archived_at,
                (SELECT count(*)::int FROM property.job ch WHERE ch.parent_id=j.id AND ch.archived_at IS NULL) AS open_children,
                (SELECT count(*)::int FROM property.gl_commitment cm WHERE cm.job_id=j.id AND cm.status='open') AS open_commitments
           FROM property.job j WHERE j.id=$1`, [id])).rows;
      if (!j) throw new NotFoundException('That job is not there.');
      if (dto?.restore === true) {
        await c.query(`UPDATE property.job SET archived_at=NULL, archived_by=NULL, updated_by=$2 WHERE id=$1`, [id, user]);
        return { id, archived: false };
      }
      if (j.archived_at) throw new BadRequestException(`${j.job_number} is already archived.`);
      if (num(j.open_children) > 0) {
        throw new BadRequestException(
          `${j.job_number} still has ${j.open_children} work order(s) or activities that are not archived. `
          + 'Archive those first, so nothing is left coded to a job nobody is looking at.');
      }
      if (num(j.open_commitments) > 0) {
        throw new BadRequestException(
          `${j.job_number} has ${j.open_commitments} open purchase commitment(s) against it. Receive or cancel `
          + 'those purchase orders first: an archived job with money committed to it is money nobody is watching.');
      }
      await c.query(`UPDATE property.job SET archived_at=now(), archived_by=$2, updated_by=$2 WHERE id=$1`, [id, user]);
      return { id, archived: true };
    });
  }

  /** What the cleanse would offer to archive: nothing posted for N months (F202). */
  async archiveCandidates(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT archive_after_months FROM property.job_settings WHERE id=1`);
    const months = Math.max(1, Number(s?.archive_after_months ?? 24));
    const rows = await this.tenant.query<any>(council,
      `SELECT j.id, j.job_number AS "jobNumber", j.name, j.level, j.status, j.created_at AS "createdAt",
              (SELECT max(gj.journal_date) FROM property.gl_entry e
                 JOIN property.gl_journal gj ON gj.id = e.journal_id WHERE e.job_id = j.id) AS "lastPosted",
              (SELECT COALESCE(sum(e.debit - e.credit), 0) FROM property.gl_entry e WHERE e.job_id = j.id) AS "lifetimeCost",
              (SELECT count(*)::int FROM property.gl_commitment cm WHERE cm.job_id=j.id AND cm.status='open') AS "openCommitments"
         FROM property.job j
        WHERE j.archived_at IS NULL
          AND j.status IN ('complete','cancelled')
          AND COALESCE((SELECT max(gj.journal_date) FROM property.gl_entry e
                          JOIN property.gl_journal gj ON gj.id = e.journal_id WHERE e.job_id = j.id),
                       j.created_at::date) < current_date - ($1 || ' months')::interval
        ORDER BY j.job_number LIMIT 200`, [months]);
    return { afterMonths: months, candidates: rows };
  }

  /* =========================================================================
   * 3. BUDGETS, ACTUALS AND THE POSITION (F217 to F221)
   * ===================================================================== */

  async saveBudget(council: string, user: string | null, dto: any) {
    if (!dto?.jobId || !dto?.financialYearId) throw new BadRequestException('A budget belongs to one job and one financial year.');
    const amount = round2(dto?.amount);
    if (amount < 0) throw new BadRequestException('A budget cannot be negative.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query<any>(
        `INSERT INTO property.job_budget (job_id, financial_year_id, amount, original_amount, notes, created_by)
         VALUES ($1,$2,$3,$3,$4,$5)
         ON CONFLICT (job_id, financial_year_id) DO UPDATE
            SET amount = EXCLUDED.amount, notes = EXCLUDED.notes
         RETURNING id, original_amount`,
        [dto.jobId, dto.financialYearId, amount, dto.notes || null, user]);
      return { id: r.rows[0].id, amount, originalAmount: num(r.rows[0].original_amount) };
    });
  }

  /**
   * THE POSITION ON A JOB: budget, committed, actual, remaining, and a flag.
   *
   * Over the job's whole SUBTREE, because a parent job's position that ignored
   * its work orders would be a figure that is only ever right on a job with
   * nothing under it.
   *
   * The arithmetic is the one the procurement module already uses for a GL
   * account (`assertWithinBudget`): available = budget less actual less open
   * commitments. Stated in one place so a works manager's screen and the
   * purchase-order warning cannot disagree about whether there is money left.
   */
  async position(council: string, jobId: string, financialYearId?: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT amber_at_percent, red_at_percent FROM property.job_settings WHERE id=1`);
    const [year] = await this.tenant.query<any>(council,
      financialYearId
        ? `SELECT id, code FROM property.financial_year WHERE id=$1`
        : `SELECT id, code FROM property.financial_year WHERE is_current LIMIT 1`,
      financialYearId ? [financialYearId] : []);
    const yearId = year?.id || null;
    const [r] = await this.tenant.query<any>(council,
      `WITH RECURSIVE tree AS (
         SELECT id, parent_id, 0 AS depth FROM property.job WHERE id = $1
         UNION ALL
         SELECT c.id, c.parent_id, t.depth + 1 FROM property.job c JOIN tree t ON c.parent_id = t.id WHERE t.depth < 10
       )
       SELECT (SELECT COALESCE(sum(b.amount), 0) FROM property.job_budget b
                WHERE b.job_id IN (SELECT id FROM tree) AND ($2::uuid IS NULL OR b.financial_year_id = $2)) AS budget,
              (SELECT COALESCE(sum(b.original_amount), 0) FROM property.job_budget b
                WHERE b.job_id IN (SELECT id FROM tree) AND ($2::uuid IS NULL OR b.financial_year_id = $2)) AS "originalBudget",
              (SELECT COALESCE(sum(e.debit - e.credit), 0) FROM property.gl_entry e
                 JOIN property.gl_journal gj ON gj.id = e.journal_id
                WHERE e.job_id IN (SELECT id FROM tree) AND gj.status <> 'draft'
                  AND ($2::uuid IS NULL OR gj.financial_year_id = $2)) AS actual,
              (SELECT COALESCE(sum(cm.amount), 0) FROM property.gl_commitment cm
                WHERE cm.job_id IN (SELECT id FROM tree) AND cm.status = 'open'
                  AND ($2::uuid IS NULL OR cm.financial_year_id = $2)) AS committed,
              (SELECT count(*)::int FROM tree) AS "jobsInTree"`, [jobId, yearId]);
    const budget = round2(r?.budget);
    const actual = round2(r?.actual);
    const committed = round2(r?.committed);
    const remaining = round2(budget - actual - committed);
    const used = round2(actual + committed);
    const percent = budget > 0 ? round2((used / budget) * 100) : null;
    /* THE FLAG (F218). `none` where there is no budget, which is NOT green: a job
       with no budget has not been measured against anything, and colouring it
       green would be the product asserting something nobody said. */
    const amber = num(s?.amber_at_percent ?? 80);
    const red = num(s?.red_at_percent ?? 100);
    const flag = budget <= 0 ? 'none' : percent! >= red ? 'red' : percent! >= amber ? 'amber' : 'green';
    return {
      yearCode: year?.code || null, financialYearId: yearId,
      budget, originalBudget: round2(r?.originalBudget), actual, committed, remaining, used, percent, flag,
      jobsInTree: r?.jobsInTree ?? 1, amberAtPercent: amber, redAtPercent: red,
    };
  }

  /** The cost split a private works recovery and a job report are both built on. */
  async costsByType(council: string, jobId: string, opts: { from?: string; to?: string; financialYearId?: string } = {}) {
    const rows = await this.tenant.query<any>(council,
      `WITH RECURSIVE tree AS (
         SELECT id, parent_id, 0 AS depth FROM property.job WHERE id = $1
         UNION ALL
         SELECT c.id, c.parent_id, t.depth + 1 FROM property.job c JOIN tree t ON c.parent_id = t.id WHERE t.depth < 10
       )
       SELECT ${COST_TYPE_SQL} AS "costType",
              COALESCE(sum(e.debit - e.credit), 0) AS amount,
              count(*)::int AS lines
         FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id = e.journal_id
        WHERE e.job_id IN (SELECT id FROM tree) AND j.status <> 'draft'
          AND ($2::date IS NULL OR j.journal_date >= $2::date)
          AND ($3::date IS NULL OR j.journal_date <= $3::date)
          AND ($4::uuid IS NULL OR j.financial_year_id = $4)
        GROUP BY 1`,
      [jobId, opts.from || null, opts.to || null, opts.financialYearId || null]);
    const out: any = { labour: 0, plant: 0, material: 0, other: 0, total: 0, lines: 0 };
    for (const r of rows) {
      out[r.costType] = round2(r.amount);
      out.total = round2(out.total + num(r.amount));
      out.lines += num(r.lines);
    }
    return out;
  }

  /**
   * WF-G5: LABOUR AND PLANT, CONSOLIDATED. The labour and plant costs posted to
   * jobs in a period, with the hours and machine units behind them, grouped by
   * job, work order, project (the top job above), cost centre or grant, and as
   * a file for finance. The amounts are the ledger's (posted, not draft); the
   * hours are the costed timesheet lines and the plant usage for the same jobs
   * and dates.
   */
  async labourPlantReport(council: string, q: { by?: string; from?: string; to?: string }) {
    const by = ['job', 'work_order', 'project', 'cost_centre', 'grant'].includes(String(q.by)) ? String(q.by) : 'job';
    const D = /^\d{4}-\d{2}-\d{2}$/;
    if ((q.from && !D.test(q.from)) || (q.to && !D.test(q.to))) throw new BadRequestException('Give the dates as dates.');
    const key: Record<string, string> = {
      job: `jb.id::text`, work_order: `CASE WHEN jb.level = 'work_order' THEN jb.id::text ELSE NULL END`,
      project: `top.id::text`, cost_centre: `cc.id::text`, grant: `ga.id::text`,
    };
    const label: Record<string, string> = {
      job: `jb.job_number || ' ' || jb.name`, work_order: `CASE WHEN jb.level = 'work_order' THEN jb.job_number || ' ' || jb.name ELSE '(not a work order)' END`,
      project: `top.job_number || ' ' || top.name`, cost_centre: `COALESCE(cc.code || ' ' || cc.name, '(no cost centre)')`, grant: `COALESCE(COALESCE(ga.reference, '') || ' ' || ga.title, '(no grant)')`,
    };
    const base = `
      WITH RECURSIVE up AS (
        SELECT id, id AS top_id, parent_id, 0 AS d FROM property.job
        UNION ALL SELECT up.id, p.id, p.parent_id, up.d + 1 FROM up JOIN property.job p ON p.id = up.parent_id WHERE up.d < 10
      ), tops AS (SELECT DISTINCT ON (id) id, top_id FROM up ORDER BY id, d DESC)
      SELECT ${key[by]} AS k, ${label[by]} AS label, jb.id AS job_id
        FROM property.job jb JOIN tops t ON t.id = jb.id JOIN property.job top ON top.id = t.top_id
        LEFT JOIN property.gl_cost_centre cc ON cc.id = COALESCE(jb.cost_centre_id, top.cost_centre_id)
        LEFT JOIN property.grant_award ga ON ga.id = COALESCE(jb.grant_id, top.grant_id)`;
    const jobs = await this.tenant.query<any>(council, base);
    const groupOf = new Map<string, { k: string | null; label: string }>(jobs.map((j: any) => [j.job_id, { k: j.k, label: j.label }]));
    const money = await this.tenant.query<any>(council,
      `SELECT e.job_id, ${COST_TYPE_SQL} AS "costType", COALESCE(sum(e.debit - e.credit), 0) AS amount
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id = e.journal_id
        WHERE e.job_id IS NOT NULL AND j.status <> 'draft'
          AND ($1::date IS NULL OR j.journal_date >= $1::date) AND ($2::date IS NULL OR j.journal_date <= $2::date)
        GROUP BY 1, 2`, [q.from || null, q.to || null]);
    const hours = await this.tenant.query<any>(council,
      `SELECT tc.job_id, COALESCE(sum(tc.hours), 0) AS hours
         FROM property.timesheet_cost tc JOIN property.timesheet_entry te ON te.id = tc.timesheet_entry_id
        WHERE tc.job_id IS NOT NULL AND ($1::date IS NULL OR te.work_date >= $1::date) AND ($2::date IS NULL OR te.work_date <= $2::date)
        GROUP BY 1`, [q.from || null, q.to || null]);
    const units = await this.tenant.query<any>(council,
      `SELECT pu.job_id, COALESCE(sum(pu.units), 0) AS units
         FROM property.plant_usage pu
        WHERE pu.job_id IS NOT NULL AND ($1::date IS NULL OR pu.usage_date >= $1::date) AND ($2::date IS NULL OR pu.usage_date <= $2::date)
        GROUP BY 1`, [q.from || null, q.to || null]);
    const rows = new Map<string, any>();
    const row = (jobId: string) => {
      const g = groupOf.get(jobId) || { k: null, label: '(unknown)' };
      const k = g.k || '__none';
      if (!rows.has(k)) rows.set(k, { key: g.k, label: g.k ? g.label : ({ work_order: '(not a work order)', cost_centre: '(no cost centre)', grant: '(no grant)' } as any)[by] || g.label, labourHours: 0, labour: 0, plantUnits: 0, plant: 0, jobs: new Set<string>() });
      const r = rows.get(k); r.jobs.add(jobId); return r;
    };
    for (const m of money) { if (m.costType !== 'labour' && m.costType !== 'plant') continue; const r = row(m.job_id); r[m.costType] += num(m.amount); }
    for (const h of hours) row(h.job_id).labourHours += num(h.hours);
    for (const u of units) row(u.job_id).plantUnits += num(u.units);
    const out = [...rows.values()].map((r) => ({ key: r.key, label: r.label, jobs: r.jobs.size, labourHours: round2(r.labourHours), labour: round2(r.labour), plantUnits: round2(r.plantUnits), plant: round2(r.plant), total: round2(r.labour + r.plant) }))
      .filter((r) => r.labour || r.plant || r.labourHours || r.plantUnits)
      .sort((a, b) => b.total - a.total || String(a.label).localeCompare(String(b.label)));
    const totals = out.reduce((t, r) => ({ labourHours: round2(t.labourHours + r.labourHours), labour: round2(t.labour + r.labour), plantUnits: round2(t.plantUnits + r.plantUnits), plant: round2(t.plant + r.plant), total: round2(t.total + r.total) }),
      { labourHours: 0, labour: 0, plantUnits: 0, plant: 0, total: 0 });
    return { by, from: q.from || null, to: q.to || null, rows: out, totals };
  }
  async labourPlantCsv(council: string, q: any) {
    const r = await this.labourPlantReport(council, q);
    const head = [({ job: 'Job', work_order: 'Work order', project: 'Project', cost_centre: 'Cost centre', grant: 'Grant' } as any)[r.by], 'Jobs', 'Labour hours', 'Labour cost', 'Plant units', 'Plant cost', 'Total'];
    const lines = r.rows.map((x: any) => [x.label, x.jobs, x.labourHours.toFixed(2), x.labour.toFixed(2), x.plantUnits.toFixed(2), x.plant.toFixed(2), x.total.toFixed(2)]);
    lines.push(['Total', '', r.totals.labourHours.toFixed(2), r.totals.labour.toFixed(2), r.totals.plantUnits.toFixed(2), r.totals.plant.toFixed(2), r.totals.total.toFixed(2)]);
    return [head, ...lines].map((l) => l.map((v: any) => csvCell(v)).join(',')).join('\r\n') + '\r\n';
  }

  /**
   * The transaction drill-down (F220): every ledger line on the job and its
   * subtree, with the supplier, the account and the date, without an export.
   */
  listTransactions(council: string, jobId: string, opts: { from?: string; to?: string } = {}) {
    return this.tenant.query<any>(council,
      `WITH RECURSIVE tree AS (
         SELECT id, parent_id, 0 AS depth FROM property.job WHERE id = $1
         UNION ALL
         SELECT c.id, c.parent_id, t.depth + 1 FROM property.job c JOIN tree t ON c.parent_id = t.id WHERE t.depth < 10
       )
       SELECT e.id, j.journal_date AS "date", j.journal_number AS "journalNumber", j.source,
              ${COST_TYPE_SQL} AS "costType",
              ga.code AS "accountCode", ga.name AS "accountName",
              cc.code AS "costCentreCode", e.debit, e.credit, (e.debit - e.credit) AS amount,
              e.narration, jb.job_number AS "jobNumber", jb.name AS "jobName", jb.level,
              /* The supplier, where the journal came from a bill. Resolved
                 through the AP invoice rather than stored on the line, because a
                 ledger line has never carried a counterparty in this product and
                 adding one would be a second place to keep it in step. */
              (SELECT cr.name FROM property.ap_invoice ai
                 JOIN property.ap_creditor cr ON cr.id = ai.creditor_id
                WHERE ai.gl_journal_id = j.id LIMIT 1) AS supplier
         FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id = e.journal_id
         JOIN property.job jb ON jb.id = e.job_id
         LEFT JOIN property.gl_account ga ON ga.id = e.account_id
         LEFT JOIN property.gl_cost_centre cc ON cc.id = e.cost_centre_id
        WHERE e.job_id IN (SELECT id FROM tree) AND j.status <> 'draft'
          AND ($2::date IS NULL OR j.journal_date >= $2::date)
          AND ($3::date IS NULL OR j.journal_date <= $3::date)
        ORDER BY j.journal_date DESC, j.journal_number DESC
        LIMIT 1000`, [jobId, opts.from || null, opts.to || null]);
  }

  /**
   * The register with its position on every row, which is what the dashboard and
   * the exception list are both built from (F217, F218, F221).
   */
  async positions(council: string, opts: { level?: string; financialYearId?: string; flag?: string } = {}) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT amber_at_percent, red_at_percent FROM property.job_settings WHERE id=1`);
    const [year] = await this.tenant.query<any>(council,
      opts.financialYearId
        ? `SELECT id, code FROM property.financial_year WHERE id=$1`
        : `SELECT id, code FROM property.financial_year WHERE is_current LIMIT 1`,
      opts.financialYearId ? [opts.financialYearId] : []);
    const yearId = year?.id || null;
    const rows = await this.tenant.query<any>(council,
      `WITH RECURSIVE tree AS (
         SELECT id AS root, id, parent_id, 0 AS depth FROM property.job WHERE archived_at IS NULL
         UNION ALL
         SELECT t.root, c.id, c.parent_id, t.depth + 1
           FROM property.job c JOIN tree t ON c.parent_id = t.id WHERE t.depth < 10
       ), rolled AS (
         SELECT t.root,
                COALESCE(sum((SELECT COALESCE(sum(b.amount),0) FROM property.job_budget b
                               WHERE b.job_id = t.id AND ($1::uuid IS NULL OR b.financial_year_id = $1))), 0) AS budget,
                COALESCE(sum((SELECT COALESCE(sum(e.debit - e.credit),0) FROM property.gl_entry e
                               JOIN property.gl_journal gj ON gj.id = e.journal_id
                              WHERE e.job_id = t.id AND gj.status <> 'draft'
                                AND ($1::uuid IS NULL OR gj.financial_year_id = $1))), 0) AS actual,
                COALESCE(sum((SELECT COALESCE(sum(cm.amount),0) FROM property.gl_commitment cm
                              WHERE cm.job_id = t.id AND cm.status='open'
                                AND ($1::uuid IS NULL OR cm.financial_year_id = $1))), 0) AS committed
           FROM tree t GROUP BY t.root
       )
       SELECT j.id, j.job_number AS "jobNumber", j.name, j.level, j.status,
              t.name AS "typeName", ga.code AS "accountCode",
              r.budget, r.actual, r.committed
         FROM property.job j
         JOIN rolled r ON r.root = j.id
         LEFT JOIN property.job_type t ON t.id = j.job_type_id
         LEFT JOIN property.gl_account ga ON ga.id = j.account_id
        WHERE j.archived_at IS NULL ${opts.level ? 'AND j.level = $2' : ''}
        ORDER BY j.job_number
        LIMIT ${JOBS_CAP}`, opts.level ? [yearId, opts.level] : [yearId]);
    const amber = num(s?.amber_at_percent ?? 80);
    const red = num(s?.red_at_percent ?? 100);
    const out = rows.map((r) => {
      const budget = round2(r.budget); const actual = round2(r.actual); const committed = round2(r.committed);
      const used = round2(actual + committed);
      const percent = budget > 0 ? round2((used / budget) * 100) : null;
      const flag = budget <= 0 ? 'none' : percent! >= red ? 'red' : percent! >= amber ? 'amber' : 'green';
      return { ...r, budget, actual, committed, used, remaining: round2(budget - used), percent, flag };
    });
    return {
      yearCode: year?.code || null,
      rows: opts.flag ? out.filter((r) => r.flag === opts.flag) : out,
      amberAtPercent: amber, redAtPercent: red,
    };
  }

  /**
   * WOULD THIS PURCHASE ORDER TAKE A JOB OVER ITS BUDGET (F219)?
   *
   * Called by the procurement module before a purchase order is approved. It
   * ANSWERS rather than refuses: a works manager committing the last of a budget
   * on purpose is the ordinary end of a financial year, so the default is a
   * warning the approver sees, and a council that wants it refused sets
   * `block_over_job_budget`.
   *
   * It takes the client it is given, so it runs inside procurement's own
   * transaction and sees that transaction's own lines.
   */
  async jobBudgetWarnings(c: PoolClient, poId: string): Promise<{ block: boolean; warnings: string[] }> {
    const [s] = (await c.query<any>(
      `SELECT warn_over_job_budget, block_over_job_budget FROM property.job_settings WHERE id=1`)).rows;
    if (!s?.warn_over_job_budget && !s?.block_over_job_budget) return { block: false, warnings: [] };
    const lines = (await c.query<any>(
      `SELECT job_id, sum(line_total) AS amt FROM property.purchase_order_line
        WHERE po_id=$1 AND job_id IS NOT NULL GROUP BY job_id`, [poId])).rows;
    const warnings: string[] = [];
    for (const l of lines) {
      const [j] = (await c.query<any>(
        `SELECT job_number, name FROM property.job WHERE id=$1`, [l.job_id])).rows;
      const [pos] = (await c.query<any>(
        `WITH RECURSIVE tree AS (
           SELECT id, parent_id, 0 AS depth FROM property.job WHERE id = $1
           UNION ALL
           SELECT ch.id, ch.parent_id, t.depth + 1 FROM property.job ch JOIN tree t ON ch.parent_id = t.id WHERE t.depth < 10
         )
         SELECT (SELECT COALESCE(sum(b.amount),0) FROM property.job_budget b WHERE b.job_id IN (SELECT id FROM tree)) AS budget,
                (SELECT COALESCE(sum(e.debit - e.credit),0) FROM property.gl_entry e
                   JOIN property.gl_journal gj ON gj.id = e.journal_id
                  WHERE e.job_id IN (SELECT id FROM tree) AND gj.status <> 'draft') AS actual,
                (SELECT COALESCE(sum(cm.amount),0) FROM property.gl_commitment cm
                  WHERE cm.job_id IN (SELECT id FROM tree) AND cm.status='open') AS committed`, [l.job_id])).rows;
      const budget = round2(pos?.budget);
      /* NO BUDGET IS NOT AN OVERSPEND. A job nobody has budgeted cannot be
         exceeded, and warning about it would train approvers to dismiss this. */
      if (budget <= 0) continue;
      const available = round2(budget - num(pos.actual) - num(pos.committed));
      if (round2(l.amt) > available + 0.005) {
        warnings.push(
          `${j?.job_number || 'This job'} ${j?.name || ''}`.trim()
          + `: this order commits $${round2(l.amt).toLocaleString('en-AU', { minimumFractionDigits: 2 })} and `
          + `$${available.toLocaleString('en-AU', { minimumFractionDigits: 2 })} is left of its budget `
          + `of $${budget.toLocaleString('en-AU', { minimumFractionDigits: 2 })}.`);
      }
    }
    return { block: warnings.length > 0 && s?.block_over_job_budget === true, warnings };
  }

  /* =========================================================================
   * 4. PRIVATE WORKS RECOVERY (F203 to F207)
   * ===================================================================== */

  /** What a recovery would be, computed and shown before anything is raised. */
  async recoveryPreview(council: string, jobId: string, opts: { marginPercent?: number; to?: string } = {}) {
    const [j] = await this.tenant.query<any>(council,
      `SELECT j.id, j.job_number AS "jobNumber", j.name, j.is_private_works AS "isPrivateWorks",
              j.margin_percent AS "marginPercent", j.customer_id AS "customerId", cu.full_name AS "customerName",
              j.recovery_account_id AS "recoveryAccountId", ga.code AS "recoveryAccountCode",
              (SELECT d.id FROM property.ar_debtor d WHERE d.customer_id = j.customer_id AND d.is_active ORDER BY d.created_at LIMIT 1) AS "debtorId",
              (SELECT d.debtor_number FROM property.ar_debtor d WHERE d.customer_id = j.customer_id AND d.is_active ORDER BY d.created_at LIMIT 1) AS "debtorNumber"
         FROM property.job j
         LEFT JOIN property.customer cu ON cu.id = j.customer_id
         LEFT JOIN property.gl_account ga ON ga.id = j.recovery_account_id
        WHERE j.id=$1`, [jobId]);
    if (!j) throw new NotFoundException('That job is not there.');
    /* Costs already recovered are excluded by taking everything after the last
       recovery's cut-off, which is what stops a second recovery billing the same
       work twice. */
    const [prior] = await this.tenant.query<any>(council,
      `SELECT max(costs_to_date) AS "lastTo" FROM property.job_recovery WHERE job_id=$1 AND state='invoiced'`, [jobId]);
    const from = prior?.lastTo ? new Date(new Date(prior.lastTo).getTime() + 86400000).toISOString().slice(0, 10) : null;
    const to = String(opts.to || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const costs = await this.costsByType(council, jobId, { from: from || undefined, to });
    const margin = opts.marginPercent != null ? round2(opts.marginPercent) : round2(j.marginPercent);
    const markup = round2((costs.total * margin) / 100);
    return {
      ...j, costsFrom: from, costsToDate: to, costs,
      marginPercent: margin, markupAmount: markup, recoveryTotal: round2(costs.total + markup),
      /* Said rather than left to be discovered on the press: these are the three
         things that stop a recovery, and all three are a council's own setup. */
      blockers: [
        ...(j.isPrivateWorks ? [] : ['This job is not marked as private works, so nobody is being charged for it.']),
        ...(j.customerId ? [] : ['The job names no customer, so there is nobody to invoice.']),
        ...(j.debtorId ? [] : ['That customer has no sundry debtor account, which is what an invoice is raised against.']),
        ...(j.recoveryAccountId ? [] : ['The job has no income account, so the invoice has nowhere to credit.']),
        ...(costs.total > 0 ? [] : ['Nothing has been costed to this job since the last recovery, so there is nothing to recover.']),
      ],
    };
  }

  /**
   * Raise the recovery: a debtor invoice for the marked-up costs (F205, F206).
   *
   * THE ORDER HERE IS DELIBERATE. The recovery row is written as a draft FIRST,
   * then the invoice is raised, then the draft is linked to it. If the link write
   * were to fail, what is left is a draft recovery and a visible invoice in the
   * receivables register, which somebody can reconcile. The other order would
   * leave an invoice nothing points at.
   */
  async raiseRecovery(council: string, user: string | null, jobId: string, dto: any = {}) {
    const pre = await this.recoveryPreview(council, jobId, { marginPercent: dto?.marginPercent, to: dto?.to });
    if (pre.blockers.length) {
      throw new BadRequestException(`This recovery cannot be raised yet. ${pre.blockers.join(' ')}`);
    }
    const recoveryId = await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query<any>(
        `INSERT INTO property.job_recovery
           (job_id, state, labour_cost, plant_cost, material_cost, other_cost, cost_total,
            margin_percent, markup_amount, recovery_total, costs_to_date, notes, created_by)
         VALUES ($1,'draft',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [jobId, pre.costs.labour, pre.costs.plant, pre.costs.material, pre.costs.other, pre.costs.total,
          pre.marginPercent, pre.markupAmount, pre.recoveryTotal, pre.costsToDate, dto?.notes || null, user]);
      return r.rows[0].id as string;
    });
    if (dto?.preview === true) return { recoveryId, ...pre, state: 'draft' };

    /* ONE LINE PER COST TYPE PLUS THE MARGIN, rather than one line for the lot.
       A customer who is charged for private works asks what the money was for,
       and "works" is not an answer anybody accepts. */
    const lines: any[] = [];
    const push = (label: string, amount: number) => {
      if (round2(amount) > 0) {
        lines.push({ description: label, quantity: 1, unitPrice: round2(amount), taxable: dto?.taxable !== false, revenueAccountCode: undefined });
      }
    };
    push(`Labour, ${pre.name}`, pre.costs.labour);
    push(`Plant and vehicles, ${pre.name}`, pre.costs.plant);
    push(`Materials, ${pre.name}`, pre.costs.material);
    push(`Other costs, ${pre.name}`, pre.costs.other);
    if (pre.markupAmount > 0) push(`Administration margin at ${pre.marginPercent}%`, pre.markupAmount);

    const [acct] = await this.tenant.query<any>(council,
      `SELECT code FROM property.gl_account WHERE id=$1`, [pre.recoveryAccountId]);
    for (const l of lines) l.revenueAccountCode = acct?.code;

    const inv = await this.ar.createInvoice(council, user, {
      debtorId: pre.debtorId,
      description: `Private works recovery, ${pre.jobNumber} ${pre.name}`.slice(0, 200),
      lines,
    });
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.job_recovery SET state='invoiced', ar_invoice_id=$2 WHERE id=$1`, [recoveryId, inv.id]);
    });
    return { recoveryId, invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, total: inv.total, ...pre };
  }

  async cancelRecovery(council: string, user: string | null, id: string, dto: any = {}) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('A cancelled recovery needs a reason.');
    return this.tenant.withUser(council, user, async (c) => {
      const [r] = (await c.query<any>(`SELECT id, state, ar_invoice_id FROM property.job_recovery WHERE id=$1`, [id])).rows;
      if (!r) throw new NotFoundException('That recovery is not there.');
      if (r.state === 'invoiced') {
        throw new BadRequestException(
          'This recovery has been invoiced. Cancelling it here would leave the invoice standing: credit or '
          + 'cancel the invoice in Receivables, which is where the money is.');
      }
      await c.query(
        `UPDATE property.job_recovery SET state='cancelled', notes = COALESCE(notes || ' | ', '') || $2 WHERE id=$1`,
        [id, `Cancelled: ${reason}`]);
      return { id, cancelled: true };
    });
  }

  /* =========================================================================
   * 5. AGENCY CONTRACT SCHEDULES AND CLAIMS (F208 to F216)
   * ===================================================================== */

  listSchedules(council: string, opts: { state?: string; financialYearId?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.state) { params.push(opts.state); where.push(`s.state = $${params.length}`); }
    if (opts.financialYearId) { params.push(opts.financialYearId); where.push(`s.financial_year_id = $${params.length}`); }
    return this.tenant.query<any>(council,
      `SELECT s.id, s.schedule_number AS "scheduleNumber", s.name, s.agency, s.agreement_ref AS "agreementRef",
              s.state, s.total_budget AS "totalBudget", fy.code AS "yearCode", s.financial_year_id AS "financialYearId",
              d.debtor_number AS "debtorNumber", ga.code AS "incomeAccountCode",
              (SELECT count(*)::int FROM property.contract_schedule_activity a WHERE a.schedule_id = s.id) AS activities,
              (SELECT COALESCE(sum(a.budget_amount),0) FROM property.contract_schedule_activity a WHERE a.schedule_id = s.id) AS "activityBudget",
              (SELECT count(*)::int FROM property.contract_claim cl WHERE cl.schedule_id = s.id AND cl.state='submitted') AS claims,
              (SELECT COALESCE(sum(cl.total_claimed),0) FROM property.contract_claim cl WHERE cl.schedule_id = s.id AND cl.state='submitted') AS claimed
         FROM property.contract_schedule s
         JOIN property.financial_year fy ON fy.id = s.financial_year_id
         LEFT JOIN property.ar_debtor d ON d.id = s.debtor_id
         LEFT JOIN property.gl_account ga ON ga.id = s.income_account_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY fy.start_date DESC, s.schedule_number`, params);
  }

  async saveSchedule(council: string, user: string | null, dto: any) {
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('A schedule needs a name.');
    if (!dto?.financialYearId) throw new BadRequestException('A schedule belongs to a financial year.');
    const state = ['draft', 'approved', 'closed'].includes(dto?.state) ? dto.state : 'draft';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.contract_schedule
              SET name=$2, agency=$3, agreement_ref=$4, financial_year_id=$5, state=$6, total_budget=$7,
                  debtor_id=$8, income_account_id=$9, notes=$10, updated_by=$11
            WHERE id=$1`,
          [dto.id, name, dto.agency || null, dto.agreementRef || null, dto.financialYearId, state,
            round2(dto.totalBudget), dto.debtorId || null, dto.incomeAccountId || null, dto.notes || null, user]);
        return { id: dto.id };
      }
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('RMPC_SCHEDULE_NUMBER') AS v`)).rows[0].v;
      const r = await c.query<any>(
        `INSERT INTO property.contract_schedule
           (schedule_number, name, agency, agreement_ref, financial_year_id, state, total_budget, debtor_id,
            income_account_id, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
        [number, name, dto.agency || null, dto.agreementRef || null, dto.financialYearId, state,
          round2(dto.totalBudget), dto.debtorId || null, dto.incomeAccountId || null, dto.notes || null, user]);
      return { id: r.rows[0].id, scheduleNumber: number };
    });
  }

  async getSchedule(council: string, id: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT s.id, s.schedule_number AS "scheduleNumber", s.name, s.agency, s.agreement_ref AS "agreementRef",
              s.state, s.total_budget AS "totalBudget", s.financial_year_id AS "financialYearId", fy.code AS "yearCode",
              s.debtor_id AS "debtorId", d.debtor_number AS "debtorNumber", d.name AS "debtorName",
              s.income_account_id AS "incomeAccountId", ga.code AS "incomeAccountCode", s.notes
         FROM property.contract_schedule s
         JOIN property.financial_year fy ON fy.id = s.financial_year_id
         LEFT JOIN property.ar_debtor d ON d.id = s.debtor_id
         LEFT JOIN property.gl_account ga ON ga.id = s.income_account_id
        WHERE s.id=$1`, [id]);
    if (!s) throw new NotFoundException('That schedule is not there.');
    /* THE TRACKING TOTALS (F209), per activity: what has been spent on its job,
       what has already been claimed, and what is left of its budget. */
    const activities = await this.tenant.query<any>(council,
      `SELECT a.id, a.seq, a.road_name AS "roadName", a.road_number AS "roadNumber",
              a.chainage_from AS "chainageFrom", a.chainage_to AS "chainageTo",
              a.activity_code_id AS "activityCodeId", jc.code AS "activityCode", jc.name AS "activityName",
              a.description, a.claim_basis AS "claimBasis", a.unit, a.unit_rate AS "unitRate",
              a.budget_amount AS "budgetAmount", a.job_id AS "jobId", j.job_number AS "jobNumber", j.name AS "jobName",
              COALESCE((SELECT sum(e.debit - e.credit) FROM property.gl_entry e
                          JOIN property.gl_journal gj ON gj.id = e.journal_id
                         WHERE e.job_id = a.job_id AND gj.status <> 'draft'), 0) AS "actualCost",
              COALESCE((SELECT sum(cl.amount) FROM property.contract_claim_line cl
                          JOIN property.contract_claim cc ON cc.id = cl.claim_id
                         WHERE cl.activity_id = a.id AND cc.state = 'submitted'), 0) AS "claimedToDate"
         FROM property.contract_schedule_activity a
         LEFT JOIN property.job_code jc ON jc.id = a.activity_code_id
         LEFT JOIN property.job j ON j.id = a.job_id
        WHERE a.schedule_id = $1 ORDER BY a.seq`, [id]);
    const claims = await this.tenant.query<any>(council,
      `SELECT cl.id, cl.claim_number AS "claimNumber", cl.period_from AS "periodFrom", cl.period_to AS "periodTo",
              cl.state, cl.total_claimed AS "totalClaimed", cl.submitted_at AS "submittedAt",
              cl.ar_invoice_id AS "arInvoiceId", inv.invoice_number AS "invoiceNumber"
         FROM property.contract_claim cl
         LEFT JOIN property.ar_invoice inv ON inv.id = cl.ar_invoice_id
        WHERE cl.schedule_id = $1 ORDER BY cl.period_to DESC`, [id]);
    const reallocations = await this.tenant.query<any>(council,
      `SELECT r.id, r.amount, r.reason, r.moved_at AS "movedAt",
              fa.seq AS "fromSeq", fa.description AS "fromDescription",
              ta.seq AS "toSeq", ta.description AS "toDescription",
              (SELECT u.display_name FROM platform.app_user u WHERE u.id = r.moved_by) AS "movedBy"
         FROM property.contract_reallocation r
         JOIN property.contract_schedule_activity fa ON fa.id = r.from_activity_id
         JOIN property.contract_schedule_activity ta ON ta.id = r.to_activity_id
        WHERE r.schedule_id = $1 ORDER BY r.moved_at DESC`, [id]);
    const withProgress = activities.map((a) => {
      const budget = round2(a.budgetAmount);
      const actual = round2(a.actualCost);
      const claimed = round2(a.claimedToDate);
      return {
        ...a, budgetAmount: budget, actualCost: actual, claimedToDate: claimed,
        remaining: round2(budget - actual),
        percent: budget > 0 ? round2((actual / budget) * 100) : null,
        claimable: round2(Math.max(0, actual - claimed)),
      };
    });
    return {
      ...s, activities: withProgress, claims, reallocations,
      totals: {
        budget: round2(withProgress.reduce((t, a) => t + a.budgetAmount, 0)),
        actual: round2(withProgress.reduce((t, a) => t + a.actualCost, 0)),
        claimed: round2(withProgress.reduce((t, a) => t + a.claimedToDate, 0)),
      },
    };
  }

  async saveActivity(council: string, user: string | null, dto: any) {
    if (!dto?.scheduleId) throw new BadRequestException('Which schedule?');
    const description = String(dto?.description || '').trim();
    if (!description) throw new BadRequestException('An activity line needs a description.');
    const basis = dto?.claimBasis === 'lump_sum' ? 'lump_sum' : 'unit_rate';
    if (basis === 'unit_rate' && !(num(dto?.unitRate) > 0)) {
      throw new BadRequestException(
        'A unit-rate line needs its rate. Without one the claim would divide the cost by nothing and claim '
        + 'nothing, and the line would look like work nobody had started.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [sch] = (await c.query<any>(`SELECT id, state FROM property.contract_schedule WHERE id=$1`, [dto.scheduleId])).rows;
      if (!sch) throw new NotFoundException('That schedule is not there.');
      if (sch.state === 'closed') throw new BadRequestException('That schedule is closed. A closed schedule is the record of a finished year.');
      if (dto?.id) {
        await c.query(
          `UPDATE property.contract_schedule_activity
              SET road_name=$2, road_number=$3, chainage_from=$4, chainage_to=$5, activity_code_id=$6,
                  description=$7, claim_basis=$8, unit=$9, unit_rate=$10, budget_amount=$11, job_id=$12, notes=$13
            WHERE id=$1`,
          [dto.id, dto.roadName || null, dto.roadNumber || null, dto.chainageFrom ?? null, dto.chainageTo ?? null,
            dto.activityCodeId || null, description, basis, dto.unit || null,
            basis === 'unit_rate' ? round3(dto.unitRate) : null, round2(dto.budgetAmount), dto.jobId || null,
            dto.notes || null]);
        return { id: dto.id };
      }
      const [{ seq }] = (await c.query<any>(
        `SELECT COALESCE(max(seq), 0) + 1 AS seq FROM property.contract_schedule_activity WHERE schedule_id=$1`,
        [dto.scheduleId])).rows;
      const r = await c.query<any>(
        `INSERT INTO property.contract_schedule_activity
           (schedule_id, seq, road_name, road_number, chainage_from, chainage_to, activity_code_id, description,
            claim_basis, unit, unit_rate, budget_amount, job_id, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [dto.scheduleId, seq, dto.roadName || null, dto.roadNumber || null, dto.chainageFrom ?? null,
          dto.chainageTo ?? null, dto.activityCodeId || null, description, basis, dto.unit || null,
          basis === 'unit_rate' ? round3(dto.unitRate) : null, round2(dto.budgetAmount), dto.jobId || null,
          dto.notes || null]);
      return { id: r.rows[0].id, seq };
    });
  }

  /**
   * Move budget between two activities on one schedule (F210).
   *
   * The total is checked rather than assumed: a reallocation that raised the
   * schedule's approved total would be a council quietly increasing an agency's
   * commitment, which is the one thing this must not do.
   */
  async reallocate(council: string, user: string | null, dto: any) {
    const amount = round2(dto?.amount);
    const reason = String(dto?.reason || '').trim();
    if (!(amount > 0)) throw new BadRequestException('How much is being moved?');
    if (!reason) throw new BadRequestException('A reallocation needs a reason. "Who moved the money and why" is what an agency asks at the end of the year.');
    if (!dto?.fromActivityId || !dto?.toActivityId) throw new BadRequestException('A reallocation moves budget from one activity to another.');
    if (dto.fromActivityId === dto.toActivityId) throw new BadRequestException('That is the same activity.');
    return this.tenant.withUser(council, user, async (c) => {
      const rows = (await c.query<any>(
        `SELECT a.id, a.schedule_id, a.seq, a.description, a.budget_amount,
                COALESCE((SELECT sum(e.debit - e.credit) FROM property.gl_entry e
                            JOIN property.gl_journal gj ON gj.id = e.journal_id
                           WHERE e.job_id = a.job_id AND gj.status <> 'draft'), 0) AS actual
           FROM property.contract_schedule_activity a WHERE a.id = ANY($1::uuid[])`,
        [[dto.fromActivityId, dto.toActivityId]])).rows;
      const from = rows.find((r) => r.id === dto.fromActivityId);
      const to = rows.find((r) => r.id === dto.toActivityId);
      if (!from || !to) throw new NotFoundException('One of those activities is not there.');
      if (from.schedule_id !== to.schedule_id) {
        throw new BadRequestException('Those two activities are on different schedules. Budget moves within a schedule, not between them.');
      }
      const [sch] = (await c.query<any>(
        `SELECT id, state, total_budget, schedule_number FROM property.contract_schedule WHERE id=$1`, [from.schedule_id])).rows;
      if (sch.state !== 'approved') throw new BadRequestException('Budget is reallocated on an approved schedule. This one is ' + sch.state + '.');
      if (round2(from.budget_amount) - amount < round2(from.actual) - 0.005) {
        throw new BadRequestException(
          `Line ${from.seq} has already cost $${round2(from.actual).toLocaleString('en-AU', { minimumFractionDigits: 2 })}. `
          + 'Moving that much away would leave it budgeted below what has been spent on it.');
      }
      if (round2(from.budget_amount) < amount) {
        throw new BadRequestException(`Line ${from.seq} only has $${round2(from.budget_amount).toLocaleString('en-AU', { minimumFractionDigits: 2 })} budgeted.`);
      }
      await c.query(`UPDATE property.contract_schedule_activity SET budget_amount = budget_amount - $2 WHERE id=$1`, [from.id, amount]);
      await c.query(`UPDATE property.contract_schedule_activity SET budget_amount = budget_amount + $2 WHERE id=$1`, [to.id, amount]);
      /* And the schedule's own total must still hold. Checked AFTER the two
         moves, against the sum of the lines, because that is the figure the
         agency approved and the one a reader can verify. */
      const [{ total }] = (await c.query<any>(
        `SELECT COALESCE(sum(budget_amount),0) AS total FROM property.contract_schedule_activity WHERE schedule_id=$1`,
        [from.schedule_id])).rows;
      if (round2(sch.total_budget) > 0 && round2(total) > round2(sch.total_budget) + 0.005) {
        throw new BadRequestException(
          `That would take schedule ${sch.schedule_number} to $${round2(total).toLocaleString('en-AU', { minimumFractionDigits: 2 })}, `
          + `above the $${round2(sch.total_budget).toLocaleString('en-AU', { minimumFractionDigits: 2 })} approved. `
          + 'A reallocation moves budget between activities; it does not create any.');
      }
      const r = await c.query<any>(
        `INSERT INTO property.contract_reallocation (schedule_id, from_activity_id, to_activity_id, amount, reason, moved_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [from.schedule_id, from.id, to.id, amount, reason, user]);
      return { id: r.rows[0].id, from: from.seq, to: to.seq, amount };
    });
  }

  /**
   * What a claim for a period would be (F211, F212, F213).
   *
   * Cost into units for a unit-rate line, money for a lump sum, and NEITHER is
   * allowed to claim more than the activity's remaining budget: an agency pays
   * against a schedule it approved.
   */
  async claimPreview(council: string, scheduleId: string, opts: { from?: string; to?: string } = {}) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT s.id, s.schedule_number AS "scheduleNumber", s.name, s.state, s.agency, fy.code AS "yearCode"
         FROM property.contract_schedule s JOIN property.financial_year fy ON fy.id = s.financial_year_id
        WHERE s.id=$1`, [scheduleId]);
    if (!s) throw new NotFoundException('That schedule is not there.');
    const to = String(opts.to || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const from = opts.from ? String(opts.from).slice(0, 10) : null;
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id AS "activityId", a.seq, a.road_name AS "roadName", a.road_number AS "roadNumber",
              a.chainage_from AS "chainageFrom", a.chainage_to AS "chainageTo", a.description,
              jc.code AS "activityCode", a.claim_basis AS "claimBasis", a.unit, a.unit_rate AS "unitRate",
              a.budget_amount AS "budgetAmount", a.job_id AS "jobId", j.job_number AS "jobNumber",
              COALESCE((SELECT sum(e.debit - e.credit) FROM property.gl_entry e
                          JOIN property.gl_journal gj ON gj.id = e.journal_id
                         WHERE e.job_id = a.job_id AND gj.status <> 'draft'
                           AND ($2::date IS NULL OR gj.journal_date >= $2::date)
                           AND gj.journal_date <= $3::date), 0) AS "periodCost",
              COALESCE((SELECT sum(cl.amount) FROM property.contract_claim_line cl
                          JOIN property.contract_claim cc ON cc.id = cl.claim_id
                         WHERE cl.activity_id = a.id AND cc.state='submitted'), 0) AS "claimedToDate"
         FROM property.contract_schedule_activity a
         LEFT JOIN property.job_code jc ON jc.id = a.activity_code_id
         LEFT JOIN property.job j ON j.id = a.job_id
        WHERE a.schedule_id = $1 ORDER BY a.seq`, [scheduleId, from, to]);
    const lines = rows.map((a) => {
      const cost = round2(a.periodCost);
      const budget = round2(a.budgetAmount);
      const claimed = round2(a.claimedToDate);
      const headroom = round2(Math.max(0, budget - claimed));
      const amount = round2(Math.min(cost, headroom));
      /* F211: the quantity is the claim converted into the schedule's own unit,
         which is what the agency's form asks for. A lump sum line has no
         quantity at all rather than a quantity of one, because "1 lump sum" is a
         number somebody will eventually try to multiply. */
      const quantity = a.claimBasis === 'unit_rate' && num(a.unitRate) > 0 ? round3(amount / num(a.unitRate)) : null;
      return {
        ...a, periodCost: cost, budgetAmount: budget, claimedToDate: claimed, headroom, amount, quantity,
        cappedByBudget: cost > headroom + 0.005,
      };
    });
    return {
      schedule: s, periodFrom: from, periodTo: to, lines,
      total: round2(lines.reduce((t, l) => t + l.amount, 0)),
      cost: round2(lines.reduce((t, l) => t + l.periodCost, 0)),
    };
  }

  /** Save a claim as a draft, with any manual adjustments on its lines (F214). */
  async saveClaim(council: string, user: string | null, dto: any) {
    if (!dto?.scheduleId) throw new BadRequestException('Which schedule?');
    const from = String(dto?.periodFrom || '').slice(0, 10);
    const to = String(dto?.periodTo || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      throw new BadRequestException('A claim needs the period it covers, from and to.');
    }
    if (to < from) throw new BadRequestException('The period ends before it starts.');
    const adjustments: Array<{ activityId: string; adjustment: number; reason?: string }> = Array.isArray(dto?.adjustments) ? dto.adjustments : [];
    for (const a of adjustments) {
      if (round2(a.adjustment) !== 0 && !String(a.reason || '').trim()) {
        throw new BadRequestException(
          'An adjusted claim line needs a reason. A payroll run or a plant recovery that lands after the '
          + 'period closed is the ordinary case, and the adjustment is only defensible with the reason on it.');
      }
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [sch] = (await c.query<any>(
        `SELECT id, state, schedule_number FROM property.contract_schedule WHERE id=$1`, [dto.scheduleId])).rows;
      if (!sch) throw new NotFoundException('That schedule is not there.');
      if (sch.state !== 'approved') {
        throw new BadRequestException(
          `Schedule ${sch.schedule_number} is ${sch.state}. A claim is made against an approved schedule, because `
          + 'the rates and the budgets are what the agency agreed to.');
      }
      /* One claim per period per schedule. Two claims over one period is how an
         agency gets billed twice for the same month. */
      const [dup] = (await c.query<any>(
        `SELECT claim_number FROM property.contract_claim
          WHERE schedule_id=$1 AND state <> 'cancelled' AND period_from=$2::date AND period_to=$3::date
            AND ($4::uuid IS NULL OR id <> $4)`, [dto.scheduleId, from, to, dto.id || null])).rows;
      if (dup) throw new BadRequestException(`${dup.claim_number} already covers that period on this schedule.`);

      const pre = await this.claimPreview(council, dto.scheduleId, { from, to });
      let claimId = dto?.id as string | undefined;
      if (claimId) {
        const [existing] = (await c.query<any>(`SELECT state FROM property.contract_claim WHERE id=$1`, [claimId])).rows;
        if (!existing) throw new NotFoundException('That claim is not there.');
        if (existing.state !== 'draft') throw new BadRequestException('A submitted claim is what went to the agency and is not edited.');
        await c.query(
          `UPDATE property.contract_claim SET period_from=$2, period_to=$3, notes=$4 WHERE id=$1`,
          [claimId, from, to, dto.notes || null]);
        await c.query(`DELETE FROM property.contract_claim_line WHERE claim_id=$1`, [claimId]);
      } else {
        const number = (await c.query<any>(`SELECT meta.next_sequence_value('RMPC_CLAIM_NUMBER') AS v`)).rows[0].v;
        const r = await c.query<any>(
          `INSERT INTO property.contract_claim (claim_number, schedule_id, period_from, period_to, state, notes, created_by)
           VALUES ($1,$2,$3,$4,'draft',$5,$6) RETURNING id`,
          [number, dto.scheduleId, from, to, dto.notes || null, user]);
        claimId = r.rows[0].id as string;
      }
      let total = 0;
      for (const l of pre.lines) {
        const adj = adjustments.find((a) => a.activityId === l.activityId);
        const adjustment = adj ? round2(adj.adjustment) : 0;
        const amount = round2(Math.max(0, l.amount + adjustment));
        if (amount <= 0 && adjustment === 0) continue;
        const quantity = l.claimBasis === 'unit_rate' && num(l.unitRate) > 0 ? round3(amount / num(l.unitRate)) : null;
        await c.query(
          `INSERT INTO property.contract_claim_line
             (claim_id, activity_id, actual_cost, adjustment, adjustment_reason, unit_rate, quantity, unit, amount)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [claimId, l.activityId, l.periodCost, adjustment, adj?.reason || null, l.unitRate, quantity, l.unit, amount]);
        total = round2(total + amount);
      }
      await c.query(`UPDATE property.contract_claim SET total_claimed=$2 WHERE id=$1`, [claimId, total]);
      return { id: claimId, total };
    });
  }

  async getClaim(council: string, id: string) {
    const [cl] = await this.tenant.query<any>(council,
      `SELECT cl.id, cl.claim_number AS "claimNumber", cl.schedule_id AS "scheduleId", s.schedule_number AS "scheduleNumber",
              s.name AS "scheduleName", s.agency, s.debtor_id AS "debtorId", s.income_account_id AS "incomeAccountId",
              cl.period_from AS "periodFrom", cl.period_to AS "periodTo", cl.state,
              cl.total_claimed AS "totalClaimed", cl.submitted_at AS "submittedAt", cl.notes,
              cl.ar_invoice_id AS "arInvoiceId", inv.invoice_number AS "invoiceNumber",
              (SELECT u.display_name FROM platform.app_user u WHERE u.id = cl.submitted_by) AS "submittedBy"
         FROM property.contract_claim cl
         JOIN property.contract_schedule s ON s.id = cl.schedule_id
         LEFT JOIN property.ar_invoice inv ON inv.id = cl.ar_invoice_id
        WHERE cl.id=$1`, [id]);
    if (!cl) throw new NotFoundException('That claim is not there.');
    const lines = await this.tenant.query<any>(council,
      `SELECT l.id, l.activity_id AS "activityId", a.seq, a.road_name AS "roadName", a.road_number AS "roadNumber",
              a.chainage_from AS "chainageFrom", a.chainage_to AS "chainageTo", a.description,
              jc.code AS "activityCode", a.claim_basis AS "claimBasis",
              l.actual_cost AS "actualCost", l.adjustment, l.adjustment_reason AS "adjustmentReason",
              l.unit_rate AS "unitRate", l.quantity, l.unit, l.amount
         FROM property.contract_claim_line l
         JOIN property.contract_schedule_activity a ON a.id = l.activity_id
         LEFT JOIN property.job_code jc ON jc.id = a.activity_code_id
        WHERE l.claim_id = $1 ORDER BY a.seq`, [id]);
    return { ...cl, lines };
  }

  listClaims(council: string, opts: { state?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.state) { params.push(opts.state); where.push(`cl.state = $${params.length}`); }
    return this.tenant.query<any>(council,
      `SELECT cl.id, cl.claim_number AS "claimNumber", s.schedule_number AS "scheduleNumber", s.name AS "scheduleName",
              s.agency, cl.period_from AS "periodFrom", cl.period_to AS "periodTo", cl.state,
              cl.total_claimed AS "totalClaimed", cl.submitted_at AS "submittedAt",
              inv.invoice_number AS "invoiceNumber"
         FROM property.contract_claim cl
         JOIN property.contract_schedule s ON s.id = cl.schedule_id
         LEFT JOIN property.ar_invoice inv ON inv.id = cl.ar_invoice_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY cl.created_at DESC LIMIT 200`, params);
  }

  /**
   * Submit the claim: it stops being editable and becomes a debtor invoice.
   *
   * Same order as the private works recovery, and for the same reason: the claim
   * is marked submitted first, then the invoice is raised, then the two are
   * linked, so a failure leaves a submitted claim and a visible invoice rather
   * than an invoice nothing points at.
   */
  async submitClaim(council: string, user: string | null, id: string, dto: any = {}) {
    const claim = await this.getClaim(council, id);
    if (claim.state !== 'draft') throw new BadRequestException('That claim has already been submitted.');
    if (!claim.lines.length || round2(claim.totalClaimed) <= 0) {
      throw new BadRequestException('There is nothing on this claim to submit.');
    }
    if (!claim.debtorId) {
      throw new BadRequestException(
        'The schedule names no debtor, so the claim has nobody to invoice. Set the agency\'s debtor account '
        + 'on the schedule.');
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.contract_claim SET state='submitted', submitted_at=now(), submitted_by=$2 WHERE id=$1`,
        [id, user]);
    });
    const [acct] = await this.tenant.query<any>(council,
      `SELECT code FROM property.gl_account WHERE id=$1`, [claim.incomeAccountId]);
    const inv = await this.ar.createInvoice(council, user, {
      debtorId: claim.debtorId,
      description: `${claim.scheduleName} claim ${claim.claimNumber}, ${claim.periodFrom} to ${claim.periodTo}`.slice(0, 200),
      lines: claim.lines.map((l: any) => ({
        description: `${l.roadName ? `${l.roadName} ` : ''}${l.activityCode ? `${l.activityCode} ` : ''}${l.description}`.slice(0, 200),
        quantity: 1,
        unitPrice: round2(l.amount),
        taxable: dto?.taxable !== false,
        revenueAccountCode: acct?.code,
      })),
    });
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.contract_claim SET ar_invoice_id=$2 WHERE id=$1`, [id, inv.id]);
    });
    return { id, invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, total: inv.total };
  }

  async cancelClaim(council: string, user: string | null, id: string, dto: any = {}) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('A cancelled claim needs a reason.');
    return this.tenant.withUser(council, user, async (c) => {
      const [cl] = (await c.query<any>(`SELECT state, ar_invoice_id FROM property.contract_claim WHERE id=$1`, [id])).rows;
      if (!cl) throw new NotFoundException('That claim is not there.');
      if (cl.ar_invoice_id) {
        throw new BadRequestException(
          'This claim has been invoiced. Credit or cancel the invoice in Receivables, which is where the money is.');
      }
      await c.query(
        `UPDATE property.contract_claim SET state='cancelled', notes = COALESCE(notes || ' | ','') || $2 WHERE id=$1`,
        [id, `Cancelled: ${reason}`]);
      return { id, cancelled: true };
    });
  }

  /**
   * The file the agency asks for (F215): schedule, road, chainage, activity,
   * amount, one line per claim line.
   *
   * A CSV rather than a form on a website, because what an agency's portal wants
   * uploaded changes and a file a council can check in a spreadsheet before it
   * goes does not.
   */
  async claimCsv(council: string, id: string): Promise<string> {
    const claim = await this.getClaim(council, id);
    const header = ['Schedule', 'Claim', 'Period from', 'Period to', 'Line', 'Road name', 'Road number',
      'Chainage from', 'Chainage to', 'Activity', 'Description', 'Basis', 'Unit', 'Unit rate',
      'Quantity', 'Actual cost', 'Adjustment', 'Adjustment reason', 'Amount claimed'];
    const rows = [header.map(csvCell).join(',')];
    for (const l of claim.lines) {
      rows.push([
        claim.scheduleNumber, claim.claimNumber, claim.periodFrom, claim.periodTo, l.seq,
        l.roadName || '', l.roadNumber || '', l.chainageFrom ?? '', l.chainageTo ?? '',
        l.activityCode || '', l.description, l.claimBasis, l.unit || '', l.unitRate ?? '',
        l.quantity ?? '', round2(l.actualCost), round2(l.adjustment), l.adjustmentReason || '', round2(l.amount),
      ].map(csvCell).join(','));
    }
    rows.push(['', claim.claimNumber, '', '', '', '', '', '', '', '', 'Total claimed', '', '', '', '', '', '', '', round2(claim.totalClaimed)]
      .map(csvCell).join(','));
    return rows.join('\n') + '\n';
  }

  /* =========================================================================
   * 6. SETTINGS AND THE DASHBOARD
   * ===================================================================== */

  /* ---- The pickers the screens need -----------------------------------------
     Declared here rather than reached for in the finance or fees modules,
     because a council may have job costing on and either of those off: a module
     switch that hid half of this screen's dropdowns would be a job nobody can
     code. Each is a short, indexed read of reference data. */

  financialYears(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, code, start_date AS "startDate", end_date AS "endDate", is_current AS "isCurrent"
         FROM property.financial_year ORDER BY start_date DESC`);
  }

  /** Every account a job or a job type may be coded to, with its type, so one read fills every picker. */
  accounts(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, code, name, account_type AS "accountType", normal_side AS "normalSide"
         FROM property.gl_account
        WHERE is_active AND account_type IN ('expense','income') AND NOT is_control
        ORDER BY account_type, sort_order, code`);
  }

  costCentres(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, code, name FROM property.gl_cost_centre WHERE is_active ORDER BY code`);
  }

  /** The debtor a schedule is claimed from, and the one a private works job is recovered from. */
  debtors(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, debtor_number AS "debtorNumber", name FROM property.ar_debtor
        WHERE is_active ORDER BY name LIMIT 500`);
  }

  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT warn_over_job_budget AS "warnOverJobBudget", block_over_job_budget AS "blockOverJobBudget",
              amber_at_percent AS "amberAtPercent", red_at_percent AS "redAtPercent",
              default_margin_percent AS "defaultMarginPercent", archive_after_months AS "archiveAfterMonths",
              capital_only AS "capitalOnly", updated_at AS "updatedAt"
         FROM property.job_settings WHERE id=1`);
    return s || {};
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const amber = dto?.amberAtPercent == null ? null : num(dto.amberAtPercent);
    const red = dto?.redAtPercent == null ? null : num(dto.redAtPercent);
    if (amber != null && !(amber > 0)) throw new BadRequestException('The amber threshold is a percentage above 0.');
    if (red != null && amber != null && red < amber) {
      throw new BadRequestException('Red cannot come before amber: a job cannot be over budget before it is nearly over budget.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.job_settings
            SET warn_over_job_budget = COALESCE($1, warn_over_job_budget),
                block_over_job_budget = COALESCE($2, block_over_job_budget),
                amber_at_percent = COALESCE($3, amber_at_percent),
                red_at_percent = COALESCE($4, red_at_percent),
                default_margin_percent = COALESCE($5, default_margin_percent),
                archive_after_months = COALESCE($6, archive_after_months),
                capital_only = COALESCE($8, capital_only),
                updated_by = $7
          WHERE id = 1`,
        [dto?.warnOverJobBudget == null ? null : dto.warnOverJobBudget === true,
          dto?.blockOverJobBudget == null ? null : dto.blockOverJobBudget === true,
          amber, red, dto?.defaultMarginPercent ?? null, dto?.archiveAfterMonths ?? null, user,
          dto?.capitalOnly == null ? null : dto.capitalOnly === true]);
      /* Read back on the SAME connection: `this.settings()` would go through the
         pool, read outside this transaction, and answer with the row as it was
         before the save. */
      const [saved] = (await c.query<any>(
        `SELECT warn_over_job_budget AS "warnOverJobBudget", block_over_job_budget AS "blockOverJobBudget",
                amber_at_percent AS "amberAtPercent", red_at_percent AS "redAtPercent",
                default_margin_percent AS "defaultMarginPercent", archive_after_months AS "archiveAfterMonths",
                capital_only AS "capitalOnly", updated_at AS "updatedAt"
           FROM property.job_settings WHERE id=1`)).rows;
      return saved || {};
    });
  }

  async dashboard(council: string) {
    const [counts] = await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.job WHERE archived_at IS NULL AND level='job') AS jobs,
              (SELECT count(*)::int FROM property.job WHERE archived_at IS NULL AND level='work_order') AS "workOrders",
              (SELECT count(*)::int FROM property.job WHERE archived_at IS NULL AND level='activity') AS activities,
              (SELECT count(*)::int FROM property.job WHERE archived_at IS NULL AND status='open') AS open,
              (SELECT count(*)::int FROM property.job WHERE archived_at IS NOT NULL) AS archived,
              (SELECT count(*)::int FROM property.job WHERE archived_at IS NULL AND is_private_works) AS "privateWorks",
              (SELECT count(*)::int FROM property.contract_schedule WHERE state='approved') AS schedules,
              (SELECT count(*)::int FROM property.contract_claim WHERE state='draft') AS "draftClaims",
              (SELECT COALESCE(sum(amount),0) FROM property.gl_commitment WHERE status='open' AND job_id IS NOT NULL) AS committed`);
    const pos = await this.positions(council, {});
    const exceptions = pos.rows.filter((r: any) => r.flag === 'red' || r.flag === 'amber').slice(0, 20);
    const [spend] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit - e.credit), 0) AS "yearToDate"
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id = e.journal_id
        WHERE e.job_id IS NOT NULL AND j.status <> 'draft'
          AND j.financial_year_id = (SELECT id FROM property.financial_year WHERE is_current LIMIT 1)`);
    const unrecovered = await this.tenant.query<any>(council,
      `SELECT j.id, j.job_number AS "jobNumber", j.name,
              COALESCE((SELECT sum(e.debit - e.credit) FROM property.gl_entry e
                          JOIN property.gl_journal gj ON gj.id = e.journal_id
                         WHERE e.job_id = j.id AND gj.status <> 'draft'), 0) AS cost,
              COALESCE((SELECT sum(r.recovery_total) FROM property.job_recovery r
                         WHERE r.job_id = j.id AND r.state='invoiced'), 0) AS recovered
         FROM property.job j
        WHERE j.is_private_works AND j.archived_at IS NULL
        ORDER BY 4 DESC LIMIT 10`);
    return {
      ...counts, committed: round2(counts?.committed), yearToDate: round2(spend?.yearToDate),
      yearCode: pos.yearCode, exceptions, privateWorksOutstanding: unrecovered.filter((u) => round2(u.cost) > round2(u.recovered)),
    };
  }
}
