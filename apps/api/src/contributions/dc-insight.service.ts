import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { round2, ymd, todayYmd, isUuid, isYmd, FY_RE, fyOf, fyLabel, fyStartYear, fyBounds, fyRange, addMonths, addDays, daysBetween } from './dc-common';

/* =============================================================================
 * WHAT IS OWED, WHAT WILL COME IN, AND WHETHER IT IS ENOUGH
 * (BTC-SPEC-DC-01: DC-05, DC-06, DC-08, DC-13).
 *
 * Four questions a council is asked about contributions and could not answer
 * from the register alone:
 *
 *   How much is owed, and how late is it?          outstanding()   DC-06
 *   What will come in over the next ten years?     forecast()      DC-05
 *   Can the works schedule be paid for, and when   fundingGap()    DC-08
 *     does it stop being possible?
 *   What does the whole picture look like?         dashboard()     DC-13
 *
 * THE DASHBOARD TILE IS ITS OWN LIST, SUMMED. Every tile is computed by drill()
 * and the figure on it is the total of the rows drill() returns for the same
 * filters. A tile and the list behind it cannot disagree because there is only
 * one query.
 * ===========================================================================*/

const OPEN_WORK = `w.status NOT IN ('completed','abandoned')`;
const BUCKETS = ['notDue', 'due', 'd30', 'd60', 'd90'] as const;
export const BUCKET_LABEL: Record<string, string> = { notDue: 'Not yet due', due: 'Due (under 30 days)', d30: '30 to 59 days', d60: '60 to 89 days', d90: '90 days or more' };
const SOURCES = ['levied', 'approved', 'agreements', 'growth'] as const;
export const FORECAST_SOURCE_LABEL: Record<string, string> = {
  levied: 'Levied, not yet paid', approved: 'Approved, not yet levied', agreements: 'Planning agreement money', growth: 'Growth assumptions',
};

@Injectable()
export class DcInsightService {
  constructor(private readonly tenant: TenantService) {}

  private q<T = any>(council: string, sql: string, p: any[] = []) { return this.tenant.query<T>(council, sql, p); }

  private async settings(council: string) {
    const [s] = await this.q<any>(council, `SELECT * FROM property.contribution_settings WHERE id=1`);
    return s || { funds_held_warn_years: 5, programme_horizon_years: 10, expected_payment_lag_months: 12, proposal_lag_months: 18 };
  }

  // ===========================================================================
  // DC-06 OUTSTANDING AND AGEING
  // ===========================================================================
  /** The filter both the outstanding report and the register count use, so the
   *  two totals are of the same set. */
  private levyFilter(f: any, p: any[]) {
    const where = [`l.status='outstanding'`];
    const add = (sql: string, v: any) => { p.push(v); where.push(sql.replace(/\$\?/g, `$${p.length}`)); };
    if (isUuid(f.planId)) add(`l.plan_id=$?`, f.planId);
    if (f.catchment) add(`pl.catchment=$?`, String(f.catchment));
    if (isUuid(f.applicationId)) add(`l.application_id=$?`, f.applicationId);
    if (f.application) add(`a.application_number ILIKE $?`, `%${f.application}%`);
    if (isUuid(f.propertyId)) add(`COALESCE(l.property_id, a.property_id)=$?`, f.propertyId);
    if (f.property) add(`pp.formatted_address ILIKE $?`, `%${f.property}%`);
    if (f.developer) add(`COALESCE(cu.full_name, a.applicant_name) ILIKE $?`, `%${f.developer}%`);
    if (isUuid(f.projectId)) add(`l.project_id=$?`, f.projectId);
    return where.join(' AND ');
  }

