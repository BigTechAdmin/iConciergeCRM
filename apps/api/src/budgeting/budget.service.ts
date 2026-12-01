import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ApprovalsService } from '../org/approvals.service';
import { resolveAccountString } from '../finance/account-string';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * BUDGET PREPARATION AND FORECASTING (M18 WP15.01 to WP15.09, WP15.11 to
 * WP15.15, WP15.17; WP16.08; migration 0396)
 *
 * WHO SEES WHAT. An officer who may approve budgets, or edit the ledger, sees
 * and edits every line. Anybody else sees and prepares only the lines of the
 * cost centres they are responsible for, and those under them in the
 * hierarchy; a line they could not see is refused by id as well.
 * ========================================================================== */
export interface BudgetWho { id: string | null; wide: boolean }
const KINDS = ['draft', 'adopted', 'mid_year', 'revised', 'forecast'];

@Injectable()
export class BudgetService {
  constructor(private readonly tenant: TenantService, private readonly approvals: ApprovalsService) {
    /* Build 50: an approved budget variation changes the budget line it names,
       inside the decision's own transaction. */
    this.approvals.registerApplier('budget_variation', (c, h, user) => this.applyVariation(c, h.record_id, user));
  }

  years(council: string) {
    return this.tenant.query(council, `SELECT id, code, label, status, is_current AS "isCurrent" FROM property.financial_year ORDER BY start_date DESC`);
  }
  /** Staff who can be made responsible for a cost centre. */
  officers(council: string) {
    return this.tenant.query(council, `SELECT id, display_name AS "displayName", username FROM platform.app_user WHERE is_active ORDER BY display_name`);
  }

