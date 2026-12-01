import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { round2, isUuid, isYmd, todayYmd, FY_RE, fyOf } from './dc-common';

/* =============================================================================
 * INFRASTRUCTURE PROJECTS (BTC-SPEC-DC-01: DC-07).
 *
 * A project is the thing a council builds: a road upgrade, a sports field, a
 * stormwater basin. Before this, the only record of one was a line on a plan's
 * works schedule, so a project paid for out of two plans, a planning agreement
 * and a grant was four lines on four screens and nobody could say what it cost.
 *
 * THE SPLIT IS THE POINT. A project's funding is a set of allocations by source
 * and year. When money is spent on the project the spend is split across those
 * sources in proportion to what each one has allocated, and the share drawn from
 * a contribution plan becomes an expenditure row on that plan, against the work
 * on its schedule where there is one. So "60 per cent from the plan, 20 from the
 * agreement, 20 from the grant" is not a description of the project: it is how
 * every dollar spent on it is drawn down.
 * ===========================================================================*/

const STATUSES = ['proposed', 'planned', 'design', 'construction', 'completed', 'deferred', 'cancelled'];
const SOURCES = ['s7_11', 's7_12', 'planning_agreement', 'works_in_kind', 'grant', 'general_revenue', 'loan'];
export const SOURCE_LABEL: Record<string, string> = {
  s7_11: 's7.11 plan', s7_12: 's7.12 plan', planning_agreement: 'Planning agreement', works_in_kind: 'Works in kind',
  grant: 'Grant', general_revenue: 'General revenue', loan: 'Loan',
};

@Injectable()
export class DcProjectsService {
  constructor(private readonly tenant: TenantService) {}

  private q<T = any>(council: string, sql: string, p: any[] = []) { return this.tenant.query<T>(council, sql, p); }

  async list(council: string, f: any = {}) {
    const where: string[] = []; const p: any[] = [];
    if (f.status) { p.push(f.status); where.push(`pr.status=$${p.length}`); }
    if (f.planId && isUuid(f.planId)) { p.push(f.planId); where.push(`EXISTS (SELECT 1 FROM property.infrastructure_project_funding x WHERE x.project_id=pr.id AND x.plan_id=$${p.length})`); }
    if (f.q) { p.push(`%${f.q}%`); where.push(`(pr.code ILIKE $${p.length} OR pr.name ILIKE $${p.length} OR pr.t1_project_number ILIKE $${p.length})`); }
    const rows = await this.q<any>(council,
      `SELECT pr.id, pr.code, pr.t1_project_number AS "t1ProjectNumber", pr.name, pr.asset_class AS "assetClass", pr.location, pr.status,
              pr.estimated_cost AS "estimatedCost", pr.estimate_date AS "estimateDate",
              pr.planned_start AS "plannedStart", pr.planned_completion AS "plannedCompletion",
              pr.actual_start AS "actualStart", pr.actual_completion AS "actualCompletion", u.display_name AS "responsibleOfficer",
              COALESCE((SELECT sum(amount) FROM property.infrastructure_project_funding x WHERE x.project_id=pr.id),0) AS allocated,
              COALESCE((SELECT sum(amount) FROM property.infrastructure_project_spend x WHERE x.project_id=pr.id),0) AS spent,
              (SELECT string_agg(DISTINCT x.source_type, ',') FROM property.infrastructure_project_funding x WHERE x.project_id=pr.id) AS sources,
              (pr.status NOT IN ('completed','cancelled') AND pr.planned_completion IS NOT NULL AND pr.planned_completion < current_date) AS "behindSchedule"
         FROM property.infrastructure_project pr LEFT JOIN platform.app_user u ON u.id=pr.responsible_officer_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY pr.code`, p);
    return rows.map((r) => ({
      ...r, estimatedCost: round2(r.estimatedCost), allocated: round2(r.allocated), spent: round2(r.spent),
      unfunded: round2(Math.max(0, Number(r.estimatedCost) - Number(r.allocated))),
      sources: r.sources ? String(r.sources).split(',') : [],
    }));
  }

