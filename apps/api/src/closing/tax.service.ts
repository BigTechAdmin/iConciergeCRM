import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * GST EXCEPTIONS (WP03.12) AND FRINGE BENEFITS TAX (WP03.13; migration 0350)
 * ========================================================================== */
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const TYPES = ['car', 'expense_payment', 'property', 'entertainment', 'loan', 'housing', 'residual', 'other'];
/* Benefits that are not reported on an employee's income statement. */
const NOT_REPORTABLE = new Set(['entertainment']);

@Injectable()
export class TaxService {
  constructor(private readonly tenant: TenantService) {}

  /* ---- WP03.12 -----------------------------------------------------------------
     Every line where the GST is not what its treatment says it should be: 10% of
     the GST-exclusive amount on a taxable bill or invoice line, one eleventh of
     the GST-inclusive amount on a fee charged as taxable, and nothing on a line
     marked GST-free. And every manual journal that touched a GST account, which
     is a GST figure nobody's invoice supports. */
  async gstExceptions(council: string, q: { from?: string; to?: string; tolerance?: string }) {
    const from = isDate(q.from) ? q.from! : `${new Date().getFullYear()}-01-01`;
    const to = isDate(q.to) ? q.to! : new Date().toISOString().slice(0, 10);
    const tol = Math.max(0.01, Math.min(Number(q.tolerance) || 0.02, 5));
    const rows = await this.tenant.query<any>(council,
      `WITH x AS (
         SELECT 'Payables' AS source, i.bill_number AS reference, i.invoice_date AS date, cr.name AS party, l.description,
                l.amount::numeric AS net, l.gst_amount::numeric AS gst,
                CASE WHEN l.taxable THEN round(l.amount * 0.1, 2) ELSE 0 END AS expected,
                CASE WHEN l.taxable THEN 'Taxable line' ELSE 'GST-free line' END AS treatment, i.id AS record_id
           FROM property.ap_invoice_line l JOIN property.ap_invoice i ON i.id=l.invoice_id
           LEFT JOIN property.ap_creditor cr ON cr.id=i.creditor_id
          WHERE i.status<>'cancelled' AND i.invoice_date BETWEEN $1 AND $2
         UNION ALL
         SELECT 'Receivables', i.invoice_number, i.invoice_date, d.name, l.description,
                l.amount, l.gst_amount, CASE WHEN l.taxable THEN round(l.amount * 0.1, 2) ELSE 0 END,
                CASE WHEN l.taxable THEN 'Taxable line' ELSE 'GST-free line' END, i.id
           FROM property.ar_invoice_line l JOIN property.ar_invoice i ON i.id=l.invoice_id
           LEFT JOIN property.ar_debtor d ON d.id=i.debtor_id
          WHERE i.status NOT IN ('cancelled','draft') AND i.invoice_date BETWEEN $1 AND $2
         UNION ALL
         SELECT 'Fees', fc.charge_number, fc.charged_date, NULL, COALESCE(f.name, fc.regarding),
                fc.amount, fc.gst_amount,
                CASE WHEN f.gst_treatment='gst' AND NOT fc.is_bond THEN round((fc.amount + fc.gst_amount) / 11, 2) ELSE 0 END,
                CASE WHEN fc.is_bond THEN 'Bond, no GST' WHEN f.gst_treatment='gst' THEN 'Taxable fee' ELSE 'GST-free fee' END, fc.id
           FROM property.fee_charge fc LEFT JOIN property.fee f ON f.id=fc.fee_id
          WHERE NOT fc.waived AND fc.status NOT IN ('cancelled') AND fc.charged_date BETWEEN $1 AND $2
       )
       SELECT source, reference, date, party, description, net, gst, expected, (gst - expected) AS difference, treatment, record_id AS "recordId"
         FROM x WHERE abs(gst - expected) > $3
        ORDER BY date, source, reference LIMIT 5000`, [from, to, tol]);
    const manual = await this.tenant.query<any>(council,
      `SELECT 'Manual journal' AS source, j.journal_number AS reference, j.journal_date AS date, NULL AS party, j.narration AS description,
              NULL::numeric AS net, (e.debit - e.credit) AS gst, NULL::numeric AS expected, NULL::numeric AS difference,
              a.code || ' ' || a.name AS treatment, j.id AS "recordId"
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE a.code IN ('1300', '2200') AND j.source IN ('manual', 'control-journal', 'batch', 'standing')
          AND j.status<>'draft' AND j.journal_date BETWEEN $1 AND $2
        ORDER BY j.journal_date LIMIT 1000`, [from, to]);
    const all = [...rows, ...manual].map((r: any) => ({ ...r, net: r.net == null ? null : r2(r.net), gst: r2(r.gst), expected: r.expected == null ? null : r2(r.expected), difference: r.difference == null ? null : r2(r.difference) }));
    return { from, to, tolerance: tol, count: all.length, rows: all,
      totalDifference: r2(all.reduce((t: number, r: any) => t + (r.difference || 0), 0)) };
  }

