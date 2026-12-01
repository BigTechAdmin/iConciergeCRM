import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

import { round2 } from '../common/money';
/* =============================================================================
 * RATING SCENARIOS (M06 WP01.05, WP01.06; migration 0358)
 *
 * A scenario is a year's rating configuration copied and changed. Every
 * evaluation works ASSESSMENT BY ASSESSMENT, in the database, the way the levy
 * does: each rateable assessment takes the line for its category and charge
 * (the zone's own line before the category-wide one), its value on that line's
 * basis (GRV is the current valuation's annual value, UV its land value, and
 * otherwise the assessment's rateable value), times any valuation growth, then
 * the rate in the dollar plus the base amount, lifted to the minimum where that
 * is higher, or the fixed charge. So a minimum is applied to the assessments it
 * catches and counted, which a model that multiplied a category's total value
 * by its rate could never show.
 *
 * The same calculation run on the year's live configuration is the baseline
 * every scenario is compared with.
 * ========================================================================== */
const num = (v: any) => (v === '' || v == null ? null : Number(v));

@Injectable()
export class RatingScenariosService {
  constructor(private readonly tenant: TenantService) {}

  /** Each assessment's amount on each line, summed by category and charge, with
   *  the per-assessment totals for the distribution of change. */
  private async evaluate(council: string, lines: any[], growthPct = 0) {
    const json = JSON.stringify(lines.map((l) => ({
      cat: l.ratingCategoryId, chg: l.rateChargeId, zone: l.ratingZoneId || null, basis: l.valueBasis || null,
      rate: num(l.rateInDollar), base: num(l.baseAmount), min: num(l.minimumAmount), fixed: num(l.fixedAmount),
    })));
    return this.tenant.query<any>(council,
      `WITH cfg AS (
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(cat uuid, chg uuid, zone uuid, basis text, rate numeric, base numeric, min numeric, fixed numeric)),
       a AS (
         SELECT ra.id, ra.rating_category_id AS cat, ra.rating_zone_id AS zone, COALESCE(ra.rateable_value, 0) AS rv,
                COALESCE(v.annual_value, 0) AS grv, COALESCE(v.land_value, 0) AS uv
           FROM property.rate_assessment ra
           LEFT JOIN LATERAL (SELECT annual_value, land_value FROM property.valuation WHERE property_id=ra.property_id AND is_current
                               ORDER BY effective_date DESC NULLS LAST LIMIT 1) v ON true
          WHERE ra.status='active' AND COALESCE(ra.rateable, true)),
       pick AS (
         SELECT DISTINCT ON (a.id, cfg.chg) a.id, a.cat, cfg.chg, cfg.rate, cfg.base, cfg.min, cfg.fixed,
                (CASE cfg.basis WHEN 'grv' THEN a.grv WHEN 'uv' THEN a.uv ELSE a.rv END) * (1 + $2::numeric / 100) AS value
           FROM a JOIN cfg ON cfg.cat=a.cat AND (cfg.zone IS NULL OR cfg.zone=a.zone)
          ORDER BY a.id, cfg.chg, cfg.zone NULLS LAST),
       calc AS (
         SELECT id, cat, chg, value,
                CASE WHEN rate IS NOT NULL THEN GREATEST(value * rate + COALESCE(base, 0), COALESCE(min, 0)) ELSE COALESCE(fixed, 0) END AS amount,
                (rate IS NOT NULL AND min IS NOT NULL AND value * rate + COALESCE(base, 0) < min) AS at_min
           FROM pick)
       SELECT id, cat, chg, round(value, 2) AS value, round(amount, 2) AS amount, at_min FROM calc`, [json, growthPct]);
  }

  private async liveLines(council: string, yearId: string) {
    return this.tenant.query<any>(council,
      `SELECT rating_category_id AS "ratingCategoryId", rate_charge_id AS "rateChargeId", rating_zone_id AS "ratingZoneId", value_basis AS "valueBasis",
              rate_in_dollar AS "rateInDollar", base_amount AS "baseAmount", minimum_amount AS "minimumAmount", fixed_amount AS "fixedAmount", rebate_eligible AS "rebateEligible"
         FROM property.rate_config WHERE financial_year_id=$1`, [yearId]);
  }