  async get(council: string, id: string) {
    if (!isUuid(id)) throw new NotFoundException('That infrastructure project does not exist.');
    const [pr] = (await this.list(council, {})).filter((x: any) => x.id === id);
    if (!pr) throw new NotFoundException('That infrastructure project does not exist.');
    const [raw] = await this.q<any>(council, `SELECT property_id AS "propertyId", indexation_basis AS "indexationBasis", notes, responsible_officer_id AS "responsibleOfficerId" FROM property.infrastructure_project WHERE id=$1`, [id]);
    const funding = await this.q<any>(council,
      `SELECT f.id, f.source_type AS "sourceType", f.plan_id AS "planId", p.code AS "planCode", f.agreement_id AS "agreementId", a.reference AS "agreementReference",
              f.wik_id AS "wikId", f.source_reference AS "sourceReference", f.financial_year AS "financialYear", f.amount, f.notes
         FROM property.infrastructure_project_funding f
         LEFT JOIN property.contribution_plan p ON p.id=f.plan_id LEFT JOIN property.planning_agreement a ON a.id=f.agreement_id
        WHERE f.project_id=$1 ORDER BY f.financial_year, f.source_type`, [id]);
    const works = await this.q<any>(council,
      `SELECT w.id, w.work_ref AS "workRef", w.description, w.status, p.code AS "planCode", w.contribution_funded AS "contributionFunded",
              COALESCE(w.revised_year, w.programme_year) AS "currentYear"
         FROM property.contribution_work w JOIN property.contribution_plan p ON p.id=w.plan_id WHERE w.project_id=$1 ORDER BY p.code, w.work_ref`, [id]);
    const spends = await this.q<any>(council,
      `SELECT s.id, s.spent_date AS "spentDate", s.description, s.reference, s.amount,
              COALESCE((SELECT json_agg(json_build_object('sourceType', l.source_type, 'planCode', p.code, 'agreementReference', a.reference,
                         'sharePct', l.share_pct, 'amount', l.amount) ORDER BY l.amount DESC)
                 FROM property.infrastructure_project_spend_line l LEFT JOIN property.contribution_plan p ON p.id=l.plan_id
                 LEFT JOIN property.planning_agreement a ON a.id=l.agreement_id WHERE l.spend_id=s.id), '[]') AS lines
         FROM property.infrastructure_project_spend s WHERE s.project_id=$1 ORDER BY s.spent_date DESC, s.created_at DESC`, [id]);
    const bySource = await this.bySource(council, id);
    const years = [...new Set(funding.map((f: any) => f.financialYear))].sort();
    const byYear = years.map((y) => ({
      financialYear: y,
      bySource: Object.fromEntries(SOURCES.map((s) => [s, round2(funding.filter((f: any) => f.financialYear === y && f.sourceType === s).reduce((t: number, f: any) => t + Number(f.amount), 0))])),
      total: round2(funding.filter((f: any) => f.financialYear === y).reduce((t: number, f: any) => t + Number(f.amount), 0)),
    }));
    return { ...pr, ...raw, funding: funding.map((f: any) => ({ ...f, amount: round2(f.amount) })), works, spends, bySource, byYear };
  }

