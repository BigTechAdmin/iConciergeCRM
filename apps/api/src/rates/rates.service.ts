import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { hostedFrom } from '../payments/hosted';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { EntityWriterService } from '../write/entity-writer.service';
import { GatewayService } from '../payments/gateway.service';
import { NotificationsService } from '../notifications/notifications.service';
import { BrandService } from '../brand/brand.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { printTheme, printButton } from '../common/print-theme';
import { NoticeTemplate, cleanNoticeTemplate, renderNoticeText } from './notice-template';
import { writeRecoveryLetter } from './recovery-letters';
import { RegisterCount } from '../common/register-cap';
import { mayReadHardshipCircumstances, redactHardshipRow } from './hardship-access';
import * as QRCode from 'qrcode';

import { round2 } from '../common/money';
/* The row ceilings the rates registers apply, named so the list read and the
   count endpoint beside it can never drift apart and start disagreeing about
   what "capped" means. See common/register-cap.ts for why each register carries
   a count at all. */
const NOTICES_CAP = 500;
const RECEIPTS_CAP = 500;
const RECOVERY_CAP = 500;
const SALE_CASES_CAP = 500;

/* ---------------------------------------------------------------------------
 * A RATEPAYER'S OWN RECEIPTS ARE NOT A STAFF REGISTER, SO THEY ARE PAGED.
 *
 * `listReceiptsForAssessments` is reached by exactly one route a member of the
 * public uses: portal.myRateReceipts, the "Your payments" list in the resident
 * app. It used to end in LIMIT 200 with nothing said about it, and the app drew
 * every row it was handed and stopped there.
 *
 * Two hundred is a long way off for an ordinary household paying four
 * instalments a year, about twenty-five years, and it is NOT a long way off for
 * the people most likely to go looking: a farm rated over several titles, an
 * owner with a portfolio, anybody paying fortnightly by direct debit. A
 * ratepayer holding eight assessments and paying monthly reaches two hundred in
 * two years, and what they then met was a list that simply stopped, with no
 * control anywhere on the screen that could have reached the receipt they came
 * for. A staff register at least tells an officer to narrow the filter. This
 * told a ratepayer nothing, because there was nothing to tell them.
 *
 * So this read pages rather than caps. `RECEIPTS_PAGE` is what the resident app
 * gets when it does not ask (twenty-five is about six years of quarterly
 * instalments, so most people never press anything), and `RECEIPTS_MAX_PAGE` is
 * the ceiling on what any caller may ask for at once, so "give me all of them"
 * is not a request this endpoint will honour however the query string is
 * written.
 *
 * Measured on the 40,000-assessment scale database carrying 800,800 receipts,
 * for a ratepayer holding eight assessments and 960 receipts of their own:
 *
 *   the old shape, LIMIT 200 over the joined rows         4.8 ms, 6,782 buffers
 *   paging AFTER the join, 25 rows at offset 900          2.7 ms, 6,782 buffers
 *   paging the receipts FIRST, then joining the page      1.2 ms,   243 buffers
 *
 * The third shape is the one written below, and the reason is the middle row:
 * sorting and paging the JOINED rows still joins every one of the 960 receipts
 * to its assessment and its property before discarding 935 of them, so the last
 * page cost exactly as much as the first. Paging the receipt table itself and
 * joining only the twenty-five rows that survive makes the join cost the size of
 * the page rather than the size of the ratepayer's history: a twenty-eight-fold
 * drop in buffer traffic, which is the figure that matters on a deployment the
 * owner expects to be busy.
 * ------------------------------------------------------------------------- */
const RECEIPTS_PAGE = 25;
const RECEIPTS_MAX_PAGE = 200;

const RA = ['rate_assessment', 'property', 'rate_assessment'] as const;

/** Runs one statement and hands back its rows — the pool, or a transaction's own
 *  connection. Lets the interest run do the same date arithmetic in both. */
type SqlRunner = (text: string, params: unknown[]) => Promise<Array<{ f: string }>>;
type InterestSettings = {
  interest_method: string;
  interest_min_balance: number | string | null;
  interest_grace_days: number | string | null;
  default_interest_rate: number | string | null;
};
/** One overdue assessment as the interest scan found it, before it is locked. */
type InterestCandidate = {
  id: string;
  balance: string;
  interest_accrued_to: string | null;
  future_instalments: string;
  first_overdue: string | null;
};

/**
 * Rates module — Phase 1 (rating foundation).
 *
 * A rate ASSESSMENT holds one permanent, unique number (not tied to a financial
 * year), links to a property and a ratepayer (customer), and carries a rating
 * category + status. Charges are raised PER FINANCIAL YEAR (assessment_charge),
 * so every year's rates are kept as history. Rating categories, charge/levy
 * types and the per-year rate configuration are all data-driven (configurable
 * without a code change), which is what keeps the engine jurisdiction-agnostic.
 */
@Injectable()
export class RatesService implements OnModuleInit {
  constructor(
    private readonly tenant: TenantService,
    private readonly writer: EntityWriterService,
    private readonly gateway: GatewayService,
    private readonly notifications: NotificationsService,
    // Every printed rates document — notice, apportionment, receipt — carries the
    // council's colour. Read once and cached; see brand/brand.service.ts.
    private readonly brand: BrandService,
    // The annual levy is a queued run, not an HTTP request — see levyRun below.
    // JobsModule is @Global, so nothing has to be imported for these two.
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
  ) {}

  onModuleInit(): void {
    /* One pass per job, self-enqueued while there is more to do — the same shape
     * as the disposal run, and for the same reason: a worker that holds a single
     * job for the whole of a twelve-second levy is a worker that is not sending
     * anybody's notifications. No dedupe key on the SELF-enqueue (the job that
     * is enqueuing is still 'running', so it would collide with itself and the
     * chain would stop after one pass); the user-initiated enqueue in
     * startLevyRun does carry one. */
    this.registry.register(RatesService.LEVY_QUEUE, async ({ council, payload }) => {
      const runId = payload?.runId;
      if (!runId) throw new Error('rates.levy job with no runId');
      const r = await this.levyPass(council, payload?.userId ?? null, runId, RatesService.LEVY_PASS_MS);
      if (r.state !== 'done' && r.state !== 'failed' && r.state !== 'cancelled') {
        await this.jobs.enqueue(council, RatesService.LEVY_QUEUE, { runId, userId: payload?.userId ?? null },
          { maxAttempts: 3, priority: 20 });
      }
      return this.levyRunStatus(council, runId);
    });
  }

  /** Money as a ratepayer reads it on a notice — "$1,234.50". */
  private money(n: any) { return '$' + Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  /**
   * Tell a ratepayer that something has happened on their rates account.
   *
   * Every caller raises this AFTER its own transaction has committed and OUTSIDE
   * it, deliberately. A notification is a courtesy on top of the thing that
   * actually happened; raising it inside would mean a failure to notify rolls back
   * a receipt the ratepayer has already been given at the counter, which is
   * exactly backwards. (`notifyCustomer` never throws either — it logs and
   * returns, so this is safe to await unguarded.)
   *
   * An assessment with no ratepayer on it — a Crown or council-owned parcel, or
   * one whose owner has not been linked to a customer record — has nobody to
   * tell, and `notifyCustomer` no-ops on a null customer.
   */
  /**
   * `event` and `merge` are what let a council write its own wording for these.
   *
   * Without them every rates notice carried the sentence composed above, in
   * this file, where no council could reach it - and these are not ordinary
   * notices. A receipt, a decision on a hardship application and the start of a
   * payment arrangement are the most carefully read emails a rates office
   * sends, and each council says them differently. They are optional so that a
   * notice this file raises without one still goes out as it always did.
   */
  private async notifyRatepayer(council: string, opts: {
    customerId: string | null | undefined; title: string; body: string;
    linkScreen: 'PayRates' | 'RatesHistory' | 'Hardship' | 'DirectDebit'; sourceRecordId: string;
    event?: string; merge?: Record<string, any>;
  }) {
    if (!opts.customerId) return;
    await this.notifications.notifyCustomer(council, {
      customerId: opts.customerId,
      categoryCode: 'service_updates',
      topicCode: 'rates',
      title: opts.title,
      body: opts.body,
      linkScreen: opts.linkScreen,
      linkParams: {},
      moduleCode: 'rates',
      sourceRecordId: opts.sourceRecordId,
      eventKey: opts.event || null,
      merge: opts.merge || null,
    });
  }

  /** Apply configurable custom fields (jsonb) and recompute calculated fields for
   *  an assessment — same metadata engine as every other module. */
  private applyCustom(council: string, user: string | null, id: string, customData: any) {
    return this.writer.update(council, user, 'rate_assessment', 'property', 'rate_assessment', id, customData || {});
  }

  // ---- Configuration: financial years ---------------------------------------
  listYears(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, label, start_date AS "startDate", end_date AS "endDate", status,
              rate_peg_percent AS "ratePegPercent", interest_rate_percent AS "interestRatePercent", is_current AS "isCurrent", jurisdiction
         FROM property.financial_year ORDER BY code DESC`);
  }
  async saveYear(council: string, user: string | null, dto: any) {
    const { id, code, label, startDate, endDate, status, ratePegPercent, interestRatePercent, isCurrent } = dto;
    if (!code) throw new BadRequestException('Year code is required (e.g. 2025/26)');
    if (!startDate || !endDate) throw new BadRequestException('Start date and end date are required');
    if (startDate >= endDate) throw new BadRequestException('The end date must be after the start date');
    return this.tenant.withUser(council, user, async (c) => {
      /* MOVING THE CURRENT YEAR BY HAND. The balance counts the current year's
         charges and the arrears End of financial year carried out of earlier
         years. Ticking "current" on another year here (or unticking it on the
         current one) moved the flag and nothing else: the old year's charges
         were not carried as arrears, so the next recalculation of any assessment
         dropped them, and every balance on screen and in the resident app went
         to whatever was left. It is refused while the current year has charges
         in it; End of financial year is the way through, because it carries
         what is unpaid forward first. */
      const cur = (await c.query(
        `SELECT y.id, y.code, EXISTS (SELECT 1 FROM property.assessment_charge ac WHERE ac.financial_year_id=y.id) AS charged
           FROM property.financial_year y WHERE y.is_current LIMIT 1`)).rows[0];
      const leaving = cur && ((isCurrent && cur.id !== id) || (!isCurrent && id && cur.id === id));
      if (leaving && cur.charged) {
        throw new BadRequestException(isCurrent
          ? `${cur.code} is the current rating year and has rates raised in it. Making ${code} current here would take those rates off every balance without carrying what is unpaid forward as arrears. To start the next rating year, use End of Financial Year Process under Rates functions, which closes ${cur.code} and carries the unpaid rates into the new year.`
          : `${cur.code} is the current rating year and has rates raised in it, so it cannot simply be unticked: every balance would lose those rates. To move on to the next rating year, use End of Financial Year Process under Rates functions.`);
      }
      const moved = !!leaving || (!cur && !!isCurrent);
      if (isCurrent) await c.query(`UPDATE property.financial_year SET is_current=false WHERE is_current`);
      const recalcAll = async () => {
        if (!moved) return;
        await c.query(
          `UPDATE property.rate_assessment ra SET balance =
             COALESCE((SELECT sum(ac.amount - ac.rebate_amount) FROM property.assessment_charge ac
                         JOIN property.financial_year f ON f.id=ac.financial_year_id AND f.is_current WHERE ac.assessment_id=ra.id),0)
           + COALESCE((SELECT sum(aa.amount) FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id),0)
           + COALESCE((SELECT sum(t.amount) FROM property.assessment_transaction t WHERE t.assessment_id=ra.id),0)`);
      };
      if (id) {
        const r = await c.query(
          `UPDATE property.financial_year SET code=$2, label=$3, start_date=$4, end_date=$5, status=$6, rate_peg_percent=$7, interest_rate_percent=$8, is_current=$9
            WHERE id=$1 RETURNING id`,
          [id, code, label || code, startDate || null, endDate || null, status || 'open', num(ratePegPercent), num(interestRatePercent), !!isCurrent]);
        if (!r.rowCount) throw new NotFoundException('Financial year not found');
        await recalcAll();
        return { id };
      }
      const ins = await c.query(
        `INSERT INTO property.financial_year (code, label, start_date, end_date, status, rate_peg_percent, interest_rate_percent, is_current)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [code, label || code, startDate || null, endDate || null, status || 'open', num(ratePegPercent), num(interestRatePercent), !!isCurrent]);
      await recalcAll();
      return { id: ins.rows[0].id };
    });
  }

  /** Delete a config row, but only when nothing references it. If something does,
   *  the error names exactly what and how many, so the user knows where to look.
   *  refs entries are [table, column, singular friendly noun]. An optional
   *  `precheck` runs first for special cases (e.g. the current financial year). */
  private async guardedDelete(council: string, user: string | null, table: string, id: string, refs: Array<[string, string, string]>, label: string, precheck?: (c: any) => Promise<string | null>) {
    return this.tenant.withUser(council, user, async (c) => {
      if (precheck) { const msg = await precheck(c); if (msg) throw new BadRequestException(msg); }
      const inUse: string[] = [];
      for (const [refTable, col, noun] of refs) {
        const n = Number((await c.query(`SELECT count(*)::int AS n FROM property.${refTable} WHERE ${col}=$1`, [id])).rows[0].n);
        if (n > 0) inUse.push(`${n} ${plural(noun, n)}`);
      }
      if (inUse.length) throw new BadRequestException(`This ${label} can’t be deleted — it’s used by ${andList(inUse)}. Remove or reassign ${inUse.length === 1 ? 'those' : 'these'} first.`);
      const d = await c.query(`DELETE FROM property.${table} WHERE id=$1`, [id]);
      if (!d.rowCount) throw new NotFoundException(`${label} not found`);
      return { deleted: id };
    });
  }
  deleteYear(council: string, user: string | null, id: string) {
    // Block only on real data (levied charges, instalments, ledger). The year's
    // rate rules are configuration and are removed with the year (cascade), so
    // they don't block — a year set up but never levied can be deleted.
    return this.guardedDelete(council, user, 'financial_year', id,
      [['assessment_charge', 'financial_year_id', 'raised charge'],
       ['assessment_instalment', 'financial_year_id', 'instalment'], ['assessment_transaction', 'financial_year_id', 'ledger entry']],
      'financial year',
      async (c) => {
        const cur = (await c.query(`SELECT is_current FROM property.financial_year WHERE id=$1`, [id])).rows[0];
        return cur?.is_current ? 'This is the current rating year — make another year current before deleting it.' : null;
      });
  }
  deleteCategory(council: string, user: string | null, id: string) {
    return this.guardedDelete(council, user, 'rating_category', id, [['rate_config', 'rating_category_id', 'rate rule'], ['rate_assessment', 'rating_category_id', 'assessment'], ['assessment_charge', 'rating_category_id', 'raised charge']], 'category');
  }
  deleteCharge(council: string, user: string | null, id: string) {
    return this.guardedDelete(council, user, 'rate_charge', id, [['rate_config', 'rate_charge_id', 'rate rule'], ['assessment_charge', 'rate_charge_id', 'raised charge']], 'charge');
  }
  deleteConfig(council: string, user: string | null, id: string) {
    return this.guardedDelete(council, user, 'rate_config', id, [], 'rate rule');
  }

  // ---- Configuration: rating categories -------------------------------------
  listCategories(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, jurisdiction, description, is_active AS "isActive", sort_order AS "sortOrder"
         FROM property.rating_category ORDER BY sort_order, name`);
  }
  async saveCategory(council: string, user: string | null, dto: any) {
    const { id, code, name, description, isActive, sortOrder } = dto;
    if (!code || !name) throw new BadRequestException('Category code and name are required');
    return this.tenant.withUser(council, user, async (c) => {
      if (id) {
        await c.query(`UPDATE property.rating_category SET code=$2, name=$3, description=$4, is_active=$5, sort_order=$6 WHERE id=$1`,
          [id, code, name, description || null, isActive !== false, sortOrder ?? 100]);
        return { id };
      }
      const ins = await c.query(
        `INSERT INTO property.rating_category (code, name, description, is_active, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [code, name, description || null, isActive !== false, sortOrder ?? 100]);
      return { id: ins.rows[0].id };
    });
  }

  // ---- Configuration: charge / levy types -----------------------------------
  listCharges(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, charge_kind AS "chargeKind", calc_method AS "calcMethod", value_basis AS "valueBasis",
              unit, is_active AS "isActive", sort_order AS "sortOrder", interest_exempt AS "interestExempt", interest_rate_percent AS "interestRatePercent"
         FROM property.rate_charge ORDER BY sort_order, name`);
  }
  async saveCharge(council: string, user: string | null, dto: any) {
    const { id, code, name, chargeKind, calcMethod, valueBasis, unit, isActive, sortOrder } = dto;
    if (!code || !name) throw new BadRequestException('Charge code and name are required');
    /* Penalty interest on this charge (M06 WP01.11): exempt, its own rate, or the year's. */
    const ir = dto.interestRatePercent === '' || dto.interestRatePercent == null ? null : Number(dto.interestRatePercent);
    if (ir != null && (isNaN(ir) || ir < 0 || ir > 30)) throw new BadRequestException('A charge\'s own interest rate is between 0 and 30 per cent.');
    const setInterest = async (c: any, cid: string) => {
      if (dto.interestExempt !== undefined || dto.interestRatePercent !== undefined)
        await c.query(`UPDATE property.rate_charge SET interest_exempt=COALESCE($2, interest_exempt), interest_rate_percent=CASE WHEN $3::boolean THEN $4 ELSE interest_rate_percent END WHERE id=$1`,
          [cid, dto.interestExempt === undefined ? null : !!dto.interestExempt, dto.interestRatePercent !== undefined, ir]);
    };
    return this.tenant.withUser(council, user, async (c) => {
      if (id) {
        await c.query(`UPDATE property.rate_charge SET code=$2, name=$3, charge_kind=$4, calc_method=$5, value_basis=$6, unit=$7, is_active=$8, sort_order=$9 WHERE id=$1`,
          [id, code, name, chargeKind || 'general', calcMethod || 'ad_valorem', valueBasis || null, unit || null, isActive !== false, sortOrder ?? 100]);
        await setInterest(c, id);
        return { id };
      }
      const ins = await c.query(
        `INSERT INTO property.rate_charge (code, name, charge_kind, calc_method, value_basis, unit, is_active, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [code, name, chargeKind || 'general', calcMethod || 'ad_valorem', valueBasis || null, unit || null, isActive !== false, sortOrder ?? 100]);
      await setInterest(c, ins.rows[0].id);
      return { id: ins.rows[0].id };
    });
  }

  // ---- Configuration: rating zones / localities -----------------------------
  listZones(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, description, is_active AS "isActive", sort_order AS "sortOrder"
         FROM property.rating_zone ORDER BY sort_order, name`);
  }
  async saveZone(council: string, user: string | null, dto: any) {
    const { id, code, name, description, isActive, sortOrder } = dto;
    if (!code || !name) throw new BadRequestException('Zone code and name are required');
    return this.tenant.withUser(council, user, async (c) => {
      if (id) {
        await c.query(`UPDATE property.rating_zone SET code=$2, name=$3, description=$4, is_active=$5, sort_order=$6 WHERE id=$1`,
          [id, code, name, description || null, isActive !== false, sortOrder ?? 100]);
        return { id };
      }
      const ins = await c.query(`INSERT INTO property.rating_zone (code, name, description, is_active, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [code, name, description || null, isActive !== false, sortOrder ?? 100]);
      return { id: ins.rows[0].id };
    });
  }
  deleteZone(council: string, user: string | null, id: string) {
    return this.guardedDelete(council, user, 'rating_zone', id, [['rate_config', 'rating_zone_id', 'rate rule'], ['rate_assessment', 'rating_zone_id', 'assessment']], 'zone');
  }

  // ---- Configuration: per-year rate rules -----------------------------------
  listConfig(council: string, yearId?: string) {
    return this.tenant.query(council,
      `SELECT rc.id, rc.financial_year_id AS "financialYearId", fy.code AS "yearCode",
              rc.rating_category_id AS "ratingCategoryId", cat.name AS "categoryName", cat.code AS "categoryCode",
              rc.rate_charge_id AS "rateChargeId", chg.name AS "chargeName", chg.code AS "chargeCode", chg.calc_method AS "calcMethod",
              rc.ad_valorem AS "adValorem", rc.rate_in_dollar AS "rateInDollar", rc.base_amount AS "baseAmount",
              rc.minimum_amount AS "minimumAmount", rc.fixed_amount AS "fixedAmount", rc.value_basis AS "valueBasis",
              rc.rebate_eligible AS "rebateEligible", rc.cap_eligible AS "capEligible",
              rc.rating_zone_id AS "ratingZoneId", z.name AS "zoneName", z.code AS "zoneCode"
         FROM property.rate_config rc
         JOIN property.financial_year fy ON fy.id=rc.financial_year_id
         JOIN property.rating_category cat ON cat.id=rc.rating_category_id
         JOIN property.rate_charge chg ON chg.id=rc.rate_charge_id
         LEFT JOIN property.rating_zone z ON z.id=rc.rating_zone_id
        ${yearId ? 'WHERE rc.financial_year_id=$1' : ''}
        ORDER BY fy.code DESC, cat.sort_order, chg.sort_order, z.sort_order NULLS FIRST`, yearId ? [yearId] : []);
  }
  async saveConfig(council: string, user: string | null, dto: any) {
    const { id, financialYearId, ratingCategoryId, rateChargeId, adValorem, rateInDollar, baseAmount, minimumAmount, fixedAmount, valueBasis, rebateEligible, capEligible, ratingZoneId } = dto;
    if (!financialYearId || !ratingCategoryId || !rateChargeId) throw new BadRequestException('Year, category and charge are required');
    return this.tenant.withUser(council, user, async (c) => {
      if (id) {
        await c.query(`UPDATE property.rate_config SET ad_valorem=$2, rate_in_dollar=$3, base_amount=$4, minimum_amount=$5, fixed_amount=$6, value_basis=$7, rebate_eligible=$8, cap_eligible=$9, rating_zone_id=$10 WHERE id=$1`,
          [id, adValorem !== false, num(rateInDollar), num(baseAmount), num(minimumAmount), num(fixedAmount), valueBasis || null, !!rebateEligible, !!capEligible, ratingZoneId || null]);
        return { id };
      }
      const ins = await c.query(
        `INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, ad_valorem, rate_in_dollar, base_amount, minimum_amount, fixed_amount, value_basis, rebate_eligible, cap_eligible, rating_zone_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (financial_year_id, rating_category_id, rate_charge_id, rating_zone_id)
         DO UPDATE SET ad_valorem=EXCLUDED.ad_valorem, rate_in_dollar=EXCLUDED.rate_in_dollar, base_amount=EXCLUDED.base_amount,
                       minimum_amount=EXCLUDED.minimum_amount, fixed_amount=EXCLUDED.fixed_amount, value_basis=EXCLUDED.value_basis, rebate_eligible=EXCLUDED.rebate_eligible, cap_eligible=EXCLUDED.cap_eligible
         RETURNING id`,
        [financialYearId, ratingCategoryId, rateChargeId, adValorem !== false, num(rateInDollar), num(baseAmount), num(minimumAmount), num(fixedAmount), valueBasis || null, !!rebateEligible, !!capEligible, ratingZoneId || null]);
      return { id: ins.rows[0].id };
    });
  }

  // ---- Configuration: pensioner & special rebates ---------------------------
  listRebates(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, rebate_type AS "rebateType", calc_basis AS "calcBasis", percent,
              max_amount AS "maxAmount", flat_amount AS "flatAmount", government_share_percent AS "governmentSharePercent",
              pro_rata AS "proRata", is_active AS "isActive", jurisdiction, notes
         FROM property.rate_rebate ORDER BY rebate_type, name`);
  }
  async saveRebate(council: string, user: string | null, dto: any) {
    const { id, code, name, rebateType, calcBasis, percent, maxAmount, flatAmount, governmentSharePercent, proRata, isActive, notes } = dto;
    if (!code || !name) throw new BadRequestException('Rebate code and name are required');
    const basis = calcBasis || 'percentage';
    if ((basis === 'percentage' || basis === 'combination') && num(percent) == null) throw new BadRequestException('Enter the rebate percentage');
    if ((basis === 'flat' || basis === 'combination') && num(flatAmount) == null) throw new BadRequestException('Enter the flat rebate amount');
    return this.tenant.withUser(council, user, async (c) => {
      if (id) {
        const r = await c.query(
          `UPDATE property.rate_rebate SET code=$2, name=$3, rebate_type=$4, calc_basis=$5, percent=$6, max_amount=$7,
                  flat_amount=$8, government_share_percent=$9, pro_rata=$10, is_active=$11, notes=$12 WHERE id=$1 RETURNING id`,
          [id, code, name, rebateType || 'pensioner', basis, num(percent), num(maxAmount), num(flatAmount),
           num(governmentSharePercent) ?? 0, !!proRata, isActive !== false, notes || null]);
        if (!r.rowCount) throw new NotFoundException('Rebate not found');
        return { id };
      }
      const ins = await c.query(
        `INSERT INTO property.rate_rebate (code, name, rebate_type, calc_basis, percent, max_amount, flat_amount, government_share_percent, pro_rata, is_active, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [code, name, rebateType || 'pensioner', basis, num(percent), num(maxAmount), num(flatAmount),
         num(governmentSharePercent) ?? 0, !!proRata, isActive !== false, notes || null]);
      return { id: ins.rows[0].id };
    });
  }
  deleteRebate(council: string, user: string | null, id: string) {
    return this.guardedDelete(council, user, 'rate_rebate', id, [['rate_assessment', 'rebate_id', 'assessment']], 'rebate');
  }

  /** Apply the assessment's granted rebate to the charges raised for a year.
   *  Runs inside a transaction, after the charge lines have been inserted.
   *  The rebate is a per-assessment cap distributed across the eligible charge
   *  lines and split into the government- and council-funded portions. Returns
   *  the total rebate applied. */
  private async applyRebateForYear(c: any, assessmentId: string, financialYearId: string): Promise<number> {
    const a = (await c.query(`SELECT rebate_id FROM property.rate_assessment WHERE id=$1`, [assessmentId])).rows[0];
    // Always clear first so a removed rebate (or re-run) doesn't leave stale amounts.
    await c.query(`UPDATE property.assessment_charge SET rebate_amount=0, rebate_gov=0, rebate_council=0 WHERE assessment_id=$1 AND financial_year_id=$2`, [assessmentId, financialYearId]);
    if (!a?.rebate_id) return 0;
    const reb = (await c.query(`SELECT * FROM property.rate_rebate WHERE id=$1 AND is_active`, [a.rebate_id])).rows[0];
    if (!reb) return 0;
    /* A WA REBATE (migration 0357) is two pools with their own percentage and
       cap: the rates, and the Emergency Services Levy. It runs from the date
       the ratepayer became entitled, pro rata over the year. The NSW path below
       is untouched. */
    if (reb.jurisdiction === 'WA') return this.applyWaRebate(c, assessmentId, financialYearId, reb);
    const lines = (await c.query(
      `SELECT id, amount FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2 AND rebate_eligible=true AND amount>0`,
      [assessmentId, financialYearId])).rows;
    const eligibleGross = lines.reduce((s: number, l: any) => s + Number(l.amount), 0);
    if (eligibleGross <= 0) return 0;

    // Total rebate for the assessment (before distribution).
    let total = 0;
    const pct = Number(reb.percent || 0), flat = Number(reb.flat_amount || 0);
    if (reb.calc_basis === 'flat') total = flat;
    else if (reb.calc_basis === 'combination') total = flat + eligibleGross * pct / 100;
    else total = eligibleGross * pct / 100;                        // percentage
    if (reb.max_amount != null) total = Math.min(total, Number(reb.max_amount));
    total = round2(Math.min(total, eligibleGross));                // never rebate more than the eligible charge
    if (total <= 0) return 0;

    const govShare = Number(reb.government_share_percent || 0) / 100;
    // Distribute proportionally across the eligible lines; keep the running
    // remainder so rounding lands exactly on the total.
    let remaining = total;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const share = i === lines.length - 1 ? remaining : round2(total * (Number(l.amount) / eligibleGross));
      remaining = round2(remaining - share);
      const gov = round2(share * govShare);
      const council = round2(share - gov);
      await c.query(`UPDATE property.assessment_charge SET rebate_amount=$2, rebate_gov=$3, rebate_council=$4 WHERE id=$1`, [l.id, share, gov, council]);
    }
    return total;
  }

  /** The WA rebate on one assessment for one year: rates and ESL pools, each
   *  with its own percentage and cap, pro rata from the entitlement date. Every
   *  WA rebate is refunded by the State, so it is all government share. */
  private async applyWaRebate(c: any, assessmentId: string, financialYearId: string, reb: any): Promise<number> {
    const fy = (await c.query(`SELECT start_date, end_date FROM property.financial_year WHERE id=$1`, [financialYearId])).rows[0];
    const asmt = (await c.query(`SELECT concession_from FROM property.rate_assessment WHERE id=$1`, [assessmentId])).rows[0];
    let factor = 1;
    if (reb.pro_rata && fy?.start_date && fy?.end_date && asmt?.concession_from) {
      const s = Date.parse(String(new Date(fy.start_date).toISOString()).slice(0, 10) + 'T00:00:00Z');
      const e = Date.parse(String(new Date(fy.end_date).toISOString()).slice(0, 10) + 'T00:00:00Z');
      const f = Date.parse(String(new Date(asmt.concession_from).toISOString()).slice(0, 10) + 'T00:00:00Z');
      const days = Math.round((e - s) / 86400000) + 1;
      if (f > e) factor = 0;
      else if (f > s) factor = (Math.round((e - f) / 86400000) + 1) / days;
    }
    if (factor <= 0) return 0;
    const lines = (await c.query(
      `SELECT ac.id, ac.amount, (chg.is_esl OR chg.charge_kind='esl') AS is_esl FROM property.assessment_charge ac JOIN property.rate_charge chg ON chg.id=ac.rate_charge_id
        WHERE ac.assessment_id=$1 AND ac.financial_year_id=$2 AND ac.amount>0 AND (ac.rebate_eligible OR chg.is_esl OR chg.charge_kind='esl')`,
      [assessmentId, financialYearId])).rows;
    let total = 0;
    for (const esl of [false, true]) {
      const pool = lines.filter((l: any) => !!l.is_esl === esl);
      const gross = pool.reduce((t: number, l: any) => t + Number(l.amount), 0);
      const pct = Number((esl ? reb.esl_percent : reb.percent) || 0);
      const cap = esl ? reb.esl_max_amount : reb.max_amount;
      if (gross <= 0 || pct <= 0) continue;
      let amt = gross * pct / 100;
      if (cap != null) amt = Math.min(amt, Number(cap));
      amt = round2(Math.min(gross, amt * factor));
      let remaining = amt;
      for (let i = 0; i < pool.length; i++) {
        const share = i === pool.length - 1 ? remaining : round2(amt * (Number(pool[i].amount) / gross));
        remaining = round2(remaining - share);
        await c.query(`UPDATE property.assessment_charge SET rebate_amount=$2, rebate_gov=$2, rebate_council=0 WHERE id=$1`, [pool[i].id, share]);
      }
      total = round2(total + amt);
    }
    return total;
  }

  /** Rate-peg context for a year: the peg % and the prior year's id (for capping). */
  private async yearCapContext(c: any, financialYearId: string): Promise<{ peg: number | null; priorYearId: string | null }> {
    const yr = (await c.query(`SELECT rate_peg_percent, start_date FROM property.financial_year WHERE id=$1`, [financialYearId])).rows[0];
    const peg = yr?.rate_peg_percent != null ? Number(yr.rate_peg_percent) : null;
    const prior = yr ? (await c.query(`SELECT id FROM property.financial_year WHERE start_date < $1 ORDER BY start_date DESC LIMIT 1`, [yr.start_date])).rows[0] : null;
    return { peg, priorYearId: prior?.id || null };
  }
  /** Cap a cap-eligible charge's increase over the prior year at the peg %. */
  private capCharge(raw: number, priorAmount: number | null | undefined, peg: number | null): { amount: number; capped: boolean; uncapped: number | null } {
    if (peg == null || priorAmount == null || Number(priorAmount) <= 0) return { amount: raw, capped: false, uncapped: null };
    const max = round2(Number(priorAmount) * (1 + peg / 100));
    if (raw > max) return { amount: max, capped: true, uncapped: raw };
    return { amount: raw, capped: false, uncapped: null };
  }

  // ---- Configuration: instalment plans --------------------------------------
  async listInstalmentPlans(council: string) {
    const plans = await this.tenant.query(council,
      `SELECT id, code, name, jurisdiction, number_of_instalments AS "numberOfInstalments", grace_days AS "graceDays",
              is_default AS "isDefault", is_active AS "isActive", notes, admin_fee AS "adminFee", interest_rate_percent AS "interestRatePercent"
         FROM property.instalment_plan ORDER BY is_default DESC, name`);
    const lines = await this.tenant.query(council,
      `SELECT id, plan_id AS "planId", seq, due_month AS "dueMonth", due_day AS "dueDay", percent
         FROM property.instalment_plan_line ORDER BY plan_id, seq`);
    return (plans as any[]).map((p) => ({ ...p, lines: (lines as any[]).filter((l) => l.planId === p.id) }));
  }
  async saveInstalmentPlan(council: string, user: string | null, dto: any) {
    const { id, code, name, graceDays, isDefault, isActive, notes, lines } = dto;
    if (!code || !name) throw new BadRequestException('Plan code and name are required');
    /* WA (migration 0362): a fee on each instalment after the first, and interest on what is left after the first. */
    const adminFee = dto.adminFee != null && dto.adminFee !== '' ? Number(dto.adminFee) : null;
    const intRate = dto.interestRatePercent != null && dto.interestRatePercent !== '' ? Number(dto.interestRatePercent) : null;
    if ((adminFee != null && (isNaN(adminFee) || adminFee < 0)) || (intRate != null && (isNaN(intRate) || intRate < 0 || intRate > 20))) throw new BadRequestException('The instalment fee cannot be negative, and the instalment interest rate is between 0 and 20 per cent.');
    const ls: any[] = Array.isArray(lines) ? lines : [];
    if (!ls.length) throw new BadRequestException('Add at least one instalment line');
    const totalPct = ls.reduce((s, l) => s + Number(l.percent || 0), 0);
    if (Math.round(totalPct) !== 100) throw new BadRequestException(`The instalment percentages must total 100% (they total ${totalPct}%)`);
    return this.tenant.withUser(council, user, async (c) => {
      if (isDefault) await c.query(`UPDATE property.instalment_plan SET is_default=false WHERE is_default`);
      let planId = id;
      if (id) {
        const r = await c.query(`UPDATE property.instalment_plan SET code=$2, name=$3, number_of_instalments=$4, grace_days=$5, is_default=$6, is_active=$7, notes=$8 WHERE id=$1 RETURNING id`,
          [id, code, name, ls.length, num(graceDays) ?? 0, !!isDefault, isActive !== false, notes || null]);
        if (!r.rowCount) throw new NotFoundException('Instalment plan not found');
      } else {
        const ins = await c.query(`INSERT INTO property.instalment_plan (code, name, number_of_instalments, grace_days, is_default, is_active, notes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [code, name, ls.length, num(graceDays) ?? 0, !!isDefault, isActive !== false, notes || null]);
        planId = ins.rows[0].id;
      }
      if (adminFee != null || intRate != null) await c.query(`UPDATE property.instalment_plan SET admin_fee=COALESCE($2, admin_fee), interest_rate_percent=COALESCE($3, interest_rate_percent) WHERE id=$1`, [planId, adminFee, intRate]);
      await c.query(`DELETE FROM property.instalment_plan_line WHERE plan_id=$1`, [planId]);
      let seq = 1;
      for (const l of ls) {
        await c.query(`INSERT INTO property.instalment_plan_line (plan_id, seq, due_month, due_day, percent) VALUES ($1,$2,$3,$4,$5)`,
          [planId, seq++, Number(l.dueMonth), Number(l.dueDay), Number(l.percent)]);
      }
      return { id: planId };
    });
  }
  deleteInstalmentPlan(council: string, user: string | null, id: string) {
    return this.guardedDelete(council, user, 'instalment_plan', id, [['rate_assessment', 'instalment_plan_id', 'assessment']], 'instalment plan');
  }

  /** Generate the instalments for an assessment × year from its plan (or the
   *  council default). Amounts are a share of the net levy; the last instalment
   *  takes the rounding remainder so they sum exactly. Due dates derive from the
   *  rating year's start (Jul–Dec in the start year, Jan–Jun in the next). */
  private async generateInstalments(c: any, assessmentId: string, financialYearId: string): Promise<number> {
    await c.query(`DELETE FROM property.assessment_instalment WHERE assessment_id=$1 AND financial_year_id=$2`, [assessmentId, financialYearId]);
    /* The instalment fee and interest (WA, migration 0362) are not shared out
       by percentage: they belong to particular instalments, as each charge's
       calc_detail.perInstalment records, and are added to those below. */
    const net = Number((await c.query(
      `SELECT COALESCE(sum(ac.amount - ac.rebate_amount),0) AS n FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id
        WHERE ac.assessment_id=$1 AND ac.financial_year_id=$2 AND ch.code NOT IN ('INST_FEE','INST_INT')`,
      [assessmentId, financialYearId])).rows[0].n);
    if (net <= 0) return 0;
    const perInst: number[] = [];
    for (const r of (await c.query(
      `SELECT ac.calc_detail->'perInstalment' AS p FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id
        WHERE ac.assessment_id=$1 AND ac.financial_year_id=$2 AND ch.code IN ('INST_FEE','INST_INT')`, [assessmentId, financialYearId])).rows) {
      (Array.isArray(r.p) ? r.p : []).forEach((v: any, i: number) => { perInst[i] = round2((perInst[i] || 0) + Number(v || 0)); });
    }
    const plan = (await c.query(
      `SELECT p.id, p.grace_days FROM property.instalment_plan p
         WHERE p.id = COALESCE((SELECT instalment_plan_id FROM property.rate_assessment WHERE id=$1),
                               (SELECT id FROM property.instalment_plan WHERE is_default AND is_active LIMIT 1))
         LIMIT 1`, [assessmentId])).rows[0];
    if (!plan) return 0;
    const startYear = new Date((await c.query(`SELECT start_date FROM property.financial_year WHERE id=$1`, [financialYearId])).rows[0].start_date).getUTCFullYear();
    const lines = (await c.query(`SELECT seq, due_month, due_day, percent FROM property.instalment_plan_line WHERE plan_id=$1 ORDER BY seq`, [plan.id])).rows;
    // NSW instalment rounding convention: the later instalments are rounded to
    // whole dollars and the FIRST instalment carries the remaining cents (e.g.
    // $1,164.30 → $291.30, $291.00, $291.00, $291.00). Fall back to cent-rounding
    // (remainder on the last) for tiny levies where whole-dollar rounding would
    // distort the first instalment.
    const amounts: number[] = new Array(lines.length);
    if (lines.length === 1) {
      amounts[0] = round2(net);
    } else {
      let laterTotal = 0;
      for (let i = 1; i < lines.length; i++) { amounts[i] = Math.round(net * Number(lines[i].percent) / 100); laterTotal = round2(laterTotal + amounts[i]); }
      const first = round2(net - laterTotal);
      if (first > 0 && first < net) {
        amounts[0] = first;
      } else {
        let allocated = 0;
        for (let i = 0; i < lines.length; i++) { amounts[i] = i === lines.length - 1 ? round2(net - allocated) : round2(net * Number(lines[i].percent) / 100); allocated = round2(allocated + amounts[i]); }
      }
    }
    let count = 0;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const yr = Number(l.due_month) >= 7 ? startYear : startYear + 1;
      const due = `${yr}-${String(l.due_month).padStart(2, '0')}-${String(l.due_day).padStart(2, '0')}`;
      await c.query(`INSERT INTO property.assessment_instalment (assessment_id, financial_year_id, seq, due_date, amount) VALUES ($1,$2,$3,$4,$5)`,
        [assessmentId, financialYearId, l.seq, due, round2(amounts[i] + (perInst[i] || 0))]);
      count++;
    }
    return count;
  }

  // ---- Configuration: interest settings -------------------------------------
  async getSettings(council: string) {
    const s = (await this.tenant.query(council,
      `SELECT interest_method AS "interestMethod", interest_min_balance AS "interestMinBalance",
              interest_grace_days AS "interestGraceDays", default_interest_rate AS "defaultInterestRate",
              payment_allocation AS "paymentAllocation", interest_on_legal_fees AS "interestOnLegalFees", interest_on_interest AS "interestOnInterest"
         FROM property.rates_settings WHERE id=1`))[0];
    return s || { interestMethod: 'daily', interestMinBalance: 1, interestGraceDays: 0, defaultInterestRate: 10.5, paymentAllocation: 'interest,legal,arrears,current' };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const alloc = typeof dto.paymentAllocation === 'string' && dto.paymentAllocation.trim() ? dto.paymentAllocation.trim() : 'interest,legal,arrears,current';
      await c.query(
        `INSERT INTO property.rates_settings (id, interest_method, interest_min_balance, interest_grace_days, default_interest_rate, payment_allocation)
         VALUES (1,$1,$2,$3,$4,$5)
         ON CONFLICT (id) DO UPDATE SET interest_method=EXCLUDED.interest_method, interest_min_balance=EXCLUDED.interest_min_balance,
                                        interest_grace_days=EXCLUDED.interest_grace_days, default_interest_rate=EXCLUDED.default_interest_rate,
                                        payment_allocation=EXCLUDED.payment_allocation`,
        [dto.interestMethod === 'monthly' ? 'monthly' : 'daily', num(dto.interestMinBalance) ?? 1, num(dto.interestGraceDays) ?? 0, num(dto.defaultInterestRate) ?? 10.5, alloc]);
      if (dto.interestOnLegalFees !== undefined || dto.interestOnInterest !== undefined)
        await c.query(`UPDATE property.rates_settings SET interest_on_legal_fees=COALESCE($1, interest_on_legal_fees), interest_on_interest=COALESCE($2, interest_on_interest) WHERE id=1`,
          [dto.interestOnLegalFees === undefined ? null : !!dto.interestOnLegalFees, dto.interestOnInterest === undefined ? null : !!dto.interestOnInterest]);
      return { ok: true };
    });
  }

  /**
   * Interest run — accrue overdue interest across every assessment as of a date.
   * The overdue amount is the outstanding balance less the instalments not yet
   * due. Interest accrues (daily or monthly) from the date last accrued to (or
   * the first overdue instalment) up to the run date, and is posted to the
   * ledger. `preview` computes the figures without posting. Idempotent per date.
   *
   * ONE TRANSACTION PER ASSESSMENT, not one for the run.
   *
   * Posting interest recalculates the assessment's balance, which takes that
   * assessment's row lock (see recalcBalance). Held for the length of a run that
   * walks every overdue assessment in the council, those locks stop the counter
   * dead: an officer receipting a payment on any assessment the run has already
   * passed blocks, waits out PG_STATEMENT_TIMEOUT and gets a 500, with the
   * ratepayer standing in front of them. A transaction per assessment holds one
   * row lock for a few milliseconds instead.
   *
   * The run stays idempotent per date because `interest_accrued_to` is advanced
   * in the same transaction as the interest it belongs to, so a run interrupted
   * halfway resumes from exactly where it stopped and charges nobody twice.
   *
   * The scan below is deliberately OUTSIDE any transaction, and the balance it
   * reports is deliberately re-read under the lock before interest is charged on
   * it: between the scan and the posting the ratepayer may have paid, and
   * charging interest on money already received is the one error in this method
   * a ratepayer will ring up about.
   */
  async runInterest(council: string, user: string | null, opts: { asAt?: string; preview?: boolean } = {}) {
    const asAt = opts.asAt || null;
    const s = (await this.tenant.query<InterestSettings>(council, `SELECT * FROM property.rates_settings WHERE id=1`))[0]
      || { interest_method: 'daily', interest_min_balance: 1, interest_grace_days: 0, default_interest_rate: 10.5 };
    const cy = (await this.tenant.query<{ id: string; interest_rate_percent: string | null; start_date: string | null }>(council,
      `SELECT id, interest_rate_percent, start_date FROM property.financial_year WHERE is_current LIMIT 1`))[0];
    const rate = Number(cy?.interest_rate_percent ?? s.default_interest_rate ?? 0);
    const grace = Number(s.interest_grace_days || 0);
    const minBal = Number(s.interest_min_balance || 0);
    const runDate = (await this.tenant.query<{ d: string }>(council, `SELECT COALESCE($1::date, current_date) AS d`, [asAt]))[0].d;

    const asmts = await this.tenant.query<InterestCandidate>(council,
      `SELECT ra.id, ra.balance, ra.interest_accrued_to,
              COALESCE((SELECT sum(ai.amount) FROM property.assessment_instalment ai
                        WHERE ai.assessment_id=ra.id AND ai.financial_year_id=$1
                          AND ai.due_date + ($2||' days')::interval > $3::date),0) AS future_instalments,
              (SELECT min(ai.due_date) FROM property.assessment_instalment ai
                 WHERE ai.assessment_id=ra.id AND ai.financial_year_id=$1
                   AND ai.due_date + ($2||' days')::interval <= $3::date) AS first_overdue
         FROM property.rate_assessment ra
        WHERE ra.status='active' AND ra.balance > 0`, [cy?.id || null, String(grace), runDate]);

    // Accrue from the later of (already-accrued-to) and (first overdue due date
    // + grace). For arrears-only assessments (carried-forward debt with no
    // current-year instalments, so no first_overdue) fall back to the current
    // financial year's start — the arrears are overdue from at least then —
    // rather than skipping them and never charging interest on aged debt.
    // The date arithmetic stays in SQL (`run` is the pool for a preview and the
    // assessment's own transaction when the interest is posted) rather than moving
    // to JavaScript, where a server in a different timezone shifts a day boundary.
    const accrueFrom = async (run: SqlRunner, accruedTo: string | null, firstOverdue: string | null) => (await run(
      `SELECT GREATEST(
                COALESCE($1::date, '1900-01-01'::date),
                COALESCE($2::date + ($3||' days')::interval, $5::date, $4::date)
              )::date AS f`, [accruedTo, firstOverdue, String(grace), runDate, cy?.start_date || null]))[0].f;

    /* INTEREST HOLDS (Lockhart demonstration, 12 November; migration 0468). A
       hold switches interest off on one assessment, or on every assessment, for
       a stated period: the days it covers are taken out of the days charged.
       accrued_to still moves to the run date, so a held day is never charged
       later either. With no holds the figure is exactly what it was. */
    const holds = await this.tenant.query<{ a: string | null; f: string; t: string }>(council,
      `SELECT assessment_id::text AS a, from_date::text AS f, to_date::text AS t FROM property.rate_interest_hold WHERE cancelled_at IS NULL`).catch(() => []);
    const dayNo = (v: any): number => {
      if (v instanceof Date) return Math.floor(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()) / 86400000);
      const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
      return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : Math.floor(new Date(v).getTime() / 86400000);
    };
    /** Days in (from, to] that a hold for this assessment (or for all) covers. */
    const heldDays = (assessmentId: string | undefined, from: any, to: any): number => {
      if (!holds.length || !assessmentId) return 0;
      const lo = dayNo(from) + 1, hi = dayNo(to);
      if (hi < lo) return 0;
      const covered = new Set<number>();
      for (const h of holds) {
        if (h.a && h.a !== assessmentId) continue;
        const a = Math.max(lo, dayNo(h.f)), b = Math.min(hi, dayNo(h.t));
        for (let d = a; d <= b; d++) covered.add(d);
      }
      return covered.size;
    };

    /** The figures for one assessment, or null when nothing is due on it. */
    const figures = (balance: number, futureInstalments: number, from: string, base?: (overdue: number) => number, assessmentId?: string) => {
      const overdue = round2(Math.max(0, balance - futureInstalments));
      if (overdue < minBal) return null;
      const days = Math.floor((new Date(runDate).getTime() - new Date(from).getTime()) / 86400000) - heldDays(assessmentId, from, runDate);
      if (days <= 0) return null;
      const on = base ? base(overdue) : overdue;
      const interest = s.interest_method === 'monthly'
        ? round2(on * rate / 100 / 12 * (days / 30))
        : round2(on * rate / 100 * (days / 365));
      if (interest <= 0) return null;
      return { overdue, days, interest };
    };

    const onPool: SqlRunner = (text, params) => this.tenant.query<{ f: string }>(council, text, params as unknown[]);

    /* BY CHARGE TYPE (M06 WP01.11, migration 0363). When any charge is exempt
       or has its own rate, or the council has turned off interest on legal fees
       or on interest, the overdue amount is split before the rate is applied:
       the oldest buckets (arrears, other, interest, legal) are overdue first,
       and what is left overdue of this year's levy is shared across its charges
       by their net amount, each at its own rate (none if exempt). With none of
       those set, the figure is the one it always was. */
    const chargeTreat = await this.tenant.query<any>(council, `SELECT id, interest_exempt, interest_rate_percent FROM property.rate_charge WHERE interest_exempt OR interest_rate_percent IS NOT NULL`);
    const extra = (await this.tenant.query<any>(council, `SELECT interest_on_legal_fees, interest_on_interest FROM property.rates_settings WHERE id=1`))[0] || { interest_on_legal_fees: true, interest_on_interest: true };
    const landTreat = await this.tenant.query<any>(council, `SELECT id, interest_exempt, interest_rate_percent FROM property.land_charge_type WHERE interest_exempt OR interest_rate_percent IS NOT NULL`);
    const byType = chargeTreat.length > 0 || landTreat.length > 0 || extra.interest_on_legal_fees === false || extra.interest_on_interest === false;
    const landRate = new Map<string, number>(landTreat.map((t: any) => [t.id, t.interest_exempt ? 0 : Number(t.interest_rate_percent)]));
    const treat = new Map<string, number>(chargeTreat.map((t: any) => [t.id, t.interest_exempt ? 0 : Number(t.interest_rate_percent)]));
    /** The rate-weighted overdue amount: the overdue amount the year's rate applies to, once each part has its own rate. */
    const weighted = async (assessmentId: string, overdue: number): Promise<number> => {
      if (!byType || rate <= 0) return overdue;
      const a = await this.getAssessment(council, assessmentId);
      const out = Object.fromEntries(((a.balanceBreakdown?.buckets) || []).map((b: any) => [b.key, Math.max(0, Number(b.outstanding) || 0)]));
      let left = overdue, w = 0;
      const take = (amt: number, r: number) => { const t = Math.min(left, amt); left = round2(left - t); w += t * (r / rate); };
      take((out.arrears || 0) + (out.other || 0), rate);
      take(out.interest || 0, extra.interest_on_interest === false ? 0 : rate);
      take(out.legal || 0, extra.interest_on_legal_fees === false ? 0 : rate);
      /* One-off land charges (WP01.13): what is outstanding of them is shared
         across their types by the net amount raised, each at its own rate. */
      if ((out.land || 0) > 0 && left > 0) {
        const byLand = await this.tenant.query<any>(council,
          `SELECT land_charge_type_id AS t, sum(amount) AS net FROM property.assessment_transaction WHERE assessment_id=$1 AND txn_type='land_charge' GROUP BY 1 HAVING sum(amount) > 0`, [assessmentId]);
        const tot = byLand.reduce((x: number, y: any) => x + Number(y.net), 0);
        const t = Math.min(left, out.land); left = round2(left - t);
        if (tot > 0) for (const l of byLand) w += t * (Number(l.net) / tot) * ((landRate.has(l.t) ? landRate.get(l.t)! : rate) / rate);
        else w += t;
      }
      if (left > 0) {
        const cyCharges = await this.tenant.query<any>(council,
          `SELECT rate_charge_id, sum(amount - rebate_amount) AS net FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2 GROUP BY rate_charge_id HAVING sum(amount - rebate_amount) > 0`,
          [assessmentId, cy?.id || null]);
        const tot = cyCharges.reduce((t: number, x: any) => t + Number(x.net), 0);
        if (tot > 0) for (const ch of cyCharges) w += left * (Number(ch.net) / tot) * ((treat.has(ch.rate_charge_id) ? treat.get(ch.rate_charge_id)! : rate) / rate);
        else w += left;
      }
      return round2(w);
    };

    let charged = 0; let totalInterest = 0;
    const details: Array<{ assessmentId: string; overdue: number; days: number; interest: number }> = [];
    for (const a of asmts) {
      const pre = byType ? await weighted(a.id, round2(Math.max(0, Number(a.balance) - Number(a.future_instalments)))) : null;
      const baseFn = pre != null ? (overdue: number) => (overdue > 0 ? round2(pre * (overdue / Math.max(0.01, round2(Math.max(0, Number(a.balance) - Number(a.future_instalments)))))) : 0) : undefined;
      const f = opts.preview
        ? figures(Number(a.balance), Number(a.future_instalments), await accrueFrom(onPool, a.interest_accrued_to, a.first_overdue), baseFn, a.id)
        : await this.tenant.withUser(council, user, async (c) => {
          // Lock the assessment and re-read the two values the charge depends on.
          // `future_instalments` is not re-read: it only moves when the year is
          // levied or the instalment plan changes, neither of which happens while
          // a ratepayer is paying at the counter, and re-deriving it per
          // assessment would put the scan's work back inside the transaction.
          const now = (await c.query(`SELECT balance, interest_accrued_to FROM property.rate_assessment WHERE id=$1 FOR NO KEY UPDATE`, [a.id])).rows[0];
          if (!now) return null;
          const from = await accrueFrom((text, params) => c.query(text, params as unknown[]).then((r) => r.rows), now.interest_accrued_to, a.first_overdue);
          const fig = figures(Number(now.balance), Number(a.future_instalments), from, baseFn, a.id);
          if (!fig) return null;
          await c.query(
            `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, reason, effective_date, created_by)
             VALUES ($1,$2,'interest',$3,$4,$5,$6)`,
            [a.id, cy?.id || null, fig.interest, `Overdue interest @ ${rate}% to ${runDate}`, runDate, user]);
          await c.query(`UPDATE property.rate_assessment SET interest_accrued_to=$2 WHERE id=$1`, [a.id, runDate]);
          await this.recalcBalance(c, a.id);
          return fig;
        });
      if (!f) continue;
      details.push({ assessmentId: a.id, ...f });
      totalInterest += f.interest; charged++;
    }
    return { runDate, rate, method: s.interest_method, preview: !!opts.preview, assessmentsCharged: charged, totalInterest: round2(totalInterest), details: details.slice(0, 200) };
  }

  // ---- Assessments register (metadata-driven columns) ------------------------
  // Real/joined column values keyed by field code — the register can show any of
  // these (or any custom field) depending on the configured grid columns.
  private static readonly CORE_SQL: Record<string, string> = {
    assessment_number: 'ra.assessment_number',
    address: 'p.formatted_address',
    category: 'cat.name',
    ratepayer: 'cust.full_name',
    status: 'ra.status',
    balance: 'ra.balance',
    rateable_value: 'ra.rateable_value',
    effective_date: 'ra.effective_date',
  };

  async listAssessments(council: string, q: Record<string, string>, page = 1) {
    const size = 25; const off = (page - 1) * size;

    // The configured columns for the register (order, label, type, filterability)
    const columns = await this.tenant.query(council,
      `SELECT fd.code, COALESCE(gc.header_label, fd.form_label) AS label, fd.data_type_code AS type,
              gc.is_filterable AS filterable, gc.filter_operator AS "filterOp"
         FROM meta.grid_column gc
         JOIN meta.grid_view gv ON gv.id=gc.grid_view_id AND gv.code='ALL_ASSESSMENTS'
         JOIN meta.field_definition fd ON fd.id=gc.field_id
        ORDER BY gc.display_order`);

    // Build filters — core columns map to their SQL, everything else is treated
    // as a custom field held in custom_data.
    const where: string[] = []; const params: any[] = [];
    const add = (clause: string, val: any) => { params.push(val); where.push(clause.replace('$$', `$${params.length}`)); };
    for (const [key, raw] of Object.entries(q)) {
      const val = (raw ?? '').trim();
      if (!val || key === 'page') continue;
      const col = RatesService.CORE_SQL[key];
      if (key === 'status') add(`ra.status = $$`, val);
      else if (col && (key === 'balance' || key === 'rateable_value')) { if (!isNaN(Number(val))) add(`${col} >= $$`, Number(val)); }
      else if (col) add(`${col}::text ILIKE '%'||$$||'%'`, val);
      else add(`ra.custom_data->>'${key.replace(/[^a-z0-9_]/gi, '')}' ILIKE '%'||$$||'%'`, val);
    }
    const wsql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const from = `FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.rating_category cat ON cat.id=ra.rating_category_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id ${wsql}`;

    const raw = await this.tenant.query(council,
      `SELECT ra.id, ra.assessment_number, ra.status, ra.balance, ra.rateable_value, ra.effective_date,
              p.formatted_address AS address, cat.name AS category, cust.full_name AS ratepayer, ra.custom_data
         ${from} ORDER BY ra.assessment_number LIMIT ${size} OFFSET ${off}`, params);
    const cnt = await this.tenant.query<{ n: number }>(council, `SELECT count(*)::int AS n ${from}`, params);
    const total = Number(cnt[0]?.n ?? 0);

    // Flatten custom_data into each row so any custom column resolves by code.
    const rows = (raw as any[]).map((r) => {
      const { custom_data, effective_date, ...rest } = r;
      return { ...rest, effective_date: effective_date ? String(effective_date).slice(0, 10) : null, ...(custom_data || {}) };
    });
    return { columns, rows, total, page, totalPages: Math.max(1, Math.ceil(total / size)) };
  }

  async getAssessment(council: string, id: string) {
    const head = (await this.tenant.query(council,
      `SELECT ra.id, ra.assessment_number AS "assessmentNumber", ra.status, ra.rateable_value AS "rateableValue",
              ra.balance, ra.effective_date AS "effectiveDate", ra.notes, ra.custom_data AS "customData", ra.service_count AS "serviceCount",
              ra.property_id AS "propertyId", p.formatted_address AS "address", p.title_display AS "titleDisplay",
              ra.rating_category_id AS "ratingCategoryId", cat.name AS "category", cat.code AS "categoryCode",
              ra.ratepayer_customer_id AS "ratepayerId", cust.full_name AS "ratepayer", cust.customer_number AS "ratepayerNumber",
              ra.rebate_id AS "rebateId", reb.name AS "rebateName", reb.rebate_type AS "rebateType", reb.code AS "rebateCode",
              ra.instalment_plan_id AS "instalmentPlanId", COALESCE(ip.name, dip.name) AS "instalmentPlanName",
              ra.rating_zone_id AS "ratingZoneId", z.name AS "zone", z.code AS "zoneCode",
              ra.rateable, ra.exemption_scope AS "exemptionScope", ra.exemption_section AS "exemptionSection", ra.exemption_reason AS "exemptionReason", ra.exemption_date AS "exemptionDate",
              ra.postponement_value AS "postponementValue"
         FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.rating_category cat ON cat.id=ra.rating_category_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
         LEFT JOIN property.rate_rebate reb ON reb.id=ra.rebate_id
         LEFT JOIN property.instalment_plan ip ON ip.id=ra.instalment_plan_id
         LEFT JOIN property.instalment_plan dip ON dip.is_default AND ra.instalment_plan_id IS NULL
         LEFT JOIN property.rating_zone z ON z.id=ra.rating_zone_id
        WHERE ra.id=$1`, [id]))[0];
    if (!head) throw new NotFoundException('Assessment not found');

    // All properties on this assessment (a holding can carry several).
    const properties = await this.assessmentProperties(council, id);

    // Owners across EVERY linked property, de-duplicated per customer with the
    // list of properties they own on this assessment (all owners shown; the
    // assessment still nominates a single ratepayer for the notice).
    const ownerRows = await this.tenant.query<any>(council,
      `SELECT c.id AS "customerId", c.full_name AS "name", c.customer_number AS "number",
              r.is_primary AS "isPrimary", p.id AS "propertyId", p.formatted_address AS "address"
         FROM property.rate_assessment_property rap
         JOIN property.property p ON p.id=rap.property_id
         JOIN property.property_role r ON r.property_id=p.id AND r.role='owner' AND r.is_current
         JOIN property.customer c ON c.id=r.customer_id
        WHERE rap.assessment_id=$1
        ORDER BY r.is_primary DESC, c.full_name`, [id]);
    const ownerMap = new Map<string, any>();
    for (const o of ownerRows) {
      let e = ownerMap.get(o.customerId);
      if (!e) { e = { customerId: o.customerId, name: o.name, number: o.number, isPrimary: o.isPrimary, properties: [] }; ownerMap.set(o.customerId, e); }
      e.isPrimary = e.isPrimary || o.isPrimary;
      e.properties.push({ propertyId: o.propertyId, address: o.address });
    }
    const owners = Array.from(ownerMap.values());

    // Charges grouped by financial year (the multi-year history)
    const charges = await this.tenant.query(council,
      `SELECT fy.code AS "yearCode", fy.label AS "yearLabel", fy.is_current AS "isCurrent", fy.status AS "yearStatus",
              chg.name AS "chargeName", chg.code AS "chargeCode", chg.charge_kind AS "chargeKind",
              ac.value_used AS "valueUsed", ac.rate_in_dollar AS "rateInDollar", ac.base_amount AS "baseAmount",
              ac.minimum_applied AS "minimumApplied", ac.amount,
              ac.rebate_eligible AS "rebateEligible", ac.rebate_amount AS "rebateAmount",
              ac.capped, ac.uncapped_amount AS "uncappedAmount", ac.service_count AS "serviceCount"
         FROM property.assessment_charge ac
         JOIN property.financial_year fy ON fy.id=ac.financial_year_id
         JOIN property.rate_charge chg ON chg.id=ac.rate_charge_id
        WHERE ac.assessment_id=$1
        ORDER BY fy.code DESC, chg.sort_order`, [id]);

    // Fold into per-year groups (gross total, rebate, and net owing)
    const years: any[] = [];
    for (const ch of charges as any[]) {
      let y = years.find((x) => x.yearCode === ch.yearCode);
      if (!y) { y = { yearCode: ch.yearCode, yearLabel: ch.yearLabel, isCurrent: ch.isCurrent, yearStatus: ch.yearStatus, lines: [], total: 0, rebate: 0, net: 0 }; years.push(y); }
      const reb = Number(ch.rebateAmount || 0);
      y.lines.push({ chargeName: ch.chargeName, chargeCode: ch.chargeCode, chargeKind: ch.chargeKind, valueUsed: ch.valueUsed, rateInDollar: ch.rateInDollar, baseAmount: ch.baseAmount, minimumApplied: ch.minimumApplied, amount: Number(ch.amount), rebateEligible: ch.rebateEligible, rebateAmount: reb, capped: ch.capped, uncappedAmount: ch.uncappedAmount != null ? Number(ch.uncappedAmount) : null, serviceCount: ch.serviceCount != null ? Number(ch.serviceCount) : null });
      y.total += Number(ch.amount); y.rebate += reb; y.net += Number(ch.amount) - reb;
    }
    for (const y of years) { y.total = round2(y.total); y.rebate = round2(y.rebate); y.net = round2(y.net); }

    // Current-year instalment schedule with each instalment's live position:
    // paid, outstanding, status and the amount needed to bring the account up to
    // date at that instalment (reflects any random part-payments already made).
    const pos = await this.instalmentPosition(council, id);
    const todayStr = new Date().toISOString().slice(0, 10);
    const instalments = pos.instalments.map((i: any) => ({ ...i, yearCode: pos.yearCode, isDue: String(i.dueDate).slice(0, 10) <= todayStr }));
    const dueToDate = round2(instalments.filter((i: any) => i.isDue).reduce((s: number, i: any) => s + Number(i.amount), 0));
    const nextInstalment = instalments.find((i: any) => !i.isDue) || null;
    const instalmentSummary = { levy: pos.levy, paid: pos.paid, outstanding: pos.outstanding, credit: pos.credit, count: pos.numberOfInstalments };

    // Structured balance breakdown — split the single balance into the NSW
    // balance fields (current / arrears / interest / legal / other), applying
    // payments & write-offs across them as a waterfall in the configured order.
    const balanceBreakdown = await this.balanceBreakdown(council, id, years);

    // Dated arrears carried forward at End-of-Year (drives recovery aging).
    const arrears = await this.tenant.query(council,
      `SELECT origin_year_code AS "yearCode", due_date AS "dueDate", amount
         FROM property.assessment_arrears WHERE assessment_id=$1 ORDER BY due_date`, [id]);

    // Active direct debit / payment arrangement (if any).
    const arrangement = (await this.tenant.query(council,
      `SELECT id, kind, status, amount, frequency, next_due_date AS "nextDueDate", target_amount AS "targetAmount",
              paid_to_date AS "paidToDate", missed_count AS "missedCount", bank_account_masked AS "bankAccountMasked",
              bank_bsb AS "bankBsb", reference
         FROM property.payment_arrangement WHERE assessment_id=$1 AND status IN ('active','defaulted') ORDER BY created_at DESC LIMIT 1`, [id]))[0] || null;

    // Postponed rates still active (s585) + any open hardship application.
    const postponements = await this.tenant.query(council,
      `SELECT year_code AS "yearCode", postponed_amount AS "postponedAmount", status, raised_date AS "raisedDate"
         FROM property.assessment_postponement WHERE assessment_id=$1 AND status='active' ORDER BY raised_date`, [id]);
    const postponedTotal = (postponements as any[]).reduce((s, p) => s + Number(p.postponedAmount), 0);
    const hardship = (await this.tenant.query(council,
      `SELECT id, relief_type AS "reliefType", status, amount, applied_date AS "appliedDate"
         FROM property.hardship_application WHERE assessment_id=$1 ORDER BY applied_date DESC LIMIT 1`, [id]))[0] || null;

    return { ...head, properties, owners, years, instalments, instalmentDueToDate: dueToDate, nextInstalment, instalmentSummary, balanceBreakdown, arrears, arrangement,
             postponements, postponedTotal: round2(postponedTotal), hardship };
  }

  /**
   * Per-instalment position for an assessment × year. Payments for the year are
   * allocated across the instalments oldest-first, so a ratepayer can pay the
   * whole notice, pay each instalment, or pay any random amount — whatever they
   * pay reduces the earliest unpaid instalment(s) and the remainder is carried
   * onto the next instalment. For each instalment we return how much has been
   * paid against it, what's still outstanding, and `amountDueNow` — the amount
   * needed to bring the account up to that instalment's due date (arrears from
   * earlier instalments + this instalment, less everything paid so far).
   */
  async instalmentPosition(council: string, assessmentId: string, yearId?: string) {
    const fy = (yearId
      ? await this.tenant.query<any>(council, `SELECT id, code, label FROM property.financial_year WHERE id=$1`, [yearId])
      : await this.tenant.query<any>(council, `SELECT id, code, label FROM property.financial_year WHERE is_current LIMIT 1`))[0];
    if (!fy) return { yearId: null, yearCode: null, yearLabel: null, instalments: [], numberOfInstalments: 0, levy: 0, paid: 0, outstanding: 0, credit: 0 };
    const insts = await this.tenant.query<any>(council,
      `SELECT seq, due_date AS "dueDate", amount FROM property.assessment_instalment
        WHERE assessment_id=$1 AND financial_year_id=$2 ORDER BY seq`, [assessmentId, fy.id]);
    const levy = round2(insts.reduce((s: number, i: any) => s + Number(i.amount), 0));
    // total credited toward THIS year's rates (payments + write-offs + adjustments,
    // net of any refunds) — interest is excluded, it isn't part of the instalments.
    const red = Number((await this.tenant.query<any>(council,
      `SELECT COALESCE(-sum(amount),0) AS v FROM property.assessment_transaction
        WHERE assessment_id=$1 AND financial_year_id=$2 AND txn_type IN ('payment','writeoff','adjustment','refund')`, [assessmentId, fy.id]))[0].v);
    const paid = Math.max(0, round2(red));
    const today = new Date().toISOString().slice(0, 10);
    let remaining = paid, cum = 0;
    const rows = insts.map((it: any) => {
      const amt = round2(Number(it.amount));
      const alloc = round2(Math.max(0, Math.min(amt, remaining)));
      remaining = round2(remaining - alloc);
      cum = round2(cum + amt);
      const outstanding = round2(amt - alloc);
      const amountDueNow = round2(Math.max(0, cum - paid));      // bring-up-to-date through this instalment
      const arrearsBefore = round2(Math.max(0, amountDueNow - outstanding)); // unpaid earlier instalments
      const dueStr = String(it.dueDate).slice(0, 10);
      const status = outstanding <= 0.005 ? 'paid' : (dueStr < today ? 'overdue' : (alloc > 0.005 ? 'part' : 'due'));
      return { seq: it.seq, dueDate: it.dueDate, amount: amt, paid: alloc, outstanding, arrearsBefore, amountDueNow, status };
    });
    return {
      yearId: fy.id, yearCode: fy.code, yearLabel: fy.label,
      instalments: rows, numberOfInstalments: rows.length,
      levy, paid: round2(Math.min(paid, levy)), outstanding: round2(Math.max(0, levy - paid)), credit: round2(Math.max(0, paid - levy)),
    };
  }

  // ---- Assessment ↔ properties (a holding can carry several properties) -----
  /** Every property linked to an assessment, with that property's owners. */
  async assessmentProperties(council: string, assessmentId: string) {
    const props = await this.tenant.query<any>(council,
      `SELECT p.id AS "propertyId", p.formatted_address AS "address", p.title_display AS "titleDisplay",
              p.property_number AS "propertyNumber", rap.is_primary AS "isPrimary",
              (SELECT COALESCE(v.land_value, 0) FROM property.valuation v
                 WHERE v.property_id=p.id AND v.is_current ORDER BY v.effective_date DESC NULLS LAST LIMIT 1) AS "landValue"
         FROM property.rate_assessment_property rap
         JOIN property.property p ON p.id=rap.property_id
        WHERE rap.assessment_id=$1
        ORDER BY rap.is_primary DESC, p.formatted_address`, [assessmentId]);
    for (const pr of props) {
      pr.owners = await this.tenant.query(council,
        `SELECT c.id AS "customerId", c.full_name AS "name", c.customer_number AS "number", r.is_primary AS "isPrimary"
           FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id
          WHERE r.property_id=$1 AND r.role='owner' AND r.is_current ORDER BY r.is_primary DESC`, [pr.propertyId]);
    }
    return props;
  }

  /** Link a property to an assessment (optionally making it the primary). */
  async linkProperty(council: string, userId: string | null, assessmentId: string, propertyId: string, makePrimary = false) {
    if (!propertyId) throw new BadRequestException('Choose a property to link');
    return this.tenant.withUser(council, userId, async (c) => {
      const ra = (await c.query(`SELECT id, property_id FROM property.rate_assessment WHERE id=$1`, [assessmentId])).rows[0];
      if (!ra) throw new NotFoundException('Assessment not found');
      const prop = (await c.query(`SELECT id FROM property.property WHERE id=$1`, [propertyId])).rows[0];
      if (!prop) throw new NotFoundException('Property not found');
      if (makePrimary || !ra.property_id) {
        // primary change flows through rate_assessment.property_id (trigger keeps the junction in step)
        await c.query(`UPDATE property.rate_assessment SET property_id=$2, updated_at=now() WHERE id=$1`, [assessmentId, propertyId]);
      } else {
        await c.query(
          `INSERT INTO property.rate_assessment_property (assessment_id, property_id, is_primary)
           VALUES ($1,$2,false) ON CONFLICT (assessment_id, property_id) DO NOTHING`, [assessmentId, propertyId]);
      }
      return { linked: propertyId };
    });
  }

  /** Make an already-linked property the primary property of the assessment. */
  async setPrimaryProperty(council: string, userId: string | null, assessmentId: string, propertyId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const link = (await c.query(`SELECT 1 FROM property.rate_assessment_property WHERE assessment_id=$1 AND property_id=$2`, [assessmentId, propertyId])).rows[0];
      if (!link) throw new BadRequestException('That property is not linked to this assessment');
      await c.query(`UPDATE property.rate_assessment SET property_id=$2, updated_at=now() WHERE id=$1`, [assessmentId, propertyId]);
      return { primary: propertyId };
    });
  }

  /** Remove a property from an assessment. The primary can't be removed while
   *  other properties remain (promote another first); the last property stays. */
  async unlinkProperty(council: string, userId: string | null, assessmentId: string, propertyId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const links = (await c.query(`SELECT property_id, is_primary FROM property.rate_assessment_property WHERE assessment_id=$1`, [assessmentId])).rows;
      if (links.length <= 1) throw new BadRequestException('An assessment must keep at least one property');
      const target = links.find((l) => l.property_id === propertyId);
      if (!target) throw new BadRequestException('That property is not linked to this assessment');
      if (target.is_primary) throw new BadRequestException('Set another property as primary before removing this one');
      await c.query(`DELETE FROM property.rate_assessment_property WHERE assessment_id=$1 AND property_id=$2`, [assessmentId, propertyId]);
      return { unlinked: propertyId };
    });
  }

  /** Sum of the current land valuations across every linked property — the
   *  helper an officer can use to set the holding's rateable value. */
  async valuationSum(council: string, assessmentId: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT COALESCE(SUM(lv.land_value), 0) AS total, count(*)::int AS properties
         FROM property.rate_assessment_property rap
         LEFT JOIN LATERAL (SELECT v.land_value FROM property.valuation v
                        WHERE v.property_id=rap.property_id AND v.is_current
                        ORDER BY v.effective_date DESC NULLS LAST LIMIT 1) lv ON true
        WHERE rap.assessment_id=$1`, [assessmentId]))[0];
    return { total: round2(Number(r?.total || 0)), properties: Number(r?.properties || 0) };
  }

  /** Property search for linking to an assessment (id + address + number). */
  async searchLinkProperties(council: string, q: string) {
    q = (q || '').trim();
    if (q.length < 2) return [];
    return this.tenant.query(council,
      `SELECT p.id, p.property_number AS "propertyNumber", p.formatted_address AS "address"
         FROM property.property p
        WHERE p.status='active' AND (p.formatted_address ILIKE '%'||$1||'%' OR p.property_number ILIKE '%'||$1||'%')
        ORDER BY p.formatted_address LIMIT 15`, [q]);
  }

  /** Compute the structured balance breakdown for an assessment. The gross
   *  buckets (current levy, arrears, interest, legal fees, other) come from the
   *  charges + ledger; payments/write-offs/negative adjustments are allocated
   *  across them as a waterfall in the council's configured order. The result
   *  reconciles exactly to the assessment's balance. */
  private async balanceBreakdown(council: string, id: string, years: any[]) {
    const balance = Number((await this.tenant.query<{ b: number }>(council, `SELECT COALESCE(balance,0) AS b FROM property.rate_assessment WHERE id=$1`, [id]))[0]?.b || 0);
    // Current-year levy (net of rebate) is the only charge stream carried in the balance.
    const current = round2((years.find((y) => y.isCurrent)?.net) ?? 0);
    // Ledger: sum by type.
    const txns = await this.tenant.query<{ txn_type: string; total: number }>(council,
      `SELECT txn_type, COALESCE(sum(amount),0) AS total FROM property.assessment_transaction WHERE assessment_id=$1 GROUP BY txn_type`, [id]);
    const by: Record<string, number> = {};
    for (const t of txns as any[]) by[t.txn_type] = Number(t.total);
    const interest = round2(by['interest'] || 0);                         // positive
    const legal = round2(by['legal_fee'] || 0);                            // positive
    const land = round2(Math.max(0, by['land_charge'] || 0));             // one-off land charges, net of reversals (WP01.13)
    const posAdj = round2(Math.max(0, by['adjustment'] || 0));
    const negAdj = round2(Math.max(0, -(by['adjustment'] || 0)));
    const other = round2((by['refund'] || 0) + posAdj);                    // refunds + positive adjustments
    // Credits reduce the balance: payments + write-offs + negative adjustments.
    let credits = round2(Math.abs(by['payment'] || 0) + Math.abs(by['writeoff'] || 0) + negAdj);
    // Arrears = the real dated amounts carried forward at End-of-Year.
    const arrears = round2(Number((await this.tenant.query<{ a: number }>(council, `SELECT COALESCE(sum(amount),0) AS a FROM property.assessment_arrears WHERE assessment_id=$1`, [id]))[0]?.a || 0));

    const gross: Record<string, number> = { interest, legal, land, arrears, current, other };
    const s = (await this.tenant.query<{ payment_allocation: string }>(council, `SELECT payment_allocation FROM property.rates_settings WHERE id=1`))[0];
    const order = (s?.payment_allocation || 'interest,legal,arrears,current').split(',').map((x) => x.trim()).filter((x) => gross[x] != null);
    for (const k of ['interest', 'legal', 'land', 'arrears', 'current', 'other']) if (!order.includes(k)) order.push(k);

    const buckets: Array<{ key: string; label: string; gross: number; outstanding: number }> = [];
    const labels: Record<string, string> = { current: 'Current levy', arrears: 'Arrears', interest: 'Interest', legal: 'Legal fees', land: 'One-off land charges', other: 'Other' };
    for (const k of order) {
      const g = round2(gross[k] || 0);
      const applied = round2(Math.min(g, credits));
      credits = round2(credits - applied);
      buckets.push({ key: k, label: labels[k], gross: g, outstanding: round2(g - applied) });
    }
    const totalOutstanding = round2(buckets.reduce((sm, b) => sm + b.outstanding, 0));
    return { buckets: buckets.filter((b) => b.gross !== 0 || b.outstanding !== 0), totalOutstanding, creditBalance: round2(credits), allocationOrder: order };
  }

  /**
   * Get the assessment for a property, creating one on first access if the
   * property does not have one yet (every rateable property has an assessment).
   *
   * ---- WHY THERE IS A LOCK ROUND IT ----------------------------------------
   *
   * This reads like a GET and it is one, but on first access it MINTS A RATE
   * ASSESSMENT NUMBER, and `property.rate_assessment` has no unique index on
   * `property_id` to fall back on. The check and the insert were two statements
   * on two different connections, so two callers that arrive together both see
   * nothing and both insert: the property ends up with two assessments, two
   * assessment numbers out of the sequence, and a rates screen that has to pick
   * one. Two callers arriving together is not exotic here — it is one officer
   * with the property open in two tabs, a browser prefetching a link, or a
   * double-click on the Rates tab.
   *
   * The whole thing now happens in ONE transaction behind a transaction-scoped
   * advisory lock keyed on the property, so the second caller waits, re-reads
   * inside the lock, and gets the row the first one made. The fast path is still
   * a single SELECT that takes no lock at all, because the overwhelming case is
   * an assessment that already exists.
   */
  async assessmentForProperty(council: string, user: string | null, propertyId: string) {
    const existing = (await this.tenant.query<{ id: string }>(council,
      `SELECT id FROM property.rate_assessment WHERE property_id=$1 ORDER BY created_at LIMIT 1`, [propertyId]))[0];
    if (existing) return { id: existing.id };
    return this.tenant.withUser(council, user, async (c) => {
      // Keyed on the property so two different properties never wait on each
      // other, and transaction-scoped so it is released by the COMMIT whatever
      // happens inside.
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('rate_assessment_for_property'), hashtext($1))`, [propertyId]);
      const again = (await c.query(
        `SELECT id FROM property.rate_assessment WHERE property_id=$1 ORDER BY created_at LIMIT 1`, [propertyId])).rows[0];
      if (again) return { id: again.id };
      const num = (await c.query(`SELECT property.formatted_number('assessment', meta.next_sequence_value('RATE_ASSESSMENT_NUMBER')::text) AS v`)).rows[0].v;
      const owner = (await c.query(
        `SELECT customer_id FROM property.property_role WHERE property_id=$1 AND role='owner' AND is_current ORDER BY is_primary DESC LIMIT 1`, [propertyId])).rows[0];
      const ins = await c.query(
        `INSERT INTO property.rate_assessment (assessment_number, property_id, ratepayer_customer_id, status, effective_date, balance)
         VALUES ($1,$2,$3,'active',current_date,0) RETURNING id`, [num, propertyId, owner?.customer_id || null]);
      return { id: ins.rows[0].id, created: true };
    });
  }

  async createAssessment(council: string, user: string | null, dto: any) {
    if (!dto.propertyId) throw new BadRequestException('Choose a property for this assessment');
    return this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT property.formatted_number('assessment', meta.next_sequence_value('RATE_ASSESSMENT_NUMBER')::text) AS v`)).rows[0].v;
      const catCode = dto.ratingCategoryId
        ? (await c.query(`SELECT code FROM property.rating_category WHERE id=$1`, [dto.ratingCategoryId])).rows[0]?.code
        : null;
      const ins = await c.query(
        `INSERT INTO property.rate_assessment (assessment_number, property_id, ratepayer_customer_id, rating_category_id, rating_category, rateable_value, status, effective_date, notes, rebate_id, instalment_plan_id, service_count, rating_zone_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [num, dto.propertyId, dto.ratepayerId || null, dto.ratingCategoryId || null, catCode, num2(dto.rateableValue), dto.status || 'active', dto.effectiveDate || null, dto.notes || null, dto.rebateId || null, dto.instalmentPlanId || null, Math.max(1, Number(dto.serviceCount || 1)), dto.ratingZoneId || null]);
      return { id: ins.rows[0].id, assessmentNumber: num };
    }).then(async (r) => { await this.applyCustom(council, user, r.id, dto.customData); return r; });
  }

  async updateAssessment(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const catCode = dto.ratingCategoryId
        ? (await c.query(`SELECT code FROM property.rating_category WHERE id=$1`, [dto.ratingCategoryId])).rows[0]?.code
        : null;
      /* A SAVE THAT DOES NOT MENTION A FIELD LEAVES IT ALONE, the same rule the
         service request save follows, and here for a more expensive reason.
         Only `rating_category` was guarded; the rest were written from
         `dto.x || null`. There IS a shipped partial caller: the cog-menu
         "Cancel assessment" / "Reactivate assessment" action on the rates screen
         sends six fields and none of these four. So cancelling a pensioner's
         assessment on settlement and reactivating it a week later silently
         removed their s575 rebate, reverted the instalment plan to the default,
         dropped a three-service assessment to ONE (because
         `Number(undefined || 1)` is 1) and cleared the rating zone.
         And it was not latent damage waiting for a levy: the three lines below
         immediately re-apply the rebate, regenerate the instalments and re-net
         the balance, so the rebate amounts were zeroed and the balance moved up
         on the spot, and the next notice billed the person for a rebate they
         were entitled to. Nothing on any screen said it had gone.
         `status` is guarded for its own reason: defaulting an omitted key to
         'active' would silently reactivate an assessment the reconciliation had
         closed. */
      const said = (k: string) => dto[k] !== undefined;
      const r = await c.query(
        `UPDATE property.rate_assessment
            SET ratepayer_customer_id=CASE WHEN $13 THEN $2 ELSE ratepayer_customer_id END,
                rating_category_id=CASE WHEN $14 THEN $3 ELSE rating_category_id END,
                rating_category=COALESCE($4, rating_category),
                rateable_value=CASE WHEN $15 THEN $5 ELSE rateable_value END,
                status=CASE WHEN $16 THEN $6 ELSE status END,
                effective_date=CASE WHEN $17 THEN $7 ELSE effective_date END,
                notes=CASE WHEN $18 THEN $8 ELSE notes END,
                rebate_id=CASE WHEN $19 THEN $9 ELSE rebate_id END,
                instalment_plan_id=CASE WHEN $20 THEN $10 ELSE instalment_plan_id END,
                service_count=CASE WHEN $21 THEN $11 ELSE service_count END,
                rating_zone_id=CASE WHEN $22 THEN $12 ELSE rating_zone_id END
          WHERE id=$1 RETURNING id`,
        [id, dto.ratepayerId || null, dto.ratingCategoryId || null, catCode, num2(dto.rateableValue),
         dto.status || 'active', dto.effectiveDate || null, dto.notes || null, dto.rebateId || null,
         dto.instalmentPlanId || null, Math.max(1, Number(dto.serviceCount || 1)), dto.ratingZoneId || null,
         said('ratepayerId'), said('ratingCategoryId'), said('rateableValue'), said('status'),
         said('effectiveDate'), said('notes'), said('rebateId'), said('instalmentPlanId'),
         said('serviceCount'), said('ratingZoneId')]);
      if (!r.rowCount) throw new NotFoundException('Assessment not found');
      // Re-apply the (possibly changed/removed) rebate to the current year, regenerate instalments, and re-net the balance.
      const cy = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      if (cy) { await this.applyRebateForYear(c, id, cy.id); await this.generateInstalments(c, id, cy.id); await this.recalcBalance(c, id); }
      return { id };
    }).then(async (r) => { await this.applyCustom(council, user, id, dto.customData); return r; });
  }

  /* =========================================================================
   * THE ANNUAL LEVY — "making of the rate", as a RUN.
   *
   * This was one synchronous HTTP request wrapped in ONE transaction. Measured
   * on 40,000 assessments raising 96,000 charge lines:
   *
   *     first raise of a year          11.99 s   136,000 audit rows   +133 MB
   *     re-raise of the same year      12.23 s   192,000 audit rows   +233 MB
   *
   * against PG_STATEMENT_TIMEOUT_MS of 30,000. A metropolitan Sydney council is
   * two and a half times that size, which puts its ANNUAL LEVY at the timeout —
   * and when it goes, it goes half way through charging people money, with
   * nothing anywhere recording how far it got.
   *
   * So the levy is now a RUN (property.levy_run, migration 0267): a row that
   * exists before any money moves, carrying who asked for it, which year, which
   * stage it is in, where in the roll it has got to, what it has raised so far,
   * and what failed. The work happens in BOUNDED CHUNKS, each in its own short
   * transaction, and it is RESUMABLE — restarting cannot double-charge anybody,
   * because the deduplication is a unique constraint on the charge rows rather
   * than a counter in a process that has just been killed.
   *
   * ---- THE TRANSACTION RULE, WHICH THIS PATH USED TO BREAK ------------------
   *
   * `TenantService.withUser` opens a NEW CONNECTION and a NEW TRANSACTION.
   * Calling one from inside another commits independently and leaves the outer
   * connection idle in a transaction, where PG_IDLE_TX_MS kills it — the exact
   * bug the direct debit run in this file was restructured to remove. So this
   * follows the same shape as that one, deliberately:
   *
   *     read outside the transaction, write the run row BEFORE money moves,
   *     one transaction per chunk, and accumulate the counts in the loop rather
   *     than inferring them afterwards.
   *
   * Nothing here opens a `withUser` from inside another.
   *
   * ---- TWO DOORS, AND WHY BOTH ---------------------------------------------
   *
   * `startLevyRun` enqueues and returns immediately with a run id the screen can
   * poll — that is the door a large council should use, and it is what the
   * `rates.levy` queue handler drives.
   *
   * `levyRun` — the endpoint that already existed — drives the SAME engine to
   * completion inside the request and returns the same fields it always has. It
   * is kept because the staff web app and five self-test suites await the
   * result, and changing the shape of that response is not this change's to
   * make. It is no longer the dangerous thing it was: it is chunked, it is
   * resumable, and if it is cut off the run row says where it stopped and
   * pressing the button again resumes rather than restarts.
   * ======================================================================= */

  /** Assessments raised per transaction. 2,000 is about 4,800 charge rows and
   *  measured at well under a second, which keeps every statement an order of
   *  magnitude away from the 30 s ceiling even on a council three times this
   *  size. */
  private static readonly LEVY_CHUNK = Number(process.env.LEVY_CHUNK ?? 2000);
  /** Rows deleted per transaction when a year is cleared before re-raising. */
  private static readonly LEVY_CLEAR_CHUNK = Number(process.env.LEVY_CLEAR_CHUNK ?? 20000);
  /** Assessments re-balanced per transaction in the finishing stage. */
  private static readonly LEVY_BALANCE_CHUNK = Number(process.env.LEVY_BALANCE_CHUNK ?? 5000);
  /** How long one queued pass works before handing the queue back. Nothing about
   *  a levy is urgent to the second, and a worker that holds a job for twelve
   *  seconds is a worker that is not sending anybody's notifications. */
  private static readonly LEVY_PASS_MS = Number(process.env.LEVY_PASS_MS ?? 5000);
  static readonly LEVY_QUEUE = 'rates.levy';

  /** A `{ query }` shaped runner over the pool, so the helpers that take a
   *  transaction client can also be used on reads outside one. */
  private pooled(council: string) {
    return { query: async (text: string, params?: any[]) => ({ rows: await this.tenant.query<any>(council, text, params ?? []) }) };
  }

  /** The run as a screen (or a self-test) wants to read it. */
  private shapeLevyRun(r: any) {
    const levied = Number(r.total_levied || 0);
    const rebates = Number(r.total_rebates || 0);
    return {
      runId: r.id as string,
      state: r.state as string,
      financialYearId: r.financial_year_id as string,
      yearCode: r.year_code as string,
      requestedAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at,
      totalAssessments: Number(r.total_assessments || 0),
      assessmentsProcessed: Number(r.processed || 0),
      chargesRaised: Number(r.charges_raised || 0),
      clearedRows: Number(r.cleared_rows || 0),
      balancesUpdated: Number(r.balances_updated || 0),
      totalLevied: round2(levied),
      totalRebates: round2(rebates),
      netLevied: round2(levied - rebates),
      chargesCapped: Number(r.charges_capped || 0),
      ratePeg: r.rate_peg != null ? Number(r.rate_peg) : null,
      skippedNoConfig: Number(r.skipped_no_config || 0),
      exemptAssessments: Number(r.exempt_assessments || 0),
      totalPostponed: round2(Number(r.total_postponed || 0)),
      remaining: Math.max(0, Number(r.total_assessments || 0) - Number(r.processed || 0)),
      failed: r.state === 'failed',
      lastError: r.last_error ?? null,
      failures: r.failures ?? [],
    };
  }

  /** Progress, for the screen to poll. */
  async levyRunStatus(council: string, runId: string) {
    const r = (await this.tenant.query<any>(council, `SELECT * FROM property.levy_run WHERE id=$1`, [runId]))[0];
    if (!r) throw new NotFoundException('Levy run not found');
    return this.shapeLevyRun(r);
  }

  /** The register of levy runs — the last hundred makings of the rate. */
  async listLevyRuns(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT lr.*, u.display_name AS requested_by_name
         FROM property.levy_run lr
         LEFT JOIN platform.app_user u ON u.id = lr.requested_by
        ORDER BY lr.created_at DESC LIMIT 100`);
    return rows.map((r) => ({ ...this.shapeLevyRun(r), requestedBy: r.requested_by_name ?? null }));
  }

  /**
   * Create (or pick up) the run for a year. Everything that can be refused is
   * refused HERE, in the request, where the operator is still looking at the
   * screen — a levy with no rate configuration must not become a failed job
   * discovered tomorrow.
   */
  private async openLevyRun(council: string, user: string | null, financialYearId: string) {
    if (!financialYearId) throw new BadRequestException('Choose a financial year to run');
    const p = this.pooled(council);
    const yr = (await p.query(`SELECT code FROM property.financial_year WHERE id=$1`, [financialYearId])).rows[0];
    if (!yr) throw new NotFoundException('Financial year not found');
    refusePastYear(await yearStanding(p, financialYearId));
    const cfgN = (await p.query(`SELECT count(*)::int AS n FROM property.rate_config WHERE financial_year_id=$1`, [financialYearId])).rows[0].n;
    if (!cfgN) throw new BadRequestException('No rate configuration for this year — set the rates under Rates Configuration first');

    /* An active run for this year already exists: RESUME it rather than start a
     * rival to it. uq_levy_run_active would refuse the insert anyway; saying so
     * in words, and handing back the run that is already going, is what the
     * operator who pressed the button twice actually wants. */
    const live = (await p.query(
      `SELECT * FROM property.levy_run
        WHERE financial_year_id=$1 AND state IN ('queued','clearing','raising','finishing')`, [financialYearId])).rows[0];
    if (live) return { row: live, resumed: true };

    const row = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.levy_run (financial_year_id, year_code, state, requested_by, rate_peg)
       SELECT $1, $2, 'queued', $3, fy.rate_peg_percent FROM property.financial_year fy WHERE fy.id=$1
       RETURNING *`, [financialYearId, yr.code, user])).rows[0]);
    return { row, resumed: false };
  }

  /**
   * Start a levy and RETURN. The work is done by the `rates.levy` queue.
   *
   * This is the door a council of any size should use: the response is the run
   * id and its first progress reading, and the screen polls
   * GET /api/rates/levy-runs/:id until `state` is 'done' or 'failed'.
   */
  async startLevyRun(council: string, user: string | null, financialYearId: string) {
    const { row, resumed } = await this.openLevyRun(council, user, financialYearId);
    /* The dedupe key is the RUN, not the year, so a resumed run cannot stack up
     * a second chain of passes behind the one already draining it. */
    const { id } = await this.jobs.enqueue(council, RatesService.LEVY_QUEUE, { runId: row.id, userId: user ?? null },
      { maxAttempts: 3, priority: 20, dedupeKey: `levy:${row.id}`, userId: user ?? null });
    if (id) await this.tenant.query(council, `UPDATE property.levy_run SET job_id=$2 WHERE id=$1`, [row.id, id]);
    return { ...this.shapeLevyRun(row), queued: true, resumed };
  }

  /**
   * Levy run — raise (or re-raise) a whole financial year's charges across every
   * active assessment (LG Act "making of the rate"). Idempotent per year:
   * existing charges for that year are replaced.
   *
   * Drives the run to completion in the request, for the callers that expect the
   * totals in the response. The work itself is the same bounded, resumable,
   * run-registered engine `startLevyRun` queues.
   */
  async levyRun(council: string, user: string | null, financialYearId: string) {
    const { row } = await this.openLevyRun(council, user, financialYearId);
    // No time budget: this driver runs the passes back to back until the run is
    // finished. Each pass is still many short transactions, so nothing here
    // holds a lock or a statement for more than a chunk.
    for (;;) {
      const r = await this.levyPass(council, user, row.id, Infinity);
      if (r.state === 'done' || r.state === 'failed' || r.state === 'cancelled') {
        const fin = await this.levyRunStatus(council, row.id);
        if (fin.failed) throw new BadRequestException(`The levy run stopped: ${fin.lastError || 'unknown error'}`);
        return { ...fin, yearCode: fin.yearCode };
      }
    }
  }

  /**
   * One pass of the engine: work until `budgetMs` is spent, then say where it
   * got to. Called by the queue handler (which self-enqueues while there is more
   * to do) and by `levyRun` (which loops).
   *
   * EVERY write below happens inside `withUser`, one chunk at a time, and
   * nothing opens a second `withUser` inside one.
   */
  private async levyPass(council: string, user: string | null, runId: string, budgetMs: number): Promise<{ state: string }> {
    const started = Date.now();
    const p = this.pooled(council);
    const spent = () => Date.now() - started > budgetMs;

    const reload = async () => (await p.query(`SELECT * FROM property.levy_run WHERE id=$1`, [runId])).rows[0];
    let run = await reload();
    if (!run) throw new NotFoundException('Levy run not found');
    if (['done', 'failed', 'cancelled'].includes(run.state)) return { state: run.state };

    const fyId: string = run.financial_year_id;

    /* The stage transitions are written in their OWN transactions, without the
     * bulk-run flag, so each of them lands in the audit log as a record of the
     * run. The chunks between them are suppressed — see migration 0267. */
    const setStage = async (state: string, patch: Record<string, any> = {}) => {
      const cols = Object.keys(patch);
      const sets = ['state=$2', 'cursor_assessment_id=NULL', ...cols.map((c, i) => `${c}=$${i + 3}`)];
      await this.tenant.withUser(council, user, async (c) => {
        await c.query(`UPDATE property.levy_run SET ${sets.join(', ')} WHERE id=$1`,
          [runId, state, ...cols.map((k) => patch[k])]);
      });
      run = await reload();
    };

    try {
      // ---- stage: queued → clearing -------------------------------------
      if (run.state === 'queued') {
        const total = (await p.query(
          `SELECT count(*)::int AS n FROM property.rate_assessment
            WHERE status='active' AND rating_category_id IS NOT NULL`)).rows[0].n;
        await setStage('clearing', { started_at: new Date(), total_assessments: total });
      }

      // ---- stage: clearing ------------------------------------------------
      /* The year is emptied before it is re-raised, because a levy REPLACES a
       * year rather than adding to it — an assessment that has since been made
       * non-rateable, or had its category removed, must not keep last run's
       * charge. It was one DELETE of 96,000 rows (3.5 s, and 96,000 audit rows);
       * it is now bounded chunks, each its own transaction.
       *
       * THE YEAR IS NOT THE LEVY'S TO EMPTY. `is_supplementary = false` is the
       * whole of what a levy replaces, and this statement was missing it while
       * every other path in this file had it — reverseLevy, both single
       * assessment re-raises, the raising stage's own skip predicate, and
       * uq_assessment_charge_levy itself, whose comment in 0267 says supplementary
       * charges "are not part of the levy's replacement set".
       *
       * So the run deleted every s.519 supplementary charge for the year and
       * never put one back, because bulkInsertCharges only ever writes
       * non-supplementary rows. A council that raised a pro-rata charge for a
       * subdivision or a new dwelling in January and then re-made the rate lost
       * that revenue off the ratepayer's balance, with nothing to say it had been
       * there. Measured verbatim against the scale database: one supplementary
       * charge inserted, this statement run, DELETE included it, supplementary
       * rows for the year 1 -> 0.
       *
       * The unfiltered delete predates the run, but 0267 made it permanent. The
       * clearing stage now commits in chunks and the catch below deliberately
       * does NOT roll back, so where an aborted single-transaction levy used to
       * put the supplementary charges back, a cancelled or failed run now
       * destroys them for good.
       *
       * The filter is free. One 20,000 row clearing chunk against a year holding
       * 96,000 charges on the scale database: 910 ms unfiltered, 905 ms with the
       * filter, same plan (bitmap scan on idx_assessment_charge_year). It is a
       * recheck on a boolean already in the heap tuple being deleted. */
      while (run.state === 'clearing') {
        if (spent()) return { state: run.state };
        const n = await this.levyChunkTx(council, user, runId, async (c) => {
          const del = await c.query(
            `WITH doomed AS (SELECT id FROM property.assessment_charge
                              WHERE financial_year_id=$1 AND is_supplementary = false LIMIT $2)
             DELETE FROM property.assessment_charge ac USING doomed WHERE ac.id = doomed.id`,
            [fyId, RatesService.LEVY_CLEAR_CHUNK]);
          const rows = del.rowCount || 0;
          if (rows) await c.query(`UPDATE property.levy_run SET cleared_rows = cleared_rows + $2 WHERE id=$1`, [runId, rows]);
          return rows;
        });
        if (!n) {
          // Postponements are per assessment rather than per charge, so there are
          // at most as many as there are assessments and one statement is right.
          await this.levyChunkTx(council, user, runId, async (c) => {
            await c.query(`DELETE FROM property.assessment_postponement WHERE financial_year_id=$1 AND status='active'`, [fyId]);
            return 0;
          });
          await setStage('raising');
        } else {
          run = await reload();
        }
      }

      // ---- stage: raising ---------------------------------------------------
      if (run.state === 'raising') {
        // Read ONCE per pass, outside every transaction: the year's configuration
        // and its rate peg do not change while a levy is running.
        const cfgs = (await p.query(
          `SELECT rc.*, ch.calc_method AS charge_calc_method, ch.charge_kind AS charge_kind_code FROM property.rate_config rc
             JOIN property.rate_charge ch ON ch.id=rc.rate_charge_id WHERE rc.financial_year_id=$1`, [fyId])).rows;
        const byCat: Record<string, any[]> = {};
        for (const cfg of cfgs) (byCat[cfg.rating_category_id] ||= []).push(cfg);
        const cap = await this.yearCapContext(p, fyId);
        /* The year's ESL categories (WA, migration 0359), read once like the configuration. */
        const eslMap = new Map<string, any>((await p.query(`SELECT * FROM property.esl_category WHERE financial_year_id=$1`, [fyId])).rows.map((e: any) => [e.code, e]));

        for (;;) {
          if (spent()) return { state: 'raising' };
          run = await reload();
          if (run.state !== 'raising') break;

          /* The next chunk of the roll. Two independent guards, and both are
           * needed: the CURSOR gives progress and termination (an assessment
           * that raises nothing at all — fully exempt land — still advances it),
           * and the NOT EXISTS makes double-charging impossible even if the
           * cursor is stale because a chunk committed and the process died
           * before its progress did. */
          const asmts = (await p.query(
            `SELECT ra.id, ra.rating_category_id, ra.rating_zone_id, ra.rateable_value, ra.service_count,
                    ra.rateable, ra.exemption_scope, ra.postponement_value, ra.part_exempt_percent, ra.esl_category_code, ra.esl_uv_class,
                    (SELECT v.annual_value FROM property.valuation v WHERE v.property_id=ra.property_id AND v.is_current ORDER BY v.effective_date DESC NULLS LAST LIMIT 1) AS grv,
                    (SELECT v.land_value FROM property.valuation v WHERE v.property_id=ra.property_id AND v.is_current ORDER BY v.effective_date DESC NULLS LAST LIMIT 1) AS uv
               FROM property.rate_assessment ra
              WHERE ra.status='active' AND ra.rating_category_id IS NOT NULL
                AND ($1::uuid IS NULL OR ra.id > $1)
                AND NOT EXISTS (SELECT 1 FROM property.assessment_charge ac
                                 WHERE ac.assessment_id = ra.id AND ac.financial_year_id = $2
                                   AND ac.is_supplementary = false)
              ORDER BY ra.id LIMIT $3`,
            [run.cursor_assessment_id, fyId, RatesService.LEVY_CHUNK])).rows;

          if (!asmts.length) { await setStage('finishing'); break; }

          /* The prior year's charges for THESE assessments only, for the rate
           * peg cap. The synchronous version loaded the whole prior year into a
           * Map — 96,000 rows and about 10 MB of JavaScript — which cannot be
           * done once per chunk. Restricted to the chunk it is an indexed read
           * of a few thousand rows through uq_assessment_charge_levy. */
          const priorMap = new Map<string, number>();
          if (cap.priorYearId) {
            const ids = asmts.map((a: any) => a.id);
            for (const r of (await p.query(
              `SELECT assessment_id, rate_charge_id, amount FROM property.assessment_charge
                WHERE financial_year_id=$1 AND assessment_id = ANY($2::uuid[])`, [cap.priorYearId, ids])).rows) {
              priorMap.set(`${r.assessment_id}:${r.rate_charge_id}`, Number(r.amount));
            }
          }

          // The arithmetic, outside any transaction — it touches no database.
          const C: any = { aid: [], cid: [], cat: [], vu: [], rid: [], base: [], minA: [], amt: [], reb: [], cap: [], unc: [], svc: [], detail: [] };
          const P: any = { aid: [], amt: [] };
          let processed = 0, lines = 0, total = 0, skipped = 0, cappedCount = 0, exemptCount = 0, postponedTotal = 0;
          for (const a of asmts) {
            const list = resolveZoneConfigs(byCat[a.rating_category_id] || [], a.rating_zone_id);
            a.esl = a.esl_category_code ? eslMap.get(a.esl_category_code) || null : null;
            processed++;
            if (!list.length) { skipped++; continue; }
            const cr = this.computeChargeRows(a, list, cap, priorMap);
            if (a.rateable === false) exemptCount++;
            total += cr.raised; cappedCount += cr.capped; postponedTotal += cr.postponedTotal; lines += cr.rows.length;
            for (const r of cr.rows) {
              C.aid.push(a.id); C.cid.push(r.rate_charge_id); C.cat.push(a.rating_category_id); C.vu.push(r.value_used);
              C.rid.push(r.rate_in_dollar); C.base.push(r.base_amount); C.minA.push(r.minimum_applied); C.amt.push(r.amount);
              C.reb.push(r.rebate_eligible); C.cap.push(r.capped); C.unc.push(r.uncapped_amount); C.svc.push(r.service_count); C.detail.push(r.calc_detail);
            }
            if (cr.postponedTotal > 0) { P.aid.push(a.id); P.amt.push(round2(cr.postponedTotal)); }
          }
          const lastId = asmts[asmts.length - 1].id;

          // One transaction: the charges, the postponements and the progress
          // commit together, so the cursor can never be ahead of the money.
          await this.levyChunkTx(council, user, runId, async (c) => {
            await this.bulkInsertCharges(c, fyId, C);
            if (P.aid.length) {
              await c.query(
                `INSERT INTO property.assessment_postponement (assessment_id, financial_year_id, year_code, postponed_amount, status, created_by)
                 SELECT u.aid, $2, $3, u.amt, 'active', $4 FROM unnest($1::uuid[], $5::numeric[]) AS u(aid, amt)
                 ON CONFLICT (assessment_id, financial_year_id) DO UPDATE SET postponed_amount=EXCLUDED.postponed_amount, year_code=EXCLUDED.year_code, status='active', resolved_date=NULL`,
                [P.aid, fyId, run.year_code, user, P.amt]);
            }
            await c.query(
              `UPDATE property.levy_run
                  SET cursor_assessment_id=$2,
                      processed = processed + $3, charges_raised = charges_raised + $4,
                      total_levied = total_levied + $5, charges_capped = charges_capped + $6,
                      exempt_assessments = exempt_assessments + $7, skipped_no_config = skipped_no_config + $8,
                      total_postponed = total_postponed + $9
                WHERE id=$1`,
              [runId, lastId, processed, lines, round2(total), cappedCount, exemptCount, skipped, round2(postponedTotal)]);
            return lines;
          });
        }
      }

      // ---- stage: finishing -------------------------------------------------
      run = await reload();
      if (run.state === 'finishing') {
        /* Rebates and instalments are whole-year passes and both are already
         * set-based and measured in hundreds of milliseconds (36 ms and 231 ms
         * at 40,000 assessments), so each gets one transaction rather than being
         * cut up for the sake of it. Both are idempotent: the rebate pass
         * rewrites the three rebate columns from the charge rows, and the
         * instalment pass deletes the year's instalments before regenerating
         * them — so a finishing stage that is retried produces the same numbers.
         */
        if (Number(run.total_rebates || 0) === 0) {
          const rebateTotal = await this.levyChunkTx(council, user, runId, async (c) => {
            const t = await this.applyRebatesBatch(c, fyId, true);
            await this.generateInstalmentsBatch(c, fyId);
            return t;
          });
          await this.tenant.withUser(council, user, async (c) => {
            await c.query(`UPDATE property.levy_run SET total_rebates=$2 WHERE id=$1`, [runId, round2(rebateTotal)]);
          });
          run = await reload();
        }

        /* THE CLOSING BALANCE REFRESH, BOUNDED.
         *
         * This was one statement: three aggregates over the whole of
         * assessment_charge, assessment_arrears and assessment_transaction,
         * joined to the whole roll. 4,271 ms at 40,000 assessments, and it grows
         * with every year of history the council keeps, not with the size of the
         * levy. Restricted to a chunk of the roll the three aggregates become
         * indexed lookups, and no statement is longer than a chunk.
         *
         * The charge aggregate is deliberately NOT filtered on is_supplementary:
         * a s.519 charge is money the ratepayer owes, so it has to be in the
         * closing balance. That was always right here; what was wrong was the
         * clearing stage above deleting the row it was summing. */
        for (;;) {
          if (spent()) return { state: 'finishing' };
          run = await reload();
          const ids = (await p.query(
            `SELECT id FROM property.rate_assessment
              WHERE ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT $2`,
            [run.cursor_assessment_id, RatesService.LEVY_BALANCE_CHUNK])).rows.map((r: any) => r.id);
          if (!ids.length) break;
          const last = ids[ids.length - 1];
          await this.levyChunkTx(council, user, runId, async (c) => {
            const upd = await c.query(
              `WITH tgt AS (SELECT unnest($1::uuid[]) AS id),
                    ch AS (SELECT ac.assessment_id AS aid, sum(ac.amount - ac.rebate_amount) AS amt
                             FROM property.assessment_charge ac
                             JOIN property.financial_year f ON f.id = ac.financial_year_id AND f.is_current
                            WHERE ac.assessment_id IN (SELECT id FROM tgt) GROUP BY 1),
                    arr AS (SELECT aa.assessment_id AS aid, sum(aa.amount) AS amt
                              FROM property.assessment_arrears aa
                             WHERE aa.assessment_id IN (SELECT id FROM tgt) GROUP BY 1),
                    txn AS (SELECT t.assessment_id AS aid, sum(t.amount) AS amt
                              FROM property.assessment_transaction t
                             WHERE t.assessment_id IN (SELECT id FROM tgt) GROUP BY 1),
                    want AS (SELECT tgt.id, COALESCE(ch.amt,0) + COALESCE(arr.amt,0) + COALESCE(txn.amt,0) AS bal
                               FROM tgt
                               LEFT JOIN ch  ON ch.aid  = tgt.id
                               LEFT JOIN arr ON arr.aid = tgt.id
                               LEFT JOIN txn ON txn.aid = tgt.id)
               UPDATE property.rate_assessment ra SET balance = want.bal
                 FROM want
                WHERE ra.id = want.id AND ra.balance IS DISTINCT FROM want.bal`, [ids]);
            await c.query(
              `UPDATE property.levy_run SET cursor_assessment_id=$2, balances_updated = balances_updated + $3 WHERE id=$1`,
              [runId, last, upd.rowCount || 0]);
            return upd.rowCount || 0;
          });
        }

        await this.writeLevyRunAudit(council, user, runId);
        await setStage('done', { finished_at: new Date() });
        return { state: 'done' };
      }

      run = await reload();
      return { state: run.state };
    } catch (e: any) {
      const msg = String(e?.message || e).slice(0, 2000);
      /* A failure stops the run and says where. It is NOT rolled back: every
       * chunk that committed raised charges that are correct, and throwing them
       * away would mean the recovery from a transient fault was to redo work
       * that was already right. The run row names the stage and the cursor, so
       * the next attempt starts from there. */
      await this.tenant.withUser(council, user, async (c) => {
        await c.query(
          `UPDATE property.levy_run
              SET state='failed', finished_at=now(), last_error=$2,
                  failures = failures || jsonb_build_array(jsonb_build_object(
                    'at', now(), 'stage', state, 'afterAssessmentId', cursor_assessment_id, 'error', $2))
            WHERE id=$1`, [runId, msg]);
      }).catch(() => { /* the original error is the one worth raising */ });
      throw e;
    }
  }

  /**
   * One chunk, one transaction, with the per-row audit triggers muted for the
   * duration of it.
   *
   * `app.bulk_run` is SET LOCAL, so it lasts exactly as long as this transaction
   * and cannot leak to the next statement or to the pooled connection's next
   * borrower. See migration 0267 for what this gives up (a 1.2 KB before-and-
   * after copy of each of 192,000 charge rows) and what it does not (the charge
   * row itself, which is the actual answer to "why was this assessment charged
   * this amount", and which is never deleted while the year stands).
   */
  private levyChunkTx<T>(council: string, user: string | null, runId: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query('SELECT set_config($1, $2, true)', ['app.bulk_run', `levy:${runId}`]);
      return fn(c);
    });
  }

  /**
   * The audit record for the whole run.
   *
   * property.levy_run has its own audit trigger, so the run and every stage
   * change are already in the log. This adds one row per TABLE the run wrote to,
   * so that somebody searching the audit log for `assessment_charge` over the
   * levy weekend finds a record that says what happened and where to read it,
   * rather than silence.
   */
  private async writeLevyRunAudit(council: string, user: string | null, runId: string) {
    await this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT * FROM property.levy_run WHERE id=$1`, [runId])).rows[0];
      if (!r) return;
      const note = (table: string, n: number, what: string) => ({
        levyRunId: runId, financialYear: r.year_code, table, rowsAffected: n,
        note: `${what} Written by levy run ${runId} ("making of the rate" for ${r.year_code}); `
          + 'the per-row audit was suppressed for the run and the run register (property.levy_run) '
          + 'carries who ran it, its totals and its failures. The charge rows themselves are the '
          + 'record of what each assessment was charged and why.',
      });
      const rows: Array<[string, any]> = [
        ['assessment_charge', note('property.assessment_charge', Number(r.charges_raised || 0), `${r.charges_raised} charge lines raised, ${r.cleared_rows} cleared first.`)],
        ['assessment_instalment', note('property.assessment_instalment', Number(r.processed || 0), 'Instalments regenerated for the year.')],
        ['rate_assessment', note('property.rate_assessment', Number(r.balances_updated || 0), `${r.balances_updated} closing balances moved.`)],
      ];
      for (const [table, data] of rows) {
        await c.query(
          `INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, changed_by, new_data)
           VALUES ('property', $1, $2, 'update', $3, $4::jsonb)`,
          [table, runId, user, JSON.stringify(data)]);
      }
    });
  }

  /** Reverse a levy — remove the levy charges raised for a financial year (the
   *  ordinary rate + levies; supplementary charges are left in place) and
   *  recompute balances. For authorised users; every change is audited. */
  async reverseLevy(council: string, user: string | null, financialYearId: string) {
    if (!financialYearId) throw new BadRequestException('Choose a financial year');
    return this.tenant.withUser(council, user, async (c) => {
      const yr = (await c.query(`SELECT code FROM property.financial_year WHERE id=$1`, [financialYearId])).rows[0];
      if (!yr) throw new NotFoundException('Financial year not found');
      const del = await c.query(`DELETE FROM property.assessment_charge WHERE financial_year_id=$1 AND is_supplementary=false`, [financialYearId]);
      await c.query(
        `UPDATE property.rate_assessment ra SET balance =
           COALESCE((SELECT sum(ac.amount - ac.rebate_amount) FROM property.assessment_charge ac
                       JOIN property.financial_year f ON f.id=ac.financial_year_id AND f.is_current
                      WHERE ac.assessment_id=ra.id),0)
         + COALESCE((SELECT sum(aa.amount) FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id),0)
       + COALESCE((SELECT sum(t.amount) FROM property.assessment_transaction t WHERE t.assessment_id=ra.id),0)`);
      return { yearCode: yr.code, chargesReversed: del.rowCount };
    });
  }

  /**
   * Assessments in arrears.
   *
   * BOUNDED, and the totals are counted rather than summed from the page.
   *
   * This had no limit and no pagination, so opening the screen shipped the whole
   * arrears roll to the browser: measured at forty thousand rows and 6.8 MB of
   * JSON on a council of that size, every time the screen was opened, on a
   * council WAN. The query itself was only 52 ms; the cost was transfer, parse
   * and render.
   *
   * The total and the count are computed in the database over the WHOLE set, not
   * reduced from the rows that came back, because a total that silently means
   * "of the first five hundred" on a screen headed Arrears is worse than no
   * total at all.
   */
  async arrears(council: string, opts: { limit?: number } = {}) {
    const lim = Math.min(Math.max(Number(opts.limit) || 500, 1), 2000);
    const rows = await this.tenant.query(council,
      `SELECT ra.id, ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address",
              cat.name AS "category", cust.full_name AS "ratepayer", ra.balance
         FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.rating_category cat ON cat.id=ra.rating_category_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
        WHERE ra.balance > 0 AND ra.status='active'
        ORDER BY ra.balance DESC LIMIT ${lim}`);
    const [agg] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(balance),0) AS total
         FROM property.rate_assessment WHERE balance > 0 AND status='active'`);
    const count = Number(agg?.n || 0);
    return {
      rows,
      count,
      shown: rows.length,
      truncated: count > rows.length,
      totalOutstanding: round2(Number(agg?.total || 0)),
    };
  }

  /** Revenue-by-category + outstanding summary for a financial year. */
  async reportSummary(council: string, yearId: string) {
    const byCategory = await this.tenant.query(council,
      `SELECT cat.name AS "category", count(DISTINCT ac.assessment_id)::int AS "assessments", COALESCE(sum(ac.amount),0) AS "levied"
         FROM property.assessment_charge ac
         JOIN property.rating_category cat ON cat.id=ac.rating_category_id
        WHERE ac.financial_year_id=$1 GROUP BY cat.name ORDER BY "levied" DESC`, [yearId]);
    const byCharge = await this.tenant.query(council,
      `SELECT chg.name AS "charge", COALESCE(sum(ac.amount),0) AS "levied"
         FROM property.assessment_charge ac
         JOIN property.rate_charge chg ON chg.id=ac.rate_charge_id
        WHERE ac.financial_year_id=$1 GROUP BY chg.name ORDER BY "levied" DESC`, [yearId]);
    const totalLevied = (byCategory as any[]).reduce((s, r) => s + Number(r.levied), 0);
    const reb = await this.tenant.query<{ total: number; gov: number; council: number }>(council,
      `SELECT COALESCE(sum(rebate_amount),0) AS total, COALESCE(sum(rebate_gov),0) AS gov, COALESCE(sum(rebate_council),0) AS council
         FROM property.assessment_charge WHERE financial_year_id=$1`, [yearId]);
    const totalRebates = round2(Number(reb[0]?.total ?? 0));
    const out = await this.tenant.query<{ o: number }>(council, `SELECT COALESCE(sum(balance),0) AS o FROM property.rate_assessment WHERE status='active'`);
    return { byCategory, byCharge, totalLevied: round2(totalLevied), totalRebates,
             rebateGov: round2(Number(reb[0]?.gov ?? 0)), rebateCouncil: round2(Number(reb[0]?.council ?? 0)),
             netLevied: round2(totalLevied - totalRebates), totalOutstanding: round2(Number(out[0]?.o ?? 0)) };
  }

  /** Lightweight counts for the workspace tab badges. */
  async counts(council: string) {
    const r = await this.tenant.query<{ assessments: number; arrears: number }>(council,
      `SELECT (SELECT count(*) FROM property.rate_assessment)::int AS assessments,
              (SELECT count(*) FROM property.rate_assessment WHERE balance > 0 AND status='active')::int AS arrears`);
    return { assessments: Number(r[0]?.assessments ?? 0), arrears: Number(r[0]?.arrears ?? 0) };
  }

  /**
   * Compute and insert the charge lines for one assessment × year, honouring rate
   * exemptions (s555/s556) and postponement (s585). Shared by the levy run and
   * the single-assessment raise so both behave identically. Returns the amount
   * raised, how many charges were capped, and the postponed amount (if any).
   */
  private async raiseAssessmentCharges(
    c: any, user: string | null, a: any, list: any[], cap: { peg: number | null },
    priorMap: Map<string, number>, financialYearId: string, yearCode: string,
  ): Promise<{ raised: number; capped: number; postponed: number }> {
    /* `is_supplementary = false` for the same reason as the levy's clearing
     * stage: re-raising the ordinary rate for one assessment replaces the levy
     * charges, and a s.519 supplementary charge is not one of them. Without it,
     * an officer correcting a single assessment's category silently wiped that
     * ratepayer's pro-rata interim charge. This is the single-assessment twin of
     * the levy defect, and the two are fixed together so they cannot drift. */
    await c.query(`DELETE FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2 AND is_supplementary = false`, [a.id, financialYearId]);
    await c.query(`DELETE FROM property.assessment_postponement WHERE assessment_id=$1 AND financial_year_id=$2 AND status='active'`, [a.id, financialYearId]);
    const { rows, raised, capped, postponedTotal } = this.computeChargeRows(a, list, cap, priorMap);
    for (const r of rows) {
      await c.query(
        `INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, rating_category_id, value_used, rate_in_dollar, base_amount, minimum_applied, amount, rebate_eligible, capped, uncapped_amount, service_count, calc_detail)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [a.id, financialYearId, r.rate_charge_id, a.rating_category_id, r.value_used, r.rate_in_dollar, r.base_amount, r.minimum_applied, r.amount, r.rebate_eligible, r.capped, r.uncapped_amount, r.service_count, r.calc_detail]);
    }
    if (postponedTotal > 0) {
      await c.query(
        `INSERT INTO property.assessment_postponement (assessment_id, financial_year_id, year_code, postponed_amount, status, created_by)
         VALUES ($1,$2,$3,$4,'active',$5)
         ON CONFLICT (assessment_id, financial_year_id) DO UPDATE SET postponed_amount=EXCLUDED.postponed_amount, year_code=EXCLUDED.year_code, status='active', resolved_date=NULL`,
        [a.id, financialYearId, yearCode, round2(postponedTotal), user]);
    }
    return { raised: round2(raised), capped, postponed: round2(postponedTotal) };
  }

  /**
   * Pure charge calculation for one assessment against its resolved rules —
   * NO database access. Returns the charge rows to insert plus the raised /
   * capped / postponed totals. Shared by the single-assessment raise and the
   * bulk levy so both compute identically; the levy uses this to build one
   * set-based insert instead of a query per charge (see levyRun).
   */
  private computeChargeRows(a: any, list: any[], cap: { peg: number | null }, priorMap: Map<string, number>) {
    const exempt = a.rateable === false;
    const scope = a.exemption_scope || 'all';
    const rows: any[] = [];
    if (exempt && scope === 'all') return { rows, raised: 0, capped: 0, postponedTotal: 0 };
    /* PART OF THE LAND EXEMPT (Lockhart demonstration; migration 0468): land
       under a conservation agreement, or any other part the council records,
       is taken out of the value an ad valorem rate is charged on. Unset, the
       value is the rateable value, as it always was. */
    const partShare = Number(a.part_exempt_percent) > 0 && Number(a.part_exempt_percent) < 100 ? 1 - Number(a.part_exempt_percent) / 100 : 1;
    const scaled = (v: number) => (partShare === 1 ? v : round2(v * partShare));
    const value = scaled(Number(a.rateable_value || 0));
    const postVal = a.postponement_value != null && a.postponement_value !== '' ? Number(a.postponement_value) : null;
    const services = Math.max(1, Number(a.service_count || 1));
    let raised = 0, capped = 0, postponedTotal = 0;
    /* WA (M06): a GRV or UV basis rates on the current valuation's annual value
       or land value. Every other basis is the assessment's rateable value, as it
       always was. */
    const valueFor = (cfg: any) => cfg.value_basis === 'grv' ? scaled(Number(a.grv || 0)) : cfg.value_basis === 'uv' ? scaled(Number(a.uv || 0)) : value;
    for (const cfg of list) {
      if (exempt && scope === 'ordinary' && cfg.ad_valorem) continue;   // s556 — exempt from ordinary rate only
      let amount: number; let minApplied = false; let svcUsed: number | null = null; let postponed = 0; let valueUsed: number | null = null;
      if (cfg.charge_kind_code === 'esl') {
        /* THE WA EMERGENCY SERVICES LEVY (migration 0359). A property rated on UV
           pays its ESL category's fixed UV charge (the mining figure where it is
           in the mining class); otherwise it is the category's rate on GRV,
           between its minimum and maximum. No category, no ESL line. */
        const e = a.esl;
        if (!e) continue;
        const uvRated = list.some((c: any) => c.ad_valorem && c.value_basis === 'uv');
        if (uvRated) amount = round2(Number((a.esl_uv_class === 'mining' && e.uv_mining_fixed != null ? e.uv_mining_fixed : e.uv_fixed) || 0));
        else {
          const g = Number(a.grv || 0); valueUsed = g;
          amount = round2(g * Number(e.grv_rate || 0));
          if (e.grv_minimum != null && amount < Number(e.grv_minimum)) { amount = Number(e.grv_minimum); minApplied = true; }
          if (e.grv_maximum != null && amount > Number(e.grv_maximum)) amount = Number(e.grv_maximum);
        }
        if (amount <= 0) continue;
        rows.push({
          rate_charge_id: cfg.rate_charge_id, value_used: valueUsed, rate_in_dollar: uvRated ? null : e.grv_rate, base_amount: null,
          minimum_applied: minApplied, amount, rebate_eligible: false, capped: false, uncapped_amount: null, service_count: null,
          calc_detail: JSON.stringify({ method: 'esl', category: e.code, basis: uvRated ? 'uv' : 'grv', minimum: e.grv_minimum, maximum: e.grv_maximum, uvClass: uvRated ? (a.esl_uv_class || 'rural') : undefined }),
        });
        raised += amount;
        continue;
      }
      if (cfg.charge_calc_method === 'per_service') {
        svcUsed = services; amount = round2(Number(cfg.fixed_amount || 0) * services);
      } else if (cfg.ad_valorem) {
        const rate = Number(cfg.rate_in_dollar || 0), base = Number(cfg.base_amount || 0), min = cfg.minimum_amount != null ? Number(cfg.minimum_amount) : null;
        const charge = (v: number) => { let amt = round2(v * rate + base); let mA = false; if (min != null && amt < min) { amt = min; mA = true; } return { amt, mA }; };
        const basisValue = valueFor(cfg);
        const fullR = charge(basisValue);
        if (postVal != null && postVal < basisValue && !['grv', 'uv'].includes(cfg.value_basis)) {
          const payR = charge(postVal);
          amount = payR.amt; minApplied = payR.mA; postponed = round2(Math.max(0, fullR.amt - payR.amt)); valueUsed = postVal;
        } else { amount = fullR.amt; minApplied = fullR.mA; valueUsed = basisValue; }
      } else amount = Number(cfg.fixed_amount || 0);
      const capRes = cfg.cap_eligible ? this.capCharge(amount, priorMap.get(`${a.id}:${cfg.rate_charge_id}`), cap.peg) : { amount, capped: false, uncapped: null };
      amount = capRes.amount; if (capRes.capped) capped++;
      rows.push({
        rate_charge_id: cfg.rate_charge_id, value_used: valueUsed, rate_in_dollar: cfg.rate_in_dollar, base_amount: cfg.base_amount,
        minimum_applied: minApplied, amount, rebate_eligible: !!cfg.rebate_eligible, capped: capRes.capped, uncapped_amount: capRes.uncapped, service_count: svcUsed,
        calc_detail: JSON.stringify({ method: cfg.charge_calc_method === 'per_service' ? 'per_service' : (cfg.ad_valorem ? 'ad_valorem' : 'fixed'), minimum: cfg.minimum_amount, fixed: cfg.fixed_amount, services: svcUsed, capped: capRes.capped, postponed: postponed || undefined }),
      });
      raised += amount; postponedTotal += postponed;
    }
    return { rows, raised: round2(raised), capped, postponedTotal: round2(postponedTotal) };
  }

  /** Insert accumulated charge rows for a levy in one set-based statement per
   *  chunk (unnest of column arrays) instead of a query per charge. */
  private async bulkInsertCharges(c: any, financialYearId: string, C: any) {
    const n = C.aid.length; if (!n) return;
    const CHUNK = 5000;
    for (let i = 0; i < n; i += CHUNK) {
      const s = (arr: any[]) => arr.slice(i, i + CHUNK);
      await c.query(
        `INSERT INTO property.assessment_charge
           (assessment_id, financial_year_id, rate_charge_id, rating_category_id, value_used, rate_in_dollar, base_amount, minimum_applied, amount, rebate_eligible, capped, uncapped_amount, service_count, calc_detail)
         SELECT aid, $2, cid, cat, vu, rid, base, mina, amt, reb, cap, unc, svc, detail::jsonb
           FROM unnest($1::uuid[], $3::uuid[], $4::uuid[], $5::numeric[], $6::numeric[], $7::numeric[], $8::boolean[], $9::numeric[], $10::boolean[], $11::boolean[], $12::numeric[], $13::int[], $14::text[])
             AS u(aid, cid, cat, vu, rid, base, mina, amt, reb, cap, unc, svc, detail)
         /* THE UPSERT IS THE RESUMABILITY, and it is why 0267 made
            (assessment_id, financial_year_id, rate_charge_id) unique for
            non-supplementary charges. A levy pass that is retried - after a
            worker was killed, or because an operator pressed the button while a
            queued pass was still draining the same run - RECOMPUTES the charge
            and replaces it, rather than either raising it twice or being
            silently skipped with yesterday's amount still standing. The rebate
            columns are reset here for the same reason: applyRebatesBatch is told
            to skip its blanket clear on the levy path because these rows are
            freshly written, and an upserted row has to be as fresh as an
            inserted one or a re-run would keep last run's rebate against this
            run's charge. */
         ON CONFLICT (assessment_id, financial_year_id, rate_charge_id) WHERE is_supplementary = false
         DO UPDATE SET rating_category_id = EXCLUDED.rating_category_id, value_used = EXCLUDED.value_used,
                       rate_in_dollar = EXCLUDED.rate_in_dollar, base_amount = EXCLUDED.base_amount,
                       minimum_applied = EXCLUDED.minimum_applied, amount = EXCLUDED.amount,
                       rebate_eligible = EXCLUDED.rebate_eligible, capped = EXCLUDED.capped,
                       uncapped_amount = EXCLUDED.uncapped_amount, service_count = EXCLUDED.service_count,
                       calc_detail = EXCLUDED.calc_detail, raised_at = now(),
                       rebate_amount = 0, rebate_gov = 0, rebate_council = 0`,
        [s(C.aid), financialYearId, s(C.cid), s(C.cat), s(C.vu), s(C.rid), s(C.base), s(C.minA), s(C.amt), s(C.reb), s(C.cap), s(C.unc), s(C.svc), s(C.detail)]);
    }
  }

  /** Apply rebates for every rebated assessment in a year in a few set-based
   *  queries (was ~7 per assessment). Identical distribution algorithm to the
   *  single-assessment path. Returns the total rebate applied. */
  private async applyRebatesBatch(c: any, financialYearId: string, skipClear = false): Promise<number> {
    // In the levy path the charges were just re-inserted fresh (rebate columns
    // default to 0), so the blanket clear is redundant — skip it there.
    //
    // Supplementary charges now SURVIVE the clearing stage, so they are the one
    // set of rows on the levy path that were not freshly written and would keep
    // a stale rebate. They cannot: rebate_eligible defaults to false and
    // raiseSupplementary never sets it, so the SELECT below can never return a
    // supplementary line and its rebate columns are 0 for the row's whole life.
    // If a supplementary charge is ever made rebate-eligible, this skip has to
    // become a clear scoped to is_supplementary.
    if (!skipClear) await c.query(`UPDATE property.assessment_charge SET rebate_amount=0, rebate_gov=0, rebate_council=0 WHERE financial_year_id=$1`, [financialYearId]);
    const rows = (await c.query(
      `SELECT ac.id, ac.assessment_id, ac.amount, r.calc_basis, r.percent, r.flat_amount, r.max_amount, r.government_share_percent
         FROM property.assessment_charge ac
         JOIN property.rate_assessment ra ON ra.id=ac.assessment_id
         JOIN property.rate_rebate r ON r.id=ra.rebate_id AND r.is_active
        WHERE ac.financial_year_id=$1 AND ac.rebate_eligible=true AND ac.amount>0
        ORDER BY ac.assessment_id, ac.id`, [financialYearId])).rows;
    if (!rows.length) return 0;
    const byAsmt = new Map<string, any[]>();
    for (const r of rows) { let g = byAsmt.get(r.assessment_id); if (!g) { g = []; byAsmt.set(r.assessment_id, g); } g.push(r); }
    const ids: string[] = [], ras: number[] = [], govs: number[] = [], cous: number[] = [];
    let grand = 0;
    for (const lines of byAsmt.values()) {
      const eligibleGross = lines.reduce((s, l) => s + Number(l.amount), 0);
      if (eligibleGross <= 0) continue;
      const reb = lines[0];
      const pct = Number(reb.percent || 0), flat = Number(reb.flat_amount || 0);
      let total = reb.calc_basis === 'flat' ? flat : reb.calc_basis === 'combination' ? flat + eligibleGross * pct / 100 : eligibleGross * pct / 100;
      if (reb.max_amount != null) total = Math.min(total, Number(reb.max_amount));
      total = round2(Math.min(total, eligibleGross));
      if (total <= 0) continue;
      const govShare = Number(reb.government_share_percent || 0) / 100;
      let remaining = total;
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        const share = i === lines.length - 1 ? remaining : round2(total * (Number(l.amount) / eligibleGross));
        remaining = round2(remaining - share);
        const gov = round2(share * govShare); const council = round2(share - gov);
        ids.push(l.id); ras.push(share); govs.push(gov); cous.push(council);
      }
      grand += total;
    }
    if (ids.length) {
      await c.query(
        `UPDATE property.assessment_charge ac SET rebate_amount=u.ra, rebate_gov=u.g, rebate_council=u.co
           FROM unnest($1::uuid[], $2::numeric[], $3::numeric[], $4::numeric[]) AS u(id, ra, g, co)
          WHERE ac.id=u.id`, [ids, ras, govs, cous]);
    }
    return round2(grand);
  }

  /** Generate instalments for every assessment with a net levy in a year, in a
   *  few set-based queries. Identical amount/date algorithm to the single path. */
  private async generateInstalmentsBatch(c: any, financialYearId: string): Promise<void> {
    /* The instalment rebuild is the other thing the levy recomputes by year, and
     * here the absence of an is_supplementary filter is CORRECT and must stay:
     * the ratepayer owes a supplementary charge, so it belongs in the net the
     * instalments are cut from. The `nets` query below is deliberately unfiltered
     * for that reason, and it matches generateInstalments (the single-assessment
     * path), which sums the year's charges the same way. Deleting the year's
     * instalments is safe because they are wholly derived from the charges. */
    await c.query(`DELETE FROM property.assessment_instalment WHERE financial_year_id=$1`, [financialYearId]);
    const startYear = new Date((await c.query(`SELECT start_date FROM property.financial_year WHERE id=$1`, [financialYearId])).rows[0].start_date).getUTCFullYear();
    const defaultPlan = (await c.query(`SELECT id FROM property.instalment_plan WHERE is_default AND is_active LIMIT 1`)).rows[0]?.id || null;
    const nets = (await c.query(
      `SELECT ac.assessment_id, COALESCE(ra.instalment_plan_id, $2) AS plan_id, sum(ac.amount - ac.rebate_amount) AS net
         FROM property.assessment_charge ac
         JOIN property.rate_assessment ra ON ra.id=ac.assessment_id
         JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id
        WHERE ac.financial_year_id=$1 AND ch.code NOT IN ('INST_FEE','INST_INT')
        GROUP BY ac.assessment_id, COALESCE(ra.instalment_plan_id, $2)
       HAVING sum(ac.amount - ac.rebate_amount) > 0`, [financialYearId, defaultPlan])).rows;
    /* The WA instalment fee and interest, by instalment (see generateInstalments). */
    const perInstBy = new Map<string, number[]>();
    for (const r of (await c.query(
      `SELECT ac.assessment_id, ac.calc_detail->'perInstalment' AS p FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id
        WHERE ac.financial_year_id=$1 AND ch.code IN ('INST_FEE','INST_INT')`, [financialYearId])).rows) {
      const arr = perInstBy.get(r.assessment_id) || [];
      (Array.isArray(r.p) ? r.p : []).forEach((v: any, i: number) => { arr[i] = round2((arr[i] || 0) + Number(v || 0)); });
      perInstBy.set(r.assessment_id, arr);
    }
    if (!nets.length) return;
    const planIds = [...new Set(nets.map((r) => r.plan_id).filter(Boolean))];
    const planLines = new Map<string, any[]>();
    if (planIds.length) {
      for (const l of (await c.query(`SELECT plan_id, seq, due_month, due_day, percent FROM property.instalment_plan_line WHERE plan_id = ANY($1) ORDER BY plan_id, seq`, [planIds])).rows) {
        let g = planLines.get(l.plan_id); if (!g) { g = []; planLines.set(l.plan_id, g); } g.push(l);
      }
    }
    const aid: string[] = [], seqs: number[] = [], dues: string[] = [], amts: number[] = [];
    for (const row of nets) {
      const lines = planLines.get(row.plan_id); if (!lines || !lines.length) continue;
      const net = Number(row.net);
      // NSW rounding: later instalments to whole dollars, the FIRST carries the
      // remaining cents (e.g. $1,164.30 → 291.30 / 291 / 291 / 291). Fall back to
      // cent-rounding for tiny levies where that would distort the first.
      const amounts: number[] = new Array(lines.length);
      if (lines.length === 1) { amounts[0] = round2(net); }
      else {
        let laterTotal = 0;
        for (let i = 1; i < lines.length; i++) { amounts[i] = Math.round(net * Number(lines[i].percent) / 100); laterTotal = round2(laterTotal + amounts[i]); }
        const first = round2(net - laterTotal);
        if (first > 0 && first < net) { amounts[0] = first; }
        else { let allocated = 0; for (let i = 0; i < lines.length; i++) { amounts[i] = i === lines.length - 1 ? round2(net - allocated) : round2(net * Number(lines[i].percent) / 100); allocated = round2(allocated + amounts[i]); } }
      }
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        const yr = Number(l.due_month) >= 7 ? startYear : startYear + 1;
        aid.push(row.assessment_id); seqs.push(l.seq);
        dues.push(`${yr}-${String(l.due_month).padStart(2, '0')}-${String(l.due_day).padStart(2, '0')}`); amts.push(round2(amounts[i] + ((perInstBy.get(row.assessment_id) || [])[i] || 0)));
      }
    }
    const CHUNK = 5000;
    for (let i = 0; i < aid.length; i += CHUNK) {
      const s = (arr: any[]) => arr.slice(i, i + CHUNK);
      await c.query(
        `INSERT INTO property.assessment_instalment (assessment_id, financial_year_id, seq, due_date, amount)
         SELECT aid, $2, seq, due::date, amt FROM unnest($1::uuid[], $3::int[], $4::text[], $5::numeric[]) AS u(aid, seq, due, amt)`,
        [s(aid), financialYearId, s(seqs), s(dues), s(amts)]);
    }
  }

  /**
   * Raise (or re-raise) the charges for one financial year on an assessment,
   * from the configured rules for the assessment's category. Existing charges for
   * that year are replaced so re-running is safe (idempotent).
   */
  async raiseCharges(council: string, user: string | null, assessmentId: string, financialYearId: string) {
    if (!financialYearId) throw new BadRequestException('Choose a financial year');
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(
        `SELECT ra.id, ra.rating_category_id, ra.rating_zone_id, ra.rateable_value, ra.service_count, ra.rateable, ra.exemption_scope, ra.postponement_value, ra.part_exempt_percent,
                ra.esl_category_code, ra.esl_uv_class,
                (SELECT v.annual_value FROM property.valuation v WHERE v.property_id=ra.property_id AND v.is_current ORDER BY v.effective_date DESC NULLS LAST LIMIT 1) AS grv,
                (SELECT v.land_value FROM property.valuation v WHERE v.property_id=ra.property_id AND v.is_current ORDER BY v.effective_date DESC NULLS LAST LIMIT 1) AS uv
           FROM property.rate_assessment ra WHERE ra.id=$1`, [assessmentId])).rows[0];
      if (!a) throw new NotFoundException('Assessment not found');
      if (!a.rating_category_id) throw new BadRequestException('Set a rating category on the assessment first');
      const standing = await yearStanding(c, financialYearId);
      refusePastYear(standing);
      a.esl = a.esl_category_code ? (await c.query(`SELECT * FROM property.esl_category WHERE financial_year_id=$1 AND code=$2`, [financialYearId, a.esl_category_code])).rows[0] || null : null;
      const yr = (await c.query(`SELECT code FROM property.financial_year WHERE id=$1`, [financialYearId])).rows[0];
      const allCfgs = (await c.query(
        `SELECT rc.*, ch.calc_method AS charge_calc_method, ch.charge_kind AS charge_kind_code FROM property.rate_config rc
           JOIN property.rate_charge ch ON ch.id=rc.rate_charge_id
          WHERE rc.financial_year_id=$1 AND rc.rating_category_id=$2`, [financialYearId, a.rating_category_id])).rows;
      // Pick the zone-specific rule per charge, else the category default.
      const cfgs = resolveZoneConfigs(allCfgs, a.rating_zone_id);
      if (!cfgs.length) throw new BadRequestException('No rate configuration for this category and year — set one under Rate Configuration first');

      const cap = await this.yearCapContext(c, financialYearId);
      const priorMap = new Map<string, number>();
      if (cap.priorYearId) for (const p of (await c.query(`SELECT rate_charge_id, amount FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2`, [assessmentId, cap.priorYearId])).rows) priorMap.set(`${a.id}:${p.rate_charge_id}`, Number(p.amount));
      const res = await this.raiseAssessmentCharges(c, user, a, cfgs, cap, priorMap, financialYearId, yr?.code || '');
      const raised = res.raised;
      const rebate = await this.applyRebateForYear(c, assessmentId, financialYearId);
      await this.generateInstalments(c, assessmentId, financialYearId);
      // Refresh the balance from the current year's charges, net of rebates.
      // This was a second copy of recalcBalance's statement, which meant a second
      // copy of its concurrency defect to keep in step. It is the one method now,
      // row lock included.
      await this.recalcBalance(c, assessmentId);
      const bal = (await c.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [assessmentId])).rows[0]?.balance;
      return { raised: round2(raised), rebate: round2(rebate), net: round2(raised - rebate), lines: cfgs.length,
               yearCode: standing.code, onBalance: standing.kind === 'current', balance: round2(Number(bal || 0)), note: futureYearNote(standing) };
    }).then(async (r) => { await this.applyCustom(council, user, assessmentId, {}).catch(() => {}); return r; });
  }

  /**
   * Lock one or more assessments for update, in id order.
   *
   * The order is the point. A transaction that locks two assessments — a credit
   * transfer is the one that does — must take them in the same order as every
   * other transaction, or two transfers in opposite directions deadlock and one
   * of them dies with "deadlock detected" in front of an officer. Sorting by id
   * gives every caller the same order without any of them having to know.
   *
   * One statement for the whole set rather than a lock per row, so no other
   * transaction can slip in between two of them. FOR NO KEY UPDATE for the reason
   * set out on recalcBalance — that is the lock these have to conflict with.
   */
  private async lockAssessments(c: PoolClient, ids: string[]) {
    const want = [...new Set(ids.filter(Boolean))];
    if (!want.length) return;
    await c.query(`SELECT id FROM property.rate_assessment WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`, [want]);
  }

  /**
   * Balance = current-year charges + the ledger (payments/write-offs/interest…).
   *
   * THE LOCK IS THE FIRST STATEMENT, and it is not optional.
   *
   * This is a read-modify-write: the aggregate reads three ledger tables and the
   * result is written back to `rate_assessment.balance`. Nothing else maintains
   * that column — no trigger, no CHECK — so whatever this statement computes is
   * what the rates notice, the arrears sweep, the interest run and the portal all
   * read until the next transaction touches the assessment.
   *
   * Without the lock, Read Committed loses payments. A BPAY import inserts −450
   * and recalculates; a counter receipt inserts −200 and issues its own recalc,
   * whose snapshot was taken before the import committed, and blocks on the row.
   * The import commits, and the counter's UPDATE resumes through EvalPlanQual:
   * Postgres re-checks the qual against the new row version, but THE SUB-SELECTS
   * IN THE SET EXPRESSION STILL RUN UNDER THE STATEMENT'S ORIGINAL SNAPSHOT. The
   * aggregate misses the −450, writes a balance $450 too high, and `createReceipt`
   * reads it straight back into `rate_receipt.balance_after` — printed on the
   * receipt handed to the ratepayer, with interest accruing on it afterwards.
   *
   * Taking the row lock first is what fixes it: a caller that blocks here resumes
   * at a NEW statement with a NEW snapshot, so its aggregate sees the committed
   * ledger row. Every caller of recalcBalance is covered by this one lock, which
   * is why it lives here and not at the eleven call sites.
   *
   * WHY FOR NO KEY UPDATE AND NOT FOR UPDATE. This is exactly the lock the UPDATE
   * on the next line takes by itself, so two recalculations still serialise — the
   * mode conflicts with itself, which is the whole requirement. What it does NOT
   * conflict with is FOR KEY SHARE, and that matters: every INSERT into a table
   * with a foreign key to rate_assessment (a transaction, a charge, an instalment,
   * a notice) takes FOR KEY SHARE on the parent row for the life of ITS
   * transaction. `generateNotices` runs one transaction across every active
   * assessment in the council and inserts a rate_notice against each without ever
   * touching the parent. Under FOR UPDATE, a counter receipt on any assessment
   * that run had already passed would block here until the entire notice run
   * finished — the ratepayer at the counter, waiting out the statement timeout,
   * which is the very failure this work exists to remove. FOR NO KEY UPDATE takes
   * what is needed and nothing more.
   */
  async recalcBalance(c: PoolClient, id: string) {
    await c.query(`SELECT id FROM property.rate_assessment WHERE id=$1 FOR NO KEY UPDATE`, [id]);
    await c.query(
      `UPDATE property.rate_assessment ra SET balance =
         COALESCE((SELECT sum(ac.amount - ac.rebate_amount) FROM property.assessment_charge ac
                     JOIN property.financial_year f ON f.id=ac.financial_year_id AND f.is_current
                    WHERE ac.assessment_id=ra.id),0)
       + COALESCE((SELECT sum(aa.amount) FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id),0)
       + COALESCE((SELECT sum(t.amount) FROM property.assessment_transaction t WHERE t.assessment_id=ra.id),0)
       WHERE ra.id=$1`, [id]);
  }

  // ---- Financial ledger (payments, write-offs, adjustments, interest) --------
  ledger(council: string, assessmentId: string) {
    return this.tenant.query(council,
      `SELECT t.id, t.txn_type AS "type", t.amount, t.method, t.reference, t.reason, t.effective_date AS "date"
         FROM property.assessment_transaction t WHERE t.assessment_id=$1 ORDER BY t.effective_date DESC, t.created_at DESC`, [assessmentId]);
  }
  async postTransaction(council: string, user: string | null, assessmentId: string, dto: any) {
    const type = dto.type;
    if (!['payment', 'writeoff', 'interest', 'adjustment', 'refund', 'legal_fee'].includes(type)) throw new BadRequestException('Invalid transaction type');
    const raw = Number(dto.amount);
    if (!raw || isNaN(raw) || raw <= 0) throw new BadRequestException('Enter an amount greater than zero');
    // sign: payment/writeoff reduce the balance; interest/refund increase it; adjustment uses the sign given
    const signed = type === 'payment' || type === 'writeoff' ? -Math.abs(raw)
      : type === 'adjustment' ? (dto.increase ? Math.abs(raw) : -Math.abs(raw))
      : Math.abs(raw);
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const ins = await c.query(
        `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reference, reason, effective_date, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8,current_date),$9) RETURNING id`,
        [assessmentId, cur?.id || null, type, signed, dto.method || null, dto.reference || null, dto.reason || null, dto.date || null, user]);
      await this.recalcBalance(c, assessmentId);
      return { id: ins.rows[0].id };
    });
  }

  // ---- Classifications (bulk assign rating category) -------------------------
  async classify(council: string, user: string | null, assessmentIds: string[], ratingCategoryId: string) {
    if (!ratingCategoryId || !assessmentIds?.length) throw new BadRequestException('Choose a category and at least one assessment');
    return this.tenant.withUser(council, user, async (c) => {
      const code = (await c.query(`SELECT code FROM property.rating_category WHERE id=$1`, [ratingCategoryId])).rows[0]?.code;
      const r = await c.query(
        `UPDATE property.rate_assessment SET rating_category_id=$1, rating_category=$2 WHERE id = ANY($3::uuid[])`,
        [ratingCategoryId, code, assessmentIds]);
      return { updated: r.rowCount };
    });
  }

  // ---- Disputes --------------------------------------------------------------
  listDisputes(council: string, status?: string) {
    return this.tenant.query(council,
      `SELECT d.id, d.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address",
              d.dispute_type AS "type", d.status, d.lodged_date AS "lodgedDate", d.description, d.outcome, d.resolved_date AS "resolvedDate"
         FROM property.rate_dispute d
         JOIN property.rate_assessment ra ON ra.id=d.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
        ${status ? 'WHERE d.status=$1' : ''}
        ORDER BY d.lodged_date DESC`, status ? [status] : []);
  }
  async saveDispute(council: string, user: string | null, dto: any) {
    if (!dto.id && !dto.assessmentId) throw new BadRequestException('Choose an assessment');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(`UPDATE property.rate_dispute SET dispute_type=$2, status=$3, description=$4, outcome=$5, resolved_date=$6 WHERE id=$1`,
          [dto.id, dto.type || 'valuation', dto.status || 'open', dto.description || null, dto.outcome || null, dto.resolvedDate || null]);
        return { id: dto.id };
      }
      const ins = await c.query(
        `INSERT INTO property.rate_dispute (assessment_id, dispute_type, status, lodged_date, description) VALUES ($1,$2,$3,COALESCE($4,current_date),$5) RETURNING id`,
        [dto.assessmentId, dto.type || 'valuation', dto.status || 'open', dto.lodgedDate || null, dto.description || null]);
      return { id: ins.rows[0].id };
    });
  }

  // ---- Supplementary (pro-rata interim charge) -------------------------------
  async raiseSupplementary(council: string, user: string | null, dto: any) {
    const { assessmentId, rateChargeId, annualAmount, periodFrom, periodTo } = dto;
    if (!assessmentId || !rateChargeId || !annualAmount || !periodFrom || !periodTo) throw new BadRequestException('Assessment, charge, annual amount and the period are all required');
    if (periodFrom >= periodTo) throw new BadRequestException('The period end must be after the start');
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT rating_category_id FROM property.rate_assessment WHERE id=$1`, [assessmentId])).rows[0];
      if (!a) throw new NotFoundException('Assessment not found');
      const cur = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const days = (await c.query(`SELECT ($2::date - $1::date) AS d`, [periodFrom, periodTo])).rows[0].d;
      const amount = round2(Number(annualAmount) * (Number(days) / 365));
      const ins = await c.query(
        `INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, rating_category_id, amount, is_supplementary, period_from, period_to, calc_detail)
         VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8) RETURNING id`,
        [assessmentId, cur?.id || null, rateChargeId, a.rating_category_id, amount, periodFrom, periodTo,
         JSON.stringify({ supplementary: true, annualAmount: Number(annualAmount), days: Number(days), basis: 'pro-rata days/365' })]);
      await this.recalcBalance(c, assessmentId);
      return { id: ins.rows[0].id, amount, days: Number(days) };
    });
  }

  /* ---- WA INSTALMENT FEE AND INTEREST (M06 WP01.10; migration 0362) ---------
   * For every assessment on a plan that carries either: the administration fee
   * on each instalment after the first, and interest at the plan's rate on what
   * is left to pay once the first instalment is due, for each later
   * instalment's time outstanding (from the previous instalment's due date to
   * its own). Raised as two charges recording what belongs to each instalment,
   * replacing any raised before for the year, and the instalments rebuilt. */
  async raiseInstalmentCharges(council: string, user: string | null, dto: { financialYearId?: string; assessmentId?: string }) {
    return this.tenant.withUser(council, user, async (c) => {
      const fy = (await c.query(dto.financialYearId ? `SELECT id, start_date FROM property.financial_year WHERE id=$1` : `SELECT id, start_date FROM property.financial_year WHERE is_current LIMIT 1`,
        dto.financialYearId ? [dto.financialYearId] : [])).rows[0];
      if (!fy) throw new BadRequestException('There is no such financial year.');
      const fee = (await c.query(`SELECT id FROM property.rate_charge WHERE code='INST_FEE'`)).rows[0]?.id;
      const int = (await c.query(`SELECT id FROM property.rate_charge WHERE code='INST_INT'`)).rows[0]?.id;
      const startYear = new Date(fy.start_date).getUTCFullYear();
      const asmts = (await c.query(
        `SELECT ra.id, ra.rating_category_id, p.id AS plan_id, p.admin_fee, p.interest_rate_percent
           FROM property.rate_assessment ra JOIN property.instalment_plan p ON p.id=ra.instalment_plan_id
          WHERE ra.status='active' AND (p.admin_fee > 0 OR p.interest_rate_percent > 0) AND ($1::uuid IS NULL OR ra.id=$1)`, [dto.assessmentId || null])).rows;
      let raised = 0, fees = 0, interest = 0;
      for (const a of asmts) {
        await c.query(`DELETE FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2 AND rate_charge_id IN ($3,$4)`, [a.id, fy.id, fee, int]);
        const net = Number((await c.query(`SELECT COALESCE(sum(amount - rebate_amount),0) AS n FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2`, [a.id, fy.id])).rows[0].n);
        const lines = (await c.query(`SELECT seq, due_month, due_day, percent FROM property.instalment_plan_line WHERE plan_id=$1 ORDER BY seq`, [a.plan_id])).rows;
        if (net <= 0 || lines.length < 2) { await this.generateInstalments(c, a.id, fy.id); await this.recalcBalance(c, a.id); continue; }
        const due = lines.map((l: any) => { const yr = Number(l.due_month) >= 7 ? startYear : startYear + 1; return Date.UTC(yr, Number(l.due_month) - 1, Number(l.due_day)); });
        const base = lines.map((l: any) => net * Number(l.percent) / 100);
        const feeBy = lines.map((_: any, i: number) => (i === 0 ? 0 : round2(Number(a.admin_fee))));
        const intBy = lines.map((_: any, i: number) => {
          if (i === 0 || !(Number(a.interest_rate_percent) > 0)) return 0;
          const outstanding = base.slice(i).reduce((t: number, x: number) => t + x, 0);
          return round2(outstanding * Number(a.interest_rate_percent) / 100 * Math.round((due[i] - due[i - 1]) / 86400000) / 365);
        });
        const feeTotal = round2(feeBy.reduce((t: number, x: number) => t + x, 0)), intTotal = round2(intBy.reduce((t: number, x: number) => t + x, 0));
        if (feeTotal > 0) await c.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, rating_category_id, amount, calc_detail) VALUES ($1,$2,$3,$4,$5,$6)`,
          [a.id, fy.id, fee, a.rating_category_id, feeTotal, JSON.stringify({ method: 'instalment_fee', perInstalment: feeBy, fee: Number(a.admin_fee) })]);
        if (intTotal > 0) await c.query(`INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, rating_category_id, amount, calc_detail) VALUES ($1,$2,$3,$4,$5,$6)`,
          [a.id, fy.id, int, a.rating_category_id, intTotal, JSON.stringify({ method: 'instalment_interest', perInstalment: intBy, ratePercent: Number(a.interest_rate_percent) })]);
        await this.generateInstalments(c, a.id, fy.id);
        await this.recalcBalance(c, a.id);
        raised++; fees = round2(fees + feeTotal); interest = round2(interest + intTotal);
      }
      return { assessments: raised, feesTotal: fees, interestTotal: interest };
    });
  }

  /* ---- INTERIM RATING FROM A CHANGE IN VALUATION OR CATEGORY (M06 WP01.09,
   * WP01.16) -----------------------------------------------------------------
   * What the assessment would be charged for a whole year as it stands now (its
   * current valuation, category and zone, against that year's configuration),
   * against what it has been charged for that year (the levy, plus the annual
   * difference every earlier interim on it has already taken up). The
   * difference, for each charge, runs from the effective date to the end of the
   * year: an increase is an interim charge, a decrease an interim credit.
   *
   * BACK-RATING. When the effective date is in an earlier year, each year from
   * then to now is worked out the same way against its own configuration, and
   * the difference for each is raised now, in the current year, saying which
   * year it is for. A closed year's ledger is never written into.
   * ------------------------------------------------------------------------ */
  async interimRate(council: string, user: string | null, assessmentId: string, dto: { effectiveDate: string; reason?: string; preview?: boolean; issueNotice?: boolean }) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dto.effectiveDate || ''))) throw new BadRequestException('Give the date the change took effect.');
    const DAY = 86400000;
    const ds = (d: any) => new Date(d).toISOString().slice(0, 10);
    const work = async (c: any) => {
      const a = (await c.query(
        `SELECT ra.id, ra.assessment_number, ra.rating_category_id, ra.rating_zone_id, ra.rateable_value, ra.service_count, ra.rateable, ra.exemption_scope, ra.postponement_value, ra.part_exempt_percent,
                ra.esl_category_code, ra.esl_uv_class,
                (SELECT v.annual_value FROM property.valuation v WHERE v.property_id=ra.property_id AND v.is_current ORDER BY v.effective_date DESC NULLS LAST LIMIT 1) AS grv,
                (SELECT v.land_value FROM property.valuation v WHERE v.property_id=ra.property_id AND v.is_current ORDER BY v.effective_date DESC NULLS LAST LIMIT 1) AS uv
           FROM property.rate_assessment ra WHERE ra.id=$1`, [assessmentId])).rows[0];
      if (!a) throw new NotFoundException('Assessment not found');
      if (!a.rating_category_id) throw new BadRequestException('Set a rating category on the assessment first');
      const cur = (await c.query(`SELECT id, code, start_date, end_date FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      if (!cur) throw new BadRequestException('There is no current financial year.');
      if (dto.effectiveDate > ds(cur.end_date)) throw new BadRequestException('The change takes effect after the current year ends; the next levy will take it up.');
      const years = (await c.query(
        `SELECT id, code, start_date, end_date FROM property.financial_year WHERE end_date >= $1::date AND start_date <= $2::date ORDER BY start_date`,
        [dto.effectiveDate, ds(cur.end_date)])).rows;
      const lines: any[] = [];
      for (const fy of years) {
        const cfgs = (await c.query(
          `SELECT rc.*, ch.calc_method AS charge_calc_method, ch.charge_kind AS charge_kind_code, ch.name AS charge_name FROM property.rate_config rc
             JOIN property.rate_charge ch ON ch.id=rc.rate_charge_id WHERE rc.financial_year_id=$1 AND rc.rating_category_id=$2`, [fy.id, a.rating_category_id])).rows;
        a.esl = a.esl_category_code ? (await c.query(`SELECT * FROM property.esl_category WHERE financial_year_id=$1 AND code=$2`, [fy.id, a.esl_category_code])).rows[0] || null : null;
        const now = this.computeChargeRows(a, resolveZoneConfigs(cfgs, a.rating_zone_id), { peg: null }, new Map()).rows;
        const was = (await c.query(
          `SELECT ac.rate_charge_id, ch.name AS charge_name,
                  COALESCE(sum(ac.amount) FILTER (WHERE NOT ac.is_supplementary AND ac.financial_year_id=$2), 0)
                  + COALESCE(sum((ac.calc_detail->>'annualDelta')::numeric) FILTER (WHERE ac.is_supplementary AND ac.financial_year_id=$2 AND ac.calc_detail ? 'annualDelta'), 0)
                  + COALESCE(sum((ac.calc_detail->>'backRatedDelta')::numeric) FILTER (WHERE ac.is_supplementary AND (ac.calc_detail->>'forYear')=$3), 0) AS annual
             FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id
            WHERE ac.assessment_id=$1 AND (ac.financial_year_id=$2 OR (ac.calc_detail->>'forYear')=$3)
            GROUP BY ac.rate_charge_id, ch.name`, [assessmentId, fy.id, fy.code])).rows;
        const charges = new Set<string>([...now.map((r: any) => r.rate_charge_id), ...was.map((r: any) => r.rate_charge_id)]);
        const from = dto.effectiveDate > ds(fy.start_date) ? dto.effectiveDate : ds(fy.start_date);
        const yearDays = Math.round((Date.parse(ds(fy.end_date)) - Date.parse(ds(fy.start_date))) / DAY) + 1;
        const days = Math.round((Date.parse(ds(fy.end_date)) - Date.parse(from)) / DAY) + 1;
        for (const chg of charges) {
          const n = now.find((r: any) => r.rate_charge_id === chg);
          const w = was.find((r: any) => r.rate_charge_id === chg);
          const annualNew = round2(Number(n?.amount || 0)), annualOld = round2(Number(w?.annual || 0));
          const delta = round2(annualNew - annualOld);
          if (Math.abs(delta) < 0.005) continue;
          lines.push({ yearId: fy.id, yearCode: fy.code, backRated: fy.id !== cur.id, rateChargeId: chg,
            chargeName: w?.charge_name || cfgs.find((x: any) => x.rate_charge_id === chg)?.charge_name || '', annualOld, annualNew, annualDelta: delta,
            from, to: ds(fy.end_date), days, yearDays, amount: round2(delta * days / yearDays), rebateEligible: !!n?.rebate_eligible });
        }
      }
      const total = round2(lines.reduce((t, l) => t + l.amount, 0));
      if (dto.preview) return { assessmentNumber: a.assessment_number, lines, total, preview: true };
      for (const l of lines) {
        await c.query(
          `INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, rating_category_id, amount, is_supplementary, period_from, period_to, rebate_eligible, calc_detail)
           VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8,$9)`,
          [assessmentId, cur.id, l.rateChargeId, a.rating_category_id, l.amount, l.from, l.to, l.rebateEligible,
           JSON.stringify({ interim: true, annualOld: l.annualOld, annualNew: l.annualNew, annualDelta: l.backRated ? undefined : l.annualDelta, days: l.days, yearDays: l.yearDays,
             forYear: l.backRated ? l.yearCode : undefined, backRatedDelta: l.backRated ? l.annualDelta : undefined, reason: dto.reason || null })]);
      }
      await this.recalcBalance(c, assessmentId);
      let noticeId: string | null = null;
      if (dto.issueNotice && lines.length && total !== 0) {
        const num = (await c.query(`SELECT meta.next_sequence_value('RATE_NOTICE_NUMBER') AS v`)).rows[0].v;
        noticeId = (await c.query(`INSERT INTO property.rate_notice (assessment_id, financial_year_id, notice_number, notice_type, amount, status) VALUES ($1,$2,$3,'supplementary',$4,'issued') RETURNING id`,
          [assessmentId, cur.id, num, total])).rows[0].id;
      }
      return { assessmentNumber: a.assessment_number, lines, total, noticeId };
    };
    return this.tenant.withUser(council, user, work);
  }

  // ---- Payment methods (config in council settings) --------------------------
  async getPaymentMethods(council: string) {
    const r = await this.tenant.query<{ v: any }>(council, `SELECT settings->'rates'->'payment' AS v FROM platform.council WHERE code=$1`, [council]);
    return r[0]?.v || { methods: { bpay: true, auspost: true, directDebit: false, centrepay: false, card: true, eft: true }, bpayBiller: '', instalments: 'quarterly' };
  }

  /** Council contact block, ABN, biller code and payment options shown on the
   *  rates notice (from council settings). Sensible defaults if unconfigured. */
  async getNoticeConfig(council: string) {
    const r = await this.tenant.query<{ v: any }>(council, `SELECT settings #> '{rates,notice}' AS v FROM platform.council WHERE code=$1`, [council]);
    return {
      abn: '', correspondence: [] as string[], phone: '', website: '', email: '', payUrl: '',
      changeAddressUrl: '', customerServiceUrl: '', bpayBillerCode: '', cardPhone: '',
      options: ['online', 'phone', 'bpay', 'directDebit', 'mail'], ...(r[0]?.v || {}),
    };
  }
  async setPaymentMethods(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE platform.council SET settings = jsonb_set(jsonb_set(COALESCE(settings,'{}'::jsonb),'{rates}', COALESCE(settings->'rates','{}'::jsonb)), '{rates,payment}', $2::jsonb) WHERE code=$1`, [council, JSON.stringify(dto)]);
      return dto;
    });
  }

  // ---- Direct debit & payment arrangements ----------------------------------
  listArrangements(council: string, opts: { status?: string; assessmentId?: string } = {}) {
    const where: string[] = []; const params: any[] = [];
    if (opts.status) { params.push(opts.status); where.push(`pa.status=$${params.length}`); }
    if (opts.assessmentId) { params.push(opts.assessmentId); where.push(`pa.assessment_id=$${params.length}`); }
    return this.tenant.query(council,
      `SELECT pa.id, pa.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address",
              cust.full_name AS "ratepayer", pa.kind, pa.status, pa.amount, pa.frequency, pa.payment_plan AS "paymentPlan", pa.start_date AS "startDate",
              pa.next_due_date AS "nextDueDate", pa.target_amount AS "targetAmount", pa.paid_to_date AS "paidToDate",
              pa.missed_count AS "missedCount", pa.bank_account_name AS "bankAccountName", pa.bank_bsb AS "bankBsb",
              pa.bank_account_masked AS "bankAccountMasked", pa.reference, pa.notes, pa.source, ra.balance,
              -- Who lodged the mandate in the app. The officer verifying a bank
              -- account has to know whose it is, and the assessment's ratepayer of
              -- record is frequently blank — which left the whole row reading "—"
              -- on exactly the arrangements a person has to pick up and act on.
              (SELECT mc.full_name FROM property.customer_direct_debit dd
                 JOIN property.customer mc ON mc.id=dd.customer_id
                WHERE dd.arrangement_id=pa.id ORDER BY dd.created_at LIMIT 1) AS "lodgedBy"
         FROM property.payment_arrangement pa
         JOIN property.rate_assessment ra ON ra.id=pa.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY (pa.status='defaulted') DESC, pa.next_due_date NULLS LAST, ra.assessment_number`, params);
  }
  async saveArrangement(council: string, user: string | null, dto: any) {
    if (!dto.assessmentId) throw new BadRequestException('Choose an assessment');
    const amount = Number(dto.amount);
    if (!amount || amount <= 0) throw new BadRequestException('Enter a payment amount greater than zero');
    const plan = ['fixed', 'instalments', 'annual'].includes(dto.paymentPlan) ? dto.paymentPlan : 'fixed';
    const freq = plan === 'annual' ? 'annual' : plan === 'instalments' ? 'quarterly'
      : (['weekly', 'fortnightly', 'monthly', 'quarterly', 'annual'].includes(dto.frequency) ? dto.frequency : 'fortnightly');
    const masked = dto.bankAccount ? '***' + String(dto.bankAccount).replace(/\D/g, '').slice(-3) : (dto.bankAccountMasked || null);
    return this.tenant.withUser(council, user, async (c) => {
      const start = dto.startDate || null;
      /* An instalment plan is first taken on the next instalment due date on the
         notice, and an annual plan on the first due date still to come. Only if
         the notice has not been raised yet does it fall back to the frequency. */
      const fromNotice = plan === 'fixed' ? null : (await c.query(
        `SELECT min(due_date)::text AS d FROM property.assessment_instalment
          WHERE assessment_id=$1 AND due_date >= COALESCE($2::date, current_date) AND ($3::boolean IS FALSE OR seq = 1)`,
        [dto.assessmentId, start, plan === 'annual'])).rows[0]?.d || null;
      // With no notice raised yet, a notice-paying plan starts a month out
      // rather than a whole year or quarter away; staff can set the date when
      // they verify it.
      const nextDue = dto.nextDueDate || fromNotice || (await c.query(`SELECT (COALESCE($1::date, current_date) + $2::interval)::date AS d`, [start, plan === 'fixed' ? freqInterval(freq) : '1 month'])).rows[0].d;
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.payment_arrangement SET kind=$2, amount=$3, frequency=$4, start_date=COALESCE($5,start_date), next_due_date=COALESCE($6,next_due_date),
                  target_amount=$7, bank_account_name=$8, bank_bsb=$9, bank_account_masked=COALESCE($10,bank_account_masked), reference=$11, notes=$12
            WHERE id=$1 RETURNING id`,
          [dto.id, dto.kind || 'arrangement', amount, freq, start, dto.nextDueDate || null, num(dto.targetAmount), dto.bankAccountName || null, dto.bankBsb || null, masked, dto.reference || null, dto.notes || null]);
        if (!r.rowCount) throw new NotFoundException('Arrangement not found');
        return { id: dto.id };
      }
      // A staff-created arrangement starts active — the officer has the paperwork
      // in front of them. One created from the resident app starts PENDING and
      // stays out of every direct-debit run until a rates officer verifies the
      // bank details and activates it: an ABA file is money leaving real accounts,
      // and it should never be built from an unverified web form.
      const source = dto.source === 'resident' ? 'resident' : 'staff';
      const status = ['pending', 'active'].includes(dto.status) ? dto.status : (source === 'resident' ? 'pending' : 'active');
      const ins = await c.query(
        `INSERT INTO property.payment_arrangement (assessment_id, kind, amount, frequency, start_date, next_due_date, target_amount, bank_account_name, bank_bsb, bank_account_masked, reference, notes, status, source, payment_plan)
         VALUES ($1,$2,$3,$4,COALESCE($5,current_date),$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [dto.assessmentId, dto.kind || 'arrangement', amount, freq, start, nextDue, num(dto.targetAmount), dto.bankAccountName || null, dto.bankBsb || null, masked, dto.reference || null, dto.notes || null, status, source, plan]);
      return { id: ins.rows[0].id, status, source, paymentPlan: plan, nextDueDate: nextDue };
    });
  }
  async setArrangementStatus(council: string, user: string | null, id: string, status: string, opts: { actorCustomerId?: string | null } = {}) {
    if (!['pending', 'active', 'completed', 'defaulted', 'cancelled'].includes(status)) throw new BadRequestException('Invalid status');
    const res: any = await this.tenant.withUser(council, user, async (c) => {
      // The status the arrangement had before this call, plus the ratepayer and the
      // arrangement's own details — read here, where the rows are already to hand, so
      // the caller can raise the notification once the change has committed. The
      // previous status is what distinguishes "your direct debit is now set up" from
      // a re-save of an arrangement that was already active.
      //
      // `mandateCustomerId` is the person who filled the bank form in on the app.
      // They are frequently NOT the assessment's ratepayer of record — a joint
      // owner, or simply an assessment whose ratepayer was never linked to a
      // customer — and they are the one waiting to hear that the debit is live.
      // Telling only the ratepayer meant the resident who set it up watched
      // "awaiting confirmation" forever while money started leaving their account.
      const before = (await c.query(
        `SELECT pa.status, pa.kind, pa.amount, pa.frequency, pa.next_due_date AS "nextDueDate",
                ra.ratepayer_customer_id AS "ratepayerCustomerId", ra.assessment_number AS "assessmentNumber",
                (SELECT dd.customer_id FROM property.customer_direct_debit dd
                  WHERE dd.arrangement_id = pa.id ORDER BY dd.created_at LIMIT 1) AS "mandateCustomerId"
           FROM property.payment_arrangement pa
           LEFT JOIN property.rate_assessment ra ON ra.id = pa.assessment_id
          WHERE pa.id=$1`, [id])).rows[0];
      const r = await c.query(`UPDATE property.payment_arrangement SET status=$2 WHERE id=$1 RETURNING id`, [id, status]);
      if (!r.rowCount) throw new NotFoundException('Arrangement not found');
      return { id, status, _before: before || null };
    });

    // Outside the transaction, for the reason given on notifyRatepayer.
    //
    // Two moments are worth a message and the rest are not. Activation is the one
    // the ratepayer is waiting on: they filled in a bank form in the app, it sat as
    // 'pending' until a rates officer verified the account, and until now nothing
    // told them it had been switched on — so money would simply start leaving their
    // account. Cancellation is the mirror of it: the debits stop, and the balance is
    // theirs to deal with again. 'completed' is already announced by the final
    // receipt, and 'defaulted' is set by an unattended overnight sweep on a missed
    // payment — that is a conversation for a rates officer, not an automated push.
    const b = res._before;
    const isDD = b?.kind === 'direct_debit';
    const noun = isDD ? 'direct debit' : 'payment arrangement';
    const asmt = b?.assessmentNumber ? ` on assessment ${b.assessmentNumber}` : '';
    // Everyone with a stake in this schedule, once each, and never the person who
    // just made the change themselves — a resident who taps Cancel does not need a
    // push telling them they cancelled it.
    const tell = [...new Set([b?.ratepayerCustomerId, b?.mandateCustomerId].filter(Boolean))]
      .filter((cid) => cid !== opts.actorCustomerId) as string[];
    if (tell.length && status === 'active' && b.status === 'pending') {
      const per = b.amount != null ? `${this.money(b.amount)}${b.frequency ? ` ${String(b.frequency).replace(/_/g, ' ')}` : ''}` : '';
      for (const customerId of tell) {
        await this.notifyRatepayer(council, {
          customerId,
          title: `Your ${noun} is now set up`,
          body: `Your ${noun}${asmt} has been verified and is now active.`
            + (per ? ` We will collect ${per}.` : '')
            + (b.nextDueDate ? ` The first payment is due ${new Date(b.nextDueDate).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}.` : ''),
          linkScreen: 'DirectDebit',
          sourceRecordId: id,
          event: 'rates.arrangement_activated',
          merge: {
            arrangement: noun.charAt(0).toUpperCase() + noun.slice(1),
            assessmentNumber: b?.assessmentNumber || '',
            amount: b.amount != null ? this.money(b.amount) : '',
            frequency: b.frequency ? String(b.frequency).replace(/_/g, ' ') : '',
            nextDueDate: b.nextDueDate
              ? new Date(b.nextDueDate).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
              : '',
          },
        });
      }
    } else if (tell.length && status === 'cancelled' && b.status !== 'cancelled') {
      for (const customerId of tell) {
        await this.notifyRatepayer(council, {
          customerId,
          title: `Your ${noun} has been cancelled`,
          body: `Your ${noun}${asmt} has been cancelled and no further payments will be collected.`
            + ' Any balance remaining on your rates account is still payable — please contact the council to make other arrangements.',
          linkScreen: 'PayRates',
          sourceRecordId: id,
          event: 'rates.arrangement_cancelled',
          merge: {
            arrangement: noun.charAt(0).toUpperCase() + noun.slice(1),
            assessmentNumber: b?.assessmentNumber || '',
          },
        });
      }
    }
    // `_before` is scaffolding for the notification, not part of the result any
    // caller asked for, so it is stripped before the result goes back.
    const { _before, ...arrangement } = res;
    return arrangement;
  }
  /** Record a scheduled payment against an arrangement: posts a payment to the
   *  rates ledger, advances the next due date, and completes the arrangement when
   *  the target (or the balance) is reached. Clears any default. */
  async recordArrangementPayment(council: string, user: string | null, id: string, amountOverride?: number) {
    return this.tenant.withUser(council, user, async (c) => {
      /* FOR UPDATE, because what follows is a read-modify-write on money.
         `paid_to_date` is read here, added to in JavaScript and written back, and
         `next_due_date` is rolled forward from the value read here. Without the
         lock the overnight direct-debit run and a counter officer taking a payment
         on the same arrangement both read 400, both wrote 600, and two hundred
         dollars of payment vanished from the arrangement's running total while the
         schedule advanced one period instead of two - so the ratepayer was debited
         again sooner than they had agreed, and an arrangement that had in fact
         been paid out never completed, because the `paid >= target_amount` test
         was made against a number that was short.
         Every sibling path in this codebase locks for exactly this. This one did
         not. `recalcBalance` further down locks the ASSESSMENT, which is a
         different row and does not help. */
      const pa = (await c.query(`SELECT * FROM property.payment_arrangement WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!pa) throw new NotFoundException('Arrangement not found');
      const amount = round2(Number(amountOverride ?? pa.amount));
      if (amount <= 0) throw new BadRequestException('Amount must be greater than zero');
      const cur = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      await c.query(
        `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reason, effective_date, created_by)
         VALUES ($1,$2,'payment',$3,$4,$5,current_date,$6)`,
        [pa.assessment_id, cur?.id || null, -Math.abs(amount), pa.kind === 'direct_debit' ? 'Direct debit' : 'Arrangement', `Payment arrangement ${pa.reference || ''}`.trim(), user]);
      await this.recalcBalance(c, pa.assessment_id);
      const bal = Number((await c.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [pa.assessment_id])).rows[0].balance);
      const paid = round2(Number(pa.paid_to_date) + amount);
      const plan = pa.payment_plan || 'fixed';
      /* The next date for an instalment or annual plan comes off the notice:
         the next instalment, or next year's first one. Until next year's notice
         is raised there is no such row, so it rolls on by the frequency and the
         run takes nothing while nothing is owing. */
      const fromNotice = plan === 'fixed' ? null : (await c.query(
        `SELECT min(due_date)::text AS d FROM property.assessment_instalment
          WHERE assessment_id=$1 AND due_date > COALESCE($2::date, current_date) AND ($3::boolean IS FALSE OR seq = 1)`,
        [pa.assessment_id, pa.next_due_date, plan === 'annual'])).rows[0]?.d || null;
      const nextDue = fromNotice || (await c.query(`SELECT (COALESCE($1::date, current_date) + $2::interval)::date AS d`, [pa.next_due_date, freqInterval(pa.frequency)])).rows[0].d;
      // Smoothing finishes when the account is clear. A plan that pays the
      // notice goes on to next year's notice, so only a target ends it.
      const done = (pa.target_amount != null && paid >= Number(pa.target_amount)) || (plan === 'fixed' && bal <= 0);
      await c.query(
        `UPDATE property.payment_arrangement SET paid_to_date=$2, next_due_date=$3, missed_count=0, status=$4 WHERE id=$1`,
        [id, paid, done ? pa.next_due_date : nextDue, done ? 'completed' : 'active']);
      return { id, paid, balance: round2(bal), completed: done };
    });
  }
  /** Flag arrangements whose next payment is overdue as defaulted (for review). */
  async reviewArrangementDefaults(council: string, user: string | null) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.payment_arrangement SET status='defaulted', missed_count=missed_count+1
          WHERE status='active' AND next_due_date < current_date RETURNING id`);
      return { defaulted: r.rowCount };
    });
  }

  // ---- Modelling (yield what-if, read-only) ----------------------------------
  async model(council: string, yearId: string, overrides: Record<string, number> = {}) {
    // current configured yield per category for the ordinary rate, plus a modelled
    // yield if the rate-in-$ is overridden per category code.
    const cats = await this.tenant.query<any>(council,
      `SELECT cat.id, cat.code, cat.name,
              count(ra.id)::int AS assessments,
              COALESCE(sum(ra.rateable_value),0) AS "totalValue",
              rc.rate_in_dollar AS "rateInDollar", rc.base_amount AS "baseAmount", rc.minimum_amount AS "minimumAmount"
         FROM property.rating_category cat
         LEFT JOIN property.rate_assessment ra ON ra.rating_category_id=cat.id AND ra.status='active'
         LEFT JOIN property.rate_config rc ON rc.rating_category_id=cat.id AND rc.financial_year_id=$1
              AND rc.rate_charge_id=(SELECT id FROM property.rate_charge WHERE code='ORD_GEN')
        GROUP BY cat.id, cat.code, cat.name, rc.rate_in_dollar, rc.base_amount, rc.minimum_amount
        ORDER BY cat.sort_order`, [yearId]);
    let currentTotal = 0, modelledTotal = 0;
    const rows = (cats as any[]).map((r) => {
      const rate = Number(r.rateInDollar || 0), base = Number(r.baseAmount || 0), min = Number(r.minimumAmount || 0);
      const val = Number(r.totalValue || 0);
      const current = round2(Math.max(val * rate + (r.assessments * base), r.assessments * min));
      const newRate = overrides[r.code] != null ? Number(overrides[r.code]) : rate;
      const modelled = round2(Math.max(val * newRate + (r.assessments * base), r.assessments * min));
      currentTotal += current; modelledTotal += modelled;
      return { code: r.code, name: r.name, assessments: r.assessments, totalValue: val, rateInDollar: rate, currentYield: current, modelledRate: newRate, modelledYield: modelled };
    });
    return { rows, currentTotal: round2(currentTotal), modelledTotal: round2(modelledTotal) };
  }

  // ---- Section 721 / s713 (sale of land for overdue rates) ------------------
  /**
   * Recovery eligibility — the legally correct test: rates that have remained
   * UNPAID for more than N years (default 5) from when they became payable
   * (LG Act sale-of-land power). We take each assessment's dated arrears (carried
   * forward at End-of-Year), apply payments/write-offs across them oldest-first
   * (after interest & legal fees, per the allocation order), and report those
   * where the OLDEST still-unpaid year is older than the threshold — with the
   * genuine "owing since" date, not the assessment's creation date.
   */
  async section721(council: string, years = 5) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ra.id, ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address",
              cust.full_name AS "ratepayer", ra.balance,
              COALESCE((SELECT json_agg(json_build_object('due', aa.due_date, 'amount', aa.amount) ORDER BY aa.due_date)
                          FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id), '[]'::json) AS arrears,
              COALESCE((SELECT sum(amount) FROM property.assessment_transaction WHERE assessment_id=ra.id AND txn_type='interest'),0) AS interest,
              COALESCE((SELECT sum(amount) FROM property.assessment_transaction WHERE assessment_id=ra.id AND txn_type='legal_fee'),0) AS legal,
              COALESCE((SELECT sum(abs(amount)) FROM property.assessment_transaction WHERE assessment_id=ra.id AND txn_type IN ('payment','writeoff')),0)
              + COALESCE((SELECT sum(-amount) FROM property.assessment_transaction WHERE assessment_id=ra.id AND txn_type='adjustment' AND amount<0),0) AS credits
         FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
        WHERE ra.status='active' AND ra.balance > 0
          AND EXISTS (SELECT 1 FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id)`);

    const cutoff = new Date(); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);
    const out: any[] = [];
    for (const r of rows as any[]) {
      const arrears = (r.arrears || []).map((a: any) => ({ due: a.due, amount: Number(a.amount) }));
      // Credits cover interest & legal first, then the oldest arrears.
      let credit = Math.max(0, Number(r.credits) - Number(r.interest) - Number(r.legal));
      let oldestUnpaid: string | null = null; let outstanding = 0;
      for (const a of arrears) {                                    // already oldest-first
        const applied = Math.min(a.amount, credit); credit = round2(credit - applied);
        const rem = round2(a.amount - applied);
        if (rem > 0) { if (!oldestUnpaid) oldestUnpaid = a.due; outstanding = round2(outstanding + rem); }
      }
      if (oldestUnpaid && new Date(oldestUnpaid) <= cutoff) {
        out.push({ id: r.id, assessmentNumber: r.assessmentNumber, address: r.address, ratepayer: r.ratepayer,
                   balance: r.balance, since: oldestUnpaid, arrearsOutstanding: outstanding });
      }
    }
    out.sort((a, b) => String(a.since).localeCompare(String(b.since)));
    return out;
  }

  // ---- Sale of land for unpaid rates (s713–s719) ----------------------------
  private readonly SALE_STAGES = ['opened', 'resolved', 'notice_given', 'advertised', 'sold', 'completed', 'withdrawn'];
  /* One predicate for the sale register and the count beside it. */
  private saleCasesWhere(status?: string) {
    const params: any[] = []; const where: string[] = [];
    if (status === 'open') where.push(`sc.status NOT IN ('completed','withdrawn')`);
    else if (status) { params.push(status); where.push(`sc.status=$${params.length}`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  /**
   * How many sale-of-land cases the filters really match, and the arrears and
   * recovery money across all of them, against the 500 the register shows.
   *
   * Every row here is a council selling somebody's land for unpaid rates under
   * s713-s719, which makes this the most serious register in the product per record.
   * A council opens a handful of these a year, so 500 is decades and the cap will
   * almost never bite on the count of cases.
   *
   * The MONEY is the reason this is worth doing anyway. Arrears recovered, the costs
   * of recovery, and the surplus held for a former owner are figures that appear in
   * the council's financial statements and, for the surplus, are money the council is
   * holding on trust for a person it has just dispossessed. A total summed over
   * whatever 500 cases happened to be most recent is not an approximation of any of
   * those, and unlike a missing row nobody would ever notice: the number simply looks
   * plausible and is wrong. All four are summed in the database over the whole set.
   */
  async saleCasesCount(council: string, status?: string): Promise<RegisterCount & { totalArrears: number; totalCleared: number; totalCosts: number; totalSurplus: number }> {
    const { wsql, params } = this.saleCasesWhere(status);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(sc.arrears_at_open),0) AS arrears,
              COALESCE(sum(sc.arrears_cleared),0) AS cleared,
              COALESCE(sum(sc.recovery_costs),0) AS costs,
              COALESCE(sum(sc.surplus),0) AS surplus
         FROM property.rate_sale_case sc
         JOIN property.rate_assessment ra ON ra.id=sc.assessment_id
        ${wsql}`, params);
    return {
      total: Number(r?.n || 0), cap: SALE_CASES_CAP,
      totalArrears: round2(Number(r?.arrears || 0)),
      totalCleared: round2(Number(r?.cleared || 0)),
      totalCosts: round2(Number(r?.costs || 0)),
      totalSurplus: round2(Number(r?.surplus || 0)),
    };
  }

  /** The sale register: open/active cases with their stage and the assessment. */
  async listSaleCases(council: string, status?: string) {
    const { wsql, params } = this.saleCasesWhere(status);
    return this.tenant.query(council,
      `SELECT sc.id, sc.case_number AS "caseNumber", sc.status, sc.opened_date AS "openedDate",
              sc.arrears_at_open AS "arrearsAtOpen", sc.oldest_since AS "oldestSince",
              sc.sale_date AS "saleDate", sc.sale_price AS "salePrice", sc.arrears_cleared AS "arrearsCleared",
              sc.surplus, sc.shortfall, sc.recovery_costs AS "recoveryCosts", sc.purchaser,
              ra.id AS "assessmentId", ra.assessment_number AS "assessmentNumber", ra.balance,
              p.formatted_address AS "address", cust.full_name AS "ratepayer"
         FROM property.rate_sale_case sc
         JOIN property.rate_assessment ra ON ra.id=sc.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
        ${wsql}
        ORDER BY sc.created_at DESC LIMIT ${SALE_CASES_CAP}`, params);
  }
  async getSaleCase(council: string, id: string) {
    const sc = (await this.tenant.query<any>(council,
      `SELECT sc.*, sc.case_number AS "caseNumber", sc.assessment_id AS "assessmentId",
              ra.assessment_number AS "assessmentNumber", ra.balance, p.formatted_address AS "address",
              p.title_display AS "titleDisplay", cust.full_name AS "ratepayer"
         FROM property.rate_sale_case sc
         JOIN property.rate_assessment ra ON ra.id=sc.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
        WHERE sc.id=$1`, [id]))[0];
    if (!sc) throw new NotFoundException('Sale case not found');
    sc.events = await this.tenant.query(council,
      `SELECT stage, event_date AS "eventDate", notes FROM property.rate_sale_event WHERE case_id=$1 ORDER BY event_date, created_at`, [id]);
    return sc;
  }
  /** Open a sale case against an eligible assessment (rates unpaid > 5 years). */
  async openSaleCase(council: string, user: string | null, assessmentId: string, dto: { years?: number; override?: boolean } = {}) {
    const eligible = await this.section721(council, dto.years ?? 5);
    const elig = eligible.find((e: any) => e.id === assessmentId);
    if (!elig && !dto.override) throw new BadRequestException('This assessment is not yet eligible for sale of land (rates not unpaid beyond the statutory period). Use override only with legal advice.');
    return this.tenant.withUser(council, user, async (c) => {
      const open = (await c.query(`SELECT id FROM property.rate_sale_case WHERE assessment_id=$1 AND status NOT IN ('completed','withdrawn')`, [assessmentId])).rows[0];
      if (open) throw new BadRequestException('An open sale case already exists for this assessment.');
      const ra = (await c.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [assessmentId])).rows[0];
      if (!ra) throw new NotFoundException('Assessment not found');
      const num = (await c.query(`SELECT meta.next_sequence_value('SALE_CASE_NUMBER') AS n`)).rows[0].n;
      const r = await c.query(
        `INSERT INTO property.rate_sale_case (case_number, assessment_id, status, arrears_at_open, oldest_since, created_by)
         VALUES ($1,$2,'opened',$3,$4,$5) RETURNING id`,
        [num, assessmentId, round2(Number(ra.balance)), elig?.since || null, user]);
      await c.query(`INSERT INTO property.rate_sale_event (case_id, stage, notes, created_by) VALUES ($1,'opened',$2,$3)`,
        [r.rows[0].id, dto.override && !elig ? 'Opened under override' : 'Eligible: rates unpaid beyond the statutory period', user]);
      return { id: r.rows[0].id, caseNumber: num };
    });
  }
  /** Progress a case through the statutory stages (resolution → notice → advertised). */
  async advanceSaleCase(council: string, user: string | null, id: string, dto: { stage: string; date?: string; notes?: string }) {
    const stage = dto.stage;
    if (!['resolved', 'notice_given', 'advertised'].includes(stage)) throw new BadRequestException('Use resolved, notice_given or advertised — completing a sale uses the sale step.');
    const col = ({ resolved: 'resolution_date', notice_given: 'notice_date', advertised: 'advertised_date' } as any)[stage];
    return this.tenant.withUser(council, user, async (c) => {
      const sc = (await c.query(`SELECT status FROM property.rate_sale_case WHERE id=$1`, [id])).rows[0];
      if (!sc) throw new NotFoundException('Sale case not found');
      if (['completed', 'withdrawn'].includes(sc.status)) throw new BadRequestException('This case is closed.');
      await c.query(`UPDATE property.rate_sale_case SET status=$2, ${col}=COALESCE($3::date, current_date), updated_at=now() WHERE id=$1`, [id, stage, dto.date || null]);
      await c.query(`INSERT INTO property.rate_sale_event (case_id, stage, event_date, notes, created_by) VALUES ($1,$2,COALESCE($3::date,current_date),$4,$5)`,
        [id, stage, dto.date || null, dto.notes || null, user]);
      return { id, status: stage };
    });
  }
  /** Complete the sale: proceeds clear the outstanding rates (posted as a payment
   *  through the rates ledger), any surplus is held in trust for the former owner. */
  async completeSale(council: string, user: string | null, id: string, dto: { salePrice: number; recoveryCosts?: number; saleDate?: string; purchaser?: string; notes?: string }) {
    const salePrice = round2(Number(dto.salePrice));
    if (!salePrice || salePrice <= 0) throw new BadRequestException('Enter the sale price');
    const recoveryCosts = round2(Math.max(0, Number(dto.recoveryCosts || 0)));
    return this.tenant.withUser(council, user, async (c) => {
      const sc = (await c.query(`SELECT sc.*, ra.balance FROM property.rate_sale_case sc JOIN property.rate_assessment ra ON ra.id=sc.assessment_id WHERE sc.id=$1`, [id])).rows[0];
      if (!sc) throw new NotFoundException('Sale case not found');
      if (['completed', 'withdrawn'].includes(sc.status)) throw new BadRequestException('This case is already closed.');
      const balance = round2(Number(sc.balance));
      const proceedsForRates = round2(Math.max(0, salePrice - recoveryCosts));
      const cleared = round2(Math.min(balance, proceedsForRates));
      const surplus = round2(proceedsForRates - cleared);
      const shortfall = round2(balance - cleared);
      // Clear the outstanding rates via a payment on the assessment (reduces the
      // balance; picked up by the rates GL posting run like any other receipt).
      if (cleared > 0) {
        const cur = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
        await c.query(
          `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reference, reason, effective_date, created_by)
           VALUES ($1,$2,'payment',$3,'sale_of_land',$4,$5,COALESCE($6::date,current_date),$7)`,
          [sc.assessment_id, cur?.id || null, -Math.abs(cleared), sc.case_number, 'Proceeds of sale of land for unpaid rates', dto.saleDate || null, user]);
        await this.recalcBalance(c, sc.assessment_id);
      }
      await c.query(
        `UPDATE property.rate_sale_case
            SET status='completed', sale_date=COALESCE($2::date,current_date), sale_price=$3, recovery_costs=$4,
                arrears_cleared=$5, surplus=$6, shortfall=$7, purchaser=$8, notes=COALESCE($9, notes), updated_at=now()
          WHERE id=$1`,
        [id, dto.saleDate || null, salePrice, recoveryCosts, cleared, surplus, shortfall, dto.purchaser || null, dto.notes || null]);
      await c.query(`INSERT INTO property.rate_sale_event (case_id, stage, event_date, notes, created_by) VALUES ($1,'sold',COALESCE($2::date,current_date),$3,$4)`,
        [id, dto.saleDate || null, `Sold for ${salePrice.toFixed(2)}; rates cleared ${cleared.toFixed(2)}; surplus ${surplus.toFixed(2)} held in trust`, user]);
      return { id, status: 'completed', salePrice, recoveryCosts, arrearsCleared: cleared, surplus, shortfall };
    });
  }
  async withdrawSaleCase(council: string, user: string | null, id: string, dto: { reason?: string } = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.rate_sale_case SET status='withdrawn', withdrawn_reason=$2, updated_at=now() WHERE id=$1 AND status NOT IN ('completed','withdrawn') RETURNING id`, [id, dto.reason || null]);
      if (!r.rowCount) throw new BadRequestException('Only an active case can be withdrawn.');
      await c.query(`INSERT INTO property.rate_sale_event (case_id, stage, notes, created_by) VALUES ($1,'withdrawn',$2,$3)`, [id, dto.reason || null, user]);
      return { id, status: 'withdrawn' };
    });
  }

  // ---- EOFY rollover ---------------------------------------------------------
  async eofy(council: string, user: string | null) {
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT * FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      if (!cur) throw new BadRequestException('No current financial year set');
      // next year exists?
      const nextCode = bumpYearCode(cur.code);
      let next = (await c.query(`SELECT * FROM property.financial_year WHERE code=$1`, [nextCode])).rows[0];
      await c.query(`UPDATE property.financial_year SET status='closed', is_current=false WHERE id=$1`, [cur.id]);
      if (!next) {
        const ins = await c.query(
          `INSERT INTO property.financial_year (code, label, start_date, end_date, status, is_current)
           VALUES ($1,$2, ($3::date + 1), (($3::date + 1) + interval '1 year' - interval '1 day'), 'open', true) RETURNING id`,
          [nextCode, nextCode + ' Rating Year', cur.end_date]);
        next = { id: ins.rows[0].id, code: nextCode };
      } else {
        await c.query(`UPDATE property.financial_year SET is_current=true, status='open' WHERE id=$1`, [next.id]);
      }
      // Carry the rate configuration forward so the new year is ready to levy
      // (the council then adjusts the rates for the new year).
      /* rebate_eligible AND cap_eligible ARE CARRIED TOO, and their absence was
         the most expensive omission in this module. Both are NOT NULL DEFAULT
         false, and this INSERT listed its columns explicitly without them, so
         every rule carried into a new rating year arrived rebate-ineligible and
         cap-ineligible. The first levy of the new year therefore rebated NOBODY:
         every pensioner concession silently became $0 and every capped
         assessment uncapped, until somebody re-ticked the flag on every rule by
         hand, and nothing on any screen said it had happened. A council would
         meet it as a room full of pensioners holding notices for the full
         amount.
         It is the same defect as the column defaults elsewhere in this round,
         in the path where it costs the most: a column left out of an INSERT is
         a decision handed to a schema default, and `false` is not a decision
         anybody took about a pensioner's rebate. */
      const copied = await c.query(
        `INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, rating_zone_id, ad_valorem, rate_in_dollar, base_amount, minimum_amount, fixed_amount, value_basis, rebate_eligible, cap_eligible)
         SELECT $1, rating_category_id, rate_charge_id, rating_zone_id, ad_valorem, rate_in_dollar, base_amount, minimum_amount, fixed_amount, value_basis, rebate_eligible, cap_eligible
           FROM property.rate_config WHERE financial_year_id=$2
         ON CONFLICT (financial_year_id, rating_category_id, rate_charge_id, rating_zone_id) DO NOTHING`,
        [next.id, cur.id]);
      // Carry the closing year's net rates forward as dated arrears — the year's
      // end date is the "became payable / remained unpaid" anchor used to age the
      // debt for recovery (s713). Only assessments with net charges get a row.
      const arr = await c.query(
        `INSERT INTO property.assessment_arrears (assessment_id, origin_financial_year_id, origin_year_code, due_date, amount)
         SELECT ac.assessment_id, $1, $2, $3::date, round(sum(ac.amount - ac.rebate_amount), 2)
           FROM property.assessment_charge ac
           JOIN property.rate_assessment ra ON ra.id=ac.assessment_id
          WHERE ac.financial_year_id=$1
          GROUP BY ac.assessment_id
         HAVING sum(ac.amount - ac.rebate_amount) > 0
         ON CONFLICT (assessment_id, origin_financial_year_id) DO UPDATE SET amount=EXCLUDED.amount, due_date=EXCLUDED.due_date`,
        [cur.id, cur.code, cur.end_date]);
      // Recompute balances: (new) current-year charges + arrears + ledger.
      await c.query(
        `UPDATE property.rate_assessment ra SET balance =
           COALESCE((SELECT sum(ac.amount - ac.rebate_amount) FROM property.assessment_charge ac
                       JOIN property.financial_year f ON f.id=ac.financial_year_id AND f.is_current WHERE ac.assessment_id=ra.id),0)
         + COALESCE((SELECT sum(aa.amount) FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id),0)
         + COALESCE((SELECT sum(t.amount) FROM property.assessment_transaction t WHERE t.assessment_id=ra.id),0)`);
      return { closed: cur.code, opened: nextCode, rulesCarriedForward: copied.rowCount, arrearsCarriedForward: arr.rowCount };
    });
  }

  // ---- Notice dispatch (generate notices for a year) -------------------------
  async generateNotices(council: string, user: string | null, financialYearId: string, noticeType = 'annual', instalmentSeq?: number) {
    if (!financialYearId) throw new BadRequestException('Choose a financial year');
    const seq = noticeType === 'instalment' && instalmentSeq != null && instalmentSeq !== ('' as any) ? Number(instalmentSeq) : null;
    return this.tenant.withUser(council, user, async (c) => {
      const asmts = (await c.query(
        `SELECT ra.id, COALESCE((SELECT sum(ac.amount - ac.rebate_amount) FROM property.assessment_charge ac WHERE ac.assessment_id=ra.id AND ac.financial_year_id=$1),0) AS amount
           FROM property.rate_assessment ra WHERE ra.status='active'`, [financialYearId])).rows;
      let made = 0;
      for (const a of asmts) {
        if (Number(a.amount) <= 0) continue;
        let amount = Number(a.amount);
        // A per-instalment notice is a coupon for one instalment: its amount is the
        // amount needed to bring the account up to date at that instalment's due date
        // (so any random part-payments already made are reflected). Skip if nothing
        // is owed on that instalment, or the assessment has no such instalment.
        if (seq != null) {
          const pos = await this.instalmentPosition(council, a.id, financialYearId);
          const inst = pos.instalments.find((i: any) => i.seq === seq);
          if (!inst || inst.amountDueNow <= 0) continue;
          amount = inst.amountDueNow;
        }
        const num = (await c.query(`SELECT meta.next_sequence_value('RATE_NOTICE_NUMBER') AS v`)).rows[0].v;
        await c.query(
          `INSERT INTO property.rate_notice (assessment_id, financial_year_id, notice_number, notice_type, amount, instalment_seq, status) VALUES ($1,$2,$3,$4,$5,$6,'issued')`,
          [a.id, financialYearId, num, noticeType, amount, seq]);
        made++;
      }
      return { generated: made };
    });
  }
  /**
   * Apportion the current year's rates & charges between vendor and purchaser as
   * at a settlement date — the standard NSW conveyancing split. The vendor is
   * responsible up to the day BEFORE settlement; the purchaser from the
   * settlement date to the end of the rating year. Each charge is split pro-rata
   * by days (net of any rebate), and the statement notes that arrears
   * outstanding at settlement remain the vendor's responsibility.
   */
  async apportionment(council: string, assessmentId: string, settlementDate?: string) {
    if (!settlementDate || !/^\d{4}-\d{2}-\d{2}$/.test(settlementDate)) throw new BadRequestException('A settlement date (YYYY-MM-DD) is required');
    const a = await this.getAssessment(council, assessmentId);
    const fy = (await this.tenant.query<any>(council,
      `SELECT code, label, start_date AS "startDate", end_date AS "endDate" FROM property.financial_year WHERE is_current LIMIT 1`))[0];
    if (!fy) throw new BadRequestException('No current financial year is configured');
    const cy = (a.years || []).find((y: any) => y.isCurrent) || (a.years || [])[0] || { lines: [], net: 0 };

    const DAY = 86400000;
    // financial_year.start/end come back as timestamps; normalise to date-only.
    const yStartStr = new Date(fy.startDate).toISOString().slice(0, 10);
    const yEndStr = new Date(fy.endDate).toISOString().slice(0, 10);
    const yStart = new Date(yStartStr + 'T00:00:00Z');
    const yEnd = new Date(yEndStr + 'T00:00:00Z');
    const settle = new Date(settlementDate + 'T00:00:00Z');
    const dmy = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
    if (settle < yStart || settle > yEnd) {
      throw new BadRequestException(`Settlement date must fall within the current rating year (${dmy(yStart)} to ${dmy(yEnd)}).`);
    }
    const totalDays = Math.round((yEnd.getTime() - yStart.getTime()) / DAY) + 1;   // inclusive of both endpoints
    const vendorDays = Math.round((settle.getTime() - yStart.getTime()) / DAY);     // year start .. day before settlement
    const purchaserDays = totalDays - vendorDays;                                   // settlement day .. year end

    const lines = (cy.lines || []).map((l: any) => {
      const annual = round2(Number(l.amount || 0) - Number(l.rebateAmount || 0));   // net charge for the year
      const purchaser = round2(annual * purchaserDays / totalDays);
      const vendor = round2(annual - purchaser);                                    // exact split — no rounding drift
      return { chargeName: l.chargeName, chargeKind: l.chargeKind, annual, vendor, purchaser };
    });
    const sum = (k: 'annual' | 'vendor' | 'purchaser') => round2(lines.reduce((s: number, x: any) => s + x[k], 0));

    return {
      assessmentId,
      assessmentNumber: a.assessmentNumber,
      address: a.address,
      ratepayer: a.ratepayer,
      ratingCategory: a.category || null,
      year: { code: fy.code, label: fy.label, start: yStartStr, end: yEndStr, totalDays },
      settlementDate,
      vendorDays,
      purchaserDays,
      lines,
      totals: { annual: sum('annual'), vendor: sum('vendor'), purchaser: sum('purchaser') },
      balanceAsAt: round2(Number(a.balance || 0)),
      note: 'The vendor is responsible for all rates and charges up to the day before settlement, and for any arrears outstanding at settlement; the purchaser is responsible from the settlement date to the end of the rating year. This apportionment is provided as a guide for settlement adjustment and does not alter the amount payable to Council.',
    };
  }

  /** A printable vendor/purchaser apportionment statement for an assessment. */
  async apportionmentPrintHtml(council: string, assessmentId: string, settlementDate?: string): Promise<string> {
    const ap = await this.apportionment(council, assessmentId, settlementDate);
    const T = printTheme(await this.brand.tokens(council));
    const councilName = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'Council';
    const cfg = await this.getNoticeConfig(council).catch(() => ({} as any));
    const esc = (v: any) => String(v ?? '').replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[m]);
    const money = (v: any) => `$${Number(v || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const dmy = (s: string) => { const d = new Date(s + 'T00:00:00Z'); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`; };
    const rows = ap.lines.map((l: any) =>
      `<tr><td>${esc(l.chargeName)}</td><td class="r">${money(l.annual)}</td><td class="r">${money(l.vendor)}</td><td class="r">${money(l.purchaser)}</td></tr>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Rates Apportionment ${esc(ap.assessmentNumber)}</title>
<style>
  body{font-family:"Segoe UI",system-ui,Arial,sans-serif;color:#222;max-width:760px;margin:22px auto;padding:0 24px;font-size:13.5px;line-height:1.5}
  h1{font-size:18px;color:${T.brand};margin:0 0 2px}.sub{color:#666;font-size:12.5px;margin-bottom:14px}
  .box{border:1px solid ${T.edge};border-radius:8px;padding:12px 14px;margin:10px 0;background:${T.wash}}
  table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13px}
  th,td{padding:7px 10px;border-bottom:1px solid #eee;text-align:left}
  th{background:${T.chip};color:${T.brand};font-size:11.5px;text-transform:uppercase;letter-spacing:.4px}
  td.r,th.r{text-align:right;font-variant-numeric:tabular-nums}
  tfoot td{font-weight:800;border-top:2px solid ${T.brand};background:${T.wash}}
  .note{font-size:11.5px;color:#555;margin-top:12px}
  @media print{body{margin:0}.noprint{display:none}}
</style></head><body>
  <h1>${esc(councilName)} — Rates &amp; Charges Apportionment</h1>
  <div class="sub">Vendor / purchaser settlement adjustment${cfg.abn ? ` · ABN ${esc(cfg.abn)}` : ''}</div>
  <div class="box">
    <b>Assessment ${esc(ap.assessmentNumber)}</b> — ${esc(ap.address || '')}<br>
    Ratepayer: ${esc(ap.ratepayer || '—')}${ap.ratingCategory ? ` · Category: ${esc(ap.ratingCategory)}` : ''}<br>
    Rating year ${esc(ap.year.code)}: ${dmy(ap.year.start)} to ${dmy(ap.year.end)} (${ap.year.totalDays} days)<br>
    <b>Settlement date: ${dmy(ap.settlementDate)}</b> — vendor ${ap.vendorDays} days, purchaser ${ap.purchaserDays} days
  </div>
  <table>
    <thead><tr><th>Charge</th><th class="r">Annual</th><th class="r">Vendor</th><th class="r">Purchaser</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="4">No current-year charges levied.</td></tr>'}</tbody>
    <tfoot><tr><td>Total</td><td class="r">${money(ap.totals.annual)}</td><td class="r">${money(ap.totals.vendor)}</td><td class="r">${money(ap.totals.purchaser)}</td></tr></tfoot>
  </table>
  <div class="box">Current account balance as at issue: <b>${money(ap.balanceAsAt)}</b>. Any arrears outstanding at settlement remain payable by the vendor.</div>
  <div class="note">${esc(ap.note)}</div>
  ${printButton(T)}
</body></html>`;
  }

  listNotices(council: string, financialYearId?: string) {
    return this.tenant.query(council,
      `SELECT n.id, n.notice_number AS "noticeNumber", n.notice_type AS "type", n.instalment_seq AS "instalmentSeq", n.amount, n.issued_date AS "issuedDate", n.status,
              ra.id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address"
         FROM property.rate_notice n
         JOIN property.rate_assessment ra ON ra.id=n.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
        ${financialYearId ? 'WHERE n.financial_year_id=$1' : ''}
        ORDER BY n.issued_date DESC, n.notice_number DESC LIMIT ${NOTICES_CAP}`, financialYearId ? [financialYearId] : []);
  }

  /**
   * How many notices the year filter really matches, against the 500 the list
   * returns.
   *
   * A notice run issues one notice per assessment per year, so a council of
   * 40,000 assessments issues 40,000 annual notices and four times that again if
   * it notices instalments. The register showed the most recent five hundred and
   * paged and filtered those in the browser: an officer chasing a notice number
   * a ratepayer had read down the phone typed it into the column filter, was told
   * the register held no such notice, and had no way to know the search had
   * covered about one per cent of the year.
   *
   * Counted separately rather than folded into the list read. The list is the
   * hot path, and a COUNT(*) attached to every load of it on a deployment that
   * expects heavy concurrency would cost more than the bug does. This is issued
   * once when the screen opens.
   */
  async noticesCount(council: string, financialYearId?: string): Promise<RegisterCount> {
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.rate_notice n
        ${financialYearId ? 'WHERE n.financial_year_id=$1' : ''}`, financialYearId ? [financialYearId] : []);
    return { total: Number(r?.n || 0), cap: NOTICES_CAP };
  }

  /** Get-or-create a notice for an assessment's current year, then return its id
   *  (used by the "Print rate notice" action on an assessment). */
  async noticeForAssessment(council: string, user: string | null, assessmentId: string, noticeType = 'annual', instalmentSeq?: number) {
    const seq = noticeType === 'instalment' && instalmentSeq != null && instalmentSeq !== ('' as any) ? Number(instalmentSeq) : null;
    return this.tenant.withUser(council, user, async (c) => {
      const cy = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      if (!cy) throw new BadRequestException('No current financial year');
      const existing = (await c.query(
        `SELECT id FROM property.rate_notice WHERE assessment_id=$1 AND financial_year_id=$2 AND notice_type=$3 AND instalment_seq IS NOT DISTINCT FROM $4 ORDER BY created_at DESC LIMIT 1`,
        [assessmentId, cy.id, noticeType, seq])).rows[0];
      if (existing) return { id: existing.id };
      let amount: number;
      if (seq != null) {
        const pos = await this.instalmentPosition(council, assessmentId, cy.id);
        const inst = pos.instalments.find((i: any) => i.seq === seq);
        if (!inst) throw new BadRequestException(`This assessment has no instalment ${seq} for the current year.`);
        amount = inst.amountDueNow;
      } else {
        amount = Number((await c.query(`SELECT COALESCE(sum(amount - rebate_amount),0) AS n FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2`, [assessmentId, cy.id])).rows[0].n);
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('RATE_NOTICE_NUMBER') AS v`)).rows[0].v;
      const ins = await c.query(`INSERT INTO property.rate_notice (assessment_id, financial_year_id, notice_number, notice_type, amount, instalment_seq, status) VALUES ($1,$2,$3,$4,$5,$6,'issued') RETURNING id`, [assessmentId, cy.id, num, noticeType, amount, seq]);
      return { id: ins.rows[0].id, created: true };
    });
  }

  /** Render a full, printable rate notice as HTML (statement of the account:
   *  charges, rebate, arrears, interest, total, and the instalment schedule with
   *  due dates, plus how to pay). Reflects the account as at now. */
  /* ---- The council's wording on the rate notice (12 November) ----------- */
  async noticeTemplate(council: string): Promise<NoticeTemplate> {
    const row = (await this.tenant.query<any>(council, `SELECT content FROM property.rate_notice_template WHERE id=1`).catch(() => []))[0];
    return row?.content && typeof row.content === 'object' ? row.content : {};
  }
  async saveNoticeTemplate(council: string, user: string | null, body: any): Promise<NoticeTemplate> {
    const t = cleanNoticeTemplate(body);
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`INSERT INTO property.rate_notice_template (id, content, updated_by, updated_at) VALUES (1, $1::jsonb, $2, now())
                     ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content, updated_by=EXCLUDED.updated_by, updated_at=now()`, [JSON.stringify(t), user]);
    });
    return t;
  }
  /** The latest notice, for the template preview: an annual one where there is one. */
  async latestNoticeId(council: string): Promise<string | null> {
    return (await this.tenant.query<any>(council,
      `SELECT id FROM property.rate_notice ORDER BY (notice_type='annual') DESC, issued_date DESC NULLS LAST, created_at DESC LIMIT 1`).catch(() => []))[0]?.id || null;
  }

  async noticePrintHtml(council: string, noticeId: string, override?: NoticeTemplate): Promise<string> {
    const n = (await this.tenant.query<any>(council,
      `SELECT n.notice_number AS "noticeNumber", n.notice_type AS "type", n.issued_date AS "issuedDate",
              n.assessment_id AS "assessmentId", n.instalment_seq AS "instalmentSeq", n.financial_year_id AS "yearId",
              fy.code AS "yearCode", fy.label AS "yearLabel", fy.start_date AS "yearStart", fy.end_date AS "yearEnd",
              fy.valuation_base_date AS "baseDate", fy.interest_rate_percent AS "interestRate"
         FROM property.rate_notice n JOIN property.financial_year fy ON fy.id=n.financial_year_id WHERE n.id=$1`, [noticeId]))[0];
    if (!n) throw new NotFoundException('Notice not found');
    const a = await this.getAssessment(council, n.assessmentId);
    const pos = await this.instalmentPosition(council, n.assessmentId, n.yearId);
    const T = printTheme(await this.brand.tokens(council));
    const councilName = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'Council';
    const pm = await this.getPaymentMethods(council).catch(() => ({} as any));
    const cfg = await this.getNoticeConfig(council).catch(() => ({} as any));
    const tpl: NoticeTemplate = override ?? await this.noticeTemplate(council);
    // ratepayer postal address
    const cust = a.ratepayerId ? (await this.tenant.query<any>(council,
      `SELECT full_name, postal_line1, postal_line2, postal_suburb, postal_state, postal_postcode FROM property.customer WHERE id=$1`, [a.ratepayerId]))[0] : null;

    const esc = (v: any) => String(v ?? '').replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[m]);
    const money = (v: any) => `$${Number(v || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const issued = n.issuedDate ? new Date(n.issuedDate).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
    const typeLabel = ({ annual: 'Annual Rates & Charges Notice', instalment: 'Instalment Notice', supplementary: 'Supplementary Rates Notice', reminder: 'Payment Reminder Notice', overdue: 'Overdue Rates Notice', final: 'FINAL NOTICE — Overdue Rates' } as any)[n.type] || 'Rates Notice';
    const postal = cust ? [cust.postal_line1, cust.postal_line2, [cust.postal_suburb, cust.postal_state, cust.postal_postcode].filter(Boolean).join(' ')].filter(Boolean) : [];
    const cy = (a.years || []).find((y: any) => y.isCurrent) || (a.years || [])[0] || { lines: [], total: 0, rebate: 0, net: 0 };

    // --- date + formatting helpers ---
    const D = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const dmy = (v: any) => { if (!v) return ''; const d = new Date(v); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCFullYear()).slice(2)}`; };
    const dMon = (v: any) => { if (!v) return ''; const d = new Date(v); return `${String(d.getUTCDate()).padStart(2, '0')}-${D[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`; };
    const dLong = (v: any) => { if (!v) return ''; const d = new Date(v); return `${d.getUTCDate()} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
    const nInst = pos.numberOfInstalments;
    const firstInst = pos.instalments[0] || null;
    // A per-instalment notice (coupon) is for one specific instalment; every other
    // notice keys off the first instalment's due date.
    const couponInst = (n.type === 'instalment' && n.instalmentSeq != null) ? pos.instalments.find((i: any) => i.seq === Number(n.instalmentSeq)) : null;
    const dueInst = couponInst || firstInst;
    const dueDate = dueInst ? dueInst.dueDate : null;
    const slipAmount = couponInst ? couponInst.amountDueNow : (firstInst?.amount ?? a.balance);
    const totalDue = a.balance;
    const interestRate = n.interestRate != null ? Number(n.interestRate) : null;

    // Charge rows in the NSW column layout: PARTICULARS | RATE | RATEABLE VALUE (BASE DATE) | AMOUNT.
    const chargeRows = (cy.lines || []).map((l: any) => {
      const isAdVal = l.valueUsed != null && l.rateInDollar != null;
      const rate = isAdVal ? Number(l.rateInDollar).toFixed(Number(l.rateInDollar) < 1 ? 8 : 4) : (l.rateInDollar != null ? Number(l.rateInDollar).toFixed(4) : '');
      const rv = l.valueUsed != null ? Number(l.valueUsed).toLocaleString('en-AU') : (l.serviceCount != null ? String(l.serviceCount) : '1');
      const name = esc(l.chargeName) + (l.minimumApplied ? ' Min' : '') + (l.capped ? ' <span class="tag">pegged</span>' : '');
      return `<tr><td class="mono">${name}</td><td class="r mono">${rate}</td><td class="r mono">${rv}</td><td class="r mono">${money(l.amount)}</td></tr>`;
    }).join('');
    const rebateRow = cy.rebate > 0 ? `<tr><td class="mono">Less pensioner / special rebate</td><td></td><td></td><td class="r mono">−${money(cy.rebate)}</td></tr>` : '';
    const arrearsRows = (a.arrears || []).map((ar: any) => `<tr><td class="mono">Arrears brought forward — ${esc(ar.yearCode)}</td><td></td><td class="r mono">due ${dmy(ar.dueDate)}</td><td class="r mono">${money(ar.amount)}</td></tr>`).join('');

    // Instalment boxes (1st..4th) across the foot of the account.
    const ord = ['1st', '2nd', '3rd', '4th', '5th', '6th'];
    const instBoxes = pos.instalments.map((it: any, i: number) =>
      `<td class="ins"><div class="insh">${ord[i] || it.seq + 'th'} INSTALMENT</div><div class="insa">${money(it.amount)}</div><div class="insd">${dMon(it.dueDate)}</div></td>`).join('');

    // A payment QR (BPAY-style payload) for the tear-off slip.
    let qr = '';
    try { qr = await QRCode.toDataURL(`BPAY\nBiller:${cfg.bpayBillerCode || ''}\nRef:${a.assessmentNumber}\nAmount:${Number(slipAmount ?? totalDue).toFixed(2)}`, { margin: 1, width: 130 }); } catch { /* QR is optional */ }
    const couponNote = couponInst ? `<div class="legal" style="background:${T.wash};border:1px solid ${T.edge};border-radius:6px;padding:8px 10px"><b>This notice is for Instalment ${couponInst.seq} of ${nInst}.</b> Amount due by ${dmy(couponInst.dueDate)}: <b>${money(couponInst.amountDueNow)}</b>. You can also pay any amount — it reduces the earliest unpaid instalment and the remainder carries to the next.</div>` : '';

    /* The council's own wording (12 November). Anything not worded keeps the
       shipped text below, so a council that has written nothing gets exactly
       the notice it always had. */
    const mergeVals: Record<string, string> = {
      councilName, ratepayerName: cust?.full_name || a.ratepayer || '', assessmentNumber: a.assessmentNumber || '',
      propertyAddress: a.address || '', totalDue: money(totalDue), dueDate: dmy(dueDate) || dmy(n.yearStart),
      financialYear: n.yearLabel || n.yearCode || '', yearStart: dmy(n.yearStart), yearEnd: dmy(n.yearEnd),
      interestRate: interestRate != null ? String(interestRate) : '', phone: cfg.phone || '', website: cfg.website || '',
    };
    const tplBanner = tpl.banner ? renderNoticeText(tpl.banner, mergeVals, false) : '';
    const tplFront = tpl.frontMessage ? `<div class="legal" style="border:1px solid ${T.edge};border-radius:6px;padding:8px 10px;margin-top:8px">${renderNoticeText(tpl.frontMessage, mergeVals)}</div>` : '';
    const tplBack = tpl.backSections?.length ? tpl.backSections.map((x) => `${x.heading ? `<h4>${renderNoticeText(x.heading, mergeVals, false)}</h4>` : ''}${renderNoticeText(x.body || '', mergeVals)}`).join('') : '';
    const tplFooter = tpl.footer ? `<div class="legal" style="margin-top:12px;border-top:1px solid ${T.edge};padding-top:6px">${renderNoticeText(tpl.footer, mergeVals)}</div>` : '';

    // Council correspondence block.
    const corr = [councilName, ...(cfg.correspondence || []), cfg.phone ? `Telephone: ${cfg.phone}` : '', cfg.website || ''].filter(Boolean);

    // Payment-options text for the back page.
    const payHow = [
      cfg.payUrl ? `<p><b>Online</b> using Visa, American Express or Mastercard at <u>${esc(cfg.payUrl)}</u> — you'll need your assessment number and the amount due.</p>` : '',
      cfg.cardPhone ? `<p><b>By phone</b> — call ${esc(cfg.cardPhone)} and follow the prompts to pay by MasterCard, VISA or American Express.</p>` : '',
      cfg.bpayBillerCode ? `<p><b>BPAY</b> from your bank account — Biller Code <b>${esc(cfg.bpayBillerCode)}</b>, reference <b>${esc(a.assessmentNumber)}</b>.</p>` : '',
      `<p><b>Direct debit</b> from your nominated bank account — you control when you pay, or authorise us to withdraw the amounts when due.</p>`,
      cfg.correspondence?.length ? `<p><b>Mail</b> your cheque or money order (not negotiable), payable to ${esc(councilName)}, to ${esc(cfg.correspondence.join(', '))}.</p>` : '',
    ].filter(Boolean).join('');

    return `<!doctype html><html><head><meta charset="utf-8"><title>Rate Notice ${esc(n.noticeNumber)}</title>
<style>
  body{font-family:"Segoe UI",system-ui,Arial,sans-serif;color:#222;max-width:820px;margin:20px auto;padding:0 22px;line-height:1.4;font-size:13px}
  .mono{font-family:"Courier New",monospace}
  .topgrid{display:flex;justify-content:space-between;gap:20px;align-items:flex-start}
  /* THE FOUR TINTED PANELS ON THE FRONT OF A NOTICE.
     They were an #eef5e9 fill with a #cbd8c4 border, plus an #e9efe4 header on
     the date box: a hand-picked green that appears NOWHERE ELSE in this product.
     print-theme.ts exists to end exactly that ("every one of them wrote #4b2367
     into its own <style> block"), and it did convert the headings and the rules
     — but these four fills survived it, because a fill is easy to miss when the
     heading above it has already been fixed. The result was that a council who
     set their brand to navy still posted a rate notice with green panels on it:
     the most brand-visible document they produce, and the one nobody looks at
     again after go-live. They are tokens now, so they move with the colour.
     Everything else here — the #222 body, the #666 captions, the #bbb rules —
     stays fixed, because that is print typography and it has to survive a
     photocopier. */
  .banner{border:1px solid ${T.edge};background:${T.chip};text-align:center;font-weight:700;padding:7px;margin-bottom:10px}
  .corr{font-size:12px}.corr b{color:#333}
  .abn{font-weight:700}
  .datebox{display:flex;border:1px solid #bbb}
  .datebox .c{padding:6px 16px;text-align:center;border-left:1px solid #bbb;font-size:12.5px}
  .datebox .c:first-child{border-left:none}
  .datebox .h{background:${T.chip};font-weight:700;font-size:11px;text-transform:uppercase}
  .asmt{border:1px solid #bbb;margin-top:8px}
  .asmt .h{background:#eee;text-align:center;font-weight:700;font-size:11px;text-transform:uppercase;padding:3px}
  .asmt .v{text-align:center;font-size:15px;font-weight:700;padding:5px}
  .payonline{border:1px solid ${T.edge};background:${T.chip};text-align:center;padding:6px;margin-top:8px;font-size:12px}
  .bpaybox{border:1px solid #bbb;padding:6px 10px;margin-top:8px;font-size:12.5px;display:flex;gap:8px;align-items:center}
  .ratepayer{margin:14px 0;font-size:14px}
  .changeaddr{border:1px solid ${T.edge};background:${T.chip};text-align:center;padding:5px;font-size:11.5px;margin:8px 0}
  h3{font-size:14px;margin:14px 0 2px;border-bottom:1px solid #333;padding-bottom:2px}
  .cat{text-align:right;font-weight:700;font-size:12.5px}
  table.charges{border-collapse:collapse;width:100%;margin:6px 0;font-size:13px}
  table.charges th{background:#e9e9e9;text-align:right;padding:5px 8px;font-size:11px;border:1px solid #ccc}
  table.charges th:first-child{text-align:left}
  table.charges td{padding:3px 8px}
  table.charges td.r{text-align:right}
  .chargewrap{border:1px solid #ccc}
  .deduct{font-size:12px;margin:6px 0}
  table.inst{border-collapse:collapse;width:100%;font-size:12px;margin-top:4px}
  table.inst td.ins{border:1px solid #999;padding:5px 8px;width:19%}
  table.inst td.tot{background:#e9e9e9;font-weight:700;text-align:center}
  .insh{font-weight:700;font-size:11px}.insa{font-size:13px}.insd{font-size:11.5px}
  .totamt{font-size:18px;font-weight:700}
  .legal{font-size:11.5px;color:#333;margin:10px 0}
  .slip{border-top:2px dashed #999;margin-top:26px;padding-top:14px;display:flex;justify-content:space-between;gap:20px}
  .slip .l{font-size:12.5px}.slip .l tr td{padding:1px 6px}
  .slip .q{text-align:center;font-size:11px;color:#555;max-width:230px}
  .backpage{page-break-before:always;border-top:3px solid #333;margin-top:34px;padding-top:16px}
  .backpage h2{font-size:16px;margin:0 0 8px}
  .backcols{column-count:2;column-gap:26px;font-size:11.5px}
  .backcols h4{color:#333;margin:10px 0 2px;font-size:12px}
  .backcols p{margin:2px 0 8px}
  @media print{body{margin:0}.noprint{display:none}}
</style></head><body>

  <div class="banner">${tplBanner || `RATE NOTICE FOR ${dmy(n.yearStart)} TO ${dmy(n.yearEnd)}`}</div>
  <div class="topgrid">
    <div class="corr">
      <b>Correspondence</b><br>${corr.map((l: string) => esc(l)).join('<br>')}${cfg.abn ? `<br><span class="abn">ABN: ${esc(cfg.abn)}</span>` : ''}
      <div style="margin-top:6px;color:#666">Please see the back of this notice for Customer Service details and payment options.</div>
    </div>
    <div style="min-width:280px">
      <div class="datebox"><div class="c"><div class="h">Posting date</div>${esc(dmy(issued))}</div><div class="c"><div class="h">Due date</div><b>${esc(dmy(dueDate) || dmy(n.yearStart))}</b></div></div>
      <div class="asmt"><div class="h">Assessment number</div><div class="v">${esc(a.assessmentNumber)}</div></div>
      ${cfg.payUrl ? `<div class="payonline"><b>PAY YOUR RATES ONLINE</b><br>${esc(cfg.payUrl)}</div>` : ''}
      ${cfg.bpayBillerCode ? `<div class="bpaybox"><b>BPAY</b><div>Biller Code: <b>${esc(cfg.bpayBillerCode)}</b><br>Ref: <b>${esc(a.assessmentNumber)}</b></div></div>` : ''}
    </div>
  </div>

  <div class="ratepayer">${esc(cust?.full_name || a.ratepayer || 'Not recorded')}<br>${postal.map((l: string) => esc(l)).join('<br>')}</div>
  ${cfg.changeAddressUrl ? `<div class="changeaddr">Go to ${esc(cfg.changeAddressUrl)} to change the mailing address</div>` : ''}

  <h3>Description and situation of land rated <span class="cat" style="float:right">RATING CATEGORY: ${esc(a.category || '—')}</span></h3>
  <div style="font-size:13px">${esc(a.address || '—')}${a.titleDisplay ? `<br>${esc(a.titleDisplay)}` : ''}</div>

  <div class="chargewrap" style="margin-top:8px">
    <table class="charges">
      <thead><tr><th>PARTICULARS OF<br>RATES AND CHARGES</th><th>RATE</th><th>RATEABLE VALUE${n.baseDate ? `<br>BASE DATE ${dmy(n.baseDate)}` : ''}</th><th>AMOUNT</th></tr></thead>
      <tbody>
        ${chargeRows || '<tr><td colspan="4">No charges raised for this year.</td></tr>'}
        ${rebateRow}
        ${arrearsRows}
      </tbody>
    </table>
    <div class="deduct" style="padding:0 8px 6px">PLEASE DEDUCT ANY PAYMENTS MADE SINCE ${esc(dmy(issued))}.</div>
    <table class="inst"><tr>${instBoxes}<td class="tot">TOTAL<br>AMOUNT<br>DUE <span class="totamt">${money(totalDue)}</span></td></tr></table>
  </div>

  ${couponNote}
  ${tplFront}
  <div class="legal">The Due date on this notice applies to current charges only. All arrears are due and payable immediately.<br>
  Interest on arrears (if any) has been calculated to ${esc(dLong(issued))}.${interestRate != null ? ` Interest on overdue rates and charges is charged at ${interestRate}% per annum.` : ''}</div>

  <div class="slip">
    <table class="l"><tbody>
      <tr><td><b>Name:</b></td><td>${esc(cust?.full_name || a.ratepayer || '')}</td></tr>
      <tr><td><b>Assessment Number:</b></td><td>${esc(a.assessmentNumber)}</td></tr>
      <tr><td><b>Instalment Amount:</b></td><td>${money(slipAmount)}</td></tr>
      <tr><td><b>Total Amount:</b></td><td>${money(totalDue)}</td></tr>
      <tr><td><b>Due Date:</b></td><td>${esc(dmy(dueDate) || dmy(n.yearStart))}</td></tr>
      ${cfg.bpayBillerCode ? `<tr><td><b>BPAY:</b></td><td>Biller ${esc(cfg.bpayBillerCode)} · Ref ${esc(a.assessmentNumber)}</td></tr>` : ''}
    </tbody></table>
    ${qr ? `<div class="q"><img src="${qr}" width="120" height="120" alt="Payment QR"><div>Telephone &amp; Internet Banking — BPAY. Use the QR code with the reader in your mobile banking app.</div></div>` : ''}
  </div>

  ${['annual', 'supplementary'].includes(n.type) ? `
  <div class="backpage">
    <h2>${tpl.backTitle ? renderNoticeText(tpl.backTitle, mergeVals, false) : 'Important information'}</h2>
    <div class="backcols">
      ${tplBack || `      <h4>Payment options</h4>
      <p><b>Full payment</b> — pay your rate account in full by the due date; interest is payable on all overdue amounts.</p>
      <p><b>Instalments</b> — pay by quarterly instalments as shown on the front of this notice, or pay more than one instalment at a time. If you choose instalments we send separate notices for the 2nd, 3rd and 4th instalments at least 30 days before each payment date.</p>
      <h4>Financial hardship</h4>
      <p>If you are experiencing financial hardship, please contact us to request a review of your account.</p>
      <h4>Penalty for late payment</h4>
      <p>The due date on this notice applies to current charges only. All arrears, previous instalments, interest, legal charges and/or bank fees are due and payable immediately. Overdue rates and charges will be actively pursued unless an alternative payment arrangement is agreed, and cost associated with certain action may be recoverable as a debt on the property.${interestRate != null ? ` Interest on overdue rates and charges is chargeable on a daily basis at the rate of ${interestRate}% per annum for the period ${dLong(n.yearStart)} to ${dLong(n.yearEnd)}.` : ''}</p>
      <h4>Rebate for eligible pensioners</h4>
      <p>Ratepayers who hold a Pensioner concession card on the date of service of a rate notice are eligible for a rebate on their rates and domestic waste management charges. Application forms are available on request. Where a ratepayer becomes an eligible pensioner during the year, a rebate may be claimed for any full quarterly rating period(s) which remain.</p>
      <h4>Deferred rates and charges</h4>
      <p>Eligible pensioners who have previously deferred payment of rates and charges may continue to defer payment as allowed under the policies applicable for the year in which the rates and charges were accrued.</p>
      <h4>Rateable value</h4>
      <p>The land values assigned for rating purposes are supplied to Council by the Valuer General's Department in accordance with legislation. Any objections or appeals against the valuation of the land value must be directed to the Valuer General's Office. Whether or not an objection is pending, the rates levied must be paid by the due date. More information can be found at nsw.gov.au/valuergeneral.</p>
      <h4>Categorisation of land</h4>
      <p><b>Declaration of Rating Category (s520 LGA 1993)</b> — the rating category of your land is shown on this notice. If this category changes, you must notify us within 30 days.</p>
      <p><b>Application for change of category (s525 LGA 1993)</b> — you can ask us at any time to review the category your land is in.</p>
      <p><b>Appeal against declaration of category (s526 LGA 1993)</b> — you can appeal to the Land and Environment Court within 30 days after your land category is declared.</p>
      <h4>Domestic waste management charges</h4>
      <p>Domestic waste management charges include garbage, clean-up and recycling services. Under the Local Government Act 1993, councils can't use ordinary rates to pay for these services — they must set a fee that covers the reasonable cost of providing them.</p>
      <h4>Appeals</h4>
      <p>Appeals may be made against the levying of the rate on the ground that the land or part of it is not rateable. A property may be non-rateable if it is owned and used in relation to activities carried out by churches, schools, public hospitals, charities or public institutions, per Sections 555 &amp; 556 of the Local Government Act 1993. Appeals must be made within thirty (30) days of the date of service of the notice.</p>`}
      <h4>How you can pay</h4>
      ${payHow}
      ${cfg.customerServiceUrl ? `<p>For details of all customer service locations and opening hours visit ${esc(cfg.customerServiceUrl)}.</p>` : ''}
    </div>
  </div>` : ''}

  ${!['annual', 'supplementary'].includes(n.type) ? `
  <div class="legal" style="border:1px solid ${T.edge};border-radius:6px;padding:10px 12px;margin-top:12px">
    <b>Financial hardship &amp; payment arrangements.</b> If you are unable to pay by the due date, please contact us <u>before the due date</u> to arrange an alternative payment plan. Genuine cases of financial hardship are considered in accordance with Council's Debt Recovery &amp; Hardship Assistance Policy.
    <div style="margin-top:6px">The due date shown on this notice <b>DOES NOT APPLY to overdue rates and charges</b> — all arrears are due and payable immediately, and additional recovery costs may be charged.${interestRate != null ? ` Interest of ${interestRate}% per annum is calculated on a daily basis on all overdue rates and charges.` : ''}</div>
    <div style="margin-top:6px">Payments made on or after the issue date of this notice (${esc(dmy(issued))}) should be deducted from the Total Amount Due shown above.</div>
  </div>
  <div class="legal" style="margin-top:10px;font-weight:700;border-bottom:1px solid #333;padding-bottom:2px">How you can pay</div>
  <div class="backcols" style="font-size:11.5px;margin-top:4px">${payHow}${cfg.customerServiceUrl ? `<p>For all customer service locations and opening hours visit ${esc(cfg.customerServiceUrl)}.</p>` : ''}</div>
  ` : ''}

  ${tplFooter}
  ${printButton(T)}
</body></html>`;
  }

  // ---- BPAY / bank payment import --------------------------------------------
  /**
   * Apply a bank/BPAY settlement file to the rates ledger.
   *
   * ONE TRANSACTION PER PAYMENT, not one for the file.
   *
   * Every row here posts a payment and recalculates that assessment's balance,
   * which takes the assessment's row lock (see recalcBalance). Run under a single
   * transaction for the whole file, those locks are all held until the last row
   * is done: a counter officer receipting a payment on ANY assessment the file
   * has already touched blocks on it, waits out PG_STATEMENT_TIMEOUT, and gets a
   * 500 — with the ratepayer standing at the counter. A file of a few thousand
   * rows locks a large slice of the council's roll for as long as it runs.
   *
   * Committing per payment bounds the lock to the one assessment for the few
   * milliseconds it takes to post one row, so the counter never queues behind the
   * import. The trade is that a file which fails halfway is applied halfway
   * rather than not at all. That is the right way round: every payment applied is
   * a payment that really arrived in the council's bank account, `applied` says
   * exactly how many landed, and the rows that failed are named in `failures` for
   * the operator to re-submit — where an all-or-nothing file that cannot be
   * loaded at all leaves the whole day's receipts unposted.
   */
  /**
   * Post one payment (or the reversal of one) that arrived by a settlement
   * channel (BPAY, Australia Post, Payble; migration 0333), inside the
   * caller's transaction, and bring the balance up to date. Returns the
   * transaction, which the settlement item keeps.
   */
  async postSettlement(c: PoolClient, user: string | null, p: { assessmentId: string; amount: number; method: string; reference: string; date: string; reversal?: boolean }): Promise<string> {
    const cur = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
    const amt = Math.abs(Number(p.amount));
    const t = (await c.query(
      `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reference, reason, effective_date, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [p.assessmentId, cur?.id || null, p.reversal ? 'adjustment' : 'payment', p.reversal ? amt : -amt, p.method, p.reference,
       p.reversal ? `Reversed by ${p.method.toUpperCase()}` : null, p.date, user])).rows[0].id;
    await this.recalcBalance(c, p.assessmentId);
    return t;
  }

  async importPayments(council: string, user: string | null, rows: Array<{ reference: string; amount: number; date?: string }>) {
    if (!rows?.length) throw new BadRequestException('No payment rows provided');
    const cur = (await this.tenant.query<{ id: string }>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0];
    let applied = 0, unmatched = 0, failed = 0;
    const misses: string[] = [];
    const failures: Array<{ reference: string; message: string }> = [];
    for (const row of rows) {
      const ref = String(row.reference || '').trim();
      const amt = Number(row.amount);
      if (!ref || !amt) continue;
      try {
        const matched = await this.tenant.withUser(council, user, async (c) => {
          const a = (await c.query(`SELECT id FROM property.rate_assessment WHERE assessment_number=$1`, [ref])).rows[0];
          if (!a) return false;
          await c.query(
            `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reference, effective_date, created_by)
             VALUES ($1,$2,'payment',$3,'bpay',$4,COALESCE($5,current_date),$6)`,
            [a.id, cur?.id || null, -Math.abs(amt), ref, row.date || null, user]);
          await this.recalcBalance(c, a.id);
          return true;
        });
        if (matched) applied++;
        else { unmatched++; if (misses.length < 20) misses.push(ref); }
      } catch (e: unknown) {
        // A row that fails must not take the rest of the file with it — and it
        // must be named, or the council has money in the bank and no way to tell
        // which receipt never reached the ledger.
        failed++;
        if (failures.length < 20) failures.push({ reference: ref, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return { applied, unmatched, unmatchedRefs: misses, failed, failures };
  }

  // ---- Valuer General valuation import ---------------------------------------
  /**
   * Load a Valuer General land-value file onto the roll.
   *
   * ---- WHY THIS COUNTS ROWS IT DID NOT USE ----------------------------------
   *
   * It used to be `if (!ref || !val) continue;` and nothing else, so a row whose
   * value did not parse was silently dropped: not applied, not unmatched, not
   * mentioned. `Number('N/A')` is NaN and `Number('')` is 0, and both are falsy,
   * so "1,250,000" with a thousands separator, a blank cell, a footer line and a
   * heading row all left the same way — invisibly. An officer loading a 12,000
   * row VG file saw "updated 11,940, unmatched 0" and had no way to know that
   * sixty properties were still carrying last year's land value, which is sixty
   * assessments levied on the wrong number for a year.
   *
   * This is the identical defect the asset loader had, and it was found the same
   * way: by covering the route and asking whether the numbers reconcile. So they
   * are now made to reconcile, and that is the property worth having rather than
   * the individual counters — `applied + unmatched + skipped === rows.length`,
   * always, with the skipped ones named and the reason given per row. A zero
   * land value is a real VG outcome and is APPLIED; only a value that is not a
   * number at all is refused.
   *
   * `updated` is kept beside `applied` because the screen reads it; the two are
   * the same number and one of them is going away once the screen moves.
   */
  async importValuations(council: string, user: string | null, rows: Array<{ reference: string; landValue: number }>) {
    if (!rows?.length) throw new BadRequestException('No valuation rows provided');
    return this.tenant.withUser(council, user, async (c) => {
      let applied = 0, unmatched = 0; const misses: string[] = [];
      const skipped: Array<{ row: number; reference: string; reason: string }> = [];
      const note = (i: number, reference: string, reason: string) => {
        if (skipped.length < 20) skipped.push({ row: i + 1, reference, reason });
      };
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i] || ({} as any);
        const ref = String(row.reference ?? '').trim();
        // Written out rather than `Number(x)`, because Number('') is 0 and
        // Number(' ') is 0: a blank cell would otherwise arrive as a land value
        // of nothing and be applied as one.
        const raw = row.landValue;
        const val = typeof raw === 'number' ? raw
          : (String(raw ?? '').trim() === '' ? NaN : Number(String(raw).trim()));
        if (!ref) { note(i, '(blank)', 'the row names no assessment'); continue; }
        if (!Number.isFinite(val)) { note(i, ref, `land value ${JSON.stringify(raw ?? null)} is not a number`); continue; }
        if (val < 0) { note(i, ref, `land value ${val} is negative`); continue; }
        const r = await c.query(`UPDATE property.rate_assessment SET rateable_value=$2 WHERE assessment_number=$1`, [ref, val]);
        if (r.rowCount) applied++; else { unmatched++; if (misses.length < 20) misses.push(ref); }
      }
      const skippedCount = rows.length - applied - unmatched;
      return {
        rows: rows.length,
        applied, updated: applied,
        unmatched, unmatchedRefs: misses,
        skipped: skippedCount, skippedRows: skipped,
      };
    });
  }

  // ---- S603 certificate (rates & charges owing) ------------------------------
  async s603(council: string, assessmentId: string) {
    const a = (await this.tenant.query(council,
      `SELECT ra.assessment_number AS "assessmentNumber", ra.balance, ra.rateable_value AS "rateableValue",
              ra.property_id AS "propertyId",
              p.formatted_address AS "address", p.title_display AS "title", cust.full_name AS "ratepayer",
              cat.name AS "category"
         FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
         LEFT JOIN property.rating_category cat ON cat.id=ra.rating_category_id
        WHERE ra.id=$1`, [assessmentId]))[0];
    if (!a) throw new NotFoundException('Assessment not found');
    const charges = await this.tenant.query(council,
      `SELECT chg.name AS "charge", fy.code AS "year", ac.amount
         FROM property.assessment_charge ac JOIN property.rate_charge chg ON chg.id=ac.rate_charge_id
         JOIN property.financial_year fy ON fy.id=ac.financial_year_id
        WHERE ac.assessment_id=$1 AND fy.is_current ORDER BY chg.sort_order`, [assessmentId]);
    return { ...a, charges };
  }

  // ---- General Ledger --------------------------------------------------------
  listGlAccounts(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, account_type AS "accountType", normal_side AS "normalSide", is_control AS "isControl", is_active AS "isActive", sort_order AS "sortOrder"
         FROM property.gl_account ORDER BY sort_order, code`);
  }
  async saveGlAccount(council: string, user: string | null, dto: any) {
    const { id, code, name, accountType, normalSide, isControl, isActive, sortOrder } = dto;
    if (!code || !name) throw new BadRequestException('Account code and name are required');
    return this.tenant.withUser(council, user, async (c) => {
      if (id) {
        await c.query(`UPDATE property.gl_account SET code=$2, name=$3, account_type=$4, normal_side=$5, is_control=$6, is_active=$7, sort_order=$8 WHERE id=$1`,
          [id, code, name, accountType || 'asset', normalSide || 'debit', !!isControl, isActive !== false, sortOrder ?? 100]);
        return { id };
      }
      const ins = await c.query(`INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, is_active, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [code, name, accountType || 'asset', normalSide || 'debit', !!isControl, isActive !== false, sortOrder ?? 100]);
      return { id: ins.rows[0].id };
    });
  }
  deleteGlAccount(council: string, user: string | null, id: string) {
    return this.guardedDelete(council, user, 'gl_account', id, [['gl_entry', 'account_id', 'journal line']], 'account');
  }
  listPostingRules(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.event_code AS "eventCode", r.description, r.debit_account_id AS "debitAccountId", r.credit_account_id AS "creditAccountId",
              dr.code AS "debitCode", dr.name AS "debitName", cr.code AS "creditCode", cr.name AS "creditName"
         FROM property.gl_posting_rule r
         LEFT JOIN property.gl_account dr ON dr.id=r.debit_account_id
         LEFT JOIN property.gl_account cr ON cr.id=r.credit_account_id
        ORDER BY r.event_code`);
  }
  async savePostingRule(council: string, user: string | null, dto: any) {
    if (!dto.eventCode) throw new BadRequestException('Event code is required');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.gl_posting_rule (event_code, description, debit_account_id, credit_account_id)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (event_code) DO UPDATE SET description=EXCLUDED.description, debit_account_id=EXCLUDED.debit_account_id, credit_account_id=EXCLUDED.credit_account_id`,
        [dto.eventCode, dto.description || dto.eventCode, dto.debitAccountId || null, dto.creditAccountId || null]);
      return { ok: true };
    });
  }

  /** Post a rating year's activity to the general ledger as one balanced journal.
   *  Re-postable: the prior journal for that year is replaced. Amounts are the
   *  gross levy, rebates, and the ledger movements (payments, write-offs,
   *  interest, legal fees, refunds) recorded against that year. `preview` returns
   *  the lines without posting. */
  async postToGl(council: string, user: string | null, financialYearId: string, preview = false) {
    if (!financialYearId) throw new BadRequestException('Choose a financial year');
    return this.tenant.withUser(council, user, async (c) => {
      const fy = (await c.query(`SELECT code FROM property.financial_year WHERE id=$1`, [financialYearId])).rows[0];
      if (!fy) throw new NotFoundException('Financial year not found');
      const rules = (await c.query(`SELECT event_code, debit_account_id, credit_account_id FROM property.gl_posting_rule WHERE is_active`)).rows;
      const ruleFor = (e: string) => rules.find((r: any) => r.event_code === e);

      // Levy & rebate by FUND (each rate charge maps to a fund via its kind), so
      // water/sewer/DWM income is attributed to its fund rather than lumped in with
      // General. Everything else (stormwater, ordinary rates) is General.
      const fundExpr = `CASE lower(rc.charge_kind)
          WHEN 'water' THEN 'water'
          WHEN 'sewer' THEN 'sewer' WHEN 'sewerage' THEN 'sewer'
          WHEN 'waste' THEN 'dwm' WHEN 'domestic_waste' THEN 'dwm'
          ELSE 'general' END`;
      const byFund = (await c.query(
        `SELECT ${fundExpr} AS fund, COALESCE(sum(ac.amount),0) AS levy, COALESCE(sum(ac.rebate_amount),0) AS rebate
           FROM property.assessment_charge ac JOIN property.rate_charge rc ON rc.id=ac.rate_charge_id
          WHERE ac.financial_year_id=$1 GROUP BY 1`, [financialYearId])).rows;
      const levyByFund: Record<string, number> = {}; const rebateByFund: Record<string, number> = {};
      let totalLevy = 0;
      for (const r of byFund) { levyByFund[r.fund] = round2(Number(r.levy)); rebateByFund[r.fund] = round2(Number(r.rebate)); totalLevy = round2(totalLevy + Number(r.levy)); }

      // Ledger events (assessment level; not charge-specific) — totals for the year.
      const led = (await c.query(
        `SELECT COALESCE(sum(abs(amount)) FILTER (WHERE txn_type='payment'),0) AS payment,
                COALESCE(sum(abs(amount)) FILTER (WHERE txn_type='writeoff'),0) AS writeoff,
                COALESCE(sum(amount) FILTER (WHERE txn_type='interest'),0) AS interest,
                COALESCE(sum(amount) FILTER (WHERE txn_type='legal_fee'),0) AS legal,
                COALESCE(sum(amount) FILTER (WHERE txn_type='refund' AND COALESCE(method,'')<>'ap'),0) AS refund,
                COALESCE(sum(amount) FILTER (WHERE txn_type='adjustment'),0) AS adjustment
           FROM property.assessment_transaction WHERE financial_year_id=$1`, [financialYearId])).rows[0];
      const totals: Record<string, number> = {
        payment: round2(Number(led.payment)), writeoff: round2(Number(led.writeoff)),
        interest: round2(Number(led.interest)), legal: round2(Number(led.legal)), refund: round2(Number(led.refund)),
      };
      const adj = round2(Number(led.adjustment || 0));
      const landByAccount = (await c.query(
        `SELECT lt.income_account_id, string_agg(DISTINCT lt.code, ',') AS code, sum(t.amount) AS amount
           FROM property.assessment_transaction t LEFT JOIN property.land_charge_type lt ON lt.id=t.land_charge_type_id
          WHERE t.financial_year_id=$1 AND t.txn_type='land_charge' GROUP BY lt.income_account_id`, [financialYearId])).rows;
      totals.land = round2(landByAccount.reduce((x: number, l: any) => x + Number(l.amount), 0));

      // The funds in play — always include General so any rounding remainder (and
      // 100% of the assessment-level events when there is no levy) lands there.
      const fundsList = Object.keys(levyByFund);
      if (!fundsList.includes('general')) fundsList.push('general');
      const propOf = (f: string) => (totalLevy > 0 ? Number(levyByFund[f] || 0) / totalLevy : (f === 'general' ? 1 : 0));
      // Split an assessment-level total across funds in proportion to each fund's
      // share of the levy; General absorbs the rounding remainder so the per-event
      // sum across funds is exact (the GL debtors control still reconciles to the cent).
      const alloc = (total: number): Record<string, number> => {
        const m: Record<string, number> = {}; let assigned = 0;
        for (const f of fundsList) { if (f === 'general') continue; const a = round2(total * propOf(f)); m[f] = a; assigned = round2(assigned + a); }
        m['general'] = round2(total - assigned);
        return m;
      };
      const paymentA = alloc(totals.payment), writeoffA = alloc(totals.writeoff), interestA = alloc(totals.interest),
        legalA = alloc(totals.legal), refundA = alloc(totals.refund), adjA = alloc(adj);

      const accs = (await c.query(`SELECT id, code, name FROM property.gl_account`)).rows;
      const nameOf = (id: string) => { const a = accs.find((x: any) => x.id === id); return a ? `${a.code} ${a.name}` : id; };

      // Build the per-fund journals.
      type Entry = { accountId: string; debit: number; credit: number; narration: string };
      const fundJournals: Array<{ fund: string; entries: Entry[] }> = [];
      const pushPair = (entries: Entry[], event: string, amount: number, fund: string) => {
        if (amount <= 0) return; const rule = ruleFor(event); if (!rule?.debit_account_id || !rule?.credit_account_id) return;
        entries.push({ accountId: rule.debit_account_id, debit: amount, credit: 0, narration: `${event} — ${fy.code} (${fund})` });
        entries.push({ accountId: rule.credit_account_id, debit: 0, credit: amount, narration: `${event} — ${fy.code} (${fund})` });
      };
      for (const fund of fundsList) {
        const entries: Entry[] = [];
        pushPair(entries, 'levy', round2(levyByFund[fund] || 0), fund);
        pushPair(entries, 'rebate', round2(rebateByFund[fund] || 0), fund);
        pushPair(entries, 'payment', paymentA[fund] || 0, fund);
        pushPair(entries, 'writeoff', writeoffA[fund] || 0, fund);
        pushPair(entries, 'interest', interestA[fund] || 0, fund);
        pushPair(entries, 'legal', legalA[fund] || 0, fund);
        pushPair(entries, 'refund', refundA[fund] || 0, fund);
        /* One-off land charges (WP01.13), in the General fund: debit what the
           levy debits, credit each type's own income account. */
        if (fund === 'general') for (const l of landByAccount) {
          const lr = ruleFor('levy'); const amt = round2(Number(l.amount)); const cr = l.income_account_id || lr?.credit_account_id;
          if (!lr?.debit_account_id || !cr || amt === 0) continue;
          const nar = `land charge ${l.code}, ${fy.code}`;
          if (amt > 0) { entries.push({ accountId: lr.debit_account_id, debit: amt, credit: 0, narration: nar }); entries.push({ accountId: cr, debit: 0, credit: amt, narration: nar }); }
          else { entries.push({ accountId: cr, debit: -amt, credit: 0, narration: nar }); entries.push({ accountId: lr.debit_account_id, debit: 0, credit: -amt, narration: nar }); }
        }
        // adjustment is SIGNED (a negative one swaps the debtors side)
        const adjRule = ruleFor('adjustment');
        const adjF = adjA[fund] || 0;
        if (adjF !== 0 && adjRule?.debit_account_id && adjRule?.credit_account_id) {
          const mag = Math.abs(adjF);
          const drAcc = adjF > 0 ? adjRule.debit_account_id : adjRule.credit_account_id;
          const crAcc = adjF > 0 ? adjRule.credit_account_id : adjRule.debit_account_id;
          entries.push({ accountId: drAcc, debit: mag, credit: 0, narration: `adjustment — ${fy.code} (${fund})` });
          entries.push({ accountId: crAcc, debit: 0, credit: mag, narration: `adjustment — ${fy.code} (${fund})` });
        }
        if (entries.length) fundJournals.push({ fund, entries });
      }

      const allEntries = fundJournals.flatMap((j) => j.entries);
      const totalDebit = round2(allEntries.reduce((s, e) => s + e.debit, 0));
      const totalCredit = round2(allEntries.reduce((s, e) => s + e.credit, 0));
      const amounts: Record<string, number> = { levy: totalLevy, rebate: round2(Object.values(rebateByFund).reduce((s, v) => s + v, 0)), ...totals, adjustment: adj };
      const displayLines = allEntries.map((e) => ({ account: nameOf(e.accountId), debit: e.debit, credit: e.credit, narration: e.narration }));

      if (preview) return { preview: true, yearCode: fy.code, amounts, byFund: fundJournals.map((j) => ({ fund: j.fund, debit: round2(j.entries.reduce((s, e) => s + e.debit, 0)) })), lines: displayLines, totalDebit, totalCredit };

      if (totalDebit !== totalCredit) throw new BadRequestException(`The rates journal does not balance — debits ${totalDebit.toFixed(2)} ≠ credits ${totalCredit.toFixed(2)}.`);
      await c.query(`DELETE FROM property.gl_journal WHERE financial_year_id=$1 AND source='rates'`, [financialYearId]);
      if (!allEntries.length) return { yearCode: fy.code, journalNumber: null, lines: [], totalDebit: 0, totalCredit: 0, note: 'No activity to post for this year.' };
      let firstNum: string | null = null;
      for (const jf of fundJournals) {
        const num = (await c.query(`SELECT meta.next_sequence_value('GL_JOURNAL_NUMBER') AS v`)).rows[0].v;
        if (!firstNum) firstNum = num;
        const jDr = round2(jf.entries.reduce((s, e) => s + e.debit, 0));
        const jCr = round2(jf.entries.reduce((s, e) => s + e.credit, 0));
        const jr = await c.query(
          `INSERT INTO property.gl_journal (journal_number, financial_year_id, period_code, source, narration, total_debit, total_credit, posted_by, fund)
           VALUES ($1,$2,$3,'rates',$4,$5,$6,$7,$8) RETURNING id`,
          [num, financialYearId, fy.code, `Rates activity ${fy.code} — ${jf.fund} fund`, jDr, jCr, user, jf.fund]);
        for (const e of jf.entries) {
          await c.query(`INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration) VALUES ($1,$2,$3,$4,$5)`,
            [jr.rows[0].id, e.accountId, e.debit, e.credit, e.narration]);
        }
      }
      return { yearCode: fy.code, journalNumber: firstNum, funds: fundJournals.map((j) => j.fund), lines: displayLines, totalDebit, totalCredit };
    });
  }

  /** Trial balance across all posted rates journals. */
  async trialBalance(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT a.code, a.name, a.account_type AS "accountType", a.normal_side AS "normalSide", a.is_control AS "isControl",
              COALESCE(sum(e.debit),0) AS "debit", COALESCE(sum(e.credit),0) AS "credit"
         FROM property.gl_account a
         LEFT JOIN property.gl_entry e ON e.account_id=a.id
        GROUP BY a.id, a.code, a.name, a.account_type, a.normal_side, a.is_control, a.sort_order
        ORDER BY a.sort_order, a.code`);
    let td = 0, tc = 0;
    const accounts = (rows as any[]).map((r) => {
      const debit = round2(Number(r.debit)), credit = round2(Number(r.credit));
      const balance = round2(r.normalSide === 'debit' ? debit - credit : credit - debit);
      td += debit; tc += credit;
      return { code: r.code, name: r.name, accountType: r.accountType, normalSide: r.normalSide, isControl: r.isControl, debit, credit, balance };
    });
    return { accounts, totalDebit: round2(td), totalCredit: round2(tc), balanced: round2(td) === round2(tc) };
  }

  /** Reconcile the rates debtors control account to the sum of assessment
   *  balances — they should agree once every year has been posted. */
  async glReconciliation(council: string) {
    const ctrl = (await this.tenant.query<any>(council,
      `SELECT a.code, a.name, COALESCE(sum(e.debit),0) - COALESCE(sum(e.credit),0) AS "balance"
         FROM property.gl_account a LEFT JOIN property.gl_entry e ON e.account_id=a.id
        WHERE a.is_control GROUP BY a.id, a.code, a.name ORDER BY a.sort_order LIMIT 1`))[0];
    /* Credit balances moved to the prepaid liability (WP01.29) are still the
       ratepayers' money on their assessments, so the liability is counted with
       the control: debtors gross less the credits held in advance. */
    const prepaidAcct = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit),0) - COALESCE(sum(e.credit),0) AS b FROM property.gl_posting_rule r JOIN property.gl_entry e ON e.account_id=r.credit_account_id WHERE r.event_code='prepaid'`))[0];
    const prepaidHeld = round2(Number(prepaidAcct?.b || 0));
    const debtors = round2(Number(ctrl?.balance || 0) + prepaidHeld);
    const asmt = round2(Number((await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(balance),0) AS b FROM property.rate_assessment WHERE status='active'`))[0]?.b || 0));
    const postedYears = await this.tenant.query<any>(council,
      `SELECT period_code AS "yearCode", journal_number AS "journalNumber", total_debit AS "totalDebit", posted_at AS "postedAt"
         FROM property.gl_journal WHERE source='rates' ORDER BY period_code`);
    return { controlAccount: ctrl ? `${ctrl.code} ${ctrl.name}` : 'Rates Debtors', glDebtors: debtors, prepaidHeld: -prepaidHeld, assessmentBalances: asmt, difference: round2(debtors - asmt), reconciled: round2(debtors - asmt) === 0, postedYears };
  }

  // ---- Receipting (counter payments) ----------------------------------------
  /* The receipt register's predicate, built once and used by both the list and
     the count below it, so the number the screen prints can never mean something
     different from the rows underneath it. Getting that wrong is worse than
     having no count at all: two numbers that disagree teach an officer to
     distrust both. */
  private receiptsWhere(opts: { assessmentId?: string; from?: string; to?: string }) {
    const where: string[] = []; const params: any[] = [];
    if (opts.assessmentId) { params.push(opts.assessmentId); where.push(`r.assessment_id=$${params.length}`); }
    if (opts.from) { params.push(opts.from); where.push(`r.receipt_date>=$${params.length}`); }
    if (opts.to) { params.push(opts.to); where.push(`r.receipt_date<=$${params.length}`); }
    return { where, params };
  }

  /**
   * How many receipts the date range really covers, against the 500 shown.
   *
   * A council of 40,000 assessments banks tens of thousands of receipts a year,
   * so the unfiltered register was showing roughly the last fortnight and
   * presenting it as the receipt book. An officer looking for a receipt number a
   * ratepayer had quoted typed it into the column filter and was told it did not
   * exist, which on a payment is the most expensive wrong answer this product
   * can give: the next step after "we have no record of that payment" is a
   * complaint, not a second look.
   *
   * A bare count over the same predicate, on its own endpoint so the hot list
   * read is untouched. Where a date range is set the count rides the same
   * receipt_date index the list does.
   */
  async receiptsCount(council: string, opts: { assessmentId?: string; from?: string; to?: string } = {}): Promise<RegisterCount> {
    const { where, params } = this.receiptsWhere(opts);
    const [row] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.rate_receipt r
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`, params);
    return { total: Number(row?.n || 0), cap: RECEIPTS_CAP };
  }

  listReceipts(council: string, opts: { assessmentId?: string; from?: string; to?: string } = {}) {
    const { where, params } = this.receiptsWhere(opts);
    return this.tenant.query(council,
      `SELECT r.id, r.receipt_number AS "receiptNumber", r.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber",
              p.formatted_address AS "address", cust.full_name AS "ratepayer", r.amount, r.tender_type AS "tenderType",
              r.reference, r.receipt_date AS "receiptDate", r.balance_after AS "balanceAfter", r.status, r.notes,
              -- How the money arrived and who actually paid it. A payment made in
              -- the resident app has no ratepayer of record on many assessments, so
              -- the row named nobody at all — and "who paid this?" is the first
              -- question asked about any receipt somebody rings up about.
              r.channel, payer.full_name AS "paidBy"
         FROM property.rate_receipt r
         JOIN property.rate_assessment ra ON ra.id=r.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
         LEFT JOIN property.customer payer ON payer.id=r.paid_by_customer_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY r.receipt_date DESC, r.receipt_number DESC LIMIT ${RECEIPTS_CAP}`, params);
  }
  /** Take a receipt: post a payment to the ledger, recalc the balance, and record
   *  a numbered receipt linked to that transaction. */
  async createReceipt(council: string, user: string | null, dto: any) {
    if (!dto.assessmentId) throw new BadRequestException('Choose an assessment');
    const amount = round2(Number(dto.amount));
    if (!amount || amount <= 0) throw new BadRequestException('Enter a receipt amount greater than zero');
    const tender = ['cash', 'cheque', 'eftpos', 'card', 'bpay', 'direct_debit', 'money_order', 'eft', 'other'].includes(dto.tenderType) ? dto.tenderType : 'cash';
    const res: any = await this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const txn = await c.query(
        `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reference, reason, effective_date, created_by)
         VALUES ($1,$2,'payment',$3,$4,$5,$6,COALESCE($7::date,current_date),$8) RETURNING id`,
        [dto.assessmentId, cur?.id || null, -Math.abs(amount), tender, dto.reference || null, 'Receipt', dto.receiptDate || null, user]);
      await this.recalcBalance(c, dto.assessmentId);
      const bal = round2(Number((await c.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [dto.assessmentId])).rows[0].balance));
      const num = (await c.query(`SELECT meta.next_sequence_value('RATE_RECEIPT_NUMBER') AS v`)).rows[0].v;
      // channel / payer / card metadata describe HOW the money arrived. They are
      // optional and default to a counter receipt keyed by an officer, so every
      // existing caller is unaffected. The surcharge is recorded beside the
      // receipt, never inside `amount`: it is charged to the cardholder but is
      // not rates income, and folding it in would credit the ratepayer with money
      // the council never received against their rates.
      const channel = ['counter', 'portal', 'mail', 'bpay', 'direct_debit', 'other'].includes(dto.channel) ? dto.channel : 'counter';
      const last4 = /^[0-9]{4}$/.test(String(dto.cardLast4 || '')) ? String(dto.cardLast4) : null;
      const surcharge = round2(Math.max(0, Number(dto.surchargeAmount || 0)));
      const ins = await c.query(
        `INSERT INTO property.rate_receipt (receipt_number, assessment_id, amount, tender_type, reference, receipt_date, transaction_id, balance_after, notes, created_by,
                                            channel, paid_by_customer_id, card_type, card_last4, gateway_code, gateway_reference, surcharge_amount)
         VALUES ($1,$2,$3,$4,$5,COALESCE($6::date,current_date),$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
        [num, dto.assessmentId, amount, tender, dto.reference || null, dto.receiptDate || null, txn.rows[0].id, bal, dto.notes || null, user,
         channel, dto.paidByCustomerId || null, dto.cardType || null, last4, dto.gatewayCode || null, dto.gatewayReference || null, surcharge]);
      // The assessment's own details, read here where the row is already to hand, so
      // the caller can raise the receipt notification once this has committed.
      const a = (await c.query(
        `SELECT ratepayer_customer_id AS "ratepayerCustomerId", assessment_number AS "assessmentNumber"
           FROM property.rate_assessment WHERE id=$1`, [dto.assessmentId])).rows[0] || {};
      return { id: ins.rows[0].id, receiptNumber: num, balanceAfter: bal, amount, surcharge, channel, _assessment: a };
    });

    // Outside the transaction, for the reason given on notifyRatepayer.
    //
    // Who is told is the person the money came from where that is recorded, and the
    // ratepayer otherwise. The balance is only ever included for the ratepayer
    // themselves: a solicitor or family member who settles somebody's rates is
    // entitled to a receipt for what THEY paid, but what is left owing on the
    // account is the ratepayer's business and no-one else's.
    const ratepayerId: string | null = res._assessment?.ratepayerCustomerId || null;
    const payerId: string | null = dto.paidByCustomerId || null;
    const recipientId = payerId || ratepayerId;
    if (recipientId) {
      const asmt = res._assessment?.assessmentNumber ? ` on assessment ${res._assessment.assessmentNumber}` : '';
      const isRatepayer = !payerId || payerId === ratepayerId;
      await this.notifyRatepayer(council, {
        customerId: recipientId,
        title: `Rates payment received — ${this.money(res.amount)}`,
        body: `Thank you. A payment of ${this.money(res.amount)}${asmt} has been receipted (receipt ${res.receiptNumber}).`
          + (isRatepayer
            ? (Number(res.balanceAfter) > 0.005
              ? ` The balance now owing is ${this.money(res.balanceAfter)}.`
              : ' Your rates account is now paid in full.')
            : ''),
        linkScreen: 'RatesHistory',
        sourceRecordId: res.id,
        event: 'rates.payment_receipted',
        merge: {
          receiptNumber: res.receiptNumber || '',
          assessmentNumber: res._assessment?.assessmentNumber || '',
          amount: this.money(res.amount),
          /* Only where the recipient is the RATEPAYER. Somebody paying a bill
             on a neighbour's behalf is entitled to a receipt for what they
             paid; what is left owing on the account is not their business, and
             a merge field a council template could print would hand it to them
             regardless of the sentence above. */
          balanceAfter: isRatepayer ? this.money(res.balanceAfter) : '',
        },
      });
    }
    // `_assessment` is scaffolding for the notification, not part of the receipt any
    // caller asked for, so it is stripped before the result is handed back.
    const { _assessment, ...receipt } = res;
    return receipt;
  }
  /**
   * Take a rates payment by CARD, through the payment gateway.
   *
   * Used by the counter and by the resident app; the only difference between the
   * two is the `channel` and who is recorded as the payer. The flow is
   * deliberately narrow:
   *
   *   1. read what is owed and decide what may be paid — never more than that,
   *      because a rates assessment is not a place to park a credit by accident;
   *   2. authorise the card. The PAN and CVN reach the bank in memory only, and
   *      a decline is surfaced with NOTHING posted;
   *   3. on approval, post a receipt through the ordinary rates path, so the
   *      ledger, the balance and the GL posting run all behave exactly as they
   *      do for a receipt keyed at the counter.
   *
   * The surcharge is charged to the cardholder and recorded beside the receipt.
   * It is deliberately not added to the amount that clears the assessment: it is
   * the card company's fee, not rates income, and crediting it against the rates
   * would hand the ratepayer money the council never received.
   */
  async takeCardPayment(council: string, user: string | null, dto: any) {
    if (!dto?.assessmentId) throw new BadRequestException('Choose an assessment');
    const asmt = (await this.tenant.query<any>(council,
      `SELECT ra.id, ra.assessment_number AS "assessmentNumber", ra.balance, p.formatted_address AS address
         FROM property.rate_assessment ra LEFT JOIN property.property p ON p.id=ra.property_id
        WHERE ra.id=$1`, [dto.assessmentId]))[0];
    if (!asmt) throw new NotFoundException('Assessment not found');

    const owing = round2(Number(asmt.balance || 0));
    if (owing <= 0) throw new BadRequestException('There is nothing outstanding on this account.');
    const asked = dto.amount != null && dto.amount !== '' ? round2(Number(dto.amount)) : owing;
    if (!(asked > 0)) throw new BadRequestException('Enter an amount greater than zero.');
    // Paying more than is owed is refused rather than silently clamped: somebody
    // who typed an extra digit should be told, not left to find a credit later.
    if (asked > owing + 0.005) throw new BadRequestException(`That is more than the $${owing.toFixed(2)} outstanding on this account.`);
    const amount = Math.min(asked, owing);

    const settings: any = await this.getPaymentMethods(council).catch(() => ({} as any));
    if (settings?.methods && settings.methods.card === false) {
      throw new BadRequestException('Card payments are not available for rates at this council.');
    }
    const pct = Number(settings?.cardSurchargePct || 0);
    const surcharge = pct > 0 ? round2(amount * pct / 100) : 0;

    const auth = await this.gateway.authoriseCard(council, {
      gatewayCode: dto.gateway || dto.gatewayCode || undefined,
      amount: round2(amount + surcharge),
      cardNumber: dto.cardNumber, ...hostedFrom(dto), cvn: dto.cvn || dto.cardCvn,
      expiryMonth: dto.expiryMonth, expiryYear: dto.expiryYear,
      cardHolder: dto.cardHolder || null,
      crn: asmt.assessmentNumber, reference: asmt.assessmentNumber,
    });
    if (!auth.approved) throw new BadRequestException(auth.responseText || 'The card was declined.');

    const receipt: any = await this.createReceipt(council, user, {
      assessmentId: dto.assessmentId,
      amount,
      tenderType: 'card',
      reference: auth.bankReceipt || auth.authCode || null,
      notes: dto.notes || null,
      channel: dto.channel || 'counter',
      paidByCustomerId: dto.paidByCustomerId || null,
      cardType: auth.cardType, cardLast4: auth.cardLast4,
      gatewayCode: auth.gatewayCode, gatewayReference: auth.bankTransNo || auth.bankReceipt || null,
      surchargeAmount: surcharge,
    });
    return {
      ...receipt,
      assessmentNumber: asmt.assessmentNumber, address: asmt.address || null,
      cardType: auth.cardType, cardLast4: auth.cardLast4,
      authCode: auth.authCode || null, gateway: auth.gatewayCode,
      charged: round2(amount + surcharge),
    };
  }

  /**
   * One page of the receipts issued against a set of assessments, newest first:
   * the payment history behind the resident app's "Your payments" list, which is
   * its only caller. See the RECEIPTS_PAGE note at the top of this file for why
   * it pages at all, and why the paging happens before the join and not after.
   *
   * THE SCOPE IS THE ID LIST AND NOTHING ELSE. Every caller decides for itself
   * which assessments the reader may see and passes those ids in; this method
   * has no idea who is asking and must never grow one. `portal.myRateReceipts`
   * passes the ids from `myAssessments`, which is where current, ratepaying
   * ownership is actually decided. `countReceiptsForAssessments` below is
   * deliberately the same one-line predicate over the same array, because a
   * count that is scoped even slightly more loosely than the list it counts is a
   * way of telling somebody that a record exists which they may not read.
   *
   * `offset` past the end returns an empty page rather than an error: the app
   * asks for the next page from what it already holds, and two tabs open on the
   * same account can legitimately race a reversal.
   */
  listReceiptsForAssessments(
    council: string,
    assessmentIds: string[],
    opts: { limit?: number; offset?: number } = {},
  ) {
    if (!assessmentIds.length) return Promise.resolve([] as any[]);
    /* Clamped rather than trusted. `limit` and `offset` arrive off a query
       string, so NaN, a negative, a fraction and 10,000 all have to land
       somewhere sensible: NaN and anything below one become the default page,
       and nothing above the ceiling is honoured. */
    const asked = Number(opts.limit);
    const limit = Number.isFinite(asked) && asked >= 1
      ? Math.min(Math.floor(asked), RECEIPTS_MAX_PAGE)
      : RECEIPTS_PAGE;
    const off = Number(opts.offset);
    const offset = Number.isFinite(off) && off > 0 ? Math.floor(off) : 0;
    return this.tenant.query<any>(council,
      `SELECT r.id, r.receipt_number AS "receiptNumber", r.assessment_id AS "assessmentId",
              ra.assessment_number AS "assessmentNumber", p.formatted_address AS address,
              r.amount, r.surcharge AS surcharge, r.tender_type AS "tenderType",
              r.card_type AS "cardType", r.card_last4 AS "cardLast4", r.channel,
              r.reference, r.receipt_date AS "receiptDate", r.balance_after AS "balanceAfter", r.status
         FROM (SELECT rr.id, rr.receipt_number, rr.assessment_id, rr.amount,
                      rr.surcharge_amount AS surcharge, rr.tender_type, rr.card_type,
                      rr.card_last4, rr.channel, rr.reference, rr.receipt_date,
                      rr.balance_after, rr.status, rr.created_at
                 FROM property.rate_receipt rr
                WHERE rr.assessment_id = ANY($1::uuid[])
                ORDER BY rr.receipt_date DESC, rr.created_at DESC
                LIMIT $2 OFFSET $3) r
         JOIN property.rate_assessment ra ON ra.id=r.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
        ORDER BY r.receipt_date DESC, r.created_at DESC`,
      [assessmentIds, limit, offset]);
  }

  /**
   * How many receipts there really are against a set of assessments.
   *
   * Its own call, issued once when the screen opens rather than folded into the
   * page read, for the reason common/register-cap.ts gives: the list read is the
   * hot path and a deployment the owner expects to be busy cannot be made to pay
   * for a count on every page turn. Measured on the same 800,800-receipt
   * database for the same eight-assessment ratepayer: 0.17 ms and 62 buffers,
   * against 1.2 ms and 243 for the page beside it. A bare count over the
   * receipt table alone - no join to the assessment, no join to the property,
   * because nothing about those is being counted.
   *
   * `page` rides back with it so the app does not keep a second copy of this
   * file's page size. A duplicated number like that drifts, and the moment it
   * does the app's "showing 25 of 61" stops matching the rows underneath it.
   */
  async countReceiptsForAssessments(
    council: string,
    assessmentIds: string[],
  ): Promise<{ total: number; page: number }> {
    if (!assessmentIds.length) return { total: 0, page: RECEIPTS_PAGE };
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.rate_receipt r
        WHERE r.assessment_id = ANY($1::uuid[])`, [assessmentIds]);
    return { total: Number(r?.n || 0), page: RECEIPTS_PAGE };
  }

  /**
   * One receipt out of a set of assessments, or null.
   *
   * Exists because the resident app's "open this receipt" route used to find its
   * receipt by scanning the LIST — so a receipt outside the first two hundred
   * could not be opened at all, and once the list started paging it would have
   * been a receipt outside the first PAGE. Looking it up by id, with the same
   * `assessment_id = ANY(...)` scope the list uses, makes reachability a
   * property of the ratepayer's ownership rather than of how far they happened
   * to have scrolled.
   *
   * The id alone is deliberately not enough: it is ANDed with the caller's
   * assessment list, so a guessed or borrowed receipt id belonging to somebody
   * else returns nothing rather than returning a receipt.
   */
  async receiptForAssessments(council: string, assessmentIds: string[], id: string) {
    if (!assessmentIds.length || !id) return null;
    const [r] = await this.tenant.query<any>(council,
      `SELECT r.id, r.receipt_number AS "receiptNumber", r.assessment_id AS "assessmentId",
              ra.assessment_number AS "assessmentNumber", p.formatted_address AS address,
              r.amount, r.surcharge_amount AS surcharge, r.tender_type AS "tenderType",
              r.card_type AS "cardType", r.card_last4 AS "cardLast4", r.channel,
              r.reference, r.receipt_date AS "receiptDate", r.balance_after AS "balanceAfter", r.status
         FROM property.rate_receipt r
         JOIN property.rate_assessment ra ON ra.id=r.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
        WHERE r.id=$2 AND r.assessment_id = ANY($1::uuid[])`, [assessmentIds, id]);
    return r || null;
  }

  /** Reverse a receipt (e.g. dishonoured cheque): post a reversing debit and mark
   *  the receipt reversed. */
  async reverseReceipt(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT * FROM property.rate_receipt WHERE id=$1`, [id])).rows[0];
      if (!r) throw new NotFoundException('Receipt not found');
      if (r.status === 'reversed') throw new BadRequestException('Receipt is already reversed');
      const cur = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      await c.query(
        `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reason, effective_date, created_by)
         VALUES ($1,$2,'adjustment',$3,$4,$5,current_date,$6)`,
        [r.assessment_id, cur?.id || null, Math.abs(Number(r.amount)), r.tender_type, `Reversal of receipt ${r.receipt_number}`, user]);
      await this.recalcBalance(c, r.assessment_id);
      await c.query(`UPDATE property.rate_receipt SET status='reversed' WHERE id=$1`, [id]);
      return { id, status: 'reversed' };
    });
  }
  async receiptPrintHtml(council: string, id: string): Promise<string> {
    const r = (await this.tenant.query<any>(council,
      `SELECT r.receipt_number AS "receiptNumber", r.amount, r.tender_type AS "tenderType", r.reference, r.receipt_date AS "receiptDate",
              r.balance_after AS "balanceAfter", r.status, r.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber",
              p.formatted_address AS "address", cust.full_name AS "ratepayer"
         FROM property.rate_receipt r
         JOIN property.rate_assessment ra ON ra.id=r.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id WHERE r.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('Receipt not found');
    const T = printTheme(await this.brand.tokens(council));
    const councilName = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'Council';
    const esc = (v: any) => String(v ?? '').replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[m]);
    const money = (v: any) => `$${Number(v || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const tenderLabel = ({ cash: 'Cash', cheque: 'Cheque', eftpos: 'EFTPOS', card: 'Credit / debit card', bpay: 'BPAY', direct_debit: 'Direct debit', money_order: 'Money order', eft: 'EFT / bank transfer', other: 'Other' } as any)[r.tenderType] || r.tenderType;
    const date = r.receiptDate ? new Date(r.receiptDate).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
    return `<!doctype html><html><head><meta charset="utf-8"><title>Receipt ${esc(r.receiptNumber)}</title>
<style>
  body{font-family:"Segoe UI",system-ui,Arial,sans-serif;color:#222;max-width:600px;margin:24px auto;padding:0 24px;line-height:1.5}
  .head{border-bottom:3px solid ${T.brand};padding-bottom:12px;margin-bottom:16px}
  .council{font-size:22px;font-weight:700;color:${T.brand}}
  h1{font-size:16px;margin:6px 0}
  .reversed{display:inline-block;background:#fbe9e7;color:#a03;border-radius:6px;padding:2px 10px;font-size:12px;font-weight:700;margin-left:8px}
  table.t{border-collapse:collapse;width:100%;margin:8px 0;font-size:14px}
  table.t td{padding:7px 4px;border-bottom:1px solid ${T.edge}}
  table.t td.r{text-align:right;font-weight:600}
  .amt{background:${T.wash};border:1px solid ${T.edge};border-radius:8px;padding:12px 14px;margin:14px 0;display:flex;justify-content:space-between;align-items:center;font-size:18px;font-weight:700;color:${T.brand}}
  .foot{margin-top:24px;font-size:11.5px;color:#777;border-top:1px solid #eee;padding-top:10px}
  @media print{body{margin:0}.noprint{display:none}}
</style></head><body>
  <div class="head"><div class="council">${esc(councilName)}</div><h1>Official Receipt${r.status === 'reversed' ? '<span class="reversed">REVERSED</span>' : ''}</h1></div>
  <table class="t"><tbody>
    <tr><td>Receipt number</td><td class="r">${esc(r.receiptNumber)}</td></tr>
    <tr><td>Date</td><td class="r">${esc(date)}</td></tr>
    <tr><td>Assessment</td><td class="r">${esc(r.assessmentNumber)}</td></tr>
    <tr><td>Property</td><td class="r">${esc(r.address || '—')}</td></tr>
    <tr><td>Received from</td><td class="r">${esc(r.ratepayer || 'Ratepayer')}</td></tr>
    <tr><td>Tender</td><td class="r">${esc(tenderLabel)}${r.reference ? ' · ' + esc(r.reference) : ''}</td></tr>
  </tbody></table>
  <div class="amt"><span>Amount received</span><span>${money(r.amount)}</span></div>
  <table class="t"><tbody><tr><td>Balance after payment</td><td class="r">${money(r.balanceAfter)}</td></tr></tbody></table>
  <div class="foot">Issued by ${esc(councilName)}. Cheques are accepted subject to clearance. Please retain this receipt.</div>
  ${printButton(T)}
</body></html>`;
  }

  // ---- Direct debit run + ABA bank file -------------------------------------
  /** Preview or process direct debits due on/before a date. Processing records a
   *  payment against each due arrangement (advancing its schedule) and stores a
   *  run so the ABA file can be regenerated. */
  /* ========================================================================
   * WHY THIS IS NOT ONE TRANSACTION, AND WHY IT USED TO BE.
   *
   * This opened `withUser` and then called `recordArrangementPayment` in a loop.
   * Every `withUser` takes its OWN connection, so each of those calls committed
   * independently while the outer transaction sat there holding nothing - and
   * `PG_IDLE_TX_MS` terminates a session idle in a transaction after thirty
   * seconds. On a council with a few hundred arrangements the loop outlives that,
   * the outer COMMIT fails, and the `direct_debit_run` row is never written.
   *
   * The result is the worst state this module can reach: hundreds of ratepayer
   * accounts credited with a direct-debit payment and their schedules advanced,
   * no run on the register, and no items snapshot to generate the ABA file from -
   * so money has been credited to rates accounts that was never presented to the
   * bank, and the operator, looking at a 500 and an empty register, runs it again.
   * The second run cannot re-debit the same arrangements, because their due dates
   * have moved, but nothing about that is visible from the screen.
   *
   * It also deadlocks against itself: each iteration needs a connection from the
   * same pool the outer transaction is holding one of.
   *
   * So the structure is now the one `runInterest` in this same file already uses:
   * read outside a transaction, one short transaction per arrangement, and the
   * RUN ROW WRITTEN BEFORE ANY MONEY MOVES. That last part is the point. A run
   * that half completes now leaves a register entry saying what it intended to
   * do, with the items on it, which is what an operator and an auditor need. The
   * count is corrected afterwards to what actually happened.
   * ====================================================================== */
  async directDebitRun(council: string, user: string | null, opts: { asAt?: string; preview?: boolean } = {}) {
    const asAt = opts.asAt
      || (await this.tenant.query<any>(council, `SELECT current_date::text AS d`))[0].d;
    const due = await this.tenant.query<any>(council,
      `SELECT pa.id, pa.amount, pa.bank_account_name AS "bankAccountName", pa.bank_bsb AS "bankBsb", pa.bank_account_masked AS "bankAccountMasked",
              pa.reference, ra.assessment_number AS "assessmentNumber", ra.balance, pa.payment_plan AS "paymentPlan",
              ${NOT_YET_DUE_SQL} AS "notYetDue"
         FROM property.payment_arrangement pa JOIN property.rate_assessment ra ON ra.id=pa.assessment_id
        WHERE pa.kind='direct_debit' AND pa.status IN ('active','defaulted') AND pa.next_due_date <= $1::date
        ORDER BY ra.assessment_number`, [asAt]);
    const items = due.map((d: any) => ({ ...d, debit: ddDebit(d) })).filter((d: any) => d.debit > 0);
    const total = round2(items.reduce((s: number, d: any) => s + d.debit, 0));
    if (opts.preview) return { asAt, preview: true, count: items.length, total, items };

    // 1. The run, first, with what it is about to do. One short transaction.
    const created = await this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('DD_RUN_NUMBER') AS v`)).rows[0].v;
      const run = await c.query(
        `INSERT INTO property.direct_debit_run (run_number, run_date, item_count, total_amount, items, created_by)
         VALUES ($1,$2::date,$3,$4,$5::jsonb,$6) RETURNING id`, [num, asAt, items.length, total, JSON.stringify(items), user]);
      return { id: run.rows[0].id as string, runNumber: num as string };
    });

    // 2. Then the money, one arrangement at a time, each in its own transaction.
    //    A single failure is recorded and the run carries on: one unreachable
    //    arrangement must not stop the other eight hundred ratepayers being
    //    debited, and the ones that failed are named in the return value.
    let processed = 0;
    let debited = 0;
    const failed: string[] = [];
    for (const it of items) {
      try {
        await this.recordArrangementPayment(council, user, it.id, it.debit);
        processed++;
        // Accumulated as it goes, not derived afterwards. A first attempt at this
        // summed the first `processed` items, which is only right if every failure
        // happens to be at the end of the list.
        debited = round2(debited + it.debit);
      } catch (e: any) {
        failed.push(`${it.assessmentNumber || it.id}: ${e?.message || e}`);
      }
    }

    // 3. And the register is corrected to what happened rather than what was due.
    if (processed !== items.length) {
      await this.tenant.query(council,
        `UPDATE property.direct_debit_run SET item_count=$2, total_amount=$3 WHERE id=$1`,
        [created.id, processed, debited]);
    }
    return { id: created.id, runNumber: created.runNumber, asAt, processed, total, items, failed };
  }
  /**
   * The council's past direct-debit runs, newest first.
   *
   * ---- IT IS REACHED, AND THIS IS WHERE IT IS REACHED FROM -----------------
   *
   * Recorded because this endpoint was reported as one nothing calls. It is
   * called: GET /api/rates/dd-runs, via `api.ddRuns()` in
   * apps/web/src/RatesFunctions3.tsx, which draws it as the "Past runs" table at
   * the foot of the `DirectDebitRun` panel, mounted at RatesWorkspace.tsx under
   * the Rates workspace's "Direct Debit Run" tab. It is neither dead code nor a
   * missing screen. Nothing in the resident app touches it either - grep
   * apps/mobile for dd-runs and there is nothing, which is as it should be: a
   * ratepayer has no business reading the council's banking lodgements.
   *
   * ---- THE CENSUS ---------------------------------------------------------
   *
   * One row per PROCESSED run; a preview writes nothing, and no scheduler calls
   * `processDirectDebits`, so every row is an officer pressing the button. A
   * council lodging fortnightly reaches two hundred in seven and a half years,
   * monthly in sixteen. Reachable, but slowly, and the two things that make a cap
   * dangerous are both absent: the Stat cards on that screen are computed from the
   * PREVIEW rather than from these rows, so no money total is summed over a
   * capped page, and each row's item count and amount were stored on it when the
   * run happened. The regenerate-the-ABA-file link is per row, so a run that falls
   * off the end takes only its own file link with it.
   *
   * Left as it is. The panel it feeds is not mine to change in this pass, so what
   * that screen should gain - the same "these are the most recent runs, not all of
   * them" line the collections panel now carries - is reported rather than done.
   */
  listDirectDebitRuns(council: string) {
    return this.tenant.query(council,
      `SELECT id, run_number AS "runNumber", run_date AS "runDate", item_count AS "itemCount", total_amount AS "totalAmount", created_at AS "createdAt"
         FROM property.direct_debit_run ORDER BY run_date DESC, run_number DESC LIMIT 200`);
  }
  /** Generate an ABA (Australian Bankers Association / direct-entry) file for the
   *  direct debits due on/before the run's date. Uses masked account numbers, so
   *  this is a well-formed sample file for testing — real lodgement needs the full
   *  account numbers held in the council's secure banking store. */
  async directDebitAbaFile(council: string, opts: { asAt?: string; runId?: string } = {}): Promise<string> {
    const settings = await this.getPaymentMethods(council).catch(() => ({} as any));
    let rows: any[];
    if (opts.runId) {
      // regenerate from the stored run snapshot
      const run = (await this.tenant.query<any>(council, `SELECT items FROM property.direct_debit_run WHERE id=$1`, [opts.runId]))[0];
      if (!run) throw new NotFoundException('Direct debit run not found');
      rows = (run.items || []).map((it: any) => ({ amount: it.debit, balance: it.debit, bankBsb: it.bankBsb, bankAccountMasked: it.bankAccountMasked, bankAccountName: it.bankAccountName, assessmentNumber: it.assessmentNumber }));
    } else {
      // pro-forma: the arrangements currently due (before processing)
      rows = await this.tenant.query<any>(council,
        `SELECT pa.amount, pa.bank_bsb AS "bankBsb", pa.bank_account_masked AS "bankAccountMasked", pa.bank_account_name AS "bankAccountName",
                ra.assessment_number AS "assessmentNumber", ra.balance, pa.payment_plan AS "paymentPlan",
                ${NOT_YET_DUE_SQL.replace(/\$1::date/g, 'COALESCE($1::date, current_date)')} AS "notYetDue"
           FROM property.payment_arrangement pa JOIN property.rate_assessment ra ON ra.id=pa.assessment_id
          WHERE pa.kind='direct_debit' AND pa.status IN ('active','defaulted') AND pa.next_due_date <= COALESCE($1::date, current_date)
          ORDER BY ra.assessment_number`, [opts.asAt || null]);
    }
    const councilName = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'COUNCIL';
    const pad = (s: string, n: number) => String(s ?? '').slice(0, n).padEnd(n, ' ');
    const padNum = (n: number, len: number) => String(Math.round(Math.abs(n) * 100)).slice(0, len).padStart(len, '0');
    const cleanBsb = (b: string) => { const d = String(b || '').replace(/\D/g, '').padEnd(6, '0').slice(0, 6); return d.slice(0, 3) + '-' + d.slice(3); };
    const userBsb = cleanBsb(settings.directDebitBsb || '000000');
    const userAcct = String(settings.directDebitAccount || '000000000').replace(/\D/g, '').slice(0, 9).padStart(9, ' ');
    const userName = pad((councilName || 'COUNCIL').toUpperCase(), 26);
    const userNum = String(settings.directDebitUserId || '000000').replace(/\D/g, '').padStart(6, '0');
    /* ---- DESCRIPTIVE (TYPE 0) RECORD -----------------------------------
     *
     * EVERY RECORD IN AN ABA FILE IS 120 CHARACTERS. This one was 110, and a
     * bank rejects a file whose record lengths are wrong, usually without
     * saying which record or why: the council's first direct debit run would
     * have come back as a failed upload with nothing to act on. Two fields of
     * the Cemtex descriptive record were missing, both between the reel
     * sequence number and the user's name:
     *
     *   pos 21-23   the three-character bank abbreviation (WBC, CBA, ANZ, NAB)
     *   pos 24-30   seven blanks
     *
     * and the date to be processed at pos 75-80 was six zeroes rather than a
     * date. Found by covering GET /api/rates/dd-run/aba, by the one assertion
     * that measured the width of every record rather than reading the first.
     *
     * The bank abbreviation is the council's own, from the direct debit
     * settings beside the BSB and the APCA user id, because it is the bank the
     * council banks with and nothing here can infer it.
     */
    const bankCode = pad(String(settings.directDebitBankCode || '').toUpperCase().replace(/[^A-Z]/g, ''), 3);
    const ddmmyy = (() => {
      const d = opts.asAt ? new Date(opts.asAt + 'T00:00:00Z') : new Date();
      const p2 = (n: number) => String(n).padStart(2, '0');
      return p2(d.getUTCDate()) + p2(d.getUTCMonth() + 1) + String(d.getUTCFullYear()).slice(2);
    })();
    const lines: string[] = [];
    lines.push('0' + pad('', 17) + '01' + bankCode + pad('', 7)
      + pad(userName.trim() ? userName : 'COUNCIL', 26) + userNum + pad('RATES', 12) + ddmmyy + pad('', 40));
    let totalCents = 0, count = 0;
    for (const r of rows) {
      const debit = opts.runId ? round2(Math.min(Number(r.amount), Math.max(0, Number(r.balance)))) : ddDebit(r);
      if (debit <= 0) continue;
      // Detail (type 1) record: 13=debit tran code
      const acct = String(r.bankAccountMasked || '').replace(/\D/g, '').padStart(9, ' ');
      lines.push('1' + cleanBsb(r.bankBsb) + pad(acct, 9) + ' ' + '13' + padNum(debit, 10)
        + pad((r.bankAccountName || r.assessmentNumber || '').toUpperCase(), 32) + pad('RATES ' + r.assessmentNumber, 18)
        + userBsb + pad(userAcct.trim(), 9) + pad(userName.trim(), 16) + '00000000');
      totalCents += Math.round(debit * 100); count++;
    }
    // Total (type 7) record: net total, then CREDIT total, then DEBIT total.
    // Every detail line is a debit (tran code 13), so credits=0 and debits=run total.
    lines.push('7' + '999-999' + pad('', 12) + padNum(totalCents / 100, 10) + padNum(0, 10) + padNum(totalCents / 100, 10) + pad('', 24) + padNum(count, 6) + pad('', 40));
    return lines.join('\r\n') + '\r\n';
  }

  // ---- Pensioner rebate subsidy claim (state government return) --------------
  /** Total the government-funded portion of pensioner/special rebates for a year,
   *  so the council can claim the subsidy back from the state. */
  async subsidyClaim(council: string, financialYearId: string) {
    if (!financialYearId) throw new BadRequestException('Choose a financial year');
    const year = (await this.tenant.query<any>(council, `SELECT code, label FROM property.financial_year WHERE id=$1`, [financialYearId]))[0];
    if (!year) throw new NotFoundException('Financial year not found');
    const lines = await this.tenant.query<any>(council,
      `SELECT ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address", cust.full_name AS "ratepayer",
              rr.name AS "rebate", SUM(ac.rebate_amount) AS "rebateTotal", SUM(ac.rebate_gov) AS "government", SUM(ac.rebate_council) AS "councilPortion"
         FROM property.assessment_charge ac
         JOIN property.rate_assessment ra ON ra.id=ac.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
         LEFT JOIN property.rate_rebate rr ON rr.id=ra.rebate_id
        WHERE ac.financial_year_id=$1 AND ac.rebate_amount > 0
        GROUP BY ra.assessment_number, p.formatted_address, cust.full_name, rr.name
        ORDER BY ra.assessment_number`, [financialYearId]);
    const round = (n: number) => Math.round(n * 100) / 100;
    const totals = lines.reduce((t: any, l: any) => {
      t.rebateTotal += Number(l.rebateTotal || 0); t.government += Number(l.government || 0); t.councilPortion += Number(l.councilPortion || 0); return t;
    }, { rebateTotal: 0, government: 0, councilPortion: 0 });
    return {
      yearCode: year.code, yearLabel: year.label, count: lines.length,
      totalRebate: round(totals.rebateTotal), governmentClaim: round(totals.government), councilFunded: round(totals.councilPortion),
      lines: lines.map((l: any) => ({ ...l, rebateTotal: round(Number(l.rebateTotal || 0)), government: round(Number(l.government || 0)), councilPortion: round(Number(l.councilPortion || 0)) })),
    };
  }

  // ---- Debt recovery / overdue notices --------------------------------------
  /** The recovery register: assessments with an overdue balance, their oldest
   *  arrears age, and the latest recovery action taken (stage). */
  async recoveryRegister(council: string, opts: { minBalance?: number } = {}) {
    const minBal = opts.minBalance != null ? Number(opts.minBalance) : 0.01;
    return this.tenant.query(council,
      `SELECT ra.id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address",
              cust.full_name AS "ratepayer", ra.balance,
              (SELECT min(aa.due_date) FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id) AS "oldestArrears",
              COALESCE((SELECT sum(aa.amount) FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id),0) AS "arrearsOutstanding",
              la.stage AS "lastStage", la.action_date AS "lastActionDate"
         FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
         LEFT JOIN LATERAL (SELECT stage, action_date FROM property.recovery_action ra2 WHERE ra2.assessment_id=ra.id ORDER BY action_date DESC, created_at DESC LIMIT 1) la ON true
        WHERE ra.status='active' AND ra.balance >= $1
        ORDER BY "arrearsOutstanding" DESC, ra.balance DESC LIMIT ${RECOVERY_CAP}`, [minBal]);
  }

  /**
   * How many assessments are actually in recovery, and what they owe between
   * them, against the 500 the register shows.
   *
   * This is the sibling of the arrears list and carries the same risk in a worse
   * place. The register is ordered by arrears outstanding, so the cap always
   * falls on the SMALLEST debts - which is the defensible way round, and exactly
   * why it went unnoticed. The officer never sees an empty screen; they see a
   * full one, work it, and never learn that the tail below five hundred exists.
   * On the 40,000-assessment scale database every one of those assessments can
   * carry a balance, so the register can be showing one and a quarter per cent
   * of the debt book while looking complete.
   *
   * The total outstanding is summed IN THE DATABASE over the whole predicate,
   * never reduced from the rows returned. An officer can accept seeing 500 of
   * 40,000 rows; a figure headed "total in recovery" that silently adds up only
   * the 500 largest is a wrong number, and it is the kind that ends up quoted in
   * a report to council.
   *
   * Measured end to end against the 40,000-assessment scale database: 17 to 30 ms
   * for the count and the sum together, against 260 ms for the 500-row list read
   * beside it. The count is the cheap half of this screen, not the expensive one,
   * which is why it was worth taking rather than guessing.
   */
  async recoveryCount(council: string, opts: { minBalance?: number } = {}): Promise<RegisterCount & { totalOutstanding: number }> {
    const minBal = opts.minBalance != null ? Number(opts.minBalance) : 0.01;
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(balance),0) AS total
         FROM property.rate_assessment WHERE status='active' AND balance >= $1`, [minBal]);
    return { total: Number(r?.n || 0), cap: RECOVERY_CAP, totalOutstanding: round2(Number(r?.total || 0)) };
  }
  listRecoveryActions(council: string, assessmentId: string) {
    return this.tenant.query(council,
      `SELECT id, stage, action_date AS "actionDate", amount, notes, notice_id AS "noticeId", created_at AS "createdAt"
         FROM property.recovery_action WHERE assessment_id=$1 ORDER BY action_date DESC, created_at DESC`, [assessmentId]);
  }
  /** Record a recovery action (a stage in the escalation) against an assessment,
   *  optionally generating a printable overdue notice. */
  async recordRecoveryAction(council: string, user: string | null, dto: any) {
    if (!dto.assessmentId) throw new BadRequestException('Choose an assessment');
    const stage = ['reminder', 'overdue_notice', 'final_notice', 'legal_referral', 'payment_plan', 'resolved'].includes(dto.stage) ? dto.stage : 'reminder';
    return this.tenant.withUser(council, user, async (c) => {
      const bal = Number((await c.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [dto.assessmentId])).rows[0]?.balance || 0);
      let noticeId: string | null = null;
      if (dto.generateNotice && ['reminder', 'overdue_notice', 'final_notice'].includes(stage)) {
        const cy = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
        const num = (await c.query(`SELECT meta.next_sequence_value('RATE_NOTICE_NUMBER') AS v`)).rows[0].v;
        const nt = stage === 'final_notice' ? 'final' : (stage === 'overdue_notice' ? 'overdue' : 'reminder');
        const ins = await c.query(`INSERT INTO property.rate_notice (assessment_id, financial_year_id, notice_number, notice_type, amount, status) VALUES ($1,$2,$3,$4,$5,'issued') RETURNING id`,
          [dto.assessmentId, cy?.id || null, num, nt, bal]);
        noticeId = ins.rows[0].id;
      }
      const r = await c.query(
        `INSERT INTO property.recovery_action (assessment_id, stage, action_date, amount, notes, notice_id, created_by)
         VALUES ($1,$2,COALESCE($3::date,current_date),$4,$5,$6,$7) RETURNING id`,
        [dto.assessmentId, stage, dto.actionDate || null, bal, dto.notes || null, noticeId, user]);
      /* The letter for the stage, from the council's template (WP01.30). */
      const letter = await writeRecoveryLetter(c, r.rows[0].id, { fee: Number(dto.fee || 0) });
      return { id: r.rows[0].id, stage, noticeId, letter: !!letter };
    });
  }
  /** Bulk-generate reminder/overdue notices for every overdue assessment at a
   *  chosen stage (each also logged as a recovery action). */
  async runRecoveryStage(council: string, user: string | null, dto: { stage?: string; minBalance?: number }) {
    const stage = ['reminder', 'overdue_notice', 'final_notice'].includes(dto.stage || '') ? dto.stage! : 'reminder';
    const minBal = dto.minBalance != null ? Number(dto.minBalance) : 0.01;
    /* Not one transaction, for the same reason as `directDebitRun` above: each
       `recordRecoveryAction` is its own `withUser`, so wrapping the loop in an
       outer transaction held a connection idle for the whole run and had it
       terminated by `PG_IDLE_TX_MS` part way through. Every notice generated
       before that point was already committed, so the officer got a 500 on a run
       that had in fact served an unknown number of overdue notices, and rerunning
       served a second notice to everybody already served.
       Read first, then one notice at a time, and a failure on one assessment is
       named rather than taking the run down. */
    const asmts = await this.tenant.query<any>(council,
      `SELECT id, assessment_number AS "assessmentNumber" FROM property.rate_assessment
        WHERE status='active' AND balance >= $1 ORDER BY assessment_number`, [minBal]);
    let made = 0;
    const failed: string[] = [];
    for (const a of asmts) {
      try {
        await this.recordRecoveryAction(council, user, { assessmentId: a.id, stage, generateNotice: true });
        made++;
      } catch (e: any) {
        failed.push(`${a.assessmentNumber || a.id}: ${e?.message || e}`);
      }
    }
    return { stage, generated: made, considered: asmts.length, failed };
  }
  async recoveryNoticePrintHtml(council: string, noticeId: string): Promise<string> {
    // Reuse the rate-notice statement, but with a recovery/overdue heading.
    return this.noticePrintHtml(council, noticeId);
  }

  // ---- Rate exemptions / non-rateable land (s555–556) -----------------------
  /** The exempt-land register: every non-rateable assessment with its section,
   *  reason and value (councils must keep a record of exempt land). */
  listExemptions(council: string) {
    return this.tenant.query(council,
      `SELECT ra.id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address",
              cust.full_name AS "ratepayer", cat.name AS "category", ra.rateable_value AS "rateableValue",
              ra.exemption_scope AS "scope", ra.exemption_section AS "section", ra.exemption_reason AS "reason", ra.exemption_date AS "since"
         FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
         LEFT JOIN property.rating_category cat ON cat.id=ra.rating_category_id
        WHERE ra.rateable=false AND ra.status='active'
        ORDER BY ra.assessment_number`);
  }
  /** Set or clear an exemption. Making an assessment exempt removes the charges
   *  it can no longer be levied and recomputes the balance. */
  async setExemption(council: string, user: string | null, assessmentId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const rateable = dto.rateable === true || dto.rateable === 'true';
      if (rateable) {
        await c.query(`UPDATE property.rate_assessment SET rateable=true, exemption_scope=NULL, exemption_section=NULL, exemption_reason=NULL, exemption_date=NULL WHERE id=$1`, [assessmentId]);
        return { id: assessmentId, rateable: true };
      }
      const scope = dto.scope === 'ordinary' ? 'ordinary' : 'all';
      const section = dto.section || (scope === 'ordinary' ? '556' : '555');
      await c.query(
        `UPDATE property.rate_assessment SET rateable=false, exemption_scope=$2, exemption_section=$3, exemption_reason=$4, exemption_date=COALESCE($5::date,current_date) WHERE id=$1`,
        [assessmentId, scope, section, dto.reason || null, dto.date || null]);
      // remove current-year charges the assessment can no longer be levied
      const cy = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      if (cy) {
        if (scope === 'all') await c.query(`DELETE FROM property.assessment_charge WHERE assessment_id=$1 AND financial_year_id=$2 AND is_supplementary=false`, [assessmentId, cy.id]);
        else await c.query(`DELETE FROM property.assessment_charge ac USING property.rate_charge ch WHERE ac.rate_charge_id=ch.id AND ac.assessment_id=$1 AND ac.financial_year_id=$2 AND ac.is_supplementary=false AND ch.calc_method='ad_valorem'`, [assessmentId, cy.id]);
      }
      await this.recalcBalance(c, assessmentId);
      return { id: assessmentId, rateable: false, scope, section };
    });
  }

  // ---- Postponed / deferred rates (s585–595) --------------------------------
  /** Set or clear the attributable (reduced) value used for postponement. Clearing
   *  it (null) makes the assessment fully rateable again. Re-raise the year to apply. */
  async setPostponement(council: string, user: string | null, assessmentId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const val = dto.postponementValue === '' || dto.postponementValue == null ? null : Number(dto.postponementValue);
      await c.query(`UPDATE property.rate_assessment SET postponement_value=$2 WHERE id=$1`, [assessmentId, val]);
      if (val == null) await c.query(`UPDATE property.assessment_postponement SET status='recovered', resolved_date=current_date WHERE assessment_id=$1 AND status='active'`, [assessmentId]);
      return { id: assessmentId, postponementValue: val };
    });
  }
  listPostponements(council: string) {
    return this.tenant.query(council,
      `SELECT pp.id, pp.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address",
              pp.year_code AS "yearCode", pp.postponed_amount AS "postponedAmount", pp.interest_accrued AS "interestAccrued",
              pp.status, pp.raised_date AS "raisedDate", pp.resolved_date AS "resolvedDate",
              ra.rateable_value AS "rateableValue", ra.postponement_value AS "postponementValue"
         FROM property.assessment_postponement pp
         JOIN property.rate_assessment ra ON ra.id=pp.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
        ORDER BY (pp.status='active') DESC, pp.raised_date DESC, ra.assessment_number`);
  }
  /** Write off postponed rates that have been postponed for more than N years
   *  (s591 — NSW writes off after 5 years). Returns how many were written off. */
  async writeOffPostponements(council: string, user: string | null, years = 5) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.assessment_postponement SET status='written_off', resolved_date=current_date
          WHERE status='active' AND raised_date <= (current_date - ($1 || ' years')::interval)
          RETURNING postponed_amount`, [String(years)]);
      const total = r.rows.reduce((s: number, x: any) => s + Number(x.postponed_amount), 0);
      return { writtenOff: r.rowCount, totalWrittenOff: round2(total), years };
    });
  }

  // ---- Refunds & credit management ------------------------------------------
  /** Assessments carrying a credit (a negative balance) — money owed back to the
   *  ratepayer, e.g. after an overpayment. */
  listCredits(council: string) {
    return this.tenant.query(council,
      `SELECT ra.id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address",
              cust.full_name AS "ratepayer", ra.balance, (-ra.balance) AS "credit"
         FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
        WHERE ra.balance < 0 AND ra.status='active'
        ORDER BY ra.balance ASC`);
  }
  /** Refund a credit back to the ratepayer: posts a refund to the ledger (which
   *  moves the balance back toward zero). */
  async refundCredit(council: string, user: string | null, assessmentId: string, dto: any) {
    const amount = round2(Number(dto.amount));
    if (!amount || amount <= 0) throw new BadRequestException('Enter a refund amount greater than zero');
    return this.tenant.withUser(council, user, async (c) => {
      const bal = Number((await c.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [assessmentId])).rows[0]?.balance ?? 0);
      if (amount > -bal + 0.001) throw new BadRequestException(`Refund exceeds the available credit of ${(-bal).toFixed(2)}`);
      const cur = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      await c.query(
        `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reason, effective_date, created_by)
         VALUES ($1,$2,'refund',$3,$4,$5,current_date,$6)`,
        [assessmentId, cur?.id || null, Math.abs(amount), dto.method || 'refund', dto.reason || 'Credit refund', user]);
      await this.recalcBalance(c, assessmentId);
      const nb = Number((await c.query(`SELECT balance FROM property.rate_assessment WHERE id=$1`, [assessmentId])).rows[0].balance);
      return { id: assessmentId, refunded: amount, balance: round2(nb) };
    });
  }
  /** Transfer credit from one assessment to another (refund the source, receipt the
   *  target) — both postings are linked by reference. */
  async transferCredit(council: string, user: string | null, dto: any) {
    const amount = round2(Number(dto.amount));
    if (!dto.fromId || !dto.toId) throw new BadRequestException('Choose a source and a target assessment');
    if (dto.fromId === dto.toId) throw new BadRequestException('Source and target must differ');
    if (!amount || amount <= 0) throw new BadRequestException('Enter an amount greater than zero');
    return this.tenant.withUser(council, user, async (c) => {
      // Both assessments, in id order, before anything is read — this is the only
      // rates transaction that touches two of them. The source's balance decides
      // how much credit may be transferred and is written back by recalcBalance
      // below, so the read has to be under the lock; and taking the pair in id
      // order means a transfer A→B and a simultaneous transfer B→A queue up
      // instead of deadlocking on each other.
      await this.lockAssessments(c, [dto.fromId, dto.toId]);
      const from = (await c.query(`SELECT balance, assessment_number FROM property.rate_assessment WHERE id=$1`, [dto.fromId])).rows[0];
      const to = (await c.query(`SELECT assessment_number FROM property.rate_assessment WHERE id=$1`, [dto.toId])).rows[0];
      if (!from || !to) throw new NotFoundException('Assessment not found');
      if (amount > -Number(from.balance) + 0.001) throw new BadRequestException(`Transfer exceeds the available credit of ${(-Number(from.balance)).toFixed(2)}`);
      const cur = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      await c.query(
        `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reason, effective_date, created_by)
         VALUES ($1,$2,'refund',$3,'transfer',$4,current_date,$5)`,
        [dto.fromId, cur?.id || null, Math.abs(amount), `Credit transferred to ${to.assessment_number}`, user]);
      await c.query(
        `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reason, effective_date, created_by)
         VALUES ($1,$2,'payment',$3,'transfer',$4,current_date,$5)`,
        [dto.toId, cur?.id || null, -Math.abs(amount), `Credit transferred from ${from.assessment_number}`, user]);
      await this.recalcBalance(c, dto.fromId); await this.recalcBalance(c, dto.toId);
      return { from: dto.fromId, to: dto.toId, amount };
    });
  }

  // ---- Hardship applications & interest remission ---------------------------
  /**
   * The hardship register.
   *
   * `permissions` is the signed-in officer's set, and it decides WHICH REGISTER
   * comes back rather than whether one does. See rates/hardship-access.ts for the
   * whole argument; the short of it is that "an arrangement exists" and "here is
   * why" are two different disclosures with two different audiences, and a rates
   * officer at a counter needs the first so they do not start recovery against
   * somebody the council has already agreed terms with.
   *
   * THE REDACTION RUNS IN TYPESCRIPT AND NOT AS A SECOND QUERY, on purpose. Two
   * column lists in one method is two statements of the register that drift the
   * first time somebody adds a column, and the one that drifts silently is the
   * redacted one, because nobody is looking at it. `redactHardshipRow` is an
   * ALLOW-LIST over the single result: a column added here tomorrow is hidden
   * until somebody decides it is safe, which is the direction this has to fail in.
   * It costs one object copy per row over a register capped by the number of
   * applications a council has open, and no extra round trip.
   *
   * `permissions` is optional because internal callers with no HTTP user exist
   * (the portal reaches hardship through saveHardship, not here) and an absent set
   * is the most restrictive answer `hasPermission` can give, not the most
   * permissive: it returns false, so an internal caller gets the redacted register
   * rather than the full one.
   */
  async listHardship(council: string, status?: string, permissions?: string[]) {
    const rows = await this.tenant.query<any>(council,
      `SELECT h.id, h.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address",
              h.applicant, h.reason, h.hardship_category AS "hardshipCategory", h.relief_type AS "reliefType", h.status, h.amount,
              h.annual_income AS "annualIncome", h.rates_to_income_ratio AS "ratesToIncomeRatio",
              h.eligible_pensioner AS "eligiblePensioner", h.principal_residence AS "principalResidence",
              h.applied_date AS "appliedDate", h.decision_date AS "decisionDate", h.review_date AS "reviewDate",
              h.decided_by AS "decidedBy", h.notes, ra.balance
         FROM property.hardship_application h
         JOIN property.rate_assessment ra ON ra.id=h.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
        ${status ? 'WHERE h.status=$1' : ''}
        ORDER BY (h.status IN ('applied','under_review')) DESC, h.applied_date DESC`, status ? [status] : []);
    if (mayReadHardshipCircumstances(permissions)) return rows;
    return rows.map(redactHardshipRow);
  }
  /** The full hardship application (all applicant, financial and decision fields). */
  async getHardship(council: string, id: string) {
    const h = (await this.tenant.query<any>(council,
      `SELECT h.id, h.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address",
              h.applicant, h.applicant_customer_id AS "applicantCustomerId", cust.full_name AS "customerName", cust.customer_number AS "customerNumber",
              h.contact_phone AS "contactPhone", h.contact_email AS "contactEmail", h.postal_address AS "postalAddress",
              h.principal_residence AS "principalResidence", h.ownership_type AS "ownershipType",
              h.eligible_pensioner AS "eligiblePensioner", h.pension_type AS "pensionType", h.pensioner_card_number AS "pensionerCardNumber", h.centrelink_reference AS "centrelinkReference",
              h.hardship_category AS "hardshipCategory", h.household_adults AS "householdAdults", h.household_dependents AS "householdDependents",
              h.reason, h.relief_type AS "reliefType", h.amount, h.status,
              h.income_items AS "incomeItems", h.expense_items AS "expenseItems", h.asset_items AS "assetItems", h.liability_items AS "liabilityItems",
              h.annual_income AS "annualIncome", h.annual_expenses AS "annualExpenses", h.total_assets AS "totalAssets", h.total_liabilities AS "totalLiabilities",
              h.rates_payable AS "ratesPayable", h.rates_to_income_ratio AS "ratesToIncomeRatio",
              h.documents, h.declaration_signed AS "declarationSigned", h.declaration_name AS "declarationName", h.declaration_date AS "declarationDate", h.privacy_consent AS "privacyConsent",
              h.statutory_reference AS "statutoryReference", h.assessment_notes AS "assessmentNotes", h.recommended_relief AS "recommendedRelief",
              h.decision_reason AS "decisionReason", h.conditions, h.review_date AS "reviewDate",
              h.applied_date AS "appliedDate", h.decision_date AS "decisionDate", h.decided_by AS "decidedBy", h.notes, ra.balance
         FROM property.hardship_application h
         JOIN property.rate_assessment ra ON ra.id=h.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cust ON cust.id=h.applicant_customer_id
        WHERE h.id=$1`, [id]))[0];
    if (!h) throw new NotFoundException('Application not found');
    return h;
  }
  async saveHardship(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      // Undefined means "not sent" and is preserved below (keepIfOmitted); only a
      // value the caller actually supplied can change the relief being sought.
      const relief = HARDSHIP_RELIEF.includes(dto.reliefType) ? dto.reliefType : (dto.reliefType === undefined ? null : 'payment_plan');
      const income = Array.isArray(dto.incomeItems) ? dto.incomeItems : [];
      const expenses = Array.isArray(dto.expenseItems) ? dto.expenseItems : [];
      const assets = Array.isArray(dto.assetItems) ? dto.assetItems : [];
      const liabilities = Array.isArray(dto.liabilityItems) ? dto.liabilityItems : [];
      const documents = Array.isArray(dto.documents) ? dto.documents : [];
      // the assessment (from the record on edit, or the dto on create)
      const asmtId = dto.id
        ? (await c.query(`SELECT assessment_id FROM property.hardship_application WHERE id=$1`, [dto.id])).rows[0]?.assessment_id
        : dto.assessmentId;
      if (!asmtId) throw new BadRequestException('Choose an assessment');
      // rollups + the rates-to-income test (rates payable = current-year net levy)
      const annualIncome = annualiseItems(income, 'amount');
      const annualExpenses = annualiseItems(expenses, 'amount');
      const totalAssets = sumItems(assets, 'value');
      const totalLiabilities = sumItems(liabilities, 'balance');
      const ratesPayable = round2(Number((await c.query(
        `SELECT COALESCE(sum(ac.amount - ac.rebate_amount),0) AS n FROM property.assessment_charge ac
           JOIN property.financial_year fy ON fy.id=ac.financial_year_id AND fy.is_current WHERE ac.assessment_id=$1`, [asmtId])).rows[0].n));
      const ratio = annualIncome > 0 ? round2((ratesPayable / annualIncome) * 100) : null;
      const bool = (v: any) => (v === true ? true : v === false ? false : null);

      const f: Record<string, any> = {
        applicant: dto.applicant || null, applicant_customer_id: dto.applicantCustomerId || null,
        contact_phone: dto.contactPhone || null, contact_email: dto.contactEmail || null, postal_address: dto.postalAddress || null,
        principal_residence: bool(dto.principalResidence), ownership_type: dto.ownershipType || null,
        eligible_pensioner: bool(dto.eligiblePensioner), pension_type: dto.pensionType || null,
        pensioner_card_number: dto.pensionerCardNumber || null, centrelink_reference: dto.centrelinkReference || null,
        hardship_category: dto.hardshipCategory || null, household_adults: num(dto.householdAdults), household_dependents: num(dto.householdDependents),
        reason: dto.reason || null, relief_type: relief, amount: num(dto.amount),
        income_items: JSON.stringify(income), expense_items: JSON.stringify(expenses), asset_items: JSON.stringify(assets), liability_items: JSON.stringify(liabilities),
        annual_income: annualIncome, annual_expenses: annualExpenses, total_assets: totalAssets, total_liabilities: totalLiabilities,
        rates_payable: ratesPayable, rates_to_income_ratio: ratio,
        documents: JSON.stringify(documents), declaration_signed: dto.declarationSigned === true, declaration_name: dto.declarationName || null,
        declaration_date: dto.declarationDate || null, privacy_consent: dto.privacyConsent === true,
        statutory_reference: dto.statutoryReference || (relief ? HARDSHIP_STATUTE[relief] : null) || null, assessment_notes: dto.assessmentNotes || null, recommended_relief: dto.recommendedRelief || null,
        notes: dto.notes || null,
      };
      const jsonbKeys = new Set(['income_items', 'expense_items', 'asset_items', 'liability_items', 'documents']);
      // Columns an omitted field must NOT erase. The staff form posts the whole
      // record, so a plain assignment is right for almost everything — but the
      // applicant link is set once, when the resident lodges the application, and
      // the staff assess/decide screens have no field for it. Assigning it plainly
      // meant the first staff save NULLed applicant_customer_id, and the resident's
      // own list (which filters on exactly that column) silently lost the
      // application they had lodged. COALESCE keeps the link unless a caller
      // deliberately supplies a new one.
      //
      // relief_type is here for the same reason, found the same way. The staff
      // assess screen posts notes and a recommendation, not the relief type — and
      // because an unrecognised value falls back to 'payment_plan', the first
      // staff save silently rewrote an application for an interest waiver into an
      // application for a payment plan. The resident had asked for one thing and
      // the file then said another, with nothing in the audit trail to explain it.
      // statutory_reference rides along with relief_type: it is derived from it,
      // so a save that keeps the relief must keep the statute that justifies it.
      const keepIfOmitted = new Set(['applicant_customer_id', 'relief_type', 'statutory_reference']);
      const keys = Object.keys(f);
      if (dto.id) {
        const assigns = keys.map((k, i) => (keepIfOmitted.has(k)
          ? `${k}=COALESCE($${i + 2}, ${k})`
          : `${k}=$${i + 2}${jsonbKeys.has(k) ? '::jsonb' : ''}`)).join(', ');
        await c.query(`UPDATE property.hardship_application SET ${assigns} WHERE id=$1`, [dto.id, ...keys.map((k) => f[k])]);
        return { id: dto.id };
      }
      const status = HARDSHIP_STATUS.includes(dto.status) ? dto.status : 'applied';
      // A brand-new application must name a relief; only an EDIT may leave it
      // alone. Falling back here (rather than above) is what lets an omitted
      // reliefType mean "unchanged" on update and "the default" on create.
      if (!f.relief_type) {
        f.relief_type = 'payment_plan';
        f.statutory_reference = f.statutory_reference || HARDSHIP_STATUTE['payment_plan'] || null;
      }
      const cols = ['assessment_id', 'applied_date', 'status', 'created_by', ...keys];
      const vals = [asmtId, dto.appliedDate || new Date().toISOString().slice(0, 10), status, user, ...keys.map((k) => f[k])];
      const ph = cols.map((k, i) => `$${i + 1}${jsonbKeys.has(k) ? '::jsonb' : ''}`).join(',');
      const ins = await c.query(`INSERT INTO property.hardship_application (${cols.join(',')}) VALUES (${ph}) RETURNING id`, vals);
      return { id: ins.rows[0].id };
    });
  }
  /** Clone a hardship application into a new one with the same details — the same
   *  assessment, applicant, pensioner status, circumstances, full financial
   *  position and relief sought — reset to "awaiting decision". None of the
   *  officer assessment, decision, conditions, review date or ledger posting is
   *  carried; a fresh application ready to reassess (e.g. an annual review). */
  async cloneHardship(council: string, user: string | null, sourceId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const src = (await c.query(`SELECT id FROM property.hardship_application WHERE id=$1`, [sourceId])).rows[0];
      if (!src) throw new NotFoundException('Hardship application not found');
      // the applicant-input columns — decision columns (status, decision_date,
      // decided_by, transaction_id, assessment_notes, recommended_relief,
      // decision_reason, conditions, review_date) are intentionally left to reset.
      const cols = [
        'assessment_id', 'applicant', 'reason', 'relief_type', 'amount', 'notes',
        'applicant_customer_id', 'contact_phone', 'contact_email', 'postal_address',
        'principal_residence', 'ownership_type', 'eligible_pensioner', 'pension_type', 'pensioner_card_number', 'centrelink_reference',
        'hardship_category', 'household_adults', 'household_dependents',
        'income_items', 'expense_items', 'asset_items', 'liability_items',
        'annual_income', 'annual_expenses', 'total_assets', 'total_liabilities', 'rates_payable', 'rates_to_income_ratio',
        'documents', 'declaration_signed', 'declaration_name', 'declaration_date', 'privacy_consent',
        'statutory_reference', 'custom_data',
      ];
      const ins = await c.query(
        `INSERT INTO property.hardship_application (${cols.join(', ')}, status, applied_date, created_by)
         SELECT ${cols.join(', ')}, 'applied', current_date, $2
           FROM property.hardship_application WHERE id=$1
         RETURNING id`,
        [sourceId, user]);
      return { id: ins.rows[0].id, clonedFrom: sourceId };
    });
  }

  /** Approve, decline, defer or withdraw a hardship application. Approving a
   *  relief that reduces the balance (interest waiver/reduction, write-off,
   *  valuation relief) posts the relief to the ledger. A decision can carry a
   *  reason, conditions and a review date. */
  async decideHardship(council: string, user: string | null, id: string, dto: any) {
    const decision = ['approved', 'declined', 'deferred', 'withdrawn'].includes(dto.decision) ? dto.decision : null;
    if (!decision) throw new BadRequestException('Invalid decision');
    const res: any = await this.tenant.withUser(council, user, async (c) => {
      const h = (await c.query(`SELECT * FROM property.hardship_application WHERE id=$1`, [id])).rows[0];
      if (!h) throw new NotFoundException('Application not found');
      let txnId: string | null = null;
      const reducesBalance = ['interest_waiver', 'interest_reduction', 'write_off', 'valuation_relief'];
      // The amount of relief is a DECISION, not an application field. A resident
      // asking for interest to be waived has no way of knowing what interest has
      // accrued, so the portal form never sends an amount — and the old code, which
      // only posted when the amount saved on the application was already > 0,
      // approved those applications with a completely unchanged balance. Staff got
      // "approved", the ratepayer got a letter, and the debt never moved.
      //
      // So the decision may carry its own amount, and for a relief type that is
      // supposed to reduce the balance an approval without one is refused rather
      // than recorded as a promise nobody kept.
      const decidedAmount = dto.amount != null && dto.amount !== '' ? round2(Number(dto.amount)) : null;
      const reliefAmount = decidedAmount != null ? decidedAmount : round2(Number(h.amount) || 0);
      if (decision === 'approved' && reducesBalance.includes(h.relief_type) && !(reliefAmount > 0)) {
        throw new BadRequestException('Enter the amount of relief to approve — approving this type without an amount would not change the balance.');
      }
      if (decision === 'approved' && reducesBalance.includes(h.relief_type) && reliefAmount > 0) {
        const cur = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
        const reason = h.relief_type === 'write_off' ? 'Write-off (hardship)' : h.relief_type === 'valuation_relief' ? 'Valuation-change relief (s601)' : 'Interest remission (hardship)';
        const t = await c.query(
          `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reason, effective_date, created_by)
           VALUES ($1,$2,'writeoff',$3,'hardship',$4,current_date,$5) RETURNING id`,
          [h.assessment_id, cur?.id || null, -Math.abs(reliefAmount), reason, user]);
        txnId = t.rows[0].id;
        await this.recalcBalance(c, h.assessment_id);
      }
      await c.query(
        `UPDATE property.hardship_application
            SET status=$2,
                decision_date=CASE WHEN $2 IN ('approved','declined') THEN current_date ELSE decision_date END,
                decided_by=$3, decision_reason=$4, conditions=$5, review_date=$6,
                amount=COALESCE($8, amount),
                transaction_id=COALESCE($7,transaction_id) WHERE id=$1`,
        [id, decision, dto.decidedBy || null, dto.decisionReason || null, dto.conditions || null, dto.reviewDate || null, txnId, decidedAmount]);
      // The applicant is on the hardship row itself rather than the assessment: the
      // person who applied for relief is the person owed the decision, and they are
      // not always the ratepayer of record (a family member or carer may have
      // applied on their behalf).
      return {
        id, status: decision, transactionId: txnId, amount: reliefAmount || null,
        _applicantId: h.applicant_customer_id || null,
      };
    });

    // Outside the transaction, for the reason given on notifyRatepayer. Only a
    // settled decision is announced: 'deferred' means the council has not decided
    // yet, and 'withdrawn' is the applicant's own act, which they do not need
    // telling about.
    if (res._applicantId && (res.status === 'approved' || res.status === 'declined')) {
      const why = String(dto.decisionReason || '').trim();
      const conditions = String(dto.conditions || '').trim();
      await this.notifyRatepayer(council, {
        customerId: res._applicantId,
        title: `Hardship application ${res.status === 'approved' ? 'approved' : 'not approved'}`,
        body: res.status === 'approved'
          ? `Your application for rates hardship assistance has been approved`
            + `${res.amount ? `, with relief of ${this.money(res.amount)} applied to your account` : ''}.`
            + (why ? ` ${why}` : '') + (conditions ? ` Conditions apply: ${conditions}` : '')
          // A refusal without a reason is the thing people ring the council about, so
          // the officer's own words are carried through wherever they gave any.
          : `Your application for rates hardship assistance has not been approved.`
            + (why ? ` Reason: ${why}` : '')
            + ' Please contact the council if your circumstances change or you would like to discuss it.',
        // Straight to the application, where the reason and any conditions are set
        // out in full. The old link went to Pay my rates, which is the one screen
        // that does not say what the decision was.
        linkScreen: 'Hardship',
        sourceRecordId: res.id,
        event: 'rates.hardship_decided',
        merge: {
          status: res.status === 'approved' ? 'Approved' : 'Not approved',
          amount: res.amount ? this.money(res.amount) : '',
          decisionReason: why,
          conditions,
        },
      });
    }
    // `_applicantId` is scaffolding for the notification, not part of the decision
    // result any caller asked for, so it is stripped before the result goes back.
    const { _applicantId, ...decisionResult } = res;
    return decisionResult;
  }

  // ---- Reporting depth (statutory rating statement) -------------------------
  /** A comprehensive rating statement for a year: revenue by category and charge,
   *  rebates, exemptions, postponements, outstanding by aging bucket and the
   *  collection rate — the numbers behind the statutory return. */
  async ratingStatement(council: string, yearId: string) {
    const summary = await this.reportSummary(council, yearId);
    const exempt = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(rateable_value),0) AS value FROM property.rate_assessment WHERE rateable=false AND status='active'`);
    const postponed = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(postponed_amount),0) AS active, count(*) FILTER (WHERE status='active')::int AS n FROM property.assessment_postponement`);
    // aging of the outstanding balance by oldest arrears year
    const aging = await this.tenant.query<any>(council,
      `WITH b AS (
         SELECT ra.id, ra.balance,
                (SELECT min(aa.due_date) FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id) AS oldest
           FROM property.rate_assessment ra WHERE ra.status='active' AND ra.balance > 0)
       SELECT
         COALESCE(sum(balance) FILTER (WHERE oldest IS NULL),0) AS "current",
         COALESCE(sum(balance) FILTER (WHERE oldest >= current_date - interval '1 year'),0) AS "y1",
         COALESCE(sum(balance) FILTER (WHERE oldest < current_date - interval '1 year' AND oldest >= current_date - interval '2 years'),0) AS "y2",
         COALESCE(sum(balance) FILTER (WHERE oldest < current_date - interval '2 years'),0) AS "y3plus"
       FROM b`);
    const collected = await this.tenant.query<any>(council,
      `SELECT COALESCE(-sum(amount),0) AS paid FROM property.assessment_transaction WHERE txn_type='payment' AND financial_year_id=$1`, [yearId]);
    const levied = summary.totalLevied;
    const paid = round2(Number(collected[0]?.paid || 0));
    return {
      ...summary,
      exemptCount: Number(exempt[0]?.n || 0), exemptValue: round2(Number(exempt[0]?.value || 0)),
      postponedActive: round2(Number(postponed[0]?.active || 0)), postponedCount: Number(postponed[0]?.n || 0),
      aging: { current: round2(Number(aging[0]?.current || 0)), y1: round2(Number(aging[0]?.y1 || 0)), y2: round2(Number(aging[0]?.y2 || 0)), y3plus: round2(Number(aging[0]?.y3plus || 0)) },
      collectedThisYear: paid, collectionRate: levied > 0 ? Math.round((paid / levied) * 1000) / 10 : 0,
    };
  }

  // ---- Rates side of subdivision / consolidation ----------------------------
  /** Reconcile assessments against the property register: active properties with
   *  no active assessment (should have one opened, e.g. after a subdivision) and
   *  active assessments whose property has been retired/cancelled/removed (should
   *  be closed, e.g. after a consolidation). */
  async reconcileAssessments(council: string) {
    /* ======================================================================
     * THE COUNTS WERE THE LENGTHS OF THE CAPPED LISTS.
     *
     * "openCount: toOpen.length" over a query ending LIMIT 500 does not mean
     * "500 properties have no assessment". It means "at least 500 do, and this
     * screen is not going to say how many more". The screen prints those two
     * numbers as the headings of its two columns, so a council that came out of
     * a migration with three thousand unassessed properties was told it had five
     * hundred, worked through them, applied, and was told five hundred again.
     * The rate roll silently stayed short, by an amount nothing disclosed.
     *
     * A count taken over the capped page is the worst shape of this bug, because
     * unlike a missing row it does not look like an absence. It looks like an
     * answer.
     *
     * Both counts are now taken in the database over the whole register.
     * Measured on the 40,000-property scale database: 55 ms for the two together
     * (EXPLAIN ANALYZE: hash anti-join, 40,000 x 40,000), on a reconciliation
     * screen that is opened deliberately a few times a year rather than sat on
     * all day. That is worth paying for a number that is true; it would not be
     * worth paying on a hot register, which is why the other registers fixed in
     * this pass put their count behind a separate endpoint instead.
     *
     * The rows stay capped at 500. Handing forty thousand checkbox rows to a
     * browser helps nobody, and the officer works through them in batches. What
     * changes is that the screen now knows it is looking at a batch.
     * ==================================================================== */
    const CAP = 500;
    const toOpen = await this.tenant.query<any>(council,
      `SELECT p.id AS "propertyId", p.formatted_address AS "address", p.property_number AS "propertyNumber"
         FROM property.property p
        WHERE p.status='active'
          AND NOT EXISTS (SELECT 1 FROM property.rate_assessment ra WHERE ra.property_id=p.id AND ra.status='active')
        ORDER BY p.formatted_address LIMIT ${CAP}`);
    const toClose = await this.tenant.query<any>(council,
      `SELECT ra.id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address",
              p.status AS "propertyStatus", ra.balance
         FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
        WHERE ra.status='active' AND (p.id IS NULL OR p.status IN ('inactive','cancelled','historical'))
        ORDER BY ra.assessment_number LIMIT ${CAP}`);
    const [agg] = await this.tenant.query<any>(council,
      `SELECT (SELECT count(*) FROM property.property p
                WHERE p.status='active'
                  AND NOT EXISTS (SELECT 1 FROM property.rate_assessment ra WHERE ra.property_id=p.id AND ra.status='active'))::int AS "openTotal",
              (SELECT count(*) FROM property.rate_assessment ra
                 LEFT JOIN property.property p ON p.id=ra.property_id
                WHERE ra.status='active' AND (p.id IS NULL OR p.status IN ('inactive','cancelled','historical')))::int AS "closeTotal"`);
    const openCount = Number(agg?.openTotal || 0);
    const closeCount = Number(agg?.closeTotal || 0);
    return {
      toOpen, toClose,
      // Kept under the names the screen already reads, but now meaning what the
      // screen has always claimed they meant: the whole register, not the page.
      openCount, closeCount,
      openShown: toOpen.length, closeShown: toClose.length,
      cap: CAP,
      openTruncated: openCount > toOpen.length,
      closeTruncated: closeCount > toClose.length,
    };
  }
  /** Apply a reconciliation: open assessments for the given properties and close
   *  the given assessments. Closing is blocked if a balance is outstanding. */
  async applyReconcile(council: string, user: string | null, dto: { open?: string[]; close?: string[] }) {
    return this.tenant.withUser(council, user, async (c) => {
      let opened = 0, closed = 0; const blocked: string[] = [];
      for (const pid of dto.open || []) {
        const existing = (await c.query(`SELECT id FROM property.rate_assessment WHERE property_id=$1 AND status='active' LIMIT 1`, [pid])).rows[0];
        if (existing) continue;
        const num = (await c.query(`SELECT property.formatted_number('assessment', meta.next_sequence_value('RATE_ASSESSMENT_NUMBER')::text) AS v`)).rows[0].v;
        const val = (await c.query(`SELECT land_value FROM property.valuation WHERE property_id=$1 AND is_current ORDER BY created_at DESC LIMIT 1`, [pid])).rows[0];
        await c.query(
          `INSERT INTO property.rate_assessment (assessment_number, property_id, status, rateable_value, effective_date)
           VALUES ($1,$2,'active',$3,current_date)`, [num, pid, val?.land_value ?? null]);
        opened++;
      }
      for (const aid of dto.close || []) {
        const a = (await c.query(`SELECT balance, assessment_number FROM property.rate_assessment WHERE id=$1`, [aid])).rows[0];
        if (!a) continue;
        if (Math.abs(Number(a.balance)) > 0.005) { blocked.push(`${a.assessment_number} (balance ${Number(a.balance).toFixed(2)})`); continue; }
        await c.query(`UPDATE property.rate_assessment SET status='cancelled' WHERE id=$1`, [aid]);
        closed++;
      }
      return { opened, closed, blocked };
    });
  }
}

function bumpYearCode(code: string): string {
  const m = String(code).match(/^(\d{4})\/(\d{2})$/);
  if (!m) return code + '-next';
  const y1 = Number(m[1]) + 1; const y2 = (Number(m[2]) + 1) % 100;
  return `${y1}/${String(y2).padStart(2, '0')}`;
}

/** Resolve one rate rule per charge for an assessment's zone: prefer the
 *  zone-specific rule, else the category default (zone NULL). Rules that only
 *  exist for a different zone (no default) don't apply and are dropped. */
function resolveZoneConfigs(list: any[], zoneId: string | null): any[] {
  const byCharge: Record<string, { zone?: any; def?: any }> = {};
  for (const cfg of list) {
    const k = cfg.rate_charge_id; (byCharge[k] ||= {});
    if (cfg.rating_zone_id == null) byCharge[k].def = cfg;
    else if (zoneId && cfg.rating_zone_id === zoneId) byCharge[k].zone = cfg;
  }
  return Object.values(byCharge).map((x) => x.zone || x.def).filter(Boolean);
}

/** SQL interval string for a payment frequency. */
/** The instalments on the notice that are not due yet at $1, which an
 *  instalment plan must leave alone. */
const NOT_YET_DUE_SQL = `COALESCE((SELECT sum(ai.amount) FROM property.assessment_instalment ai
     JOIN property.financial_year fy ON fy.id = ai.financial_year_id AND fy.is_current
    WHERE ai.assessment_id = pa.assessment_id AND ai.due_date > $1::date), 0)`;

/** What one direct debit takes on its due date (crm-2026-11-05d).
 *    fixed        rates smoothing: the agreed amount, never more than is owed.
 *    instalments  what is owed now, leaving the instalments not yet due alone.
 *    annual       the whole balance. */
function ddDebit(r: { amount: any; balance: any; paymentPlan?: string | null; notYetDue?: any }): number {
  const bal = Math.max(0, Number(r.balance) || 0);
  if (r.paymentPlan === 'annual') return round2(bal);
  if (r.paymentPlan === 'instalments') return round2(Math.max(0, bal - Math.max(0, Number(r.notYetDue) || 0)));
  return round2(Math.min(Number(r.amount), bal));
}

function freqInterval(freq: string): string {
  return ({ weekly: '7 days', fortnightly: '14 days', monthly: '1 month', quarterly: '3 months', annual: '1 year' } as any)[freq] || '14 days';
}

/** Pluralise a noun for a count (handles the words used in delete guards). */
function plural(word: string, n: number): string {
  if (n === 1) return word;
  if (/y$/.test(word)) return word.replace(/y$/, 'ies');
  if (/(s|x|ch|sh)$/.test(word)) return word + 'es';
  return word + 's';
}
/** Join a list with commas and a final "and". */
function andList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function num(v: any): number | null { return v === '' || v == null ? null : Number(v); }
function num2(v: any): number | null { return v === '' || v == null ? null : Number(v); }

// ---- Hardship helpers -------------------------------------------------------
const HARDSHIP_RELIEF = ['payment_plan', 'extension', 'interest_waiver', 'interest_reduction', 'write_off', 'postponement', 'pension_concession', 'centrepay', 'valuation_relief', 'other'];
const HARDSHIP_STATUTE: Record<string, string> = { payment_plan: 's564 LGA 1993', extension: 's564 LGA 1993', interest_waiver: 's567 LGA 1993', interest_reduction: 's567 LGA 1993', write_off: 's567 LGA 1993 / Reg', postponement: 's585 LGA 1993', pension_concession: 's577/578 LGA 1993', centrepay: 'Centrepay', valuation_relief: 's601 LGA 1993', other: '' };
const HARDSHIP_STATUS = ['draft', 'applied', 'under_review', 'approved', 'declined', 'deferred', 'withdrawn'];
const FREQ_MULT: Record<string, number> = { weekly: 52, fortnightly: 26, monthly: 12, quarterly: 4, halfyearly: 2, annually: 1, yearly: 1, oneoff: 1 };
/** Annualise a list of {amount, frequency} items (frequency defaults to annually). */
function annualiseItems(items: any[], key: string): number {
  return round2((items || []).reduce((s: number, it: any) => s + (Number(it?.[key]) || 0) * (FREQ_MULT[it?.frequency] ?? 1), 0));
}
/** Sum a plain value field across a list of items. */
function sumItems(items: any[], key: string): number {
  return round2((items || []).reduce((s: number, it: any) => s + (Number(it?.[key]) || 0), 0));
}

/* =============================================================================
 * WHERE A RATING YEAR STANDS AGAINST THE CURRENT ONE.
 *
 * An assessment's balance is the CURRENT year's charges, the arrears carried
 * out of earlier years at End of financial year, and the ledger. Charges in any
 * other year are on the rates history but are not owed through the balance:
 *
 *   - an EARLIER year's debt is owed only through its arrears row, and that row
 *     is made once, when the year is closed. Charges written into a closed year
 *     afterwards showed on the history and were owed by nobody. Back-rating is
 *     Supplementary Rates' job: it raises the difference in the current year,
 *     saying which year it is for, and never writes into a closed year.
 *   - a LATER year's charges join the balance when that year becomes current.
 *
 * Both raise paths (one assessment, and the levy run) ask this before raising,
 * so an officer is told at the button rather than finding a $0 balance later.
 * ===========================================================================*/
async function yearStanding(c: { query: (q: string, p?: any[]) => Promise<any> }, financialYearId: string) {
  const r = (await c.query(
    `SELECT y.code, y.is_current, y.start_date, y.end_date,
            cur.code AS cur_code, cur.start_date AS cur_start, cur.end_date AS cur_end
       FROM property.financial_year y
       LEFT JOIN property.financial_year cur ON cur.is_current
      WHERE y.id=$1 LIMIT 1`, [financialYearId])).rows[0];
  if (!r) throw new NotFoundException('Financial year not found');
  if (!r.cur_code) throw new BadRequestException(
    'No rating year is marked as the current one, so nothing raised now would reach anybody\'s balance. Mark the current year under Rates Configuration, Rating years, first.');
  if (r.is_current) return { code: r.code as string, kind: 'current' as const, currentCode: r.cur_code as string };
  if (new Date(r.end_date) < new Date(r.cur_start)) return { code: r.code as string, kind: 'past' as const, currentCode: r.cur_code as string };
  return { code: r.code as string, kind: 'future' as const, currentCode: r.cur_code as string };
}

function refusePastYear(s: { code: string; kind: string; currentCode: string }) {
  if (s.kind !== 'past') return;
  throw new BadRequestException(
    `${s.code} is an earlier year than the current one (${s.currentCode}), so charges raised in it would show on the rates history but not on the balance, and nobody would be asked to pay them. To charge for an earlier year, use Supplementary Rates with the date the change took effect: it works out each year's difference and raises it in ${s.currentCode}.`);
}

function futureYearNote(s: { code: string; kind: string; currentCode: string }): string | null {
  return s.kind === 'future'
    ? `These charges are for ${s.code}. The current year is ${s.currentCode}, so they join the balance, and the resident app, when ${s.code} becomes the current year at End of financial year.`
    : null;
}