  async outstanding(council: string, f: any = {}) {
    const p: any[] = [];
    const where = this.levyFilter(f, p);
    const rows = await this.q<any>(council,
      `SELECT l.id, l.levy_number AS "levyNumber", l.pay_reference AS "payReference", l.description, l.amount AS base,
              l.levied_date AS "leviedDate", l.due_trigger AS "dueTrigger", l.due_date AS "dueDate",
              pl.id AS "planId", pl.code AS "planCode", pl.name AS "planName", pl.catchment,
              a.id AS "applicationId", a.application_number AS "applicationNumber",
              COALESCE(cu.full_name, a.applicant_name) AS developer,
              pp.id AS "propertyId", pp.formatted_address AS address,
              pr.id AS "projectId", pr.code AS "projectCode",
              ar.kind AS "arrangementKind", ar.deferred_until AS "deferredUntil", ar.instalments, ar.first_due AS "firstDue", ar.interval_months AS "intervalMonths",
              CASE WHEN i0.v > 0 AND i1.v > 0 THEN round(i1.v / i0.v, 8) ELSE 1 END AS factor
         FROM property.contribution_levy l
         JOIN property.contribution_plan pl ON pl.id=l.plan_id
         LEFT JOIN property.da_application a ON a.id=l.application_id
         LEFT JOIN property.customer cu ON cu.id=a.applicant_customer_id
         LEFT JOIN property.property pp ON pp.id=COALESCE(l.property_id, a.property_id)
         LEFT JOIN property.infrastructure_project pr ON pr.id=l.project_id
         LEFT JOIN property.contribution_levy_arrangement ar ON ar.levy_id=l.id AND ar.is_active
         LEFT JOIN LATERAL (SELECT index_value v FROM property.contribution_index WHERE period_date <= l.levied_date ORDER BY period_date DESC LIMIT 1) i0 ON true
         LEFT JOIN LATERAL (SELECT index_value v FROM property.contribution_index WHERE period_date <= current_date ORDER BY period_date DESC LIMIT 1) i1 ON true
        WHERE ${where}
        ORDER BY l.due_date NULLS LAST, l.levied_date`, p);
    const today = todayYmd();
    const out = rows.map((r) => {
      const due = r.arrangementKind === 'deferred' && r.deferredUntil ? ymd(r.deferredUntil)
        : r.arrangementKind === 'instalments' && r.firstDue ? ymd(r.firstDue)
          : r.dueDate ? ymd(r.dueDate) : null;
      const past = due ? daysBetween(due, today) : null;
      const bucket = past == null || past < 0 ? 'notDue' : past < 30 ? 'due' : past < 60 ? 'd30' : past < 90 ? 'd60' : 'd90';
      const factor = Number(r.factor) || 1;
      const schedule = r.arrangementKind === 'instalments'
        ? Array.from({ length: Number(r.instalments) }, (_, i) => ({ n: i + 1, due: addMonths(ymd(r.firstDue), i * Number(r.intervalMonths)), amount: round2(Number(r.base) / Number(r.instalments)) }))
        : null;
      return {
        ...r, base: round2(r.base), effectiveDue: due, daysPastDue: past != null && past > 0 ? past : 0, bucket,
        indexFactor: factor, payableToday: round2(Number(r.base) * factor),
        arrangement: r.arrangementKind === 'deferred' ? `Deferred to ${ymd(r.deferredUntil)}`
          : r.arrangementKind === 'instalments' ? `${r.instalments} instalments every ${r.intervalMonths} month${Number(r.intervalMonths) === 1 ? '' : 's'} from ${ymd(r.firstDue)}` : null,
        schedule,
      };
    });
    const ageing = Object.fromEntries(BUCKETS.map((b) => [b, {
      label: BUCKET_LABEL[b], count: out.filter((r) => r.bucket === b).length,
      base: round2(out.filter((r) => r.bucket === b).reduce((t, r) => t + r.base, 0)),
      payableToday: round2(out.filter((r) => r.bucket === b).reduce((t, r) => t + r.payableToday, 0)),
    }]));
    const totalBase = round2(out.reduce((t, r) => t + r.base, 0));
    const totalPayable = round2(out.reduce((t, r) => t + r.payableToday, 0));
    /* THE REGISTER'S OWN TOTAL FOR THE SAME FILTERS, counted separately in the
       database so the screen can show that the two agree rather than assert it. */
    const p2: any[] = [];
    const [reg] = await this.q<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(l.amount),0) AS total
         FROM property.contribution_levy l JOIN property.contribution_plan pl ON pl.id=l.plan_id
         LEFT JOIN property.da_application a ON a.id=l.application_id LEFT JOIN property.customer cu ON cu.id=a.applicant_customer_id
         LEFT JOIN property.property pp ON pp.id=COALESCE(l.property_id, a.property_id)
        WHERE ${this.levyFilter(f, p2)}`, p2);
    const group = (key: string, label: (r: any) => string) => {
      const m = new Map<string, any>();
      for (const r of out) {
        const k = String(r[key] || '');
        if (!m.has(k)) m.set(k, { key: k || null, label: label(r), count: 0, base: 0, payableToday: 0 });
        const g = m.get(k); g.count++; g.base = round2(g.base + r.base); g.payableToday = round2(g.payableToday + r.payableToday);
      }
      return [...m.values()].sort((a, b) => b.base - a.base);
    };
    return {
      asAt: today, rows: out, ageing, totalBase, totalPayable,
      registerCount: Number(reg?.n || 0), registerTotal: round2(reg?.total || 0),
      agrees: round2(reg?.total || 0) === totalBase && Number(reg?.n || 0) === out.length,
      byPlan: group('planId', (r) => `${r.planCode} ${r.planName}`),
      byDevelopment: group('applicationId', (r) => r.applicationNumber || 'No application'),
      byDeveloper: group('developer', (r) => r.developer || 'Not recorded'),
      byProperty: group('propertyId', (r) => r.address || 'No property'),
      byProject: group('projectId', (r) => r.projectCode || 'No project'),
    };
  }

  /** Defer a levy, or put it on instalments. One live arrangement per levy. */
  async setArrangement(council: string, user: string | null, officerName: string | null, levyId: string, dto: any) {
    const kind = String(dto?.kind || '');
    if (!['deferred', 'instalments', 'none'].includes(kind)) throw new BadRequestException('An arrangement is a deferral or instalments, or none to end one.');
    const approver = String(dto?.approvedByName || officerName || '').trim();
    return this.tenant.withUser(council, user, async (c) => {
      const [l] = (await c.query(`SELECT status FROM property.contribution_levy WHERE id=$1 FOR UPDATE`, [levyId])).rows;
      if (!l) throw new NotFoundException('That levy does not exist.');
      if (l.status !== 'outstanding') throw new BadRequestException('Only an outstanding levy can be deferred or put on instalments.');
      await c.query(`UPDATE property.contribution_levy_arrangement SET is_active=false WHERE levy_id=$1 AND is_active`, [levyId]);
      if (kind === 'none') return { levyId, arrangement: null };
      if (!approver) throw new BadRequestException('Name who approved the arrangement.');
      if (kind === 'deferred' && !isYmd(dto?.deferredUntil)) throw new BadRequestException('Give the date the levy is deferred to.');
      if (kind === 'instalments') {
        if (!(Number(dto?.instalments) >= 2 && Number(dto?.instalments) <= 60)) throw new BadRequestException('Instalments are between 2 and 60.');
        if (!isYmd(dto?.firstDue)) throw new BadRequestException('Give the date the first instalment is due.');
        if (!(Number(dto?.intervalMonths) >= 1 && Number(dto?.intervalMonths) <= 12)) throw new BadRequestException('Instalments fall due every 1 to 12 months.');
      }
      const r = await c.query(
        `INSERT INTO property.contribution_levy_arrangement (levy_id, kind, deferred_until, instalments, first_due, interval_months, approved_by_name, reason, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [levyId, kind, kind === 'deferred' ? dto.deferredUntil : null, kind === 'instalments' ? Number(dto.instalments) : null,
         kind === 'instalments' ? dto.firstDue : null, kind === 'instalments' ? Number(dto.intervalMonths) : null, approver, dto.reason || null, user]);
      return { levyId, arrangementId: r.rows[0].id, kind };
    });
  }

  // ===========================================================================
  // DC-05 FORECAST
  // ===========================================================================
  async scenarios(council: string) {
    await this.ensureBase(council);
    return this.q(council,
      `SELECT s.id, s.name, s.kind, s.index_pct AS "indexPct", s.notes,
              (SELECT count(*)::int FROM property.contribution_growth_assumption g WHERE g.scenario_id=s.id) AS assumptions
         FROM property.contribution_forecast_scenario s ORDER BY CASE s.kind WHEN 'base' THEN 0 WHEN 'low' THEN 1 WHEN 'high' THEN 2 ELSE 3 END, s.name`);
  }
  private async ensureBase(council: string) {
    const [s] = await this.q<any>(council, `SELECT id FROM property.contribution_forecast_scenario WHERE kind='base' ORDER BY created_at LIMIT 1`);
    if (s) return s.id as string;
    return this.tenant.withUser(council, null, async (c) => (await c.query(
      `INSERT INTO property.contribution_forecast_scenario (name, kind) VALUES ('Base', 'base') ON CONFLICT (name) DO UPDATE SET name=EXCLUDED.name RETURNING id`)).rows[0].id);
  }

  /** A scenario, optionally copied from another with its growth scaled, which is
   *  how a council makes its low and high cases from its base case. */
  async saveScenario(council: string, user: string | null, dto: any) {
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('Name the scenario.');
    const kind = String(dto?.kind || 'custom');
    if (!['base', 'low', 'high', 'custom'].includes(kind)) throw new BadRequestException('A scenario is base, low, high or custom.');
    const pct = dto?.indexPct == null || dto.indexPct === '' ? 3 : Number(dto.indexPct);
    if (!(pct >= -10 && pct <= 25)) throw new BadRequestException('The forecast index is between -10 and 25 per cent a year.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const r = await c.query(`UPDATE property.contribution_forecast_scenario SET name=$2, kind=$3, index_pct=$4, notes=$5 WHERE id=$1 RETURNING id`, [dto.id, name, kind, pct, dto.notes || null]);
        if (!r.rowCount) throw new NotFoundException('That scenario does not exist.');
        return { id: dto.id };
      }
      if ((await c.query(`SELECT 1 FROM property.contribution_forecast_scenario WHERE name=$1`, [name])).rowCount) throw new BadRequestException(`A scenario called "${name}" already exists.`);
      const id = (await c.query(`INSERT INTO property.contribution_forecast_scenario (name, kind, index_pct, notes, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [name, kind, pct, dto.notes || null, user])).rows[0].id;
      if (isUuid(dto?.copyFrom)) {
        const factor = dto?.growthFactorPct == null || dto.growthFactorPct === '' ? 1 : Number(dto.growthFactorPct) / 100;
        await c.query(`INSERT INTO property.contribution_growth_assumption (scenario_id, plan_id, financial_year, dwellings, lots, notes, created_by, updated_by)
                       SELECT $1, plan_id, financial_year, round(dwellings*$3, 2), round(lots*$3, 2), notes, $4, $4 FROM property.contribution_growth_assumption WHERE scenario_id=$2`,
          [id, dto.copyFrom, factor, user]);
      }
      return { id };
    });
  }

  async growth(council: string, scenarioId: string, planId?: string) {
    const p: any[] = [scenarioId]; let w = '';
    if (isUuid(planId)) { p.push(planId); w = ` AND g.plan_id=$2`; }
    return this.q(council,
      `SELECT g.id, g.plan_id AS "planId", pl.code AS "planCode", g.financial_year AS "financialYear", g.dwellings, g.lots, g.notes
         FROM property.contribution_growth_assumption g JOIN property.contribution_plan pl ON pl.id=g.plan_id
        WHERE g.scenario_id=$1${w} ORDER BY pl.code, g.financial_year`, p);
  }

  async saveGrowth(council: string, user: string | null, dto: any) {
    if (!isUuid(dto?.scenarioId) || !isUuid(dto?.planId)) throw new BadRequestException('Choose the scenario and the plan.');
    if (!FY_RE.test(String(dto?.financialYear || ''))) throw new BadRequestException("Give the financial year, written like '2027/28'.");
    const dw = Number(dto?.dwellings || 0), lots = Number(dto?.lots || 0);
    if (!(dw >= 0) || !(lots >= 0)) throw new BadRequestException('Dwellings and lots are 0 or more.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.contribution_growth_assumption (scenario_id, plan_id, financial_year, dwellings, lots, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
         ON CONFLICT (scenario_id, plan_id, financial_year) DO UPDATE SET dwellings=EXCLUDED.dwellings, lots=EXCLUDED.lots, notes=EXCLUDED.notes, updated_by=EXCLUDED.updated_by
         RETURNING id`, [dto.scenarioId, dto.planId, dto.financialYear, dw, lots, dto.notes || null, user]);
      return { id: r.rows[0].id };
    });
  }
  async removeGrowth(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.contribution_growth_assumption WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('That assumption does not exist.');
      return { removed: id };
    });
  }

  /**
   * Ten years of projected income by plan and year from four sources:
   *
   *   (a) LEVIED, NOT YET PAID: each outstanding levy, indexed to today, expected
   *       on its deferral or first instalment date, its due date, or failing both
   *       the council's expected lag after it was levied.
   *   (b) APPROVED, NOT YET LEVIED: levies proposed from consent conditions and
   *       awaiting an officer's review, and approved applications whose conditions
   *       match a contributions rule but have no levy, expected the proposal lag
   *       after determination.
   *   (c) PLANNING AGREEMENT MONEY: monetary obligations not yet received, on their
   *       due or expected date.
   *   (d) GROWTH: the officer's dwellings and lots per year, at the plan's current
   *       per-dwelling and per-lot rates.
   *
   * Every future amount is grown by the scenario's index from today to the middle
   * of the year it is expected in. Money expected before today is put in the
   * current year: it is late, not lost.
   */
  async forecast(council: string, q: any = {}) {
    const scenarioId = isUuid(q.scenarioId) ? q.scenarioId : await this.ensureBase(council);
    const [scen] = await this.q<any>(council, `SELECT id, name, kind, index_pct FROM property.contribution_forecast_scenario WHERE id=$1`, [scenarioId]);
    if (!scen) throw new NotFoundException('That forecast scenario does not exist.');
    const s = await this.settings(council);
    const horizon = Math.max(1, Math.min(20, Number(q.years || 10)));
    const years = fyRange(horizon);
    const today = todayYmd();
    const y0 = fyStartYear(years[0]);
    const pct = Number(scen.index_pct) / 100;
    const yearOf = (d: string | null) => {
      if (!d || d < today) return years[0];
      const fy = fyOf(d);
      return years.includes(fy) ? fy : null;
    };
    const grow = (amount: number, fy: string) => round2(amount * Math.pow(1 + pct, Math.max(0, fyStartYear(fy) - y0)));
    const planWhere: string[] = []; const pp: any[] = [];
    if (isUuid(q.planId)) { pp.push(q.planId); planWhere.push(`id=$${pp.length}`); }
    if (q.catchment) { pp.push(String(q.catchment)); planWhere.push(`catchment=$${pp.length}`); }
    const plans = await this.q<any>(council, `SELECT id, code, name, plan_type AS "planType", catchment FROM property.contribution_plan
                                               WHERE is_active${planWhere.length ? ' AND ' + planWhere.join(' AND ') : ''} ORDER BY code`, pp);
    const blank = () => Object.fromEntries(years.map((y) => [y, 0]));
    const lines = new Map<string, any>();
    for (const p of plans) lines.set(p.id, { ...p, sources: Object.fromEntries(SOURCES.map((k) => [k, blank()])), unscheduled: 0 });
    const NO_PLAN = 'agreements-no-plan';
    const put = (planId: string | null, src: string, fy: string | null, amount: number) => {
      let key = planId && lines.has(planId) ? planId : null;
      if (!key && src === 'agreements' && !isUuid(q.planId) && !q.catchment) {
        if (!lines.has(NO_PLAN)) lines.set(NO_PLAN, { id: null, code: 'PA', name: 'Planning agreements not credited to a plan', sources: Object.fromEntries(SOURCES.map((k) => [k, blank()])), unscheduled: 0 });
        key = NO_PLAN;
      }
      if (!key) return;
      const L = lines.get(key);
      if (!fy) { L.unscheduled = round2(L.unscheduled + amount); return; }
      L.sources[src][fy] = round2(L.sources[src][fy] + grow(amount, fy));
    };
    // (a) levied, not paid
    const levied = await this.outstanding(council, {});
    const lag = Number(s.expected_payment_lag_months ?? 12);
    for (const r of levied.rows) {
      const expected = r.effectiveDue || addMonths(ymd(r.leviedDate), lag);
      if (r.schedule) for (const i of r.schedule) put(r.planId, 'levied', yearOf(i.due), round2(i.amount * r.indexFactor));
      else put(r.planId, 'levied', yearOf(expected), r.payableToday);
    }
    // (b) approved, not levied
    const pLag = Number(s.proposal_lag_months ?? 18);
    const props = await this.q<any>(council,
      `SELECT pr.plan_id AS "planId", pr.indexed_amount AS amount, COALESCE(a.determination_date, a.consent_date, pr.created_at::date) AS d
         FROM property.contribution_levy_proposal pr JOIN property.da_application a ON a.id=pr.application_id WHERE pr.status='proposed'`);
    for (const r of props) put(r.planId, 'approved', yearOf(addMonths(ymd(r.d), pLag)), Number(r.amount));
    const ruled = await this.q<any>(council,
      `SELECT DISTINCT ON (a.id, rt.id) rt.plan_id AS "planId", rt.basis, rt.amount AS rate, cr.quantity_from AS qf,
              a.number_of_dwellings AS dw, a.number_of_lots AS lots, a.estimated_cost AS cost, COALESCE(a.determination_date, a.consent_date) AS d
         FROM property.da_application a
         JOIN property.da_condition dc ON dc.application_id=a.id
         JOIN property.contribution_condition_rule cr ON cr.is_active AND dc.text ILIKE '%' || cr.match_text || '%'
         JOIN property.contribution_rate rt ON rt.id=cr.rate_id AND rt.is_active
        WHERE a.determination='approved'
          AND NOT EXISTS (SELECT 1 FROM property.contribution_levy l WHERE l.application_id=a.id)
          AND NOT EXISTS (SELECT 1 FROM property.contribution_levy_proposal x WHERE x.application_id=a.id)`);
    for (const r of ruled) {
      const qty = r.qf === 'lots' ? Number(r.lots || 1) : r.qf === 'one' ? 1 : Number(r.dw || 1);
      const amt = r.basis === 'percent_cost' ? Number(r.rate) / 100 * Number(r.cost || 0) : r.basis === 'fixed' ? Number(r.rate) : Number(r.rate) * qty;
      put(r.planId, 'approved', yearOf(addMonths(ymd(r.d || today), pLag)), round2(amt));
    }
    // (c) planning agreement money
    const obl = await this.q<any>(council,
      `SELECT o.plan_id AS "planId", GREATEST(o.value - o.received_amount, 0) AS amount, COALESCE(o.due_date, o.expected_date) AS d
         FROM property.planning_agreement_obligation o JOIN property.planning_agreement a ON a.id=o.agreement_id
        WHERE o.obligation_type='monetary' AND o.status NOT IN ('paid','waived') AND a.status NOT IN ('terminated','discharged')`);
    for (const r of obl) if (Number(r.amount) > 0) put(r.planId, 'agreements', r.d ? yearOf(ymd(r.d)) : null, Number(r.amount));
    // (d) growth
    const rates = await this.q<any>(council,
      `SELECT plan_id AS "planId", COALESCE(sum(amount) FILTER (WHERE basis='per_dwelling'),0) AS dw, COALESCE(sum(amount) FILTER (WHERE basis='per_lot'),0) AS lot
         FROM property.contribution_rate WHERE is_active GROUP BY plan_id`);
    const rmap = new Map(rates.map((r) => [r.planId, r]));
    const gr = await this.q<any>(council, `SELECT plan_id AS "planId", financial_year AS fy, dwellings, lots FROM property.contribution_growth_assumption WHERE scenario_id=$1`, [scenarioId]);
    for (const g of gr) {
      if (!years.includes(g.fy)) continue;
      const r: any = rmap.get(g.planId) || { dw: 0, lot: 0 };
      const amt = Number(g.dwellings) * Number(r.dw) + Number(g.lots) * Number(r.lot);
      const L = lines.get(g.planId); if (!L) continue;
      L.sources.growth[g.fy] = round2(L.sources.growth[g.fy] + grow(amt, g.fy));
    }
    const out = [...lines.values()].map((L) => {
      const total = Object.fromEntries(years.map((y) => [y, round2(SOURCES.reduce((t, k) => t + Number(L.sources[k][y] || 0), 0))]));
      return { ...L, total, tenYear: round2(Object.values(total).reduce((t: number, v: any) => t + Number(v), 0)) };
    });
    const totals = {
      bySource: Object.fromEntries(SOURCES.map((k) => [k, Object.fromEntries(years.map((y) => [y, round2(out.reduce((t, L) => t + Number(L.sources[k][y] || 0), 0))]))])),
      byYear: Object.fromEntries(years.map((y) => [y, round2(out.reduce((t, L) => t + Number(L.total[y] || 0), 0))])),
      unscheduled: round2(out.reduce((t, L) => t + Number(L.unscheduled || 0), 0)),
    };
    return {
      scenario: { id: scen.id, name: scen.name, kind: scen.kind, indexPct: Number(scen.index_pct) },
      years, plans: out, totals, sourceLabels: FORECAST_SOURCE_LABEL,
      actualVsForecast: await this.actualVsForecast(council, { planId: q.planId, catchment: q.catchment, snapshotId: q.snapshotId }),
    };
  }

  /** Receipts in each of the last three years and this one, against what a
   *  saved forecast said they would be. By default the forecast is the latest
   *  one saved before this financial year began: last year's forecast. */
  async actualVsForecast(council: string, q: any = {}) {
    const cur = fyBounds();
    let snap: any = null;
    if (isUuid(q.snapshotId)) snap = (await this.q<any>(council, `SELECT * FROM property.contribution_forecast_snapshot WHERE id=$1`, [q.snapshotId]))[0];
    if (!snap) snap = (await this.q<any>(council, `SELECT * FROM property.contribution_forecast_snapshot WHERE saved_on < $1 ORDER BY saved_on DESC, created_at DESC LIMIT 1`, [cur.start]))[0];
    if (!snap) snap = (await this.q<any>(council, `SELECT * FROM property.contribution_forecast_snapshot ORDER BY saved_on DESC, created_at DESC LIMIT 1`))[0];
    const plans = await this.q<any>(council, `SELECT id, code, catchment FROM property.contribution_plan`);
    const inScope = (planId: string | null, code?: string) => {
      if (isUuid(q.planId)) return planId === q.planId;
      if (q.catchment) return plans.some((p) => (p.id === planId || p.code === code) && p.catchment === q.catchment);
      return true;
    };
    const years = [-3, -2, -1, 0].map((d) => fyLabel(cur.startYear + d));
    const rows: any[] = [];
    for (const y of years) {
      const b = fyBounds(y);
      const actual = await this.receiptsIn(council, b.start, b.end < todayYmd() ? b.end : todayYmd(), q);
      const yl = snap ? (snap.lines || []).filter((l: any) => l.financialYear === y && l.source === 'total' && inScope(l.planId, l.planCode)) : [];
      /* A year the saved forecast did not cover has no forecast, which is not
         the same thing as a forecast of nothing. */
      const forecast = snap && yl.length ? round2(yl.reduce((t: number, l: any) => t + Number(l.amount || 0), 0)) : null;
      rows.push({ financialYear: y, actual, forecast, variance: forecast == null ? null : round2(actual - forecast), toDate: y === cur.label });
    }
    return { snapshot: snap ? { id: snap.id, label: snap.label, savedOn: ymd(snap.saved_on), scenarioName: snap.scenario_name } : null, rows };
  }

  /** Cash received between two dates: levies paid (at what was collected) and
   *  agreement money, less refunds. */
  async receiptsIn(council: string, from: string, to: string, f: any = {}) {
    const p: any[] = [from, to]; const w: string[] = [];
    if (isUuid(f.planId)) { p.push(f.planId); w.push(`pl.id=$${p.length}`); }
    if (f.catchment) { p.push(String(f.catchment)); w.push(`pl.catchment=$${p.length}`); }
    const pw = w.length ? ' AND ' + w.join(' AND ') : '';
    const [r] = await this.q<any>(council,
      `SELECT COALESCE((SELECT sum(COALESCE(l.paid_amount, l.amount)) FROM property.contribution_levy l JOIN property.contribution_plan pl ON pl.id=l.plan_id
                         WHERE l.status='paid' AND l.paid_date BETWEEN $1 AND $2${pw}),0)
            + COALESCE((SELECT sum(o.received_amount) FROM property.planning_agreement_obligation o LEFT JOIN property.contribution_plan pl ON pl.id=o.plan_id
                         WHERE o.received_date BETWEEN $1 AND $2${w.length ? pw : ''}),0)
            - COALESCE((SELECT sum(r.amount) FROM property.contribution_refund r LEFT JOIN property.contribution_plan pl ON pl.id=r.plan_id
                         WHERE r.refund_date BETWEEN $1 AND $2${w.length ? pw : ''}),0) AS v`, p);
    return round2(r?.v || 0);
  }

  async saveSnapshot(council: string, user: string | null, officerName: string | null, dto: any) {
    const f = await this.forecast(council, { scenarioId: dto?.scenarioId });
    const label = String(dto?.label || '').trim() || `${f.scenario.name} forecast ${todayYmd()}`;
    const lines: any[] = [];
    for (const p of f.plans) for (const y of f.years) {
      for (const k of SOURCES) if (p.sources[k][y]) lines.push({ planId: p.id, planCode: p.code, financialYear: y, source: k, amount: p.sources[k][y] });
      lines.push({ planId: p.id, planCode: p.code, financialYear: y, source: 'total', amount: p.total[y] });
    }
    const savedOn = isYmd(dto?.savedOn) ? dto.savedOn : todayYmd();
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`INSERT INTO property.contribution_forecast_snapshot (scenario_id, scenario_name, label, saved_on, lines, saved_by, saved_by_name)
                               VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [f.scenario.id, f.scenario.name, label, savedOn, JSON.stringify(lines), user, officerName]);
      return { id: r.rows[0].id, label, lines: lines.length };
    });
  }
  snapshots(council: string) {
    return this.q(council, `SELECT id, scenario_name AS "scenarioName", label, saved_on AS "savedOn", saved_by_name AS "savedByName", jsonb_array_length(lines) AS lines
                              FROM property.contribution_forecast_snapshot ORDER BY saved_on DESC, created_at DESC`);
  }

  /** Base, low and high side by side: the total by year for each scenario. */
  async compareScenarios(council: string, q: any = {}) {
    const list = await this.scenarios(council);
    const out: any[] = [];
    for (const s of list as any[]) {
      const f = await this.forecast(council, { scenarioId: s.id, planId: q.planId, catchment: q.catchment });
      out.push({ id: s.id, name: s.name, kind: s.kind, byYear: f.totals.byYear, tenYear: round2(Object.values(f.totals.byYear).reduce((t: number, v: any) => t + Number(v), 0)) });
    }
    return { years: fyRange(10), scenarios: out };
  }

  // ===========================================================================
  // DC-08 FUNDING GAP AND DELIVERY
  // ===========================================================================
  async fundingGap(council: string, q: any = {}) {
    const s = await this.settings(council);
    const horizon = Math.max(1, Math.min(20, Number(q.years || s.programme_horizon_years || 10)));
    const fc = await this.forecast(council, { planId: q.planId, catchment: q.catchment, years: horizon, scenarioId: q.scenarioId });
    const years = fc.years;
    const cur = years[0];
    const plans: any[] = [];
    for (const p of fc.plans.filter((x: any) => x.id)) {
      const [pos] = await this.q<any>(council, `SELECT * FROM property.contribution_plan_position($1)`, [p.id]);
      const works = await this.q<any>(council,
        `SELECT w.id, w.work_ref AS "workRef", w.description, w.status, COALESCE(w.revised_year, w.programme_year) AS "year",
                w.programme_year AS "programmeYear", w.revised_year AS "revisedYear",
                GREATEST(w.contribution_funded
                  - COALESCE((SELECT sum(e.amount) FROM property.contribution_expenditure e WHERE e.work_id=w.id),0)
                  - COALESCE((SELECT sum(k.accepted_value) FROM property.contribution_wik k WHERE k.work_id=w.id AND k.status='accepted'),0), 0) AS remaining
           FROM property.contribution_work w WHERE w.plan_id=$1 AND ${OPEN_WORK}`, [p.id]);
      const committed = Object.fromEntries(years.map((y) => [y, 0]));
      const behind: any[] = []; const noYear: any[] = []; let beyond = 0;
      for (const w of works) {
        const amt = Number(w.remaining);
        if (!w.year) { noYear.push({ ...w, remaining: round2(amt) }); continue; }
        if (w.year < cur) { behind.push({ ...w, remaining: round2(amt), plannedYear: w.year }); committed[cur] = round2(committed[cur] + amt); continue; }
        if (committed[w.year] == null) { beyond = round2(beyond + amt); continue; }
        committed[w.year] = round2(committed[w.year] + amt);
      }
      let bal = round2(pos?.held || 0);
      const rows = years.map((y) => {
        const opening = bal; const income = Number(p.total[y] || 0); const spend = Number(committed[y] || 0);
        const closing = round2(opening + income - spend); bal = closing;
        return { financialYear: y, opening, income: round2(income), committed: round2(spend), closing, deficit: closing < 0, idle: spend === 0 && opening > 0 };
      });
      const firstDeficit = rows.find((r) => r.deficit)?.financialYear || null;
      const heldBeyond = await this.heldBeyond(council, p.id, Number((await this.q<any>(council, `SELECT expected_spend_years FROM property.contribution_plan WHERE id=$1`, [p.id]))[0]?.expected_spend_years || s.funds_held_warn_years || 5));
      plans.push({
        planId: p.id, code: p.code, name: p.name, catchment: p.catchment, held: round2(pos?.held || 0), rows, firstDeficit,
        idleYears: rows.filter((r) => r.idle).map((r) => r.financialYear),
        behind, noYear, beyondHorizon: beyond, heldBeyondPeriod: heldBeyond,
      });
    }
    const projects = await this.q<any>(council,
      `SELECT pr.id, pr.code, pr.name, pr.status, pr.estimated_cost AS "estimatedCost", pr.planned_start AS "plannedStart", pr.planned_completion AS "plannedCompletion",
              COALESCE((SELECT sum(amount) FROM property.infrastructure_project_funding f WHERE f.project_id=pr.id),0) AS allocated,
              COALESCE((SELECT sum(amount) FROM property.infrastructure_project_spend s WHERE s.project_id=pr.id),0) AS spent
         FROM property.infrastructure_project pr WHERE pr.status NOT IN ('cancelled') ORDER BY pr.code`);
    const projOut: any[] = [];
    for (const pr of projects) {
      const alloc = await this.q<any>(council,
        `SELECT f.financial_year AS fy, f.source_type AS src, f.plan_id AS "planId", sum(f.amount) AS amount
           FROM property.infrastructure_project_funding f WHERE f.project_id=$1 GROUP BY 1,2,3`, [pr.id]);
      const byYear = Object.fromEntries(years.map((y) => [y, round2(alloc.filter((a) => a.fy === y).reduce((t, a) => t + Number(a.amount), 0))]));
      const planShort: any[] = [];
      for (const a of alloc.filter((x) => x.planId)) {
        const pl = plans.find((x) => x.planId === a.planId);
        const yr = pl?.rows.find((r: any) => r.financialYear === a.fy);
        if (yr && yr.closing < 0) planShort.push({ financialYear: a.fy, planCode: pl.code, amount: round2(a.amount) });
      }
      const behind = pr.status !== 'completed' && pr.plannedCompletion && ymd(pr.plannedCompletion) < todayYmd();
      projOut.push({
        ...pr, estimatedCost: round2(pr.estimatedCost), allocated: round2(pr.allocated), spent: round2(pr.spent),
        unfunded: round2(Math.max(0, Number(pr.estimatedCost) - Number(pr.allocated))), byYear, planShort, behindSchedule: !!behind,
      });
    }
    return {
      years, scenario: fc.scenario, plans, projects: projOut,
      worksBehind: plans.flatMap((p) => p.behind.map((w: any) => ({ ...w, planCode: p.code }))),
      projectsBehind: projOut.filter((p) => p.behindSchedule),
      note: 'Opening balance is the money each plan holds today. Income is the forecast for the scenario shown. Committed is the contribution-funded share of each open work still to be spent, in the year it is programmed for; a work programmed for a year already gone is counted in this year and listed as behind.',
    };
  }

  /** Money received more than `years` ago and still not spent, taking the oldest
   *  money as spent first. This is the figure a council is asked about when it has
   *  held a developer's contribution for longer than its plan said it would. */
  async heldBeyond(council: string, planId: string, years: number) {
    const cutoff = addDays(todayYmd(), -Math.round(years * 365.25));
    const [r] = await this.q<any>(council,
      `SELECT COALESCE((SELECT sum(amount) FROM property.contribution_levy WHERE plan_id=$1 AND status='paid' AND paid_date <= $2),0) AS old,
              COALESCE((SELECT sum(amount) FROM property.contribution_expenditure WHERE plan_id=$1),0) AS spent,
              COALESCE((SELECT sum(amount) FROM property.contribution_refund WHERE plan_id=$1),0) AS refunded`, [planId, cutoff]);
    return round2(Math.max(0, Number(r.old) - Number(r.spent) - Number(r.refunded)));
  }

  // ===========================================================================
  // DC-13 DASHBOARD AND ITS DRILL-THROUGHS
  // ===========================================================================
  static readonly TILES = ['income', 'held_vs_works', 'held_beyond', 'outstanding', 'obligations_due', 'securities_expiring', 'works_behind', 'top_developments'];

  async dashboard(council: string, f: any = {}) {
    const tiles: any[] = [];
    for (const key of DcInsightService.TILES) {
      const d = await this.drill(council, key, f);
      tiles.push({ key, label: d.label, value: d.value, count: d.rows.length, unit: d.unit, secondary: d.secondary ?? null });
    }
    const out = await this.outstanding(council, f);
    const fc = await this.actualVsForecast(council, f);
    const plans = await this.q<any>(council, `SELECT DISTINCT catchment FROM property.contribution_plan WHERE catchment IS NOT NULL ORDER BY 1`);
    return {
      filters: { planId: f.planId || null, catchment: f.catchment || null, year: fyBounds(f.year).label },
      tiles, ageing: out.ageing, actualVsForecast: fc, catchments: plans.map((p) => p.catchment),
    };
  }

  /**
   * One tile's list. The tile's figure is computed HERE, from these rows, so the
   * number on the dashboard and the list it opens are the same query.
   */
  async drill(council: string, key: string, f: any = {}): Promise<{ key: string; label: string; unit: 'money' | 'count'; value: number; secondary?: number; columns: any[]; rows: any[] }> {
    const fy = fyBounds(f.year);
    const planP: any[] = []; const planW: string[] = [];
    if (isUuid(f.planId)) { planP.push(f.planId); planW.push(`pl.id=$${planP.length}`); }
    if (f.catchment) { planP.push(String(f.catchment)); planW.push(`pl.catchment=$${planP.length}`); }
    const pw = planW.length ? ' AND ' + planW.join(' AND ') : '';
    const sum = (rows: any[], k: string) => round2(rows.reduce((t, r) => t + Number(r[k] || 0), 0));
    switch (key) {
      case 'income': {
        const to = fy.end < todayYmd() ? fy.end : todayYmd();
        const p = [fy.start, to, ...planP];
        const pw2 = planW.map((w) => w.replace(/\$(\d+)/g, (_m, n) => `$${Number(n) + 2}`));
        const pws = pw2.length ? ' AND ' + pw2.join(' AND ') : '';
        const rows = await this.q<any>(council,
          `SELECT 'levy' AS kind, l.id, l.levy_number AS reference, pl.code AS "planCode", a.application_number AS "applicationNumber",
                  l.paid_date AS date, COALESCE(l.paid_amount, l.amount) AS amount
             FROM property.contribution_levy l JOIN property.contribution_plan pl ON pl.id=l.plan_id LEFT JOIN property.da_application a ON a.id=l.application_id
            WHERE l.status='paid' AND l.paid_date BETWEEN $1 AND $2${pws}
           UNION ALL
           SELECT 'agreement', o.id, o.reference, pl.code, NULL, o.received_date, o.received_amount
             FROM property.planning_agreement_obligation o LEFT JOIN property.contribution_plan pl ON pl.id=o.plan_id
            WHERE o.received_amount > 0 AND o.received_date BETWEEN $1 AND $2${pws}
           UNION ALL
           SELECT 'refund', r.id, 'Refund', pl.code, NULL, r.refund_date, -r.amount
             FROM property.contribution_refund r LEFT JOIN property.contribution_plan pl ON pl.id=r.plan_id
            WHERE r.refund_date BETWEEN $1 AND $2${pws}
           ORDER BY date DESC`, p);
        const avf = await this.actualVsForecast(council, f);
        const fr = avf.rows.find((r: any) => r.financialYear === fy.label);
        return { key, label: `Income received ${fy.label}`, unit: 'money', value: sum(rows, 'amount'), secondary: fr?.forecast ?? undefined,
          columns: [{ key: 'reference', label: 'Reference' }, { key: 'planCode', label: 'Plan' }, { key: 'applicationNumber', label: 'Application' }, { key: 'date', label: 'Date' }, { key: 'amount', label: 'Amount', money: true }],
          rows: rows.map((r) => ({ ...r, amount: round2(r.amount), date: ymd(r.date) })) };
      }
      case 'held_vs_works': {
        const plans = await this.q<any>(council, `SELECT pl.id, pl.code, pl.name FROM property.contribution_plan pl WHERE pl.is_active${pw} ORDER BY pl.code`, planP);
        const rows: any[] = [];
        for (const p of plans) {
          const [pos] = await this.q<any>(council, `SELECT * FROM property.contribution_plan_position($1)`, [p.id]);
          const [w] = await this.q<any>(council,
            `SELECT COALESCE(sum(GREATEST(w.contribution_funded - COALESCE((SELECT sum(e.amount) FROM property.contribution_expenditure e WHERE e.work_id=w.id),0), 0)),0) AS due
               FROM property.contribution_work w WHERE w.plan_id=$1 AND ${OPEN_WORK} AND COALESCE(w.revised_year, w.programme_year) <= $2`, [p.id, fy.label]);
          rows.push({ planId: p.id, planCode: p.code, planName: p.name, held: round2(pos?.held || 0), worksDue: round2(w?.due || 0), gap: round2(Number(pos?.held || 0) - Number(w?.due || 0)) });
        }
        return { key, label: 'Funds held against works due', unit: 'money', value: sum(rows, 'held'), secondary: sum(rows, 'worksDue'),
          columns: [{ key: 'planCode', label: 'Plan' }, { key: 'planName', label: 'Name' }, { key: 'held', label: 'Held', money: true }, { key: 'worksDue', label: `Works due by ${fy.label}`, money: true }, { key: 'gap', label: 'Held less due', money: true }], rows };
      }
      case 'held_beyond': {
        const s = await this.settings(council);
        const plans = await this.q<any>(council, `SELECT pl.id, pl.code, pl.name, pl.expected_spend_years FROM property.contribution_plan pl WHERE pl.is_active${pw} ORDER BY pl.code`, planP);
        const rows: any[] = [];
        for (const p of plans) {
          const years = Number(p.expected_spend_years || s.funds_held_warn_years || 5);
          const amt = await this.heldBeyond(council, p.id, years);
          if (amt > 0) rows.push({ planId: p.id, planCode: p.code, planName: p.name, years, heldBeyond: amt });
        }
        return { key, label: 'Held beyond the expected spend period', unit: 'money', value: sum(rows, 'heldBeyond'),
          columns: [{ key: 'planCode', label: 'Plan' }, { key: 'planName', label: 'Name' }, { key: 'years', label: 'Spend period (years)' }, { key: 'heldBeyond', label: 'Held longer than that', money: true }], rows };
      }
      case 'outstanding': {
        const o = await this.outstanding(council, f);
        return { key, label: 'Outstanding contributions', unit: 'money', value: o.totalBase, secondary: o.totalPayable,
          columns: [{ key: 'levyNumber', label: 'Levy' }, { key: 'planCode', label: 'Plan' }, { key: 'applicationNumber', label: 'Application' }, { key: 'developer', label: 'Developer' }, { key: 'effectiveDue', label: 'Due' }, { key: 'bucket', label: 'Ageing' }, { key: 'base', label: 'Levied', money: true }, { key: 'payableToday', label: 'Payable today', money: true }],
          rows: o.rows.map((r: any) => ({ ...r, bucket: BUCKET_LABEL[r.bucket] })) };
      }
      case 'obligations_due': {
        const p = [...planP];
        const rows = await this.q<any>(council,
          `SELECT o.id, o.reference, a.reference AS "agreementReference", o.obligation_type AS "obligationType", o.description, o.due_date AS "dueDate",
                  GREATEST(o.value - o.received_amount, 0) AS value, a.id AS "agreementId"
             FROM property.planning_agreement_obligation o JOIN property.planning_agreement a ON a.id=o.agreement_id
             LEFT JOIN property.contribution_plan pl ON pl.id=o.plan_id
            WHERE o.status IN ('not_triggered','due','overdue') AND o.due_date IS NOT NULL AND o.due_date <= current_date + 90
              AND a.status NOT IN ('terminated','discharged')${planW.length ? pw : ''}
            ORDER BY o.due_date`, p);
        return { key, label: 'Agreement obligations due in 90 days', unit: 'money', value: sum(rows, 'value'),
          columns: [{ key: 'reference', label: 'Obligation' }, { key: 'agreementReference', label: 'Agreement' }, { key: 'obligationType', label: 'Type' }, { key: 'description', label: 'Description' }, { key: 'dueDate', label: 'Due' }, { key: 'value', label: 'Value', money: true }],
          rows: rows.map((r) => ({ ...r, value: round2(r.value), dueDate: ymd(r.dueDate) })) };
      }
      case 'securities_expiring': {
        const days = Number((await this.q<any>(council, `SELECT lead_days FROM property.contribution_alert_setting WHERE alert_key='security_expiring'`))[0]?.lead_days ?? 60);
        const rows = await this.q<any>(council,
          `SELECT s.id, s.security_number AS "securityNumber", s.security_type AS "securityType", s.issuer, a.reference AS "agreementReference",
                  s.expiry_date AS "expiryDate", (s.expiry_date - current_date) AS "daysToExpiry", s.held_amount AS "heldAmount"
             FROM property.contribution_security s LEFT JOIN property.planning_agreement a ON a.id=s.agreement_id
            WHERE s.status IN ('held','partly_released') AND s.expiry_date IS NOT NULL AND s.expiry_date <= current_date + $1::int
            ORDER BY s.expiry_date`, [days]);
        return { key, label: `Securities expiring in ${days} days`, unit: 'money', value: sum(rows, 'heldAmount'),
          columns: [{ key: 'securityNumber', label: 'Security' }, { key: 'securityType', label: 'Type' }, { key: 'issuer', label: 'Issuer' }, { key: 'agreementReference', label: 'Agreement' }, { key: 'expiryDate', label: 'Expires' }, { key: 'daysToExpiry', label: 'Days' }, { key: 'heldAmount', label: 'Held', money: true }],
          rows: rows.map((r) => ({ ...r, heldAmount: round2(r.heldAmount), expiryDate: ymd(r.expiryDate), daysToExpiry: Number(r.daysToExpiry) })) };
      }
      case 'works_behind': {
        const p = [fy.label, ...planP];
        const pw2 = planW.map((w) => w.replace(/\$(\d+)/g, (_m, n) => `$${Number(n) + 1}`));
        const rows = await this.q<any>(council,
          `SELECT w.id, w.work_ref AS "workRef", w.description, pl.code AS "planCode", w.status, COALESCE(w.revised_year, w.programme_year) AS "plannedYear",
                  w.programme_year AS "programmeYear", w.contribution_funded AS "contributionFunded"
             FROM property.contribution_work w JOIN property.contribution_plan pl ON pl.id=w.plan_id
            WHERE ${OPEN_WORK} AND COALESCE(w.revised_year, w.programme_year) < $1${pw2.length ? ' AND ' + pw2.join(' AND ') : ''}
            ORDER BY COALESCE(w.revised_year, w.programme_year), pl.code`, p);
        return { key, label: 'Works behind schedule', unit: 'count', value: rows.length,
          columns: [{ key: 'workRef', label: 'Ref' }, { key: 'description', label: 'Work' }, { key: 'planCode', label: 'Plan' }, { key: 'plannedYear', label: 'Planned year' }, { key: 'status', label: 'Status' }, { key: 'contributionFunded', label: 'Contribution-funded', money: true }],
          rows: rows.map((r) => ({ ...r, contributionFunded: round2(r.contributionFunded) })) };
      }
      case 'top_developments': {
        const o = await this.outstanding(council, f);
        const rows = o.byDevelopment.filter((g: any) => g.key).slice(0, 10).map((g: any) => ({ applicationId: g.key, applicationNumber: g.label, levies: g.count, outstanding: g.base, payableToday: g.payableToday }));
        return { key, label: 'Top developments by amount outstanding', unit: 'money', value: sum(rows, 'outstanding'),
          columns: [{ key: 'applicationNumber', label: 'Application' }, { key: 'levies', label: 'Levies' }, { key: 'outstanding', label: 'Outstanding', money: true }, { key: 'payableToday', label: 'Payable today', money: true }], rows };
      }
      default:
        throw new NotFoundException('There is no dashboard tile by that name.');
    }
  }
}