  /** Each funding source on the project, its share, and what has been drawn. */
  async bySource(council: string, projectId: string) {
    const rows = await this.q<any>(council,
      `SELECT f.source_type AS "sourceType", f.plan_id AS "planId", f.agreement_id AS "agreementId",
              max(p.code) AS "planCode", max(a.reference) AS "agreementReference", sum(f.amount) AS allocated
         FROM property.infrastructure_project_funding f
         LEFT JOIN property.contribution_plan p ON p.id=f.plan_id LEFT JOIN property.planning_agreement a ON a.id=f.agreement_id
        WHERE f.project_id=$1 GROUP BY f.source_type, f.plan_id, f.agreement_id ORDER BY sum(f.amount) DESC`, [projectId]);
    const total = rows.reduce((t, r) => t + Number(r.allocated), 0);
    const drawn = await this.q<any>(council,
      `SELECT l.source_type AS "sourceType", l.plan_id AS "planId", l.agreement_id AS "agreementId", sum(l.amount) AS drawn
         FROM property.infrastructure_project_spend_line l JOIN property.infrastructure_project_spend s ON s.id=l.spend_id
        WHERE s.project_id=$1 GROUP BY 1,2,3`, [projectId]);
    const key = (r: any) => `${r.sourceType}|${r.planId || ''}|${r.agreementId || ''}`;
    const dmap = new Map(drawn.map((d) => [key(d), Number(d.drawn)]));
    return rows.map((r) => ({
      ...r, label: SOURCE_LABEL[r.sourceType] + (r.planCode ? ` ${r.planCode}` : '') + (r.agreementReference ? ` ${r.agreementReference}` : ''),
      allocated: round2(r.allocated), sharePct: total ? Math.round((Number(r.allocated) / total) * 1e6) / 1e4 : 0,
      drawn: round2(dmap.get(key(r)) || 0),
    }));
  }