  private async scenarioRow(council: string, id: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT s.id, s.name, s.financial_year_id AS "financialYearId", fy.code AS "yearCode", s.notes, s.valuation_growth_pct AS "valuationGrowthPct",
              s.yearly_increase_pct AS "yearlyIncreasePct", s.assessment_growth_pct AS "assessmentGrowthPct", s.projection_years AS "projectionYears",
              s.status, s.applied_at AS "appliedAt", s.updated_at AS "updatedAt"
         FROM property.rate_scenario s JOIN property.financial_year fy ON fy.id=s.financial_year_id WHERE s.id=$1`, [id]);
    if (!s) throw new NotFoundException('Scenario not found');
    const lines = await this.tenant.query<any>(council,
      `SELECT l.id, l.rating_category_id AS "ratingCategoryId", cat.code AS "categoryCode", cat.name AS "categoryName",
              l.rate_charge_id AS "rateChargeId", chg.code AS "chargeCode", chg.name AS "chargeName", l.rating_zone_id AS "ratingZoneId", z.name AS "zoneName",
              l.value_basis AS "valueBasis", l.rate_in_dollar AS "rateInDollar", l.base_amount AS "baseAmount", l.minimum_amount AS "minimumAmount",
              l.fixed_amount AS "fixedAmount", l.rebate_eligible AS "rebateEligible"
         FROM property.rate_scenario_line l JOIN property.rating_category cat ON cat.id=l.rating_category_id
         JOIN property.rate_charge chg ON chg.id=l.rate_charge_id LEFT JOIN property.rating_zone z ON z.id=l.rating_zone_id
        WHERE l.scenario_id=$1 ORDER BY cat.sort_order, chg.sort_order, z.name NULLS FIRST`, [id]);
    return { ...s, valuationGrowthPct: Number(s.valuationGrowthPct), yearlyIncreasePct: Number(s.yearlyIncreasePct), assessmentGrowthPct: Number(s.assessmentGrowthPct), lines };
  }

  async list(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.name, fy.code AS "yearCode", s.status, s.updated_at AS "updatedAt", s.applied_at AS "appliedAt",
              (SELECT count(*)::int FROM property.rate_scenario_line l WHERE l.scenario_id=s.id) AS lines
         FROM property.rate_scenario s JOIN property.financial_year fy ON fy.id=s.financial_year_id WHERE s.status <> 'archived' ORDER BY s.updated_at DESC`);
    return rows;
  }

  /** A new scenario, starting as a copy of a year's live configuration (or of another scenario). */
  async create(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('Name the scenario.');
    let yearId = dto.financialYearId; let lines: any[]; let src: any = null;
    if (dto.copyOf) { src = await this.scenarioRow(council, dto.copyOf); yearId = src.financialYearId; lines = src.lines; }
    else {
      if (!yearId) throw new BadRequestException('Choose the year the scenario is for.');
      /* Next year's scenario usually starts from this year's configuration. */
      lines = await this.liveLines(council, dto.fromYearId || yearId);
      if (!lines.length) throw new BadRequestException('That year has no rating configuration to start from.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      /* A copy carries the assumptions with it, so it starts out yielding what its original does. */
      const id = (await c.query(
        `INSERT INTO property.rate_scenario (name, financial_year_id, notes, created_by, valuation_growth_pct, yearly_increase_pct, assessment_growth_pct, projection_years)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [name.slice(0, 120), yearId, dto.notes || null, user, src?.valuationGrowthPct ?? 0, src?.yearlyIncreasePct ?? 0, src?.assessmentGrowthPct ?? 0, src?.projectionYears ?? 10])).rows[0].id;
      for (const l of lines) {
        await c.query(
          `INSERT INTO property.rate_scenario_line (scenario_id, rating_category_id, rate_charge_id, rating_zone_id, value_basis, rate_in_dollar, base_amount, minimum_amount, fixed_amount, rebate_eligible)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [id, l.ratingCategoryId, l.rateChargeId, l.ratingZoneId || null, ['grv', 'uv', 'land_value', 'site_value', 'civ', 'rateable'].includes(l.valueBasis) ? l.valueBasis : null,
           num(l.rateInDollar), num(l.baseAmount), num(l.minimumAmount), num(l.fixedAmount), !!l.rebateEligible]);
      }
      return { id };
    });
  }

  async get(council: string, id: string) { return this.scenarioRow(council, id); }

  async update(council: string, user: string | null, id: string, dto: any) {
    const s = await this.scenarioRow(council, id);
    if (s.status === 'applied') throw new BadRequestException('This scenario has been applied to billing. Copy it to change it further.');
    for (const k of ['valuationGrowthPct', 'yearlyIncreasePct', 'assessmentGrowthPct']) if (dto[k] != null && (isNaN(Number(dto[k])) || Number(dto[k]) <= -100 || Number(dto[k]) > 200)) throw new BadRequestException('A percentage is between -99 and 200.');
    if (dto.projectionYears != null && !(Number(dto.projectionYears) >= 1 && Number(dto.projectionYears) <= 20)) throw new BadRequestException('Project between 1 and 20 years.');
    const lines = Array.isArray(dto.lines) ? dto.lines : [];
    for (const l of lines) {
      if (l.valueBasis != null && !['grv', 'uv', 'land_value', 'site_value', 'civ', 'rateable', ''].includes(l.valueBasis)) throw new BadRequestException('A valuation basis is GRV, UV, or the assessment\'s rateable value.');
      for (const k of ['rateInDollar', 'baseAmount', 'minimumAmount', 'fixedAmount']) if (l[k] != null && l[k] !== '' && (isNaN(Number(l[k])) || Number(l[k]) < 0)) throw new BadRequestException('Rates, minimums and charges cannot be negative.');
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.rate_scenario SET name=COALESCE($2,name), notes=COALESCE($3,notes), valuation_growth_pct=COALESCE($4,valuation_growth_pct),
                yearly_increase_pct=COALESCE($5,yearly_increase_pct), assessment_growth_pct=COALESCE($6,assessment_growth_pct), projection_years=COALESCE($7,projection_years), updated_at=now()
          WHERE id=$1`,
        [id, dto.name ? String(dto.name).slice(0, 120) : null, dto.notes ?? null, num(dto.valuationGrowthPct), num(dto.yearlyIncreasePct), num(dto.assessmentGrowthPct), num(dto.projectionYears)]);
      for (const l of lines) {
        if (!l.id) continue;
        await c.query(
          `UPDATE property.rate_scenario_line SET value_basis=CASE WHEN $2::text IS NULL THEN value_basis WHEN $2='' THEN NULL ELSE $2 END,
                  rate_in_dollar=CASE WHEN $3::boolean THEN $4 ELSE rate_in_dollar END, base_amount=CASE WHEN $5::boolean THEN $6 ELSE base_amount END,
                  minimum_amount=CASE WHEN $7::boolean THEN $8 ELSE minimum_amount END, fixed_amount=CASE WHEN $9::boolean THEN $10 ELSE fixed_amount END
            WHERE id=$1 AND scenario_id=$11`,
          [l.id, l.valueBasis ?? null, 'rateInDollar' in l, num(l.rateInDollar), 'baseAmount' in l, num(l.baseAmount), 'minimumAmount' in l, num(l.minimumAmount), 'fixedAmount' in l, num(l.fixedAmount), id]);
      }
    });
    return this.scenarioRow(council, id);
  }

  /** The scenario against the year's live configuration: by category and charge,
   *  the minimums it catches, and how many ratepayers go up or down by how much. */
  async results(council: string, id: string) {
    const s = await this.scenarioRow(council, id);
    const live = await this.liveLines(council, s.financialYearId);
    const [base, mod] = await Promise.all([this.evaluate(council, live, 0), this.evaluate(council, s.lines, s.valuationGrowthPct)]);
    const meta = new Map<string, any>();
    for (const l of s.lines) meta.set(`${l.ratingCategoryId}|${l.rateChargeId}`, l);
    const key = (r: any) => `${r.cat}|${r.chg}`;
    const groups = new Map<string, any>();
    const bump = (r: any, side: 'current' | 'modelled') => {
      const k = key(r); const m = meta.get(k);
      if (!groups.has(k)) groups.set(k, { categoryCode: m?.categoryCode || null, categoryName: m?.categoryName || '(not in this scenario)', chargeCode: m?.chargeCode || null, chargeName: m?.chargeName || '', assessments: 0, currentYield: 0, modelledYield: 0, atMinimum: 0, value: 0 });
      const g = groups.get(k);
      if (side === 'modelled') { g.assessments++; g.modelledYield += Number(r.amount); g.value += Number(r.value); if (r.at_min) g.atMinimum++; }
      else g.currentYield += Number(r.amount);
    };
    base.forEach((r) => bump(r, 'current')); mod.forEach((r) => bump(r, 'modelled'));
    const perA = new Map<string, { cur: number; mod: number }>();
    for (const r of base) { const p = perA.get(r.id) || { cur: 0, mod: 0 }; p.cur += Number(r.amount); perA.set(r.id, p); }
    for (const r of mod) { const p = perA.get(r.id) || { cur: 0, mod: 0 }; p.mod += Number(r.amount); perA.set(r.id, p); }
    const buckets = { down: 0, same: 0, upTo5: 0, upTo10: 0, over10: 0 };
    for (const p of perA.values()) {
      const d = p.mod - p.cur; const pct = p.cur > 0 ? (d / p.cur) * 100 : (d > 0 ? Infinity : 0);
      if (d < -0.005) buckets.down++; else if (Math.abs(d) <= 0.005) buckets.same++; else if (pct <= 5) buckets.upTo5++; else if (pct <= 10) buckets.upTo10++; else buckets.over10++;
    }
    const rows = [...groups.values()].map((g) => ({ ...g, currentYield: round2(g.currentYield), modelledYield: round2(g.modelledYield), value: round2(g.value), change: round2(g.modelledYield - g.currentYield) }));
    const currentTotal = round2(rows.reduce((t, r) => t + r.currentYield, 0));
    const modelledTotal = round2(rows.reduce((t, r) => t + r.modelledYield, 0));
    return { scenarioId: id, name: s.name, yearCode: s.yearCode, rows, currentTotal, modelledTotal, change: round2(modelledTotal - currentTotal),
      changePct: currentTotal ? round2(((modelledTotal - currentTotal) / currentTotal) * 100) : null, assessments: perA.size, distribution: buckets };
  }

  /** How the yield moves as one variable moves: the rate in the dollar, the
   *  minimum or valuations, by the steps given, for every line at once. */
  async sensitivity(council: string, id: string, variable: string, steps?: number[]) {
    if (!['rate', 'minimum', 'valuation'].includes(variable)) throw new BadRequestException('Vary the rate in the dollar, the minimum or valuations.');
    const st = (Array.isArray(steps) && steps.length ? steps : [-10, -5, -2.5, 0, 2.5, 5, 10]).map(Number).filter((x) => !isNaN(x) && x > -100 && x <= 200).slice(0, 15);
    const s = await this.scenarioRow(council, id);
    const out: any[] = [];
    for (const p of st) {
      const f = 1 + p / 100;
      const lines = s.lines.map((l: any) => ({ ...l,
        rateInDollar: variable === 'rate' && l.rateInDollar != null ? Number(l.rateInDollar) * f : l.rateInDollar,
        minimumAmount: variable === 'minimum' && l.minimumAmount != null ? Number(l.minimumAmount) * f : l.minimumAmount }));
      const growth = variable === 'valuation' ? ((1 + s.valuationGrowthPct / 100) * f - 1) * 100 : s.valuationGrowthPct;
      const r = await this.evaluate(council, lines, growth);
      out.push({ step: p, yield: round2(r.reduce((t, x) => t + Number(x.amount), 0)), atMinimum: r.filter((x) => x.at_min).length });
    }
    const zero = out.find((o) => o.step === 0)?.yield ?? null;
    return { variable, steps: out.map((o) => ({ ...o, change: zero != null ? round2(o.yield - zero) : null })) };
  }

  /** The yield over the years ahead, on the scenario's assumptions, for the
   *  long-term financial plan to read. */
  async projection(council: string, id: string) {
    const s = await this.scenarioRow(council, id);
    const first = (await this.results(council, id)).modelledTotal;
    const years: any[] = [];
    let y = first;
    const startYear = Number(String(s.yearCode).slice(0, 4)) || new Date().getUTCFullYear();
    for (let i = 0; i < s.projectionYears; i++) {
      if (i > 0) y = y * (1 + s.yearlyIncreasePct / 100) * (1 + s.assessmentGrowthPct / 100);
      years.push({ year: `${startYear + i}-${String((startYear + i + 1) % 100).padStart(2, '0')}`, yield: round2(y) });
    }
    return { scenarioId: id, name: s.name, assumptions: { yearlyIncreasePct: s.yearlyIncreasePct, assessmentGrowthPct: s.assessmentGrowthPct, valuationGrowthPct: s.valuationGrowthPct }, years };
  }

  /** Several scenarios side by side. */
  async compare(council: string, ids: string[]) {
    const out: any[] = [];
    for (const id of ids.slice(0, 6)) { const r = await this.results(council, id); out.push({ scenarioId: id, name: r.name, yearCode: r.yearCode, currentTotal: r.currentTotal, modelledTotal: r.modelledTotal, change: r.change, changePct: r.changePct, distribution: r.distribution }); }
    return out;
  }

  /** The chosen scenario becomes the year's rating configuration. Refused once
   *  the year has been levied: a changed configuration under a raised levy
   *  would leave the notices and the ledger disagreeing. */
  async apply(council: string, user: string | null, id: string) {
    const s = await this.scenarioRow(council, id);
    if (s.status === 'applied') throw new BadRequestException('This scenario has already been applied.');
    const [lev] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.assessment_charge WHERE financial_year_id=$1`, [s.financialYearId]);
    if (lev?.n) throw new BadRequestException(`${s.yearCode} has already been levied (${lev.n} charges raised). Reverse the levy first, or apply the scenario to a year not yet levied.`);
    await this.tenant.withUser(council, user, async (c) => {
      for (const l of s.lines) {
        await c.query(
          `INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, rating_zone_id, ad_valorem, rate_in_dollar, base_amount, minimum_amount, fixed_amount, value_basis, rebate_eligible)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (financial_year_id, rating_category_id, rate_charge_id, rating_zone_id) DO UPDATE SET ad_valorem=EXCLUDED.ad_valorem, rate_in_dollar=EXCLUDED.rate_in_dollar,
             base_amount=EXCLUDED.base_amount, minimum_amount=EXCLUDED.minimum_amount, fixed_amount=EXCLUDED.fixed_amount, value_basis=EXCLUDED.value_basis, rebate_eligible=EXCLUDED.rebate_eligible, updated_at=now()`,
          [s.financialYearId, l.ratingCategoryId, l.rateChargeId, l.ratingZoneId || null, l.rateInDollar != null, num(l.rateInDollar), num(l.baseAmount), num(l.minimumAmount), num(l.fixedAmount), l.valueBasis || null, !!l.rebateEligible]);
      }
      await c.query(`UPDATE property.rate_scenario SET status='applied', applied_at=now(), applied_by=$2, updated_at=now() WHERE id=$1`, [id, user]);
    });
    return { scenarioId: id, applied: s.lines.length, yearCode: s.yearCode };
  }

  async archive(council: string, user: string | null, id: string) {
    await this.scenarioRow(council, id);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.rate_scenario SET status='archived', updated_at=now() WHERE id=$1 AND status='draft'`, [id]));
    return { scenarioId: id, archived: true };
  }
}
