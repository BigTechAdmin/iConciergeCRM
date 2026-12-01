import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

import { round2 } from '../common/money';
/* =============================================================================
 * THE EMERGENCY SERVICES LEVY (M06 WP01.07, WP01.19, WP01.25; migration 0359)
 *
 * The categories and their figures for each year, the properties without a
 * category, the levy report by category, each quarter's remittance to DFES
 * and the ESL payable: what has been raised, less concessions, less what has
 * been remitted.
 *
 * A QUARTER is the financial year's own quarters (July to September and so
 * on). What a quarter raised is every ESL line raised in it, the annual levy
 * and interim lines alike, by the day it was raised; a levy raised in June for
 * the year ahead belongs to its first quarter.
 * ========================================================================== */
const num = (v: any) => (v === '' || v == null ? null : Number(v));
const iso = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class EslService {
  constructor(private readonly tenant: TenantService) {}

  private async year(council: string, yearId?: string) {
    const [fy] = yearId
      ? await this.tenant.query<any>(council, `SELECT id, code, start_date, end_date FROM property.financial_year WHERE id=$1`, [yearId])
      : await this.tenant.query<any>(council, `SELECT id, code, start_date, end_date FROM property.financial_year WHERE is_current LIMIT 1`);
    if (!fy) throw new BadRequestException('There is no such financial year.');
    return fy;
  }

  private quarters(fy: any) {
    const s = new Date(fy.start_date);
    const out: any[] = [];
    for (let q = 0; q < 4; q++) {
      const from = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + q * 3, 1));
      const to = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + q * 3 + 3, 0));
      out.push({ quarter: q + 1, from: iso(from), to: iso(to) });
    }
    return out;
  }

  async categories(council: string, yearId?: string) {
    const fy = await this.year(council, yearId);
    const rows = await this.tenant.query<any>(council,
      `SELECT e.id, e.code, e.name, e.grv_rate AS "grvRate", e.grv_minimum AS "grvMinimum", e.grv_maximum AS "grvMaximum", e.uv_fixed AS "uvFixed", e.uv_mining_fixed AS "uvMiningFixed",
              (SELECT count(*)::int FROM property.rate_assessment ra WHERE ra.status='active' AND ra.esl_category_code=e.code) AS assessments
         FROM property.esl_category e WHERE e.financial_year_id=$1 ORDER BY e.code`, [fy.id]);
    const [none] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.rate_assessment WHERE status='active' AND COALESCE(rateable, true) AND (esl_category_code IS NULL OR esl_category_code NOT IN (SELECT code FROM property.esl_category WHERE financial_year_id=$1))`, [fy.id]);
    return { yearCode: fy.code, categories: rows, withoutCategory: none?.n || 0 };
  }

  async saveCategory(council: string, user: string | null, dto: any) {
    const fy = await this.year(council, dto.financialYearId);
    const code = String(dto.code || '').trim();
    if (!/^[A-Za-z0-9]{1,8}$/.test(code)) throw new BadRequestException('An ESL category code is up to 8 letters or digits, as DFES numbers them.');
    for (const k of ['grvRate', 'grvMinimum', 'grvMaximum', 'uvFixed', 'uvMiningFixed']) if (dto[k] != null && dto[k] !== '' && (isNaN(Number(dto[k])) || Number(dto[k]) < 0)) throw new BadRequestException('ESL figures cannot be negative.');
    if (num(dto.grvMinimum) != null && num(dto.grvMaximum) != null && Number(dto.grvMaximum) < Number(dto.grvMinimum)) throw new BadRequestException('The maximum cannot be below the minimum.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.esl_category (financial_year_id, code, name, grv_rate, grv_minimum, grv_maximum, uv_fixed, uv_mining_fixed)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (financial_year_id, code) DO UPDATE SET name=EXCLUDED.name, grv_rate=EXCLUDED.grv_rate, grv_minimum=EXCLUDED.grv_minimum, grv_maximum=EXCLUDED.grv_maximum,
         uv_fixed=EXCLUDED.uv_fixed, uv_mining_fixed=EXCLUDED.uv_mining_fixed, updated_at=now()`,
      [fy.id, code, String(dto.name || `ESL category ${code}`).slice(0, 80), num(dto.grvRate), num(dto.grvMinimum), num(dto.grvMaximum), num(dto.uvFixed), num(dto.uvMiningFixed)]));
    return this.categories(council, fy.id);
  }

  /** Put assessments in an ESL category (and a UV class), by assessment number. */
  async assign(council: string, user: string | null, dto: any) {
    const items = Array.isArray(dto.items) ? dto.items : [];
    if (!items.length) throw new BadRequestException('Give the assessments and their categories.');
    let updated = 0; const unknown: string[] = [];
    await this.tenant.withUser(council, user, async (c) => {
      for (const it of items.slice(0, 50000)) {
        const cls = it.uvClass === 'mining' ? 'mining' : it.uvClass === 'rural' ? 'rural' : null;
        const r = await c.query(`UPDATE property.rate_assessment SET esl_category_code=$2, esl_uv_class=COALESCE($3, esl_uv_class) WHERE assessment_number=$1`,
          [String(it.assessmentNumber || ''), it.category ? String(it.category) : null, cls]);
        if (r.rowCount) updated++; else unknown.push(String(it.assessmentNumber));
      }
    });
    return { updated, unknown: unknown.slice(0, 100) };
  }

  /** The ESL levy report for DFES: by category, GRV and UV, what was raised. */
  async levyReport(council: string, yearId?: string) {
    const fy = await this.year(council, yearId);
    const rows = await this.tenant.query<any>(council,
      `SELECT COALESCE(ac.calc_detail->>'category', ra.esl_category_code, '(none)') AS category, COALESCE(ac.calc_detail->>'basis', 'grv') AS basis,
              count(DISTINCT ac.assessment_id)::int AS assessments, COALESCE(sum(ac.value_used), 0) AS "grvTotal",
              count(*) FILTER (WHERE ac.minimum_applied)::int AS "atMinimum",
              count(*) FILTER (WHERE (ac.calc_detail->>'maximum') IS NOT NULL AND ac.amount >= (ac.calc_detail->>'maximum')::numeric)::int AS "atMaximum",
              COALESCE(sum(ac.amount), 0) AS raised, COALESCE(sum(ac.rebate_gov), 0) AS concessions,
              COALESCE(sum(ac.amount) FILTER (WHERE ac.is_supplementary), 0) AS interim
         FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id
         JOIN property.rate_assessment ra ON ra.id=ac.assessment_id
        WHERE ac.financial_year_id=$1 AND (ch.is_esl OR ch.charge_kind='esl')
        GROUP BY 1, 2 ORDER BY 1, 2`, [fy.id]);
    const out = rows.map((r) => ({ ...r, grvTotal: round2(r.grvTotal), raised: round2(r.raised), concessions: round2(r.concessions), interim: round2(r.interim), net: round2(Number(r.raised) - Number(r.concessions)) }));
    const t = (k: string) => round2(out.reduce((s, r) => s + Number(r[k]), 0));
    return { yearCode: fy.code, rows: out, totals: { assessments: out.reduce((s, r) => s + r.assessments, 0), raised: t('raised'), concessions: t('concessions'), interim: t('interim'), net: t('net') } };
  }

  /** Each quarter: raised, concessions, payable to DFES, what was remitted, and the payable carried. */
  async remittances(council: string, yearId?: string) {
    const fy = await this.year(council, yearId);
    const recorded = await this.tenant.query<any>(council, `SELECT * FROM property.esl_remittance WHERE financial_year_id=$1`, [fy.id]);
    const out: any[] = []; let carried = 0;
    for (const q of this.quarters(fy)) {
      const [m] = await this.tenant.query<any>(council,
        `SELECT COALESCE(sum(ac.amount), 0) AS raised, COALESCE(sum(ac.rebate_gov), 0) AS concessions
           FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id
          WHERE ac.financial_year_id=$1 AND (ch.is_esl OR ch.charge_kind='esl')
            AND GREATEST(LEAST(ac.raised_at::date, $5::date), $4::date) BETWEEN $2::date AND $3::date`, [fy.id, q.from, q.to, iso(new Date(fy.start_date)), iso(new Date(fy.end_date))]);
      const rec = recorded.find((r) => r.quarter === q.quarter);
      const payable = round2(Number(m.raised) - Number(m.concessions));
      const remitted = rec?.remitted_on ? round2(rec.amount_payable) : 0;
      carried = round2(carried + payable - remitted);
      out.push({ quarter: q.quarter, from: q.from, to: q.to, raised: round2(m.raised), concessions: round2(m.concessions), payable,
        remittedOn: rec?.remitted_on || null, remitted, reference: rec?.reference || null, payableCarried: carried });
    }
    return { yearCode: fy.code, quarters: out, eslPayable: carried,
      totals: { raised: round2(out.reduce((s, q) => s + q.raised, 0)), concessions: round2(out.reduce((s, q) => s + q.concessions, 0)), payable: round2(out.reduce((s, q) => s + q.payable, 0)), remitted: round2(out.reduce((s, q) => s + q.remitted, 0)) } };
  }

  /** Record a quarter's payment to DFES, at what the quarter shows as payable or the amount actually paid. */
  async remit(council: string, user: string | null, dto: any) {
    const fy = await this.year(council, dto.financialYearId);
    const q = Number(dto.quarter);
    if (![1, 2, 3, 4].includes(q)) throw new BadRequestException('Choose a quarter from 1 to 4.');
    const r = (await this.remittances(council, fy.id)).quarters.find((x) => x.quarter === q)!;
    if (r.remittedOn) throw new BadRequestException(`Quarter ${q} was remitted on ${new Date(r.remittedOn).toISOString().slice(0, 10)}.`);
    const today = iso(new Date());
    if (r.to > today && dto.early !== true) throw new BadRequestException(`Quarter ${q} does not end until ${r.to}.`);
    const paid = dto.amount != null && dto.amount !== '' ? round2(Number(dto.amount)) : r.payable;
    if (isNaN(paid) || paid < 0) throw new BadRequestException('Enter the amount paid to DFES.');
    const on = /^\d{4}-\d{2}-\d{2}$/.test(String(dto.paidOn || '')) ? dto.paidOn : today;
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.esl_remittance (financial_year_id, quarter, period_from, period_to, esl_raised, concessions, amount_payable, remitted_on, reference, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [fy.id, q, r.from, r.to, r.raised, r.concessions, paid, on, dto.reference ? String(dto.reference).slice(0, 80) : null, user]));
    return this.remittances(council, fy.id);
  }
}
