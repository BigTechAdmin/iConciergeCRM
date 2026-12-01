import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RatesService } from './rates.service';

import { round2 } from '../common/money';
/* =============================================================================
 * ONE-OFF LAND CHARGES (M06 WP01.13; migration 0365)
 *
 * The council's catalogue of one-off charges against the land (a hazard
 * reduction burn, firebreak works), each with its fee, income account and
 * interest treatment, and the charges raised from it onto assessments.
 *
 * A raised charge is a 'land_charge' transaction on the assessment naming its
 * type. The balance, the breakdown, interest and the GL run all read it from
 * there (rates.service). A charge raised in error is reversed by an equal and
 * opposite land charge linked to it, once.
 * ========================================================================== */
const num = (v: any) => (v === '' || v == null ? null : Number(v));

@Injectable()
export class LandChargesService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService) {}

  types(council: string) {
    return this.tenant.query(council,
      `SELECT t.id, t.code, t.name, t.description, t.default_amount AS "defaultAmount", t.income_account_id AS "incomeAccountId",
              a.code AS "incomeAccountCode", a.name AS "incomeAccountName", t.interest_exempt AS "interestExempt",
              t.interest_rate_percent AS "interestRatePercent", t.is_active AS "isActive"
         FROM property.land_charge_type t LEFT JOIN property.gl_account a ON a.id=t.income_account_id
        ORDER BY t.is_active DESC, t.name`);
  }

  async saveType(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toUpperCase();
    const name = String(dto.name || '').trim();
    if (!code || !name) throw new BadRequestException('A land charge type needs a code and a name.');
    const fee = num(dto.defaultAmount);
    if (fee != null && !(fee >= 0)) throw new BadRequestException('The fee cannot be negative.');
    const rate = num(dto.interestRatePercent);
    if (rate != null && (rate < 0 || rate > 30)) throw new BadRequestException('A charge\'s own interest rate is between 0 and 30 per cent.');
    return this.tenant.withUser(council, user, async (c) => {
      let acct: string | null = dto.incomeAccountId || null;
      if (!acct && dto.incomeAccountCode) {
        acct = (await c.query(`SELECT id FROM property.gl_account WHERE code=$1`, [String(dto.incomeAccountCode)])).rows[0]?.id || null;
        if (!acct) throw new BadRequestException(`There is no account ${dto.incomeAccountCode} in the rates chart of accounts.`);
      }
      if (dto.isActive !== false && !acct) throw new BadRequestException('Choose the income account the charge is posted to before making it active.');
      const vals = [code, name, dto.description || null, fee, acct, !!dto.interestExempt, dto.interestExempt ? null : rate, dto.isActive !== false];
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.land_charge_type SET code=$2, name=$3, description=$4, default_amount=$5, income_account_id=$6, interest_exempt=$7, interest_rate_percent=$8, is_active=$9 WHERE id=$1 RETURNING id`,
          [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('There is no such land charge type.');
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.land_charge_type (code, name, description, default_amount, income_account_id, interest_exempt, interest_rate_percent, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (code) DO NOTHING RETURNING id`, vals);
      if (!r.rowCount) throw new BadRequestException(`There is already a land charge type ${code}.`);
      return { id: r.rows[0].id };
    });
  }

  /** Raise a charge onto an assessment. The amount defaults to the type's fee. */
  async raise(council: string, user: string | null, dto: any) {
    if (!(dto.assessmentId || dto.assessmentNumber) || !dto.typeId) throw new BadRequestException('Choose the assessment and the charge.');
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto.assessmentId) {
        dto = { ...dto, assessmentId: (await c.query(`SELECT id FROM property.rate_assessment WHERE assessment_number=$1`, [String(dto.assessmentNumber).trim()])).rows[0]?.id };
        if (!dto.assessmentId) throw new NotFoundException(`There is no assessment ${dto.assessmentNumber}.`);
      }
      const t = (await c.query(`SELECT * FROM property.land_charge_type WHERE id=$1`, [dto.typeId])).rows[0];
      if (!t) throw new NotFoundException('There is no such land charge type.');
      if (!t.is_active) throw new BadRequestException(`${t.name} is not active. Set its fee and income account and make it active first.`);
      const amount = round2(num(dto.amount) ?? t.default_amount);
      if (!(amount > 0)) throw new BadRequestException('Enter an amount greater than zero.');
      const a = (await c.query(`SELECT id, assessment_number FROM property.rate_assessment WHERE id=$1 FOR NO KEY UPDATE`, [dto.assessmentId])).rows[0];
      if (!a) throw new NotFoundException('There is no such assessment.');
      const fy = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const reason = String(dto.description || '').trim() || t.name;
      const id = (await c.query(
        `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, reference, reason, effective_date, created_by, land_charge_type_id)
         VALUES ($1,$2,'land_charge',$3,$4,$5,COALESCE($6::date,current_date),$7,$8) RETURNING id`,
        [a.id, fy?.id || null, amount, dto.reference || t.code, reason, dto.effectiveDate || null, user, t.id])).rows[0].id;
      await this.rates.recalcBalance(c, a.id);
      return { id, assessmentNumber: a.assessment_number, amount, type: t.code };
    });
  }

  /** Reverse a charge raised in error: an equal and opposite land charge, once. */
  async reverse(council: string, user: string | null, txnId: string, dto: any) {
    const why = String(dto.reason || '').trim();
    if (!why) throw new BadRequestException('Say why the charge is being reversed.');
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT * FROM property.assessment_transaction WHERE id=$1 AND txn_type='land_charge' FOR UPDATE`, [txnId])).rows[0];
      if (!t) throw new NotFoundException('There is no such land charge.');
      if (Number(t.amount) <= 0 || t.reverses_id) throw new BadRequestException('A reversal cannot itself be reversed.');
      if ((await c.query(`SELECT 1 FROM property.assessment_transaction WHERE reverses_id=$1`, [txnId])).rowCount) throw new BadRequestException('This charge has already been reversed.');
      const fy = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const id = (await c.query(
        `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, reference, reason, effective_date, created_by, land_charge_type_id, reverses_id)
         VALUES ($1,$2,'land_charge',$3,$4,$5,current_date,$6,$7,$8) RETURNING id`,
        [t.assessment_id, fy?.id || null, -Number(t.amount), t.reference, `Reversed: ${why}`, user, t.land_charge_type_id, txnId])).rows[0].id;
      await this.rates.recalcBalance(c, t.assessment_id);
      return { id, reversed: txnId };
    });
  }

  /** The charges raised, newest first; for one assessment, or of one type. */
  raised(council: string, q: { assessmentId?: string; typeId?: string }) {
    const where = [`t.txn_type='land_charge'`]; const p: any[] = [];
    if (q.assessmentId) { p.push(q.assessmentId); where.push(`t.assessment_id=$${p.length}`); }
    if (q.typeId) { p.push(q.typeId); where.push(`t.land_charge_type_id=$${p.length}`); }
    return this.tenant.query(council,
      `SELECT t.id, t.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS address,
              lt.code AS "typeCode", lt.name AS "typeName", t.amount, t.reference, t.reason, t.effective_date AS "effectiveDate",
              t.reverses_id AS "reversesId", EXISTS (SELECT 1 FROM property.assessment_transaction r WHERE r.reverses_id=t.id) AS reversed
         FROM property.assessment_transaction t
         JOIN property.rate_assessment ra ON ra.id=t.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.land_charge_type lt ON lt.id=t.land_charge_type_id
        WHERE ${where.join(' AND ')}
        ORDER BY t.effective_date DESC, t.created_at DESC LIMIT 500`, p);
  }
}
