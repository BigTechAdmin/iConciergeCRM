import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { BrandService } from '../brand/brand.service';
import { NotificationsService } from '../notifications/notifications.service';
import { printTheme, printButton, escPrint } from '../common/print-theme';
import { csvCell } from '../migration/csv';

import { round2 } from '../common/money';
/* =============================================================================
 * WATER BILLING.
 *
 * ============================== WHAT WAS THERE ===============================
 *
 * Nothing. Measured against the council's own requirements, water billing was
 * 0 met, 0 partial, 25 absent: there was no meter, no reading and no consumption
 * column anywhere in the product. What existed was `rate_charge.charge_kind =
 * 'water'`, which the levy can raise as a flat or ad valorem amount and which
 * `postToGl` maps to the water fund. That is an ACCESS CHARGE with no
 * consumption behind it, and a water business cannot be run from it.
 *
 * ============================ THE ARITHMETIC, ONCE ===========================
 *
 * Everything in this file turns on four numbers and they are computed in one
 * place each, deliberately, because the whole module is one sum done twice if
 * they are not:
 *
 *   1. CONSUMPTION between two readings, `consumptionBetween`. Not a
 *      subtraction: a meter has a finite number of digits and rolls over, so a
 *      closing reading lower than the opening one is normal on an old meter and
 *      a negative consumption is not.
 *   2. THE ALLOCATION FOR A PERIOD, `allocationFor`. The council resolves an
 *      allocation for the YEAR (requirement F496) and bills on a cycle, so a
 *      quarter gets the year's allocation pro-rated by days. A bulk scheme has
 *      no allocation at all (F498) and that is a property of the scheme rather
 *      than a special case here.
 *   3. THE CHARGE ON THE EXCESS, `chargeExcess`. Flat, or through the tiers the
 *      council set, in which case the bill shows one line per tier because a
 *      tiered bill nobody can check is a complaint waiting to happen.
 *   4. THE ACCOUNT BALANCE, `recalcBalance`. Bills plus payments, recomputed
 *      from the ledger rather than incremented, for the reason the rates module
 *      gives at length: an incremented balance is wrong for ever the first time
 *      a statement fails halfway.
 *
 * ========================= WHAT IT REFUSES, AND WHY ==========================
 *
 * A billing run is the place where a water business goes wrong quietly, so this
 * one refuses rather than estimates:
 *
 *   * AN UNCONFIRMED TARIFF. The council confirms the year's figures, the GL
 *     account and the charge codes together (F504). Until then the run names the
 *     scheme and the year and stops.
 *   * A PERIOD WITH OPEN EXCEPTIONS. An imported reading that failed validation
 *     is an exception with a reason (F494), and a run that billed around it
 *     would bill some of the round and call itself finished.
 *   * A BILL FOR A PERIOD ALREADY BILLED. The unique index is the guarantee; the
 *     run reports the account as skipped and says which bill already covers it.
 *   * LEGAL ACTION WITH NO APPROVAL. Enforced by a CHECK constraint in migration
 *     0300, not by this code, because "the General Manager approved it" is the
 *     fact a court asks about.
 * ===========================================================================*/

const round3 = (n: any) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const num = (v: any) => (v == null || v === '' ? 0 : Number(v));

/** How many accounts a register read returns before it says it is capped. */
const ACCOUNTS_CAP = 500;
const BILLS_CAP = 500;

export interface WaterTierRow { seq: number; fromKl: number; toKl: number | null; ratePerKl: number; }

@Injectable()
export class WaterService {
  private readonly log = new Logger(WaterService.name);

  constructor(
    private readonly tenant: TenantService,
    private readonly brand: BrandService,
    private readonly notifications: NotificationsService,
  ) {}

  /* =========================================================================
   * 1. THE ARITHMETIC
   * ===================================================================== */

  /**
   * Kilolitres between two dial readings on one meter.
   *
   * A METER ROLLS OVER. A six-digit meter reading 999,880 at the last visit and
   * 000,140 at this one has used 260 kilolitres, not minus 999,740, and a
   * subtraction would either credit the household a fortune or raise an
   * exception on an ordinary reading. `digits` is on the meter for exactly this.
   *
   * It refuses to GUESS, though. A rollover is only assumed when the drop is
   * large enough to be one: a closing reading slightly below the opening one is
   * a misread or a replaced meter, and the caller gets null so it becomes an
   * exception for an officer rather than a number.
   */
  consumptionBetween(opening: number, closing: number, meter: { digits?: any; multiplier?: any }): number | null {
    const digits = Math.max(3, Math.min(12, Number(meter?.digits ?? 6)));
    const mult = Number(meter?.multiplier ?? 1) || 1;
    const span = Math.pow(10, digits);
    const o = Number(opening), c = Number(closing);
    if (!Number.isFinite(o) || !Number.isFinite(c)) return null;
    if (c >= o) return round3((c - o) * mult);
    const rolled = (span - o) + c;
    // A genuine rollover leaves the dial near the bottom of its range. A drop of
    // a few units from a high reading is a misread, and this says so by refusing.
    if (rolled < span * 0.5 && c < span * 0.5) return round3(rolled * mult);
    return null;
  }

  /**
   * The allocation that applies to a period.
   *
   * The council sets one for the financial year. A quarterly bill gets its share
   * by DAYS rather than by quarters, because the four cycles of a year are not
   * the same length and a February quarter would otherwise carry a quarter of
   * the year's free water across two fewer days.
   *
   * A bulk scheme returns 0, which is requirement F498: every kilolitre is
   * charged and there is no threshold to pro-rate.
   */
  allocationFor(
    allocationKl: number,
    period: { from: string | Date; to: string | Date },
    year: { start: string | Date; end: string | Date },
    isBulk: boolean,
  ): number {
    if (isBulk || !(Number(allocationKl) > 0)) return 0;
    const day = 86400000;
    const pf = new Date(period.from as any).getTime();
    const pt = new Date(period.to as any).getTime();
    const ys = new Date(year.start as any).getTime();
    const ye = new Date(year.end as any).getTime();
    const periodDays = Math.max(1, Math.round((pt - pf) / day) + 1);
    const yearDays = Math.max(1, Math.round((ye - ys) / day) + 1);
    if (periodDays >= yearDays) return round3(allocationKl);
    return round3((Number(allocationKl) * periodDays) / yearDays);
  }

  /**
   * What the excess costs, and the lines that explain it.
   *
   * With tiers, the kilolitres are walked UP the tiers and each tier that is
   * reached produces its own line. A council that charges 2.10 to 100kL and 3.40
   * beyond it is making a statement about conservation, and a bill that collapses
   * that into one figure hides the statement and cannot be checked by the person
   * paying it.
   */
  chargeExcess(excessKl: number, flatRate: number, tiers: WaterTierRow[]):
  { amount: number; lines: Array<{ kind: 'consumption' | 'tier'; description: string; quantity: number; rate: number; amount: number }> } {
    const kl = Math.max(0, round3(excessKl));
    if (kl <= 0) return { amount: 0, lines: [] };
    const sorted = (tiers || []).slice().sort((a, b) => Number(a.fromKl) - Number(b.fromKl));
    if (!sorted.length) {
      const amount = round2(kl * Number(flatRate || 0));
      return {
        amount,
        lines: [{
          kind: 'consumption',
          description: `Water consumption charge, ${kl} kL at $${Number(flatRate || 0).toFixed(2)} per kL`,
          quantity: kl, rate: Number(flatRate || 0), amount,
        }],
      };
    }
    const lines: Array<{ kind: 'tier'; description: string; quantity: number; rate: number; amount: number }> = [];
    let total = 0;
    for (const t of sorted) {
      const from = Number(t.fromKl || 0);
      if (kl <= from) break;
      const to = t.toKl == null ? Infinity : Number(t.toKl);
      const inTier = round3(Math.min(kl, to) - from);
      if (inTier <= 0) continue;
      const amount = round2(inTier * Number(t.ratePerKl || 0));
      total = round2(total + amount);
      lines.push({
        kind: 'tier',
        description: t.toKl == null
          ? `Water consumption over ${from} kL, ${inTier} kL at $${Number(t.ratePerKl).toFixed(2)} per kL`
          : `Water consumption ${from} to ${to} kL, ${inTier} kL at $${Number(t.ratePerKl).toFixed(2)} per kL`,
        quantity: inTier, rate: Number(t.ratePerKl || 0), amount,
      });
    }
    return { amount: total, lines };
  }

  /**
   * The account balance, recomputed.
   *
   * Takes the row lock FIRST and with `FOR NO KEY UPDATE`, exactly as the rates
   * module does and for the same reason: the weaker lock does not conflict with
   * the `FOR KEY SHARE` every child insert takes, so a payment being receipted
   * while a bill is being raised waits rather than deadlocking.
   */
  private async recalcBalance(c: PoolClient, accountId: string): Promise<number> {
    await c.query(`SELECT id FROM property.water_account WHERE id=$1 FOR NO KEY UPDATE`, [accountId]);
    const [{ bal }] = (await c.query<{ bal: string }>(
      `SELECT COALESCE((SELECT sum(amount) FROM property.water_transaction WHERE account_id=$1), 0) AS bal`,
      [accountId])).rows;
    const balance = round2(bal);
    await c.query(`UPDATE property.water_account SET balance=$2 WHERE id=$1`, [accountId, balance]);
    /* And each bill's own outstanding figure, which is what the aged report and
       the recovery candidates read. Allocation is oldest-first, which is the
       convention every council statement in this product already uses. */
    const bills = (await c.query<any>(
      `SELECT id, total FROM property.water_bill
        WHERE account_id=$1 AND status <> 'cancelled' ORDER BY issued_date, created_at`, [accountId])).rows;
    const [{ credited }] = (await c.query<{ credited: string }>(
      `SELECT COALESCE(-sum(amount), 0) AS credited FROM property.water_transaction
        WHERE account_id=$1 AND txn_type IN ('payment','writeoff','adjustment','refund') AND amount < 0`,
      [accountId])).rows;
    let left = Math.max(0, round2(credited));
    for (const b of bills) {
      const owed = round2(b.total);
      const paid = Math.min(owed, left);
      left = round2(left - paid);
      const outstanding = round2(owed - paid);
      const status = outstanding <= 0.005 ? 'paid' : paid > 0.005 ? 'part_paid' : 'issued';
      await c.query(`UPDATE property.water_bill SET balance=$2, status=$3 WHERE id=$1 AND status <> 'cancelled'`,
        [b.id, outstanding, status]);
    }
    return balance;
  }

  /* =========================================================================
   * 2. SCHEMES AND TARIFFS
   * ===================================================================== */

  listSchemes(council: string) {
    return this.tenant.query<any>(council,
      `SELECT s.id, s.code, s.name, s.is_bulk AS "isBulk", s.billing_cycle AS "billingCycle", s.fund,
              s.notes, s.is_active AS "isActive",
              (SELECT count(*)::int FROM property.water_account a WHERE a.scheme_id=s.id AND a.status='active') AS "accounts"
         FROM property.water_scheme s ORDER BY s.is_active DESC, s.name`);
  }

