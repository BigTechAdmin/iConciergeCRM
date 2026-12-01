import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ApprovalsService } from '../org/approvals.service';
import { BudgetService, BudgetWho } from './budget.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * BUDGET SETTINGS, THE WORKSHEET, REVIEW ROUNDS AND THE QUARTERLY BUDGET
 * REVIEW STATEMENT (build 51, Changes v14; migration 0512)
 *
 *   Fiscal periods      every budget screen labels its twelve columns with the
 *                       council's own General Ledger periods for the year
 *                       (period 1 may be "Jun 2026", 29 June to 28 July).
 *   Segments            the council budgets at the parts of the four-part
 *                       account number it uses: Cost Centre, Natural Account,
 *                       Project, Sub Project. The worksheet groups, subtotals
 *                       and totals by the parts that are switched on.
 *   Review rounds       a quarterly (or monthly, or annual) review of an adopted
 *                       budget. Managers ask for variations in the round; each
 *                       cost centre's review is submitted up the council's own
 *                       approval chain (by default the unit manager, then the
 *                       head of the directorate, who approves last), or first to
 *                       a person the submitter nominates. The variations change
 *                       the budget when the last step approves.
 *   The statement       the Quarterly Budget Review Statement in the Office of
 *                       Local Government's layout, worked out from the ledger,
 *                       the budget, the variations, the reserves, the
 *                       investments, the loans and the developer contributions.
 * ========================================================================== */
export const QBRS_INCOME: Array<[string, string]> = [
  ['rates_annual_charges', 'Rates and annual charges'], ['user_charges_fees', 'User charges and fees'], ['other_revenue', 'Other revenues'],
  ['grants_operating', 'Grants and contributions provided for operating purposes'], ['grants_capital', 'Grants and contributions provided for capital purposes'],
  ['interest_investment', 'Interest and investment revenue'], ['other_income', 'Other income'], ['net_gain_disposal', 'Net gain from the disposal of assets'],
];
export const QBRS_EXPENSE: Array<[string, string]> = [
  ['employee_benefits', 'Employee benefits and on-costs'], ['materials_services', 'Materials and services'], ['borrowing_costs', 'Borrowing costs'],
  ['other_expenses', 'Other expenses'], ['depreciation', 'Depreciation, amortisation and impairment'], ['net_loss_disposal', 'Net loss from the disposal of assets'],
];
const NATURE: Record<string, string> = {
  rates: 'rates_annual_charges', fees_charges: 'user_charges_fees', other_revenue: 'other_revenue', grants_operating: 'grants_operating', grants_capital: 'grants_capital',
  interest: 'interest_investment', other_income: 'other_income', profit_disposal: 'net_gain_disposal',
  employee_costs: 'employee_benefits', materials_contracts: 'materials_services', finance_costs: 'borrowing_costs', borrowing_costs: 'borrowing_costs',
  depreciation: 'depreciation', other_expenditure: 'other_expenses', loss_disposal: 'net_loss_disposal',
};
/** The statement line an income or expense account is reported on: the one set
 *  on the account, or the one its nature implies, or the one its name implies. */
export function qbrsLineOf(a: { qbrs_line?: string | null; wa_nature?: string | null; account_type: string; name?: string | null }): string {
  if (a.qbrs_line) return a.qbrs_line;
  if (a.wa_nature && NATURE[a.wa_nature]) return NATURE[a.wa_nature];
  const n = String(a.name || '').toLowerCase();
  if (a.account_type === 'income') {
    if (/rate|annual charge/.test(n)) return 'rates_annual_charges';
    if (/capital grant|contributed asset|developer contribution/.test(n)) return 'grants_capital';
    if (/grant|contribution|subsid/.test(n)) return 'grants_operating';
    if (/interest|investment|dividend/.test(n)) return 'interest_investment';
    if (/gain on disposal|sale of asset/.test(n)) return 'net_gain_disposal';
    if (/fee|charge|hire|licen|fine/.test(n)) return 'user_charges_fees';
    return 'other_revenue';
  }
  if (/salar|wage|employee|super|leave|payroll|on-cost|oncost/.test(n)) return 'employee_benefits';
  if (/depreciat|amortis|impairment/.test(n)) return 'depreciation';
  if (/interest|borrowing|loan cost|finance cost/.test(n)) return 'borrowing_costs';
  if (/loss on disposal/.test(n)) return 'net_loss_disposal';
  if (/material|contract|service|consult|maintenance|plant|fuel/.test(n)) return 'materials_services';
  return 'other_expenses';
}
const FUNDS: Array<[string, string]> = [['general', 'General Fund'], ['water', 'Water Fund'], ['sewer', 'Sewer Fund']];
const fundOf = (f: string | null | undefined) => (f === 'water' || f === 'sewer' ? f : 'general');
const CAPITAL_CATEGORIES: Array<[string, string]> = [['wip', 'Work in progress'], ['new', 'New assets'], ['renewal', 'Asset renewal'], ['other', 'Other']];
const FUNDING: Array<[string, string]> = [['rates_untied', 'Rates and other untied funding'], ['grants_contributions', 'Capital grants and contributions'], ['reserves_external', 'Reserves: external restrictions'],
  ['reserves_internal', 'Reserves: internal allocations'], ['new_loans', 'New loans'], ['asset_sales', 'Proceeds from the sale of assets'], ['other', 'Other']];
const STEP_RULES: Record<string, string> = { unit_manager: 'Manager of the cost centre\'s unit', next_up: 'The next level up', directorate_head: 'Head of the directorate or division', executive: 'The General Manager (top of the structure)', position: 'A named position', person: 'A named person' };
const SEGMENTS = ['costCentre', 'account', 'project', 'subProject'] as const;
type Seg = typeof SEGMENTS[number];

/** The columns of every statement, in the order the Office of Local Government lays them out. */
interface Cols { prevActual: number; original: number; approved: number[]; revised: number; recommended: number; pye: number; variance: number; actualYtd: number }
const zcols = (q: number): Cols => ({ prevActual: 0, original: 0, approved: Array(Math.max(0, q - 1)).fill(0), revised: 0, recommended: 0, pye: 0, variance: 0, actualYtd: 0 });
const addc = (a: Cols, b: Cols, k = 1) => { a.prevActual = r2(a.prevActual + k * b.prevActual); a.original = r2(a.original + k * b.original); a.approved = a.approved.map((x, i) => r2(x + k * (b.approved[i] || 0)));
  a.revised = r2(a.revised + k * b.revised); a.recommended = r2(a.recommended + k * b.recommended); a.pye = r2(a.pye + k * b.pye); a.variance = r2(a.variance + k * b.variance); a.actualYtd = r2(a.actualYtd + k * b.actualYtd); };

@Injectable()
export class BudgetReviewService implements OnModuleInit {
  constructor(private readonly tenant: TenantService, private readonly approvals: ApprovalsService, private readonly budget: BudgetService) {}

  onModuleInit() {
    /* A step of a budget review is decided in Approvals; the next step is raised,
       or, after the last, the review's variations change the budget. */
    this.approvals.onDecided((council, user, approvalId, decision) => this.onStepDecided(council, user, approvalId, decision));
  }

