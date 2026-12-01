import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RatesService } from './rates.service';

import { round2 } from '../common/money';
/* =============================================================================
 * WA PENSIONER DEFERMENTS (M06 WP01.08, WP01.18, WP01.22, WP01.23, WP01.28;
 * migration 0360)
 *
 * WHO MAY DEFER. A ratepayer with the WA pensioner rebate on a pensioner,
 * State concession or DVA card. A seniors card holder may have the seniors
 * rebate but may not defer.
 *
 * WHAT MAY BE DEFERRED. This year's rates as levied, after the rebate, less
 * what has already been deferred this year, and never more than the account
 * owes. Deferring posts a credit adjustment to the rates account, so the
 * amount stops attracting penalty interest and recovery action at once, and
 * records the same amount on the deferred ledger against the land.
 *
 * BRINGING IT BACK. When the land is sold or the entitlement ends, the deferred
 * balance (or part of it) is reinstated: a debit adjustment back onto the rates
 * account, to be paid like any other rates, and a negative line on the deferred
 * ledger.
 * ========================================================================== */
const DEFER_CARDS = ['pensioner_concession', 'state_concession', 'dva_gold', 'dva_white'];
const isDate = (s: any) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

@Injectable()
export class WaDefermentsService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService) {}

  private async position(council: string, assessmentId: string) {
    const [a] = await this.tenant.query<any>(council,
      `SELECT ra.id, ra.assessment_number, ra.balance, ra.concession_card_type, rr.code AS rebate_code, rr.is_active AS rebate_active
         FROM property.rate_assessment ra LEFT JOIN property.rate_rebate rr ON rr.id=ra.rebate_id WHERE ra.id=$1`, [assessmentId]);
    if (!a) throw new NotFoundException('Assessment not found');
    const [fy] = await this.tenant.query<any>(council, `SELECT id, code FROM property.financial_year WHERE is_current LIMIT 1`);
    if (!fy) throw new BadRequestException('There is no current financial year.');
    const [m] = await this.tenant.query<any>(council,
      `SELECT COALESCE((SELECT sum(amount - rebate_amount) FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2), 0) AS net_levy,
              COALESCE((SELECT sum(amount) FROM property.rate_deferment WHERE assessment_id=$1 AND financial_year_id=$2 AND kind='deferred'), 0) AS deferred_year,
              COALESCE((SELECT sum(amount) FROM property.rate_deferment WHERE assessment_id=$1), 0) AS deferred_balance`, [assessmentId, fy.id]);
    return { a, fy, netLevy: round2(m.net_levy), deferredThisYear: round2(m.deferred_year), deferredBalance: round2(m.deferred_balance) };
  }

  async get(council: string, assessmentId: string) {
    const p = await this.position(council, assessmentId);
    const eligible = p.a.rebate_code === 'WA-PEN' && p.a.rebate_active && DEFER_CARDS.includes(p.a.concession_card_type);
    const lines = await this.tenant.query<any>(council,
      `SELECT d.id, d.kind, d.amount, to_char(d.effective_date, 'YYYY-MM-DD') AS "date", d.reason, fy.code AS "yearCode"
         FROM property.rate_deferment d LEFT JOIN property.financial_year fy ON fy.id=d.financial_year_id WHERE d.assessment_id=$1 ORDER BY d.effective_date, d.created_at`, [assessmentId]);
    return { assessmentId, assessmentNumber: p.a.assessment_number, eligible, yearCode: p.fy.code, netLevy: p.netLevy, deferredThisYear: p.deferredThisYear,
      canDeferUpTo: eligible ? round2(Math.max(0, Math.min(p.netLevy - p.deferredThisYear, Number(p.a.balance)))) : 0,
      deferredBalance: p.deferredBalance, accountBalance: round2(p.a.balance), lines: lines.map((l) => ({ ...l, amount: round2(l.amount) })) };
  }

  async defer(council: string, user: string | null, assessmentId: string, dto: any) {
    const g = await this.get(council, assessmentId);
    if (!g.eligible) throw new BadRequestException('Only a ratepayer with the WA pensioner rebate, on a pensioner, State concession or DVA card, may defer their rates. A seniors card holder may not.');
    const amount = dto.amount != null && dto.amount !== '' ? round2(Number(dto.amount)) : g.canDeferUpTo;
    if (!(amount > 0)) throw new BadRequestException('There is nothing this year that can be deferred.');
    if (amount > g.canDeferUpTo + 0.004) throw new BadRequestException(`At most ${g.canDeferUpTo.toFixed(2)} can be deferred: this year's rates after the rebate, less what is already deferred, and no more than the account owes.`);
    const date = isDate(dto.date) ? dto.date : new Date().toISOString().slice(0, 10);
    const reason = String(dto.reason || 'Deferred under the Rates and Charges (Rebates and Deferments) Act 1992').slice(0, 200);
    const txn = await this.rates.postTransaction(council, user, assessmentId, { type: 'adjustment', increase: false, amount, reason, date, reference: 'DEFERMENT' });
    const [fy] = await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.rate_deferment (assessment_id, financial_year_id, kind, amount, effective_date, reason, transaction_id, created_by) VALUES ($1,$2,'deferred',$3,$4,$5,$6,$7)`,
      [assessmentId, fy.id, amount, date, reason, txn.id, user]));
    return this.get(council, assessmentId);
  }

  async reinstate(council: string, user: string | null, assessmentId: string, dto: any) {
    const g = await this.get(council, assessmentId);
    if (g.deferredBalance <= 0) throw new BadRequestException('There are no deferred rates on this assessment.');
    const amount = dto.amount != null && dto.amount !== '' ? round2(Number(dto.amount)) : g.deferredBalance;
    if (!(amount > 0) || amount > g.deferredBalance + 0.004) throw new BadRequestException(`Between 0.01 and ${g.deferredBalance.toFixed(2)} can be brought back.`);
    const reason = String(dto.reason || '').trim();
    if (!reason) throw new BadRequestException('Say why the deferred rates are being brought back, for example the sale of the land.');
    const date = isDate(dto.date) ? dto.date : new Date().toISOString().slice(0, 10);
    const write = dto.writeOff === true;
    let txnId: string | null = null;
    if (!write) txnId = (await this.rates.postTransaction(council, user, assessmentId, { type: 'adjustment', increase: true, amount, reason: `Deferred rates brought back: ${reason}`.slice(0, 200), date, reference: 'DEFERMENT' })).id;
    const [fy] = await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.rate_deferment (assessment_id, financial_year_id, kind, amount, effective_date, reason, transaction_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [assessmentId, fy?.id || null, write ? 'written_off' : 'reinstated', -amount, date, reason.slice(0, 200), txnId, user]));
    return this.get(council, assessmentId);
  }

  /** The deferred rates report and its reconciliation for a year: each
   *  assessment's opening balance, deferred, brought back, written off and
   *  closing balance, the totals, and what has been claimed from the State. */
  async report(council: string, yearId?: string) {
    const [fy] = yearId
      ? await this.tenant.query<any>(council, `SELECT id, code, start_date, end_date FROM property.financial_year WHERE id=$1`, [yearId])
      : await this.tenant.query<any>(council, `SELECT id, code, start_date, end_date FROM property.financial_year WHERE is_current LIMIT 1`);
    if (!fy) throw new BadRequestException('There is no such financial year.');
    const rows = await this.tenant.query<any>(council,
      `SELECT ra.id, ra.assessment_number AS "assessmentNumber", p.formatted_address AS address, ra.concession_holder AS holder,
              COALESCE(sum(d.amount) FILTER (WHERE d.effective_date < $1::date), 0) AS opening,
              COALESCE(sum(d.amount) FILTER (WHERE d.kind='deferred' AND d.effective_date BETWEEN $1::date AND $2::date), 0) AS deferred,
              COALESCE(-sum(d.amount) FILTER (WHERE d.kind='reinstated' AND d.effective_date BETWEEN $1::date AND $2::date), 0) AS reinstated,
              COALESCE(-sum(d.amount) FILTER (WHERE d.kind='written_off' AND d.effective_date BETWEEN $1::date AND $2::date), 0) AS "writtenOff",
              COALESCE(sum(d.amount) FILTER (WHERE d.effective_date <= $2::date), 0) AS closing
         FROM property.rate_deferment d JOIN property.rate_assessment ra ON ra.id=d.assessment_id LEFT JOIN property.property p ON p.id=ra.property_id
        GROUP BY ra.id, p.formatted_address ORDER BY ra.assessment_number`, [fy.start_date, fy.end_date]);
    const out = rows.map((r) => ({ ...r, opening: round2(r.opening), deferred: round2(r.deferred), reinstated: round2(r.reinstated), writtenOff: round2(r.writtenOff), closing: round2(r.closing) }))
      .filter((r) => r.opening || r.deferred || r.reinstated || r.writtenOff || r.closing);
    const t = (k: string) => round2(out.reduce((s, r: any) => s + r[k], 0));
    const totals = { opening: t('opening'), deferred: t('deferred'), reinstated: t('reinstated'), writtenOff: t('writtenOff'), closing: t('closing') };
    const [cl] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(l.deferred_amount) FILTER (WHERE l.status IN ('pending','accepted')), 0) AS claimed, COALESCE(sum(l.deferred_amount) FILTER (WHERE l.status='accepted'), 0) AS accepted
         FROM property.wa_rebate_claim_line l JOIN property.wa_rebate_claim c ON c.id=l.claim_id WHERE c.financial_year_id=$1`, [fy.id]);
    return {
      yearCode: fy.code, rows: out, totals,
      reconciliation: {
        movementBalances: round2(totals.opening + totals.deferred - totals.reinstated - totals.writtenOff - totals.closing) === 0,
        deferredThisYear: totals.deferred, claimedFromState: round2(cl.claimed), acceptedByState: round2(cl.accepted), notYetClaimed: round2(totals.deferred - Number(cl.claimed)),
      },
    };
  }
}