  async saveScheme(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim();
    const name = String(dto?.name || '').trim();
    if (!code) throw new BadRequestException('A scheme needs a code, which is what appears on the bill and in the SWIM return.');
    if (!name) throw new BadRequestException('A scheme needs a name.');
    const cycle = ['monthly', 'quarterly', 'four_monthly', 'half_yearly', 'annual'].includes(dto?.billingCycle) ? dto.billingCycle : 'quarterly';
    const fund = ['general', 'water', 'sewer', 'dwm'].includes(dto?.fund) ? dto.fund : 'water';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.water_scheme SET code=$2, name=$3, is_bulk=$4, billing_cycle=$5, fund=$6, notes=$7, is_active=$8
            WHERE id=$1`,
          [dto.id, code, name, dto.isBulk === true, cycle, fund, dto.notes || null, dto.isActive !== false]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.water_scheme (code, name, is_bulk, billing_cycle, fund, notes, is_active, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [code, name, dto.isBulk === true, cycle, fund, dto.notes || null, dto.isActive !== false, user]);
      return { id: r.rows[0].id };
    });
  }

  async listTariffs(council: string, financialYearId?: string) {
    const params: any[] = [];
    let where = '';
    if (financialYearId) { params.push(financialYearId); where = `WHERE t.financial_year_id = $${params.length}`; }
    const rows = await this.tenant.query<any>(council,
      `SELECT t.id, t.scheme_id AS "schemeId", s.code AS "schemeCode", s.name AS "schemeName", s.is_bulk AS "isBulk",
              t.financial_year_id AS "financialYearId", fy.code AS "yearCode",
              t.access_charge AS "accessCharge", t.allocation_kl AS "allocationKl", t.excess_rate AS "excessRate",
              t.revenue_account_id AS "revenueAccountId", ga.code AS "revenueAccountCode", ga.name AS "revenueAccountName",
              t.notes, t.confirmed_at AS "confirmedAt",
              (SELECT u.display_name FROM platform.app_user u WHERE u.id = t.confirmed_by) AS "confirmedBy",
              COALESCE((SELECT json_agg(json_build_object('id', x.id, 'seq', x.seq, 'fromKl', x.from_kl, 'toKl', x.to_kl, 'ratePerKl', x.rate_per_kl) ORDER BY x.seq)
                          FROM property.water_tariff_tier x WHERE x.tariff_id = t.id), '[]'::json) AS tiers
         FROM property.water_tariff t
         JOIN property.water_scheme s ON s.id = t.scheme_id
         JOIN property.financial_year fy ON fy.id = t.financial_year_id
         LEFT JOIN property.gl_account ga ON ga.id = t.revenue_account_id
         ${where}
        ORDER BY fy.start_date DESC, s.name`, params);
    return rows;
  }

  async saveTariff(council: string, user: string | null, dto: any) {
    if (!dto?.schemeId || !dto?.financialYearId) throw new BadRequestException('A tariff belongs to one scheme and one financial year.');
    const tiers: WaterTierRow[] = Array.isArray(dto.tiers) ? dto.tiers : [];
    for (const t of tiers) {
      if (!(Number(t.ratePerKl) >= 0)) throw new BadRequestException('Every tier needs a rate. A tier with no rate would charge nothing for the water in it.');
      if (t.toKl != null && Number(t.toKl) <= Number(t.fromKl)) {
        throw new BadRequestException(`A tier cannot end at ${t.toKl} kL when it starts at ${t.fromKl} kL.`);
      }
    }
    if (tiers.filter((t) => t.toKl == null).length > 1) {
      throw new BadRequestException('Only the last tier can be open ended. Two open tiers would both claim every kilolitre above themselves.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      /* CHANGING A TARIFF UNCONFIRMS IT. The confirmation is a statement about
         particular figures, so editing the figures withdraws it rather than
         carrying somebody's approval forward onto numbers they never saw. */
      const r = await c.query<any>(
        `INSERT INTO property.water_tariff
           (scheme_id, financial_year_id, access_charge, allocation_kl, excess_rate, revenue_account_id, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (scheme_id, financial_year_id) DO UPDATE
            SET access_charge = EXCLUDED.access_charge, allocation_kl = EXCLUDED.allocation_kl,
                excess_rate = EXCLUDED.excess_rate, revenue_account_id = EXCLUDED.revenue_account_id,
                notes = EXCLUDED.notes, confirmed_at = NULL, confirmed_by = NULL
         RETURNING id`,
        [dto.schemeId, dto.financialYearId, round2(dto.accessCharge), round3(dto.allocationKl),
          round2(dto.excessRate), dto.revenueAccountId || null, dto.notes || null, user]);
      const id = r.rows[0].id;
      await c.query(`DELETE FROM property.water_tariff_tier WHERE tariff_id=$1`, [id]);
      let seq = 0;
      for (const t of tiers.slice().sort((a, b) => Number(a.fromKl) - Number(b.fromKl))) {
        seq++;
        await c.query(
          `INSERT INTO property.water_tariff_tier (tariff_id, seq, from_kl, to_kl, rate_per_kl) VALUES ($1,$2,$3,$4,$5)`,
          [id, seq, round3(t.fromKl), t.toKl == null ? null : round3(t.toKl), round2(t.ratePerKl)]);
      }
      return { id };
    });
  }

  /**
   * Confirm a year's tariff, which is requirement F504.
   *
   * It checks the three things the requirement names TOGETHER, and refuses with
   * all of them at once rather than one per attempt: the parameters, the GL
   * linkage and the charge codes. A council pressing this is saying "these are
   * the figures we resolved", so the refusal has to be about what is missing
   * rather than about the button.
   */
  async confirmTariff(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const [t] = (await c.query<any>(
        `SELECT t.*, s.is_bulk, s.name AS scheme_name, fy.code AS year_code,
                (SELECT count(*)::int FROM property.water_tariff_tier x WHERE x.tariff_id=t.id) AS tiers,
                (SELECT count(*)::int FROM property.gl_account g WHERE g.id = t.revenue_account_id) AS has_account
           FROM property.water_tariff t
           JOIN property.water_scheme s ON s.id=t.scheme_id
           JOIN property.financial_year fy ON fy.id=t.financial_year_id
          WHERE t.id=$1`, [id])).rows;
      if (!t) throw new NotFoundException('That tariff is not there.');
      const missing: string[] = [];
      if (!(num(t.access_charge) > 0) && !(num(t.excess_rate) > 0) && !num(t.tiers)) {
        missing.push('no charge at all: it has no access charge, no excess rate and no tiers, so it would bill every account nothing');
      }
      if (!t.has_account) missing.push('no revenue account, so the billing run would have nowhere to post the income');
      if (!t.is_bulk && !(num(t.allocation_kl) > 0) && !num(t.tiers)) {
        missing.push('no allocation and no tiers on a scheme that is not bulk supply, which means every kilolitre is charged at the excess rate: confirm that is intended, or set the allocation');
      }
      if (num(t.excess_rate) <= 0 && !num(t.tiers)) {
        missing.push('no excess rate and no tiers, so consumption over the allocation would be free');
      }
      if (missing.length) {
        throw new BadRequestException(
          `The ${t.scheme_name} tariff for ${t.year_code} cannot be confirmed yet. ${missing.join('; ')}.`);
      }
      await c.query(`UPDATE property.water_tariff SET confirmed_at=now(), confirmed_by=$2 WHERE id=$1`, [id, user]);
      return { id, confirmed: true };
    });
  }

  /* =========================================================================
   * 3. ACCOUNTS AND METERS
   * ===================================================================== */

  async listAccounts(council: string, opts: { q?: string; schemeId?: string; status?: string; overdueOnly?: boolean } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.schemeId) { params.push(opts.schemeId); where.push(`a.scheme_id = $${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`a.status = $${params.length}`); }
    if (opts.overdueOnly) where.push(`a.balance > 0.005`);
    if (opts.q) {
      params.push(`%${opts.q}%`);
      where.push(`(a.account_number ILIKE $${params.length} OR cu.full_name ILIKE $${params.length}
                   OR ra.assessment_number ILIKE $${params.length} OR p.formatted_address ILIKE $${params.length})`);
    }
    return this.tenant.query<any>(council,
      `SELECT a.id, a.account_number AS "accountNumber", a.status, a.balance, a.comms_preference AS "commsPreference",
              a.supply_kind AS "supplyKind", a.unit_label AS "unitLabel",
              s.code AS "schemeCode", s.name AS "schemeName", s.is_bulk AS "isBulk",
              ra.assessment_number AS "assessmentNumber", a.assessment_id AS "assessmentId",
              cu.full_name AS "payer", a.customer_id AS "customerId",
              p.formatted_address AS "address",
              (SELECT count(*)::int FROM property.water_meter m WHERE m.account_id=a.id AND m.status='active') AS "meters",
              (SELECT max(r.reading_date) FROM property.water_reading r
                 JOIN property.water_meter m2 ON m2.id = r.meter_id AND m2.account_id = a.id) AS "lastReadingDate"
         FROM property.water_account a
         JOIN property.water_scheme s ON s.id = a.scheme_id
         JOIN property.rate_assessment ra ON ra.id = a.assessment_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
         LEFT JOIN property.property p ON p.id = a.property_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY a.account_number
        LIMIT ${ACCOUNTS_CAP}`, params);
  }

