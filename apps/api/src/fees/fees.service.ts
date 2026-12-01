import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RegisterCount } from '../common/register-cap';

import { round2 } from '../common/money';
/* The row ceiling the fee charge register applies, named once so the list read and the count
   endpoint beside it cannot drift apart. */
const FEE_CHARGES_CAP = 500;


/**
 * Fees & Charges — a cross-module fee catalogue with per-financial-year amounts,
 * annual roll-forward (with indexation), and fee charges that payments attach to.
 * Fees may be flat, per-unit (x quantity), or a refundable BOND (held liability).
 */
@Injectable()
export class FeesService {
  constructor(private readonly tenant: TenantService) {}

  // ---- Financial years (for pickers / roll-forward) -------------------------
  financialYears(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, label, start_date AS "startDate", end_date AS "endDate", status, is_current AS "isCurrent"
         FROM property.financial_year ORDER BY start_date`);
  }
  /** The current financial year's id. Public because `takePayment` has to resolve
   *  it before it opens the transaction the charge is raised inside. */
  async currentYearId(council: string): Promise<string | null> {
    return (await this.currentYear(council))?.id ?? null;
  }

  private async currentYear(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT id, code FROM property.financial_year WHERE is_current LIMIT 1`))[0];
  }

  // ---- Categories -----------------------------------------------------------
  listCategories(council: string) {
    return this.tenant.query(council,
      `SELECT c.id, c.code, c.name, c.module_code AS "moduleCode", c.sort_order AS "sortOrder", c.is_active AS "isActive",
              (SELECT count(*)::int FROM property.fee f WHERE f.category_id=c.id) AS "feeCount"
         FROM property.fee_category c ORDER BY c.sort_order, c.name`);
  }
  saveCategory(council: string, userId: string | null, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const code = String(dto.code || dto.name || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      if (!code || !dto.name) throw new BadRequestException('A category code and name are required');
      if (dto.id) {
        await c.query(`UPDATE property.fee_category SET name=$2, module_code=$3, sort_order=$4, is_active=$5 WHERE id=$1`,
          [dto.id, dto.name, dto.moduleCode || 'general', Number(dto.sortOrder) || 100, dto.isActive !== false]);
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.fee_category (code, name, module_code, sort_order, is_active)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, module_code=EXCLUDED.module_code RETURNING id`,
        [code, dto.name, dto.moduleCode || 'general', Number(dto.sortOrder) || 100, dto.isActive !== false]);
      return { id: r.rows[0].id };
    });
  }
  deleteCategory(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const used = await c.query(`SELECT count(*)::int AS n FROM property.fee WHERE category_id=$1`, [id]);
      if (used.rows[0].n > 0) throw new BadRequestException(`This category has ${used.rows[0].n} fee(s) and can't be deleted. Move or remove them first.`);
      await c.query(`DELETE FROM property.fee_category WHERE id=$1`, [id]);
      return { deleted: id };
    });
  }

  // ---- Fee Modules (maintainable register) ----------------------------------
  listModules(council: string) {
    return this.tenant.query(council,
      `SELECT m.id, m.code, m.name, m.sort_order AS "sortOrder", m.is_active AS "isActive",
              (SELECT count(*)::int FROM property.fee f WHERE f.module_id=m.id OR f.module_code=m.code) AS "feeCount"
         FROM property.fee_module m ORDER BY m.sort_order, m.name`);
  }
  saveModule(council: string, userId: string | null, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      if (!dto?.name?.trim()) throw new BadRequestException('A module description is required');
      if (dto.id) {
        await c.query(`UPDATE property.fee_module SET name=$2, sort_order=$3, is_active=$4 WHERE id=$1`,
          [dto.id, dto.name.trim(), Number(dto.sortOrder) || 100, dto.isActive !== false]);
        return { id: dto.id };
      }
      const code = String(dto.code || dto.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
      if (!code) throw new BadRequestException('A module code is required');
      const dup = (await c.query(`SELECT id FROM property.fee_module WHERE code=$1`, [code])).rows[0];
      if (dup) throw new BadRequestException(`A fee module with code "${code}" already exists`);
      const r = await c.query(
        `INSERT INTO property.fee_module (code, name, sort_order, is_active) VALUES ($1,$2,$3,$4) RETURNING id`,
        [code, dto.name.trim(), Number(dto.sortOrder) || 100, dto.isActive !== false]);
      return { id: r.rows[0].id };
    });
  }
  deleteModule(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const m = (await c.query(`SELECT code FROM property.fee_module WHERE id=$1`, [id])).rows[0];
      if (!m) throw new NotFoundException('Fee module not found');
      const used = (await c.query(`SELECT count(*)::int AS n FROM property.fee WHERE module_id=$1 OR module_code=$2`, [id, m.code])).rows[0].n;
      if (used > 0) throw new BadRequestException(`This module has ${used} fee(s) and can't be deleted. Move or remove them first.`);
      await c.query(`DELETE FROM property.fee_module WHERE id=$1`, [id]);
      return { deleted: id };
    });
  }

  /** GL accounts offered for the "General Ledger Number" picker on a fee line. */
  glNumbers(council: string) {
    return this.tenant.query(council,
      `SELECT code, name, account_type AS "accountType" FROM property.gl_account
        WHERE is_active AND account_type IN ('income','liability') ORDER BY code`);
  }

  // ---- Fees (catalogue) -----------------------------------------------------
  /** All fees with their amount for the current (or given) financial year. */
  async listFees(council: string, q: { module?: string; q?: string; financialYearId?: string; activeOnly?: string }) {
    const fyId = q.financialYearId || (await this.currentYear(council))?.id;
    const where: string[] = []; const params: any[] = [fyId];
    if (q.module) { params.push(q.module); where.push(`f.module_code=$${params.length}`); }
    if (q.activeOnly === '1') where.push(`f.is_active`);
    if (q.q) { params.push(`%${q.q}%`); where.push(`(f.name ILIKE $${params.length} OR f.fee_code ILIKE $${params.length})`); }
    const wsql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return this.tenant.query(council,
      `SELECT f.id, f.fee_code AS "feeCode", f.name, f.description, f.module_code AS "moduleCode",
              f.fee_kind AS "feeKind", f.unit_label AS "unitLabel", f.gst_treatment AS "gstTreatment",
              f.gl_account_code AS "glAccountCode", f.is_statutory AS "isStatutory", f.allow_waiver AS "allowWaiver",
              f.is_active AS "isActive", cat.name AS "category", cat.id AS "categoryId",
              sch.amount AS "amount",
              (SELECT count(*)::int FROM property.fee_charge fc WHERE fc.fee_id=f.id) AS "chargeCount"
         FROM property.fee f
         LEFT JOIN property.fee_category cat ON cat.id=f.category_id
         LEFT JOIN property.fee_schedule sch ON sch.fee_id=f.id AND sch.financial_year_id=$1
         ${wsql}
        ORDER BY f.module_code, cat.sort_order NULLS LAST, f.name`, params);
  }

  async getFee(council: string, id: string) {
    const f = (await this.tenant.query<any>(council,
      `SELECT f.id, f.fee_code AS "feeCode", f.name, f.description, f.module_code AS "moduleCode",
              f.fee_kind AS "feeKind", f.unit_label AS "unitLabel", f.gst_treatment AS "gstTreatment",
              f.gl_account_code AS "glAccountCode", f.is_statutory AS "isStatutory", f.allow_waiver AS "allowWaiver",
              f.is_active AS "isActive", f.notes, f.category_id AS "categoryId", cat.name AS "category"
         FROM property.fee f LEFT JOIN property.fee_category cat ON cat.id=f.category_id WHERE f.id=$1`, [id]))[0];
    if (!f) throw new NotFoundException('Fee not found');
    f.schedule = await this.tenant.query(council,
      `SELECT s.id, s.financial_year_id AS "financialYearId", fy.code AS "yearCode", fy.is_current AS "isCurrent",
              s.amount, s.adopted_date AS "adoptedDate",
              s.gl_code AS "glCode", s.gl_number AS "glNumber",
              s.start_date::text AS "startDate", s.end_date::text AS "endDate",
              s.amount_ex_gst AS "amountExGst", s.gst_amount AS "gstAmount", s.amount_inc_gst AS "amountIncGst",
              s.pensioner_discount AS "pensionerDiscount", s.pensioner_gst AS "pensionerGst", s.bond
         FROM property.fee_schedule s JOIN property.financial_year fy ON fy.id=s.financial_year_id
        WHERE s.fee_id=$1 ORDER BY fy.start_date DESC`, [id]);
    return f;
  }

  saveFee(council: string, userId: string | null, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const kind = ['flat', 'per_unit', 'bond'].includes(dto.feeKind) ? dto.feeKind : 'flat';
      const gst = ['gst', 'gst_free', 'input_taxed'].includes(dto.gstTreatment) ? dto.gstTreatment : 'gst_free';
      if (!dto.name) throw new BadRequestException('A fee name is required');
      // Resolve the fee module: accept a module_id (new) or a module_code (legacy)
      // and keep both columns in step so old and new code paths agree.
      let moduleId: string | null = dto.moduleId || null;
      let moduleCode: string = dto.moduleCode || 'general';
      if (moduleId) {
        const m = (await c.query(`SELECT code FROM property.fee_module WHERE id=$1`, [moduleId])).rows[0];
        if (m) moduleCode = m.code;
      } else {
        const m = (await c.query(`SELECT id FROM property.fee_module WHERE code=$1`, [moduleCode])).rows[0];
        moduleId = m?.id || null;
      }
      let feeId = dto.id;
      if (feeId) {
        await c.query(
          `UPDATE property.fee SET name=$2, description=$3, category_id=$4, module_code=$5, module_id=$14, fee_kind=$6, unit_label=$7,
                  gst_treatment=$8, gl_account_code=$9, is_statutory=$10, allow_waiver=$11, is_active=$12, notes=$13
             WHERE id=$1`,
          [feeId, dto.name, dto.description || null, dto.categoryId || null, moduleCode, kind,
           kind === 'per_unit' ? (dto.unitLabel || 'per unit') : null, gst, dto.glAccountCode || null,
           !!dto.isStatutory, dto.allowWaiver !== false, dto.isActive !== false, dto.notes || null, moduleId]);
      } else {
        const code = String(dto.feeCode || dto.name).trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
        const dup = await c.query(`SELECT 1 FROM property.fee WHERE fee_code=$1`, [code]);
        if (dup.rowCount) throw new BadRequestException(`A fee with code "${code}" already exists`);
        const r = await c.query(
          `INSERT INTO property.fee (fee_code, name, description, category_id, module_code, module_id, fee_kind, unit_label,
              gst_treatment, gl_account_code, is_statutory, allow_waiver, is_active, notes, created_by)
           VALUES ($1,$2,$3,$4,$5,$15,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
          [code, dto.name, dto.description || null, dto.categoryId || null, moduleCode, kind,
           kind === 'per_unit' ? (dto.unitLabel || 'per unit') : null, gst, dto.glAccountCode || null,
           !!dto.isStatutory, dto.allowWaiver !== false, dto.isActive !== false, dto.notes || null, userId, moduleId]);
        feeId = r.rows[0].id;
      }
      // optional: set this-year's amount inline
      if (dto.amount !== undefined && dto.amount !== null && dto.amount !== '') {
        const fy = dto.financialYearId || (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0]?.id;
        if (fy) await c.query(
          `INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount) VALUES ($1,$2,$3)
           ON CONFLICT (fee_id, financial_year_id) DO UPDATE SET amount=EXCLUDED.amount`, [feeId, fy, Number(dto.amount)]);
      }
      return { id: feeId };
    });
  }

  deleteFee(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const used = await c.query(`SELECT count(*)::int AS n FROM property.fee_charge WHERE fee_id=$1`, [id]);
      if (used.rows[0].n > 0) throw new BadRequestException(`This fee has been charged ${used.rows[0].n} time(s) and can't be deleted. Deactivate it instead.`);
      await c.query(`DELETE FROM property.fee WHERE id=$1`, [id]);
      return { deleted: id };
    });
  }

  /** Set / adjust a fee's amount for a financial year. */
  setAmount(council: string, userId: string | null, feeId: string, financialYearId: string, amount: number, adoptedDate?: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      if (!financialYearId) throw new BadRequestException('A financial year is required');
      await c.query(
        `INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount, adopted_date) VALUES ($1,$2,$3,$4)
         ON CONFLICT (fee_id, financial_year_id) DO UPDATE SET amount=EXCLUDED.amount, adopted_date=COALESCE(EXCLUDED.adopted_date, property.fee_schedule.adopted_date)`,
        [feeId, financialYearId, Number(amount) || 0, adoptedDate || null]);
      return { ok: true };
    });
  }

  /**
   * Save a full "Fee For Financial Year" line (iConcierge parity): GL code +
   * number, an effective start/end date, ex-GST / GST / inc-GST amounts, a
   * pensioner discount (+ its GST) and a bond. `amount` (the legacy ex-GST unit
   * amount used by quotes/charges) is kept in step with the ex-GST value.
   */
  saveScheduleLine(council: string, userId: string | null, feeId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const fy = dto.financialYearId || (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0]?.id;
      if (!fy) throw new BadRequestException('A financial year is required');
      const num = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
      const ex = num(dto.amountExGst);
      const gstAmt = num(dto.gstAmount);
      const inc = num(dto.amountIncGst) ?? ((ex ?? 0) + (gstAmt ?? 0) || null);
      // The legacy quote/charge engine treats `amount` as the GST-INCLUSIVE price
      // (gstFor extracts 1/11), so keep `amount` on the inc-GST total the customer
      // pays; the explicit ex/gst/inc columns carry the adopted breakdown.
      const amount = inc ?? ex ?? num(dto.amount) ?? 0;
      await c.query(
        `INSERT INTO property.fee_schedule
           (fee_id, financial_year_id, amount, gl_code, gl_number, start_date, end_date,
            amount_ex_gst, gst_amount, amount_inc_gst, pensioner_discount, pensioner_gst, bond, adopted_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (fee_id, financial_year_id) DO UPDATE SET
           amount=EXCLUDED.amount, gl_code=EXCLUDED.gl_code, gl_number=EXCLUDED.gl_number,
           start_date=EXCLUDED.start_date, end_date=EXCLUDED.end_date, amount_ex_gst=EXCLUDED.amount_ex_gst,
           gst_amount=EXCLUDED.gst_amount, amount_inc_gst=EXCLUDED.amount_inc_gst,
           pensioner_discount=EXCLUDED.pensioner_discount, pensioner_gst=EXCLUDED.pensioner_gst, bond=EXCLUDED.bond`,
        [feeId, fy, amount, dto.glCode || null, dto.glNumber || null, dto.startDate || null, dto.endDate || null,
         ex, gstAmt, inc, num(dto.pensionerDiscount), num(dto.pensionerGst), num(dto.bond), dto.adoptedDate || null]);
      return { ok: true };
    });
  }

  // ---- Annual roll-forward --------------------------------------------------
  /**
   * Copy every active fee's amount from a source year into a target year,
   * multiplying by an indexation %. Optionally auto-creates the next financial
   * year (derived from the source year's dates) when createNext is set.
   * Existing target amounts are left untouched unless overwrite is true.
   */
  async rollForward(council: string, userId: string | null, dto: {
    sourceFinancialYearId?: string; targetFinancialYearId?: string; createNext?: boolean;
    indexationPercent?: number; roundTo?: number; overwrite?: boolean;
  }) {
    return this.tenant.withUser(council, userId, async (c) => {
      const src = dto.sourceFinancialYearId
        ? (await c.query(`SELECT id, code, end_date FROM property.financial_year WHERE id=$1`, [dto.sourceFinancialYearId])).rows[0]
        : (await c.query(`SELECT id, code, end_date FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      if (!src) throw new BadRequestException('Source financial year not found');

      let target: any = null;
      if (dto.createNext) {
        // derive the next year from the source year's dates
        const ins = await c.query(
          `INSERT INTO property.financial_year (code, label, start_date, end_date, status)
           SELECT to_char(s.end_date + 1, 'YYYY') || '/' || to_char(s.end_date + interval '1 year', 'YY'),
                  to_char(s.end_date + 1, 'YYYY') || '/' || to_char(s.end_date + interval '1 year', 'YYYY') || ' Financial Year',
                  (s.end_date + 1)::date, (s.end_date + interval '1 year')::date, 'future'
             FROM property.financial_year s WHERE s.id=$1
           ON CONFLICT (code) DO NOTHING RETURNING id, code`, [src.id]);
        target = ins.rows[0] || (await c.query(
          `SELECT id, code FROM property.financial_year WHERE code = to_char($1::date + 1, 'YYYY') || '/' || to_char($1::date + interval '1 year', 'YY')`,
          [src.end_date])).rows[0];
      } else if (dto.targetFinancialYearId) {
        target = (await c.query(`SELECT id, code FROM property.financial_year WHERE id=$1`, [dto.targetFinancialYearId])).rows[0];
      }
      if (!target) throw new BadRequestException('Choose a target year, or tick "create the next year".');
      if (target.id === src.id) throw new BadRequestException('The target year must be different from the source year.');

      const factor = 1 + (Number(dto.indexationPercent) || 0) / 100;
      const roundTo = dto.roundTo != null ? Number(dto.roundTo) : 0.01; // 0.01 = cents, 1 = whole dollar, 0.05 = 5c
      const rows = (await c.query<any>(
        `SELECT s.fee_id, s.amount FROM property.fee_schedule s
           JOIN property.fee f ON f.id=s.fee_id AND f.is_active
          WHERE s.financial_year_id=$1`, [src.id])).rows;
      let created = 0, skipped = 0;
      for (const r of rows) {
        const raw = Number(r.amount) * factor;
        const stepped = roundTo > 0 ? Math.round(raw / roundTo) * roundTo : raw;
        const amount = round2(stepped);
        const res = await c.query(
          `INSERT INTO property.fee_schedule (fee_id, financial_year_id, amount) VALUES ($1,$2,$3)
           ON CONFLICT (fee_id, financial_year_id) DO ${dto.overwrite ? 'UPDATE SET amount=EXCLUDED.amount' : 'NOTHING'} RETURNING id`,
          [r.fee_id, target.id, amount]);
        if (res.rowCount) created++; else skipped++;
      }
      return { targetYear: target.code, targetYearId: target.id, feesRolled: created, skipped, indexationPercent: Number(dto.indexationPercent) || 0 };
    });
  }

  // ---- Quote / raise a fee charge (payments attach to these) ----------------
  private gstFor(kind: string, gross: number) {
    // scheduled amounts are GST-INCLUSIVE; extract the GST component for 'gst' fees
    return kind === 'gst' ? round2(gross / 11) : 0;
  }

  /** Compute what a fee would cost for a quantity, without saving. */
  async quoteFee(council: string, feeId: string, quantity = 1, financialYearId?: string) {
    const fyId = financialYearId || (await this.currentYear(council))?.id;
    const f = (await this.tenant.query<any>(council,
      `SELECT f.id, f.name, f.fee_kind AS "feeKind", f.gst_treatment AS "gstTreatment", f.unit_label AS "unitLabel",
              sch.amount AS "unitAmount"
         FROM property.fee f LEFT JOIN property.fee_schedule sch ON sch.fee_id=f.id AND sch.financial_year_id=$2
        WHERE f.id=$1`, [feeId, fyId]))[0];
    if (!f) throw new NotFoundException('Fee not found');
    if (f.unitAmount == null) throw new BadRequestException(`This fee has no amount set for the selected year.`);
    const qty = f.feeKind === 'per_unit' ? Math.max(0, Number(quantity) || 0) : 1;
    const gross = round2(Number(f.unitAmount) * qty);
    const gst = f.feeKind === 'bond' ? 0 : this.gstFor(f.gstTreatment, gross);
    return { feeId: f.id, name: f.name, feeKind: f.feeKind, unitLabel: f.unitLabel, unitAmount: Number(f.unitAmount),
             quantity: qty, total: gross, gstAmount: gst, netAmount: round2(gross - gst), isBond: f.feeKind === 'bond' };
  }

  /** Create a fee charge against a payer / source record. */
  async raiseFee(council: string, userId: string | null, dto: {
    feeId: string; quantity?: number; customerId?: string; moduleCode?: string; sourceRecordId?: string;
    regarding?: string; discountAmount?: number; waive?: boolean; waiverReason?: string; financialYearId?: string;
  }) {
    if (!dto.feeId) throw new BadRequestException('Choose a fee to charge');
    const fyId = dto.financialYearId || (await this.currentYear(council))?.id;
    const quote = await this.quoteFee(council, dto.feeId, dto.quantity ?? 1, fyId);
    return this.tenant.withUser(council, userId, async (c) => this.raiseFeeOn(c, userId, dto, fyId, quote));
  }

  /**
   * Raise a fee charge ON THE CALLER'S OWN CONNECTION.
   *
   * `takePayment` raises a fee and then takes the money for it, inside one
   * transaction of its own - and it used to call `raiseFee` above, which opens a
   * SECOND connection and commits the charge immediately. So when anything after
   * it failed (a missing GL account, the balance guard, a constraint on the
   * payment row), the payment rolled back and THE CHARGE DID NOT. Counter staff
   * were left with a fee charge against a resident, outstanding, for money that
   * was never taken and that nobody meant to raise; it showed on the charges
   * register and on the resident's financial position, and every retry made
   * another one.
   */
  async raiseFeeOn(c: any, userId: string | null, dto: {
    feeId: string; quantity?: number; customerId?: string; moduleCode?: string; sourceRecordId?: string;
    regarding?: string; discountAmount?: number; waive?: boolean; waiverReason?: string; financialYearId?: string;
  }, fyId: string | null, quote: Awaited<ReturnType<FeesService['quoteFee']>>) {
    {
      const allowWaiver = (await c.query(`SELECT allow_waiver FROM property.fee WHERE id=$1`, [dto.feeId])).rows[0]?.allow_waiver;
      const waive = !!dto.waive && allowWaiver;
      const discount = waive ? quote.total : Math.min(round2(Number(dto.discountAmount) || 0), quote.total);
      const discountedTotal = round2(quote.total - discount);
      const gst = quote.isBond ? 0 : this.gstFor((await c.query(`SELECT gst_treatment FROM property.fee WHERE id=$1`, [dto.feeId])).rows[0]?.gst_treatment, discountedTotal);
      const net = round2(discountedTotal - gst);
      const num = (await c.query(`SELECT meta.next_sequence_value('FEE_CHARGE_NUMBER') AS v`)).rows[0].v;
      const status = waive ? 'waived' : 'outstanding';
      const r = await c.query(
        `INSERT INTO property.fee_charge
           (charge_number, fee_id, financial_year_id, customer_id, module_code, source_record_id, regarding,
            quantity, unit_amount, amount, gst_amount, is_bond, waived, waiver_reason, discount_amount, amount_paid, balance, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,0,$16,$17,$18) RETURNING id, charge_number AS "chargeNumber"`,
        [num, dto.feeId, fyId, dto.customerId || null, dto.moduleCode || null,
         dto.sourceRecordId || null, dto.regarding || null, quote.quantity, quote.unitAmount, net, gst, quote.isBond,
         waive, waive ? (dto.waiverReason || 'Waived') : null, discount, waive ? 0 : discountedTotal, status, userId]);
      return { id: r.rows[0].id, chargeNumber: r.rows[0].chargeNumber, total: waive ? 0 : discountedTotal, gstAmount: gst, netAmount: net, isBond: quote.isBond, status };
    }
  }

  /* One predicate for the register and the count beside it. */
  private chargesWhere(q: { status?: string; module?: string; customerId?: string; q?: string }) {
    const where: string[] = []; const params: any[] = [];
    if (q.status) { params.push(q.status); where.push(`fc.status=$${params.length}`); }
    if (q.module) { params.push(q.module); where.push(`fc.module_code=$${params.length}`); }
    if (q.customerId) { params.push(q.customerId); where.push(`fc.customer_id=$${params.length}`); }
    if (q.q) { params.push(`%${q.q}%`); where.push(`(fc.charge_number ILIKE $${params.length} OR fc.regarding ILIKE $${params.length} OR f.name ILIKE $${params.length})`); }
    return { wsql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
  }

  /**
   * How many fee charges the filters really match, and what is outstanding
   * across all of them, against the 500 the register shows.
   *
   * Every module in this product raises fees into one table: planning, permits,
   * certificates, animals, venues, waste. A council of any size raises tens of
   * thousands of charges a year, so the register, ordered by charged date, was
   * showing a few weeks and calling itself the transactions register. Two things
   * went wrong at once. An officer looking up a charge number a customer quoted
   * was told it did not exist, and the outstanding figure - the one an officer
   * would read off this screen to answer "how much are we owed in fees?" - was
   * the balance of whatever five hundred charges happened to be most recent.
   *
   * The outstanding balance is summed in the database over the whole filtered
   * set. A total that silently covers only the visible page is the worst version
   * of this defect, because a missing row announces itself eventually and a
   * wrong total does not.
   */
  async chargesCount(council: string, q: { status?: string; module?: string; customerId?: string; q?: string } = {}): Promise<RegisterCount & { totalOutstanding: number }> {
    const { wsql, params } = this.chargesWhere(q);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(fc.balance),0) AS balance
         FROM property.fee_charge fc
         JOIN property.fee f ON f.id=fc.fee_id
         LEFT JOIN property.customer cust ON cust.id=fc.customer_id
         ${wsql}`, params);
    return {
      total: Number(r?.n || 0), cap: FEE_CHARGES_CAP,
      totalOutstanding: Math.round(Number(r?.balance || 0) * 100) / 100,
    };
  }

  /** List fee charges (foundation for the transactions register). */
  listCharges(council: string, q: { status?: string; module?: string; customerId?: string; q?: string }) {
    const { wsql, params } = this.chargesWhere(q);
    return this.tenant.query(council,
      `SELECT fc.id, fc.charge_number AS "chargeNumber", f.name AS "fee", f.fee_code AS "feeCode", fc.module_code AS "moduleCode",
              fc.regarding, cust.full_name AS "customer", fc.quantity, fc.unit_amount AS "unitAmount",
              fc.amount, fc.gst_amount AS "gstAmount", (fc.amount + fc.gst_amount) AS "total", fc.is_bond AS "isBond",
              fc.waived, fc.discount_amount AS "discountAmount", fc.amount_paid AS "amountPaid", fc.balance, fc.status,
              fc.charged_date AS "chargedDate"
         FROM property.fee_charge fc
         JOIN property.fee f ON f.id=fc.fee_id
         LEFT JOIN property.customer cust ON cust.id=fc.customer_id
         ${wsql}
        ORDER BY fc.charged_date DESC, fc.created_at DESC LIMIT ${FEE_CHARGES_CAP}`, params);
  }

  /** Cancel an unpaid fee charge. */
  cancelCharge(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const fc = (await c.query(`SELECT amount_paid, status FROM property.fee_charge WHERE id=$1`, [id])).rows[0];
      if (!fc) throw new NotFoundException('Charge not found');
      if (Number(fc.amount_paid) > 0) throw new BadRequestException('This charge has payments against it and can\'t be cancelled here.');
      await c.query(`UPDATE property.fee_charge SET status='cancelled', balance=0 WHERE id=$1`, [id]);
      return { cancelled: id };
    });
  }

  // ---- Dashboard summary ----------------------------------------------------
  async summary(council: string) {
    const byModule = await this.tenant.query(council,
      `SELECT f.module_code AS "moduleCode", count(*)::int AS "fees",
              count(*) FILTER (WHERE f.is_active)::int AS "active"
         FROM property.fee f GROUP BY f.module_code ORDER BY f.module_code`);
    const charges = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "count", COALESCE(SUM(balance),0) AS "outstanding",
              count(*) FILTER (WHERE status='outstanding' OR status='part_paid')::int AS "unpaid"
         FROM property.fee_charge`))[0];
    const cy = await this.currentYear(council);
    return { currentYear: cy?.code || null, byModule, charges };
  }

  // ==========================================================================
  //  Composable fee structures (quantity-driven, multi-component charges)
  // ==========================================================================

  listFeeStructures(council: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.code, s.name, s.description, s.module_code AS "moduleCode", s.is_active AS "isActive",
              (SELECT count(*)::int FROM property.fee_structure_component c WHERE c.structure_id=s.id) AS "componentCount",
              (SELECT count(*)::int FROM property.fee_structure_driver d WHERE d.structure_id=s.id) AS "driverCount"
         FROM property.fee_structure s ORDER BY s.is_active DESC, s.name`);
  }

  async getFeeStructure(council: string, id: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT id, code, name, description, module_code AS "moduleCode", is_active AS "isActive" FROM property.fee_structure WHERE id=$1`, [id]))[0];
    if (!s) throw new NotFoundException('Fee structure not found');
    s.drivers = await this.tenant.query(council,
      `SELECT id, key, label, input_type AS "inputType", min_value AS "minValue", max_value AS "maxValue", default_value AS "defaultValue", sort_order AS "sortOrder"
         FROM property.fee_structure_driver WHERE structure_id=$1 ORDER BY sort_order, label`, [id]);
    const comps = await this.tenant.query<any>(council,
      `SELECT c.id, c.name, c.charge_type AS "chargeType", c.driver_key AS "driverKey", c.fee_id AS "feeId", f.name AS "feeName",
              c.percent, c.gst_treatment AS "gstTreatment", c.free_allowance AS "freeAllowance", c.min_qty AS "minQty", c.max_qty AS "maxQty",
              c.min_amount AS "minAmount", c.max_amount AS "maxAmount", c.sort_order AS "sortOrder", c.is_active AS "isActive"
         FROM property.fee_structure_component c LEFT JOIN property.fee f ON f.id=c.fee_id
        WHERE c.structure_id=$1 ORDER BY c.sort_order, c.name`, [id]);
    for (const c of comps) {
      c.bands = await this.tenant.query(council,
        `SELECT id, from_qty AS "fromQty", to_qty AS "toQty", rate, sort_order AS "sortOrder"
           FROM property.fee_structure_band WHERE component_id=$1 ORDER BY sort_order, from_qty`, [c.id]);
    }
    s.components = comps;
    return s;
  }

  /** Create or replace a whole fee structure (header + drivers + components + bands)
   *  in one call — the builder saves the full picture. */
  async saveFeeStructure(council: string, userId: string | null, dto: any) {
    const savedId = await this.tenant.withUser(council, userId, async (c) => {
      let id = dto.id;
      if (id) {
        await c.query(`UPDATE property.fee_structure SET name=$2, description=$3, module_code=$4, is_active=$5 WHERE id=$1`,
          [id, dto.name, dto.description || null, dto.moduleCode || null, dto.isActive !== false]);
      } else {
        const code = String(dto.code || dto.name || 'STRUCTURE').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40);
        id = (await c.query(
          `INSERT INTO property.fee_structure (code, name, description, module_code, is_active)
           VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
          [code, dto.name, dto.description || null, dto.moduleCode || null, dto.isActive !== false])).rows[0].id;
      }
      if (Array.isArray(dto.drivers)) {
        await c.query(`DELETE FROM property.fee_structure_driver WHERE structure_id=$1`, [id]);
        let o = 10;
        for (const d of dto.drivers) {
          if (!d.key || !d.label) continue;
          await c.query(
            `INSERT INTO property.fee_structure_driver (structure_id, key, label, input_type, min_value, max_value, default_value, sort_order)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [id, String(d.key).trim(), d.label, ['number', 'dates', 'boolean'].includes(d.inputType) ? d.inputType : 'number',
             d.minValue ?? null, d.maxValue ?? null, d.defaultValue ?? null, o]);
          o += 10;
        }
      }
      if (Array.isArray(dto.components)) {
        await c.query(`DELETE FROM property.fee_structure_component WHERE structure_id=$1`, [id]);   // cascades to bands
        let o = 10;
        for (const comp of dto.components) {
          if (!comp.name || !comp.chargeType) continue;
          const compId = (await c.query(
            `INSERT INTO property.fee_structure_component (structure_id, name, charge_type, driver_key, fee_id, percent, gst_treatment, free_allowance, min_qty, max_qty, min_amount, max_amount, sort_order, is_active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
            [id, comp.name, comp.chargeType, comp.driverKey || null, comp.feeId || null,
             comp.percent != null && comp.percent !== '' ? Number(comp.percent) : null,
             comp.gstTreatment || null, Number(comp.freeAllowance) || 0,
             comp.minQty != null && comp.minQty !== '' ? Number(comp.minQty) : null,
             comp.maxQty != null && comp.maxQty !== '' ? Number(comp.maxQty) : null,
             comp.minAmount != null && comp.minAmount !== '' ? Number(comp.minAmount) : null,
             comp.maxAmount != null && comp.maxAmount !== '' ? Number(comp.maxAmount) : null, o, comp.isActive !== false])).rows[0].id;
          o += 10;
          if (comp.chargeType === 'banded' && Array.isArray(comp.bands)) {
            let bo = 10;
            for (const b of comp.bands) {
              if (b.rate == null || b.rate === '') continue;
              await c.query(`INSERT INTO property.fee_structure_band (component_id, from_qty, to_qty, rate, sort_order) VALUES ($1,$2,$3,$4,$5)`,
                [compId, Number(b.fromQty) || 0, b.toQty != null && b.toQty !== '' ? Number(b.toQty) : null, Number(b.rate), bo]);
              bo += 10;
            }
          }
        }
      }
      return id;
    });
    // Read back AFTER the transaction commits (a separate connection would see stale data mid-txn).
    return this.getFeeStructure(council, savedId);
  }

  async deleteFeeStructure(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => { const r = await c.query(`UPDATE property.fee_structure SET is_active=false WHERE id=$1`, [id]);
      /* An UPDATE that matched nothing used to answer { ok: true }: the caller
         was told a thing was done that was not done. Same fix as voidVoucher. */
      if (!r.rowCount) throw new NotFoundException('Fee structure not found');
      return { ok: true }; });
  }

  /** Resolve a fee item's adopted unit amount + GST treatment for a financial year. */
  private async feeRate(council: string, feeId: string, fyId: string | undefined) {
    const f = (await this.tenant.query<any>(council,
      `SELECT f.id, f.gst_treatment AS "gstTreatment", f.fee_kind AS "feeKind", sch.amount AS "unitAmount"
         FROM property.fee f LEFT JOIN property.fee_schedule sch ON sch.fee_id=f.id AND sch.financial_year_id=$2
        WHERE f.id=$1`, [feeId, fyId || null]))[0];
    return f || null;
  }

  /**
   * Price a fee structure for a set of driver values (e.g. {bins:14, collections:3}).
   * Returns itemised lines (each qty × unit), the fee total + GST, and the bond total.
   * This is the single engine used by the builder preview and by consuming modules.
   */
  async computeFeeStructure(council: string, structureId: string, drivers: Record<string, any> = {}, financialYearId?: string) {
    const fyId = financialYearId || (await this.currentYear(council))?.id;
    const st = await this.getFeeStructure(council, structureId);
    /* A RETIRED STRUCTURE DOES NOT PRICE ANYTHING. Retiring one is how a council
       takes last year's schedule out of use after the new one is adopted, and
       this is the call that quotes a figure — so quoting from a retired
       structure is the exact thing retiring it was meant to stop. The structure
       itself stays readable, because charges already raised from it have to keep
       resolving against it for years. */
    if (st.isActive === false) {
      throw new BadRequestException(
        `"${st.name}" has been retired, so it cannot be used to price a new charge. `
        + 'Use the current structure, or put this one back in use under Fees & Charges.');
    }
    const num = (v: any) => (v == null || v === '' ? 0 : Number(v) || 0);
    const driverVal = (key: string | null) => {
      if (!key) return 0;
      const d = (st.drivers || []).find((x: any) => x.key === key);
      const raw = drivers[key];
      // a 'dates' driver may be given an array of dates → count them
      if (Array.isArray(raw)) return raw.length;
      if (d?.inputType === 'boolean') return raw ? 1 : 0;
      return num(raw);
    };
    const lines: any[] = [];
    let feeSubtotal = 0, feeGst = 0, bondTotal = 0;
    for (const comp of (st.components || []).filter((c: any) => c.isActive !== false)) {
      let qty = 1, unitAmount = 0, amount = 0;
      const rate = comp.feeId ? await this.feeRate(council, comp.feeId, fyId) : null;
      const gstKind = comp.gstTreatment || rate?.gstTreatment || 'gst_free';

      if (comp.chargeType === 'percentage') {
        const base = (comp.driverKey && comp.driverKey !== 'subtotal') ? driverVal(comp.driverKey) : feeSubtotal;
        amount = round2(base * (num(comp.percent) / 100));
        qty = 1; unitAmount = amount;
      } else if (comp.chargeType === 'banded') {
        let q = driverVal(comp.driverKey);
        if (comp.freeAllowance) q = Math.max(0, q - Number(comp.freeAllowance));
        if (comp.minQty != null) q = Math.max(Number(comp.minQty), q);
        if (comp.maxQty != null) q = Math.min(Number(comp.maxQty), q);
        qty = q;
        let remaining = q;
        for (const b of (comp.bands || [])) {
          if (remaining <= 0) break;
          const from = Number(b.fromQty) || 0;
          const to = b.toQty == null ? Infinity : Number(b.toQty);
          const span = Math.max(0, Math.min(q, to) - from);
          const take = Math.min(remaining, span);
          if (take > 0) { amount = round2(amount + take * Number(b.rate)); remaining -= take; }
        }
        unitAmount = qty > 0 ? round2(amount / qty) : 0;
      } else if (comp.chargeType === 'per_unit') {
        let q = driverVal(comp.driverKey);
        if (comp.freeAllowance) q = Math.max(0, q - Number(comp.freeAllowance));
        if (comp.minQty != null) q = Math.max(Number(comp.minQty), q);
        if (comp.maxQty != null) q = Math.min(Number(comp.maxQty), q);
        qty = q; unitAmount = num(rate?.unitAmount); amount = round2(qty * unitAmount);
      } else { // flat | bond
        qty = 1; unitAmount = num(rate?.unitAmount); amount = round2(unitAmount);
      }

      if (comp.minAmount != null) amount = Math.max(Number(comp.minAmount), amount);
      if (comp.maxAmount != null) amount = Math.min(Number(comp.maxAmount), amount);
      amount = round2(amount);

      const isBond = comp.chargeType === 'bond';
      const gst = isBond ? 0 : this.gstFor(gstKind, amount);
      lines.push({ componentId: comp.id, label: comp.name, chargeType: comp.chargeType, driverKey: comp.driverKey || null,
        qty: round2(qty), unitAmount: round2(unitAmount), amount, gst, gstApplies: gst > 0, isBond });
      if (isBond) bondTotal = round2(bondTotal + amount);
      else { feeSubtotal = round2(feeSubtotal + amount); feeGst = round2(feeGst + gst); }
    }
    return {
      structureId: st.id, structureName: st.name, financialYearId: fyId || null,
      lines, feeTotal: feeSubtotal, feeGst, bondTotal, grandTotal: round2(feeSubtotal + bondTotal),
    };
  }
}