  /* ---- fiscal periods -------------------------------------------------------------- */
  /** The year's General Ledger periods, as the budget's twelve columns. A year
   *  without periods yet falls back to the months from its start date. */
  async periods(council: string, yearId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT period_no AS "periodNo", name, start_date::text AS "startDate", end_date::text AS "endDate" FROM property.gl_period WHERE financial_year_id=$1 ORDER BY period_no`, [yearId]);
    if (rows.length >= 12) return { source: 'ledger', periods: rows.slice(0, 12), labels: rows.slice(0, 12).map((r) => r.name) };
    const [fy] = await this.tenant.query<any>(council, `SELECT start_date::text AS s FROM property.financial_year WHERE id=$1`, [yearId]);
    const start = new Date(`${fy?.s || '2026-07-01'}T00:00:00Z`);
    const periods = Array.from({ length: 12 }, (_, i) => {
      const a = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, start.getUTCDate()));
      const b = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i + 1, start.getUTCDate() - 1));
      return { periodNo: i + 1, name: a.toLocaleString('en-AU', { month: 'short', timeZone: 'UTC' }) + ' ' + a.getUTCFullYear(), startDate: a.toISOString().slice(0, 10), endDate: b.toISOString().slice(0, 10) };
    });
    return { source: 'calendar', periods, labels: periods.map((p) => p.name) };
  }

  /* ---- settings -------------------------------------------------------------------- */
  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT use_cost_centre AS "useCostCentre", use_account AS "useAccount", use_project AS "useProject", use_sub_project AS "useSubProject",
        allow_nominee AS "allowNominee", rao_name AS "raoName", rao_title AS "raoTitle" FROM property.budget_setting WHERE id`);
    const steps = await this.tenant.query<any>(council,
      `SELECT s.id, s.sort_order AS "sortOrder", s.rule, s.label, s.is_active AS "isActive", s.position_id AS "positionId", p.title AS "positionTitle",
              s.employee_id AS "employeeId", NULLIF(trim(COALESCE(e.first_name,'') || ' ' || COALESCE(e.last_name,'')), '') AS "employeeName"
         FROM property.budget_approval_step s LEFT JOIN property.position p ON p.id=s.position_id LEFT JOIN property.employee e ON e.id=s.employee_id
        ORDER BY s.sort_order, s.created_at`);
    return { ...(s || { useCostCentre: true, useAccount: true, useProject: true, useSubProject: true, allowNominee: true, raoName: null, raoTitle: 'Responsible Accounting Officer' }),
      steps: steps.map((x) => ({ ...x, ruleLabel: STEP_RULES[x.rule] || x.rule })), rules: Object.entries(STEP_RULES).map(([code, label]) => ({ code, label })) };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    const b = (k: string, d: boolean) => (dto[k] === undefined ? d : !!dto[k]);
    const cur = await this.settings(council);
    const segs = { useCostCentre: b('useCostCentre', cur.useCostCentre), useAccount: b('useAccount', cur.useAccount), useProject: b('useProject', cur.useProject), useSubProject: b('useSubProject', cur.useSubProject) };
    if (!segs.useCostCentre && !segs.useAccount) throw new BadRequestException('Budget at the cost centre, the natural account, or both: at least one of the two must stay on.');
    if (segs.useSubProject && !segs.useProject) throw new BadRequestException('A sub project sits under a project: switch Project on to budget at Sub Project.');
    const steps: any[] | undefined = Array.isArray(dto.steps) ? dto.steps : undefined;
    if (steps) {
      if (!steps.some((s) => s.isActive !== false)) throw new BadRequestException('The approval chain needs at least one step.');
      for (const s of steps) {
        if (!STEP_RULES[s.rule]) throw new BadRequestException(`"${s.rule}" is not a step the chain can take.`);
        if (s.rule === 'position' && !s.positionId) throw new BadRequestException('A "named position" step says which position.');
        if (s.rule === 'person' && !s.employeeId) throw new BadRequestException('A "named person" step says who.');
      }
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`INSERT INTO property.budget_setting (id) VALUES (true) ON CONFLICT (id) DO NOTHING`);
      await c.query(`UPDATE property.budget_setting SET use_cost_centre=$1, use_account=$2, use_project=$3, use_sub_project=$4, allow_nominee=$5, rao_name=$6, rao_title=$7, updated_by=$8, updated_at=now() WHERE id`,
        [segs.useCostCentre, segs.useAccount, segs.useProject, segs.useSubProject, b('allowNominee', cur.allowNominee),
         dto.raoName !== undefined ? (String(dto.raoName || '').trim() || null) : cur.raoName, String(dto.raoTitle ?? cur.raoTitle ?? '').trim() || 'Responsible Accounting Officer', user]);
      if (steps) {
        const keep: string[] = [];
        let i = 1;
        for (const s of steps) {
          const vals = [i++, s.rule, s.rule === 'position' ? s.positionId : null, s.rule === 'person' ? s.employeeId : null, String(s.label || '').trim() || STEP_RULES[s.rule], s.isActive !== false, user];
          if (s.id) { await c.query(`UPDATE property.budget_approval_step SET sort_order=$2, rule=$3, position_id=$4, employee_id=$5, label=$6, is_active=$7, updated_by=$8 WHERE id=$1`, [s.id, ...vals]); keep.push(s.id); }
          else keep.push((await c.query(`INSERT INTO property.budget_approval_step (sort_order, rule, position_id, employee_id, label, is_active, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, vals)).rows[0].id);
        }
        /* A step taken out of the chain is switched off, not deleted: a review in
           flight still names it. */
        await c.query(`UPDATE property.budget_approval_step SET is_active=false, updated_by=$2 WHERE NOT (id = ANY($1::uuid[]))`, [keep, user]);
      }
    });
    return this.settings(council);
  }

  /* ---- which statement line each account is reported on ------------------------------ */
  async qbrsLines(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT id, code, name, account_type, wa_nature, qbrs_line, fund FROM property.gl_account WHERE account_type IN ('income','expense') AND COALESCE(is_active, true) ORDER BY code`)
      .catch(() => this.tenant.query<any>(council, `SELECT id, code, name, account_type, wa_nature, qbrs_line, fund FROM property.gl_account WHERE account_type IN ('income','expense') ORDER BY code`));
    const all = [...QBRS_INCOME, ...QBRS_EXPENSE];
    return { lines: { income: QBRS_INCOME.map(([code, label]) => ({ code, label })), expense: QBRS_EXPENSE.map(([code, label]) => ({ code, label })) },
      accounts: rows.map((a) => { const line = qbrsLineOf(a); return { id: a.id, code: a.code, name: a.name, type: a.account_type, fund: fundOf(a.fund), line, lineLabel: all.find((l) => l[0] === line)?.[1] || line, set: !!a.qbrs_line }; }) };
  }
  async saveQbrsLine(council: string, user: string | null, accountId: string, line: string | null) {
    const [a] = await this.tenant.query<any>(council, `SELECT account_type FROM property.gl_account WHERE id=$1`, [accountId]);
    if (!a) throw new NotFoundException('There is no such account.');
    const okList = (a.account_type === 'income' ? QBRS_INCOME : QBRS_EXPENSE).map((l) => l[0]);
    if (line && line !== 'not_reported' && !okList.includes(line)) throw new BadRequestException(`That line is not an ${a.account_type} line of the statement.`);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.gl_account SET qbrs_line=$2 WHERE id=$1`, [accountId, line || null]));
    return { id: accountId, line: line || null };
  }

  /* ---- the worksheet --------------------------------------------------------------- */
  /** The version's lines grouped by the parts of the account number that are on,
   *  with the twelve periods, subtotals at each level and the totals. A row that
   *  is a single line can be edited in place. Amounts are a net cost: income is
   *  negative. */
  async worksheet(council: string, who: BudgetWho, versionId: string, q: any = {}) {
    const v = await this.budget.getVersion(council, who, versionId, q);
    const st = await this.settings(council);
    const want = (k: Seg, d: boolean) => (q[k] === undefined ? d : q[k] === 'true' || q[k] === '1' || q[k] === true);
    const on: Record<Seg, boolean> = { costCentre: want('costCentre', st.useCostCentre), account: want('account', st.useAccount), project: want('project', st.useProject), subProject: want('subProject', st.useSubProject) };
    if (!on.project) on.subProject = false;
    const segs = SEGMENTS.filter((s) => on[s]);
    if (!segs.length) throw new BadRequestException('Switch on at least one part of the account number.');
    const per = await this.periods(council, v.financialYearId);
    const ccs = await this.tenant.query<any>(council, `SELECT id, code, name FROM property.gl_cost_centre`);
    const ccBy = new Map(ccs.map((c) => [c.id, c]));
    const part = (l: any, s: Seg) => s === 'costCentre' ? { code: ccBy.get(l.costCentreId)?.code || '0000', name: ccBy.get(l.costCentreId)?.name || 'No cost centre' }
      : s === 'account' ? { code: l.accountCode, name: l.accountName } : s === 'project' ? { code: l.projectCode || '0000', name: l.projectName || 'No project' } : { code: l.subProjectCode || '0000', name: l.subProjectName || 'Not split' };
    const rows = new Map<string, any>();
    const totals = { income: Array(12).fill(0), expense: Array(12).fill(0), capital: Array(12).fill(0) };
    for (const l of v.lines) {
      const sgn = l.accountType === 'income' ? -1 : 1;
      const parts = segs.map((s) => part(l, s));
      const key = parts.map((p) => p.code).join('-');
      const row = rows.get(key) || { key, parts, months: Array(12).fill(0), total: 0, lineIds: [] as string[], types: new Set<string>(), basis: l.basis, line: null as any };
      row.months = row.months.map((x: number, i: number) => r2(x + sgn * (l.months[i] || 0)));
      row.total = r2(row.total + sgn * l.amount); row.lineIds.push(l.id); row.types.add(l.accountType); row.line = l;
      rows.set(key, row);
      const t = l.accountType === 'income' ? totals.income : l.accountType === 'expense' ? totals.expense : totals.capital;
      l.months.forEach((m: number, i: number) => { t[i] = r2(t[i] + m); });
    }
    const list = [...rows.values()].sort((a, b) => a.key.localeCompare(b.key)).map((r) => {
      const single = r.lineIds.length === 1;
      return { key: r.key, parts: r.parts, months: r.months, total: r.total, lines: r.lineIds.length,
        editable: single && v.status === 'open' && r.line.basis !== 'zero_based',
        lineId: single ? r.lineIds[0] : null, accountString: single ? r.line.accountString : null, type: r.types.size === 1 ? [...r.types][0] : 'mixed',
        why: single ? (r.line.basis === 'zero_based' ? 'Built from its workings: change the workings on the Lines tab.' : v.status !== 'open' ? 'The version is locked.' : null) : `${r.lineIds.length} lines are added together here: switch on more parts of the account number to change one.` };
    });
    /* Subtotals at every level but the last: each prefix of the key. */
    const subtotals: any[] = [];
    for (let depth = 1; depth < segs.length; depth++) {
      const g = new Map<string, any>();
      for (const r of list) {
        const k = r.parts.slice(0, depth).map((p: any) => p.code).join('-');
        const s = g.get(k) || { key: k, depth, segment: segs[depth - 1], code: r.parts[depth - 1].code, name: r.parts[depth - 1].name, months: Array(12).fill(0), total: 0 };
        s.months = s.months.map((x: number, i: number) => r2(x + r.months[i])); s.total = r2(s.total + r.total); g.set(k, s);
      }
      subtotals.push(...g.values());
    }
    const sum = (a: number[]) => r2(a.reduce((t, x) => t + x, 0));
    return {
      version: { id: v.id, code: v.code, name: v.name, status: v.status, financialYear: v.financialYear, scope: v.scope },
      segments: on, order: segs, periods: per.periods, periodLabels: per.labels, periodSource: per.source, rows: list, subtotals,
      totals: { income: { months: totals.income, total: sum(totals.income) }, expense: { months: totals.expense, total: sum(totals.expense) },
        netCost: { months: totals.expense.map((x, i) => r2(x - totals.income[i])), total: r2(sum(totals.expense) - sum(totals.income)) }, capital: { months: totals.capital, total: sum(totals.capital) } },
    };
  }
  /* ---- Budget vs actual, and My Budget (build 52, Changes v15) ----------------------
     The same version, the same parts of the account number, the same periods
     and the same scope as Budget Preparation, with the actual from the ledger to
     the end of a period, what is committed on open orders, what is left and the
     variance. Amounts are a net cost: income is negative, so a positive variance
     is favourable (less spent, or more earned, than budgeted to date). */
  async pickVersion(council: string, yearId: string) {
    const [v] = await this.tenant.query<any>(council,
      `SELECT id, name, kind FROM property.budget_version WHERE financial_year_id=$1 AND round='budget'
        ORDER BY (pushed_at IS NOT NULL) DESC, CASE kind WHEN 'revised' THEN 1 WHEN 'mid_year' THEN 2 WHEN 'adopted' THEN 3 ELSE 4 END, created_at DESC LIMIT 1`, [yearId]);
    return v || null;
  }
  async budgetActual(council: string, who: BudgetWho, q: any = {}) {
    let yearId = q.financialYearId;
    if (!yearId) yearId = (await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0]?.id;
    if (!yearId) throw new BadRequestException('There is no current financial year.');
    const versions = await this.tenant.query<any>(council, `SELECT id, code, name, kind, status, (pushed_at IS NOT NULL) AS pushed FROM property.budget_version WHERE financial_year_id=$1 AND round='budget' ORDER BY created_at`, [yearId]);
    const v = q.versionId ? versions.find((x) => x.id === q.versionId) : await this.pickVersion(council, yearId);
    const per = await this.periods(council, yearId);
    const today = new Date().toISOString().slice(0, 10);
    let toPeriod = Number(q.toPeriod);
    if (!(toPeriod >= 1 && toPeriod <= 12)) { const i = per.periods.findIndex((p: any) => today >= p.startDate && today <= p.endDate); toPeriod = i >= 0 ? i + 1 : (today > per.periods[11].endDate ? 12 : 1); }
    const asAt = per.periods[toPeriod - 1].endDate;
    const st = await this.settings(council);
    const want = (k: Seg, d: boolean) => (q[k] === undefined ? d : q[k] === 'true' || q[k] === '1' || q[k] === true);
    const on: Record<Seg, boolean> = { costCentre: want('costCentre', st.useCostCentre), account: want('account', true), project: want('project', st.useProject), subProject: want('subProject', st.useSubProject) };
    if (!on.project) on.subProject = false;
    const segs = SEGMENTS.filter((x) => on[x]);
    if (!segs.length) throw new BadRequestException('Switch on at least one part of the account number.');
    const sc = await this.budget.scope(council, who);
    const lines = v ? (await this.budget.getVersion(council, who, v.id)).lines : [];
    const key4 = (a: any, cc: any, p: any, sp: any) => `${a}|${cc || ''}|${p || ''}|${sp || ''}`;
    const approved = new Map((v ? await this.tenant.query<any>(council,
      `SELECT x.account_id, x.cost_centre_id, x.project_id, x.sub_project_id, sum(x.amount) AS amt FROM property.budget_variation x
         LEFT JOIN property.held_change h ON h.kind='budget_variation' AND h.record_id=x.id
        WHERE x.version_id=$1 AND (x.status='approved' OR h.status='applied') GROUP BY 1,2,3,4`, [v.id]) : []).map((r) => [key4(r.account_id, r.cost_centre_id, r.project_id, r.sub_project_id), Number(r.amt)]));
    const act = await this.tenant.query<any>(council,
      `SELECT e.account_id, e.cost_centre_id, e.project_id, e.sub_project_id, sum(CASE WHEN a.normal_side='credit' THEN e.credit - e.debit ELSE e.debit - e.credit END) AS amt
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE j.financial_year_id=$1 AND j.status<>'draft' AND j.journal_date <= $2::date
          /* Build 52: income and expense, and capital: an asset account only where
             the money is on a project or the budget has a line on that account. Cash,
             investments and debtors are balances, not spending against a budget. */
          AND (a.account_type IN ('income','expense') OR (a.account_type='asset' AND (e.project_id IS NOT NULL OR e.account_id = ANY($4::uuid[]))))
          AND ($3::uuid[] IS NULL OR e.cost_centre_id = ANY($3::uuid[])) GROUP BY 1,2,3,4`, [yearId, asAt, sc, [...new Set(lines.map((l: any) => l.accountId).filter(Boolean))]]);
    const com = await this.tenant.query<any>(council,
      `SELECT m.account_id, COALESCE(m.cost_centre_id, pl.cost_centre_id, jb.cost_centre_id) AS cost_centre_id, COALESCE(m.project_id, pl.project_id) AS project_id, COALESCE(m.sub_project_id, pl.sub_project_id) AS sub_project_id, sum(m.amount) AS amt
         FROM property.gl_commitment m LEFT JOIN property.purchase_order_line pl ON pl.id=m.purchase_order_line_id LEFT JOIN property.job jb ON jb.id=m.job_id
        WHERE m.status='open' AND (m.financial_year_id=$1 OR m.financial_year_id IS NULL) GROUP BY 1,2,3,4`, [yearId]);
    const accounts = new Map((await this.tenant.query<any>(council, `SELECT id, code, name, account_type FROM property.gl_account`)).map((a) => [a.id, a]));
    const ccs = new Map((await this.tenant.query<any>(council, `SELECT id, code, name FROM property.gl_cost_centre`)).map((c) => [c.id, c]));
    const projs = new Map((await this.tenant.query<any>(council, `SELECT id, code, name FROM property.gl_project`)).map((c) => [c.id, c]));
    const subs = new Map((await this.tenant.query<any>(council, `SELECT id, code, name FROM property.gl_sub_project`)).map((c) => [c.id, c]));
    type Acc = { budgetYtd: number; annual: number; original: number; actual: number; committed: number };
    const cells = new Map<string, { k: { a: string; cc: string | null; p: string | null; sp: string | null }; v: Acc }>();
    const cell = (a: string, cc: any, p: any, sp: any) => { const k = key4(a, cc, p, sp); let c = cells.get(k); if (!c) { c = { k: { a, cc: cc || null, p: p || null, sp: sp || null }, v: { budgetYtd: 0, annual: 0, original: 0, actual: 0, committed: 0 } }; cells.set(k, c); } return c; };
    for (const l of lines) {
      const c = cell(l.accountId, l.costCentreId, l.projectId, l.subProjectId);
      c.v.annual = r2(c.v.annual + Number(l.amount));
      c.v.budgetYtd = r2(c.v.budgetYtd + l.months.slice(0, toPeriod).reduce((t: number, m: number) => t + Number(m || 0), 0));
    }
    for (const c of cells.values()) c.v.original = r2(c.v.annual - (approved.get(key4(c.k.a, c.k.cc, c.k.p, c.k.sp)) || 0));
    for (const r of act) { if (!accounts.has(r.account_id)) continue; const c = cell(r.account_id, r.cost_centre_id, r.project_id, r.sub_project_id); c.v.actual = r2(c.v.actual + Number(r.amt)); }
    for (const r of com) { if (!r.account_id || !accounts.has(r.account_id)) continue; if (sc !== null && (!r.cost_centre_id || !sc.includes(r.cost_centre_id))) continue; const c = cell(r.account_id, r.cost_centre_id, r.project_id, r.sub_project_id); c.v.committed = r2(c.v.committed + Number(r.amt)); }
    const part = (c: any, sg: Seg) => sg === 'costCentre' ? { code: ccs.get(c.k.cc)?.code || '0000', name: ccs.get(c.k.cc)?.name || 'No cost centre' }
      : sg === 'account' ? { code: accounts.get(c.k.a)?.code, name: accounts.get(c.k.a)?.name } : sg === 'project' ? { code: projs.get(c.k.p)?.code || '0000', name: projs.get(c.k.p)?.name || 'No project' } : { code: subs.get(c.k.sp)?.code || '0000', name: subs.get(c.k.sp)?.name || 'Not split' };
    const rows = new Map<string, any>();
    const tot = { income: { budgetYtd: 0, annual: 0, actual: 0, committed: 0 }, expense: { budgetYtd: 0, annual: 0, actual: 0, committed: 0 }, capital: { budgetYtd: 0, annual: 0, actual: 0, committed: 0 } };
    for (const c of cells.values()) {
      const a = accounts.get(c.k.a); if (!a) continue;
      const sgn = a.account_type === 'income' ? -1 : 1;
      const parts = segs.map((x) => part(c, x));
      const key = parts.map((p) => p.code).join('-');
      const r = rows.get(key) || { key, parts, type: a.account_type, budgetYtd: 0, annual: 0, original: 0, actual: 0, committed: 0, accountId: c.k.a, costCentreId: c.k.cc, lines: 0 };
      if (r.type !== a.account_type) r.type = 'mixed';
      r.budgetYtd = r2(r.budgetYtd + sgn * c.v.budgetYtd); r.annual = r2(r.annual + sgn * c.v.annual); r.original = r2(r.original + sgn * c.v.original);
      r.actual = r2(r.actual + sgn * c.v.actual); r.committed = r2(r.committed + sgn * c.v.committed); r.lines++;
      if (r.accountId !== c.k.a) r.accountId = null; if (r.costCentreId !== c.k.cc) r.costCentreId = null;
      rows.set(key, r);
      const t = a.account_type === 'income' ? tot.income : a.account_type === 'expense' ? tot.expense : tot.capital;
      t.budgetYtd = r2(t.budgetYtd + c.v.budgetYtd); t.annual = r2(t.annual + c.v.annual); t.actual = r2(t.actual + c.v.actual); t.committed = r2(t.committed + c.v.committed);
    }
    const fin = (r: any) => ({ ...r, available: r2(r.annual - r.actual - r.committed), variance: r2(r.budgetYtd - r.actual), variancePct: r.budgetYtd ? r2(((r.budgetYtd - r.actual) / Math.abs(r.budgetYtd)) * 100) : null, usedPct: r.annual ? r2(((r.actual + r.committed) / Math.abs(r.annual)) * 100) : null });
    const list = [...rows.values()].filter((r) => r.annual || r.actual || r.committed || r.budgetYtd).sort((a, b) => a.key.localeCompare(b.key)).map(fin);
    const subtotals: any[] = [];
    for (let depth = 1; depth < segs.length; depth++) {
      const g = new Map<string, any>();
      for (const r of list) {
        const k = r.parts.slice(0, depth).map((p: any) => p.code).join('-');
        const x = g.get(k) || { key: k, depth, segment: segs[depth - 1], code: r.parts[depth - 1].code, name: r.parts[depth - 1].name, budgetYtd: 0, annual: 0, original: 0, actual: 0, committed: 0 };
        for (const f of ['budgetYtd', 'annual', 'original', 'actual', 'committed']) x[f] = r2(x[f] + r[f]);
        g.set(k, x);
      }
      subtotals.push(...[...g.values()].map(fin));
    }
    const net = { budgetYtd: r2(tot.expense.budgetYtd - tot.income.budgetYtd), annual: r2(tot.expense.annual - tot.income.annual), actual: r2(tot.expense.actual - tot.income.actual), committed: r2(tot.expense.committed - tot.income.committed) };
    return {
      financialYearId: yearId, version: v ? { id: v.id, name: v.name, kind: v.kind } : null, versions, scope: sc === null ? 'all' : 'mine',
      periods: per.periods, periodLabels: per.labels, toPeriod, asAt, segments: on, order: segs, rows: list, subtotals,
      totals: { income: fin({ ...tot.income, original: 0 }), expense: fin({ ...tot.expense, original: 0 }), netCost: fin({ ...net, original: 0 }), capital: fin({ ...tot.capital, original: 0 }) },
    };
  }

  /** One cell of the worksheet: a single line's twelve periods, in the line's own sign. */
  async saveWorksheetLine(council: string, who: BudgetWho, lineId: string, dto: any) {
    const [l] = await this.tenant.query<any>(council, `SELECT l.*, a.account_type FROM property.budget_line l JOIN property.gl_account a ON a.id=l.account_id WHERE l.id=$1`, [lineId]);
    if (!l) throw new NotFoundException('There is no such budget line.');
    if (l.basis === 'zero_based') throw new BadRequestException('This line is built from its workings: change the workings on the Lines tab.');
    if (!Array.isArray(dto.months) || dto.months.length !== 12) throw new BadRequestException('Give all twelve periods.');
    const sgn = l.account_type === 'income' && dto.netCost ? -1 : 1;
    const months = dto.months.map((m: any) => r2(Number(m) * sgn));
    if (months.some((m: number) => !Number.isFinite(m))) throw new BadRequestException('Each period is an amount.');
    return this.budget.saveLine(council, who, l.version_id, { id: l.id, accountId: l.account_id, costCentreId: l.cost_centre_id, projectId: l.project_id, subProjectId: l.sub_project_id,
      jobId: l.job_id, description: l.description, basis: 'incremental', phasingProfileId: l.phasing_profile_id, months });
  }

  /* ---- review rounds --------------------------------------------------------------- */
  async rounds(council: string, versionId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.reference, r.review_kind AS "reviewKind", r.quarter, r.period_no AS "periodNo", r.name, r.opens_on::text AS "opensOn", r.closes_on::text AS "closesOn", r.status,
              r.resolution_ref AS "resolutionRef", r.resolution_date::text AS "resolutionDate", r.rao_position AS "raoPosition",
              (SELECT count(*)::int FROM property.budget_variation v WHERE v.review_round_id=r.id AND v.status <> 'withdrawn') AS variations,
              (SELECT count(*)::int FROM property.budget_review_submission s WHERE s.round_id=r.id) AS submissions,
              (SELECT count(*)::int FROM property.budget_review_submission s WHERE s.round_id=r.id AND s.status='approved') AS approved
         FROM property.budget_review_round r WHERE r.version_id=$1 ORDER BY COALESCE(r.quarter, 0), COALESCE(r.period_no, 0), r.created_at`, [versionId]);
    return rows;
  }
  async createRound(council: string, user: string | null, versionId: string, dto: any) {
    const kind = ['monthly', 'quarterly', 'annual'].includes(dto.reviewKind) ? dto.reviewKind : 'quarterly';
    const quarter = kind === 'quarterly' ? Number(dto.quarter) : null;
    if (kind === 'quarterly' && !(quarter! >= 1 && quarter! <= 4)) throw new BadRequestException('Say which quarter, 1 to 4.');
    const periodNo = kind === 'monthly' ? Number(dto.periodNo) : null;
    if (kind === 'monthly' && !(periodNo! >= 1 && periodNo! <= 12)) throw new BadRequestException('Say which period, 1 to 12.');
    return this.tenant.withUser(council, user, async (c) => {
      const v = (await c.query(`SELECT v.id, v.round, v.name, fy.code AS fy FROM property.budget_version v JOIN property.financial_year fy ON fy.id=v.financial_year_id WHERE v.id=$1`, [versionId])).rows[0];
      if (!v) throw new NotFoundException('There is no such budget version.');
      if (v.round !== 'budget') throw new BadRequestException('A review is of a budget, not a forecast.');
      const ref = (await c.query(`SELECT meta.next_ref('seq_budget_review','BR-',4) AS r`)).rows[0].r;
      const name = String(dto.name || '').trim() || (kind === 'quarterly' ? `Q${quarter} review ${v.fy}` : kind === 'monthly' ? `Period ${periodNo} review ${v.fy}` : `Annual review ${v.fy}`);
      const id = (await c.query(`INSERT INTO property.budget_review_round (reference, version_id, review_kind, quarter, period_no, name, opens_on, closes_on, notes, created_by)
                                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [ref, versionId, kind, quarter, periodNo, name, dto.opensOn || null, dto.closesOn || null, dto.notes || null, user]).catch((e: any) => {
          if (e?.code === '23505') throw new ConflictException('There is already a review for that period of this version.'); throw e; })).rows[0].id;
      return { id, reference: ref, name };
    });
  }
  async updateRound(council: string, user: string | null, id: string, dto: any) {
    const allowed = ['open', 'closed', 'reported', 'resolved'];
    if (dto.status && !allowed.includes(dto.status)) throw new BadRequestException('A review is open, closed, reported or resolved.');
    if (dto.status === 'resolved' && !String(dto.resolutionRef || '').trim()) {
      const [r] = await this.tenant.query<any>(council, `SELECT resolution_ref FROM property.budget_review_round WHERE id=$1`, [id]);
      if (!r?.resolution_ref) throw new BadRequestException('Record the council\'s resolution (its number or minute reference) to mark the review resolved.');
    }
    if (dto.raoPosition && !['satisfactory', 'unsatisfactory'].includes(dto.raoPosition)) throw new BadRequestException('The Responsible Accounting Officer finds the position satisfactory or unsatisfactory.');
    if (dto.raoPosition === 'unsatisfactory' && !String(dto.raoRecommendations || '').trim()) throw new BadRequestException('An unsatisfactory position comes with the recommendations for remedial action.');
    const map: Record<string, string> = { name: 'name', opensOn: 'opens_on', closesOn: 'closes_on', status: 'status', raoPosition: 'rao_position', raoStatement: 'rao_statement', raoRecommendations: 'rao_recommendations',
      raoSignedBy: 'rao_signed_by', raoSignedAt: 'rao_signed_at', resolutionRef: 'resolution_ref', resolutionDate: 'resolution_date', notes: 'notes' };
    const sets: string[] = []; const vals: any[] = [id];
    for (const [k, col] of Object.entries(map)) if (dto[k] !== undefined) { vals.push(dto[k] === '' ? null : dto[k]); sets.push(`${col}=$${vals.length}`); }
    if (!sets.length) return this.round(council, id);
    await this.tenant.withUser(council, user, async (c) => {
      const n = await c.query(`UPDATE property.budget_review_round SET ${sets.join(', ')}, updated_at=now() WHERE id=$1`, vals);
      if (!n.rowCount) throw new NotFoundException('There is no such review.');
    });
    return this.round(council, id);
  }
  async round(council: string, id: string, who?: BudgetWho) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT r.id, r.reference, r.version_id AS "versionId", r.review_kind AS "reviewKind", r.quarter, r.period_no AS "periodNo", r.name, r.opens_on::text AS "opensOn", r.closes_on::text AS "closesOn",
              r.status, r.rao_position AS "raoPosition", r.rao_statement AS "raoStatement", r.rao_recommendations AS "raoRecommendations", r.rao_signed_by AS "raoSignedBy",
              r.rao_signed_at::text AS "raoSignedAt", r.resolution_ref AS "resolutionRef", r.resolution_date::text AS "resolutionDate", r.notes, v.name AS "versionName", fy.code AS "financialYear"
         FROM property.budget_review_round r JOIN property.budget_version v ON v.id=r.version_id JOIN property.financial_year fy ON fy.id=v.financial_year_id WHERE r.id=$1`, [id]);
    if (!r) throw new NotFoundException('There is no such review.');
    const sc = who ? await this.budget.scope(council, who) : null;
    const subs = await this.tenant.query<any>(council,
      `SELECT s.id, s.cost_centre_id AS "costCentreId", cc.code AS "costCentre", cc.name AS "costCentreName", s.status, s.current_step AS "currentStep", s.step_count AS "stepCount",
              s.comment, s.submitted_at AS "submittedAt", s.decided_at AS "decidedAt", u.display_name AS "submittedBy",
              COALESCE((SELECT json_agg(json_build_object('stepNo', t.step_no, 'label', t.label, 'rule', t.rule, 'position', p.title,
                   'holder', (SELECT NULLIF(trim(COALESCE(e.first_name,'') || ' ' || COALESCE(e.last_name,'')), '') FROM property.employee e WHERE e.position_id=t.position_id AND e.status <> 'terminated' LIMIT 1),
                   'status', t.status, 'approvalReference', ar.reference, 'decidedAt', t.decided_at) ORDER BY t.step_no)
                 FROM property.budget_review_step t LEFT JOIN property.position p ON p.id=t.position_id LEFT JOIN property.approval_request ar ON ar.id=t.approval_id WHERE t.submission_id=s.id), '[]'::json) AS steps
         FROM property.budget_review_submission s JOIN property.gl_cost_centre cc ON cc.id=s.cost_centre_id LEFT JOIN platform.app_user u ON u.id=s.submitted_by
        WHERE s.round_id=$1 AND ($2::uuid[] IS NULL OR s.cost_centre_id = ANY($2::uuid[])) ORDER BY cc.code`, [id, sc]);
    const vars = await this.tenant.query<any>(council,
      `SELECT v.id, v.reference, v.amount, v.reason, v.comment, v.status, v.cost_centre_id AS "costCentreId", cc.code AS "costCentre", cc.name AS "costCentreName", a.name AS "accountName", a.account_type AS "accountType",
              property.gl_account_string(v.cost_centre_id, v.account_id, v.project_id, v.sub_project_id) AS "accountString", u.display_name AS "requestedBy", v.requested_at AS "requestedAt"
         FROM property.budget_variation v JOIN property.gl_cost_centre cc ON cc.id=v.cost_centre_id JOIN property.gl_account a ON a.id=v.account_id LEFT JOIN platform.app_user u ON u.id=v.requested_by
        WHERE v.review_round_id=$1 AND ($2::uuid[] IS NULL OR v.cost_centre_id = ANY($2::uuid[])) ORDER BY cc.code, v.requested_at`, [id, sc]);
    return { ...r, submissions: subs, variations: vars.map((x) => ({ ...x, amount: r2(x.amount), favourable: favourable(x.accountType, Number(x.amount)) })) };
  }
  /** A variation asked for inside a review round waits in the round: it goes up
   *  the chain with its cost centre's review, not on its own. */
  async addRoundVariation(council: string, who: BudgetWho, roundId: string, dto: any) {
    const [r] = await this.tenant.query<any>(council, `SELECT id, version_id, status, review_kind, quarter, period_no, name FROM property.budget_review_round WHERE id=$1`, [roundId]);
    if (!r) throw new NotFoundException('There is no such review.');
    if (r.status !== 'open') throw new ConflictException(`${r.name} is ${r.status}: variations are added while a review is open.`);
    return this.budget.requestVariation(council, who, r.version_id, { ...dto, reviewKind: r.review_kind, reviewPeriod: r.quarter ? `Q${r.quarter}` : r.period_no ? `Period ${r.period_no}` : 'Annual', reviewRoundId: r.id });
  }
  async withdrawRoundVariation(council: string, who: BudgetWho, variationId: string) {
    const [v] = await this.tenant.query<any>(council, `SELECT v.id, v.status, v.cost_centre_id, v.review_round_id, v.requested_by FROM property.budget_variation v WHERE v.id=$1`, [variationId]);
    if (!v || !v.review_round_id) throw new NotFoundException('There is no such variation in a review.');
    if (v.status !== 'pending') throw new ConflictException('Only a variation that has not been decided can be taken out.');
    const sc = await this.budget.scope(council, who);
    if (sc !== null && !sc.includes(v.cost_centre_id)) throw new ForbiddenException('That variation is for a cost centre you are not responsible for.');
    const [s] = await this.tenant.query<any>(council, `SELECT status FROM property.budget_review_submission WHERE round_id=$1 AND cost_centre_id=$2`, [v.review_round_id, v.cost_centre_id]);
    if (s && s.status === 'submitted') throw new ConflictException('This cost centre\'s review is with its approvers: it can be changed once it is returned or declined.');
    await this.tenant.withUser(council, who.id, (c) => c.query(`UPDATE property.budget_variation SET status='withdrawn', decided_at=now() WHERE id=$1`, [variationId]));
    return { withdrawn: true };
  }

  /** Who a cost centre's review goes to, step by step, before it is sent. */
  async previewChain(council: string, who: BudgetWho, roundId: string, ccId: string, nomineeEmployeeId?: string | null) {
    return this.tenant.withUser(council, who.id, (c) => this.buildChain(c, who.id, ccId, nomineeEmployeeId || null));
  }
  private async buildChain(c: any, userId: string | null, ccId: string, nomineeEmployeeId: string | null) {
    const cc = (await c.query(`SELECT id, code, name, org_unit_id FROM property.gl_cost_centre WHERE id=$1`, [ccId])).rows[0];
    if (!cc) throw new NotFoundException('There is no such cost centre.');
    const mine = (await c.query(`SELECT id, position_id::text AS p FROM property.employee WHERE app_user_id=$1 AND status <> 'terminated' LIMIT 1`, [userId])).rows[0] || null;
    const cfg = (await c.query(`SELECT allow_nominee FROM property.budget_setting WHERE id`)).rows[0] || { allow_nominee: true };
    const steps = (await c.query(`SELECT id, rule, label, position_id::text AS position_id, employee_id FROM property.budget_approval_step WHERE is_active ORDER BY sort_order, created_at`)).rows;
    const one = async (sql: string, args: any[]) => (await c.query(sql, args)).rows[0]?.p || null;
    const out: Array<{ rule: string; label: string; positionId: string; nomineeEmployeeId?: string | null }> = [];
    const notes: string[] = [];
    if (nomineeEmployeeId) {
      if (!cfg.allow_nominee) throw new BadRequestException('Your council does not send budget reviews to a nominated person. Budget Settings can allow it.');
      const np = (await c.query(`SELECT position_id::text AS p, NULLIF(trim(COALESCE(first_name,'') || ' ' || COALESCE(last_name,'')), '') AS n FROM property.employee WHERE id=$1 AND status <> 'terminated'`, [nomineeEmployeeId])).rows[0];
      if (!np?.p) throw new BadRequestException('The nominated person has no position, so the review cannot be routed to them.');
      out.push({ rule: 'nominee', label: `Nominated: ${np.n || 'the person you chose'}`, positionId: np.p, nomineeEmployeeId });
    }
    let last: string | null = mine?.p || null;
    for (const s of steps) {
      let p: string | null = null;
      if (s.rule === 'unit_manager') p = cc.org_unit_id ? await one(`SELECT property.unit_manager_position($1)::text AS p`, [cc.org_unit_id]) : (mine?.p ? await one(`SELECT property.structure_up(NULL, $1)::text AS p`, [mine.p]) : null);
      else if (s.rule === 'next_up') p = last ? await one(`SELECT property.structure_up(NULL, $1)::text AS p`, [last]) : null;
      else if (s.rule === 'directorate_head') p = cc.org_unit_id ? await one(`SELECT property.budget_directorate_head($1)::text AS p`, [cc.org_unit_id]) : null;
      else if (s.rule === 'executive') p = cc.org_unit_id ? await one(`SELECT property.budget_executive_head($1)::text AS p`, [cc.org_unit_id]) : null;
      else if (s.rule === 'position') p = s.position_id;
      else if (s.rule === 'person') p = await one(`SELECT position_id::text AS p FROM property.employee WHERE id=$1 AND status <> 'terminated'`, [s.employee_id]);
      if (!p) { notes.push(`${s.label || STEP_RULES[s.rule]}: nobody fills it for cost centre ${cc.code}, so it is skipped.`); continue; }
      /* Nobody approves their own review, and the same person is not asked twice. */
      if (mine?.p && p === mine.p) { notes.push(`${s.label || STEP_RULES[s.rule]}: that is you, so it is skipped.`); last = p; continue; }
      if (out.some((o) => o.positionId === p)) { last = p; continue; }
      out.push({ rule: s.rule, label: s.label || STEP_RULES[s.rule], positionId: p }); last = p;
    }
    const titles = out.length ? (await c.query(`SELECT p.id::text AS id, p.title, (SELECT NULLIF(trim(COALESCE(e.first_name,'') || ' ' || COALESCE(e.last_name,'')), '') FROM property.employee e WHERE e.position_id=p.id AND e.status <> 'terminated' LIMIT 1) AS holder
                                              FROM property.position p WHERE p.id = ANY($1::uuid[])`, [out.map((o) => o.positionId)])).rows : [];
    const t = new Map(titles.map((x: any) => [x.id, x]));
    if (!cc.org_unit_id) notes.push(`Cost centre ${cc.code} is not linked to an Org Structure unit, so the unit and directorate steps cannot be found. Finance links it in Budgets, Responsibility.`);
    return { costCentre: `${cc.code} ${cc.name}`, requesterEmployeeId: mine?.id || null,
      steps: out.map((o, i) => ({ stepNo: i + 1, ...o, position: (t.get(o.positionId) as any)?.title || null, holder: (t.get(o.positionId) as any)?.holder || null })), notes };
  }
  /** A cost centre's review goes up the chain. */
  async submitRound(council: string, who: BudgetWho, roundId: string, ccId: string, dto: any = {}) {
    const sc = await this.budget.scope(council, who);
    if (sc !== null && !sc.includes(ccId)) throw new ForbiddenException('You submit the review only for the cost centres you are responsible for.');
    let mail: any[] = [];
    const out = await this.tenant.withUser(council, who.id, async (c) => {
      const r = (await c.query(`SELECT r.*, v.name AS version_name FROM property.budget_review_round r JOIN property.budget_version v ON v.id=r.version_id WHERE r.id=$1 FOR UPDATE OF r`, [roundId])).rows[0];
      if (!r) throw new NotFoundException('There is no such review.');
      if (r.status !== 'open') throw new ConflictException(`${r.name} is ${r.status}: reviews are submitted while it is open.`);
      const old = (await c.query(`SELECT id, status FROM property.budget_review_submission WHERE round_id=$1 AND cost_centre_id=$2`, [roundId, ccId])).rows[0];
      if (old && ['submitted', 'approved'].includes(old.status)) throw new ConflictException(`This cost centre's review is already ${old.status}.`);
      const chain = await this.buildChain(c, who.id, ccId, dto.nomineeEmployeeId || null);
      if (!chain.steps.length) throw new BadRequestException(`Nobody could be found to approve this review. ${chain.notes.join(' ')}`.trim());
      if (!chain.requesterEmployeeId) throw new BadRequestException('Your sign-in is not linked to a staff profile, so the review has nowhere to be routed from. Ask an administrator to link your account to your employee record (People, Staff).');
      const vars = (await c.query(`SELECT count(*)::int AS n, COALESCE(sum(amount),0) AS net FROM property.budget_variation WHERE review_round_id=$1 AND cost_centre_id=$2 AND status='pending'`, [roundId, ccId])).rows[0];
      let sid: string;
      if (old) {
        sid = old.id;
        await c.query(`UPDATE property.budget_review_submission SET status='submitted', current_step=1, step_count=$2, nominee_employee_id=$3, comment=$4, submitted_by=$5, submitted_at=now(), decided_at=NULL WHERE id=$1`,
          [sid, chain.steps.length, dto.nomineeEmployeeId || null, dto.comment || null, who.id]);
        await c.query(`UPDATE property.budget_review_step SET status='skipped' WHERE submission_id=$1 AND status IN ('waiting','pending')`, [sid]);
        const base = (await c.query(`SELECT COALESCE(max(step_no),0)::int AS m FROM property.budget_review_step WHERE submission_id=$1`, [sid])).rows[0].m;
        await c.query(`UPDATE property.budget_review_step SET step_no = step_no + $2 + 100 WHERE submission_id=$1`, [sid, base]);
      } else {
        sid = (await c.query(`INSERT INTO property.budget_review_submission (round_id, cost_centre_id, status, current_step, step_count, nominee_employee_id, comment, submitted_by) VALUES ($1,$2,'submitted',1,$3,$4,$5,$6) RETURNING id`,
          [roundId, ccId, chain.steps.length, dto.nomineeEmployeeId || null, dto.comment || null, who.id])).rows[0].id;
      }
      for (const s of chain.steps) {
        await c.query(`INSERT INTO property.budget_review_step (submission_id, step_no, rule, label, position_id, status) VALUES ($1,$2,$3,$4,$5,'waiting')`, [sid, s.stepNo, s.rule, s.label, s.positionId]);
      }
      const first = await this.raiseStep(c, council, who.id, sid, 1, chain.requesterEmployeeId, chain.steps[0].nomineeEmployeeId || null, r, ccId, Number(vars.n), r2(vars.net));
      mail = first.mail;
      return { submissionId: sid, steps: chain.steps, notes: chain.notes, approvalReference: first.reference, variations: Number(vars.n), net: r2(vars.net) };
    });
    if (mail.length) await this.approvals.sendRaised(council, mail);
    return out;
  }
  private async raiseStep(c: any, council: string, user: string | null, sid: string, stepNo: number, requesterEmployeeId: string, nomineeEmployeeId: string | null, round: any, ccId: string, n: number, net: number) {
    const step = (await c.query(`SELECT * FROM property.budget_review_step WHERE submission_id=$1 AND step_no=$2`, [sid, stepNo])).rows[0];
    const total = (await c.query(`SELECT step_count FROM property.budget_review_submission WHERE id=$1`, [sid])).rows[0].step_count;
    const cc = (await c.query(`SELECT code, name FROM property.gl_cost_centre WHERE id=$1`, [ccId])).rows[0];
    const money = (x: number) => (x < 0 ? '-$' : '$') + Math.abs(x).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const raised = await this.approvals.raiseWithin(c, council, user, {
      kind: 'budget_review', amount: Math.abs(net), requesterEmployeeId,
      approverPositionId: nomineeEmployeeId ? null : step.position_id, nominatedEmployeeId: nomineeEmployeeId || null,
      title: `${round.name}: cost centre ${cc.code} ${cc.name} (step ${stepNo} of ${total})`,
      detail: `${round.reference}, ${round.version_name || 'the budget'}. ${n} variation${n === 1 ? '' : 's'}, a net change of ${money(net)}. ${stepNo === total ? 'This is the final approval: the budget changes when it is approved.' : `After this step it goes to step ${stepNo + 1}.`} Open Budget Preparation, Reviews to see each variation.`,
    });
    await c.query(`UPDATE property.budget_review_step SET status='pending', approval_id=$2 WHERE id=$1`, [step.id, raised.result.id]);
    await c.query(`UPDATE property.budget_review_submission SET current_step=$2 WHERE id=$1`, [sid, stepNo]);
    return { reference: raised.result.reference, mail: raised.mail };
  }
  private async onStepDecided(council: string, user: string | null, approvalId: string, _decision: string) {
    const [a] = await this.tenant.query<any>(council, `SELECT id, status FROM property.approval_request WHERE id::text=$1 OR reference=$1 LIMIT 1`, [approvalId]).catch(() => [] as any[]);
    if (!a) return null;
    const [step] = await this.tenant.query<any>(council, `SELECT t.*, s.round_id, s.cost_centre_id, s.step_count FROM property.budget_review_step t JOIN property.budget_review_submission s ON s.id=t.submission_id WHERE t.approval_id=$1`, [a.id]).catch(() => [] as any[]);
    if (!step || step.status !== 'pending') return null;
    if (!['approved', 'declined'].includes(a.status)) return null;   // returned: it waits for the submitter to send it back
    let mail: any[] = [];
    const result = await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.budget_review_step SET status=$2, decided_by=$3, decided_at=now() WHERE id=$1`, [step.id, a.status, user]);
      if (a.status === 'declined') {
        await c.query(`UPDATE property.budget_review_submission SET status='declined', decided_at=now() WHERE id=$1`, [step.submission_id]);
        await c.query(`UPDATE property.budget_review_step SET status='skipped' WHERE submission_id=$1 AND status='waiting'`, [step.submission_id]);
        return { budgetReview: 'declined' };
      }
      if (step.step_no < step.step_count) {
        const round = (await c.query(`SELECT r.*, v.name AS version_name FROM property.budget_review_round r JOIN property.budget_version v ON v.id=r.version_id WHERE r.id=$1`, [step.round_id])).rows[0];
        const sub = (await c.query(`SELECT submitted_by FROM property.budget_review_submission WHERE id=$1`, [step.submission_id])).rows[0];
        const req = (await c.query(`SELECT id FROM property.employee WHERE app_user_id=$1 AND status <> 'terminated' LIMIT 1`, [sub.submitted_by])).rows[0]?.id;
        const vars = (await c.query(`SELECT count(*)::int AS n, COALESCE(sum(amount),0) AS net FROM property.budget_variation WHERE review_round_id=$1 AND cost_centre_id=$2 AND status='pending'`, [step.round_id, step.cost_centre_id])).rows[0];
        const next = await this.raiseStep(c, council, user, step.submission_id, step.step_no + 1, req, null, round, step.cost_centre_id, Number(vars.n), r2(vars.net));
        mail = next.mail;
        return { budgetReview: `approved at step ${step.step_no}; with step ${step.step_no + 1} as ${next.reference}` };
      }
      /* The last step: the variations change the budget. */
      const vars = (await c.query(`SELECT id FROM property.budget_variation WHERE review_round_id=$1 AND cost_centre_id=$2 AND status='pending' ORDER BY requested_at`, [step.round_id, step.cost_centre_id])).rows;
      for (const v of vars) await this.budget.applyVariationWithin(c, v.id, user);
      await c.query(`UPDATE property.budget_review_submission SET status='approved', decided_at=now() WHERE id=$1`, [step.submission_id]);
      return { budgetReview: `approved; ${vars.length} variation${vars.length === 1 ? '' : 's'} applied to the budget` };
    });
    if (mail.length) await this.approvals.sendRaised(council, mail).catch(() => undefined);
    return result;
  }

  /* ---- the Quarterly Budget Review Statement ----------------------------------------- */
  async qbrs(council: string, roundId: string, q: any = {}) {
    const round = await this.round(council, roundId);
    const wide: BudgetWho = { id: null, wide: true };
    const v = await this.budget.getVersion(council, wide, round.versionId);
    const [fy] = await this.tenant.query<any>(council, `SELECT id, code, label, start_date::text AS s, end_date::text AS e FROM property.financial_year WHERE id=$1`, [v.financialYearId]);
    const [prev] = await this.tenant.query<any>(council, `SELECT id, code FROM property.financial_year WHERE start_date < $1::date ORDER BY start_date DESC LIMIT 1`, [fy.s]);
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`);
    const st = await this.settings(council);
    const per = await this.periods(council, fy.id);
    const quarter = round.reviewKind === 'quarterly' ? Number(round.quarter) : round.reviewKind === 'monthly' ? Math.ceil(Number(round.periodNo) / 3) : 4;
    const endPeriod = round.reviewKind === 'monthly' ? Number(round.periodNo) : quarter * 3;
    const asAt = per.periods[Math.min(endPeriod, per.periods.length) - 1]?.endDate || fy.e;
    const yearEnd = per.periods[per.periods.length - 1]?.endDate || fy.e;
    const periodQuarter = (d: string) => { const i = per.periods.findIndex((p: any) => d >= p.startDate && d <= p.endDate); return i < 0 ? (d < per.periods[0].startDate ? 1 : 4) : Math.ceil((i + 1) / 3); };

    const accounts = await this.tenant.query<any>(council, `SELECT id, code, name, account_type, fund, wa_nature, qbrs_line FROM property.gl_account`);
    const acc = new Map(accounts.map((a) => [a.id, a]));
    const projects = await this.tenant.query<any>(council, `SELECT id, code, name, kind, capital_category, funding_source, status, status_comment, approved_budget FROM property.gl_project`).catch(() => [] as any[]);
    const proj = new Map(projects.map((p) => [p.id, p]));
    const key = (a: any, cc: any, p: any, s: any) => `${a}|${cc || ''}|${p || ''}|${s || ''}`;
    const actualsBy = async (yearId: string | null, upTo: string | null) => {
      if (!yearId) return new Map<string, number>();
      const rows = await this.tenant.query<any>(council,
        `SELECT e.account_id, e.cost_centre_id, e.project_id, e.sub_project_id, sum(CASE WHEN a.normal_side='credit' THEN e.credit - e.debit ELSE e.debit - e.credit END) AS amt
           FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
          WHERE j.financial_year_id=$1 AND j.status<>'draft' AND ($2::date IS NULL OR j.journal_date <= $2::date) GROUP BY 1,2,3,4`, [yearId, upTo]);
      return new Map(rows.map((r) => [key(r.account_id, r.cost_centre_id, r.project_id, r.sub_project_id), r2(r.amt)]));
    };
    const ytd = await actualsBy(fy.id, asAt);
    const prevAct = await actualsBy(prev?.id || null, null);

    /* Every variation on the version, with the quarter it belongs to. */
    const vars = await this.tenant.query<any>(council,
      `SELECT v.id, v.reference, v.account_id, v.cost_centre_id, v.project_id, v.sub_project_id, v.amount, v.status, v.reason, v.comment, v.review_period, v.requested_at::date::text AS d,
              v.review_round_id, rr.quarter AS round_quarter, rr.period_no AS round_period, h.status AS held
         FROM property.budget_variation v LEFT JOIN property.budget_review_round rr ON rr.id=v.review_round_id
         LEFT JOIN property.held_change h ON h.kind='budget_variation' AND h.record_id=v.id
        WHERE v.version_id=$1`, [v.id]);
    const qOf = (x: any) => x.round_quarter ? Number(x.round_quarter) : x.round_period ? Math.ceil(Number(x.round_period) / 3) : (/Q\s*([1-4])/i.exec(String(x.review_period || ''))?.[1] ? Number(/Q\s*([1-4])/i.exec(String(x.review_period))![1]) : periodQuarter(x.d));
    const approvedAll = new Map<string, number>(); const approvedQ = new Map<string, number[]>(); const recommended = new Map<string, number>();
    const thisReview: any[] = [];
    for (const x of vars) {
      const k = key(x.account_id, x.cost_centre_id, x.project_id, x.sub_project_id);
      const isApproved = x.status === 'approved' || x.held === 'applied';
      const isLive = isApproved || (x.status === 'pending' && x.held !== 'declined' && x.held !== 'withdrawn');
      const xq = qOf(x);
      if (isApproved) approvedAll.set(k, r2((approvedAll.get(k) || 0) + Number(x.amount)));
      const inThis = x.review_round_id ? x.review_round_id === round.id : xq === quarter;
      if (inThis && isLive) { recommended.set(k, r2((recommended.get(k) || 0) + Number(x.amount))); thisReview.push({ ...x, isApproved }); }
      else if (isApproved && xq < quarter) { const a = approvedQ.get(k) || Array(Math.max(0, quarter - 1)).fill(0); a[xq - 1] = r2(a[xq - 1] + Number(x.amount)); approvedQ.set(k, a); }
    }
    /* The statement's figure for each budget line, then everything rolled up. */
    const cellsFor = (k: string, amount: number, sgnFix = 1): Cols => {
      const all = approvedAll.get(k) || 0; const aq = approvedQ.get(k) || Array(Math.max(0, quarter - 1)).fill(0);
      const original = r2(amount - all);
      const revised = r2(original + aq.reduce((t, n) => t + n, 0));
      const rec = recommended.get(k) || 0;
      const pye = r2(revised + rec);
      return { prevActual: r2((prevAct.get(k) || 0) * sgnFix), original, approved: aq, revised, recommended: rec, pye, variance: r2(pye - original), actualYtd: r2((ytd.get(k) || 0) * sgnFix) };
    };
    type Bucket = Map<string, Cols>;
    const ie: Record<string, Bucket> = { general: new Map(), water: new Map(), sewer: new Map(), consolidated: new Map() };
    const byAccount = new Map<string, { account: any; cols: Cols }>();
    const seen = new Set<string>();
    const put = (fund: string, line: string, c: Cols) => { for (const f of [fund, 'consolidated']) { const b = ie[f]; const cur = b.get(line) || zcols(quarter); addc(cur, c); b.set(line, cur); } };
    const capital = { byCategory: new Map<string, Cols>(), byFunding: new Map<string, Cols>(), byProject: new Map<string, { project: any; cols: Cols }>() };
    const capAdd = (m: Map<string, Cols>, k: string, c: Cols) => { const cur = m.get(k) || zcols(quarter); addc(cur, c); m.set(k, cur); };
    for (const l of v.lines) {
      const k = key(l.accountId, l.costCentreId, l.projectId, l.subProjectId); seen.add(k);
      const a = acc.get(l.accountId); if (!a) continue;
      const c = cellsFor(k, Number(l.amount));
      if ((a.account_type === 'income' || a.account_type === 'expense') && qbrsLineOf(a) !== 'not_reported') {
        put(fundOf(a.fund), qbrsLineOf(a), c);
        const ba = byAccount.get(a.id) || { account: a, cols: zcols(quarter) }; addc(ba.cols, c); byAccount.set(a.id, ba);
      } else if (a.account_type === 'asset') {
        const p = l.projectId ? proj.get(l.projectId) : null;
        capAdd(capital.byCategory, p?.capital_category || (/work in progress|wip/i.test(a.name) ? 'wip' : 'new'), c);
        capAdd(capital.byFunding, p?.funding_source || 'rates_untied', c);
        if (p) { const bp = capital.byProject.get(p.id) || { project: p, cols: zcols(quarter) }; addc(bp.cols, c); capital.byProject.set(p.id, bp); }
      }
    }
    /* Actuals (and last year's) on accounts that have no budget line still belong in the statement. */
    for (const k of new Set([...ytd.keys(), ...prevAct.keys()])) {
      if (seen.has(k)) continue; seen.add(k);
      const [aid] = k.split('|'); const a = acc.get(aid); if (!a || !(a.account_type === 'income' || a.account_type === 'expense') || qbrsLineOf(a) === 'not_reported') continue;
      const c = cellsFor(k, 0);
      put(fundOf(a.fund), qbrsLineOf(a), c);
      const ba = byAccount.get(a.id) || { account: a, cols: zcols(quarter) }; addc(ba.cols, c); byAccount.set(a.id, ba);
    }
    const ieStatement = (fund: string) => {
      const b = ie[fund];
      const lines = (list: Array<[string, string]>) => list.map(([code, label]) => ({ code, label, ...(b.get(code) || zcols(quarter)) }));
      const income = lines(QBRS_INCOME); const expense = lines(QBRS_EXPENSE);
      const sum = (rows: any[]) => { const t = zcols(quarter); rows.forEach((r) => addc(t, r)); return t; };
      const ti = sum(income); const te = sum(expense);
      const result = zcols(quarter); addc(result, ti); addc(result, te, -1);
      const dep = b.get('depreciation') || zcols(quarter);
      const exDep = zcols(quarter); addc(exDep, result); addc(exDep, dep);
      const cap = b.get('grants_capital') || zcols(quarter);
      const beforeCap = zcols(quarter); addc(beforeCap, result); addc(beforeCap, cap, -1);
      return { fund, label: fund === 'consolidated' ? 'Consolidated' : FUNDS.find((f) => f[0] === fund)?.[1] || fund, income, expense, totalIncome: ti, totalExpense: te,
        operatingResult: result, operatingResultExDepreciation: exDep, beforeCapitalGrants: beforeCap };
    };
    const statements = ['consolidated', ...FUNDS.map((f) => f[0])].map(ieStatement).filter((s) => s.fund === 'consolidated' || s.totalIncome.pye || s.totalExpense.pye || s.totalIncome.actualYtd || s.totalExpense.actualYtd);

    /* The capital statement. */
    const capRows = (m: Map<string, Cols>, list: Array<[string, string]>) => list.map(([code, label]) => ({ code, label, ...(m.get(code) || zcols(quarter)) }));
    const capExp = capRows(capital.byCategory, CAPITAL_CATEGORIES); const capFund = capRows(capital.byFunding, FUNDING);
    const tExp = zcols(quarter); capExp.forEach((r) => addc(tExp, r)); const tFund = zcols(quarter); capFund.forEach((r) => addc(tFund, r));
    const capNet = zcols(quarter); addc(capNet, tFund); addc(capNet, tExp, -1);
    const projectsOut = [...capital.byProject.values()].sort((a, b) => a.project.code.localeCompare(b.project.code)).map((p) => ({ code: p.project.code, name: p.project.name,
      category: CAPITAL_CATEGORIES.find((c) => c[0] === p.project.capital_category)?.[1] || 'Not set', funding: FUNDING.find((f) => f[0] === p.project.funding_source)?.[1] || 'Rates and other untied funding',
      status: p.project.status, comment: p.project.status_comment || null, ...p.cols }));

    /* Cash and investments, with the reserves that restrict them. */
    const reserves = await this.tenant.query<any>(council,
      `SELECT r.id, r.code, r.name, r.reserve_type, r.fund, r.opening_balance,
              COALESCE((SELECT sum(CASE WHEN m.movement_type='transfer_from' THEN -m.amount ELSE m.amount END) FROM property.reserve_movement m WHERE m.reserve_id=r.id AND m.movement_date < $1::date), 0) AS before_year,
              COALESCE((SELECT sum(CASE WHEN m.movement_type='transfer_from' THEN -m.amount ELSE m.amount END) FROM property.reserve_movement m WHERE m.reserve_id=r.id AND m.movement_date BETWEEN $1::date AND $2::date), 0) AS ytd,
              COALESCE((SELECT sum(COALESCE(b.transfers_to,0) - COALESCE(b.transfers_from,0) + COALESCE(b.interest,0)) FROM property.reserve_budget b WHERE b.reserve_id=r.id AND b.financial_year_id=$3), 0) AS budget
         FROM property.reserve r WHERE r.status='active' ORDER BY r.reserve_type, r.code`, [fy.s, asAt, fy.id]).catch(() => [] as any[]);
    const resRows = reserves.map((r) => { const open = r2(Number(r.opening_balance) + Number(r.before_year)); return { code: r.code, name: r.name, type: r.reserve_type, fund: r.fund,
      opening: open, budgetMovement: r2(r.budget), projectedYearEnd: r2(open + Number(r.budget)), actualYtd: r2(open + Number(r.ytd)) }; });
    const [inv] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(principal) FILTER (WHERE purchase_date <= $1::date AND (status='active' OR COALESCE(matured_date, maturity_date) > $1::date)),0) AS held,
              count(*) FILTER (WHERE purchase_date <= $1::date AND (status='active' OR COALESCE(matured_date, maturity_date) > $1::date))::int AS n FROM property.investment`, [asAt]).catch(() => [{ held: 0, n: 0 }] as any[]);
    const [bank] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit - e.credit),0) AS bal FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE a.account_type='asset' AND a.name ~* '^cash' AND a.name !~* 'invest' AND j.status<>'draft' AND j.journal_date <= $1::date`, [asAt]).catch(() => [{ bal: 0 }] as any[]);
    const sumBy = (t: string, f: 'projectedYearEnd' | 'actualYtd' | 'opening') => r2(resRows.filter((r) => r.type === t).reduce((s, r) => s + r[f], 0));
    const totalCash = r2(Number(inv?.held || 0) + Number(bank?.bal || 0));
    const cash = {
      investments: r2(inv?.held || 0), investmentsHeld: Number(inv?.n || 0), cashAtBank: r2(bank?.bal || 0), totalCash,
      external: resRows.filter((r) => r.type === 'external'), internal: resRows.filter((r) => r.type === 'internal'),
      totals: { externalActual: sumBy('external', 'actualYtd'), externalPye: sumBy('external', 'projectedYearEnd'), internalActual: sumBy('internal', 'actualYtd'), internalPye: sumBy('internal', 'projectedYearEnd') },
    };
    (cash as any).unrestricted = r2(totalCash - cash.totals.externalActual);
    (cash as any).unallocated = r2(totalCash - cash.totals.externalActual - cash.totals.internalActual);

    /* Borrowings outstanding at the quarter end. */
    const loans = await this.tenant.query<any>(council,
      `SELECT b.reference, b.lender, b.purpose, b.fund, b.principal, b.interest_rate,
              b.principal - COALESCE((SELECT sum(r.principal) FROM property.borrowing_repayment r WHERE r.borrowing_id=b.id AND r.is_paid AND r.paid_date <= $1::date), 0) AS outstanding,
              (b.drawdown_date BETWEEN $2::date AND $3::date) AS new_this_year
         FROM property.borrowing b WHERE b.status IN ('active','repaid') AND b.drawdown_date <= $1::date ORDER BY b.reference`, [asAt, fy.s, fy.e]).catch(() => [] as any[]);
    const borrowings = { loans: loans.map((l) => ({ reference: l.reference, lender: l.lender, purpose: l.purpose, fund: fundOf(l.fund), principal: r2(l.principal), outstanding: r2(l.outstanding), interestRate: Number(l.interest_rate), newThisYear: !!l.new_this_year })) };
    (borrowings as any).totalOutstanding = r2(borrowings.loans.reduce((t, l) => t + l.outstanding, 0));

    /* Developer contributions by plan type. */
    const planType = (t: string | null) => { const s = String(t || '').toLowerCase(); if (/7\.?11/.test(s)) return 's7.11'; if (/7\.?12/.test(s)) return 's7.12'; if (/7\.?4|planning agreement|vpa/.test(s)) return 's7.4'; if (/64/.test(s)) return 's64'; return 'other'; };
    const PLAN_LABELS: Record<string, string> = { 's7.11': 'S7.11 contributions under a plan', 's7.12': 'S7.12 levies under a plan', 's7.4': 'S7.4 planning agreements', s64: 'S64 water and sewer contributions', other: 'Other contributions' };
    const plans = await this.tenant.query<any>(council,
      `SELECT p.id, p.code, p.name, p.plan_type,
              COALESCE((SELECT sum(COALESCE(l.paid_amount, l.amount)) FROM property.contribution_levy l WHERE l.plan_id=p.id AND l.status='paid' AND l.paid_date < $1::date),0)
            + COALESCE((SELECT sum(i.amount) FROM property.contribution_interest i WHERE i.plan_id=p.id AND i.earned_date < $1::date),0)
            - COALESCE((SELECT sum(x.amount) FROM property.contribution_expenditure x WHERE x.plan_id=p.id AND x.spent_date < $1::date),0) AS opening,
              (SELECT json_agg(json_build_object('d', l.paid_date::text, 'a', COALESCE(l.paid_amount, l.amount))) FROM property.contribution_levy l WHERE l.plan_id=p.id AND l.status='paid' AND l.paid_date BETWEEN $1::date AND $2::date) AS received,
              COALESCE((SELECT sum(i.amount) FROM property.contribution_interest i WHERE i.plan_id=p.id AND i.earned_date BETWEEN $1::date AND $2::date),0) AS interest,
              COALESCE((SELECT sum(x.amount) FROM property.contribution_expenditure x WHERE x.plan_id=p.id AND x.spent_date BETWEEN $1::date AND $2::date),0) AS expended
         FROM property.contribution_plan p ORDER BY p.code`, [fy.s, asAt]).catch(() => [] as any[]);
    const dcMap = new Map<string, any>();
    for (const p of plans) {
      const t = planType(p.plan_type);
      const row = dcMap.get(t) || { code: t, label: PLAN_LABELS[t], plans: 0, opening: 0, received: [0, 0, 0, 0], interest: 0, expended: 0, internalBorrowings: 0, held: 0 };
      row.plans++; row.opening = r2(row.opening + Number(p.opening)); row.interest = r2(row.interest + Number(p.interest)); row.expended = r2(row.expended + Number(p.expended));
      for (const rc of p.received || []) { const qi = periodQuarter(rc.d) - 1; row.received[qi] = r2(row.received[qi] + Number(rc.a)); }
      row.held = r2(row.opening + row.received.reduce((s: number, x: number) => s + x, 0) + row.interest - row.expended);
      dcMap.set(t, row);
    }
    const contributions = ['s7.11', 's7.12', 's7.4', 's64', 'other'].filter((k) => dcMap.has(k)).map((k) => dcMap.get(k));

    /* Key performance indicators, budget (projected year end) and actual to date. */
    const cons = statements[0];
    const kpi = (f: 'pye' | 'actualYtd') => {
      const line = (code: string, list: any[]) => list.find((x: any) => x.code === code)?.[f] || 0;
      const totalInc = cons.totalIncome[f]; const capG = line('grants_capital', cons.income); const gain = line('net_gain_disposal', cons.income);
      const loss = line('net_loss_disposal', cons.expense); const opInc = r2(totalInc - capG - gain); const opExp = r2(cons.totalExpense[f] - loss);
      const grants = r2(capG + line('grants_operating', cons.income));
      const months = f === 'pye' ? 12 : Math.max(1, endPeriod);
      const cashOut = r2((cons.totalExpense[f] - line('depreciation', cons.expense) - line('borrowing_costs', cons.expense) - loss) / months);
      return { operatingPerformance: opInc ? r2(((opInc - opExp) / opInc) * 100) : null, ownSourceRevenue: totalInc ? r2(((totalInc - grants) / totalInc) * 100) : null,
        cashExpenseCoverMonths: cashOut > 0 ? r2(totalCash / cashOut) : null };
    };
    const kpis = { benchmarks: { operatingPerformance: '0% or better', ownSourceRevenue: '60% or more', cashExpenseCoverMonths: '3 months or more' }, projected: kpi('pye'), actual: kpi('actualYtd') };

    /* Contracts entered into this quarter, and consultancy and legal costs. */
    const qStartPeriod = round.reviewKind === 'monthly' ? endPeriod : quarter * 3 - 2;
    const qStart = per.periods[qStartPeriod - 1]?.startDate || fy.s;
    const contracts = await this.tenant.query<any>(council,
      `SELECT contract_number AS "contractNumber", COALESCE(contractor_name, '') AS contractor, title, COALESCE(current_value, value) AS value, start_date::text AS "startDate", end_date::text AS "endDate",
              (job_id IS NOT NULL OR project_code IS NOT NULL) AS budgeted
         FROM property.procurement_contract WHERE COALESCE(awarded_date, start_date) BETWEEN $1::date AND $2::date AND COALESCE(current_value, value, 0) >= $3 ORDER BY COALESCE(awarded_date, start_date)`,
      [qStart, asAt, Number(q.contractThreshold || 50000)]).catch(() => [] as any[]);
    const consultancy = [...byAccount.values()].filter((b) => b.account.account_type === 'expense' && /consult|legal/i.test(b.account.name))
      .map((b) => ({ account: `${b.account.code} ${b.account.name}`, kind: /legal/i.test(b.account.name) ? 'Legal' : 'Consultancy', actualYtd: b.cols.actualYtd, budget: b.cols.pye }));

    /* Recommended variations and the variance analysis. */
    const ccs = await this.tenant.query<any>(council, `SELECT id, code, name FROM property.gl_cost_centre`);
    const ccBy = new Map(ccs.map((c) => [c.id, c]));
    const strOf = (x: any) => `${ccBy.get(x.cost_centre_id)?.code || '0000'}-${acc.get(x.account_id)?.code || '????'}-${proj.get(x.project_id)?.code || '0000'}`;
    const recommendedList = thisReview.map((x) => { const a = acc.get(x.account_id); return { reference: x.reference, accountString: strOf(x), account: a ? `${a.code} ${a.name}` : '', costCentre: ccBy.get(x.cost_centre_id)?.name || '',
      line: a && (a.account_type === 'income' || a.account_type === 'expense') ? [...QBRS_INCOME, ...QBRS_EXPENSE].find((l) => l[0] === qbrsLineOf(a))?.[1] : 'Capital', amount: r2(x.amount),
      favourable: favourable(a?.account_type, Number(x.amount)), reason: x.reason, comment: x.comment || null, status: x.isApproved ? 'Approved by staff' : 'Waiting for approval' }; });
    const threshold = Number(q.threshold || 10000);
    const reasonsBy = new Map<string, string[]>();
    for (const x of vars) { if (x.status === 'withdrawn' || x.held === 'declined') continue; const l = reasonsBy.get(x.account_id) || []; l.push(`${x.reference}: ${x.reason}`); reasonsBy.set(x.account_id, l); }
    const variance = [...byAccount.values()].filter((b) => Math.abs(b.cols.variance) >= threshold).sort((a, b) => Math.abs(b.cols.variance) - Math.abs(a.cols.variance))
      .map((b) => ({ account: `${b.account.code} ${b.account.name}`, type: b.account.account_type, original: b.cols.original, pye: b.cols.pye, variance: b.cols.variance,
        percent: b.cols.original ? r2((b.cols.variance / Math.abs(b.cols.original)) * 100) : null, favourable: favourable(b.account.account_type, b.cols.variance), reasons: reasonsBy.get(b.account.id) || [] }));

    const overview = {
      netOperatingBeforeCapitalGrants: statements.map((s) => ({ fund: s.label, ...s.beforeCapitalGrants })),
      operatingResultExDepreciation: statements.map((s) => ({ fund: s.label, ...s.operatingResultExDepreciation })),
      borrowingsOutstanding: (borrowings as any).totalOutstanding, liquidity: { external: cash.totals.externalActual, internal: cash.totals.internalActual, unallocated: (cash as any).unallocated, totalCash },
      capital: { funding: tFund, expenditure: tExp, net: capNet },
      contributions: { opening: r2(contributions.reduce((t, r) => t + r.opening, 0)), received: r2(contributions.reduce((t, r) => t + r.received.reduce((s: number, x: number) => s + x, 0), 0)),
        interest: r2(contributions.reduce((t, r) => t + r.interest, 0)), expended: r2(contributions.reduce((t, r) => t + r.expended, 0)), held: r2(contributions.reduce((t, r) => t + r.held, 0)) },
    };
    const raoDefault = `It is my opinion that the Quarterly Budget Review Statement for ${cn?.name || 'the council'} for the quarter ended ${fmtDate(asAt)} indicates that the council's projected financial position at ${fmtDate(yearEnd)} will be ${round.raoPosition || 'satisfactory'} at year end, having regard to the projected estimates of income and expenditure and the original budgeted income and expenditure.`;
    return {
      council: cn?.name || null, round: { id: round.id, reference: round.reference, name: round.name, kind: round.reviewKind, quarter, status: round.status, resolutionRef: round.resolutionRef, resolutionDate: round.resolutionDate },
      version: { id: v.id, code: v.code, name: v.name }, financialYear: fy.code, previousYear: prev?.code || null, asAt, yearEnd, periodLabels: per.labels,
      approvedColumns: Array.from({ length: Math.max(0, quarter - 1) }, (_, i) => `Approved changes Q${i + 1}`),
      rao: { position: round.raoPosition || null, statement: round.raoStatement || raoDefault, recommendations: round.raoRecommendations || null, signedBy: round.raoSignedBy || st.raoName || null,
        title: st.raoTitle, signedAt: round.raoSignedAt || null },
      overview, incomeAndExpenses: statements,
      capitalStatement: { funding: capFund, totalFunding: tFund, expenditure: capExp, totalExpenditure: tExp, net: capNet, projects: projectsOut },
      cash, borrowings, contributions, kpis, contracts: contracts.map((c) => ({ ...c, value: r2(c.value) })), consultancy, recommended: recommendedList, variance, varianceThreshold: threshold,
      notes: [
        'Original budget is the version as adopted, before any approved variation. Approved changes are variations approved in earlier reviews. Recommended changes are this review\'s variations, for the council to resolve.',
        'Each income and expense account is reported on the line set for it in Chart of Accounts (QBRS line), or the one its nature implies.',
        'Capital expenditure is grouped by each project\'s capital category, and funded by its funding source; a project with neither set counts as new assets funded from rates and other untied funding.',
        'Actual to date is the posted ledger to the end of the quarter\'s last General Ledger period.',
      ],
    };
  }

  async qbrsHtml(council: string, roundId: string, q: any = {}) {
    const r = await this.qbrs(council, roundId, q);
    const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]);
    const k = (n: number) => { const x = Math.round((Number(n) || 0) / 1000); return x === 0 ? '-' : x < 0 ? `(${Math.abs(x).toLocaleString('en-AU')})` : x.toLocaleString('en-AU'); };
    const head = (first: string) => `<tr><th class="l">${esc(first)}</th><th>${esc(r.previousYear || 'Previous year')} actual</th><th>Original budget</th>${r.approvedColumns.map((c) => `<th>${esc(c)}</th>`).join('')}<th>Revised budget</th><th>Recommended changes</th><th>Projected year end</th><th>Variance original v PYE</th><th>Actual YTD</th></tr>`;
    const row = (label: string, c: any, cls = '') => `<tr class="${cls}"><td class="l">${esc(label)}</td><td>${k(c.prevActual)}</td><td>${k(c.original)}</td>${(c.approved || []).map((x: number) => `<td>${k(x)}</td>`).join('')}<td>${k(c.revised)}</td><td>${k(c.recommended)}</td><td>${k(c.pye)}</td><td>${k(c.variance)}</td><td>${k(c.actualYtd)}</td></tr>`;
    const ieTable = (s: any) => `<h3>${esc(s.label)}</h3><table>${head('Income from continuing operations')}${s.income.map((l: any) => row(l.label, l)).join('')}${row('Total income from continuing operations', s.totalIncome, 'tot')}
      <tr class="sub"><td class="l" colspan="${8 + r.approvedColumns.length}">Expenses from continuing operations</td></tr>${s.expense.map((l: any) => row(l.label, l)).join('')}${row('Total expenses from continuing operations', s.totalExpense, 'tot')}
      ${row('Operating result from continuing operations', s.operatingResult, 'tot')}${row('Operating result excluding depreciation', s.operatingResultExDepreciation)}${row('Net operating result before capital grants and contributions', s.beforeCapitalGrants, 'tot')}</table>`;
    const pct = (x: number | null) => (x == null ? 'n/a' : `${x.toFixed(1)}%`);
    const mo = (x: number | null) => (x == null ? 'n/a' : `${x.toFixed(1)} months`);
    const resTable = (rows: any[], title: string) => rows.length ? `<tr class="sub"><td class="l" colspan="5">${esc(title)}</td></tr>${rows.map((x) => `<tr><td class="l">${esc(x.code)} ${esc(x.name)}</td><td>${k(x.opening)}</td><td>${k(x.budgetMovement)}</td><td>${k(x.projectedYearEnd)}</td><td>${k(x.actualYtd)}</td></tr>`).join('')}` : '';
    const page = (title: string, body: string) => `<section class="pg"><h2>${esc(title)}</h2>${body}</section>`;
    const ov = r.overview;
    const sections = [
      page('Responsible Accounting Officer statement', `<p>${esc(r.rao.statement)}</p>${r.rao.recommendations ? `<p><b>Recommendations for remedial action.</b> ${esc(r.rao.recommendations)}</p>` : ''}
        <p class="sig">Signed: ____________________ &nbsp; Date: ${esc(r.rao.signedAt ? fmtDate(r.rao.signedAt) : '____________')}<br>${esc(r.rao.signedBy || '')}<br>${esc(r.rao.title)}</p>
        <p class="u">The wording of this statement is the council's to confirm.</p>`),
      page('Financial overview', `<table>${head('')}${ov.netOperatingBeforeCapitalGrants.map((x: any) => row(`Net operating result before capital grants: ${x.fund}`, x)).join('')}
        ${ov.operatingResultExDepreciation.map((x: any) => row(`Operating result excluding depreciation: ${x.fund}`, x)).join('')}</table>
        <table class="mt"><tr><th class="l">At ${esc(fmtDate(r.asAt))}</th><th>$000's</th></tr><tr><td class="l">Borrowings outstanding</td><td>${k(ov.borrowingsOutstanding)}</td></tr>
        <tr><td class="l">Cash: external restrictions</td><td>${k(ov.liquidity.external)}</td></tr><tr><td class="l">Cash: internal allocations</td><td>${k(ov.liquidity.internal)}</td></tr>
        <tr><td class="l">Cash: unallocated</td><td>${k(ov.liquidity.unallocated)}</td></tr><tr class="tot"><td class="l">Total cash, cash equivalents and investments</td><td>${k(ov.liquidity.totalCash)}</td></tr>
        <tr><td class="l">Capital funding (projected year end)</td><td>${k(ov.capital.funding.pye)}</td></tr><tr><td class="l">Capital expenditure (projected year end)</td><td>${k(ov.capital.expenditure.pye)}</td></tr>
        <tr class="tot"><td class="l">Net capital</td><td>${k(ov.capital.net.pye)}</td></tr>
        <tr><td class="l">Developer contributions: opening balance</td><td>${k(ov.contributions.opening)}</td></tr><tr><td class="l">Contributions received</td><td>${k(ov.contributions.received)}</td></tr>
        <tr><td class="l">Interest earned</td><td>${k(ov.contributions.interest)}</td></tr><tr><td class="l">Amounts expended</td><td>${k(ov.contributions.expended)}</td></tr>
        <tr class="tot"><td class="l">Held as restricted asset</td><td>${k(ov.contributions.held)}</td></tr></table>`),
      page('Income and expenses budget review statement', r.incomeAndExpenses.map(ieTable).join('')),
      page('Capital budget review statement', `<table>${head('Capital funding')}${r.capitalStatement.funding.map((l: any) => row(l.label, l)).join('')}${row('Total capital funding', r.capitalStatement.totalFunding, 'tot')}
        <tr class="sub"><td class="l" colspan="${8 + r.approvedColumns.length}">Capital expenditure</td></tr>${r.capitalStatement.expenditure.map((l: any) => row(l.label, l)).join('')}${row('Total capital expenditure', r.capitalStatement.totalExpenditure, 'tot')}
        ${row('Net capital funding, surplus or (deficit)', r.capitalStatement.net, 'tot')}</table>
        ${r.capitalStatement.projects.length ? `<h3>Capital works by project</h3><table>${head('Project')}${r.capitalStatement.projects.map((p: any) => row(`${p.code} ${p.name} (${p.category}, ${p.funding})${p.comment ? `: ${p.comment}` : ''}`, p)).join('')}</table>` : ''}`),
      page('Cash and investments budget review statement', `<table><tr><th class="l">Reserve</th><th>Opening</th><th>Budgeted movement</th><th>Projected year end</th><th>Actual YTD</th></tr>
        ${resTable(r.cash.external, 'Externally restricted')}${resTable(r.cash.internal, 'Internal allocations')}</table>
        <table class="mt"><tr><th class="l">At ${esc(fmtDate(r.asAt))}</th><th>$000's</th></tr><tr><td class="l">Investments (${r.cash.investmentsHeld} held)</td><td>${k(r.cash.investments)}</td></tr><tr><td class="l">Cash at bank</td><td>${k(r.cash.cashAtBank)}</td></tr>
        <tr class="tot"><td class="l">Total cash, cash equivalents and investments</td><td>${k(r.cash.totalCash)}</td></tr><tr><td class="l">Less externally restricted</td><td>${k(r.cash.totals.externalActual)}</td></tr>
        <tr class="tot"><td class="l">Unrestricted</td><td>${k((r.cash as any).unrestricted)}</td></tr><tr><td class="l">Less internal allocations</td><td>${k(r.cash.totals.internalActual)}</td></tr>
        <tr class="tot"><td class="l">Unallocated</td><td>${k((r.cash as any).unallocated)}</td></tr></table>`),
      page('Developer contributions', r.contributions.length ? `<table><tr><th class="l">Purpose</th><th>Plans</th><th>Opening balance</th><th>Received Q1</th><th>Received Q2</th><th>Received Q3</th><th>Received Q4</th><th>Interest</th><th>Expended</th><th>Internal borrowings</th><th>Held as restricted asset</th></tr>
        ${r.contributions.map((x: any) => `<tr><td class="l">${esc(x.label)}</td><td>${x.plans}</td><td>${k(x.opening)}</td>${x.received.map((y: number) => `<td>${k(y)}</td>`).join('')}<td>${k(x.interest)}</td><td>${k(x.expended)}</td><td>${k(x.internalBorrowings)}</td><td>${k(x.held)}</td></tr>`).join('')}</table>` : '<p>No contribution plans are recorded.</p>'),
      page('Key performance indicators', `<table><tr><th class="l">Indicator</th><th>Benchmark</th><th>Projected year end</th><th>Actual to date</th></tr>
        <tr><td class="l">Operating performance ratio</td><td>${esc(r.kpis.benchmarks.operatingPerformance)}</td><td>${pct(r.kpis.projected.operatingPerformance)}</td><td>${pct(r.kpis.actual.operatingPerformance)}</td></tr>
        <tr><td class="l">Own source operating revenue ratio</td><td>${esc(r.kpis.benchmarks.ownSourceRevenue)}</td><td>${pct(r.kpis.projected.ownSourceRevenue)}</td><td>${pct(r.kpis.actual.ownSourceRevenue)}</td></tr>
        <tr><td class="l">Cash expense cover ratio</td><td>${esc(r.kpis.benchmarks.cashExpenseCoverMonths)}</td><td>${mo(r.kpis.projected.cashExpenseCoverMonths)}</td><td>${mo(r.kpis.actual.cashExpenseCoverMonths)}</td></tr></table>`),
      page('Contracts, consultancy and legal expenses', `<h3>Contracts entered into this quarter</h3>${r.contracts.length ? `<table><tr><th class="l">Contractor</th><th class="l">Contract</th><th>Value ($)</th><th>Start</th><th>End</th><th>Budgeted</th></tr>
        ${r.contracts.map((c: any) => `<tr><td class="l">${esc(c.contractor)}</td><td class="l">${esc(c.contractNumber)} ${esc(c.title)}</td><td>${Math.round(c.value).toLocaleString('en-AU')}</td><td>${esc(c.startDate ? fmtDate(c.startDate) : '')}</td><td>${esc(c.endDate ? fmtDate(c.endDate) : '')}</td><td>${c.budgeted ? 'Y' : 'N'}</td></tr>`).join('')}</table>` : '<p>No contracts over the threshold were entered into this quarter.</p>'}
        <h3>Consultancy and legal expenses</h3>${r.consultancy.length ? `<table><tr><th class="l">Account</th><th class="l">Kind</th><th>Actual YTD ($)</th><th>Budget ($)</th></tr>${r.consultancy.map((c: any) => `<tr><td class="l">${esc(c.account)}</td><td class="l">${esc(c.kind)}</td><td>${Math.round(c.actualYtd).toLocaleString('en-AU')}</td><td>${Math.round(c.budget).toLocaleString('en-AU')}</td></tr>`).join('')}</table>` : '<p>No expense account is named for consultancy or legal costs.</p>'}`),
      page('Recommended variations', r.recommended.length ? `<table><tr><th class="l">Reference</th><th class="l">Account</th><th class="l">Statement line</th><th class="l">Details</th><th>Variation ($)</th><th>Fav/(unfav)</th><th class="l">Status</th></tr>
        ${r.recommended.map((x: any) => `<tr><td class="l">${esc(x.reference)}</td><td class="l">${esc(x.accountString)} ${esc(x.account)}</td><td class="l">${esc(x.line)}</td><td class="l">${esc(x.reason)}${x.comment ? ` ${esc(x.comment)}` : ''}</td><td>${Math.round(x.amount).toLocaleString('en-AU')}</td><td>${x.favourable ? 'Fav' : '(Unfav)'}</td><td class="l">${esc(x.status)}</td></tr>`).join('')}</table>` : '<p>No variations are recommended in this review.</p>'),
      page(`Variance analysis (over $${Math.round(r.varianceThreshold).toLocaleString('en-AU')})`, r.variance.length ? `<table><tr><th class="l">Account</th><th>Original ($)</th><th>Projected year end ($)</th><th>Variance ($)</th><th>%</th><th>Fav/(unfav)</th><th class="l">Explanation</th></tr>
        ${r.variance.map((x: any) => `<tr><td class="l">${esc(x.account)}</td><td>${Math.round(x.original).toLocaleString('en-AU')}</td><td>${Math.round(x.pye).toLocaleString('en-AU')}</td><td>${Math.round(x.variance).toLocaleString('en-AU')}</td><td>${x.percent == null ? 'n/a' : x.percent.toFixed(1)}</td><td>${x.favourable ? 'Fav' : '(Unfav)'}</td><td class="l">${x.reasons.map(esc).join('<br>')}</td></tr>`).join('')}</table>` : '<p>No account varies from its original budget by more than the threshold.</p>'),
    ];
    return `<!DOCTYPE html><html lang="en-AU"><head><meta charset="utf-8"><title>Quarterly Budget Review Statement, ${esc(r.round.name)}</title>
<style>@page{size:A4 landscape;margin:12mm}body{font-family:Arial,sans-serif;font-size:8.5pt;color:#1f2937}h1{font-size:16pt;color:#0f5e63;margin:0 0 4px}h2{font-size:12pt;color:#0f5e63;margin:0 0 6px;border-bottom:2px solid #0f5e63;padding-bottom:3px}
h3{font-size:10pt;color:#0f5e63;margin:12px 0 4px}p{margin:3px 0 8px;line-height:1.4}table{border-collapse:collapse;width:100%}th,td{padding:3px 5px;text-align:right;border-bottom:1px solid #e5e7eb}th{background:#0f5e63;color:#fff;font-weight:700;vertical-align:bottom}
.l{text-align:left}.u{color:#6b7280;font-size:8pt}.tot td{font-weight:700;border-top:1px solid #0f5e63}.sub td{background:#e6f2f2;font-weight:700;color:#0f5e63}.mt{margin-top:10px;width:55%}.sig{margin-top:30px}
.pg{page-break-after:always;margin-bottom:24px}.pg:last-child{page-break-after:auto}.cover{margin-bottom:18px}@media screen{body{max-width:1200px;margin:16px auto}}</style></head><body>
<div class="cover"><h1>${esc(r.council || '')} Quarterly Budget Review Statement</h1><p>${esc(r.round.name)} (${esc(r.round.reference)}), for the quarter ended ${esc(fmtDate(r.asAt))}. Budget ${esc(r.version.name)}, financial year ${esc(r.financialYear)}. Figures are $000's unless marked $; brackets are negative.${r.round.resolutionRef ? ` Resolved by the council: ${esc(r.round.resolutionRef)}${r.round.resolutionDate ? `, ${esc(fmtDate(r.round.resolutionDate))}` : ''}.` : ''}</p></div>
${sections.join('\n')}
<section><h2>How the figures are worked out</h2>${r.notes.map((n) => `<p class="u">${esc(n)}</p>`).join('')}</section></body></html>`;
  }
}

/** A variation is favourable when it adds income or takes cost away. */
export function favourable(type: string | undefined, amount: number) { return type === 'income' ? amount >= 0 : amount <= 0; }
function fmtDate(d: string) { const x = new Date(`${String(d).slice(0, 10)}T00:00:00Z`); return Number.isNaN(x.getTime()) ? String(d) : x.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); }
