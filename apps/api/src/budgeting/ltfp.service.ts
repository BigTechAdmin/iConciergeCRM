import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AssetFeedService } from '../assets/asset-feed.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * THE LONG TERM FINANCIAL PLAN (M18 WP15.04, WP15.10, WP15.15 to WP15.17;
 * migration 0396)
 *
 * A model is four to ten years projected from a budget version. Year one is
 * the budget; each later year is the year before moved by the inflator that
 * applies to the account in that scenario and year:
 *
 *   1. an assumption for that account, for that year or for every year;
 *   2. otherwise one for the account's type (income, expense, asset);
 *   3. otherwise the global assumption for the driver the account follows
 *      (rates income the rate increase, employee costs wages);
 *   4. otherwise the global CPI;
 *
 * and a global growth assumption, where there is one, on top.
 * ========================================================================== */
const DRIVERS = ['cpi', 'rate_increase', 'wages', 'growth', 'other'];

@Injectable()
export class LtfpService {
  constructor(private readonly tenant: TenantService, private readonly assetFeed: AssetFeedService) {}

  models(council: string) {
    return this.tenant.query(council,
      `SELECT m.id, m.name, m.years, m.status, m.base_version_id AS "baseVersionId", v.name AS "baseVersion", fy.code AS "firstYear", m.accepted_at::text AS "acceptedAt", m.resolution,
              (SELECT count(*)::int FROM property.ltfp_scenario s WHERE s.model_id=m.id) AS scenarios
         FROM property.ltfp_model m JOIN property.budget_version v ON v.id=m.base_version_id JOIN property.financial_year fy ON fy.id=v.financial_year_id ORDER BY m.created_at DESC`);
  }
  async createModel(council: string, user: string | null, dto: any) {
    const years = Number(dto.years || 10);
    if (!String(dto.name || '').trim() || !dto.baseVersionId) throw new BadRequestException('Name the plan and choose the budget version it starts from.');
    if (!(years >= 4 && years <= 10)) throw new BadRequestException('A long term financial plan runs four to ten years.');
    return this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.budget_version WHERE id=$1`, [dto.baseVersionId])).rowCount) throw new NotFoundException('There is no such budget version.');
      const id = (await c.query(`INSERT INTO property.ltfp_model (name, base_version_id, years, created_by) VALUES ($1,$2,$3,$4) RETURNING id`, [String(dto.name).trim(), dto.baseVersionId, years, user])).rows[0].id;
      const sid = (await c.query(`INSERT INTO property.ltfp_scenario (model_id, code, name, is_base, description) VALUES ($1,'base','Base case',true,'The planning assumptions. Replace the placeholders with the council''s own.') RETURNING id`, [id])).rows[0].id;
      for (const [driver, pct] of [['cpi', 2.5], ['rate_increase', 3.5], ['wages', 3.5]] as Array<[string, number]>) {
        await c.query(`INSERT INTO property.ltfp_assumption (scenario_id, scope, driver, percent, note) VALUES ($1,'global',$2,$3,'Placeholder to confirm')`, [sid, driver, pct]);
      }
      return { id, baseScenarioId: sid };
    });
  }
  private async model(c: any, id: string) {
    const m = (await c.query(`SELECT * FROM property.ltfp_model WHERE id=$1`, [id])).rows[0];
    if (!m) throw new NotFoundException('There is no such plan.');
    return m;
  }
  private async assertDraft(c: any, id: string) {
    const m = await this.model(c, id);
    if (m.status === 'accepted') throw new ConflictException('This plan has been accepted by the council. Copy it to change the assumptions.');
    return m;
  }

  async getModel(council: string, id: string) {
    const [m] = await this.tenant.query<any>(council,
      `SELECT m.id, m.name, m.years, m.status, m.base_version_id AS "baseVersionId", v.name AS "baseVersion", m.accepted_at::text AS "acceptedAt", m.resolution, m.acceptance_note AS "acceptanceNote"
         FROM property.ltfp_model m JOIN property.budget_version v ON v.id=m.base_version_id WHERE m.id=$1`, [id]);
    if (!m) throw new NotFoundException('There is no such plan.');
    const scenarios = await this.tenant.query<any>(council, `SELECT id, code, name, is_base AS "isBase", description FROM property.ltfp_scenario WHERE model_id=$1 ORDER BY is_base DESC, code`, [id]);
    const assumptions = await this.tenant.query<any>(council,
      `SELECT a.id, a.scenario_id AS "scenarioId", a.scope, a.driver, a.account_type AS "accountType", a.account_id AS "accountId", g.code AS "accountCode", a.year_no AS "yearNo", a.percent, a.note
         FROM property.ltfp_assumption a JOIN property.ltfp_scenario s ON s.id=a.scenario_id LEFT JOIN property.gl_account g ON g.id=a.account_id WHERE s.model_id=$1 ORDER BY a.scope, a.driver, a.year_no NULLS FIRST`, [id]);
    return { ...m, scenarios: scenarios.map((s) => ({ ...s, assumptions: assumptions.filter((a) => a.scenarioId === s.id).map((a) => ({ ...a, percent: Number(a.percent) })) })) };
  }
  /** A scenario, empty or copied from another; up to ten to a plan. */
  async saveScenario(council: string, user: string | null, modelId: string, dto: any) {
    const code = String(dto.code || '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{1,30}$/.test(code) || !String(dto.name || '').trim()) throw new BadRequestException('Give the scenario a short code and a name.');
    return this.tenant.withUser(council, user, async (c) => {
      await this.assertDraft(c, modelId);
      const have = (await c.query(`SELECT id FROM property.ltfp_scenario WHERE model_id=$1 AND code=$2`, [modelId, code])).rows[0];
      if (have) { await c.query(`UPDATE property.ltfp_scenario SET name=$2, description=$3 WHERE id=$1`, [have.id, String(dto.name).trim(), dto.description || null]); return { id: have.id }; }
      if (Number((await c.query(`SELECT count(*) AS n FROM property.ltfp_scenario WHERE model_id=$1`, [modelId])).rows[0].n) >= 10) throw new BadRequestException('A plan holds ten scenarios at most.');
      const id = (await c.query(`INSERT INTO property.ltfp_scenario (model_id, code, name, description) VALUES ($1,$2,$3,$4) RETURNING id`, [modelId, code, String(dto.name).trim(), dto.description || null])).rows[0].id;
      if (dto.copyFromScenarioId) await c.query(`INSERT INTO property.ltfp_assumption (scenario_id, scope, driver, account_type, account_id, year_no, percent, note) SELECT $2, scope, driver, account_type, account_id, year_no, percent, note FROM property.ltfp_assumption WHERE scenario_id=$1`, [dto.copyFromScenarioId, id]);
      return { id };
    });
  }
  /** Replaces a scenario's assumptions with those sent. */
  async saveAssumptions(council: string, user: string | null, scenarioId: string, dto: any) {
    const list: any[] = Array.isArray(dto.assumptions) ? dto.assumptions : [];
    for (const a of list) {
      if (!['global', 'account_type', 'account'].includes(a.scope)) throw new BadRequestException('An assumption applies globally, to an account type, or to one account.');
      if (!DRIVERS.includes(a.driver || 'cpi')) throw new BadRequestException('The drivers are CPI, rate increase, wages, growth and other.');
      if (a.scope === 'account' && !a.accountId) throw new BadRequestException('Choose the account the assumption applies to.');
      if (a.scope === 'account_type' && !['income', 'expense', 'asset', 'liability', 'equity'].includes(a.accountType)) throw new BadRequestException('Choose the account type.');
      if (!Number.isFinite(Number(a.percent)) || Math.abs(Number(a.percent)) > 100) throw new BadRequestException('An inflator is a percentage a year.');
      if (a.yearNo != null && a.yearNo !== '' && !(Number(a.yearNo) >= 1 && Number(a.yearNo) <= 10)) throw new BadRequestException('The year is 1 to 10.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const s = (await c.query(`SELECT model_id FROM property.ltfp_scenario WHERE id=$1`, [scenarioId])).rows[0];
      if (!s) throw new NotFoundException('There is no such scenario.');
      await this.assertDraft(c, s.model_id);
      await c.query(`DELETE FROM property.ltfp_assumption WHERE scenario_id=$1`, [scenarioId]);
      for (const a of list) await c.query(`INSERT INTO property.ltfp_assumption (scenario_id, scope, driver, account_type, account_id, year_no, percent, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [scenarioId, a.scope, a.driver || 'cpi', a.scope === 'account_type' ? a.accountType : null, a.scope === 'account' ? a.accountId : null, a.yearNo == null || a.yearNo === '' ? null : Number(a.yearNo), Number(a.percent), a.note || null]);
      return { saved: list.length };
    });
  }

  /** Every account, year by year, under one scenario. */
  async project(council: string, modelId: string, scenarioId?: string) {
    const [m] = await this.tenant.query<any>(council, `SELECT m.*, fy.start_date, fy.code AS fy_code FROM property.ltfp_model m JOIN property.budget_version v ON v.id=m.base_version_id JOIN property.financial_year fy ON fy.id=v.financial_year_id WHERE m.id=$1`, [modelId]);
    if (!m) throw new NotFoundException('There is no such plan.');
    const [sc] = scenarioId ? await this.tenant.query<any>(council, `SELECT * FROM property.ltfp_scenario WHERE id=$1 AND model_id=$2`, [scenarioId, modelId])
      : await this.tenant.query<any>(council, `SELECT * FROM property.ltfp_scenario WHERE model_id=$1 ORDER BY is_base DESC, code LIMIT 1`, [modelId]);
    if (!sc) throw new NotFoundException('There is no such scenario in this plan.');
    const as = await this.tenant.query<any>(council, `SELECT * FROM property.ltfp_assumption WHERE scenario_id=$1`, [sc.id]);
    const base = await this.tenant.query<any>(council,
      `SELECT a.id, a.code, a.name, a.account_type, a.ltfp_driver, sum(l.amount) AS amount FROM property.budget_line l JOIN property.gl_account a ON a.id=l.account_id WHERE l.version_id=$1 GROUP BY a.id ORDER BY a.account_type DESC, a.code`, [m.base_version_id]);
    const pick = (list: any[], year: number) => list.find((x) => Number(x.year_no) === year) || list.find((x) => x.year_no == null);
    const rateFor = (acc: any, year: number) => {
      const accA = pick(as.filter((x) => x.scope === 'account' && x.account_id === acc.id), year);
      const typeA = pick(as.filter((x) => x.scope === 'account_type' && x.account_type === acc.account_type), year);
      const drvA = acc.ltfp_driver ? pick(as.filter((x) => x.scope === 'global' && x.driver === acc.ltfp_driver), year) : null;
      const cpiA = pick(as.filter((x) => x.scope === 'global' && x.driver === 'cpi'), year);
      const growth = pick(as.filter((x) => x.scope === 'global' && x.driver === 'growth'), year);
      const chosen = accA || typeA || drvA || cpiA;
      return { percent: Number(chosen?.percent || 0) + Number(growth?.percent || 0), from: chosen ? (chosen === accA ? 'account' : chosen === typeA ? 'account type' : chosen === drvA ? acc.ltfp_driver : 'cpi') : 'none' };
    };
    const startYear = new Date(String(m.start_date instanceof Date ? m.start_date.toISOString() : m.start_date).slice(0, 10) + 'T00:00:00Z').getUTCFullYear();
    const labels = Array.from({ length: m.years }, (_, i) => `${startYear + i}/${String((startYear + i + 1) % 100).padStart(2, '0')}`);
    /* WP15.20, WP15.21: a figure put in for an account and a year, from a
       register or typed by an officer, replaces the inflated one for that year,
       and the years after it grow from it. */
    const ovs = await this.tenant.query<any>(council, `SELECT o.account_id, o.year_no, o.amount, o.source, a.code, a.name, a.account_type, a.ltfp_driver FROM property.ltfp_override o JOIN property.gl_account a ON a.id=o.account_id WHERE o.scenario_id=$1`, [sc.id]);
    for (const o of ovs) if (!base.some((b) => b.id === o.account_id)) base.push({ id: o.account_id, code: o.code, name: o.name, account_type: o.account_type, ltfp_driver: o.ltfp_driver, amount: 0 });
    const accounts = base.map((a) => {
      const mine = ovs.filter((o) => o.account_id === a.id);
      const ov = (y: number) => mine.find((o) => Number(o.year_no) === y);
      const years = [ov(1) ? r2(ov(1).amount) : r2(a.amount)];
      const rates: number[] = [0];
      const sources: Array<string | null> = [ov(1)?.source || null];
      for (let y = 2; y <= m.years; y++) {
        const r = rateFor(a, y); rates.push(r.percent);
        const o = ov(y); years.push(o ? r2(o.amount) : r2(years[y - 2] * (1 + r.percent / 100))); sources.push(o?.source || null);
      }
      return { accountId: a.id, code: a.code, name: a.name, accountType: a.account_type, driver: a.ltfp_driver || 'cpi', years, rates, sources };
    });
    const sumType = (t: string, i: number) => r2(accounts.filter((a) => a.accountType === t).reduce((s, a) => s + a.years[i], 0));
    const summary = labels.map((label, i) => { const income = sumType('income', i), expense = sumType('expense', i); return { year: i + 1, label, income, expense, operatingResult: r2(income - expense), capital: sumType('asset', i) }; });
    return { modelId, scenarioId: sc.id, scenario: sc.name, years: m.years, labels, accounts, summary };
  }
  /* ---- WP15.18 to WP15.21: the registers, year by year, and putting them in --------- */
  private async planYears(council: string, modelId: string) {
    const [m] = await this.tenant.query<any>(council, `SELECT m.id, m.years, fy.start_date FROM property.ltfp_model m JOIN property.budget_version v ON v.id=m.base_version_id JOIN property.financial_year fy ON fy.id=v.financial_year_id WHERE m.id=$1`, [modelId]);
    if (!m) throw new NotFoundException('There is no such plan.');
    const startYear = new Date(String(m.start_date instanceof Date ? m.start_date.toISOString() : m.start_date).slice(0, 10) + 'T00:00:00Z').getUTCFullYear();
    return Array.from({ length: m.years }, (_, i) => ({ yearNo: i + 1, label: `${startYear + i}/${String((startYear + i + 1) % 100).padStart(2, '0')}`, from: `${startYear + i}-07-01`, to: `${startYear + i + 1}-06-30`, fyStart: startYear + i }));
  }

  /** What each register says for each year of the plan, with the account it
   *  belongs to. */
  async registerFeeds(council: string, modelId: string) {
    const years = await this.planYears(council, modelId);
    const acct = async (sql: string, p: any[] = []) => (await this.tenant.query<any>(council, sql, p))[0] || null;
    const lines: any[] = [];
    const push = (source: string, label: string, account: any, values: number[], note: string) => {
      if (values.some((v) => Math.abs(v) >= 0.005)) lines.push({ source, label, accountId: account?.id || null, accountCode: account?.code || null, accountName: account?.name || null, values: values.map(r2), note });
    };
    /* Depreciation: each asset in service at straight line, (cost less residual)
       over its life, until it is fully depreciated. */
    const assets = await this.tenant.query<any>(council,
      `SELECT acquisition_cost AS cost, COALESCE(residual_value,0) AS residual, COALESCE(accumulated_depreciation,0) AS accum, useful_life_years AS life
         FROM property.asset WHERE COALESCE(status,'active') NOT IN ('disposed','written_off') AND useful_life_years > 0 AND acquisition_cost > 0`).catch(() => [] as any[]);
    const dep = years.map((y) => assets.reduce((t, a) => {
      const base = Number(a.cost) - Number(a.residual), annual = base / Number(a.life);
      const left = Math.max(0, base - Number(a.accum) - annual * (y.yearNo - 1));
      return t + Math.min(annual, left);
    }, 0));
    push('asset_register', 'Depreciation of the assets in service', await acct(`SELECT id, code, name FROM property.gl_account WHERE wa_nature='depreciation' AND account_type='expense' ORDER BY code LIMIT 1`), dep, 'Straight line on each asset in service until it is fully depreciated; new works add to it from the year after they are finished.');
    /* Capital works from the works program, by planned year. */
    const works = await this.tenant.query<any>(council, `SELECT planned_year, COALESCE(sum(estimated_cost),0) AS cost FROM property.asset_works_program WHERE COALESCE(status,'planned') NOT IN ('cancelled','complete') GROUP BY planned_year`).catch(() => [] as any[]);
    const wip = await acct(`SELECT id, code, name FROM property.gl_account WHERE account_type='asset' AND (name ILIKE '%work in progress%' OR name ILIKE '%capital work%' OR name ILIKE '%WIP%') ORDER BY code LIMIT 1`);
    push('works_program', 'Capital works in the works program', wip, years.map((y) => works.filter((w) => Number(w.planned_year) === y.fyStart + 1).reduce((t, w) => t + Number(w.cost), 0)), 'The works program\'s estimated cost in the financial year each work is planned for (2027 is 2026/27).');
    /* WP10.16: the asset renewal forecast, Asset Vision's for the classes it
       has a current forecast for and LGERP's own for the rest. It is an
       ALTERNATIVE to the works program line above, not an addition: both are
       capital spending on the same account, and a scenario takes one or the
       other (applyRegisterFeeds refuses both). */
    const cf = await this.assetFeed.combinedForecast(council, years.length, years[0].fyStart + 1).catch(() => null);
    if (cf) {
      const capital = years.map((_, i) => cf.classes.reduce((t: number, k: any) => t + Number(k.values[i] || 0), 0));
      const avNote = cf.currentForecast ? `Asset Vision forecast ${cf.currentForecast.importNumber} for the classes it covers, ` : '';
      push('asset_forecast', 'Asset renewal forecast (Asset Management Plans)', wip, capital,
        `${avNote}iConciergeCRM's renewal forecast from remaining life for the others. Use this or the works program, not both.`);
    }
    /* Loan interest and principal from the repayment schedules. */
    const rep = await this.tenant.query<any>(council,
      `SELECT b.interest_account_code AS acc, r.due_date::text AS d, r.interest, r.principal FROM property.borrowing_repayment r JOIN property.borrowing b ON b.id=r.borrowing_id WHERE COALESCE(b.status,'active') NOT IN ('repaid','cancelled')`).catch(() => [] as any[]);
    const byAcc = new Map<string, any[]>(); for (const r of rep) { const k = r.acc || ''; byAcc.set(k, [...(byAcc.get(k) || []), r]); }
    for (const [code, rs] of byAcc) {
      const a = await acct(code ? `SELECT id, code, name FROM property.gl_account WHERE code=$1` : `SELECT id, code, name FROM property.gl_account WHERE wa_nature='finance_costs' ORDER BY code LIMIT 1`, code ? [code] : []);
      push('borrowings', 'Loan interest from the repayment schedules', a, years.map((y) => rs.filter((r) => r.d >= y.from && r.d <= y.to).reduce((t, r) => t + Number(r.interest), 0)), 'Interest on each loan as scheduled.');
    }
    const principal = years.map((y) => rep.filter((r) => r.d >= y.from && r.d <= y.to).reduce((t, r) => t + Number(r.principal), 0));
    if (principal.some((v) => v > 0)) lines.push({ source: 'borrowings', label: 'Loan principal repaid (financing, not an operating figure)', accountId: null, accountCode: null, accountName: null, values: principal.map(r2), note: 'Shown for the cash position; it is not put into an income or expense account.' });
    /* Lease income from the charges on the leases in force. */
    const leases = await this.tenant.query<any>(council,
      `SELECT c.revenue_account_id AS acc, c.amount, c.frequency, GREATEST(c.effective_from, l.start_date)::text AS f, LEAST(COALESCE(c.effective_to, l.end_date), l.end_date)::text AS t
         FROM property.lease_charge c JOIN property.lease_agreement l ON l.id=c.lease_id WHERE c.is_active AND l.state NOT IN ('terminated','expired','draft')`).catch(() => [] as any[]);
    const perYear: Record<string, number> = { weekly: 52, fortnightly: 26, monthly: 12, quarterly: 4, half_yearly: 2, annual: 1, annually: 1, yearly: 1 };
    const byLeaseAcc = new Map<string, any[]>(); for (const l of leases) { const k = l.acc || ''; byLeaseAcc.set(k, [...(byLeaseAcc.get(k) || []), l]); }
    for (const [id, ls] of byLeaseAcc) {
      const a = id ? await acct(`SELECT id, code, name FROM property.gl_account WHERE id=$1`, [id]) : null;
      push('leases', 'Lease and licence income from the leases in force', a, years.map((y) => ls.reduce((t, l) => {
        const f = (l.f || y.from) > y.from ? l.f : y.from, to = l.t && l.t < y.to ? l.t : y.to;
        if (to < f) return t;
        const share = (new Date(to + 'T00:00:00Z').getTime() - new Date(f + 'T00:00:00Z').getTime() + 86400000) / (365 * 86400000);
        return t + Number(l.amount) * (perYear[String(l.frequency || 'annual')] || 1) * Math.min(1, share);
      }, 0)), 'Each charge at its frequency, for the part of the year the lease runs; reviews are not anticipated.');
    }
    /* Grant income, spread over the grant's term. */
    const grants = await this.tenant.query<any>(council, `SELECT income_account_code AS acc, amount, start_date::text AS f, end_date::text AS t FROM property.grant_award WHERE COALESCE(status,'active') NOT IN ('declined','cancelled','acquitted')`).catch(() => [] as any[]);
    const byGrantAcc = new Map<string, any[]>(); for (const g of grants) { const k = g.acc || ''; byGrantAcc.set(k, [...(byGrantAcc.get(k) || []), g]); }
    for (const [code, gs] of byGrantAcc) {
      const a = code ? await acct(`SELECT id, code, name FROM property.gl_account WHERE code=$1`, [code]) : await acct(`SELECT id, code, name FROM property.gl_account WHERE wa_nature='grants_operating' ORDER BY code LIMIT 1`);
      push('grants', 'Grant income over each grant\'s term', a, years.map((y) => gs.reduce((t, g) => {
        if (!g.f) return t; const end = g.t || g.f;
        /* By whole months, the way a funding agreement and a financial year are
           both counted: a three year grant is a third a year, not a share of
           days that a leap year tips. */
        const mon = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;
        const total = mon(end) - mon(g.f) + 1;
        const f = g.f > y.from ? g.f : y.from, to = end < y.to ? end : y.to;
        if (to < f || total <= 0) return t;
        return t + Number(g.amount) * ((mon(to) - mon(f) + 1) / total);
      }, 0)), 'Each grant spread evenly by month over its start and end dates.');
    }
    return { modelId, years: years.map((y) => ({ yearNo: y.yearNo, label: y.label })), lines };
  }

  /** Put the register figures into a scenario for the chosen sources. A figure
   *  an officer typed is never overwritten. */
  async applyRegisterFeeds(council: string, user: string | null, scenarioId: string, dto: any) {
    const [sc] = await this.tenant.query<any>(council, `SELECT id, model_id FROM property.ltfp_scenario WHERE id=$1`, [scenarioId]);
    if (!sc) throw new NotFoundException('There is no such scenario.');
    const [m] = await this.tenant.query<any>(council, `SELECT status FROM property.ltfp_model WHERE id=$1`, [sc.model_id]);
    if (m?.status === 'accepted') throw new BadRequestException('This plan has been accepted. Copy it to change it.');
    const want: string[] = Array.isArray(dto?.sources) && dto.sources.length ? dto.sources : ['asset_register', 'works_program', 'borrowings', 'leases', 'grants'];
    if (want.includes('asset_forecast') && want.includes('works_program')) throw new BadRequestException('The asset renewal forecast and the works program are both capital spending on the same account. Choose one of them, or the plan counts the same renewals twice.');
    const feeds = await this.registerFeeds(council, sc.model_id);
    let put = 0, kept = 0;
    await this.tenant.withUser(council, user, async (c) => {
      for (const l of feeds.lines.filter((x) => want.includes(x.source) && x.accountId)) {
        for (let i = 0; i < l.values.length; i++) {
          const r = await c.query(
            `INSERT INTO property.ltfp_override (scenario_id, account_id, year_no, amount, source, note, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (scenario_id, account_id, year_no) DO UPDATE SET amount=EXCLUDED.amount, source=EXCLUDED.source, note=EXCLUDED.note, updated_by=EXCLUDED.updated_by, updated_at=now()
              WHERE property.ltfp_override.source <> 'manual' RETURNING id`,
            [scenarioId, l.accountId, i + 1, l.values[i], l.source, l.label, user]);
          if (r.rowCount) put++; else kept++;
        }
      }
    });
    return { scenarioId, figures: put, keptManual: kept };
  }

  /** WP15.20: an officer's own figure for an account and year, which the
   *  registers never overwrite; clearing it lets the plan inflate again. */
  async saveOverride(council: string, user: string | null, scenarioId: string, dto: any) {
    const y = Number(dto?.yearNo);
    if (!dto?.accountId || !(y >= 1 && y <= 10)) throw new BadRequestException('Choose the account and the year.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.amount === null || dto.amount === '') {
        await c.query(`DELETE FROM property.ltfp_override WHERE scenario_id=$1 AND account_id=$2 AND year_no=$3`, [scenarioId, dto.accountId, y]);
        return { cleared: true };
      }
      if (!Number.isFinite(Number(dto.amount))) throw new BadRequestException('The figure is an amount.');
      await c.query(`INSERT INTO property.ltfp_override (scenario_id, account_id, year_no, amount, source, note, updated_by) VALUES ($1,$2,$3,$4,'manual',$5,$6)
                     ON CONFLICT (scenario_id, account_id, year_no) DO UPDATE SET amount=EXCLUDED.amount, source='manual', note=EXCLUDED.note, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [scenarioId, dto.accountId, y, r2(dto.amount), dto.note || null, user]);
      return { saved: true };
    });
  }
  /** WP15.10: the operating result of every scenario side by side. */
  async compare(council: string, modelId: string) {
    const scenarios = await this.tenant.query<any>(council, `SELECT id FROM property.ltfp_scenario WHERE model_id=$1 ORDER BY is_base DESC, code`, [modelId]);
    if (!scenarios.length) throw new NotFoundException('There is no such plan.');
    const out: any[] = [];
    for (const s of scenarios) { const p = await this.project(council, modelId, s.id); out.push({ scenarioId: s.id, scenario: p.scenario, summary: p.summary }); }
    return { labels: (await this.project(council, modelId, scenarios[0].id)).labels, scenarios: out };
  }
  /** WP15.16: year one against the budget it came from and the ledger
   *  budget, account by account, with the differences. */
  async reconcile(council: string, modelId: string) {
    const p = await this.project(council, modelId);
    const [m] = await this.tenant.query<any>(council, `SELECT m.base_version_id, v.financial_year_id FROM property.ltfp_model m JOIN property.budget_version v ON v.id=m.base_version_id WHERE m.id=$1`, [modelId]);
    const ledger = new Map<string, number>((await this.tenant.query<any>(council, `SELECT account_id, amount FROM property.gl_budget WHERE financial_year_id=$1 AND period_no IS NULL`, [m.financial_year_id])).map((r) => [r.account_id, Number(r.amount)]));
    const ids = new Set([...p.accounts.map((a) => a.accountId), ...ledger.keys()]);
    const acc = await this.tenant.query<any>(council, `SELECT id, code, name, account_type FROM property.gl_account WHERE id = ANY($1::uuid[]) AND account_type IN ('income','expense','asset')`, [[...ids]]);
    const rows = acc.map((a) => {
      const plan = p.accounts.find((x) => x.accountId === a.id)?.years[0] || 0;
      const lb = r2(ledger.get(a.id) || 0);
      return { accountId: a.id, code: a.code, name: a.name, accountType: a.account_type, plan, ledgerBudget: lb, difference: r2(plan - lb) };
    }).sort((x, y) => x.code.localeCompare(y.code));
    const differences = rows.filter((r) => Math.abs(r.difference) >= 0.01);
    return { modelId, rows, differences: differences.length, reconciled: differences.length === 0, plan: p.summary[0] };
  }
  /** WP15.16: the council's acceptance, recorded with its resolution. */
  async accept(council: string, user: string | null, modelId: string, dto: any) {
    if (!String(dto.resolution || '').trim()) throw new BadRequestException('Give the council resolution that accepted the plan.');
    const d = /^\d{4}-\d{2}-\d{2}$/.test(dto.date || '') ? dto.date : new Date().toISOString().slice(0, 10);
    return this.tenant.withUser(council, user, async (c) => {
      await this.assertDraft(c, modelId);
      await c.query(`UPDATE property.ltfp_model SET status='accepted', accepted_at=$2, accepted_by=$3, resolution=$4, acceptance_note=$5 WHERE id=$1`, [modelId, d, user, String(dto.resolution).trim(), dto.note || null]);
      return { status: 'accepted', acceptedAt: d };
    });
  }
  /** WP15.15: a plan copied, with its scenarios and assumptions, onto a new
   *  base version: the model rebuilt for next year. */
  async copyModel(council: string, user: string | null, modelId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const m = await this.model(c, modelId);
      const id = (await c.query(`INSERT INTO property.ltfp_model (name, base_version_id, years, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
        [String(dto.name || `${m.name} (copy)`).trim(), dto.baseVersionId || m.base_version_id, dto.years ? Number(dto.years) : m.years, user])).rows[0].id;
      for (const s of (await c.query(`SELECT * FROM property.ltfp_scenario WHERE model_id=$1`, [modelId])).rows) {
        const sid = (await c.query(`INSERT INTO property.ltfp_scenario (model_id, code, name, is_base, description) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [id, s.code, s.name, s.is_base, s.description])).rows[0].id;
        await c.query(`INSERT INTO property.ltfp_assumption (scenario_id, scope, driver, account_type, account_id, year_no, percent, note) SELECT $2, scope, driver, account_type, account_id, year_no, percent, note FROM property.ltfp_assumption WHERE scenario_id=$1`, [s.id, sid]);
      }
      return { id };
    });
  }
  /** WP15.17: who changed the plan and its assumptions, and when. */
  history(council: string, modelId: string) {
    return this.tenant.query(council,
      `SELECT a.entity_table AS "table", a.action, a.changed_at AS "changedAt", u.display_name AS "changedBy", a.changed_keys AS "changedKeys",
              COALESCE(a.new_data, a.old_data)->>'driver' AS driver, COALESCE(a.new_data, a.old_data)->>'percent' AS percent, a.old_data->>'percent' AS "oldPercent", COALESCE(a.new_data, a.old_data)->>'status' AS status
         FROM audit.audit_log a LEFT JOIN platform.app_user u ON u.id=a.changed_by
        WHERE a.entity_schema='property' AND (
              (a.entity_table='ltfp_model' AND a.record_id=$1)
           OR (a.entity_table='ltfp_scenario' AND COALESCE(a.new_data, a.old_data)->>'model_id'=$1)
           OR (a.entity_table='ltfp_assumption' AND COALESCE(a.new_data, a.old_data)->>'scenario_id' IN (SELECT id::text FROM property.ltfp_scenario WHERE model_id=$1::uuid)))
        ORDER BY a.changed_at DESC, a.id DESC LIMIT 500`, [modelId]);
  }
}