  async accountsCount(council: string, opts: { schemeId?: string; status?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.schemeId) { params.push(opts.schemeId); where.push(`scheme_id = $${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`status = $${params.length}`); }
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS total, COALESCE(sum(balance), 0) AS "totalOwed",
              COALESCE(sum(CASE WHEN balance > 0.005 THEN 1 ELSE 0 END), 0)::int AS "withBalance"
         FROM property.water_account ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`, params);
    return { total: r.total, totalOwed: round2(r.totalOwed), withBalance: r.withBalance, cap: ACCOUNTS_CAP };
  }

  async getAccount(council: string, id: string) {
    const [a] = await this.tenant.query<any>(council,
      `SELECT a.id, a.account_number AS "accountNumber", a.status, a.balance, a.comms_preference AS "commsPreference",
              a.supply_kind AS "supplyKind", a.unit_label AS "unitLabel", a.connected_date AS "connectedDate",
              a.disconnected_date AS "disconnectedDate", a.notes,
              a.scheme_id AS "schemeId", s.code AS "schemeCode", s.name AS "schemeName", s.is_bulk AS "isBulk",
              a.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber",
              a.property_id AS "propertyId", p.formatted_address AS "address",
              a.customer_id AS "customerId", cu.full_name AS "payer", cu.email AS "payerEmail",
              cu.customer_number AS "payerNumber"
         FROM property.water_account a
         JOIN property.water_scheme s ON s.id = a.scheme_id
         JOIN property.rate_assessment ra ON ra.id = a.assessment_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
         LEFT JOIN property.property p ON p.id = a.property_id
        WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('That water account is not there.');
    const meters = await this.tenant.query<any>(council,
      `SELECT m.id, m.meter_number AS "meterNumber", m.kind, m.make, m.model, m.size_mm AS "sizeMm",
              m.digits, m.multiplier, m.installed_date AS "installedDate", m.removed_date AS "removedDate",
              m.removed_reading AS "removedReading", m.external_ref AS "externalRef", m.external_system AS "externalSystem",
              m.status, m.location_note AS "locationNote", m.replaces_meter_id AS "replacesMeterId",
              (SELECT r.reading FROM property.water_reading r WHERE r.meter_id=m.id AND r.status <> 'superseded'
                ORDER BY r.reading_date DESC LIMIT 1) AS "lastReading",
              (SELECT r.reading_date FROM property.water_reading r WHERE r.meter_id=m.id AND r.status <> 'superseded'
                ORDER BY r.reading_date DESC LIMIT 1) AS "lastReadingDate"
         FROM property.water_meter m WHERE m.account_id=$1 ORDER BY m.status, m.meter_number`, [id]);
    const bills = await this.tenant.query<any>(council,
      `SELECT b.id, b.bill_number AS "billNumber", b.bill_kind AS "billKind", b.period_from AS "periodFrom",
              b.period_to AS "periodTo", b.issued_date AS "issuedDate", b.due_date AS "dueDate",
              b.consumption_kl AS "consumptionKl", b.allocation_kl AS "allocationKl", b.excess_kl AS "excessKl",
              b.total, b.balance, b.status
         FROM property.water_bill b WHERE b.account_id=$1 ORDER BY b.period_to DESC, b.created_at DESC LIMIT 40`, [id]);
    const ledger = await this.tenant.query<any>(council,
      `SELECT t.id, t.txn_type AS "txnType", t.amount, t.method, t.reference, t.reason,
              t.effective_date AS "effectiveDate", t.bill_id AS "billId"
         FROM property.water_transaction t WHERE t.account_id=$1 ORDER BY t.effective_date DESC, t.created_at DESC LIMIT 60`, [id]);
    const consumption = await this.tenant.query<any>(council,
      `SELECT r.reading_date AS "readingDate", r.consumption_kl AS "consumptionKl", r.days, m.meter_number AS "meterNumber"
         FROM property.water_reading r JOIN property.water_meter m ON m.id = r.meter_id
        WHERE m.account_id=$1 AND r.consumption_kl IS NOT NULL AND r.status <> 'superseded'
        ORDER BY r.reading_date DESC LIMIT 24`, [id]);
    const alerts = await this.tenant.query<any>(council,
      `SELECT al.id, al.alert_kind AS "alertKind", al.consumption_kl AS "consumptionKl",
              al.threshold_kl AS "thresholdKl", al.sent_at AS "sentAt"
         FROM property.water_alert al WHERE al.account_id=$1 ORDER BY al.sent_at DESC LIMIT 20`, [id]);
    const recovery = await this.tenant.query<any>(council,
      `SELECT rc.id, rc.stage, rc.balance_at AS "balanceAt", rc.oldest_days AS "oldestDays", rc.held_reason AS "heldReason",
              rc.approval_state AS "approvalState", rc.approved_at AS "approvedAt", rc.approval_note AS "approvalNote",
              rc.action_date AS "actionDate",
              (SELECT u.display_name FROM platform.app_user u WHERE u.id = rc.approved_by) AS "approvedBy"
         FROM property.water_recovery rc WHERE rc.account_id=$1 ORDER BY rc.action_date DESC LIMIT 20`, [id]);
    return { ...a, meters, bills, ledger, consumption, alerts, recovery };
  }

  async saveAccount(council: string, user: string | null, dto: any) {
    if (!dto?.assessmentId) {
      throw new BadRequestException(
        'A water account needs the rate assessment it supplies. Water is billed to the ratepayer of a '
        + 'rateable property, and an account with no assessment behind it has nobody to bill.');
    }
    if (!dto?.schemeId) throw new BadRequestException('Choose the water scheme this account is supplied from.');
    const comms = ['email', 'post', 'both'].includes(dto?.commsPreference) ? dto.commsPreference : 'post';
    const supply = ['residential', 'commercial', 'industrial', 'rural', 'standpipe', 'bulk', 'council', 'other']
      .includes(dto?.supplyKind) ? dto.supplyKind : 'residential';
    return this.tenant.withUser(council, user, async (c) => {
      const [asmt] = (await c.query<any>(
        `SELECT id, property_id, ratepayer_customer_id FROM property.rate_assessment WHERE id=$1`, [dto.assessmentId])).rows;
      if (!asmt) throw new BadRequestException('That rate assessment is not there.');
      const status = ['active', 'inactive', 'disconnected', 'closed'].includes(dto?.status) ? dto.status : 'active';
      if (dto?.id) {
        await c.query(
          `UPDATE property.water_account
              SET scheme_id=$2, property_id=$3, supply_kind=$4, unit_label=$5, status=$6,
                  connected_date=$7, disconnected_date=$8, comms_preference=$9, notes=$10, updated_by=$11,
                  customer_id = COALESCE($12, customer_id)
            WHERE id=$1`,
          [dto.id, dto.schemeId, dto.propertyId || asmt.property_id || null, supply, dto.unitLabel || null, status,
            dto.connectedDate || null, dto.disconnectedDate || null, comms, dto.notes || null, user,
            asmt.ratepayer_customer_id]);
        return { id: dto.id };
      }
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('WATER_ACCOUNT_NUMBER') AS v`)).rows[0].v;
      const r = await c.query<any>(
        `INSERT INTO property.water_account
           (account_number, assessment_id, property_id, scheme_id, customer_id, supply_kind, unit_label,
            status, connected_date, comms_preference, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [number, dto.assessmentId, dto.propertyId || asmt.property_id || null, dto.schemeId,
          asmt.ratepayer_customer_id, supply, dto.unitLabel || null, status,
          dto.connectedDate || null, comms, dto.notes || null, user]);
      return { id: r.rows[0].id, accountNumber: number };
    });
  }

  async saveMeter(council: string, user: string | null, dto: any) {
    if (!dto?.accountId) throw new BadRequestException('A meter belongs to a water account.');
    const meterNumber = String(dto?.meterNumber || '').trim();
    if (!meterNumber) throw new BadRequestException('A meter needs its number, which is what a reader looks for in the ground.');
    const kind = dto?.kind === 'smart' ? 'smart' : 'manual';
    const status = ['active', 'removed', 'faulty', 'suspended'].includes(dto?.status) ? dto.status : 'active';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.water_meter
              SET meter_number=$2, kind=$3, make=$4, model=$5, size_mm=$6, digits=$7, multiplier=$8,
                  installed_date=$9, external_ref=$10, external_system=$11, location_note=$12, status=$13,
                  notes=$14, updated_by=$15
            WHERE id=$1`,
          [dto.id, meterNumber, kind, dto.make || null, dto.model || null, dto.sizeMm || null,
            Number(dto.digits || 6), Number(dto.multiplier || 1), dto.installedDate || null,
            dto.externalRef || null, dto.externalSystem || null, dto.locationNote || null, status,
            dto.notes || null, user]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.water_meter
           (meter_number, account_id, kind, make, model, size_mm, digits, multiplier, installed_date,
            external_ref, external_system, location_note, status, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [meterNumber, dto.accountId, kind, dto.make || null, dto.model || null, dto.sizeMm || null,
          Number(dto.digits || 6), Number(dto.multiplier || 1), dto.installedDate || null,
          dto.externalRef || null, dto.externalSystem || null, dto.locationNote || null, status,
          dto.notes || null, user]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * Replace a meter (F491).
   *
   * THE READINGS STAY WITH THE METER THAT PRODUCED THEM. A replacement is a new
   * row pointing back at the old one, the old one keeping its final reading and
   * its whole history. The alternative that councils sometimes do in a
   * spreadsheet is to carry the number forward onto the new meter, which makes
   * the next consumption figure the difference between two different devices.
   */
  async replaceMeter(council: string, user: string | null, oldMeterId: string, dto: any) {
    const newNumber = String(dto?.meterNumber || '').trim();
    if (!newNumber) throw new BadRequestException('The replacement meter needs its own number.');
    if (dto?.finalReading == null || !Number.isFinite(Number(dto.finalReading))) {
      throw new BadRequestException(
        'The final reading on the meter coming out is required. Without it the consumption up to the '
        + 'change is a guess, and the first bill after a replacement is the one a household questions.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [old] = (await c.query<any>(`SELECT * FROM property.water_meter WHERE id=$1`, [oldMeterId])).rows;
      if (!old) throw new NotFoundException('That meter is not there.');
      if (old.status === 'removed') throw new BadRequestException(`Meter ${old.meter_number} has already been removed.`);
      const on = dto.replacedOn || new Date().toISOString().slice(0, 10);
      /* The final reading is a READING, recorded as one, so the consumption up to
         the change is billed from the ledger like any other and the old meter's
         history ends with a figure rather than with a gap. */
      const final = await this.recordReading(c, council, user, {
        meterId: oldMeterId, readingDate: on, reading: Number(dto.finalReading), source: 'final',
        readerName: dto.readerName || null,
      });
      await c.query(
        `UPDATE property.water_meter SET status='removed', removed_date=$2, removed_reading=$3, updated_by=$4 WHERE id=$1`,
        [oldMeterId, on, Number(dto.finalReading), user]);
      const r = await c.query<any>(
        `INSERT INTO property.water_meter
           (meter_number, account_id, kind, make, model, size_mm, digits, multiplier, installed_date,
            external_ref, external_system, location_note, status, replaces_meter_id, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active',$13,$14,$15) RETURNING id`,
        [newNumber, old.account_id, dto.kind === 'smart' ? 'smart' : old.kind, dto.make || old.make,
          dto.model || old.model, dto.sizeMm || old.size_mm, Number(dto.digits || old.digits),
          Number(dto.multiplier || old.multiplier), on, dto.externalRef || null,
          dto.externalSystem || old.external_system, dto.locationNote || old.location_note, oldMeterId,
          dto.notes || null, user]);
      const newId = r.rows[0].id;
      /* And the new meter's opening reading, which is almost always zero and is
         asked for rather than assumed, because a refurbished meter is not. */
      if (dto.openingReading != null && Number.isFinite(Number(dto.openingReading))) {
        await this.recordReading(c, council, user, {
          meterId: newId, readingDate: on, reading: Number(dto.openingReading), source: 'manual',
          readerName: dto.readerName || null, isOpening: true,
        });
      }
      return { oldMeterId, newMeterId: newId, finalReadingId: final.id };
    });
  }

  /* =========================================================================
   * 4. READINGS
   * ===================================================================== */

  /**
   * Record one reading and work out what it means.
   *
   * The validation is requirement F494 and it produces a STATUS rather than an
   * error: a reading that cannot be made sense of is kept, as an exception, with
   * the reason on it, because the reading is evidence of a visit and throwing it
   * away loses that. The billing run is what refuses to proceed while exceptions
   * are open.
   */
  private async recordReading(
    c: PoolClient, council: string, user: string | null,
    dto: { meterId: string; readingDate: string; reading: number; source?: string; readerName?: string | null;
      isEstimate?: boolean; importBatch?: string | null; externalRef?: string | null; isOpening?: boolean },
  ): Promise<{ id: string; status: string; consumptionKl: number | null; exception?: string | null }> {
    const [m] = (await c.query<any>(
      `SELECT m.id, m.digits, m.multiplier, m.meter_number, m.account_id, m.installed_date
         FROM property.water_meter m WHERE m.id=$1`, [dto.meterId])).rows;
    if (!m) throw new BadRequestException('That meter is not there.');
    const [settings] = (await c.query<any>(`SELECT * FROM property.water_settings WHERE id=1`)).rows;
    const [prev] = (await c.query<any>(
      `SELECT id, reading, reading_date FROM property.water_reading
        WHERE meter_id=$1 AND status <> 'superseded' AND reading_date <= $2::date AND id IS NOT NULL
        ORDER BY reading_date DESC, created_at DESC LIMIT 1`, [dto.meterId, dto.readingDate])).rows;

    let consumption: number | null = null;
    let days: number | null = null;
    let status = 'validated';
    let exceptionCode: string | null = null;
    let exceptionNote: string | null = null;

    if (dto.isOpening || !prev) {
      // The first reading on a meter has nothing to measure from. It is not an
      // exception: it is the start of the chain.
      status = 'validated';
    } else {
      consumption = this.consumptionBetween(num(prev.reading), num(dto.reading), m);
      days = Math.max(0, Math.round(
        (new Date(dto.readingDate).getTime() - new Date(prev.reading_date).getTime()) / 86400000));
      if (consumption == null) {
        status = 'exception';
        exceptionCode = 'went_backwards';
        exceptionNote = `The reading ${dto.reading} is lower than the previous reading ${prev.reading} on `
          + `${String(prev.reading_date).slice(0, 10)}, and not by enough to be the dial rolling over. Either the `
          + 'reading is wrong, or the meter has been replaced and the replacement has not been recorded.';
      } else if (num(settings?.validate_max_kl) > 0 && consumption > num(settings.validate_max_kl)) {
        status = 'exception';
        exceptionCode = 'implausible';
        exceptionNote = `${consumption} kL since the last reading is over the ${num(settings.validate_max_kl)} kL `
          + 'limit set in Water Settings. It is held for an officer rather than billed: at this size a wrong '
          + 'digit and a burst main look the same, and only one of them should produce an invoice.';
      }
    }

    const r = await c.query<any>(
      `INSERT INTO property.water_reading
         (meter_id, reading_date, reading, source, reader_name, previous_reading_id, consumption_kl, days,
          status, exception_code, exception_note, is_estimate, import_batch, external_ref, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (meter_id, reading_date) WHERE status <> 'superseded' DO UPDATE
          SET reading = EXCLUDED.reading, source = EXCLUDED.source, reader_name = EXCLUDED.reader_name,
              previous_reading_id = EXCLUDED.previous_reading_id, consumption_kl = EXCLUDED.consumption_kl,
              days = EXCLUDED.days, status = EXCLUDED.status, exception_code = EXCLUDED.exception_code,
              exception_note = EXCLUDED.exception_note, is_estimate = EXCLUDED.is_estimate,
              import_batch = EXCLUDED.import_batch, external_ref = EXCLUDED.external_ref
       RETURNING id`,
      [dto.meterId, dto.readingDate, round3(dto.reading), dto.source || 'manual', dto.readerName || null,
        prev?.id || null, consumption, days, status, exceptionCode, exceptionNote,
        dto.isEstimate === true, dto.importBatch || null, dto.externalRef || null, user]);
    return { id: r.rows[0].id, status, consumptionKl: consumption, exception: exceptionNote };
  }

  async addReading(council: string, user: string | null, dto: any) {
    if (!dto?.meterId) throw new BadRequestException('Which meter was read?');
    if (dto?.reading == null || !Number.isFinite(Number(dto.reading))) throw new BadRequestException('What did the meter read?');
    const date = String(dto.readingDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const out = await this.tenant.withUser(council, user, async (c) =>
      this.recordReading(c, council, user, {
        meterId: dto.meterId, readingDate: date, reading: Number(dto.reading),
        source: dto.source === 'estimate' ? 'estimate' : 'manual',
        readerName: dto.readerName || null, isEstimate: dto.source === 'estimate' || dto.isEstimate === true,
      }));
    await this.raiseAlertsForReading(council, out.id);
    return out;
  }

  /**
   * The bulk import from a smart meter platform (F493, N122, N125).
   *
   * Matched on the platform's own meter identifier FIRST and the meter number
   * second (F492). An unmatched row is REPORTED rather than dropped: the whole
   * point of a two-way integration is that the two systems can be reconciled,
   * and a silent discard is how a council ends up billing from a reading set it
   * believes is complete and is not.
   */
  async importReadings(council: string, user: string | null, dto: { system?: string; rows?: any[] }) {
    const rows = Array.isArray(dto?.rows) ? dto.rows : [];
    if (!rows.length) throw new BadRequestException('There are no readings in that file.');
    if (rows.length > 20000) throw new BadRequestException('That is more than 20,000 readings in one import. Split the file by scheme or by round.');
    const system = String(dto?.system || 'smart').trim().slice(0, 40);
    return this.tenant.withUser(council, user, async (c) => {
      const batch = (await c.query<any>(`SELECT meta.next_sequence_value('WATER_READING_BATCH') AS v`)).rows[0].v;
      const unmatched: Array<{ line: number; ref: string; why: string }> = [];
      const exceptions: Array<{ line: number; meter: string; why: string }> = [];
      let accepted = 0;
      let line = 0;
      for (const row of rows) {
        line++;
        const ref = String(row?.externalRef ?? row?.external_ref ?? '').trim();
        const mnum = String(row?.meterNumber ?? row?.meter_number ?? '').trim();
        const when = String(row?.readingDate ?? row?.reading_date ?? '').slice(0, 10);
        const value = Number(row?.reading);
        if (!when || !/^\d{4}-\d{2}-\d{2}$/.test(when)) { unmatched.push({ line, ref: ref || mnum, why: 'no reading date' }); continue; }
        if (!Number.isFinite(value)) { unmatched.push({ line, ref: ref || mnum, why: 'no reading' }); continue; }
        const [m] = (await c.query<any>(
          `SELECT id, meter_number FROM property.water_meter
            WHERE ($1 <> '' AND lower(external_ref) = lower($1) AND lower(COALESCE(external_system,'')) = lower($2))
               OR ($1 = '' AND $3 <> '' AND lower(meter_number) = lower($3))
            ORDER BY (lower(COALESCE(external_ref,'')) = lower($1)) DESC LIMIT 1`, [ref, system, mnum])).rows;
        if (!m) {
          unmatched.push({
            line, ref: ref || mnum,
            why: ref ? `no meter in iConciergeCRM carries the ${system} reference "${ref}"` : `no meter numbered "${mnum}"`,
          });
          continue;
        }
        const out = await this.recordReading(c, council, user, {
          meterId: m.id, readingDate: when, reading: value, source: 'smart',
          importBatch: batch, externalRef: ref || null,
        });
        accepted++;
        if (out.status === 'exception') exceptions.push({ line, meter: m.meter_number, why: out.exception || 'held for review' });
      }
      return {
        batch, seen: rows.length, accepted, unmatched: unmatched.slice(0, 200), unmatchedCount: unmatched.length,
        exceptions: exceptions.slice(0, 200), exceptionCount: exceptions.length,
      };
    });
  }

  listReadings(council: string, opts: { meterId?: string; accountId?: string; status?: string; batch?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.meterId) { params.push(opts.meterId); where.push(`r.meter_id = $${params.length}`); }
    if (opts.accountId) { params.push(opts.accountId); where.push(`m.account_id = $${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`r.status = $${params.length}`); }
    if (opts.batch) { params.push(opts.batch); where.push(`r.import_batch = $${params.length}`); }
    return this.tenant.query<any>(council,
      `SELECT r.id, r.reading_date AS "readingDate", r.reading, r.consumption_kl AS "consumptionKl", r.days,
              r.source, r.status, r.exception_code AS "exceptionCode", r.exception_note AS "exceptionNote",
              r.is_estimate AS "isEstimate", r.import_batch AS "importBatch", r.reader_name AS "readerName",
              m.meter_number AS "meterNumber", m.id AS "meterId", a.account_number AS "accountNumber", a.id AS "accountId"
         FROM property.water_reading r
         JOIN property.water_meter m ON m.id = r.meter_id
         JOIN property.water_account a ON a.id = m.account_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY r.reading_date DESC, r.created_at DESC
        LIMIT 500`, params);
  }

  /**
   * Resolve an exception: accept the reading as it stands, correct it, or mark
   * the meter as the problem.
   *
   * Accepting it computes the consumption anyway and says so on the row, because
   * an officer who has looked at a burst main and decided the 1,400 kL is real
   * must be able to bill it, and the record has to show that somebody decided.
   */
  async resolveReading(council: string, user: string | null, id: string, dto: any) {
    const action = String(dto?.action || '').trim();
    if (!['accept', 'correct', 'estimate', 'discard'].includes(action)) {
      throw new BadRequestException('An exception is accepted, corrected, estimated or discarded.');
    }
    if (!String(dto?.note || '').trim()) {
      throw new BadRequestException('A reason is required. An exception resolved with nothing beside it is the one an auditor asks about.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [r] = (await c.query<any>(
        `SELECT r.*, m.digits, m.multiplier FROM property.water_reading r
           JOIN property.water_meter m ON m.id = r.meter_id WHERE r.id=$1`, [id])).rows;
      if (!r) throw new NotFoundException('That reading is not there.');
      if (action === 'discard') {
        await c.query(
          `UPDATE property.water_reading SET status='superseded', exception_note = $2 WHERE id=$1`,
          [id, `Discarded: ${String(dto.note).trim()}`]);
        return { id, status: 'superseded' };
      }
      if (action === 'correct') {
        if (dto?.reading == null || !Number.isFinite(Number(dto.reading))) {
          throw new BadRequestException('A correction needs the corrected reading.');
        }
        const [prev] = (await c.query<any>(
          `SELECT reading FROM property.water_reading WHERE id=$1`, [r.previous_reading_id])).rows;
        const cons = prev ? this.consumptionBetween(num(prev.reading), Number(dto.reading), r) : null;
        await c.query(
          `UPDATE property.water_reading
              SET reading=$2, consumption_kl=$3, status = CASE WHEN $3 IS NULL THEN 'exception' ELSE 'validated' END,
                  exception_code = CASE WHEN $3 IS NULL THEN 'went_backwards' ELSE NULL END,
                  exception_note=$4
            WHERE id=$1`,
          [id, round3(dto.reading), cons, `Corrected: ${String(dto.note).trim()}`]);
        return { id, status: cons == null ? 'exception' : 'validated', consumptionKl: cons };
      }
      // accept, or accept an estimate
      const [prev] = (await c.query<any>(
        `SELECT reading FROM property.water_reading WHERE id=$1`, [r.previous_reading_id])).rows;
      const cons = action === 'estimate' && dto?.consumptionKl != null
        ? round3(dto.consumptionKl)
        : (prev ? this.consumptionBetween(num(prev.reading), num(r.reading), r) : null);
      await c.query(
        `UPDATE property.water_reading
            SET status='validated', consumption_kl=$2, is_estimate = $3,
                exception_code=NULL, exception_note=$4
          WHERE id=$1`,
        [id, cons == null ? num(r.consumption_kl) : cons, action === 'estimate',
          `${action === 'estimate' ? 'Estimated' : 'Accepted'} by an officer: ${String(dto.note).trim()}`]);
      return { id, status: 'validated', consumptionKl: cons };
    });
  }

  /* =========================================================================
   * 5. THE BILLING RUN
   * ===================================================================== */

  /**
   * Bill a period.
   *
   * `preview` does everything except write, which is how a council checks a run
   * before it issues two thousand invoices. The same code path produces both, so
   * a preview that looks right and a run that does something else is not a thing
   * that can happen here.
   */
  async billPeriod(council: string, user: string | null, dto: any, preview = false) {
    const schemeId = dto?.schemeId || null;
    const kind = ['cycle', 'annual', 'bulk', 'adhoc'].includes(dto?.runKind) ? dto.runKind : 'cycle';
    const from = String(dto?.periodFrom || '').slice(0, 10);
    const to = String(dto?.periodTo || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      throw new BadRequestException('A billing run needs the period it covers, from and to.');
    }
    if (to < from) throw new BadRequestException('The period ends before it starts.');
    const dueDate = String(dto?.dueDate || '').slice(0, 10) || null;

    return this.tenant.withUser(council, user, async (c) => {
      const [year] = (await c.query<any>(
        `SELECT id, code, start_date, end_date FROM property.financial_year
          WHERE $1::date BETWEEN start_date AND end_date
          ORDER BY is_current DESC LIMIT 1`, [to])).rows;
      if (!year) {
        throw new BadRequestException(
          `No financial year covers ${to}. Set the rating calendar up first: a water bill has to belong to a year `
          + 'for the allocation and the reporting to mean anything.');
      }

      const schemes = (await c.query<any>(
        `SELECT s.id, s.code, s.name, s.is_bulk, s.fund,
                t.id AS tariff_id, t.access_charge, t.allocation_kl, t.excess_rate, t.confirmed_at,
                t.revenue_account_id
           FROM property.water_scheme s
           LEFT JOIN property.water_tariff t ON t.scheme_id = s.id AND t.financial_year_id = $1
          WHERE s.is_active AND ($2::uuid IS NULL OR s.id = $2)`, [year.id, schemeId])).rows;
      if (!schemes.length) throw new BadRequestException('There is no active water scheme to bill.');

      /* ---- THE TWO REFUSALS, BEFORE ANYTHING IS WRITTEN ------------------ */
      const unconfirmed = schemes.filter((s) => !s.tariff_id || !s.confirmed_at);
      if (unconfirmed.length) {
        throw new BadRequestException(
          `The ${year.code} tariff has not been confirmed for ${unconfirmed.map((s) => s.name).join(', ')}. `
          + 'Confirm the charges, the allocation and the revenue account under Water → Tariffs first. '
          + 'A run against an unconfirmed tariff is how a whole scheme gets billed at last year\'s rate.');
      }
      const [{ n: openExceptions }] = (await c.query<any>(
        `SELECT count(*)::int AS n FROM property.water_reading r
           JOIN property.water_meter m ON m.id = r.meter_id
           JOIN property.water_account a ON a.id = m.account_id
          WHERE r.status = 'exception' AND r.reading_date BETWEEN $1::date AND $2::date
            AND ($3::uuid IS NULL OR a.scheme_id = $3)`, [from, to, schemeId])).rows;
      if (openExceptions > 0 && dto?.ignoreExceptions !== true) {
        throw new BadRequestException(
          `${openExceptions} reading${openExceptions === 1 ? '' : 's'} in this period ${openExceptions === 1 ? 'is' : 'are'} `
          + 'held as an exception and would not be billed. Resolve them under Water → Readings, or run this '
          + 'deliberately with exceptions left out and the run will record how many it skipped.');
      }

      const bySchemeTiers = new Map<string, WaterTierRow[]>();
      for (const s of schemes) {
        const tiers = (await c.query<any>(
          `SELECT seq, from_kl AS "fromKl", to_kl AS "toKl", rate_per_kl AS "ratePerKl"
             FROM property.water_tariff_tier WHERE tariff_id=$1 ORDER BY seq`, [s.tariff_id])).rows;
        bySchemeTiers.set(s.id, tiers);
      }

      let runId: string | null = null;
      if (!preview) {
        const r = await c.query<any>(
          `INSERT INTO property.water_bill_run
             (scheme_id, financial_year_id, run_kind, period_code, period_from, period_to, due_date, state, requested_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'draft',$8) RETURNING id`,
          [schemeId, year.id, kind, dto?.periodCode || null, from, to, dueDate, user]);
        runId = r.rows[0].id;
      }

      const accounts = (await c.query<any>(
        `SELECT a.id, a.account_number, a.scheme_id, a.customer_id, a.status
           FROM property.water_account a
          WHERE a.status = 'active' AND ($1::uuid IS NULL OR a.scheme_id = $1)
          ORDER BY a.account_number`, [schemeId])).rows;

      const skipped: Array<{ accountNumber: string; why: string }> = [];
      const made: any[] = [];
      let totals = { access: 0, consumption: 0, billed: 0, kl: 0 };

      for (const a of accounts) {
        const s = schemes.find((x) => x.id === a.scheme_id);
        if (!s) { skipped.push({ accountNumber: a.account_number, why: 'its scheme is not active' }); continue; }

        /* Already billed for this period? The unique index is the guarantee; this
           is so the run can SAY so rather than failing on a constraint. */
        const [dup] = (await c.query<any>(
          `SELECT bill_number FROM property.water_bill
            WHERE account_id=$1 AND period_from=$2::date AND period_to=$3::date AND bill_kind=$4 AND status <> 'cancelled'`,
          [a.id, from, to, kind === 'annual' ? 'annual' : kind === 'bulk' ? 'bulk' : 'cycle'])).rows;
        if (dup) { skipped.push({ accountNumber: a.account_number, why: `already billed for this period on ${dup.bill_number}` }); continue; }

        /* The readings that bound the period, per meter, and the consumption
           between them. An account with no closing reading in the period is not
           billed and is reported: a water bill with no reading behind it is an
           estimate nobody asked for. */
        const meters = (await c.query<any>(
          `SELECT id, meter_number, digits, multiplier FROM property.water_meter
            WHERE account_id=$1 AND status IN ('active','removed')`, [a.id])).rows;
        let consumption = 0;
        let openingReading: any = null, closingReading: any = null;
        let anyClosing = false;
        let estimated = false;
        for (const m of meters) {
          const [closing] = (await c.query<any>(
            `SELECT id, reading, reading_date, consumption_kl, is_estimate FROM property.water_reading
              WHERE meter_id=$1 AND status IN ('validated','billed') AND reading_date BETWEEN $2::date AND $3::date
              ORDER BY reading_date DESC LIMIT 1`, [m.id, from, to])).rows;
          if (!closing) continue;
          anyClosing = true;
          if (closing.is_estimate) estimated = true;
          const [opening] = (await c.query<any>(
            `SELECT id, reading, reading_date FROM property.water_reading
              WHERE meter_id=$1 AND status <> 'superseded' AND reading_date < $2::date
              ORDER BY reading_date DESC LIMIT 1`, [m.id, closing.reading_date])).rows;
          const used = opening
            ? this.consumptionBetween(num(opening.reading), num(closing.reading), m)
            : num(closing.consumption_kl);
          consumption = round3(consumption + Math.max(0, num(used)));
          if (!closingReading) { closingReading = closing; openingReading = opening || null; }
        }
        if (!anyClosing) { skipped.push({ accountNumber: a.account_number, why: 'no validated reading in the period' }); continue; }

        /* THE ALLOCATION IS PRO-RATED BY THE PERIOD'S OWN DAYS, and the same
           call serves every run kind. An annual reconciliation covers the whole
           year and therefore gets the whole allocation out of the same
           arithmetic; a quarter gets a quarter of it. A branch per kind would be
           two code paths that have to agree about one number. */
        const allocation = this.allocationFor(
          num(s.allocation_kl), { from, to }, { start: year.start_date, end: year.end_date }, s.is_bulk);
        const excess = Math.max(0, round3(consumption - allocation));
        const charged = this.chargeExcess(excess, num(s.excess_rate), bySchemeTiers.get(s.id) || []);
        const access = round2(num(s.access_charge));
        const total = round2(access + charged.amount);

        const lines: Array<{ kind: string; description: string; quantity: number | null; unit: string | null; rate: number | null; amount: number }> = [];
        if (access > 0) {
          lines.push({ kind: 'access', description: `Water access charge, ${s.name}`, quantity: null, unit: null, rate: null, amount: access });
        }
        if (allocation > 0) {
          lines.push({
            kind: 'allocation',
            description: `Allocation included in the access charge for this period: ${allocation} kL`,
            quantity: allocation, unit: 'kL', rate: 0, amount: 0,
          });
        }
        for (const l of charged.lines) {
          lines.push({ kind: l.kind, description: l.description, quantity: l.quantity, unit: 'kL', rate: l.rate, amount: l.amount });
        }

        totals = {
          access: round2(totals.access + access),
          consumption: round2(totals.consumption + charged.amount),
          billed: round2(totals.billed + total),
          kl: round3(totals.kl + consumption),
        };

        if (preview) {
          made.push({
            accountId: a.id, accountNumber: a.account_number, consumptionKl: consumption,
            allocationKl: allocation, excessKl: excess, accessAmount: access,
            consumptionAmount: charged.amount, total, estimated, lines,
          });
          continue;
        }

        const billNumber = (await c.query<any>(`SELECT meta.next_sequence_value('WATER_BILL_NUMBER') AS v`)).rows[0].v;
        const due = dueDate || new Date(new Date(to).getTime() + 30 * 86400000).toISOString().slice(0, 10);
        const b = await c.query<any>(
          `INSERT INTO property.water_bill
             (bill_number, account_id, run_id, financial_year_id, bill_kind, period_from, period_to, issued_date,
              due_date, opening_reading, closing_reading, opening_reading_id, closing_reading_id,
              consumption_kl, allocation_kl, excess_kl, access_amount, consumption_amount, total, balance,
              status, calc_detail, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,current_date,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18,'issued',$19,$20)
           RETURNING id, bill_number`,
          [billNumber, a.id, runId, year.id, kind === 'annual' ? 'annual' : kind === 'bulk' ? 'bulk' : 'cycle',
            from, to, due, openingReading ? num(openingReading.reading) : null,
            closingReading ? num(closingReading.reading) : null, openingReading?.id || null,
            closingReading?.id || null, consumption, allocation, excess, access, charged.amount, total,
            JSON.stringify({
              scheme: s.code, tariffId: s.tariff_id, yearCode: year.code,
              allocationYearKl: num(s.allocation_kl), isBulk: s.is_bulk === true,
              excessRate: num(s.excess_rate), tiers: bySchemeTiers.get(s.id) || [], estimated,
            }), user]);
        const billId = b.rows[0].id;
        let seq = 0;
        for (const l of lines) {
          seq++;
          await c.query(
            `INSERT INTO property.water_bill_line (bill_id, seq, line_kind, description, quantity, unit, rate, amount)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [billId, seq, l.kind, l.description, l.quantity, l.unit, l.rate, l.amount]);
        }
        await c.query(
          `INSERT INTO property.water_transaction (account_id, bill_id, txn_type, amount, reference, reason, effective_date, created_by)
           VALUES ($1,$2,'bill',$3,$4,$5,current_date,$6)`,
          [a.id, billId, total, b.rows[0].bill_number, `Water bill for ${from} to ${to}`, user]);
        /* THE READINGS ARE MARKED BILLED, so the next run cannot bill the same
           water twice even if somebody re-enters the period by hand. */
        if (closingReading?.id) {
          await c.query(`UPDATE property.water_reading SET status='billed' WHERE id=$1 AND status='validated'`, [closingReading.id]);
        }
        await this.recalcBalance(c, a.id);
        made.push({ accountId: a.id, accountNumber: a.account_number, billId, billNumber, total, consumptionKl: consumption });
      }

      if (preview) {
        return {
          preview: true, yearCode: year.code, periodFrom: from, periodTo: to, runKind: kind,
          accounts: made.length, skipped, totals, bills: made.slice(0, 200),
        };
      }

      await c.query(
        `UPDATE property.water_bill_run
            SET state='posted', accounts_billed=$2, accounts_skipped=$3, consumption_kl=$4,
                total_access=$5, total_consumption=$6, total_billed=$7, skipped=$8, finished_at=now()
          WHERE id=$1`,
        [runId, made.length, skipped.length, totals.kl, totals.access, totals.consumption, totals.billed,
          JSON.stringify(skipped.slice(0, 500))]);
      return {
        runId, yearCode: year.code, periodFrom: from, periodTo: to, runKind: kind,
        accounts: made.length, skipped, totals, bills: made.slice(0, 200),
      };
    });
  }

  /**
   * Post a run to the general ledger.
   *
   * ONE SUMMARISED JOURNAL PER RUN, to the scheme's own fund, on the same
   * posting-rule mechanism the rates module uses. A journal line per bill would
   * be two thousand lines nobody reads and a general ledger nobody can close.
   */
  async postRunToGl(council: string, user: string | null, runId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const [run] = (await c.query<any>(
        `SELECT r.*, fy.code AS year_code, fy.id AS year_id,
                COALESCE(s.fund, 'water') AS fund, s.name AS scheme_name
           FROM property.water_bill_run r
           JOIN property.financial_year fy ON fy.id = r.financial_year_id
           LEFT JOIN property.water_scheme s ON s.id = r.scheme_id
          WHERE r.id=$1`, [runId])).rows;
      if (!run) throw new NotFoundException('That billing run is not there.');
      if (run.state !== 'posted') throw new BadRequestException('Only a posted run can go to the ledger.');
      if (run.gl_journal_id) throw new BadRequestException('That run has already been posted to the ledger.');
      if (num(run.total_billed) <= 0) throw new BadRequestException('That run billed nothing, so there is nothing to post.');

      const [rule] = (await c.query<any>(
        `SELECT debit_account_id, credit_account_id FROM property.gl_posting_rule
          WHERE event_code='water_billing' AND is_active`)).rows;
      if (!rule?.debit_account_id || !rule?.credit_account_id) {
        throw new BadRequestException(
          'The water_billing posting rule has no accounts against it. Set the debtors and the income account '
          + 'under Finance → Posting Rules first.');
      }
      /* The tariff's own revenue account wins where the council set one: a
         scheme with its own income line is the usual arrangement, and the rule is
         the fallback rather than the other way round. */
      let creditAccount = rule.credit_account_id;
      if (run.scheme_id) {
        const [t] = (await c.query<any>(
          `SELECT revenue_account_id FROM property.water_tariff
            WHERE scheme_id=$1 AND financial_year_id=$2`, [run.scheme_id, run.financial_year_id])).rows;
        if (t?.revenue_account_id) creditAccount = t.revenue_account_id;
      }
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('GL_JOURNAL_NUMBER') AS v`)).rows[0].v;
      const total = round2(run.total_billed);
      const j = await c.query<any>(
        `INSERT INTO property.gl_journal
           (journal_number, financial_year_id, period_code, source, narration, total_debit, total_credit, posted_by, fund)
         VALUES ($1,$2,$3,'water',$4,$5,$5,$6,$7) RETURNING id`,
        [number, run.financial_year_id, run.year_code,
          `Water billing ${String(run.period_from).slice(0, 10)} to ${String(run.period_to).slice(0, 10)}`
          + `${run.scheme_name ? ` — ${run.scheme_name}` : ''}`,
          total, user, run.fund]);
      const jid = j.rows[0].id;
      await c.query(
        `INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration) VALUES ($1,$2,$3,0,$4)`,
        [jid, rule.debit_account_id, total, 'Water debtors']);
      await c.query(
        `INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration) VALUES ($1,$2,0,$3,$4)`,
        [jid, creditAccount, total, 'Water income']);
      await c.query(`UPDATE property.water_bill_run SET gl_journal_id=$2 WHERE id=$1`, [runId, jid]);
      return { runId, journalId: jid, journalNumber: number, amount: total, fund: run.fund };
    });
  }

  listRuns(council: string) {
    return this.tenant.query<any>(council,
      `SELECT r.id, r.run_kind AS "runKind", r.period_code AS "periodCode", r.period_from AS "periodFrom",
              r.period_to AS "periodTo", r.due_date AS "dueDate", r.state, r.accounts_billed AS "accountsBilled",
              r.accounts_skipped AS "accountsSkipped", r.consumption_kl AS "consumptionKl",
              r.total_access AS "totalAccess", r.total_consumption AS "totalConsumption",
              r.total_billed AS "totalBilled", r.gl_journal_id AS "glJournalId", r.created_at AS "createdAt",
              r.finished_at AS "finishedAt", s.name AS "schemeName", fy.code AS "yearCode",
              (SELECT j.journal_number FROM property.gl_journal j WHERE j.id = r.gl_journal_id) AS "journalNumber"
         FROM property.water_bill_run r
         LEFT JOIN property.water_scheme s ON s.id = r.scheme_id
         JOIN property.financial_year fy ON fy.id = r.financial_year_id
        ORDER BY r.created_at DESC LIMIT 100`);
  }

  async getRun(council: string, id: string) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT r.*, s.name AS "schemeName", fy.code AS "yearCode"
         FROM property.water_bill_run r
         LEFT JOIN property.water_scheme s ON s.id = r.scheme_id
         JOIN property.financial_year fy ON fy.id = r.financial_year_id
        WHERE r.id=$1`, [id]);
    if (!r) throw new NotFoundException('That billing run is not there.');
    const bills = await this.tenant.query<any>(council,
      `SELECT b.id, b.bill_number AS "billNumber", a.account_number AS "accountNumber",
              b.consumption_kl AS "consumptionKl", b.excess_kl AS "excessKl", b.total, b.balance, b.status
         FROM property.water_bill b JOIN property.water_account a ON a.id = b.account_id
        WHERE b.run_id=$1 ORDER BY a.account_number LIMIT 500`, [id]);
    return {
      id: r.id, runKind: r.run_kind, state: r.state, periodFrom: r.period_from, periodTo: r.period_to,
      dueDate: r.due_date, schemeName: r.schemeName, yearCode: r.yearCode,
      accountsBilled: r.accounts_billed, accountsSkipped: r.accounts_skipped,
      consumptionKl: num(r.consumption_kl), totalAccess: num(r.total_access),
      totalConsumption: num(r.total_consumption), totalBilled: num(r.total_billed),
      glJournalId: r.gl_journal_id, skipped: r.skipped, bills,
    };
  }

  /* =========================================================================
   * 6. BILLS, PAYMENTS AND THE PRINTED NOTICE
   * ===================================================================== */

  listBills(council: string, opts: { accountId?: string; status?: string; overdueOnly?: boolean } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.accountId) { params.push(opts.accountId); where.push(`b.account_id = $${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`b.status = $${params.length}`); }
    if (opts.overdueOnly) where.push(`b.balance > 0.005 AND b.due_date < current_date AND b.status <> 'cancelled'`);
    return this.tenant.query<any>(council,
      `SELECT b.id, b.bill_number AS "billNumber", b.bill_kind AS "billKind", a.account_number AS "accountNumber",
              a.id AS "accountId", cu.full_name AS "payer", b.period_from AS "periodFrom", b.period_to AS "periodTo",
              b.issued_date AS "issuedDate", b.due_date AS "dueDate", b.consumption_kl AS "consumptionKl",
              b.excess_kl AS "excessKl", b.total, b.balance, b.status,
              (b.balance > 0.005 AND b.due_date < current_date AND b.status <> 'cancelled') AS "isOverdue"
         FROM property.water_bill b
         JOIN property.water_account a ON a.id = b.account_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY b.issued_date DESC, b.bill_number DESC LIMIT ${BILLS_CAP}`, params);
  }

  async getBill(council: string, id: string) {
    const [b] = await this.tenant.query<any>(council,
      `SELECT b.*, a.account_number AS "accountNumber", a.id AS "accountId", a.comms_preference AS "commsPreference",
              cu.full_name AS "payer", cu.email AS "payerEmail", s.name AS "schemeName", s.is_bulk AS "isBulk",
              p.formatted_address AS "address", ra.assessment_number AS "assessmentNumber"
         FROM property.water_bill b
         JOIN property.water_account a ON a.id = b.account_id
         JOIN property.water_scheme s ON s.id = a.scheme_id
         JOIN property.rate_assessment ra ON ra.id = a.assessment_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
         LEFT JOIN property.property p ON p.id = a.property_id
        WHERE b.id=$1`, [id]);
    if (!b) throw new NotFoundException('That water bill is not there.');
    const lines = await this.tenant.query<any>(council,
      `SELECT seq, line_kind AS "lineKind", description, quantity, unit, rate, amount
         FROM property.water_bill_line WHERE bill_id=$1 ORDER BY seq`, [id]);
    return {
      id: b.id, billNumber: b.bill_number, billKind: b.bill_kind, accountId: b.accountId,
      accountNumber: b.accountNumber, payer: b.payer, payerEmail: b.payerEmail, address: b.address,
      assessmentNumber: b.assessmentNumber, schemeName: b.schemeName, commsPreference: b.commsPreference,
      periodFrom: b.period_from, periodTo: b.period_to, issuedDate: b.issued_date, dueDate: b.due_date,
      openingReading: b.opening_reading, closingReading: b.closing_reading,
      consumptionKl: num(b.consumption_kl), allocationKl: num(b.allocation_kl), excessKl: num(b.excess_kl),
      accessAmount: num(b.access_amount), consumptionAmount: num(b.consumption_amount),
      adjustmentAmount: num(b.adjustment_amount), total: num(b.total), balance: num(b.balance),
      status: b.status, calcDetail: b.calc_detail, lines,
    };
  }

  async cancelBill(council: string, user: string | null, id: string, dto: any) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('A cancelled bill needs a reason. One with nothing beside it is the one an auditor asks about.');
    return this.tenant.withUser(council, user, async (c) => {
      const [b] = (await c.query<any>(`SELECT id, account_id, total, balance, status FROM property.water_bill WHERE id=$1`, [id])).rows;
      if (!b) throw new NotFoundException('That water bill is not there.');
      if (b.status === 'cancelled') throw new BadRequestException('That bill is already cancelled.');
      if (round2(b.balance) < round2(b.total)) {
        throw new BadRequestException(
          'Money has been taken against this bill, so cancelling it would erase a receipt. Raise an '
          + 'adjustment against the account instead, which leaves both the bill and the payment on the record.');
      }
      await c.query(`UPDATE property.water_bill SET status='cancelled', notes = COALESCE(notes || ' | ', '') || $2 WHERE id=$1`,
        [id, `Cancelled: ${reason}`]);
      await c.query(
        `INSERT INTO property.water_transaction (account_id, bill_id, txn_type, amount, reason, effective_date, created_by)
         VALUES ($1,$2,'adjustment',$3,$4,current_date,$5)`,
        [b.account_id, id, -round2(b.total), `Bill cancelled: ${reason}`, user]);
      await this.recalcBalance(c, b.account_id);
      return { id, cancelled: true };
    });
  }

  /** A payment, a write-off or an adjustment on the account ledger. */
  async postTransaction(council: string, user: string | null, dto: any) {
    const type = String(dto?.txnType || '').trim();
    if (!['payment', 'writeoff', 'adjustment', 'refund', 'interest'].includes(type)) {
      throw new BadRequestException('A water transaction is a payment, a write-off, an adjustment, a refund or interest.');
    }
    if (!dto?.accountId) throw new BadRequestException('Which account?');
    const amount = round2(dto?.amount);
    if (!(Math.abs(amount) > 0)) throw new BadRequestException('An amount is required.');
    if ((type === 'adjustment' || type === 'writeoff') && !String(dto?.reason || '').trim()) {
      throw new BadRequestException('An adjustment or a write-off needs a reason.');
    }
    // Payments and write-offs reduce the balance; a charge increases it.
    const signed = type === 'payment' || type === 'writeoff'
      ? -Math.abs(amount)
      : type === 'refund' ? Math.abs(amount)
        : type === 'adjustment' ? (dto?.increase === true ? Math.abs(amount) : -Math.abs(amount))
          : Math.abs(amount);
    return this.tenant.withUser(council, user, async (c) => {
      const [a] = (await c.query<any>(`SELECT id, account_number FROM property.water_account WHERE id=$1`, [dto.accountId])).rows;
      if (!a) throw new NotFoundException('That water account is not there.');
      const r = await c.query<any>(
        `INSERT INTO property.water_transaction
           (account_id, bill_id, txn_type, amount, method, reference, reason, effective_date, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::date, current_date),$9) RETURNING id`,
        [dto.accountId, dto.billId || null, type, signed, dto.method || null, dto.reference || null,
          dto.reason || null, dto.effectiveDate || null, user]);
      const balance = await this.recalcBalance(c, dto.accountId);
      return { id: r.rows[0].id, accountNumber: a.account_number, balance };
    });
  }

  /**
   * The bill, as a printed page.
   *
   * HTML, which the PDF interceptor turns into a real PDF on `?format=pdf` like
   * every other document in this product. The consumption graph is drawn as a
   * table of figures rather than a chart: a chart in a printed bill that a PDF
   * reader may not render is worse than the numbers, and the numbers are what a
   * household checks against last year.
   */
  async billPrintHtml(council: string, id: string): Promise<string> {
    const b = await this.getBill(council, id);
    const T = printTheme(await this.brand.tokens(council));
    const [{ name: councilName } = { name: 'Council' }] = await this.tenant.query<any>(council,
      `SELECT name FROM platform.council LIMIT 1`);
    const [cfg] = await this.tenant.query<any>(council,
      `SELECT settings #> '{rates,notice}' AS v FROM platform.council WHERE code=$1`, [council]);
    const notice = cfg?.v || {};
    const history = await this.tenant.query<any>(council,
      `SELECT b2.period_from AS "from", b2.period_to AS "to", b2.consumption_kl AS kl, b2.total
         FROM property.water_bill b2 WHERE b2.account_id=$1 AND b2.status <> 'cancelled'
        ORDER BY b2.period_to DESC LIMIT 5`, [b.accountId]);
    const money = (n: any) => '$' + Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const day = (d: any) => (d ? new Date(d).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
    const perDay = b.consumptionKl > 0 && b.periodFrom && b.periodTo
      ? round3(b.consumptionKl / Math.max(1, Math.round((new Date(b.periodTo).getTime() - new Date(b.periodFrom).getTime()) / 86400000) + 1))
      : 0;

    return `<!doctype html><html><head><meta charset="utf-8"><title>Water Bill ${escPrint(b.billNumber)}</title><style>
  body{font-family:"Segoe UI",system-ui,Arial,sans-serif;color:#222;max-width:820px;margin:20px auto;padding:0 22px;line-height:1.45;font-size:13px}
  h1{font-size:20px;margin:0 0 2px;color:${T.brand}}
  .supplier{font-size:12px;line-height:1.45;color:#333}
  .banner{border:1px solid ${T.edge};background:${T.chip};text-align:center;font-weight:700;padding:7px;margin:12px 0}
  table{width:100%;border-collapse:collapse;margin-top:12px}
  th{text-align:left;color:#666;font-size:11px;text-transform:uppercase;border-bottom:2px solid ${T.edge};padding:6px 8px}
  td{padding:6px 8px;border-bottom:1px solid #eee}
  .r{text-align:right}
  .tot{font-weight:800;font-size:16px}
  .box{border:1px solid #bbb;padding:8px 12px;margin-top:10px;font-size:12.5px}
  .grid{display:flex;gap:18px;flex-wrap:wrap;margin-top:10px}
  .grid div{flex:1 1 150px}
  .lbl{font-size:10.5px;text-transform:uppercase;color:#666}
  @media print{body{margin:0}.noprint{display:none}}
</style></head><body>
${printButton(T)}
<div class="supplier"><b>${escPrint(councilName)}</b>${notice.abn ? `<br>ABN ${escPrint(String(notice.abn))}` : ''}${
  Array.isArray(notice.correspondence) && notice.correspondence.length ? `<br>${notice.correspondence.map((l: string) => escPrint(l)).join('<br>')}` : ''
}${notice.phone ? `<br>Telephone: ${escPrint(String(notice.phone))}` : ''}</div>
<div class="banner">WATER ${b.billKind === 'annual' ? 'ANNUAL ACCOUNT' : 'ACCOUNT'} FOR ${escPrint(day(b.periodFrom))} TO ${escPrint(day(b.periodTo))}</div>
<h1>Water Bill ${escPrint(b.billNumber)}</h1>
<div class="grid">
  <div><div class="lbl">Account</div>${escPrint(b.accountNumber)}</div>
  <div><div class="lbl">Scheme</div>${escPrint(b.schemeName || '')}</div>
  <div><div class="lbl">Assessment</div>${escPrint(b.assessmentNumber || '')}</div>
  <div><div class="lbl">Issued</div>${escPrint(day(b.issuedDate))}</div>
  <div><div class="lbl">Due</div><b>${escPrint(day(b.dueDate))}</b></div>
</div>
<div class="box">
  <b>${escPrint(b.payer || 'The ratepayer')}</b>${b.address ? `<br>${escPrint(b.address)}` : ''}
</div>
<table>
  <thead><tr><th>What you are being charged for</th><th class="r">Quantity</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead>
  <tbody>${b.lines.map((l: any) => `<tr><td>${escPrint(l.description)}</td><td class="r">${l.quantity == null ? '' : `${Number(l.quantity)} ${escPrint(l.unit || '')}`}</td><td class="r">${l.rate == null ? '' : money(l.rate)}</td><td class="r">${money(l.amount)}</td></tr>`).join('')}
  <tr><td colspan="3" class="r tot">Total this bill</td><td class="r tot">${money(b.total)}</td></tr>
  ${num(b.balance) !== num(b.total) ? `<tr><td colspan="3" class="r">Outstanding on this bill</td><td class="r">${money(b.balance)}</td></tr>` : ''}
  </tbody>
</table>
<h3 style="font-size:14px;margin:18px 0 2px;border-bottom:1px solid #333;padding-bottom:2px">Your water use</h3>
<div class="grid">
  <div><div class="lbl">Meter reading at the start</div>${b.openingReading == null ? 'not read' : Number(b.openingReading)}</div>
  <div><div class="lbl">Meter reading at the end</div>${b.closingReading == null ? 'not read' : Number(b.closingReading)}</div>
  <div><div class="lbl">Used this period</div><b>${b.consumptionKl} kL</b></div>
  <div><div class="lbl">Average a day</div>${perDay} kL</div>
  <div><div class="lbl">Included in your access charge</div>${b.allocationKl} kL</div>
  <div><div class="lbl">Charged for</div><b>${b.excessKl} kL</b></div>
</div>
${history.length > 1 ? `<table><thead><tr><th>Earlier periods</th><th class="r">Used</th><th class="r">Billed</th></tr></thead><tbody>${
  history.map((h: any) => `<tr><td>${escPrint(day(h.from))} to ${escPrint(day(h.to))}</td><td class="r">${num(h.kl)} kL</td><td class="r">${money(h.total)}</td></tr>`).join('')
}</tbody></table>` : ''}
<div class="box" style="margin-top:14px">
  <b>How to pay.</b> ${notice.bpayBillerCode ? `BPAY biller code ${escPrint(String(notice.bpayBillerCode))}, reference ${escPrint(b.accountNumber)}. ` : ''}
  ${notice.payUrl ? `Online at ${escPrint(String(notice.payUrl))}. ` : ''}
  ${notice.cardPhone ? `By card on ${escPrint(String(notice.cardPhone))}. ` : ''}
  In person at the council office. Please quote your account number ${escPrint(b.accountNumber)}.
</div>
<div style="font-size:11.5px;color:#444;margin-top:12px">
  If you think this bill is wrong, contact the council before the due date. A sudden rise in use is often a
  leak on the property side of the meter, which is the owner's responsibility to repair, and the council can
  explain what help is available.
</div>
</body></html>`;
  }

  /* =========================================================================
   * 7. ALERTS (F499)
   * ===================================================================== */

  /**
   * Raise the alerts a reading has earned, and tell the household.
   *
   * The register row goes in BEFORE the notice, with a unique index behind it, so
   * a sweep that runs again cannot tell the same household about the same
   * reading twice. That is the same ordering migration 0299 settled on and for
   * the same reason: a crash costs at most one alert nobody got, where the other
   * ordering costs an alert sent for ever.
   *
   * ALERTS ARE OFF UNTIL A COUNCIL TURNS THEM ON (`water_settings.alerts_enabled`,
   * default false). Telling two thousand households their water use looks high
   * is not something a software upgrade should decide to do.
   */
  async raiseAlertsForReading(council: string, readingId: string): Promise<{ raised: number }> {
    try {
      return await this.tenant.withUser(council, null, async (c) => {
        const [s] = (await c.query<any>(`SELECT * FROM property.water_settings WHERE id=1`)).rows;
        if (!s?.alerts_enabled) return { raised: 0 };
        const [r] = (await c.query<any>(
          `SELECT r.id, r.consumption_kl, r.days, r.reading_date, m.account_id, a.customer_id, a.account_number,
                  sc.is_bulk, t.allocation_kl, fy.start_date, fy.end_date
             FROM property.water_reading r
             JOIN property.water_meter m ON m.id = r.meter_id
             JOIN property.water_account a ON a.id = m.account_id
             JOIN property.water_scheme sc ON sc.id = a.scheme_id
             LEFT JOIN property.financial_year fy ON r.reading_date BETWEEN fy.start_date AND fy.end_date
             LEFT JOIN property.water_tariff t ON t.scheme_id = sc.id AND t.financial_year_id = fy.id
            WHERE r.id=$1 AND r.status IN ('validated','billed')`, [readingId])).rows;
        if (!r || r.consumption_kl == null || !r.customer_id) return { raised: 0 };
        const used = num(r.consumption_kl);
        const kinds: Array<{ kind: string; threshold: number; body: string }> = [];

        /* 1. Over the allocation, pro-rated to the reading period. The requirement
              is about the ALLOCATION rather than about an average, because that is
              the figure the household's own bill is built on. */
        if (!r.is_bulk && num(r.allocation_kl) > 0 && r.start_date && r.days) {
          const share = this.allocationFor(num(r.allocation_kl),
            { from: new Date(new Date(r.reading_date).getTime() - num(r.days) * 86400000), to: r.reading_date },
            { start: r.start_date, end: r.end_date }, false);
          if (share > 0 && used > share) {
            kinds.push({
              kind: 'over_allocation', threshold: share,
              body: `Your water use for the ${r.days} days to ${String(r.reading_date).slice(0, 10)} was ${used} kL. `
                + `The allocation included in your access charge for that period is ${share} kL, so the water above `
                + 'that will be charged on your next bill.',
            });
          }
        }

        /* 2. Higher than this account's own history by the factor the council set.
              Its own history, not the council average: a large family in a dry
              month is not an exception and should not be told it is. */
        const [{ avg }] = (await c.query<any>(
          `SELECT COALESCE(avg(r2.consumption_kl / GREATEST(r2.days, 1)), 0) AS avg
             FROM property.water_reading r2
             JOIN property.water_meter m2 ON m2.id = r2.meter_id
            WHERE m2.account_id = $1 AND r2.id <> $2 AND r2.consumption_kl IS NOT NULL
              AND r2.days > 0 AND r2.status IN ('validated','billed')`, [r.account_id, r.id])).rows;
        const perDay = num(r.days) > 0 ? used / num(r.days) : 0;
        if (num(avg) > 0 && perDay > num(avg) * num(s.high_consumption_factor)) {
          kinds.push({
            kind: 'high_consumption', threshold: round3(num(avg) * num(s.high_consumption_factor)),
            body: `Your water use for the ${r.days} days to ${String(r.reading_date).slice(0, 10)} was ${used} kL, `
              + `which is about ${Math.round(perDay / num(avg))} times your usual daily use at this property. `
              + 'It is worth checking for a leak: a running toilet or a dripping tap on your side of the meter '
              + 'is the commonest cause and is the owner\'s to repair.',
          });
        }

        /* 3. A possible leak: continuous flow at or above the rate the council set
              as suspicious, every day of the period. */
        if (num(s.leak_min_kl_per_day) > 0 && num(r.days) >= 7 && perDay >= num(s.leak_min_kl_per_day)) {
          kinds.push({
            kind: 'possible_leak', threshold: num(s.leak_min_kl_per_day),
            body: `Your meter has recorded water flowing continuously at about ${round3(perDay)} kL a day for `
              + `${r.days} days, to ${String(r.reading_date).slice(0, 10)}. That pattern usually means a leak `
              + 'rather than use. Please check your property, and contact the council if you need help finding it.',
          });
        }

        let raised = 0;
        for (const k of kinds) {
          const claimed = await c.query<any>(
            /* THE CLAIM, AND WHY THE PREDICATE IS REPEATED HERE.
               uq_water_alert_once is a PARTIAL index (WHERE reading_id IS NOT
               NULL), and Postgres will not infer a partial index unless the
               statement repeats its predicate: without the WHERE below this
               answers "there is no unique or exclusion constraint matching the
               ON CONFLICT specification", the whole transaction rolls back, and
               the alert is silently never sent. Which is exactly what it did. */
            `INSERT INTO property.water_alert (account_id, reading_id, alert_kind, consumption_kl, threshold_kl, customer_id)
             VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (reading_id, alert_kind) WHERE reading_id IS NOT NULL DO NOTHING RETURNING id`,
            [r.account_id, r.id, k.kind, used, k.threshold, r.customer_id]);
          if (!claimed.rows.length) continue;
          raised++;
          await this.notifications.notifyCustomer(council, {
            customerId: r.customer_id,
            categoryCode: 'service_updates',
            title: k.kind === 'possible_leak' ? 'Your water meter suggests a leak' : 'Your water use is higher than usual',
            body: k.body,
            moduleCode: 'water',
            sourceRecordId: r.account_id,
            eventKey: k.kind === 'over_allocation' ? 'water.over_allocation'
              : k.kind === 'possible_leak' ? 'water.possible_leak' : 'water.high_consumption',
            merge: {
              accountNumber: String(r.account_number || ''),
              consumption: `${used} kL`,
              periodDays: String(r.days ?? ''),
              threshold: `${k.threshold} kL`,
            },
          });
        }
        return { raised };
      });
    } catch (e: any) {
      // An alert that fails must never fail the reading that earned it.
      this.log.warn(`Water alerts for reading ${readingId} did not run: ${e?.message || e}`);
      return { raised: 0 };
    }
  }

  /** Walk every validated reading nothing has alerted on yet. */
  async runAlerts(council: string, opts: { sinceDays?: number } = {}) {
    const since = Math.max(1, Math.min(400, Number(opts.sinceDays ?? 60)));
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id FROM property.water_reading r
        WHERE r.status IN ('validated','billed') AND r.consumption_kl IS NOT NULL
          AND r.reading_date >= current_date - ($1 || ' days')::interval
          AND NOT EXISTS (SELECT 1 FROM property.water_alert al WHERE al.reading_id = r.id)
        ORDER BY r.reading_date DESC LIMIT 2000`, [since]);
    let raised = 0;
    for (const r of rows) raised += (await this.raiseAlertsForReading(council, r.id)).raised;
    return { considered: rows.length, raised };
  }

  listAlerts(council: string) {
    return this.tenant.query<any>(council,
      `SELECT al.id, al.alert_kind AS "alertKind", al.consumption_kl AS "consumptionKl",
              al.threshold_kl AS "thresholdKl", al.sent_at AS "sentAt",
              a.account_number AS "accountNumber", a.id AS "accountId", cu.full_name AS "payer"
         FROM property.water_alert al
         JOIN property.water_account a ON a.id = al.account_id
         LEFT JOIN property.customer cu ON cu.id = al.customer_id
        ORDER BY al.sent_at DESC LIMIT 200`);
  }

  /* =========================================================================
   * 8. ARREARS, AGED BALANCES AND RECOVERY (F500, F501, F502)
   * ===================================================================== */

  /**
   * The aged water balance, and the trial balance beside it (F500).
   *
   * Two figures that have to agree, printed together on purpose: the sum of what
   * the accounts say they owe, and the sum of what the bills say is outstanding.
   * A water business whose two halves disagree has a problem that is cheaper to
   * find at the end of the month than at the end of the year.
   */
  async aged(council: string, opts: { schemeId?: string } = {}) {
    const params: any[] = [opts.schemeId || null];
    const buckets = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(CASE WHEN b.due_date >= current_date THEN b.balance ELSE 0 END), 0) AS "current",
              COALESCE(sum(CASE WHEN current_date - b.due_date BETWEEN 1 AND 30 THEN b.balance ELSE 0 END), 0) AS "d30",
              COALESCE(sum(CASE WHEN current_date - b.due_date BETWEEN 31 AND 60 THEN b.balance ELSE 0 END), 0) AS "d60",
              COALESCE(sum(CASE WHEN current_date - b.due_date BETWEEN 61 AND 90 THEN b.balance ELSE 0 END), 0) AS "d90",
              COALESCE(sum(CASE WHEN current_date - b.due_date > 90 THEN b.balance ELSE 0 END), 0) AS "d90plus",
              COALESCE(sum(b.balance), 0) AS total, count(*)::int AS bills
         FROM property.water_bill b JOIN property.water_account a ON a.id = b.account_id
        WHERE b.balance > 0.005 AND b.status <> 'cancelled' AND ($1::uuid IS NULL OR a.scheme_id = $1)`, params);
    const [accounts] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(balance), 0) AS "accountBalances", count(*)::int AS n
         FROM property.water_account WHERE balance > 0.005 AND ($1::uuid IS NULL OR scheme_id = $1)`, params);
    const worst = await this.tenant.query<any>(council,
      `SELECT a.id, a.account_number AS "accountNumber", cu.full_name AS "payer", a.balance,
              (SELECT min(b.due_date) FROM property.water_bill b
                WHERE b.account_id = a.id AND b.balance > 0.005 AND b.status <> 'cancelled') AS "oldestDue",
              EXISTS (SELECT 1 FROM property.payment_arrangement pa
                       WHERE pa.assessment_id = a.assessment_id AND pa.status = 'active') AS "onArrangement"
         FROM property.water_account a
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
        WHERE a.balance > 0.005 AND ($1::uuid IS NULL OR a.scheme_id = $1)
        ORDER BY a.balance DESC LIMIT 50`, params);
    const b = buckets[0] || {};
    const billsOutstanding = round2(b.total);
    const accountBalances = round2(accounts?.accountBalances);
    return {
      current: round2(b.current), d30: round2(b.d30), d60: round2(b.d60), d90: round2(b.d90),
      d90plus: round2(b.d90plus), total: billsOutstanding, bills: b.bills,
      accountBalances, accountsWithBalance: accounts?.n ?? 0,
      /* THE TWO HALVES, AND WHETHER THEY AGREE. Stated rather than left for
         somebody to notice: an account balance includes a payment in advance,
         which is a credit and is not on any bill, so a difference is not
         automatically a defect. The figure is what a finance officer reconciles. */
      reconciled: Math.abs(billsOutstanding - accountBalances) < 0.01,
      difference: round2(billsOutstanding - accountBalances),
      worst,
    };
  }

  /**
   * Who is a recovery candidate, and who is NOT because of an arrangement.
   *
   * Requirement F501 is one sentence: verify an active arrangement before
   * progressing to recovery. Put that verification in the LIST rather than in the
   * action, so an officer working down a screen never sees an account they are
   * not allowed to escalate, and the held ones are visible with the reason rather
   * than filtered away.
   */
  async recoveryCandidates(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT recovery_after_days FROM property.water_settings WHERE id=1`);
    const after = Math.max(0, Number(s?.recovery_after_days ?? 30));
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id, a.account_number AS "accountNumber", cu.full_name AS "payer", a.balance,
              sc.name AS "schemeName",
              (SELECT min(b.due_date) FROM property.water_bill b
                WHERE b.account_id=a.id AND b.balance > 0.005 AND b.status <> 'cancelled') AS "oldestDue",
              (current_date - (SELECT min(b.due_date) FROM property.water_bill b
                WHERE b.account_id=a.id AND b.balance > 0.005 AND b.status <> 'cancelled')) AS "daysOverdue",
              pa.id AS "arrangementId", pa.status AS "arrangementStatus", pa.frequency AS "arrangementFrequency",
              pa.amount AS "arrangementAmount",
              (SELECT rc.stage FROM property.water_recovery rc WHERE rc.account_id=a.id
                ORDER BY rc.action_date DESC, rc.created_at DESC LIMIT 1) AS "lastStage",
              (SELECT rc.approval_state FROM property.water_recovery rc WHERE rc.account_id=a.id
                ORDER BY rc.action_date DESC, rc.created_at DESC LIMIT 1) AS "lastApproval"
         FROM property.water_account a
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
         JOIN property.water_scheme sc ON sc.id = a.scheme_id
         LEFT JOIN property.payment_arrangement pa
                ON pa.assessment_id = a.assessment_id AND pa.status = 'active'
        WHERE a.balance > 0.005 AND a.status = 'active'
          AND EXISTS (SELECT 1 FROM property.water_bill b
                       WHERE b.account_id=a.id AND b.balance > 0.005 AND b.status <> 'cancelled'
                         AND b.due_date < current_date - ($1 || ' days')::interval)
        ORDER BY a.balance DESC LIMIT 500`, [after]);
    return {
      afterDays: after,
      candidates: rows.map((r) => ({
        ...r,
        /* THE RULE, ON THE ROW. An account on an arrangement is held and says so;
           it is not hidden, because a council still needs to see that the money is
           outstanding and that something is in place about it. */
        mayEscalate: !r.arrangementId,
        heldReason: r.arrangementId
          ? `On an active payment arrangement${r.arrangementAmount ? ` of $${Number(r.arrangementAmount).toFixed(2)}` : ''}`
            + `${r.arrangementFrequency ? ` ${String(r.arrangementFrequency)}` : ''}. Recovery does not proceed while `
            + 'the arrangement is being kept to.'
          : null,
      })),
    };
  }

  /** Record a recovery step. Escalating to legal action is refused without an approval. */
  async recordRecovery(council: string, user: string | null, dto: any) {
    const stage = String(dto?.stage || '').trim();
    const allowed = ['reminder', 'first_notice', 'final_notice', 'held', 'approval_sought', 'legal', 'referred', 'withdrawn'];
    if (!allowed.includes(stage)) throw new BadRequestException(`A recovery step is one of: ${allowed.join(', ')}.`);
    if (!dto?.accountId) throw new BadRequestException('Which account?');
    return this.tenant.withUser(council, user, async (c) => {
      const [a] = (await c.query<any>(
        `SELECT a.id, a.account_number, a.balance, a.assessment_id,
                (SELECT pa.id FROM property.payment_arrangement pa
                  WHERE pa.assessment_id = a.assessment_id AND pa.status='active' LIMIT 1) AS arrangement_id,
                (current_date - (SELECT min(b.due_date) FROM property.water_bill b
                  WHERE b.account_id=a.id AND b.balance > 0.005 AND b.status <> 'cancelled')) AS days_overdue
           FROM property.water_account a WHERE a.id=$1`, [dto.accountId])).rows;
      if (!a) throw new NotFoundException('That water account is not there.');

      /* F501, enforced where it matters. An account on an arrangement cannot be
         escalated at all: it is recorded as HELD, with the arrangement named. */
      const escalating = ['first_notice', 'final_notice', 'approval_sought', 'legal', 'referred'].includes(stage);
      if (escalating && a.arrangement_id) {
        const r = await c.query<any>(
          `INSERT INTO property.water_recovery
             (account_id, stage, balance_at, oldest_days, held_reason, arrangement_id, created_by)
           VALUES ($1,'held',$2,$3,$4,$5,$6) RETURNING id`,
          [a.id, round2(a.balance), a.days_overdue,
            'An active payment arrangement is in place, so recovery does not proceed. The arrangement has to '
            + 'be cancelled or broken first, and that decision belongs to the officer who granted it.',
            a.arrangement_id, user]);
        return {
          id: r.rows[0].id, stage: 'held', requested: stage,
          refused: 'This account is on an active payment arrangement. It has been recorded as held rather than escalated.',
        };
      }

      /* THE APPROVAL THE LEGAL STEP CARRIES.
       *
       * The CHECK constraint in 0300 refuses a legal step unless the ROW ITSELF
       * names an approver and a time, so this step does not merely check that an
       * approval exists somewhere: it copies the one that was given onto the
       * legal step, which is what makes the row answer "who authorised this" on
       * its own. Finding the approval and then inserting without it was the
       * first version of this, and it answered a database error.
       */
      let approvedBy: string | null = null;
      let approvedAt: Date | null = null;
      if (stage === 'legal') {
        const [approved] = (await c.query<any>(
          `SELECT id, approved_by, approved_at FROM property.water_recovery
            WHERE account_id=$1 AND approval_state='approved' AND approved_by IS NOT NULL
            ORDER BY approved_at DESC LIMIT 1`, [a.id])).rows;
        if (!approved) {
          throw new BadRequestException(
            `Legal action on ${a.account_number} needs the General Manager's approval first. Record the request `
            + 'under Water → Recovery, have it approved, and then take this step. The approval is kept with the '
            + 'account because "who authorised this" is the first question in court.');
        }
        approvedBy = approved.approved_by;
        approvedAt = approved.approved_at;
      }

      const seeking = stage === 'approval_sought';
      const r = await c.query<any>(
        `INSERT INTO property.water_recovery
           (account_id, stage, balance_at, oldest_days, approval_state, approval_note, action_date,
            approved_by, approved_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::date, current_date),$8,$9,$10) RETURNING id`,
        [a.id, stage, round2(a.balance), a.days_overdue,
          seeking ? 'sought' : stage === 'legal' ? 'approved' : 'not_required',
          dto.note || null, dto.actionDate || null, approvedBy, approvedAt, user]);
      return { id: r.rows[0].id, stage, accountNumber: a.account_number, approvedBy, approvedAt };
    });
  }

  /**
   * The General Manager's decision on a recovery request (F502).
   *
   * A separate call from recording the request, and that is the point: the person
   * who asks and the person who approves are different people, and an approval
   * that could be written in the same breath as the request is not an approval.
   */
  async decideRecovery(council: string, user: string | null, id: string, dto: any) {
    const decision = String(dto?.decision || '').trim();
    if (!['approved', 'refused'].includes(decision)) throw new BadRequestException('The decision is approved or refused.');
    const note = String(dto?.note || '').trim();
    if (!note) throw new BadRequestException('A decision on legal action needs a reason recorded with it.');
    return this.tenant.withUser(council, user, async (c) => {
      const [rc] = (await c.query<any>(
        `SELECT id, account_id, stage, approval_state, created_by FROM property.water_recovery WHERE id=$1`, [id])).rows;
      if (!rc) throw new NotFoundException('That recovery step is not there.');
      if (rc.approval_state !== 'sought') {
        throw new BadRequestException('That step is not waiting for a decision.');
      }
      /* WHOEVER ASKED CANNOT ALSO APPROVE. The same rule the purchase order's
         second approval follows, and for the same reason: an approval chain one
         person can complete alone is a record of nothing. */
      if (rc.created_by && user && rc.created_by === user) {
        throw new BadRequestException(
          'You asked for this approval, so you cannot also give it. Legal action needs a second person, which '
          + 'is the whole purpose of the step.');
      }
      await c.query(
        `UPDATE property.water_recovery
            SET approval_state=$2, approved_by=$3, approved_at=now(), approval_note=$4,
                stage = CASE WHEN $2 = 'refused' THEN 'withdrawn' ELSE stage END
          WHERE id=$1`,
        [id, decision, user, note]);
      return { id, decision };
    });
  }

  /* =========================================================================
   * 9. SWIM, THE REGULATORY RETURN (F503)
   * ===================================================================== */

  /**
   * The Statewide Water Information Management return, as an extract.
   *
   * WHAT THIS IS AND IS NOT. It is the council's own figures, in a CSV with the
   * field names the return asks for, built from the registers rather than typed
   * into a spreadsheet. It is NOT a submission: LGERP does not lodge anything, and
   * the extract is what an officer checks and then lodges.
   *
   * The fields are configurable by nothing at all, deliberately, and that is
   * worth saying out loud rather than leaving as a silence. A council cannot be
   * offered a field picker for a return whose shape the state decides: the moment
   * the fields are a council preference, the extract is the council's opinion of
   * the return rather than the return. What IS configurable is the identity on it
   * (`water_settings.swim_*`), because that is genuinely the council's.
   */
  async swimExtract(council: string, financialYearId?: string): Promise<string> {
    const [year] = await this.tenant.query<any>(council,
      financialYearId
        ? `SELECT id, code, start_date, end_date FROM property.financial_year WHERE id=$1`
        : `SELECT id, code, start_date, end_date FROM property.financial_year WHERE is_current LIMIT 1`,
      financialYearId ? [financialYearId] : []);
    if (!year) throw new BadRequestException('There is no financial year to report on.');
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.water_settings WHERE id=1`);
    const [{ name: councilName } = { name: 'Council' }] = await this.tenant.query<any>(council,
      `SELECT name FROM platform.council LIMIT 1`);

    const rows = await this.tenant.query<any>(council,
      `SELECT sc.code AS scheme_code, sc.name AS scheme_name, sc.is_bulk,
              a.supply_kind,
              count(DISTINCT a.id)::int AS connections,
              count(DISTINCT m.id)::int AS meters,
              count(DISTINCT CASE WHEN m.kind='smart' THEN m.id END)::int AS smart_meters,
              COALESCE(sum(r.consumption_kl), 0) AS consumption_kl,
              COALESCE((SELECT sum(b.total) FROM property.water_bill b
                         JOIN property.water_account a2 ON a2.id = b.account_id
                        WHERE a2.scheme_id = sc.id AND a2.supply_kind = a.supply_kind
                          AND b.financial_year_id = $1 AND b.status <> 'cancelled'), 0) AS billed
         FROM property.water_scheme sc
         JOIN property.water_account a ON a.scheme_id = sc.id
         LEFT JOIN property.water_meter m ON m.account_id = a.id AND m.status <> 'removed'
         LEFT JOIN property.water_reading r ON r.meter_id = m.id
              AND r.reading_date BETWEEN $2::date AND $3::date
              AND r.status IN ('validated','billed')
        WHERE a.status = 'active'
        GROUP BY sc.id, sc.code, sc.name, sc.is_bulk, a.supply_kind
        ORDER BY sc.code, a.supply_kind`, [year.id, year.start_date, year.end_date]);

    const head = [
      'Utility', 'UtilityCode', 'ReportingYear', 'SchemeCode', 'SchemeName', 'SchemeType',
      'ConnectionType', 'Connections', 'Meters', 'SmartMeters', 'MeteredConsumptionKL',
      'AmountBilled', 'ContactName', 'ContactEmail', 'ExtractedOn',
    ];
    const today = new Date().toISOString().slice(0, 10);
    const lines = [head.join(',')];
    for (const r of rows) {
      lines.push([
        councilName, s?.swim_utility_code || '', year.code, r.scheme_code, r.scheme_name,
        r.is_bulk ? 'Bulk' : 'Reticulated', r.supply_kind, r.connections, r.meters, r.smart_meters,
        round3(r.consumption_kl), round2(r.billed), s?.swim_contact_name || '', s?.swim_contact_email || '', today,
      ].map(csvCell).join(','));
    }
    if (!rows.length) lines.push(['', '', year.code, '', 'No active water accounts', '', '', 0, 0, 0, 0, 0, '', '', today].map(csvCell).join(','));
    return lines.join('\r\n') + '\r\n';
  }

  /* =========================================================================
   * 10. SETTINGS AND THE DASHBOARD
   * ===================================================================== */

  /* THE TWO LISTS THE TARIFF SCREEN CANNOT BE FILLED IN WITHOUT, served from
     here rather than borrowed from the rates module.
   *
   * The screen needs the financial years and the chart of accounts, and both
   * already have an endpoint — under /api/rates, which is @PermModule('rates').
   * A water officer who holds water.* and not rates.view would therefore have
   * met two empty dropdowns and no explanation, and a council that has not
   * switched the rates module on could not have set a water tariff at all.
   * Reading a year code and an account code is not a rates permission.
   *
   * Read-only, and deliberately narrow: the year and account REGISTERS stay
   * where they are maintained. */
  financialYears(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, code, start_date AS "startDate", end_date AS "endDate", is_current AS "isCurrent"
         FROM property.financial_year ORDER BY start_date DESC`);
  }

  revenueAccounts(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, code, name FROM property.gl_account
        WHERE is_active AND account_type = 'income' ORDER BY sort_order, code`);
  }

  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT high_consumption_factor AS "highConsumptionFactor", leak_min_kl_per_day AS "leakMinKlPerDay",
              alerts_enabled AS "alertsEnabled", recovery_after_days AS "recoveryAfterDays",
              validate_max_kl AS "validateMaxKl", swim_utility_code AS "swimUtilityCode",
              swim_contact_name AS "swimContactName", swim_contact_email AS "swimContactEmail", updated_at AS "updatedAt"
         FROM property.water_settings WHERE id=1`);
    return s || {};
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const factor = Number(dto?.highConsumptionFactor);
    if (dto?.highConsumptionFactor != null && !(factor > 1)) {
      throw new BadRequestException('The high-use factor has to be more than 1. At 1 every reading above the average is an alert.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.water_settings
            SET high_consumption_factor = COALESCE($1, high_consumption_factor),
                leak_min_kl_per_day = COALESCE($2, leak_min_kl_per_day),
                alerts_enabled = COALESCE($3, alerts_enabled),
                recovery_after_days = COALESCE($4, recovery_after_days),
                validate_max_kl = COALESCE($5, validate_max_kl),
                swim_utility_code = COALESCE($6, swim_utility_code),
                swim_contact_name = COALESCE($7, swim_contact_name),
                swim_contact_email = COALESCE($8, swim_contact_email),
                updated_by = $9
          WHERE id = 1`,
        [dto?.highConsumptionFactor ?? null, dto?.leakMinKlPerDay ?? null,
          dto?.alertsEnabled == null ? null : dto.alertsEnabled === true,
          dto?.recoveryAfterDays ?? null, dto?.validateMaxKl ?? null,
          dto?.swimUtilityCode ?? null, dto?.swimContactName ?? null, dto?.swimContactEmail ?? null, user]);
      /* READ BACK ON THE SAME CONNECTION, and that is not a style choice.
         `this.settings()` goes through the pool and would therefore read on a
         DIFFERENT connection, outside this transaction — so the save answered
         with the row as it was BEFORE the update, and a screen that trusted the
         response showed the setting it had just changed as unchanged. */
      const [saved] = (await c.query<any>(
        `SELECT high_consumption_factor AS "highConsumptionFactor", leak_min_kl_per_day AS "leakMinKlPerDay",
                alerts_enabled AS "alertsEnabled", recovery_after_days AS "recoveryAfterDays",
                validate_max_kl AS "validateMaxKl", swim_utility_code AS "swimUtilityCode",
                swim_contact_name AS "swimContactName", swim_contact_email AS "swimContactEmail",
                updated_at AS "updatedAt"
           FROM property.water_settings WHERE id=1`)).rows;
      return saved || {};
    });
  }

  async dashboard(council: string) {
    const [counts] = await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.water_account WHERE status='active') AS "accounts",
              (SELECT count(*)::int FROM property.water_meter WHERE status='active') AS "meters",
              (SELECT count(*)::int FROM property.water_meter WHERE status='active' AND kind='smart') AS "smartMeters",
              (SELECT count(*)::int FROM property.water_reading WHERE status='exception') AS "exceptions",
              (SELECT count(*)::int FROM property.water_scheme WHERE is_active) AS "schemes",
              (SELECT COALESCE(sum(balance),0) FROM property.water_account) AS "owed",
              (SELECT count(*)::int FROM property.water_bill WHERE balance > 0.005 AND due_date < current_date AND status <> 'cancelled') AS "overdueBills"`);
    const [year] = await this.tenant.query<any>(council,
      `SELECT id, code FROM property.financial_year WHERE is_current LIMIT 1`);
    const unconfirmed = year ? await this.tenant.query<any>(council,
      `SELECT s.name AS "schemeName", s.id AS "schemeId"
         FROM property.water_scheme s
         LEFT JOIN property.water_tariff t ON t.scheme_id = s.id AND t.financial_year_id = $1
        WHERE s.is_active AND (t.id IS NULL OR t.confirmed_at IS NULL)`, [year.id]) : [];
    const recentRuns = await this.tenant.query<any>(council,
      `SELECT r.id, r.period_from AS "periodFrom", r.period_to AS "periodTo", r.state,
              r.accounts_billed AS "accountsBilled", r.total_billed AS "totalBilled", r.gl_journal_id AS "glJournalId"
         FROM property.water_bill_run r ORDER BY r.created_at DESC LIMIT 5`);
    const consumption = await this.tenant.query<any>(council,
      `SELECT to_char(date_trunc('month', r.reading_date), 'YYYY-MM') AS month,
              round(COALESCE(sum(r.consumption_kl), 0)::numeric, 1) AS kl
         FROM property.water_reading r
        WHERE r.status IN ('validated','billed') AND r.consumption_kl IS NOT NULL
          AND r.reading_date >= current_date - interval '13 months'
        GROUP BY 1 ORDER BY 1`);
    return {
      ...counts, owed: round2(counts?.owed), yearCode: year?.code || null,
      unconfirmedTariffs: unconfirmed, recentRuns, consumptionByMonth: consumption,
    };
  }
}