  async gstExceptionsCsv(council: string, q: any) {
    const d = await this.gstExceptions(council, q);
    const cell = (v: any) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const head = ['Source', 'Reference', 'Date', 'Party', 'Description', 'Net', 'GST', 'Expected GST', 'Difference', 'Treatment'];
    const lines = [head, ...d.rows.map((r: any) => [r.source, r.reference, String(r.date).slice(0, 10), r.party, r.description, r.net, r.gst, r.expected, r.difference, r.treatment])];
    return { name: `gst-exceptions-${d.from}-to-${d.to}.csv`, body: '﻿' + lines.map((l) => l.map(cell).join(',')).join('\r\n') };
  }

  /* ---- WP03.13 Fringe benefits tax ---------------------------------------------- */
  private async year(council: string, yearEnd?: string) {
    const ye = isDate(yearEnd) ? yearEnd! : null;
    const [y] = ye
      ? await this.tenant.query<any>(council, `SELECT * FROM property.fbt_year WHERE year_end=$1`, [ye])
      : await this.tenant.query<any>(council, `SELECT * FROM property.fbt_year WHERE year_end >= current_date ORDER BY year_end LIMIT 1`);
    if (!y) throw new NotFoundException('There are no FBT rates for that year. Add the year and its rates first.');
    return y;
  }

  years(council: string) {
    return this.tenant.query(council,
      `SELECT year_end AS "yearEnd", fbt_rate AS "fbtRate", type1_gross_up AS "type1GrossUp", type2_gross_up AS "type2GrossUp",
              statutory_fraction AS "statutoryFraction", reporting_threshold AS "reportingThreshold", notes FROM property.fbt_year ORDER BY year_end DESC`);
  }