  /* ---- WP16.08: the hierarchy and who is responsible -------------------------------- */
  async hierarchy(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT cc.id, cc.code, cc.name, cc.kind, cc.level, cc.parent_id AS "parentId", cc.responsible_user_id AS "responsibleUserId", u.display_name AS "responsibleOfficer", cc.is_active AS "isActive",
              cc.legacy_code AS "legacyCode", cc.org_unit_id AS "orgUnitId", o.name AS "orgUnit",
              (SELECT p.title FROM property.position p WHERE p.id = property.unit_manager_position(cc.org_unit_id)) AS "unitManager"
         FROM property.gl_cost_centre cc LEFT JOIN platform.app_user u ON u.id=cc.responsible_user_id LEFT JOIN property.org_unit o ON o.id=cc.org_unit_id ORDER BY cc.code`);
    return rows;
  }
  async saveHierarchy(council: string, user: string | null, id: string, dto: any) {
    if (dto.level && !['directorate', 'service_area', 'cost_centre'].includes(dto.level)) throw new BadRequestException('A level is a directorate, a service area or a cost centre.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.parentId) {
        if (dto.parentId === id) throw new BadRequestException('A cost centre cannot sit under itself.');
        const loop = await c.query(`WITH RECURSIVE up AS (SELECT id, parent_id FROM property.gl_cost_centre WHERE id=$1 UNION ALL SELECT p.id, p.parent_id FROM property.gl_cost_centre p JOIN up ON p.id=up.parent_id) SELECT 1 FROM up WHERE id=$2`, [dto.parentId, id]);
        if (loop.rowCount) throw new BadRequestException('That would put the cost centre under one of its own.');
      }
      const r = await c.query(`UPDATE property.gl_cost_centre SET parent_id=CASE WHEN $2::boolean THEN $3::uuid ELSE parent_id END, level=COALESCE($4, level),
                                 responsible_user_id=CASE WHEN $5::boolean THEN $6::uuid ELSE responsible_user_id END,
                                 org_unit_id=CASE WHEN $7::boolean THEN $8::uuid ELSE org_unit_id END WHERE id=$1 RETURNING id`,
        [id, 'parentId' in dto, dto.parentId || null, dto.level || null, 'responsibleUserId' in dto, dto.responsibleUserId || null, 'orgUnitId' in dto, dto.orgUnitId || null]);
      if (!r.rowCount) throw new NotFoundException('There is no such cost centre.');
      return { id };
    });
  }
  /** The cost centres an officer answers for, with everything under them;
   *  null means every cost centre. */
  async scope(council: string, who: BudgetWho): Promise<string[] | null> {
    if (who.wide) return null;
    if (!who.id) return [];
    /* Build 50: and the cost centres of the Org Structure units they manage,
       with every unit under those, so a manager or team leader sets and
       watches the budget of their own part of the organisation. */
    const rows = await this.tenant.query<any>(council,
      `WITH RECURSIVE mypos AS (SELECT e.position_id FROM property.employee e WHERE e.app_user_id=$1 AND e.status <> 'terminated' AND e.position_id IS NOT NULL),
       units AS (SELECT o.id FROM property.org_unit o WHERE o.is_active AND property.unit_manager_position(o.id) IN (SELECT position_id FROM mypos)
                 UNION SELECT ch.id FROM property.org_unit ch JOIN units u ON ch.parent_id=u.id),
       t AS (SELECT id FROM property.gl_cost_centre WHERE responsible_user_id=$1 OR org_unit_id IN (SELECT id FROM units)
             UNION SELECT ch.id FROM property.gl_cost_centre ch JOIN t ON ch.parent_id=t.id)
       SELECT id FROM t`, [who.id]);
    return rows.map((r) => r.id);
  }
  private async assertCc(council: string, who: BudgetWho, ccId: string | null) {
    const sc = await this.scope(council, who);
    if (sc === null) return;
    if (!ccId || !sc.includes(ccId)) throw new ForbiddenException('You prepare the budget only for the cost centres you are responsible for.');
  }

  /* ---- WP15.03: phasing ---------------------------------------------------------------- */
  phasingProfiles(council: string) {
    return this.tenant.query(council, `SELECT id, code, name, weights, is_active AS "isActive" FROM property.budget_phasing_profile ORDER BY code`);
  }
  async savePhasing(council: string, user: string | null, dto: any) {
    const w = (Array.isArray(dto.weights) ? dto.weights : []).map(Number);
    if (w.length !== 12 || w.some((x: number) => !(x >= 0)) || !(w.reduce((t: number, x: number) => t + x, 0) > 0)) throw new BadRequestException('A phasing profile is twelve weights, July first, none negative and not all nothing.');
    const code = String(dto.code || '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{1,30}$/.test(code) || !String(dto.name || '').trim()) throw new BadRequestException('Give the profile a short code and a name.');
    return this.tenant.withUser(council, user, async (c) => ({ id: (await c.query(`INSERT INTO property.budget_phasing_profile (code, name, weights, is_active) VALUES ($1,$2,$3,$4)
      ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, weights=EXCLUDED.weights, is_active=EXCLUDED.is_active RETURNING id`, [code, String(dto.name).trim(), w, dto.isActive !== false])).rows[0].id }));
  }
  /** Build 50: months entered by hand, scaled to a new total (a clone with an uplift). */
  static scaleMonths(months: any[], total: number): number[] {
    const m = months.map(Number); const sum = m.reduce((t, x) => t + x, 0);
    if (!sum) return BudgetService.phase(total, null);
    const out = m.map((x) => r2((x * total) / sum));
    out[11] = r2(out[11] + (r2(total) - r2(out.reduce((t, x) => t + x, 0))));
    return out;
  }
  static calendarLabels(start?: string | null): string[] {
    const d0 = new Date(`${start || '2026-07-01'}T00:00:00Z`);
    return Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + i, 1)); return d.toLocaleString('en-AU', { month: 'short', timeZone: 'UTC' }) + ' ' + d.getUTCFullYear(); });
  }
  static phase(amount: number, weights: any[] | null): number[] {
    const w = (weights && weights.length === 12 ? weights : Array(12).fill(1)).map(Number);
    const sum = w.reduce((t, x) => t + x, 0) || 12;
    const out = w.map((x) => r2((amount * x) / sum));
    out[11] = r2(out[11] + (r2(amount) - r2(out.reduce((t, x) => t + x, 0))));   // the cents land in June
    return out;
  }

  /* ---- WP15.02, WP15.09, WP15.15: versions --------------------------------------------- */
  versions(council: string, q: any) {
    return this.tenant.query(council,
      `SELECT v.id, v.code, v.name, v.kind, v.round, v.status, v.financial_year_id AS "financialYearId", fy.code AS "financialYear", v.base_version_id AS "baseVersionId",
              v.pushed_at AS "pushedAt", v.locked_at AS "lockedAt", v.created_at AS "createdAt",
              (SELECT count(*)::int FROM property.budget_line l WHERE l.version_id=v.id) AS lines
         FROM property.budget_version v JOIN property.financial_year fy ON fy.id=v.financial_year_id
        WHERE ($1::uuid IS NULL OR v.financial_year_id=$1) ORDER BY fy.start_date DESC, v.created_at`, [q.financialYearId || null]);
  }
  /** A new version, empty or copied from another (or from a year's actuals),
   *  optionally inflated by a percentage: the budget template a council
   *  rebuilds next year's budget from. */
  async createVersion(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim(), name = String(dto.name || '').trim();
    if (!dto.financialYearId || !code || !name) throw new BadRequestException('Give the financial year, a code and a name.');
    const kind = KINDS.includes(dto.kind) ? dto.kind : 'draft';
    const round = kind === 'forecast' ? 'forecast' : 'budget';
    const inflate = Number(dto.inflatePercent || 0);
    if (!(inflate > -100 && inflate < 100)) throw new BadRequestException('The inflation to apply is a percentage.');
    return this.tenant.withUser(council, user, async (c) => {
      const id = (await c.query(`INSERT INTO property.budget_version (financial_year_id, code, name, kind, round, base_version_id, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [dto.financialYearId, code, name, kind, round, dto.copyFromVersionId || null, dto.notes || null, user]).catch((e: any) => {
          if (e?.code === '23505') throw new ConflictException(`There is already a version ${code} for that year.`); throw e; })).rows[0].id;
      const f = 1 + inflate / 100;
      let copied = 0;
      if (dto.copyFromVersionId) {
        const lines = (await c.query(`SELECT * FROM property.budget_line WHERE version_id=$1`, [dto.copyFromVersionId])).rows;
        for (const l of lines) {
          const months = Array.isArray(l.months) && l.months.length === 12 ? BudgetService.scaleMonths(l.months, r2(Number(l.amount) * f)) : null;
          const nid = (await c.query(`INSERT INTO property.budget_line (version_id, account_id, cost_centre_id, job_id, description, basis, amount, phasing_profile_id, source, created_by, updated_by, project_id, sub_project_id, months)
                                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12,$13) RETURNING id`,
            [id, l.account_id, l.cost_centre_id, l.job_id, l.description, l.basis, r2(Number(l.amount) * f), l.phasing_profile_id, l.source === 'manual' ? 'copied' : l.source, user, l.project_id, l.sub_project_id, months])).rows[0].id;
          await c.query(`INSERT INTO property.budget_line_detail (line_id, description, quantity, unit_rate, note, sort_order)
                         SELECT $2, description, quantity, round(unit_rate * $3, 2), note, sort_order FROM property.budget_line_detail WHERE line_id=$1`, [l.id, nid, f]);
          copied++;
        }
        await c.query(`INSERT INTO property.budget_salary_change (version_id, kind, position_id, title, cost_centre_id, grade, step, annual_salary, fte, allowances, from_month, note)
                       SELECT $2, kind, position_id, title, cost_centre_id, grade, step, annual_salary, fte, allowances, from_month, note FROM property.budget_salary_change WHERE version_id=$1`, [dto.copyFromVersionId, id]);
      } else if (dto.fromLedgerBudgetYearId) {
        /* Build 51: the original budget from the figures already in General Ledger,
           Budgets (one line per account, its periods as entered there). */
        const rows = (await c.query(`SELECT account_id, period_no, amount FROM property.gl_budget WHERE financial_year_id=$1 ORDER BY account_id, period_no NULLS FIRST`, [dto.fromLedgerBudgetYearId])).rows;
        const by = new Map<string, { total: number | null; months: number[] }>();
        for (const r of rows) { const e = by.get(r.account_id) || { total: null, months: Array(12).fill(0) }; if (r.period_no == null) e.total = Number(r.amount); else if (r.period_no >= 1 && r.period_no <= 12) e.months[r.period_no - 1] = Number(r.amount); by.set(r.account_id, e); }
        for (const [accountId, e] of by) {
          const msum = r2(e.months.reduce((t, x) => t + x, 0));
          const total = r2((e.total ?? msum) * f);
          if (Math.abs(total) < 0.005) continue;
          const months = msum ? BudgetService.scaleMonths(e.months, total) : null;
          await c.query(`INSERT INTO property.budget_line (version_id, account_id, description, basis, amount, source, created_by, updated_by, months) VALUES ($1,$2,'From the ledger budget','incremental',$3,'copied',$4,$4,$5)`,
            [id, accountId, total, user, months]);
          copied++;
        }
      } else if (dto.fromActualsYearId) {
        const rows = (await c.query(`SELECT e.account_id, e.cost_centre_id, e.project_id, e.sub_project_id, sum(CASE WHEN a.normal_side='credit' THEN e.credit - e.debit ELSE e.debit - e.credit END) AS amt
                                      FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
                                     WHERE j.financial_year_id=$1 AND j.status<>'draft' AND a.account_type IN ('income','expense') GROUP BY 1,2,3,4`, [dto.fromActualsYearId])).rows;
        for (const r of rows) {
          if (Math.abs(Number(r.amt)) < 0.005) continue;
          await c.query(`INSERT INTO property.budget_line (version_id, account_id, cost_centre_id, description, basis, amount, source, created_by, updated_by, project_id, sub_project_id) VALUES ($1,$2,$3,'From the actuals','incremental',$4,'copied',$5,$5,$6,$7)`,
            [id, r.account_id, r.cost_centre_id, r2(Number(r.amt) * f), user, r.project_id, r.sub_project_id]);
          copied++;
        }
      }
      return { id, copied };
    });
  }
  private async version(c: any, id: string) {
    const v = (await c.query(`SELECT v.*, fy.start_date FROM property.budget_version v JOIN property.financial_year fy ON fy.id=v.financial_year_id WHERE v.id=$1`, [id])).rows[0];
    if (!v) throw new NotFoundException('There is no such budget version.');
    return v;
  }
  private async assertOpen(c: any, id: string) {
    const v = await this.version(c, id);
    if (v.status === 'locked') throw new ConflictException(`${v.name} is locked by Finance. It must be unlocked before it changes.`);
    return v;
  }
  async setLock(council: string, user: string | null, id: string, lock: boolean) {
    return this.tenant.withUser(council, user, async (c) => {
      await this.version(c, id);
      await c.query(`UPDATE property.budget_version SET status=$2, locked_at=CASE WHEN $3 THEN now() ELSE NULL END, locked_by=CASE WHEN $3 THEN $4::uuid ELSE NULL END WHERE id=$1`, [id, lock ? 'locked' : 'open', lock, user]);
      return { id, status: lock ? 'locked' : 'open' };
    });
  }

  /* ---- WP15.01: lines and their workings --------------------------------------------- */
  async getVersion(council: string, who: BudgetWho, id: string, q: any = {}) {
    const [v] = await this.tenant.query<any>(council,
      `SELECT v.id, v.code, v.name, v.kind, v.round, v.status, v.financial_year_id AS "financialYearId", fy.code AS "financialYear", v.pushed_at AS "pushedAt", v.locked_at AS "lockedAt", v.notes
         FROM property.budget_version v JOIN property.financial_year fy ON fy.id=v.financial_year_id WHERE v.id=$1`, [id]);
    if (!v) throw new NotFoundException('There is no such budget version.');
    const sc = await this.scope(council, who);
    const lines = await this.tenant.query<any>(council,
      `SELECT l.id, l.account_id AS "accountId", a.code AS "accountCode", a.name AS "accountName", a.account_type AS "accountType", l.cost_centre_id AS "costCentreId", cc.code AS "costCentre",
              l.job_id AS "jobId", j.job_number AS "jobNumber", l.description, l.basis, l.amount, l.source, l.phasing_profile_id AS "phasingProfileId", p.code AS phasing, p.weights,
              l.project_id AS "projectId", pr.code AS "projectCode", pr.name AS "projectName", l.sub_project_id AS "subProjectId", sp.code AS "subProjectCode", sp.name AS "subProjectName",
              l.months AS "fixedMonths", property.gl_account_string(l.cost_centre_id, l.account_id, l.project_id, l.sub_project_id) AS "accountString",
              (SELECT count(*)::int FROM property.budget_line_detail d WHERE d.line_id=l.id) AS details
         FROM property.budget_line l JOIN property.gl_account a ON a.id=l.account_id LEFT JOIN property.gl_cost_centre cc ON cc.id=l.cost_centre_id
         LEFT JOIN property.job j ON j.id=l.job_id LEFT JOIN property.budget_phasing_profile p ON p.id=l.phasing_profile_id
         LEFT JOIN property.gl_project pr ON pr.id=l.project_id LEFT JOIN property.gl_sub_project sp ON sp.id=l.sub_project_id
        WHERE l.version_id=$1 AND ($2::uuid[] IS NULL OR l.cost_centre_id = ANY($2::uuid[])) AND ($3::uuid IS NULL OR l.cost_centre_id=$3)
        ORDER BY a.account_type DESC, a.code, cc.code, pr.code NULLS FIRST, sp.code NULLS FIRST`, [id, sc, q.costCentreId || null]);
    const out = lines.map((l) => { const amt = r2(l.amount); const { weights, fixedMonths, ...rest } = l;
      const months = Array.isArray(fixedMonths) && fixedMonths.length === 12 ? fixedMonths.map((x: any) => r2(x)) : BudgetService.phase(amt, weights);
      return { ...rest, amount: amt, monthsEntered: !!(fixedMonths && fixedMonths.length === 12), months }; });
    const income = r2(out.filter((l) => l.accountType === 'income').reduce((t, l) => t + l.amount, 0));
    const expense = r2(out.filter((l) => l.accountType === 'expense').reduce((t, l) => t + l.amount, 0));
    const submissions = await this.tenant.query<any>(council,
      `SELECT s.cost_centre_id AS "costCentreId", cc.code AS "costCentre", s.status, s.submitted_at AS "submittedAt", s.decided_at AS "decidedAt", s.comment
         FROM property.budget_submission s JOIN property.gl_cost_centre cc ON cc.id=s.cost_centre_id WHERE s.version_id=$1 AND ($2::uuid[] IS NULL OR s.cost_centre_id = ANY($2::uuid[])) ORDER BY cc.code`, [id, sc]);
    /* Build 51: the twelve columns are the year's General Ledger periods. */
    const pl = await this.tenant.query<any>(council, `SELECT name FROM property.gl_period WHERE financial_year_id=$1 ORDER BY period_no LIMIT 12`, [v.financialYearId]);
    const periodLabels = pl.length === 12 ? pl.map((p) => p.name) : BudgetService.calendarLabels(await this.tenant.query<any>(council, `SELECT start_date::text AS s FROM property.financial_year WHERE id=$1`, [v.financialYearId]).then((x) => x[0]?.s));
    return { ...v, periodLabels, scope: sc === null ? 'all' : 'mine', lines: out, totals: { income, expense, operatingResult: r2(income - expense), capital: r2(out.filter((l) => l.accountType === 'asset').reduce((t, l) => t + l.amount, 0)) }, submissions };
  }
  async lineDetail(council: string, who: BudgetWho, lineId: string) {
    const [l] = await this.tenant.query<any>(council, `SELECT id, cost_centre_id FROM property.budget_line WHERE id=$1`, [lineId]);
    if (!l) throw new NotFoundException('There is no such budget line.');
    await this.assertCc(council, who, l.cost_centre_id);
    return this.tenant.query(council, `SELECT id, description, quantity, unit_rate AS "unitRate", amount, note FROM property.budget_line_detail WHERE line_id=$1 ORDER BY sort_order, description`, [lineId]);
  }
  /** Adds or changes a line. A zero-based line is the sum of its workings;
   *  the workings sent replace the ones kept. */
  async saveLine(council: string, who: BudgetWho, versionId: string, dto: any) {
    /* Build 50: the line may be given as the four-part account number. */
    if (dto.accountString) {
      const r = await this.tenant.withUser(council, who.id, async (c) => { try { return await resolveAccountString(c, dto.accountString); } catch (e: any) { throw new BadRequestException(e.message); } });
      dto = { ...dto, accountId: r.accountId, costCentreId: r.costCentreId, projectId: r.projectId, subProjectId: r.subProjectId };
    }
    if (!dto.accountId) throw new BadRequestException('Choose the account.');
    let months: number[] | null = null;
    if (Array.isArray(dto.months) && dto.months.some((m: any) => m !== '' && m != null)) {
      if (dto.months.length !== 12) throw new BadRequestException('A spread across the year is twelve amounts, one for each period, period 1 first.');
      const ms: number[] = dto.months.map((m: any) => r2(m));
      months = ms;
      if (ms.some((m) => !Number.isFinite(m))) throw new BadRequestException('Each month is an amount.');
    }
    const basis = dto.basis === 'zero_based' ? 'zero_based' : 'incremental';
    const details: any[] = Array.isArray(dto.details) ? dto.details : [];
    for (const d of details) {
      if (!String(d.description || '').trim()) throw new BadRequestException('Each line of workings says what it is.');
      if (!Number.isFinite(Number(d.quantity ?? 1)) || !Number.isFinite(Number(d.unitRate ?? 0))) throw new BadRequestException('Quantity and rate are numbers.');
    }
    if (basis === 'zero_based' && !details.length) throw new BadRequestException('A zero-based line is built from its workings: give at least one.');
    let amount = basis === 'zero_based' ? r2(details.reduce((t, d) => t + r2(Number(d.quantity ?? 1) * Number(d.unitRate ?? 0)), 0)) : Number(dto.amount);
    /* Months entered by hand are the line: the annual total is their sum. A
       zero-based line keeps its workings' total and the months are spread to it. */
    if (months) { if (basis === 'zero_based') months = BudgetService.scaleMonths(months, amount); else amount = r2(months.reduce((t, m) => t + m, 0)); }
    if (!Number.isFinite(amount)) throw new BadRequestException('Give the amount.');
    await this.assertCc(council, who, dto.costCentreId || null);
    return this.tenant.withUser(council, who.id, async (c) => {
      await this.assertOpen(c, versionId);
      if (!who.wide && dto.costCentreId) {
        const s = (await c.query(`SELECT status FROM property.budget_submission WHERE version_id=$1 AND cost_centre_id=$2`, [versionId, dto.costCentreId])).rows[0];
        if (s && ['submitted', 'approved'].includes(s.status)) throw new ConflictException(`These lines are ${s.status}; they change only once Finance returns them.`);
      }
      let id = dto.id;
      if (id) {
        const old = (await c.query(`SELECT cost_centre_id FROM property.budget_line WHERE id=$1 AND version_id=$2`, [id, versionId])).rows[0];
        if (!old) throw new NotFoundException('There is no such line in this version.');
        await this.assertCc(council, who, old.cost_centre_id);
        await c.query(`UPDATE property.budget_line SET account_id=$2, cost_centre_id=$3, job_id=$4, description=$5, basis=$6, amount=$7, phasing_profile_id=$8, updated_by=$9, updated_at=now(),
                         project_id=$10, sub_project_id=$11, months=$12 WHERE id=$1`,
          [id, dto.accountId, dto.costCentreId || null, dto.jobId || null, dto.description || null, basis, amount, dto.phasingProfileId || null, who.id, dto.projectId || null, dto.subProjectId || null, months]);
      } else {
        id = (await c.query(`INSERT INTO property.budget_line (version_id, account_id, cost_centre_id, job_id, description, basis, amount, phasing_profile_id, created_by, updated_by, project_id, sub_project_id, months) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12) RETURNING id`,
          [versionId, dto.accountId, dto.costCentreId || null, dto.jobId || null, dto.description || null, basis, amount, dto.phasingProfileId || null, who.id, dto.projectId || null, dto.subProjectId || null, months])).rows[0].id;
      }
      if (details.length || basis === 'incremental' && Array.isArray(dto.details)) {
        await c.query(`DELETE FROM property.budget_line_detail WHERE line_id=$1`, [id]);
        let i = 0;
        for (const d of details) await c.query(`INSERT INTO property.budget_line_detail (line_id, description, quantity, unit_rate, note, sort_order) VALUES ($1,$2,$3,$4,$5,$6)`,
          [id, String(d.description).trim(), Number(d.quantity ?? 1), r2(d.unitRate ?? 0), d.note || null, i++]);
      }
      return { id, amount };
    });
  }
  async removeLine(council: string, who: BudgetWho, lineId: string) {
    const [l] = await this.tenant.query<any>(council, `SELECT version_id, cost_centre_id FROM property.budget_line WHERE id=$1`, [lineId]);
    if (!l) throw new NotFoundException('There is no such budget line.');
    await this.assertCc(council, who, l.cost_centre_id);
    return this.tenant.withUser(council, who.id, async (c) => { await this.assertOpen(c, l.version_id); await c.query(`DELETE FROM property.budget_line WHERE id=$1`, [lineId]); return { removed: true }; });
  }

  /** WP15.01: what the operating result does if income falls or costs rise by
   *  the percentages given, account type by account type. */
  async sensitivity(council: string, who: BudgetWho, id: string, q: any) {
    const v = await this.getVersion(council, who, id);
    const steps = String(q.steps || '-10,-5,0,5,10').split(',').map(Number).filter((n) => Number.isFinite(n) && Math.abs(n) <= 100).slice(0, 9);
    const inc = v.totals.income, exp = v.totals.expense;
    return {
      base: v.totals,
      incomeChange: steps.map((s) => ({ percent: s, income: r2(inc * (1 + s / 100)), operatingResult: r2(inc * (1 + s / 100) - exp) })),
      expenseChange: steps.map((s) => ({ percent: s, expense: r2(exp * (1 + s / 100)), operatingResult: r2(inc - exp * (1 + s / 100)) })),
      grid: steps.map((si) => ({ incomePercent: si, results: steps.map((se) => ({ expensePercent: se, operatingResult: r2(inc * (1 + si / 100) - exp * (1 + se / 100)) })) })),
    };
  }

  /* ---- WP15.08: preparing, submitting and approving -------------------------------- */
  async submit(council: string, who: BudgetWho, versionId: string, ccId: string) {
    await this.assertCc(council, who, ccId);
    return this.tenant.withUser(council, who.id, async (c) => {
      await this.assertOpen(c, versionId);
      const s = (await c.query(`SELECT status FROM property.budget_submission WHERE version_id=$1 AND cost_centre_id=$2`, [versionId, ccId])).rows[0];
      if (s && ['submitted', 'approved'].includes(s.status)) throw new ConflictException(`These lines are already ${s.status}.`);
      if (!(await c.query(`SELECT 1 FROM property.budget_line WHERE version_id=$1 AND cost_centre_id=$2`, [versionId, ccId])).rowCount) throw new BadRequestException('There are no lines for this cost centre to submit.');
      await c.query(`INSERT INTO property.budget_submission (version_id, cost_centre_id, status, submitted_by, submitted_at) VALUES ($1,$2,'submitted',$3,now())
                     ON CONFLICT (version_id, cost_centre_id) DO UPDATE SET status='submitted', submitted_by=$3, submitted_at=now(), decided_by=NULL, decided_at=NULL`, [versionId, ccId, who.id]);
      return { status: 'submitted' };
    });
  }
  async decide(council: string, user: string | null, versionId: string, ccId: string, dto: any) {
    const decision = dto.decision === 'approve' ? 'approved' : dto.decision === 'return' ? 'returned' : null;
    if (!decision) throw new BadRequestException('Approve or return the submission.');
    if (decision === 'returned' && !String(dto.comment || '').trim()) throw new BadRequestException('Say why it is being returned.');
    return this.tenant.withUser(council, user, async (c) => {
      const s = (await c.query(`SELECT status FROM property.budget_submission WHERE version_id=$1 AND cost_centre_id=$2`, [versionId, ccId])).rows[0];
      if (!s || s.status !== 'submitted') throw new ConflictException('There is no submission waiting for a decision.');
      await c.query(`UPDATE property.budget_submission SET status=$3, decided_by=$4, decided_at=now(), comment=$5 WHERE version_id=$1 AND cost_centre_id=$2`, [versionId, ccId, decision, user, dto.comment || null]);
      return { status: decision };
    });
  }

  /* ---- WP15.11: into the ledger and job costing ------------------------------------ */
  /** Writes a version into the ledger budget, phased by month, and into job
   *  budgets. The adopted budget sets the original figure; a revision or a
   *  mid-year review changes the current figure and keeps the original. */
  async push(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const v = await this.version(c, id);
      if (v.round !== 'budget') throw new BadRequestException('A forecast is compared with the budget; it is not written into the ledger budget.');
      const lines = (await c.query(`SELECT l.account_id, l.job_id, l.amount, l.months, p.weights FROM property.budget_line l LEFT JOIN property.budget_phasing_profile p ON p.id=l.phasing_profile_id WHERE l.version_id=$1`, [id])).rows;
      const acc = new Map<string, { total: number; months: number[] }>();
      const jobs = new Map<string, number>();
      for (const l of lines) {
        const a = acc.get(l.account_id) || { total: 0, months: Array(12).fill(0) };
        const m = Array.isArray(l.months) && l.months.length === 12 ? l.months.map((x: any) => r2(x)) : BudgetService.phase(Number(l.amount), l.weights);
        a.total = r2(a.total + Number(l.amount)); a.months = a.months.map((x, i) => r2(x + m[i]));
        acc.set(l.account_id, a);
        if (l.job_id) jobs.set(l.job_id, r2((jobs.get(l.job_id) || 0) + Number(l.amount)));
      }
      const original = v.kind === 'adopted';
      for (const [accountId, a] of acc) {
        const rows: Array<[number | null, number]> = [[null, a.total], ...a.months.map((x, i) => [i + 1, x] as [number, number])];
        for (const [p, amt] of rows) {
          await c.query(`INSERT INTO property.gl_budget (account_id, financial_year_id, period_no, amount, original_amount) VALUES ($1,$2,$3::int,$4::numeric,CASE WHEN $5::boolean THEN $4::numeric ELSE NULL END)
                         ON CONFLICT (account_id, financial_year_id, period_no) DO UPDATE SET amount=EXCLUDED.amount,
                           original_amount=CASE WHEN $5::boolean THEN EXCLUDED.amount ELSE COALESCE(property.gl_budget.original_amount, property.gl_budget.amount) END, updated_at=now()`,
            [accountId, v.financial_year_id, p, amt, original]);
        }
      }
      for (const [jobId, amt] of jobs) {
        await c.query(`INSERT INTO property.job_budget (job_id, financial_year_id, amount, original_amount, notes, created_by) VALUES ($1,$2,$3::numeric,CASE WHEN $4::boolean THEN $3::numeric ELSE NULL END,$5,$6)
                       ON CONFLICT (job_id, financial_year_id) DO UPDATE SET amount=EXCLUDED.amount, original_amount=CASE WHEN $4::boolean THEN EXCLUDED.amount ELSE COALESCE(property.job_budget.original_amount, property.job_budget.amount) END, notes=EXCLUDED.notes, updated_at=now()`,
          [jobId, v.financial_year_id, amt, original, `From budget version ${v.code}`, user]);
      }
      await c.query(`UPDATE property.budget_version SET pushed_at=now(), pushed_by=$2 WHERE id=$1`, [id, user]);
      return { accounts: acc.size, jobs: jobs.size, kind: v.kind };
    });
  }

  /* ---- WP15.05: overheads and plant allocated in the budget ------------------------ */
  /** Applies the council's allocation groups (overheads, public works
   *  overhead, plant) to the budget figures, replacing any earlier allocation
   *  lines in the version. */
  async allocate(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const v = await this.assertOpen(c, id);
      if (!dto.preview) await c.query(`DELETE FROM property.budget_line WHERE version_id=$1 AND source='allocation'`, [id]);
      const groups = (await c.query(`SELECT * FROM property.allocation_group WHERE is_active ORDER BY sequence, code`)).rows;
      const sums = async () => new Map<string, number>((await c.query(`SELECT account_id, sum(amount) AS s FROM property.budget_line WHERE version_id=$1 AND source<>'allocation' GROUP BY 1`, [id])).rows.map((r: any) => [r.account_id, Number(r.s)]));
      const base = await sums();
      const out: any[] = [];
      const pending: any[] = [];
      for (const g of groups) {
        const sources = (await c.query(`SELECT account_id FROM property.allocation_group_source WHERE group_id=$1`, [g.id])).rows.map((r: any) => r.account_id);
        const pool = r2(sources.reduce((t: number, a: string) => t + (base.get(a) || 0), 0) * Number(g.allocation_percent) / 100);
        if (!pool) { out.push({ group: g.code, name: g.name, pool: 0, targets: [] }); continue; }
        let shares: Array<{ account_id: string; share: number }>;
        if (g.basis === 'driver' && g.cost_driver_id) {
          const q = (await c.query(`SELECT t.account_id, COALESCE(dv.quantity,0) AS q FROM property.allocation_group_target t
                                     LEFT JOIN property.cost_driver_value dv ON dv.cost_driver_id=$2 AND dv.account_id=t.account_id AND (dv.financial_year_id=$3 OR dv.financial_year_id IS NULL)
                                    WHERE t.group_id=$1`, [g.id, g.cost_driver_id, v.financial_year_id])).rows;
          const tq = q.reduce((t: number, r: any) => t + Number(r.q), 0);
          shares = q.map((r: any) => ({ account_id: r.account_id, share: tq ? Number(r.q) / tq : 0 }));
        } else {
          shares = (await c.query(`SELECT account_id, percent FROM property.allocation_group_target WHERE group_id=$1`, [g.id])).rows.map((r: any) => ({ account_id: r.account_id, share: Number(r.percent) / 100 }));
        }
        const targets = shares.map((s) => ({ accountId: s.account_id, amount: r2(pool * s.share) }));
        const allocated = r2(targets.reduce((t, x) => t + x.amount, 0));
        for (const t of targets) if (t.amount) pending.push([t.accountId, t.amount, `Allocation ${g.code}`]);
        if (g.recovery_account_id) pending.push([g.recovery_account_id, -allocated, `Allocation ${g.code} recovered`]);
        else {
          const srcTotal = sources.reduce((t: number, a: string) => t + (base.get(a) || 0), 0);
          for (const a of sources) { const part = srcTotal ? r2(allocated * (base.get(a) || 0) / srcTotal) : 0; if (part) pending.push([a, -part, `Allocation ${g.code} recovered`]); }
        }
        out.push({ group: g.code, name: g.name, pool, allocated, targets });
      }
      if (!dto.preview) for (const [acc, amt, desc] of pending) await c.query(`INSERT INTO property.budget_line (version_id, account_id, description, basis, amount, source, created_by, updated_by) VALUES ($1,$2,$3,'incremental',$4,'allocation',$5,$5)`, [id, acc, desc, amt, user]);
      return { preview: !!dto.preview, groups: out, lines: pending.length };
    });
  }

  /* ---- WP15.06 and WP15.12: salary modelling --------------------------------------- */
  salarySettings(council: string) {
    return this.tenant.query(council, `SELECT hours_per_week AS "hoursPerWeek", super_percent AS "superPercent", leave_loading_percent AS "leaveLoadingPercent", workers_comp_percent AS "workersCompPercent",
      payroll_tax_percent AS "payrollTaxPercent", wage_increase_percent AS "wageIncreasePercent", increase_month AS "increaseMonth", salary_account_id AS "salaryAccountId", oncost_account_id AS "oncostAccountId"
      FROM property.budget_salary_settings WHERE id=1`).then((r) => r[0]);
  }
  async saveSalarySettings(council: string, user: string | null, dto: any) {
    const n = (k: string) => (dto[k] == null || dto[k] === '' ? null : Number(dto[k]));
    for (const k of ['hoursPerWeek', 'superPercent', 'leaveLoadingPercent', 'workersCompPercent', 'payrollTaxPercent', 'wageIncreasePercent']) { const x = n(k); if (x != null && !(x >= 0 && x <= 200)) throw new BadRequestException('The rates are percentages, and the hours a number.'); }
    const im = n('increaseMonth'); if (im != null && !(im >= 1 && im <= 12)) throw new BadRequestException('The month of the increase is 1 (July) to 12 (June).');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.budget_salary_settings SET hours_per_week=COALESCE($1,hours_per_week), super_percent=COALESCE($2,super_percent), leave_loading_percent=COALESCE($3,leave_loading_percent),
      workers_comp_percent=COALESCE($4,workers_comp_percent), payroll_tax_percent=COALESCE($5,payroll_tax_percent), wage_increase_percent=COALESCE($6,wage_increase_percent), increase_month=COALESCE($7,increase_month),
      salary_account_id=COALESCE($8,salary_account_id), oncost_account_id=COALESCE($9,oncost_account_id), updated_at=now() WHERE id=1`,
      [n('hoursPerWeek'), n('superPercent'), n('leaveLoadingPercent'), n('workersCompPercent'), n('payrollTaxPercent'), n('wageIncreasePercent'), im, dto.salaryAccountId || null, dto.oncostAccountId || null]));
    return this.salarySettings(council);
  }
  async saveSalaryChange(council: string, user: string | null, versionId: string, dto: any) {
    if (!['add', 'remove', 'change'].includes(dto.kind)) throw new BadRequestException('A structure change adds a position, removes one, or changes one.');
    if (dto.kind !== 'add' && !dto.positionId) throw new BadRequestException('Choose the position.');
    if (dto.kind === 'add' && !String(dto.title || '').trim()) throw new BadRequestException('Give the new position a title.');
    const m = Number(dto.fromMonth || 1); if (!(m >= 1 && m <= 12)) throw new BadRequestException('The month it starts is 1 (July) to 12 (June).');
    return this.tenant.withUser(council, user, async (c) => {
      await this.assertOpen(c, versionId);
      return { id: (await c.query(`INSERT INTO property.budget_salary_change (version_id, kind, position_id, title, cost_centre_id, grade, step, annual_salary, fte, allowances, from_month, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [versionId, dto.kind, dto.positionId || null, dto.title || null, dto.costCentreId || null, dto.grade || null, dto.step == null || dto.step === '' ? null : Number(dto.step),
         dto.annualSalary == null || dto.annualSalary === '' ? null : r2(dto.annualSalary), Number(dto.fte ?? 1), r2(dto.allowances || 0), m, dto.note || null])).rows[0].id };
    });
  }
  async removeSalaryChange(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT version_id FROM property.budget_salary_change WHERE id=$1`, [id])).rows[0];
      if (!r) throw new NotFoundException('There is no such change.');
      await this.assertOpen(c, r.version_id);
      await c.query(`DELETE FROM property.budget_salary_change WHERE id=$1`, [id]);
      return { removed: true };
    });
  }
  /** The year's salary cost, position by position and month by month, from
   *  the establishment and the people in it: the salary (or the award rate for
   *  the grade and step), the step increment on each person's anniversary, the
   *  general increase from its month, allowances, and the on-costs; with the
   *  structure changes in the version applied. `apply` writes the result into
   *  the version as salary and on-cost lines by cost centre. */
  async salaryModel(council: string, user: string | null, versionId: string, dto: any = {}) {
    const s = await this.salarySettings(council);
    const [v] = await this.tenant.query<any>(council, `SELECT v.*, fy.start_date FROM property.budget_version v JOIN property.financial_year fy ON fy.id=v.financial_year_id WHERE v.id=$1`, [versionId]);
    if (!v) throw new NotFoundException('There is no such budget version.');
    const rates = await this.tenant.query<any>(council, `SELECT award, grade, step, hourly_rate FROM property.pay_rate`);
    const rate = (award: string, grade: string | null, step: number | null) => rates.find((r) => r.award === award && r.grade === grade && Number(r.step) === Number(step));
    const yearly = (h: number) => h * Number(s.hoursPerWeek) * 52.1786;
    const ccs = await this.tenant.query<any>(council, `SELECT id, code FROM property.gl_cost_centre`);
    const ccByCode = new Map(ccs.map((x) => [String(x.code).toLowerCase(), x.id]));
    const positions = await this.tenant.query<any>(council,
      `SELECT p.id, p.position_number, p.title, p.award, p.grade, p.step, p.fte, p.cost_centre,
              (SELECT json_agg(json_build_object('id', e.id, 'pay_basis', e.pay_basis, 'annual_salary', e.annual_salary, 'start_date', e.start_date)) FROM property.employee e WHERE e.position_id=p.id AND COALESCE(e.status,'active')='active') AS people
         FROM property.position p WHERE p.is_active ORDER BY p.position_number NULLS LAST, p.title`);
    const changes = await this.tenant.query<any>(council, `SELECT * FROM property.budget_salary_change WHERE version_id=$1 ORDER BY from_month`, [versionId]);
    const fyStartMonth = new Date(String(v.start_date instanceof Date ? v.start_date.toISOString() : v.start_date).slice(0, 10) + 'T00:00:00Z').getUTCMonth();   // 6 = July
    const inc = Number(s.wageIncreasePercent) / 100, incMonth = Number(s.increaseMonth);
    const oncostRate = (Number(s.superPercent) + Number(s.leaveLoadingPercent) + Number(s.workersCompPercent) + Number(s.payrollTaxPercent)) / 100;
    const rows: any[] = [];
    const model = (p: any, kind: string, base: { award: string; grade: string | null; step: number | null; salary: number | null; fte: number; allowances: number; ccId: string | null; title: string; anniversary: number | null }, from = 1, to = 12, changeFrom?: { m: number; b: any }) => {
      const months: number[] = [];
      for (let m = 1; m <= 12; m++) {
        if (m < from || m > to) { months.push(0); continue; }
        const b = changeFrom && m >= changeFrom.m ? { ...base, ...changeFrom.b } : base;
        let annual = b.salary;
        let step = b.step;
        if (annual == null) {
          if (b.anniversary != null && step != null && m >= b.anniversary && rate(b.award, b.grade, step + 1)) step = step + 1;
          const r = rate(b.award, b.grade, step);
          annual = r ? yearly(Number(r.hourly_rate)) : 0;
        }
        if (m >= incMonth) annual = annual * (1 + inc);
        months.push(r2(((annual * Number(b.fte)) + Number(b.allowances || 0)) / 12));
      }
      const salary = r2(months.reduce((t, x) => t + x, 0));
      const oncost = r2(salary * oncostRate);
      rows.push({ positionId: p?.id || null, position: p?.position_number || null, title: base.title, kind, costCentreId: base.ccId, months, salary, oncost, total: r2(salary + oncost) });
    };
    for (const p of positions) {
      const ch = changes.filter((x) => x.position_id === p.id);
      const removed = ch.find((x) => x.kind === 'remove');
      const changed = ch.find((x) => x.kind === 'change');
      const ccId = ccByCode.get(String(p.cost_centre || '').toLowerCase()) || null;
      const people = (p.people || []) as any[];
      const person = people[0];
      let anniversary: number | null = null;
      if (person?.start_date) { const mo = new Date(person.start_date + 'T00:00:00Z').getUTCMonth(); anniversary = ((mo - fyStartMonth + 12) % 12) + 1; if (anniversary === 1) anniversary = null; }
      const salary = person && person.pay_basis === 'salary' && person.annual_salary ? Number(person.annual_salary) : null;
      const base = { award: p.award, grade: p.grade, step: p.step == null ? null : Number(p.step), salary, fte: Number(p.fte || 1), allowances: 0, ccId, title: p.title, anniversary };
      const change = changed ? { m: changed.from_month, b: { ...(changed.grade ? { grade: changed.grade } : {}), ...(changed.step != null ? { step: Number(changed.step), salary: null } : {}), ...(changed.annual_salary != null ? { salary: Number(changed.annual_salary) } : {}), fte: Number(changed.fte), allowances: Number(changed.allowances), ...(changed.cost_centre_id ? { ccId: changed.cost_centre_id } : {}) } } : undefined;
      model(p, person ? 'filled' : 'vacant', base, 1, removed ? removed.from_month - 1 : 12, change);
    }
    for (const a of changes.filter((x) => x.kind === 'add')) {
      model(null, 'new', { award: 'Local Government (State) Award', grade: a.grade, step: a.step == null ? null : Number(a.step), salary: a.annual_salary == null ? null : Number(a.annual_salary), fte: Number(a.fte), allowances: Number(a.allowances), ccId: a.cost_centre_id, title: a.title, anniversary: null }, a.from_month, 12);
    }
    const totals = { salary: r2(rows.reduce((t, r) => t + r.salary, 0)), oncost: r2(rows.reduce((t, r) => t + r.oncost, 0)), total: r2(rows.reduce((t, r) => t + r.total, 0)), positions: rows.length };
    if (!dto.apply) return { settings: s, rows, totals };
    if (!s.salaryAccountId || !s.oncostAccountId) throw new BadRequestException('Set the salary and on-cost accounts first.');
    await this.tenant.withUser(council, user, async (c) => {
      await this.assertOpen(c, versionId);
      await c.query(`DELETE FROM property.budget_line WHERE version_id=$1 AND source='salary_model'`, [versionId]);
      const byCc = new Map<string, { salary: number; oncost: number }>();
      for (const r of rows) { const k = r.costCentreId || ''; const x = byCc.get(k) || { salary: 0, oncost: 0 }; x.salary = r2(x.salary + r.salary); x.oncost = r2(x.oncost + r.oncost); byCc.set(k, x); }
      for (const [cc, x] of byCc) {
        await c.query(`INSERT INTO property.budget_line (version_id, account_id, cost_centre_id, description, basis, amount, source, created_by, updated_by) VALUES ($1,$2,$3,'Salaries (salary model)','zero_based',$4,'salary_model',$5,$5)`, [versionId, s.salaryAccountId, cc || null, x.salary, user]);
        await c.query(`INSERT INTO property.budget_line (version_id, account_id, cost_centre_id, description, basis, amount, source, created_by, updated_by) VALUES ($1,$2,$3,'On-costs: super, leave loading, workers compensation, payroll tax (salary model)','zero_based',$4,'salary_model',$5,$5)`, [versionId, s.oncostAccountId, cc || null, x.oncost, user]);
      }
    });
    return { settings: s, rows, totals, applied: true };
  }

  /* ---- WP15.07, WP15.13, WP15.14: the officer's view and the drill-down ------------- */
  /** Budget, actual, committed, forecast and what is left, by cost centre and
   *  account, for the cost centres the officer answers for. */
  async myBudget(council: string, who: BudgetWho, q: any) {
    const [fy] = q.financialYearId ? await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE id=$1`, [q.financialYearId]) : await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    if (!fy) throw new BadRequestException('There is no current financial year.');
    const sc = await this.scope(council, who);
    const pick = async (round: string) => (await this.tenant.query<any>(council,
      `SELECT id, name FROM property.budget_version WHERE financial_year_id=$1 AND round=$2 ORDER BY CASE kind WHEN 'revised' THEN 1 WHEN 'mid_year' THEN 2 WHEN 'adopted' THEN 3 ELSE 4 END, created_at DESC LIMIT 1`, [fy.id, round]))[0];
    const budgetV = q.versionId ? { id: q.versionId } : await pick('budget');
    const fcV = await this.tenant.query<any>(council, `SELECT id, name FROM property.budget_version WHERE financial_year_id=$1 AND round='forecast' ORDER BY created_at DESC LIMIT 1`, [fy.id]).then((r) => r[0]);
    const rows = await this.tenant.query<any>(council,
      `WITH RECURSIVE keys AS (
         SELECT account_id, cost_centre_id FROM property.budget_line WHERE version_id IN ($2::uuid, $3::uuid)
         UNION SELECT e.account_id, e.cost_centre_id FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id WHERE j.financial_year_id=$1 AND j.status<>'draft' AND e.cost_centre_id IS NOT NULL
         UNION SELECT cm.account_id, cm.cc FROM commits cm),
       commits AS (
         /* WP16.08: an open commitment sits in the cost centre of the order line
            it was raised for, or of the job it was raised against. */
         SELECT c.account_id, COALESCE(pl.cost_centre_id, jb.cost_centre_id) AS cc, c.amount
           FROM property.gl_commitment c LEFT JOIN property.purchase_order_line pl ON pl.id=c.purchase_order_line_id LEFT JOIN property.job jb ON jb.id=c.job_id
          WHERE c.status='open' AND (c.financial_year_id=$1 OR c.financial_year_id IS NULL))
       SELECT k.account_id AS "accountId", a.code AS "accountCode", a.name AS "accountName", a.account_type AS "accountType", k.cost_centre_id AS "costCentreId", cc.code AS "costCentre", cc.name AS "costCentreName",
              COALESCE((SELECT sum(amount) FROM property.budget_line l WHERE l.version_id=$2 AND l.account_id=k.account_id AND l.cost_centre_id IS NOT DISTINCT FROM k.cost_centre_id),0) AS budget,
              COALESCE((SELECT sum(amount) FROM property.budget_line l WHERE l.version_id=$3 AND l.account_id=k.account_id AND l.cost_centre_id IS NOT DISTINCT FROM k.cost_centre_id),0) AS forecast,
              COALESCE((SELECT sum(CASE WHEN a.normal_side='credit' THEN e.credit - e.debit ELSE e.debit - e.credit END) FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id
                         WHERE j.financial_year_id=$1 AND j.status<>'draft' AND e.account_id=k.account_id AND e.cost_centre_id IS NOT DISTINCT FROM k.cost_centre_id),0) AS actual,
              COALESCE((SELECT sum(cm.amount) FROM commits cm WHERE cm.account_id=k.account_id AND cm.cc IS NOT DISTINCT FROM k.cost_centre_id),0) AS committed
         FROM keys k JOIN property.gl_account a ON a.id=k.account_id LEFT JOIN property.gl_cost_centre cc ON cc.id=k.cost_centre_id
        WHERE a.account_type IN ('income','expense','asset') AND ($4::uuid[] IS NULL OR k.cost_centre_id = ANY($4::uuid[]))
        ORDER BY cc.code NULLS LAST, a.account_type DESC, a.code`, [fy.id, budgetV?.id || null, fcV?.id || null, sc]);
    const out = rows.map((r) => { const budget = r2(r.budget), actual = r2(r.actual), committed = r2(r.committed), forecast = fcV ? r2(r.forecast) : null; return { ...r, budget, actual, committed, forecast, available: r2(budget - actual - committed), forecastVariance: forecast == null ? null : r2(forecast - budget) }; });
    /* WP16.08: the same figures rolled up the hierarchy, so a director sees
       each service area and the directorate as a whole. Income counts
       against expense, so a total is a net cost. */
    const tree = await this.tenant.query<any>(council, `SELECT cc.id, cc.code, cc.name, cc.level, cc.parent_id, u.display_name AS officer FROM property.gl_cost_centre cc LEFT JOIN platform.app_user u ON u.id=cc.responsible_user_id`);
    const byId = new Map(tree.map((t) => [t.id, t]));
    const roll = new Map<string, any>();
    for (const r of out) {
      const sign = r.accountType === 'income' ? -1 : 1;
      let id: string | null = r.costCentreId; const seen = new Set<string>();
      while (id && byId.has(id) && !seen.has(id)) {
        seen.add(id); const t = byId.get(id);
        if (sc === null || sc.includes(id)) {
          const g = roll.get(id) || { costCentreId: id, code: t.code, name: t.name, level: t.level, officer: t.officer, parentId: t.parent_id, budget: 0, actual: 0, committed: 0, forecast: 0 };
          g.budget = r2(g.budget + sign * r.budget); g.actual = r2(g.actual + sign * r.actual); g.committed = r2(g.committed + sign * r.committed); g.forecast = r2(g.forecast + sign * (r.forecast ?? r.budget)); roll.set(id, g);
        }
        id = t.parent_id;
      }
    }
    const rollup = [...roll.values()].map((g) => ({ ...g, available: r2(g.budget - g.actual - g.committed) })).sort((a, b) => a.code.localeCompare(b.code));
    /* WP15.07: the officer's jobs as rows of their own, each with its budget for
       the year, what has been spent, what is committed and what is left, the
       work orders and activities under it included. */
    const jobs = (await this.tenant.query<any>(council,
      `WITH RECURSIVE tree AS (
         SELECT id AS root, id FROM property.job WHERE level='job' AND archived_at IS NULL AND ($2::uuid[] IS NULL OR cost_centre_id = ANY($2::uuid[]))
         UNION ALL SELECT t.root, c.id FROM property.job c JOIN tree t ON c.parent_id=t.id)
       SELECT j.id AS "jobId", j.job_number AS "jobNumber", j.name, j.status, cc.code AS "costCentre", j.responsible_officer AS officer,
              COALESCE((SELECT sum(b.amount) FROM property.job_budget b WHERE b.job_id IN (SELECT id FROM tree WHERE root=j.id) AND b.financial_year_id=$1),0) AS budget,
              COALESCE((SELECT sum(e.debit-e.credit) FROM property.gl_entry e JOIN property.gl_journal gj ON gj.id=e.journal_id WHERE e.job_id IN (SELECT id FROM tree WHERE root=j.id) AND gj.status<>'draft' AND gj.financial_year_id=$1),0) AS actual,
              COALESCE((SELECT sum(cm.amount) FROM property.gl_commitment cm WHERE cm.job_id IN (SELECT id FROM tree WHERE root=j.id) AND cm.status='open' AND (cm.financial_year_id=$1 OR cm.financial_year_id IS NULL)),0) AS committed
         FROM property.job j LEFT JOIN property.gl_cost_centre cc ON cc.id=j.cost_centre_id
        WHERE j.id IN (SELECT DISTINCT root FROM tree) ORDER BY j.job_number`, [fy.id, sc])).map((j) => ({ ...j, budget: r2(j.budget), actual: r2(j.actual), committed: r2(j.committed), available: r2(Number(j.budget) - Number(j.actual) - Number(j.committed)) }))
      .filter((j) => j.budget || j.actual || j.committed || ['open', 'planning', 'on_hold'].includes(j.status));
    return { financialYearId: fy.id, scope: sc === null ? 'all' : 'mine', budgetVersionId: budgetV?.id || null, forecastVersion: fcV?.name || null, rows: out, rollup, jobs,
      totals: { budget: r2(out.reduce((t, r) => t + (r.accountType === 'income' ? -r.budget : r.budget), 0)), actual: r2(out.reduce((t, r) => t + (r.accountType === 'income' ? -r.actual : r.actual), 0)), committed: r2(out.reduce((t, r) => t + (r.accountType === 'income' ? -r.committed : r.committed), 0)) } };
  }
  /** The ledger lines behind one budget line: an account, optionally in one
   *  cost centre, for the year or one month. */
  async transactions(council: string, who: BudgetWho, q: any) {
    if (!q.accountId) throw new BadRequestException('Choose the account.');
    const sc = await this.scope(council, who);
    if (sc !== null && (!q.costCentreId || !sc.includes(q.costCentreId))) throw new ForbiddenException('You see the transactions of your own cost centres only.');
    const [fy] = q.financialYearId ? [{ id: q.financialYearId }] : await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    return this.tenant.query(council,
      `SELECT j.journal_number AS "journalNumber", j.journal_date::text AS date, j.narration AS journal, e.narration AS description, e.debit, e.credit, cc.code AS "costCentre", jb.job_number AS "jobNumber", j.source
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.financial_year fy ON fy.id=j.financial_year_id
         LEFT JOIN property.gl_cost_centre cc ON cc.id=e.cost_centre_id LEFT JOIN property.job jb ON jb.id=e.job_id
        WHERE e.account_id=$1 AND j.financial_year_id=$2 AND j.status<>'draft' AND ($3::text IS NULL OR e.cost_centre_id=$3::uuid)
          AND ($4::int IS NULL OR ((EXTRACT(year FROM j.journal_date) - EXTRACT(year FROM fy.start_date)) * 12 + EXTRACT(month FROM j.journal_date) - EXTRACT(month FROM fy.start_date) + 1) = $4)
        ORDER BY j.journal_date, j.journal_number LIMIT 2000`, [q.accountId, fy?.id || null, q.costCentreId || null, q.period ? Number(q.period) : null]);
  }

  /* ---- Build 50: variations at a monthly, quarterly or annual review ---------------
     A manager or team leader asks for a change to their budget; it goes, by the
     Org Structure, to the manager of the unit the cost centre belongs to (or
     the next level up, when that is the person asking), and nothing changes
     until it is approved. Finance sees every variation and its state. */
  async requestVariation(council: string, who: BudgetWho, versionId: string, dto: any) {
    const kind = ['monthly', 'quarterly', 'annual'].includes(dto.reviewKind) ? dto.reviewKind : null;
    if (!kind) throw new BadRequestException('Say which review this is for: monthly, quarterly or annual.');
    const period = String(dto.reviewPeriod || '').trim();
    if (!period) throw new BadRequestException('Say which month, quarter or year the review is for (for example "Q2" or "October").');
    const amount = r2(dto.amount);
    if (!Number.isFinite(amount) || amount === 0) throw new BadRequestException('Give the change to the budget, more (positive) or less (negative).');
    const reason = String(dto.reason || '').trim();
    if (reason.length < 5) throw new BadRequestException('Say why the budget needs to change.');
    let mail: any[] = [];
    const out = await this.tenant.withUser(council, who.id, async (c) => {
      const v = await this.version(c, versionId);
      if (v.round !== 'budget') throw new BadRequestException('A variation changes a budget, not a forecast.');
      let coding: any;
      if (dto.lineId) {
        const l = (await c.query(`SELECT id, account_id, cost_centre_id, project_id, sub_project_id FROM property.budget_line WHERE id=$1 AND version_id=$2`, [dto.lineId, versionId])).rows[0];
        if (!l) throw new NotFoundException('There is no such line in this version.');
        coding = { lineId: l.id, accountId: l.account_id, costCentreId: l.cost_centre_id, projectId: l.project_id, subProjectId: l.sub_project_id };
      } else {
        try { const r = await resolveAccountString(c, dto.accountString); coding = { lineId: null, accountId: r.accountId, costCentreId: r.costCentreId, projectId: r.projectId, subProjectId: r.subProjectId }; }
        catch (e: any) { throw new BadRequestException(e.message); }
      }
      if (!coding.costCentreId) throw new BadRequestException('A variation is for a cost centre: the line has none.');
      const sc = await this.scope(council, who);
      if (sc !== null && !sc.includes(coding.costCentreId)) throw new ForbiddenException('You ask for variations only on the cost centres you are responsible for.');
      const cc = (await c.query(`SELECT code, name, org_unit_id FROM property.gl_cost_centre WHERE id=$1`, [coding.costCentreId])).rows[0];
      /* The approver: the manager of the cost centre's unit; the next one up when that is the person asking. */
      const mine = (await c.query(`SELECT position_id::text AS p FROM property.employee WHERE app_user_id=$1 AND status <> 'terminated' LIMIT 1`, [who.id])).rows[0]?.p || null;
      let approver: string | null = cc.org_unit_id ? (await c.query(`SELECT property.unit_manager_position($1)::text AS p`, [cc.org_unit_id])).rows[0]?.p || null : null;
      if (approver && mine && approver === mine) approver = (await c.query(`SELECT property.structure_up(NULL, $1)::text AS p`, [mine])).rows[0]?.p || null;
      const ref = (await c.query(`SELECT meta.next_ref('seq_budget_variation','BV-',5) AS r`)).rows[0].r;
      const acct = (await c.query(`SELECT property.gl_account_string($1,$2,$3,$4) AS s`, [coding.costCentreId, coding.accountId, coding.projectId, coding.subProjectId])).rows[0].s;
      const roundId: string | null = dto.reviewRoundId || null;
      if (roundId) {
        const sub = (await c.query(`SELECT status FROM property.budget_review_submission WHERE round_id=$1 AND cost_centre_id=$2`, [roundId, coding.costCentreId])).rows[0];
        if (sub && ['submitted', 'approved'].includes(sub.status)) throw new ConflictException(`This cost centre's review is already ${sub.status}: a variation is added before it is submitted, or once it is returned or declined.`);
      }
      const id = (await c.query(
        `INSERT INTO property.budget_variation (reference, version_id, line_id, account_id, cost_centre_id, project_id, sub_project_id, review_kind, review_period, amount, reason, approver_position_id, requested_by, review_round_id, comment)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [ref, versionId, coding.lineId, coding.accountId, coding.costCentreId, coding.projectId, coding.subProjectId, kind, period, amount, reason, roundId ? null : approver, who.id, roundId, String(dto.comment || '').trim() || null])).rows[0].id;
      /* Build 51: inside a review round the variation waits for its cost centre's
         review to go up the chain; it is not approved on its own. */
      if (roundId) return { id, reference: ref, approvalReference: null, accountString: acct, approverPosition: null, inReview: true,
        note: 'It is part of this review. Submit the cost centre\'s review when its variations are ready, and the budget changes when the last approver approves.' };
      const money = (n: number) => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const held = await this.approvals.holdChange(c, council, who.id, {
        kind: 'budget_variation', recordId: id, recordLabel: ref, amount: Math.abs(amount), approverPositionId: approver,
        title: `Budget variation ${ref}: ${acct} ${amount > 0 ? '+' : ''}${money(amount)}`,
        summary: `${kind[0].toUpperCase() + kind.slice(1)} review (${period}) of ${v.name}: ${money(amount)} on ${acct} (${cc.name}). ${reason}`,
        before: {}, after: { versionId, amount },
      });
      await c.query(`UPDATE property.budget_variation SET approval_id=$2 WHERE id=$1`, [id, held.result.approvalId]);
      mail = held.mail;
      const ap = approver ? (await c.query(`SELECT title FROM property.position WHERE id=$1`, [approver])).rows[0]?.title : null;
      return { id, reference: ref, approvalReference: held.result.reference, accountString: acct, approverPosition: ap || null,
        note: cc.org_unit_id ? null : `Cost centre ${cc.code} is not linked to the Org Structure yet, so the request went to your own manager. Finance can link it in Budgets, Responsibility.` };
    });
    if (mail.length) await this.approvals.sendRaised(council, mail);
    return out;
  }
  /** Inside the approval: the line changes by the amount, or is added. */
  /** Build 51: a review's last approval applies its variations, inside the decision. */
  applyVariationWithin(c: any, variationId: string, user: string | null) { return this.applyVariation(c, variationId, user); }
  private async applyVariation(c: any, variationId: string, user: string | null) {
    const v = (await c.query(`SELECT * FROM property.budget_variation WHERE id=$1 FOR UPDATE`, [variationId])).rows[0];
    if (!v) throw new NotFoundException('The budget variation is no longer there.');
    if (v.status !== 'pending') throw new ConflictException(`Budget variation ${v.reference} is already ${v.status}.`);
    let lineId: string | null = v.line_id;
    if (!lineId) lineId = (await c.query(
      `SELECT id FROM property.budget_line WHERE version_id=$1 AND account_id=$2 AND cost_centre_id=$3 AND project_id IS NOT DISTINCT FROM $4 AND sub_project_id IS NOT DISTINCT FROM $5 ORDER BY updated_at LIMIT 1`,
      [v.version_id, v.account_id, v.cost_centre_id, v.project_id, v.sub_project_id])).rows[0]?.id || null;
    if (lineId) {
      const l = (await c.query(`SELECT amount, months FROM property.budget_line WHERE id=$1 FOR UPDATE`, [lineId])).rows[0];
      const total = r2(Number(l.amount) + Number(v.amount));
      const months = Array.isArray(l.months) && l.months.length === 12 ? BudgetService.scaleMonths(l.months, total) : null;
      await c.query(`UPDATE property.budget_line SET amount=$2, months=COALESCE($3, months), updated_by=$4, updated_at=now() WHERE id=$1`, [lineId, total, months, user]);
    } else {
      lineId = (await c.query(`INSERT INTO property.budget_line (version_id, account_id, cost_centre_id, project_id, sub_project_id, description, basis, amount, source, created_by, updated_by)
                               VALUES ($1,$2,$3,$4,$5,$6,'incremental',$7,'manual',$8,$8) RETURNING id`,
        [v.version_id, v.account_id, v.cost_centre_id, v.project_id, v.sub_project_id, `Variation ${v.reference}`, r2(v.amount), user])).rows[0].id;
    }
    await c.query(`UPDATE property.budget_variation SET status='approved', decided_at=now(), line_id=$2 WHERE id=$1`, [variationId, lineId]);
  }
  async variations(council: string, who: BudgetWho, versionId: string) {
    const sc = await this.scope(council, who);
    const rows = await this.tenant.query<any>(council,
      `SELECT v.id, v.reference, v.review_kind AS "reviewKind", v.review_period AS "reviewPeriod", v.amount, v.reason, v.requested_at AS "requestedAt", v.review_round_id AS "reviewRoundId",
              CASE h.status WHEN 'applied' THEN 'approved' WHEN 'declined' THEN 'declined' WHEN 'withdrawn' THEN 'withdrawn' ELSE v.status END AS status,
              property.gl_account_string(v.cost_centre_id, v.account_id, v.project_id, v.sub_project_id) AS "accountString",
              cc.name AS "costCentreName", a.name AS "accountName", u.display_name AS "requestedBy", p.title AS "approverPosition", ar.reference AS "approvalReference"
         FROM property.budget_variation v JOIN property.gl_cost_centre cc ON cc.id=v.cost_centre_id JOIN property.gl_account a ON a.id=v.account_id
         LEFT JOIN property.held_change h ON h.kind='budget_variation' AND h.record_id=v.id LEFT JOIN platform.app_user u ON u.id=v.requested_by
         LEFT JOIN property.position p ON p.id=v.approver_position_id LEFT JOIN property.approval_request ar ON ar.id=v.approval_id
        WHERE v.version_id=$1 AND ($2::uuid[] IS NULL OR v.cost_centre_id = ANY($2::uuid[])) ORDER BY v.requested_at DESC`, [versionId, sc]);
    return rows.map((r) => ({ ...r, amount: r2(r.amount) }));
  }

  /* ---- Build 50: the budget report for council ---------------------------------------
     Every line by Cost Centre, then Natural Account, then Project and Sub
     Project, with the twelve months and the year, subtotals at each level, the
     actual to date and what is committed, and the totals the council adopts. */
  async councilReport(council: string, who: BudgetWho, versionId: string) {
    const v = await this.getVersion(council, who, versionId);
    const monthLabels: string[] = v.periodLabels;
    const sc = await this.scope(council, who);
    const act = await this.tenant.query<any>(council,
      `SELECT e.account_id, e.cost_centre_id, e.project_id, e.sub_project_id,
              sum(CASE WHEN a.normal_side='credit' THEN e.credit - e.debit ELSE e.debit - e.credit END) AS amt
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE j.financial_year_id=$1 AND j.status<>'draft' AND ($2::uuid[] IS NULL OR e.cost_centre_id = ANY($2::uuid[])) GROUP BY 1,2,3,4`, [v.financialYearId, sc]);
    const com = await this.tenant.query<any>(council,
      `SELECT m.account_id, COALESCE(m.cost_centre_id, pl.cost_centre_id) AS cost_centre_id, COALESCE(m.project_id, pl.project_id) AS project_id, COALESCE(m.sub_project_id, pl.sub_project_id) AS sub_project_id, sum(m.amount) AS amt
         FROM property.gl_commitment m LEFT JOIN property.purchase_order_line pl ON pl.id=m.purchase_order_line_id
        WHERE m.status='open' AND (m.financial_year_id=$1 OR m.financial_year_id IS NULL) GROUP BY 1,2,3,4`, [v.financialYearId]);
    const key = (a: any, cc: any, p: any, s: any) => `${a}|${cc || ''}|${p || ''}|${s || ''}`;
    const actual = new Map(act.map((r) => [key(r.account_id, r.cost_centre_id, r.project_id, r.sub_project_id), r2(r.amt)]));
    const committed = new Map(com.map((r) => [key(r.account_id, r.cost_centre_id, r.project_id, r.sub_project_id), r2(r.amt)]));
    const variations = await this.tenant.query<any>(council,
      `SELECT v.account_id, v.cost_centre_id, v.project_id, v.sub_project_id, sum(v.amount) AS amt FROM property.budget_variation v
        WHERE v.version_id=$1 AND v.status='approved' GROUP BY 1,2,3,4`, [versionId]);
    const varied = new Map(variations.map((r) => [key(r.account_id, r.cost_centre_id, r.project_id, r.sub_project_id), r2(r.amt)]));
    const ccs = await this.tenant.query<any>(council, `SELECT cc.id, cc.code, cc.name, o.name AS unit FROM property.gl_cost_centre cc LEFT JOIN property.org_unit o ON o.id=cc.org_unit_id`);
    const ccById = new Map(ccs.map((c) => [c.id, c]));
    const sign = (t: string) => (t === 'income' ? -1 : 1);       // a subtotal is a net cost: income counts against expense
    const add = (a: number[], b: number[], k = 1) => a.map((x, i) => r2(x + k * b[i]));
    const zero = () => Array(12).fill(0);
    type Tot = { months: number[]; total: number; actual: number; committed: number; variations: number };
    const tot = (): Tot => ({ months: zero(), total: 0, actual: 0, committed: 0, variations: 0 });
    const into = (t: Tot, r: any, k: number) => { t.months = add(t.months, r.months, k); t.total = r2(t.total + k * r.total); t.actual = r2(t.actual + k * r.actual); t.committed = r2(t.committed + k * r.committed); t.variations = r2(t.variations + k * r.variations); };
    const groups = new Map<string, any>();
    const projects = new Map<string, any>();
    const grand = { income: tot(), expense: tot(), capital: tot(), net: tot() };
    for (const l of v.lines) {
      const k = key(l.accountId, l.costCentreId, l.projectId, l.subProjectId);
      const row = { accountString: l.accountString, accountCode: l.accountCode, accountName: l.accountName, accountType: l.accountType, projectCode: l.projectCode || null, projectName: l.projectName || null,
        subProjectCode: l.subProjectCode || null, subProjectName: l.subProjectName || null, description: l.description, months: l.months, total: l.amount,
        actual: actual.get(k) || 0, committed: committed.get(k) || 0, variations: varied.get(k) || 0 };
      const ccKey = l.costCentreId || 'none';
      const cc = ccById.get(l.costCentreId) || { code: '0000', name: 'No cost centre', unit: null };
      const g = groups.get(ccKey) || { costCentre: cc.code, costCentreName: cc.name, orgUnit: cc.unit || null, accounts: new Map<string, any>(), subtotal: tot() };
      const ag = g.accounts.get(l.accountId) || { accountCode: l.accountCode, accountName: l.accountName, accountType: l.accountType, rows: [] as any[], subtotal: tot() };
      ag.rows.push(row); into(ag.subtotal, row, 1); into(g.subtotal, row, sign(l.accountType));
      g.accounts.set(l.accountId, ag); groups.set(ccKey, g);
      if (l.projectId) {
        const p = projects.get(l.projectId) || { projectCode: l.projectCode, projectName: l.projectName, subProjects: new Map<string, any>(), subtotal: tot() };
        into(p.subtotal, row, sign(l.accountType));
        const sk = l.subProjectId || 'none';
        const sp = p.subProjects.get(sk) || { subProjectCode: l.subProjectCode || '0000', subProjectName: l.subProjectName || 'Not split', subtotal: tot() };
        into(sp.subtotal, row, sign(l.accountType)); p.subProjects.set(sk, sp); projects.set(l.projectId, p);
      }
      if (l.accountType === 'income') into(grand.income, row, 1);
      else if (l.accountType === 'expense') into(grand.expense, row, 1);
      else if (l.accountType === 'asset') into(grand.capital, row, 1);
    }
    into(grand.net, grand.expense, 1); into(grand.net, grand.income, -1);
    const costCentres = [...groups.values()].sort((a, b) => a.costCentre.localeCompare(b.costCentre))
      .map((g) => ({ ...g, accounts: [...g.accounts.values()].sort((a: any, b: any) => a.accountCode.localeCompare(b.accountCode)) }));
    const projectList = [...projects.values()].sort((a, b) => a.projectCode.localeCompare(b.projectCode))
      .map((p) => ({ ...p, subProjects: [...p.subProjects.values()].sort((a: any, b: any) => a.subProjectCode.localeCompare(b.subProjectCode)) }));
    return { version: { id: v.id, code: v.code, name: v.name, kind: v.kind, status: v.status, financialYear: v.financialYear }, scope: v.scope, monthLabels,
      costCentres, projects: projectList, totals: grand, format: 'Cost Centre-Natural Account-Project-Sub Project' };
  }
  /** The same report as a page to print or save as PDF for the business paper. */
  async councilReportHtml(council: string, who: BudgetWho, versionId: string) {
    const r = await this.councilReport(council, who, versionId);
    const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]);
    const m = (n: number) => (Math.abs(n) < 0.005 ? '-' : (n < 0 ? '(' : '') + Math.abs(n).toLocaleString('en-AU', { maximumFractionDigits: 0 }) + (n < 0 ? ')' : ''));
    const cells = (t: any) => t.months.map((x: number) => `<td>${m(x)}</td>`).join('') + `<td class="b">${m(t.total)}</td><td>${m(t.variations)}</td><td>${m(t.actual)}</td><td>${m(t.committed)}</td>`;
    const head = `<tr><th class="l">Account</th><th class="l">Description</th>${r.monthLabels.map((x) => `<th>${esc(x)}</th>`).join('')}<th>Year</th><th>Variations</th><th>Actual to date</th><th>Committed</th></tr>`;
    let body = '';
    for (const g of r.costCentres) {
      body += `<tr class="cc"><td colspan="18">${esc(g.costCentre)} ${esc(g.costCentreName)}${g.orgUnit ? ` <span class="u">(${esc(g.orgUnit)})</span>` : ''}</td></tr>`;
      for (const a of g.accounts) {
        for (const row of a.rows) body += `<tr><td class="l mono">${esc(row.accountString)}</td><td class="l">${esc(row.description || row.accountName)}${row.projectName ? ` <span class="u">${esc(row.projectName)}${row.subProjectName ? ', ' + esc(row.subProjectName) : ''}</span>` : ''}</td>${cells(row)}</tr>`;
        if (a.rows.length > 1) body += `<tr class="st"><td class="l" colspan="2">${esc(a.accountCode)} ${esc(a.accountName)} subtotal</td>${cells(a.subtotal)}</tr>`;
      }
      body += `<tr class="ccst"><td class="l" colspan="2">${esc(g.costCentre)} ${esc(g.costCentreName)}, net cost</td>${cells(g.subtotal)}</tr>`;
    }
    let proj = '';
    for (const p of r.projects) {
      proj += `<tr class="ccst"><td class="l mono">${esc(p.projectCode)}</td><td class="l">${esc(p.projectName)}</td>${cells(p.subtotal)}</tr>`;
      for (const s of p.subProjects) proj += `<tr><td class="l mono">${esc(p.projectCode)}-${esc(s.subProjectCode)}</td><td class="l">${esc(s.subProjectName)}</td>${cells(s.subtotal)}</tr>`;
    }
    const t = r.totals;
    return `<!DOCTYPE html><html lang="en-AU"><head><meta charset="utf-8"><title>${esc(r.version.name)} budget, ${esc(r.version.financialYear)}</title>
<style>@page{size:A4 landscape;margin:12mm}body{font-family:Arial,sans-serif;font-size:8.5pt;color:#1f2937}h1{font-size:15pt;color:#0f5e63;margin:0 0 2px}h2{font-size:11pt;color:#0f5e63;margin:18px 0 6px}
p{margin:2px 0 8px}table{border-collapse:collapse;width:100%}th,td{padding:3px 4px;text-align:right;border-bottom:1px solid #e5e7eb;white-space:nowrap}th{background:#0f5e63;color:#fff;font-weight:700}
.l{text-align:left}.mono{font-family:Consolas,monospace}.u{color:#6b7280}.cc td{background:#e6f2f2;font-weight:700;color:#0f5e63;text-align:left}.st td{font-style:italic}.ccst td{font-weight:700;border-top:1px solid #0f5e63}.b{font-weight:700}
.sum td{font-weight:700;font-size:9.5pt}</style></head><body>
<h1>${esc(r.version.name)} (${esc(r.version.code)})</h1><p>Financial year ${esc(r.version.financialYear)}. ${esc(r.version.kind.replace('_', ' '))}, ${esc(r.version.status)}. Accounts are ${esc(r.format)}. Figures are whole dollars; a subtotal is a net cost, with income in brackets.</p>
<h2>Summary</h2><table><tr><th class="l" colspan="2"></th>${r.monthLabels.map((x) => `<th>${esc(x)}</th>`).join('')}<th>Year</th><th>Variations</th><th>Actual to date</th><th>Committed</th></tr>
<tr class="sum"><td class="l" colspan="2">Operating income</td>${cells(t.income)}</tr><tr class="sum"><td class="l" colspan="2">Operating expenditure</td>${cells(t.expense)}</tr>
<tr class="sum ccst"><td class="l" colspan="2">Net operating cost</td>${cells(t.net)}</tr><tr class="sum"><td class="l" colspan="2">Capital expenditure</td>${cells(t.capital)}</tr></table>
<h2>By cost centre, natural account and project</h2><table>${head}${body}</table>
${proj ? `<h2>By project and sub project</h2><table>${head.replace('Account</th><th class="l">Description', 'Project</th><th class="l">Name')}${proj}</table>` : ''}
</body></html>`;
  }

  /* ---- WP15.17: who changed what --------------------------------------------------- */
  async history(council: string, versionId: string) {
    return this.tenant.query(council,
      `SELECT a.entity_table AS "table", a.record_id AS "recordId", a.action, a.changed_at AS "changedAt", u.display_name AS "changedBy", a.changed_keys AS "changedKeys",
              COALESCE(a.new_data, a.old_data)->>'amount' AS amount, COALESCE(a.new_data, a.old_data)->>'description' AS description, a.old_data->>'amount' AS "oldAmount"
         FROM audit.audit_log a LEFT JOIN platform.app_user u ON u.id=a.changed_by
        WHERE a.entity_schema='property' AND ((a.entity_table IN ('budget_line','budget_submission','budget_salary_change') AND COALESCE(a.new_data, a.old_data)->>'version_id'=$1)
              OR (a.entity_table='budget_version' AND a.record_id=$1))
        ORDER BY a.changed_at DESC, a.id DESC LIMIT 500`, [versionId]);
  }
}