  async save(council: string, user: string | null, dto: any) {
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('Name the project.');
    const status = String(dto?.status || 'planned');
    if (!STATUSES.includes(status)) throw new BadRequestException('That is not a project status.');
    const cost = Number(dto?.estimatedCost || 0);
    if (!(cost >= 0)) throw new BadRequestException('The estimated cost is an amount of $0 or more.');
    const d = (k: string) => (isYmd(dto?.[k]) ? dto[k] : null);
    if (d('plannedStart') && d('plannedCompletion') && d('plannedCompletion')! < d('plannedStart')!) throw new BadRequestException('The planned completion is before the planned start.');
    if (d('actualStart') && d('actualCompletion') && d('actualCompletion')! < d('actualStart')!) throw new BadRequestException('The actual completion is before the actual start.');
    const ib = String(dto?.indexationBasis || 'cpi');
    if (!['none', 'cpi', 'ppi_roads', 'fixed_pct'].includes(ib)) throw new BadRequestException('Choose how the estimate is indexed.');
    const vals = [name, dto.t1ProjectNumber || null, dto.assetClass || null, dto.location || null, isUuid(dto.propertyId) ? dto.propertyId : null,
      round2(cost), d('estimateDate'), ib, d('plannedStart'), d('plannedCompletion'), d('actualStart'), d('actualCompletion'), status,
      isUuid(dto.responsibleOfficerId) ? dto.responsibleOfficerId : null, dto.notes || null, user];
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const r = await c.query(
          `UPDATE property.infrastructure_project SET name=$2, t1_project_number=$3, asset_class=$4, location=$5, property_id=$6, estimated_cost=$7,
                  estimate_date=$8, indexation_basis=$9, planned_start=$10, planned_completion=$11, actual_start=$12, actual_completion=$13,
                  status=$14, responsible_officer_id=$15, notes=$16, updated_by=$17 WHERE id=$1 RETURNING id`, [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('That infrastructure project does not exist.');
        return { id: dto.id };
      }
      const code = String(dto?.code || '').trim().toUpperCase() || (await c.query(`SELECT meta.next_sequence_value('INFRA_PROJECT_NUMBER') AS v`)).rows[0].v;
      if ((await c.query(`SELECT 1 FROM property.infrastructure_project WHERE code=$1`, [code])).rowCount) throw new BadRequestException(`A project coded ${code} already exists.`);
      const r = await c.query(
        `INSERT INTO property.infrastructure_project (code, name, t1_project_number, asset_class, location, property_id, estimated_cost, estimate_date,
                indexation_basis, planned_start, planned_completion, actual_start, actual_completion, status, responsible_officer_id, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17) RETURNING id`, [code, ...vals]);
      return { id: r.rows[0].id, code };
    });
  }

  async saveFunding(council: string, user: string | null, projectId: string, dto: any) {
    const src = String(dto?.sourceType || '');
    if (!SOURCES.includes(src)) throw new BadRequestException('Choose the funding source.');
    const fy = String(dto?.financialYear || '');
    if (!FY_RE.test(fy)) throw new BadRequestException("Give the financial year, written like '2027/28'.");
    const amount = Number(dto?.amount);
    if (!(amount >= 0)) throw new BadRequestException('The allocation is an amount of $0 or more.');
    return this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.infrastructure_project WHERE id=$1`, [projectId])).rowCount) throw new NotFoundException('That infrastructure project does not exist.');
      let planId: string | null = null; let agreementId: string | null = null;
      if (src === 's7_11' || src === 's7_12') {
        const [p] = (await c.query(`SELECT id, plan_type FROM property.contribution_plan WHERE id=$1`, [isUuid(dto.planId) ? dto.planId : null])).rows;
        if (!p) throw new BadRequestException('Choose the contribution plan the money comes from.');
        if ((src === 's7_11') !== (p.plan_type === 's7.11')) throw new BadRequestException(`That plan is a ${p.plan_type} plan, so the source is ${p.plan_type === 's7.11' ? 's7.11' : 's7.12'}.`);
        planId = p.id;
      }
      if (src === 'planning_agreement') {
        const [a] = (await c.query(`SELECT id FROM property.planning_agreement WHERE id=$1`, [isUuid(dto.agreementId) ? dto.agreementId : null])).rows;
        if (!a) throw new BadRequestException('Choose the planning agreement the money comes from.');
        agreementId = a.id;
      }
      const vals = [src, planId, agreementId, isUuid(dto.wikId) ? dto.wikId : null, dto.sourceReference || null, fy, round2(amount), dto.notes || null];
      if (dto?.id) {
        const r = await c.query(`UPDATE property.infrastructure_project_funding SET source_type=$3, plan_id=$4, agreement_id=$5, wik_id=$6, source_reference=$7,
                                 financial_year=$8, amount=$9, notes=$10 WHERE id=$1 AND project_id=$2 RETURNING id`, [dto.id, projectId, ...vals]);
        if (!r.rowCount) throw new NotFoundException('That allocation is not on this project.');
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.infrastructure_project_funding (project_id, source_type, plan_id, agreement_id, wik_id, source_reference,
                               financial_year, amount, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [projectId, ...vals, user]);
      return { id: r.rows[0].id };
    });
  }

  async removeFunding(council: string, user: string | null, projectId: string, fundingId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.infrastructure_project_funding WHERE id=$1 AND project_id=$2`, [fundingId, projectId]);
      if (!r.rowCount) throw new NotFoundException('That allocation is not on this project.');
      return { removed: fundingId };
    });
  }

  /** Put a work from a plan's schedule under the project. */
  async linkWork(council: string, user: string | null, projectId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.infrastructure_project WHERE id=$1`, [projectId])).rowCount) throw new NotFoundException('That infrastructure project does not exist.');
      const r = await c.query(`UPDATE property.contribution_work SET project_id=$2 WHERE id=$1 RETURNING id`, [isUuid(dto?.workId) ? dto.workId : null, dto?.unlink ? null : projectId]);
      if (!r.rowCount) throw new NotFoundException('That work is not on any plan\'s schedule.');
      return { workId: dto.workId, projectId: dto?.unlink ? null : projectId };
    });
  }

  /** Put an existing expenditure row (spent from a plan before projects existed)
   *  under the project, so the project's spend includes it. */
  async linkExpenditure(council: string, user: string | null, projectId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.infrastructure_project WHERE id=$1`, [projectId])).rowCount) throw new NotFoundException('That infrastructure project does not exist.');
      const r = await c.query(`UPDATE property.contribution_expenditure SET project_id=$2 WHERE id=$1 RETURNING id`, [isUuid(dto?.expenditureId) ? dto.expenditureId : null, projectId]);
      if (!r.rowCount) throw new NotFoundException('That expenditure does not exist.');
      return { expenditureId: dto.expenditureId, projectId };
    });
  }

  /**
   * Spend money on the project, split across its funding sources by share.
   *
   * The share of each source is what that source has allocated to the project
   * across every year, over everything allocated. The last line takes the cents
   * left by rounding, so the lines always add up to the spend. A line from a plan
   * is written as that plan's expenditure (against the linked work, where the work
   * belongs to that plan), which is what draws the plan down.
   */
  async spend(council: string, user: string | null, projectId: string, dto: any) {
    const amount = round2(dto?.amount);
    if (!(amount > 0)) throw new BadRequestException('Give the amount spent.');
    const desc = String(dto?.description || '').trim();
    if (!desc) throw new BadRequestException('Describe what was spent.');
    const date = isYmd(dto?.spentDate) ? dto.spentDate : todayYmd();
    const sources = await this.bySource(council, projectId);
    if (!sources.length) throw new BadRequestException('This project has no funding allocated, so there is nothing to draw a spend from. Allocate its funding first.');
    const total = sources.reduce((t: number, s: any) => t + Number(s.allocated), 0);
    if (!(total > 0)) throw new BadRequestException('Every allocation on this project is $0, so a spend cannot be split. Allocate its funding first.');
    return this.tenant.withUser(council, user, async (c) => {
      const [pr] = (await c.query(`SELECT code, name FROM property.infrastructure_project WHERE id=$1`, [projectId])).rows;
      if (!pr) throw new NotFoundException('That infrastructure project does not exist.');
      let workId: string | null = null; let workPlan: string | null = null;
      if (isUuid(dto?.workId)) {
        const [w] = (await c.query(`SELECT id, plan_id FROM property.contribution_work WHERE id=$1`, [dto.workId])).rows;
        if (!w) throw new NotFoundException('That work is not on any plan\'s schedule.');
        workId = w.id; workPlan = w.plan_id;
      }
      const sp = (await c.query(`INSERT INTO property.infrastructure_project_spend (project_id, spent_date, description, reference, amount, work_id, created_by)
                                VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [projectId, date, desc, dto.reference || null, amount, workId, user])).rows[0];
      const lines: any[] = [];
      let left = amount;
      sources.forEach((s: any, i: number) => {
        const share = Number(s.allocated) / total;
        const part = i === sources.length - 1 ? round2(left) : round2(amount * share);
        left = round2(left - part);
        lines.push({ ...s, share: Math.round(share * 1e6) / 1e4, amount: part });
      });
      for (const l of lines) {
        let expId: string | null = null;
        if ((l.sourceType === 's7_11' || l.sourceType === 's7_12') && l.amount > 0) {
          expId = (await c.query(
            `INSERT INTO property.contribution_expenditure (plan_id, description, amount, spent_date, reference, work_id, project_id, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [l.planId, `${pr.code} ${pr.name}: ${desc}`.slice(0, 300), l.amount, date, dto.reference || null,
             workPlan && workPlan === l.planId ? workId : null, projectId, user])).rows[0].id;
        }
        await c.query(`INSERT INTO property.infrastructure_project_spend_line (spend_id, source_type, plan_id, agreement_id, share_pct, amount, expenditure_id)
                       VALUES ($1,$2,$3,$4,$5,$6,$7)`, [sp.id, l.sourceType, l.planId || null, l.agreementId || null, l.share, l.amount, expId]);
      }
      if (!(await c.query(`SELECT actual_start FROM property.infrastructure_project WHERE id=$1`, [projectId])).rows[0]?.actual_start) {
        await c.query(`UPDATE property.infrastructure_project SET actual_start=$2 WHERE id=$1 AND actual_start IS NULL`, [projectId, date]);
      }
      return { id: sp.id, amount, lines: lines.map((l) => ({ sourceType: l.sourceType, label: l.label, sharePct: l.share, amount: l.amount })) };
    });
  }

  /** Projects for a picker. */
  pick(council: string) {
    return this.q(council, `SELECT id, code, name, t1_project_number AS "t1ProjectNumber" FROM property.infrastructure_project WHERE status <> 'cancelled' ORDER BY code`);
  }

  fy() { return fyOf(todayYmd()); }
}