  async saveYear(council: string, user: string | null, dto: any) {
    if (!isDate(dto.yearEnd) || !/-03-31$/.test(dto.yearEnd)) throw new BadRequestException('An FBT year ends on 31 March.');
    const n = (v: any, lo: number, hi: number, what: string) => { const x = Number(v); if (!Number.isFinite(x) || x < lo || x > hi) throw new BadRequestException(`${what} is out of range.`); return x; };
    const vals = [dto.yearEnd, n(dto.fbtRate, 0, 1, 'The FBT rate'), n(dto.type1GrossUp, 1, 5, 'The type 1 gross-up rate'), n(dto.type2GrossUp, 1, 5, 'The type 2 gross-up rate'),
      n(dto.statutoryFraction ?? 0.2, 0, 1, 'The statutory fraction'), n(dto.reportingThreshold ?? 2000, 0, 100000, 'The reporting threshold'), dto.notes || null];
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.fbt_year (year_end, fbt_rate, type1_gross_up, type2_gross_up, statutory_fraction, reporting_threshold, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (year_end) DO UPDATE SET fbt_rate=EXCLUDED.fbt_rate, type1_gross_up=EXCLUDED.type1_gross_up, type2_gross_up=EXCLUDED.type2_gross_up,
           statutory_fraction=EXCLUDED.statutory_fraction, reporting_threshold=EXCLUDED.reporting_threshold, notes=EXCLUDED.notes`, vals);
      return { yearEnd: dto.yearEnd };
    });
  }

  async saveBenefit(council: string, user: string | null, dto: any) {
    const type = String(dto.benefitType || '');
    if (!TYPES.includes(type)) throw new BadRequestException('Choose the kind of benefit.');
    const method = type === 'car' ? (dto.method === 'operating_cost' ? 'operating_cost' : 'statutory') : 'actual';
    if (!dto.employeeId) throw new BadRequestException('Name the employee the benefit was provided to.');
    const description = String(dto.description || '').trim();
    if (description.length < 3) throw new BadRequestException('Describe the benefit.');
    const y = await this.year(council, dto.yearEnd);
    const num = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
    if (dto.exempt && String(dto.exemptReason || '').trim().length < 3) throw new BadRequestException('Say why the benefit is exempt.');
    return this.tenant.withUser(council, user, async (c) => {
      const params = [String(y.year_end).slice(0, 10), dto.employeeId, type, method, description.slice(0, 500), dto.plantId || null, dto.apInvoiceId || null,
        num(dto.baseValue), num(dto.daysAvailable), num(dto.operatingCosts), num(dto.businessUsePercent), num(dto.grossValue),
        num(dto.employeeContribution) ?? 0, dto.gstCreditable !== false, dto.exempt === true, dto.exempt ? String(dto.exemptReason).trim() : null, user];
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.fbt_benefit SET year_end=$1, employee_id=$2, benefit_type=$3, method=$4, description=$5, plant_id=$6, ap_invoice_id=$7,
             base_value=$8, days_available=$9, operating_costs=$10, business_use_percent=$11, gross_value=$12, employee_contribution=$13,
             gst_creditable=$14, exempt=$15, exempt_reason=$16, updated_at=now() WHERE id=$18 RETURNING id`, [...params, dto.id]);
        if (!r.rowCount) throw new NotFoundException('That benefit is not on the register.');
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.fbt_benefit (year_end, employee_id, benefit_type, method, description, plant_id, ap_invoice_id, base_value, days_available,
           operating_costs, business_use_percent, gross_value, employee_contribution, gst_creditable, exempt, exempt_reason, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`, params);
      return { id: r.rows[0].id };
    }).catch((e: any) => {
      if (e?.code === '23514') throw new BadRequestException(method === 'statutory'
        ? 'A car under the statutory formula needs its base value and the days it was available for private use.'
        : method === 'operating_cost' ? 'A car under the operating cost method needs its operating costs and the business use percentage.'
        : 'Give the value of the benefit.');
      if (e?.code === '23503') throw new BadRequestException('That employee, vehicle or bill is not in iConciergeCRM.');
      throw e;
    });
  }

  async removeBenefit(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.fbt_benefit WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('That benefit is not on the register.');
      return { removed: id };
    });
  }

  /** The calculation: each benefit's taxable value, gross-up and FBT, each
      employee's reportable amount, and the totals the return asks for. */
  async calculation(council: string, yearEnd?: string) {
    const y = await this.year(council, yearEnd);
    const ye = String(y.year_end).slice(0, 10);
    const daysInYear = Number((await this.tenant.query<any>(council, `SELECT ($1::date - ($1::date - interval '1 year')::date) AS d`, [ye]))[0].d);
    const rows = await this.tenant.query<any>(council,
      `SELECT b.*, e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS "employeeName", p.plant_number AS "plantNumber"
         FROM property.fbt_benefit b JOIN property.employee e ON e.id=b.employee_id LEFT JOIN property.plant p ON p.id=b.plant_id
        WHERE b.year_end=$1 ORDER BY e.employee_number, b.benefit_type, b.created_at`, [ye]);
    const t1 = Number(y.type1_gross_up), t2 = Number(y.type2_gross_up), rate = Number(y.fbt_rate), frac = Number(y.statutory_fraction);
    const benefits = rows.map((b: any) => {
      let gross = 0;
      if (b.method === 'statutory') gross = Number(b.base_value) * frac * Number(b.days_available) / daysInYear;
      else if (b.method === 'operating_cost') gross = Number(b.operating_costs) * (1 - Number(b.business_use_percent) / 100);
      else gross = Number(b.gross_value);
      const taxable = b.exempt ? 0 : Math.max(0, r2(gross) - Number(b.employee_contribution || 0));
      const grossedUp = r2(taxable * (b.gst_creditable ? t1 : t2));
      return {
        id: b.id, employeeId: b.employee_id, employeeNumber: b.employeeNumber, employeeName: b.employeeName, benefitType: b.benefit_type,
        method: b.method, description: b.description, plantNumber: b.plantNumber, exempt: b.exempt, exemptReason: b.exempt_reason,
        grossValue: r2(gross), employeeContribution: r2(b.employee_contribution), taxableValue: r2(taxable),
        grossUpType: b.gst_creditable ? 1 : 2, grossedUp, fbt: r2(grossedUp * rate),
        baseValue: b.base_value, daysAvailable: b.days_available, operatingCosts: b.operating_costs, businessUsePercent: b.business_use_percent, gstCreditable: b.gst_creditable,
      };
    });
    const type1Aggregate = r2(benefits.filter((b) => b.grossUpType === 1).reduce((t, b) => t + b.taxableValue, 0));
    const type2Aggregate = r2(benefits.filter((b) => b.grossUpType === 2).reduce((t, b) => t + b.taxableValue, 0));
    const grossedUpTotal = r2(type1Aggregate * t1 + type2Aggregate * t2);
    const byEmployee = new Map<string, any>();
    for (const b of benefits) {
      const e = byEmployee.get(b.employeeId) || { employeeId: b.employeeId, employeeNumber: b.employeeNumber, employeeName: b.employeeName, reportableTaxable: 0, taxable: 0 };
      e.taxable = r2(e.taxable + b.taxableValue);
      if (!NOT_REPORTABLE.has(b.benefitType)) e.reportableTaxable = r2(e.reportableTaxable + b.taxableValue);
      byEmployee.set(b.employeeId, e);
    }
    const threshold = Number(y.reporting_threshold);
    const employees = [...byEmployee.values()].map((e) => ({ ...e, reportableFringeBenefitsAmount: e.reportableTaxable > threshold ? r2(e.reportableTaxable * t2) : 0 }));
    const byType = TYPES.map((t) => ({ benefitType: t, benefits: benefits.filter((b) => b.benefitType === t).length,
      taxableValue: r2(benefits.filter((b) => b.benefitType === t).reduce((s, b) => s + b.taxableValue, 0)) })).filter((x) => x.benefits);
    return {
      yearEnd: ye, rates: { fbtRate: rate, type1GrossUp: t1, type2GrossUp: t2, statutoryFraction: frac, reportingThreshold: threshold },
      benefits, employees, byType,
      return: { type1Aggregate, type2Aggregate, grossedUpTotal, fbtPayable: r2(grossedUpTotal * rate), employeesWithBenefits: employees.length },
    };
  }

  /** The annual return data, and each employee's reportable amount, as one CSV. */
  async returnCsv(council: string, yearEnd?: string) {
    const d = await this.calculation(council, yearEnd);
    const cell = (v: any) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const L: any[][] = [
      ['FBT year ending', d.yearEnd], ['FBT rate', d.rates.fbtRate], ['Type 1 gross-up rate', d.rates.type1GrossUp], ['Type 2 gross-up rate', d.rates.type2GrossUp], [],
      ['Type 1 aggregate amount', d.return.type1Aggregate], ['Type 2 aggregate amount', d.return.type2Aggregate],
      ['Fringe benefits taxable amount', d.return.grossedUpTotal], ['Amount of tax payable', d.return.fbtPayable], ['Number of employees receiving fringe benefits', d.return.employeesWithBenefits], [],
      ['Benefit type', 'Benefits', 'Taxable value'], ...d.byType.map((t) => [t.benefitType, t.benefits, t.taxableValue]), [],
      ['Employee', 'Name', 'Taxable value', 'Reportable taxable value', 'Reportable fringe benefits amount'],
      ...d.employees.map((e) => [e.employeeNumber, e.employeeName, e.taxable, e.reportableTaxable, e.reportableFringeBenefitsAmount]),
    ];
    return { name: `fbt-return-${d.yearEnd}.csv`, body: '﻿' + L.map((l) => l.map(cell).join(',')).join('\r\n') };
  }
}
