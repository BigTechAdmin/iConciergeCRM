import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { BrandService } from '../brand/brand.service';
import { printTheme, printButton } from '../common/print-theme';
import { RegisterCount } from '../common/register-cap';
import { DcAgreementsService } from './dc-agreements.service';
import { isUuid, isYmd, todayYmd, esc as escH, money as moneyH } from './dc-common';

import { round2 } from '../common/money';
/* =============================================================================
 * ContributionsService — the NSW developer-contributions register (s7.11 / s7.12).
 *
 * Contribution PLANS hold a schedule of RATES (per dwelling / per lot / per m² /
 * % of cost / fixed). A contribution is LEVIED against a determined development
 * application from a rate; receipting it posts the income to the GL (Dr Cash at
 * Bank, Cr the plan's contribution-income account) so the money reconciles to the
 * ledger. EXPENDITURE draws the plan down on the works it funds. The register
 * reports each plan's restricted balance = received − spent.
 * ===========================================================================*/

/* The row ceiling the levy register applies, named once so the list read and the
   count endpoint beside it cannot drift apart. */
const LEVIES_CAP = 500;

// Format a DATE column (node-pg returns a JS Date) as YYYY-MM-DD for SQL params.
const ymd = (d: any): string => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

@Injectable()
export class ContributionsService {
  constructor(
    private readonly tenant: TenantService,
    private readonly finance: FinanceService,
    private readonly brand: BrandService,
    private readonly agreements: DcAgreementsService,
  ) {}

  // ---- Plans ----------------------------------------------------------------
  async listPlans(council: string) {
    return this.tenant.query(council,
      `SELECT p.id, p.code, p.name, p.plan_type AS "planType", p.adopted_date AS "adoptedDate",
              p.income_account_code AS "incomeAccountCode", p.is_active AS "isActive",
              p.catchment, p.reserve_account_code AS "reserveAccountCode", p.expenditure_account_code AS "expenditureAccountCode",
              p.expected_spend_years AS "expectedSpendYears",
              COALESCE((SELECT sum(amount) FROM property.contribution_levy l WHERE l.plan_id=p.id AND l.status='paid'),0) AS received,
              COALESCE((SELECT sum(amount) FROM property.contribution_levy l WHERE l.plan_id=p.id AND l.status='outstanding'),0) AS outstanding,
              COALESCE((SELECT sum(amount) FROM property.contribution_expenditure e WHERE e.plan_id=p.id),0) AS spent
         FROM property.contribution_plan p ORDER BY p.is_active DESC, p.code`);
  }
  /** One plan, with WHERE IT STANDS beside its rates and its works. The
   *  position is the figure a council is asked for and could not produce. */
  async getPlan(council: string, id: string) {
    const p = (await this.tenant.query<any>(council,
      `SELECT p.*, p.plan_type AS "planType", p.adopted_date AS "adoptedDate", p.income_account_code AS "incomeAccountCode", p.is_active AS "isActive",
              p.reserve_account_code AS "reserveAccountCode", p.expenditure_account_code AS "expenditureAccountCode",
              p.expected_spend_years AS "expectedSpendYears"
         FROM property.contribution_plan p WHERE p.id=$1`, [id]))[0];
    if (!p) throw new NotFoundException('Contribution plan not found');
    p.rates = await this.tenant.query(council,
      `SELECT id, code, description, basis, amount, unit_label AS "unitLabel", is_active AS "isActive", sort_order AS "sortOrder"
         FROM property.contribution_rate WHERE plan_id=$1 ORDER BY sort_order, code`, [id]);
    p.expenditure = await this.tenant.query(council,
      `SELECT id, description, amount, spent_date AS "spentDate", reference FROM property.contribution_expenditure WHERE plan_id=$1 ORDER BY spent_date DESC`, [id]);
    const totals = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(amount) FILTER (WHERE status='paid'),0) AS received,
              COALESCE(sum(amount) FILTER (WHERE status='outstanding'),0) AS outstanding,
              COALESCE(sum(amount) FILTER (WHERE status='waived'),0) AS waived
         FROM property.contribution_levy WHERE plan_id=$1`, [id]))[0];
    const spent = Number((await this.tenant.query<any>(council, `SELECT COALESCE(sum(amount),0) AS s FROM property.contribution_expenditure WHERE plan_id=$1`, [id]))[0].s);
    p.received = round2(Number(totals.received));
    p.outstanding = round2(Number(totals.outstanding));
    p.waived = round2(Number(totals.waived));
    p.spent = round2(spent);
    p.balance = round2(p.received - spent);   // restricted funds held and unspent
    /* AND WHERE IT STANDS, through the one function the whole module asks. The
       screen used to show the balance and the works list side by side and leave
       an officer to subtract one from the other in their head, which is how a
       plan that is four million short looks like a plan with two million in the
       bank. */
    p.position = await this.planPosition(council, id);
    p.worksInKind = await this.wikList(council, { planId: id });
    return p;
  }
  async savePlan(council: string, user: string | null, dto: any) {
    if (!dto.code) throw new BadRequestException('A plan needs a code');
    if (!dto.name) throw new BadRequestException('A plan needs a name');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.contribution_plan SET name=$2, plan_type=$3, adopted_date=$4, description=$5,
             income_account_code=$6, is_active=$7, updated_by=$8, catchment=$9, reserve_account_code=$10,
             expenditure_account_code=$11, expected_spend_years=$12 WHERE id=$1`,
          [dto.id, dto.name, dto.planType || 's7.11', dto.adoptedDate || null, dto.description || null,
           dto.incomeAccountCode || '4500', dto.isActive !== false, user, String(dto.catchment || '').trim() || null,
           String(dto.reserveAccountCode || '').trim() || null, String(dto.expenditureAccountCode || '').trim() || null,
           Number(dto.expectedSpendYears) > 0 ? Math.round(Number(dto.expectedSpendYears)) : null]);
        if (!r.rowCount) throw new NotFoundException('Plan not found');
        return { id: dto.id };
      }
      const dup = (await c.query(`SELECT id FROM property.contribution_plan WHERE code=$1`, [dto.code])).rows[0];
      if (dup) throw new BadRequestException('A plan with that code already exists');
      const r = await c.query(
        `INSERT INTO property.contribution_plan (code, name, plan_type, adopted_date, description, income_account_code, is_active, created_by, updated_by,
                catchment, reserve_account_code, expenditure_account_code, expected_spend_years)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11,$12) RETURNING id`,
        [dto.code, dto.name, dto.planType || 's7.11', dto.adoptedDate || null, dto.description || null, dto.incomeAccountCode || '4500', dto.isActive !== false, user,
         String(dto.catchment || '').trim() || null, String(dto.reserveAccountCode || '').trim() || null,
         String(dto.expenditureAccountCode || '').trim() || null, Number(dto.expectedSpendYears) > 0 ? Math.round(Number(dto.expectedSpendYears)) : null]);
      return { id: r.rows[0].id };
    });
  }
  /* ---- A RATE WITH NO CODE WAS A 500 -------------------------------------
   * `contribution_rate.code` is `text NOT NULL` with no default, and this
   * method passed `dto.code || null` into it. Its own validation requires only
   * a description, so the author plainly intended the code to be optional, and
   * leaving it out produced "Something went wrong. Please try again" from the
   * generic 500 handler. "Please try again" guarantees an identical second
   * failure, and the officer has no way to learn that the empty Code box is
   * the problem.
   *
   * Derived rather than demanded, because the product already does that in
   * three other places (the range's notification templates and promotions, and
   * the fee catalogue): a code is a handle, and a handle can be made from the
   * description. It is still refused by name in the one case where it cannot
   * be, which is a description with no letters or digits in it at all. The
   * code matters because it is what a rate is quoted by on a levy and on the
   * s7.11 certificate, so a derived one is better than none and far better
   * than a crash.
   * ====================================================================== */
  private static rateCode(dto: any): string {
    const given = String(dto.code ?? '').trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    if (given) return given.slice(0, 40);
    const derived = String(dto.description ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!derived) throw new BadRequestException('A rate needs a code, or a description with at least one letter or number in it to make one from.');
    return derived.slice(0, 40);
  }

  async saveRate(council: string, user: string | null, planId: string, dto: any) {
    if (!dto.description) throw new BadRequestException('A rate needs a description');
    const code = ContributionsService.rateCode(dto);
    return this.tenant.withUser(council, user, async (c) => {
      const plan = (await c.query(`SELECT id FROM property.contribution_plan WHERE id=$1`, [planId])).rows[0];
      if (!plan) throw new NotFoundException('Plan not found');
      const basis = ['per_dwelling', 'per_lot', 'per_m2', 'percent_cost', 'fixed'].includes(dto.basis) ? dto.basis : 'fixed';
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.contribution_rate SET code=$2, description=$3, basis=$4, amount=$5, unit_label=$6, is_active=$7, sort_order=$8 WHERE id=$1 AND plan_id=$9`,
          [dto.id, code, dto.description, basis, Number(dto.amount || 0), dto.unitLabel || null, dto.isActive !== false, Number(dto.sortOrder ?? 100), planId]);
        if (!r.rowCount) throw new NotFoundException('Rate not found');
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.contribution_rate (plan_id, code, description, basis, amount, unit_label, is_active, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [planId, code, dto.description, basis, Number(dto.amount || 0), dto.unitLabel || null, dto.isActive !== false, Number(dto.sortOrder ?? 100)]);
      return { id: r.rows[0].id };
    });
  }
  async removeRate(council: string, user: string | null, rateId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.contribution_rate WHERE id=$1`, [rateId]);
      if (!r.rowCount) throw new NotFoundException('Rate not found');
      return { removed: rateId };
    });
  }

  // ---- Levies ---------------------------------------------------------------
  /** Compute a contribution amount from a rate + the application's figures. */
  private amountFor(basis: string, rateAmount: number, quantity: number, estimatedCost: number) {
    if (basis === 'percent_cost') return round2((Number(rateAmount) / 100) * Number(estimatedCost || 0));
    if (basis === 'fixed') return round2(Number(rateAmount));
    return round2(Number(rateAmount) * Number(quantity || 0));
  }

  /** Levy a contribution against a (usually determined) application. */
  async levy(council: string, user: string | null, applicationId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const app = (await c.query(`SELECT id, estimated_cost, number_of_dwellings, number_of_lots FROM property.da_application WHERE id=$1`, [applicationId])).rows[0];
      if (!app) throw new NotFoundException('Application not found');
      let planId = dto.planId, rateId = dto.rateId || null, basis = 'fixed', unitAmount = Number(dto.unitAmount || 0), quantity = Number(dto.quantity ?? 1), description = dto.description;
      if (rateId) {
        const rate = (await c.query(`SELECT r.*, p.id AS plan_id FROM property.contribution_rate r JOIN property.contribution_plan p ON p.id=r.plan_id WHERE r.id=$1`, [rateId])).rows[0];
        if (!rate) throw new NotFoundException('Rate not found');
        planId = rate.plan_id; basis = rate.basis; unitAmount = Number(rate.amount);
        if (dto.quantity == null) quantity = basis === 'per_lot' ? Number(app.number_of_lots || 1) : Number(app.number_of_dwellings || 1);
        if (!description) description = rate.description + (basis === 'per_dwelling' || basis === 'per_lot' ? ` (${quantity} ${basis === 'per_lot' ? 'lot' : 'dwelling'}${quantity === 1 ? '' : 's'})` : '');
      }
      if (!planId) throw new BadRequestException('Choose a contribution plan or rate');
      if (!description) throw new BadRequestException('A levy needs a description');
      const amount = dto.amount != null ? round2(Number(dto.amount)) : this.amountFor(basis, unitAmount, quantity, Number(app.estimated_cost));
      /* A PLANNING AGREEMENT CAN EXCLUDE THIS PLAN on this application, and a levy
         raised regardless is money the council agreed not to ask for. Refused
         with the agreement named, unless the officer says the levy is right. */
      const [pa] = (await c.query(
        `SELECT a.id, a.reference, x.treatment FROM property.planning_agreement_application aa
           JOIN property.planning_agreement a ON a.id=aa.agreement_id AND a.status NOT IN ('terminated','discharged')
           JOIN property.planning_agreement_plan x ON x.agreement_id=a.id AND x.plan_id=$2
          WHERE aa.application_id=$1 ORDER BY CASE x.treatment WHEN 'excluded' THEN 0 WHEN 'offset' THEN 1 ELSE 2 END LIMIT 1`, [applicationId, planId])).rows;
      if (pa?.treatment === 'excluded' && dto.overrideAgreement !== true) {
        throw new BadRequestException(`Planning agreement ${pa.reference} excludes this plan on this application, so no levy is raised under it. If the levy is right anyway, raise it again and confirm the agreement does not apply.`);
      }
      const trig = ['construction_certificate', 'occupation_certificate', 'subdivision_certificate', 'by_date', 'on_consent'].includes(dto.dueTrigger) ? dto.dueTrigger : 'construction_certificate';
      const levyNumber = (await c.query(`SELECT meta.next_sequence_value('CONTRIB_LEVY_NUMBER') AS v`)).rows[0].v;
      const land = (await c.query(
        `SELECT a.property_id,
                COALESCE((SELECT parcel_id FROM property.da_application_property WHERE application_id=a.id AND parcel_id IS NOT NULL LIMIT 1),
                         (SELECT pp.parcel_id FROM property.property_parcel pp WHERE pp.property_id=a.property_id ORDER BY (pp.relationship='primary') DESC LIMIT 1)) AS parcel_id
           FROM property.da_application a WHERE a.id=$1`, [applicationId])).rows[0] || {};
      const consent = (await c.query(`SELECT COALESCE(consent_date, determination_date) AS d FROM property.da_application WHERE id=$1`, [applicationId])).rows[0]?.d;
      const dueDate = trig === 'by_date' ? (dto.dueDate || null) : trig === 'on_consent' ? (consent ? ymd(consent) : (dto.leviedDate || null)) : null;
      /* A certificate already issued on this consent sets the due date now. */
      const ev = ['construction_certificate', 'occupation_certificate', 'subdivision_certificate'].includes(trig)
        ? (await c.query(`SELECT min(event_date) AS d FROM property.contribution_trigger_event WHERE application_id=$1 AND event_type=$2`, [applicationId, trig])).rows[0]?.d : null;
      const r = await c.query(
        `INSERT INTO property.contribution_levy (application_id, plan_id, rate_id, description, basis, quantity, unit_amount, amount, status, levied_date, created_by, updated_by,
                levy_number, pay_reference, property_id, parcel_id, project_id, agreement_id, due_trigger, due_date, condition_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'outstanding',COALESCE($10::date, current_date),$9,$9,$11,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
        [applicationId, planId, rateId, description, basis, quantity, unitAmount, amount, user, dto.leviedDate || null,
         levyNumber, dto.propertyId || land.property_id || null, dto.parcelId || land.parcel_id || null,
         /^[0-9a-f-]{36}$/i.test(String(dto.projectId || '')) ? dto.projectId : null, pa?.id || null, trig,
         dueDate || (ev ? ymd(ev) : null), /^[0-9a-f-]{36}$/i.test(String(dto.conditionId || '')) ? dto.conditionId : null]);
      return { id: r.rows[0].id, amount, levyNumber, payReference: levyNumber, agreementTreatment: pa?.treatment || null, agreementReference: pa?.reference || null };
    });
  }
  listByApplication(council: string, applicationId: string) {
    return this.tenant.query(council,
      `SELECT l.id, l.description, l.basis, l.quantity, l.unit_amount AS "unitAmount", l.amount, l.status,
              l.levied_date AS "leviedDate", l.paid_date AS "paidDate", p.code AS "planCode", p.name AS "planName"
         FROM property.contribution_levy l JOIN property.contribution_plan p ON p.id=l.plan_id
        WHERE l.application_id=$1 ORDER BY l.created_at`, [applicationId]);
  }
  /**
   * One predicate for the levy register and the count beside it.
   *
   * Shared rather than copied so the totals in the heading can never be totals of
   * a different set from the rows underneath. `q` reaches the application number
   * through the `da_application` join, which is why the count below repeats both
   * joins instead of counting the bare levy table.
   */
  private leviesWhere(opts: { status?: string; planId?: string; q?: string }) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`l.status=$${params.length}`); }
    if (opts.planId) { params.push(opts.planId); where.push(`l.plan_id=$${params.length}`); }
    if (opts.q) { params.push(`%${opts.q}%`); where.push(`(l.description ILIKE $${params.length} OR a.application_number ILIKE $${params.length} OR l.levy_number ILIKE $${params.length})`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  listLevies(council: string, opts: { status?: string; planId?: string; q?: string } = {}) {
    const { wsql, params } = this.leviesWhere(opts);
    return this.tenant.query(council,
      `SELECT l.id, l.description, l.amount, l.status, l.levied_date AS "leviedDate", l.paid_date AS "paidDate",
              l.application_id AS "applicationId", a.application_number AS "applicationNumber",
              l.levy_number AS "levyNumber", l.pay_reference AS "payReference", l.due_date AS "dueDate", l.due_trigger AS "dueTrigger",
              l.t1_receipt_number AS "t1ReceiptNumber", l.paid_amount AS "paidAmount",
              p.code AS "planCode", p.name AS "planName"
         FROM property.contribution_levy l
         JOIN property.contribution_plan p ON p.id=l.plan_id
         LEFT JOIN property.da_application a ON a.id=l.application_id
        ${wsql} ORDER BY l.levied_date DESC, l.created_at DESC LIMIT ${LEVIES_CAP}`, params);
  }

  /**
   * How many contribution levies the filters really match, and how much was
   * levied and is still outstanding across all of them, against the 500 the
   * register shows.
   *
   * A s7.11 levy is raised on a development application at consent, and a council
   * that determines a couple of thousand applications a year raises more than one
   * levy on many of them, so a few years of trading puts this register past 500
   * permanently. Two things went wrong at that point and the second is worse.
   *
   * An officer chasing whether a particular application's contribution had been
   * receipted typed the application number into the column filter and was told it
   * had never been levied. That is a developer being allowed to proceed without
   * paying, and it is not recoverable once the certificate issues.
   *
   * And this is restricted money. A contributions plan must account for what was
   * levied, what was collected and what is still owing under it, and those figures
   * go in the annual statements. Summing them over the visible 500 of 2,000 levies
   * is not an estimate - it is a misstatement about restricted funds, which is the
   * kind an auditor writes up. Both totals are therefore computed in the database
   * over the whole filtered set.
   */
  async leviesCount(council: string, opts: { status?: string; planId?: string; q?: string } = {}): Promise<RegisterCount & { totalLevied: number; totalOutstanding: number }> {
    const { wsql, params } = this.leviesWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(l.amount),0) AS levied,
              COALESCE(sum(l.amount) FILTER (WHERE l.status='outstanding'),0) AS outstanding
         FROM property.contribution_levy l
         JOIN property.contribution_plan p ON p.id=l.plan_id
         LEFT JOIN property.da_application a ON a.id=l.application_id
        ${wsql}`, params);
    return {
      total: Number(r?.n || 0), cap: LEVIES_CAP,
      totalLevied: round2(Number(r?.levied || 0)),
      totalOutstanding: round2(Number(r?.outstanding || 0)),
    };
  }
  /** Receipt a levy: mark paid and post the income to the GL (restricted). */
  /** The index factor between two dates (latest published index ≤ each date).
   *  Returns 1 when the series is empty or the dates fall in the same period. */
  private async indexFactor(c: any, fromDate: string, toDate: string): Promise<number> {
    const at = async (d: string) => Number((await c.query(
      `SELECT index_value FROM property.contribution_index WHERE period_date <= $1 ORDER BY period_date DESC LIMIT 1`, [d])).rows[0]?.index_value || 0);
    const [f, t] = await Promise.all([at(fromDate), at(toDate)]);
    if (!f || !t) return 1;
    return round2(t / f * 1e6) / 1e6;   // keep six-figure precision
  }

  /** The current indexed payable of an outstanding levy, as at a date (today by default). */
  async currentPayable(council: string, levyId: string, asAt?: string) {
    const levy = (await this.tenant.query<any>(council, `SELECT amount, levied_date FROM property.contribution_levy WHERE id=$1`, [levyId]))[0];
    if (!levy) throw new NotFoundException('Levy not found');
    const to = asAt || new Date().toISOString().slice(0, 10);
    const f = await this.indexFactorQ(council, ymd(levy.levied_date), to);
    return { base: round2(Number(levy.amount)), indexFactor: f, payable: round2(Number(levy.amount) * f), asAt: to };
  }
  private async indexFactorQ(council: string, fromDate: string, toDate: string): Promise<number> {
    const at = async (d: string) => Number((await this.tenant.query<any>(council,
      `SELECT index_value FROM property.contribution_index WHERE period_date <= $1 ORDER BY period_date DESC LIMIT 1`, [d]))[0]?.index_value || 0);
    const [f, t] = await Promise.all([at(fromDate), at(toDate)]);
    if (!f || !t) return 1;
    return round2(t / f * 1e6) / 1e6;
  }

  async payLevy(council: string, user: string | null, levyId: string, dto: { paidDate?: string } = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const levy = (await c.query(
        `SELECT l.*, p.income_account_code, p.code AS plan_code, a.application_number
           FROM property.contribution_levy l JOIN property.contribution_plan p ON p.id=l.plan_id
           LEFT JOIN property.da_application a ON a.id=l.application_id WHERE l.id=$1`, [levyId])).rows[0];
      if (!levy) throw new NotFoundException('Levy not found');
      if (levy.status !== 'outstanding') throw new BadRequestException('This contribution is not outstanding.');
      const base = round2(Number(levy.amount));
      // Index the payable between the levy (consent) date and the payment date.
      const paidDate = dto.paidDate || new Date().toISOString().slice(0, 10);
      const factor = await this.indexFactor(c, ymd(levy.levied_date), paidDate);
      const amount = round2(base * factor);
      let journalId: string | null = null;
      if (amount > 0) {
        const j = await this.finance.postSubledgerJournal(c, user, {
          date: dto.paidDate || undefined,
          narration: `Developer contribution — ${levy.plan_code}${levy.application_number ? ' — ' + levy.application_number : ''} — ${levy.description}${factor !== 1 ? ` (indexed ×${factor})` : ''}`.slice(0, 200),
          source: 'contributions',
          lines: [
            { accountCode: '1100', debit: amount, credit: 0 },
            { accountCode: levy.income_account_code || '4500', debit: 0, credit: amount },
          ],
        });
        journalId = j?.id || null;
      }
      await c.query(`UPDATE property.contribution_levy SET status='paid', paid_date=COALESCE($2,current_date), index_factor=$5, paid_amount=$6, journal_id=$3, updated_by=$4 WHERE id=$1`,
        [levyId, dto.paidDate || null, journalId, user, factor, amount]);
      return { id: levyId, status: 'paid', base, indexFactor: factor, paidAmount: amount };
    });
  }
  async waiveLevy(council: string, user: string | null, levyId: string, dto: { reason?: string } = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.contribution_levy SET status='waived', waiver_reason=$2, updated_by=$3 WHERE id=$1 AND status='outstanding'`,
        [levyId, dto.reason || null, user]);
      if (!r.rowCount) throw new BadRequestException('Only an outstanding contribution can be waived.');
      return { id: levyId, status: 'waived' };
    });
  }
  async removeLevy(council: string, user: string | null, levyId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const levy = (await c.query(`SELECT status FROM property.contribution_levy WHERE id=$1`, [levyId])).rows[0];
      if (!levy) throw new NotFoundException('Levy not found');
      if (levy.status === 'paid') throw new BadRequestException('A receipted contribution cannot be removed.');
      await c.query(`DELETE FROM property.contribution_levy WHERE id=$1`, [levyId]);
      return { removed: levyId };
    });
  }

  // ---- Works schedule (the plan's works program) ----------------------------
  /* THE STATUSES A SCHEDULE NEEDS, and 'commenced' is the one that was missing.
     A works schedule distinguishes a work nobody has started from one that is
     being built, because the second cannot be re-programmed and the first can,
     and 'in_progress' is kept as an alias so a council that has been using it
     keeps its rows. 'abandoned' is the honest end for a work a council has
     decided not to build: it comes out of the committed figure without
     pretending it was finished. */
  private readonly WORK_STATUS = new Set([
    'planned', 'programmed', 'commenced', 'in_progress', 'completed', 'deferred', 'abandoned',
  ]);
  private readonly YEAR_RE = /^[0-9]{4}\/[0-9]{2}$/;
  async listWorks(council: string, planId: string) {
    return this.tenant.query(council,
      `SELECT w.id, w.work_ref AS "workRef", w.description, w.category, w.estimated_cost AS "estimatedCost",
              w.contribution_funded AS "contributionFunded", w.other_funding AS "otherFunding",
              w.expected_year AS "expectedYear", w.status, w.actual_cost AS "actualCost", w.notes,
              w.sort_order AS "sortOrder",
              w.programme_year AS "programmeYear", w.revised_year AS "revisedYear",
              w.revised_reason AS "revisedReason", w.revised_at AS "revisedAt",
              w.revised_by_name AS "revisedByName",
              /* THE YEAR THE WORK IS ACTUALLY IN, which is the revised one where
                 there is one. Served as its own field so a screen does not have
                 to work the precedence out, and so the two can be shown side by
                 side where a work has slipped. */
              COALESCE(w.revised_year, w.programme_year) AS "currentYear",
              w.apportionment_pct AS "apportionmentPct", w.nexus,
              w.asset_id AS "assetId", a.asset_number AS "assetNumber", a.name AS "assetName",
              w.commenced_on AS "commencedOn", w.completed_on AS "completedOn", w.priority,
              COALESCE((SELECT sum(e.amount) FROM property.contribution_expenditure e WHERE e.work_id=w.id),0) AS "spentToDate",
              /* AND WHAT A DEVELOPER BUILT INSTEAD OF PAYING. A work delivered in
                 kind is done and cost the council nothing, and a schedule that
                 showed it as unspent would read as a work nobody had started. */
              COALESCE((SELECT sum(k.accepted_value) FROM property.contribution_wik k
                         WHERE k.work_id = w.id AND k.status = 'accepted'),0) AS "deliveredInKind"
         FROM property.contribution_work w
         LEFT JOIN property.asset a ON a.id = w.asset_id
        WHERE w.plan_id=$1
        ORDER BY COALESCE(w.revised_year, w.programme_year) NULLS LAST, w.priority NULLS LAST,
                 w.sort_order, w.description`, [planId]);
  }

  // =========================================================================
  // WHERE A PLAN STANDS, AND WHETHER ITS SCHEDULE CAN BE DELIVERED
  // =========================================================================
  /**
   * The figure a council is asked for and could not produce.
   *
   * It goes through `property.contribution_plan_position`, which is a function
   * rather than four queries in this file, so that the plan screen, the annual
   * statement, the worklist and the developer's own screen cannot answer
   * differently. What this method adds on top is the JUDGEMENT: whether the
   * works schedule can be funded, and for how long the money has been sitting.
   */
  async planPosition(council: string, planId: string) {
    /* NAMED COLUMN BY COLUMN RATHER THAN `SELECT *`, and three of them aliased.
       A function returns its columns in the database's own spelling, and a
       `SELECT *` hands every one of them straight to the browser, so this read
       was answering with `delivered_in_kind`, `works_open` and `works_completed`
       beside the camel-cased names the rest of the API uses. Two things went
       wrong with that and the first is the worse: the service read
       `pos.deliveredInKind`, which was never there, and the `?? 0` beside it
       turned the absence into a confident NOUGHT — so every plan screen, every
       worklist row and every annual statement told a council it had accepted no
       works in kind, however many it had credited. The second is that a client
       was being offered the same field under two names at once, which is what
       db/apishapetest.js exists to stop. */
    const [pos] = await this.tenant.query<any>(council,
      `SELECT received, interest, spent, held, outstanding, committed, uncommitted,
              delivered_in_kind AS "deliveredInKind",
              works_open       AS "worksOpen",
              works_completed  AS "worksCompleted"
         FROM property.contribution_plan_position($1)`, [planId]);
    const [s] = await this.tenant.query<any>(council,
      `SELECT funds_held_warn_years AS "fundsHeldWarnYears",
              programme_horizon_years AS "programmeHorizonYears",
              warn_on_shortfall AS "warnOnShortfall"
         FROM property.contribution_settings WHERE id = 1`);
    const [age] = await this.tenant.query<any>(council,
      `SELECT min(l.paid_date) AS "oldestReceipt",
              max(e.spent_date) AS "lastSpend"
         FROM property.contribution_levy l
         FULL JOIN property.contribution_expenditure e ON e.plan_id = l.plan_id
        WHERE COALESCE(l.plan_id, e.plan_id) = $1 AND (l.status = 'paid' OR l.id IS NULL)`, [planId]);
    const held = round2(pos?.held ?? 0);
    const committed = round2(pos?.committed ?? 0);
    const outstanding = round2(pos?.outstanding ?? 0);
    /* THE SHORTFALL IS AGAINST MONEY HELD PLUS MONEY STILL OWED, not against
       money held alone. A plan with two million in the bank and three million
       levied on consents that have not yet been paid is not short: it is
       waiting. A product that ignored the outstanding levies would have told a
       council its plan was undeliverable when it was merely unpaid. */
    const fundable = round2(held + outstanding);
    const shortfall = round2(Math.max(0, committed - fundable));
    const years = age?.oldestReceipt
      ? Math.floor((Date.now() - new Date(age.oldestReceipt).getTime()) / (365.25 * 86400000))
      : null;
    const warnYears = Number(s?.fundsHeldWarnYears ?? 5);
    return {
      planId, ...pos,
      held, committed, outstanding, fundable, shortfall,
      uncommitted: round2(pos?.uncommitted ?? 0),
      /* Aliased in the query above, which is where the fix belongs: this read
         is the one the whole module's headline figure comes out of, and it was
         answering nought. */
      deliveredInKind: round2(pos?.deliveredInKind ?? 0),
      oldestReceipt: age?.oldestReceipt || null,
      lastSpend: age?.lastSpend || null,
      heldYears: years,
      /* THE TWO SENTENCES A COUNCIL IS ASKED FOR, written here rather than on
         the screen so the annual statement and the plan screen say the same
         thing. */
      shortfallNote: !s || s.warnOnShortfall === false || shortfall <= 0
        ? null
        : `This plan's works schedule commits ${committed} and the plan can fund ${fundable} `
          + `(${held} held and ${outstanding} levied and not yet paid). IT IS SHORT BY ${shortfall}. A schedule `
          + 'larger than the plan can fund is not an error in this product: it is a plan that cannot be delivered '
          + 'as written, and the answer is a decision of the council, either to re-programme the works, to fund '
          + 'the difference from somewhere else, or to amend the plan.',
      heldNote: years !== null && years >= warnYears && held > 0
        ? `The oldest contribution still held by this plan was received ${years} years ago, and this council asks `
          + `about anything held longer than ${warnYears}. Money collected for a purpose and not spent on it is the `
          + 'question a council is least able to answer after a decade, and the only answers are to programme the '
          + 'work, to amend the plan, or to refund.'
        : (held > 0 && (pos?.worksOpen ?? 0) === 0
          ? `This plan holds ${held} and has NO WORKS PROGRAMMED against it at all. There is nothing for the money `
            + 'to be spent on, which is the position a council is asked about and cannot explain.'
          : null),
    };
  }
  /**
   * A work in the schedule.
   *
   * ================== WHAT A SCHEDULE NEEDS THAT A LIST DOES NOT ============
   *
   * A PROGRAMME YEAR, in a shape that can be sorted. It used to be
   * `expected_year` as free text, so one council's schedule held "next year",
   * "27/28" and "FY28" and could not be totalled by year, sorted, or compared
   * with the schedule adopted three years earlier.
   *
   * AND A REVISION THAT KEEPS THE ORIGINAL. A work slipping from one year to the
   * next is the single most asked-about fact in contributions, and overwriting
   * the year loses it. So a revision is its own act: it needs A REASON and it
   * records who made it and when, and the original year stays where it was.
   *
   * THE APPORTIONMENT AND THE NEXUS ARE THE COUNCIL'S, and both are optional
   * here and empty on every row that already exists, because a work in a plan is
   * usually not wholly attributable to the development the plan covers and only
   * the adopted plan knows the split.
   */
  async saveWork(council: string, user: string | null, planId: string, dto: any,
                 officerName?: string | null) {
    if (!dto.description) throw new BadRequestException('A work item needs a description');
    const status = this.WORK_STATUS.has(dto.status) ? dto.status : 'planned';
    const year = dto.programmeYear === undefined ? undefined : (String(dto.programmeYear || '').trim() || null);
    if (year && !this.YEAR_RE.test(year)) {
      throw new BadRequestException(
        'The programme year is written as a financial year, 2027/28. It is checked because a schedule whose years '
        + 'are typed as "next year", "27/28" and "FY28" cannot be sorted, totalled by year, or compared with the '
        + 'schedule the council adopted three years ago.');
    }
    const revised = dto.revisedYear === undefined ? undefined : (String(dto.revisedYear || '').trim() || null);
    if (revised) {
      if (!this.YEAR_RE.test(revised)) {
        throw new BadRequestException('The revised year is written as a financial year, 2027/28.');
      }
      if (!String(dto.revisedReason || '').trim()) {
        throw new BadRequestException(
          'Give the reason the work has been re-programmed. A work moving from one year to the next is the thing a '
          + 'council is asked about most often about its contributions plan, and "deferred, no reason recorded" is '
          + 'the answer that ends up in the local paper.');
      }
      if (!officerName) {
        throw new BadRequestException('Re-programming a work records who did it, so your account needs a name on it.');
      }
    }
    const pct = dto.apportionmentPct === undefined ? undefined
      : (dto.apportionmentPct === null || dto.apportionmentPct === '' ? null : Number(dto.apportionmentPct));
    if (pct !== undefined && pct !== null && !(pct > 0 && pct <= 100)) {
      throw new BadRequestException(
        'The share of the work the contributions carry is a percentage between 0 and 100. A work wholly funded by '
        + 'the plan is 100; a road that also serves the existing town is whatever the adopted plan says.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const plan = (await c.query(`SELECT id FROM property.contribution_plan WHERE id=$1`, [planId])).rows[0];
      if (!plan) throw new NotFoundException('Plan not found');
      if (dto.id) {
        const [before] = (await c.query(
          `SELECT programme_year, revised_year, status FROM property.contribution_work
            WHERE id = $1 AND plan_id = $2 FOR UPDATE`, [dto.id, planId])).rows;
        if (!before) throw new NotFoundException('Work item not found');
        const movingTo = revised !== undefined ? revised : before.revised_year;
        const r = await c.query(
          `UPDATE property.contribution_work SET work_ref=$2, description=$3, category=$4, estimated_cost=$5,
                  contribution_funded=$6, other_funding=$7, expected_year=$8, status=$9, actual_cost=$10,
                  notes=$11, sort_order=$12,
                  programme_year = CASE WHEN $14::boolean THEN $15 ELSE programme_year END,
                  revised_year = CASE WHEN $16::boolean THEN $17 ELSE revised_year END,
                  revised_reason = CASE WHEN $16::boolean
                    THEN (CASE WHEN $17 IS NULL THEN NULL ELSE $18 END) ELSE revised_reason END,
                  revised_at = CASE WHEN $16::boolean
                    THEN (CASE WHEN $17 IS NULL THEN NULL ELSE now() END) ELSE revised_at END,
                  revised_by_name = CASE WHEN $16::boolean
                    THEN (CASE WHEN $17 IS NULL THEN NULL ELSE $19 END) ELSE revised_by_name END,
                  apportionment_pct = CASE WHEN $20::boolean THEN $21::numeric ELSE apportionment_pct END,
                  nexus = CASE WHEN $22::boolean THEN $23 ELSE nexus END,
                  asset_id = CASE WHEN $24::boolean THEN $25::uuid ELSE asset_id END,
                  commenced_on = CASE WHEN $26::boolean THEN $27::date ELSE commenced_on END,
                  completed_on = CASE WHEN $28::boolean THEN $29::date ELSE completed_on END,
                  priority = CASE WHEN $30::boolean THEN $31::int ELSE priority END,
                  updated_at=now()
            WHERE id=$1 AND plan_id=$13 RETURNING id`,
          [dto.id, dto.workRef || null, dto.description, dto.category || null, Number(dto.estimatedCost || 0),
           Number(dto.contributionFunded || 0), Number(dto.otherFunding || 0), dto.expectedYear || null, status,
           Number(dto.actualCost || 0), dto.notes || null, Number(dto.sortOrder ?? 100), planId,
           year !== undefined, year ?? null,
           revised !== undefined, revised ?? null,
           String(dto.revisedReason || '').trim() || null, officerName || null,
           pct !== undefined, pct ?? null,
           dto.nexus !== undefined, String(dto.nexus || '').trim() || null,
           dto.assetId !== undefined, dto.assetId || null,
           dto.commencedOn !== undefined, String(dto.commencedOn || '').trim() || null,
           dto.completedOn !== undefined, String(dto.completedOn || '').trim() || null,
           /* NOT `Number(dto.priority)` BEHIND THE FLAG. In a
              `CASE WHEN flag THEN value` pair both arguments are evaluated and
              both are sent, so a save that did not mention the priority at all
              sent Postgres the literal NaN for an integer parameter and the
              whole statement failed to parse. What the officer saw was "That
              link does not point at anything we can open", from the generic
              handler, on every attempt to re-programme a work — the one act
              this module exists for. SECOND TIME in this product: see the
              identical note in ar/collections.service.ts. */
           dto.priority !== undefined,
           dto.priority === '' || dto.priority === null || dto.priority === undefined
             || !Number.isFinite(Number(dto.priority)) ? null : Number(dto.priority)]);
        if (!r.rowCount) throw new NotFoundException('Work item not found');
        /* THE RE-PROGRAMMING IS AN EVENT, not just a changed column. The trail is
           what answers "that park was in the 2019 schedule and it is still in the
           2026 one", and a column holding only the latest intention cannot. */
        if (revised !== undefined && movingTo && movingTo !== before.revised_year) {
          await c.query(
            `INSERT INTO property.contribution_work_event (work_id, kind, detail, officer_id, officer_name)
             VALUES ($1,'revised',$2,$3,$4)`,
            [dto.id,
             `Re-programmed from ${before.revised_year || before.programme_year || 'no year'} to ${movingTo}: `
             + `${String(dto.revisedReason || '').trim()}`,
             user, officerName || null]);
        }
        if (status !== before.status) {
          await c.query(
            `INSERT INTO property.contribution_work_event (work_id, kind, detail, officer_id, officer_name)
             VALUES ($1,$2,$3,$4,$5)`,
            [dto.id, status,
             `Status changed from ${String(before.status).replace(/_/g, ' ')} to ${String(status).replace(/_/g, ' ')}.`,
             user, officerName || null]);
        }
        return {
          id: dto.id,
          note: revised !== undefined && movingTo
            ? `Re-programmed to ${movingTo}. The year the plan originally programmed it for is kept, with the `
              + 'reason and your name, because that pair is what the council is asked about.'
            : 'Saved.',
        };
      }
      const r = await c.query(
        `INSERT INTO property.contribution_work
           (plan_id, work_ref, description, category, estimated_cost, contribution_funded, other_funding,
            expected_year, status, actual_cost, notes, sort_order, programme_year, apportionment_pct,
            nexus, asset_id, commenced_on, completed_on, priority, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::date,$18::date,$19,$20)
         RETURNING id`,
        [planId, dto.workRef || null, dto.description, dto.category || null, Number(dto.estimatedCost || 0),
         Number(dto.contributionFunded || 0), Number(dto.otherFunding || 0), dto.expectedYear || null, status,
         Number(dto.actualCost || 0), dto.notes || null, Number(dto.sortOrder ?? 100),
         year ?? null, pct ?? null, String(dto.nexus || '').trim() || null, dto.assetId || null,
         String(dto.commencedOn || '').trim() || null, String(dto.completedOn || '').trim() || null,
         dto.priority === '' || dto.priority === undefined || dto.priority === null ? null : Number(dto.priority),
         user]);
      await c.query(
        `INSERT INTO property.contribution_work_event (work_id, kind, detail, officer_id, officer_name)
         VALUES ($1,'added',$2,$3,$4)`,
        [r.rows[0].id,
         `Added to the schedule${year ? ` for ${year}` : ' with no programme year, so it is not in any year of the '
           + 'schedule and will not appear in a year total'}.`,
         user, officerName || null]);
      return {
        id: r.rows[0].id,
        note: year ? 'Added to the schedule.'
          : 'Added, but with NO PROGRAMME YEAR, so it is not in any year of the schedule and will not be counted '
            + 'in a year total. A works schedule is a programme; a work with no year is a work nobody has committed '
            + 'to a time for.',
      };
    });
  }
  async removeWork(council: string, user: string | null, workId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.contribution_work WHERE id=$1`, [workId]);
      if (!r.rowCount) throw new NotFoundException('Work item not found');
      return { removed: workId };
    });
  }
  /** Record interest earned on a plan's pooled contributions for a financial year. */
  async recordInterest(council: string, user: string | null, planId: string, dto: any) {
    const fy = String(dto.financialYear || '').trim();
    if (!/^\d{4}\/\d{2,4}$/.test(fy)) throw new BadRequestException('A financial year like 2025/26 is required');
    return this.tenant.withUser(council, user, async (c) => {
      const plan = (await c.query(`SELECT id FROM property.contribution_plan WHERE id=$1`, [planId])).rows[0];
      if (!plan) throw new NotFoundException('Plan not found');
      await c.query(
        `INSERT INTO property.contribution_interest (plan_id, financial_year, amount, earned_date, created_by)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (plan_id, financial_year) DO UPDATE SET amount=EXCLUDED.amount, earned_date=EXCLUDED.earned_date`,
        [planId, fy, Number(dto.amount || 0), dto.earnedDate || null, user]);
      return { planId, financialYear: fy, amount: round2(Number(dto.amount || 0)) };
    });
  }

  // ---- Annual Contributions Statement (EP&A Reg) ----------------------------
  private fyBounds(label?: string) {
    let startYear: number;
    const m = /^(\d{4})\/(\d{2,4})$/.exec(String(label || ''));
    if (m) startYear = Number(m[1]);
    else { const d = new Date(); startYear = d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; }
    return { start: `${startYear}-07-01`, end: `${startYear + 1}-06-30`, label: `${startYear}/${String((startYear + 1) % 100).padStart(2, '0')}` };
  }
  private async scalar(council: string, sql: string, params: any[]): Promise<number> {
    return Number((await this.tenant.query<any>(council, sql, params))[0]?.v || 0);
  }
  /** The statutory annual statement of contributions: per plan, opening + received
   *  + interest − spent = closing (held), the outstanding still to be received, and
   *  the works schedule. Contributions must be held for the works they were levied for. */
  async annualStatement(council: string, financialYear?: string) {
    const fy = this.fyBounds(financialYear);
    const plans = await this.tenant.query<any>(council,
      `SELECT id, code, name, plan_type AS "planType" FROM property.contribution_plan ORDER BY code`);
    const rows: any[] = [];
    for (const p of plans) {
      const openReceived = await this.scalar(council, `SELECT COALESCE(sum(amount),0) v FROM property.contribution_levy WHERE plan_id=$1 AND status='paid' AND paid_date < $2`, [p.id, fy.start])
        - await this.scalar(council, `SELECT COALESCE(sum(amount),0) v FROM property.contribution_refund WHERE plan_id=$1 AND refund_date < $2`, [p.id, fy.start]);
      const openSpent = await this.scalar(council, `SELECT COALESCE(sum(amount),0) v FROM property.contribution_expenditure WHERE plan_id=$1 AND spent_date < $2`, [p.id, fy.start]);
      const openInterest = await this.scalar(council, `SELECT COALESCE(sum(amount),0) v FROM property.contribution_interest WHERE plan_id=$1 AND financial_year < $2`, [p.id, fy.label]);
      const received = await this.scalar(council, `SELECT COALESCE(sum(amount),0) v FROM property.contribution_levy WHERE plan_id=$1 AND status='paid' AND paid_date BETWEEN $2 AND $3`, [p.id, fy.start, fy.end])
        - await this.scalar(council, `SELECT COALESCE(sum(amount),0) v FROM property.contribution_refund WHERE plan_id=$1 AND refund_date BETWEEN $2 AND $3`, [p.id, fy.start, fy.end]);
      const spent = await this.scalar(council, `SELECT COALESCE(sum(amount),0) v FROM property.contribution_expenditure WHERE plan_id=$1 AND spent_date BETWEEN $2 AND $3`, [p.id, fy.start, fy.end]);
      const interest = await this.scalar(council, `SELECT COALESCE(sum(amount),0) v FROM property.contribution_interest WHERE plan_id=$1 AND financial_year=$2`, [p.id, fy.label]);
      const outstanding = await this.scalar(council, `SELECT COALESCE(sum(amount),0) v FROM property.contribution_levy WHERE plan_id=$1 AND status='outstanding'`, [p.id]);
      const opening = round2(openReceived + openInterest - openSpent);
      const closing = round2(opening + received + interest - spent);
      const works = await this.listWorks(council, p.id);
      /* ---- AND THE HALF THE STATEMENT WAS MISSING ------------------------
       *
       * The statement had the money: opening, received, interest, spent,
       * closing. What a council is actually asked for alongside it is what the
       * money is FOR, and whether the plan can do it. So each plan now carries
       * its position and the works schedule it is short against, and the works
       * are grouped by the year the plan programmes them for.
       *
       * WORKS IN KIND ARE REPORTED SEPARATELY and are not added to the cash.
       * No money was received and none was spent, which is the whole point of
       * them, and a statement that folded the agreed value into "contributions
       * received" would be reporting income the council never banked. */
      const position = await this.planPosition(council, p.id);
      const byYear = new Map<string, any>();
      for (const w of works as any[]) {
        if (w.status === 'completed' || w.status === 'abandoned') continue;
        const k = w.currentYear || 'No year programmed';
        if (!byYear.has(k)) byYear.set(k, { year: k, works: 0, contributionFunded: 0 });
        const g = byYear.get(k);
        g.works++;
        g.contributionFunded = round2(g.contributionFunded + Number(w.contributionFunded || 0));
      }
      const wikThisYear = await this.scalar(council,
        `SELECT COALESCE(sum(accepted_value),0) v FROM property.contribution_wik
          WHERE plan_id=$1 AND status='accepted' AND accepted_at::date BETWEEN $2 AND $3`,
        [p.id, fy.start, fy.end]);
      rows.push({
        planId: p.id, code: p.code, name: p.name, planType: p.planType,
        opening, received: round2(received), interest: round2(interest), spent: round2(spent), closing,
        outstanding: round2(outstanding), works,
        worksProgram: round2((works as any[]).reduce((s, w) => s + Number(w.contributionFunded || 0), 0)),
        /* The committed figure is the OPEN works only, which is what the plan
           still has to find money for. `worksProgram` above is every work in the
           plan including the finished ones, and the two are different questions
           a council gets asked. */
        committed: position.committed,
        fundable: position.fundable,
        shortfall: position.shortfall,
        heldYears: position.heldYears,
        worksOpen: position.worksOpen,
        worksCompleted: position.worksCompleted,
        deliveredInKind: position.deliveredInKind,
        worksInKindThisYear: round2(wikThisYear),
        worksByYear: [...byYear.values()].sort((a, b) => String(a.year).localeCompare(String(b.year))),
        shortfallNote: position.shortfallNote,
        heldNote: position.heldNote,
      });
    }
    const totals = rows.reduce((t, r) => ({
      opening: round2(t.opening + r.opening), received: round2(t.received + r.received), interest: round2(t.interest + r.interest),
      spent: round2(t.spent + r.spent), closing: round2(t.closing + r.closing), outstanding: round2(t.outstanding + r.outstanding),
    }), { opening: 0, received: 0, interest: 0, spent: 0, closing: 0, outstanding: 0 });
    const s: any = await this.settings(council);
    return {
      financialYear: fy.label, periodStart: fy.start, periodEnd: fy.end, plans: rows, totals,
      committedTotal: round2(rows.reduce((t, r) => t + Number(r.committed || 0), 0)),
      shortfallTotal: round2(rows.reduce((t, r) => t + Number(r.shortfall || 0), 0)),
      worksInKindTotal: round2(rows.reduce((t, r) => t + Number(r.worksInKindThisYear || 0), 0)),
      plansShort: rows.filter((r) => Number(r.shortfall) > 0).map((r) => r.code),
      /* DC-04: the planning agreements section. Money received under each executed
         agreement in the year, land and works delivered, and what is still owed. */
      planningAgreements: await this.agreements.statementSection(council, fy.label),
      councilWording: s.statementWording || null,
      /* PREPARED, NOT LODGED, in the same words as every other return this
         product produces. LGERP sends nothing to the Department, to IPART or to
         anybody else: these are the figures counted off the council's own
         records so whoever writes the annual report is not retyping them out of
         a spreadsheet. */
      lodgement:
        'Prepared, not lodged. iConciergeCRM transmits nothing to the Department of Planning, to IPART or to anybody else: '
        + 'these figures are counted off this council\'s own records so that whoever writes the annual report and '
        + 'the contributions statement is not retyping them. Check them before they go anywhere.'
        + (s.statementWording ? '' : ' Your council has not entered the wording it puts on its contributions '
          + 'statement; what a council says about money it holds on trust is the council\'s own statement.'),
    };
  }
  async annualStatementHtml(council: string, financialYear?: string): Promise<string> {
    const s = await this.annualStatement(council, financialYear);
    const councilName = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'Council';
    const T = printTheme(await this.brand.tokens(council));
    const money = (n: any) => '$' + Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const esc = (v: any) => String(v ?? '').replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[m]);
    const catLabel = (v: string) => (v ? v.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()) : '—');
    const planBlocks = s.plans.map((p: any) => {
      const worksRows = (p.works || []).map((w: any) =>
        `<tr><td>${esc(w.workRef || '')}</td><td>${esc(w.description)}</td><td>${esc(catLabel(w.category))}</td><td>${esc(w.expectedYear || '')}</td><td style="text-transform:capitalize">${esc(String(w.status).replace('_', ' '))}</td><td class="r">${money(w.contributionFunded)}</td><td class="r">${money(w.spentToDate)}</td></tr>`).join('');
      return `<h3>${esc(p.code)} — ${esc(p.name)} <span class="muted">(${esc(p.planType)})</span></h3>
        <table class="fin"><tbody>
          <tr><td>Opening held balance</td><td class="r">${money(p.opening)}</td></tr>
          <tr><td>Contributions received</td><td class="r">${money(p.received)}</td></tr>
          <tr><td>Interest earned</td><td class="r">${money(p.interest)}</td></tr>
          <tr><td>Contributions expended</td><td class="r">−${money(p.spent)}</td></tr>
          <tr class="tot"><td>Closing held balance (restricted)</td><td class="r">${money(p.closing)}</td></tr>
          <tr><td class="muted">Outstanding (levied, not yet received)</td><td class="r muted">${money(p.outstanding)}</td></tr>
        </tbody></table>
        <div class="wh">Works schedule</div>
        <table class="works"><thead><tr><th>Ref</th><th>Work</th><th>Category</th><th>Year</th><th>Status</th><th class="r">Contribution-funded</th><th class="r">Spent to date</th></tr></thead>
        <tbody>${worksRows || '<tr><td colspan="7" class="muted">No works scheduled.</td></tr>'}</tbody></table>`;
    }).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Contributions Statement ${esc(s.financialYear)}</title><style>
      body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#222;margin:32px;font-size:13px;max-width:900px}
      h1{color:${T.brand};font-size:20px;margin:0 0 2px} h3{color:${T.brand};margin:22px 0 4px;font-size:15px}
      .sub{color:#888;margin-bottom:16px} .muted{color:#888}
      table{width:100%;border-collapse:collapse;margin:6px 0} th{text-align:left;color:#888;font-size:11px;text-transform:uppercase;border-bottom:2px solid ${T.edge};padding:6px 8px}
      td{padding:6px 8px;border-bottom:1px solid ${T.edge}} .r{text-align:right;font-variant-numeric:tabular-nums}
      table.fin{max-width:520px} tr.tot td{font-weight:800;border-top:2px solid ${T.brand}} .wh{font-weight:700;color:${T.brand};margin-top:10px}
      table.summary tr.tot td{font-weight:800;border-top:2px solid ${T.brand};background:${T.wash}}
      @media print{body{margin:0}}</style></head><body>
      <h1>${esc(councilName)} — Annual Statement of Contributions</h1>
      <div class="sub">Development contributions (s7.11 / s7.12, EP&amp;A Act 1979) · Financial year ${esc(s.financialYear)} (${esc(s.periodStart)} to ${esc(s.periodEnd)})</div>
      <table class="summary"><thead><tr><th>Plan</th><th class="r">Opening</th><th class="r">Received</th><th class="r">Interest</th><th class="r">Expended</th><th class="r">Closing (held)</th></tr></thead>
      <tbody>${s.plans.map((p: any) => `<tr><td>${esc(p.code)} ${esc(p.name)}</td><td class="r">${money(p.opening)}</td><td class="r">${money(p.received)}</td><td class="r">${money(p.interest)}</td><td class="r">${money(p.spent)}</td><td class="r">${money(p.closing)}</td></tr>`).join('')}</tbody>
      <tfoot><tr class="tot"><td>Total (all plans)</td><td class="r">${money(s.totals.opening)}</td><td class="r">${money(s.totals.received)}</td><td class="r">${money(s.totals.interest)}</td><td class="r">${money(s.totals.spent)}</td><td class="r">${money(s.totals.closing)}</td></tr></tfoot></table>
      <p class="muted">Contributions are held as externally restricted assets and may only be applied to the works for which they were levied. This statement is prepared in accordance with the Environmental Planning and Assessment Regulation.</p>
      ${planBlocks}
      <h3>Planning agreements</h3>
      <table class="works"><thead><tr><th>Agreement</th><th>Status</th><th class="r">Monetary contributions received</th><th class="r">Land delivered</th><th class="r">Works delivered</th><th class="r">Value of obligations outstanding</th></tr></thead>
      <tbody>${(s.planningAgreements.agreements || []).map((a: any) => `<tr><td>${esc(a.reference)} ${esc(a.title)}</td><td style="text-transform:capitalize">${esc(String(a.status).replace(/_/g, ' '))}</td><td class="r">${money(a.monetaryReceived)}</td><td class="r">${money(a.landDelivered)}</td><td class="r">${money(a.worksDelivered)}</td><td class="r">${money(a.outstandingValue)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No planning agreements have been entered into.</td></tr>'}</tbody>
      <tfoot><tr class="tot"><td colspan="2">Total</td><td class="r">${money(s.planningAgreements.totals.monetaryReceived)}</td><td class="r">${money(s.planningAgreements.totals.landDelivered)}</td><td class="r">${money(s.planningAgreements.totals.worksDelivered)}</td><td class="r">${money(s.planningAgreements.totals.outstandingValue)}</td></tr></tfoot></table>
      ${printButton(T)}
      </body></html>`;
  }

  // ---- Expenditure ----------------------------------------------------------
  async addExpenditure(council: string, user: string | null, planId: string, dto: any) {
    if (!dto.description) throw new BadRequestException('An expenditure needs a description');
    return this.tenant.withUser(council, user, async (c) => {
      const plan = (await c.query(`SELECT id FROM property.contribution_plan WHERE id=$1`, [planId])).rows[0];
      if (!plan) throw new NotFoundException('Plan not found');
      /* ===================================================================
       * A CONTRIBUTION MAY ONLY BE SPENT ON THE PURPOSE IT WAS COLLECTED FOR,
       * and this is the one rule in the whole module that is about the law
       * rather than about a council's own policy.
       *
       * The expenditure row carries both a plan and a work and nothing tied the
       * two together, so money collected for drainage in one catchment could be
       * recorded as spent on a work belonging to the open space plan. Nobody
       * would have noticed: both figures would have looked right on their own
       * screens, the plan would have drawn down, and the work would have shown
       * a spend against it.
       *
       * Refused here with a sentence rather than left to a constraint, and the
       * contributions integrity screen reports any row already in that state,
       * which is what a council migrating its plans across needs.
       * =================================================================== */
      if (dto.workId) {
        const [w] = (await c.query(
          `SELECT w.id, w.description, w.plan_id, p.code AS plan_code, p.name AS plan_name
             FROM property.contribution_work w
             JOIN property.contribution_plan p ON p.id = w.plan_id
            WHERE w.id = $1`, [dto.workId])).rows;
        if (!w) throw new NotFoundException('That work is not in any of this council’s contributions plans.');
        if (w.plan_id !== planId) {
          const [here] = (await c.query(
            `SELECT code, name FROM property.contribution_plan WHERE id = $1`, [planId])).rows;
          throw new BadRequestException(
            `"${w.description}" is a work in ${w.plan_code} (${w.plan_name}), and this expenditure is being drawn `
            + `from ${here?.code} (${here?.name}). A contribution may only be spent on the purpose it was collected `
            + 'for, so money cannot be drawn from one plan against a work in another. If the work belongs to this '
            + 'plan, move it; if the council has resolved to fund it from here, the work belongs in this plan\'s '
            + 'own schedule.');
        }
      }
      const r = await c.query(
        `INSERT INTO property.contribution_expenditure (plan_id, description, amount, spent_date, reference, work_id, created_by)
         VALUES ($1,$2,$3,COALESCE($4,current_date),$5,$6,$7) RETURNING id`,
        [planId, dto.description, Number(dto.amount || 0), dto.spentDate || null, dto.reference || null, dto.workId || null, user]);
      return { id: r.rows[0].id };
    });
  }
  async removeExpenditure(council: string, user: string | null, expId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.contribution_expenditure WHERE id=$1`, [expId]);
      if (!r.rowCount) throw new NotFoundException('Expenditure not found');
      return { removed: expId };
    });
  }

  // ---- Dashboard ------------------------------------------------------------
  async dashboard(council: string) {
    const plans = await this.listPlans(council) as any[];
    const totals = plans.reduce((acc, p) => {
      acc.received += Number(p.received); acc.outstanding += Number(p.outstanding); acc.spent += Number(p.spent);
      return acc;
    }, { received: 0, outstanding: 0, spent: 0 });
    return {
      plans: plans.map((p) => ({ ...p, received: round2(Number(p.received)), outstanding: round2(Number(p.outstanding)), spent: round2(Number(p.spent)), balance: round2(Number(p.received) - Number(p.spent)) })),
      totalReceived: round2(totals.received),
      totalOutstanding: round2(totals.outstanding),
      totalSpent: round2(totals.spent),
      totalBalance: round2(totals.received - totals.spent),
    };
  }

  // =========================================================================
  // THE SETTINGS
  // =========================================================================
  async settings(council: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT funds_held_warn_years AS "fundsHeldWarnYears",
              programme_horizon_years AS "programmeHorizonYears",
              warn_on_shortfall AS "warnOnShortfall",
              portal_contributions AS "portalContributions",
              statement_wording AS "statementWording", portal_wording AS "portalWording"
         FROM property.contribution_settings WHERE id = 1`);
    return row || {};
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const num = (v: any) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v))
      ? null : Number(v));
    return this.tenant.withUser(council, user, async (c) => {
      const [row] = (await c.query(
        `UPDATE property.contribution_settings SET
           funds_held_warn_years = COALESCE($1, funds_held_warn_years),
           programme_horizon_years = COALESCE($2, programme_horizon_years),
           warn_on_shortfall = COALESCE($3, warn_on_shortfall),
           portal_contributions = COALESCE($4, portal_contributions),
           statement_wording = CASE WHEN $5::boolean THEN $6 ELSE statement_wording END,
           portal_wording = CASE WHEN $7::boolean THEN $8 ELSE portal_wording END,
           updated_at = now()
         WHERE id = 1
         RETURNING funds_held_warn_years AS "fundsHeldWarnYears",
                   programme_horizon_years AS "programmeHorizonYears",
                   warn_on_shortfall AS "warnOnShortfall",
                   portal_contributions AS "portalContributions",
                   statement_wording AS "statementWording", portal_wording AS "portalWording"`,
        [num(dto.fundsHeldWarnYears), num(dto.programmeHorizonYears),
         dto.warnOnShortfall === undefined ? null : (dto.warnOnShortfall === true || dto.warnOnShortfall === 'true'),
         dto.portalContributions === undefined ? null
           : (dto.portalContributions === true || dto.portalContributions === 'true'),
         dto.statementWording !== undefined, String(dto.statementWording || '').trim() || null,
         dto.portalWording !== undefined, String(dto.portalWording || '').trim() || null])).rows;
      if (!row) throw new NotFoundException('The contributions settings row is missing.');
      return { ...row, note: 'Saved.' };
    });
  }

  // =========================================================================
  // THE WORKS SCHEDULE, ACROSS THE PLANS AND BY YEAR
  // =========================================================================
  /**
   * The schedule as a programme rather than as a list per plan.
   *
   * ===================== WHY THIS IS ONE SCREEN AND NOT FIVE ================
   *
   * A council does not ask "what is in the open space plan"; it asks "what are we
   * building in 2027/28 and can we afford it". That question crosses the plans,
   * and until this read existed the only way to answer it was to open each plan
   * and add the years up by hand, which is how a council ends up with two works
   * programmed for one year and the money for one of them.
   *
   * THE TOTALS ARE PER YEAR AND PER PLAN, and the per-year figure is the one that
   * is new: what the council has committed itself to building in each year, and
   * what each plan can fund against it.
   */
  async worksSchedule(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.planId) { params.push(q.planId); where.push(`w.plan_id = $${params.length}`); }
    if (q.year) { params.push(q.year); where.push(`COALESCE(w.revised_year, w.programme_year) = $${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`w.status = $${params.length}`); }
    if (q.open === 'true') where.push(`w.status NOT IN ('completed','abandoned')`);
    if (q.noYear === 'true') where.push(`COALESCE(w.revised_year, w.programme_year) IS NULL`);
    if (q.slipped === 'true') where.push(`w.revised_year IS NOT NULL`);
    const works = await this.tenant.query<any>(council,
      `SELECT w.id, w.work_ref AS "workRef", w.description, w.category, w.status,
              w.estimated_cost AS "estimatedCost", w.contribution_funded AS "contributionFunded",
              w.other_funding AS "otherFunding", w.actual_cost AS "actualCost",
              w.programme_year AS "programmeYear", w.revised_year AS "revisedYear",
              w.revised_reason AS "revisedReason", w.revised_by_name AS "revisedByName",
              COALESCE(w.revised_year, w.programme_year) AS "currentYear",
              w.apportionment_pct AS "apportionmentPct", w.nexus, w.priority,
              w.commenced_on AS "commencedOn", w.completed_on AS "completedOn",
              p.id AS "planId", p.code AS "planCode", p.name AS "planName",
              COALESCE((SELECT sum(e.amount) FROM property.contribution_expenditure e WHERE e.work_id=w.id),0) AS "spentToDate",
              COALESCE((SELECT sum(k.accepted_value) FROM property.contribution_wik k
                         WHERE k.work_id = w.id AND k.status = 'accepted'),0) AS "deliveredInKind"
         FROM property.contribution_work w
         JOIN property.contribution_plan p ON p.id = w.plan_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY COALESCE(w.revised_year, w.programme_year) NULLS LAST, p.code,
                 w.priority NULLS LAST, w.sort_order`, params);
    const byYear = new Map<string, any>();
    for (const w of works) {
      const k = w.currentYear || 'No year programmed';
      if (!byYear.has(k)) byYear.set(k, { year: k, works: 0, estimatedCost: 0, contributionFunded: 0, otherFunding: 0, spentToDate: 0 });
      const g = byYear.get(k);
      g.works++;
      g.estimatedCost = round2(g.estimatedCost + Number(w.estimatedCost || 0));
      g.contributionFunded = round2(g.contributionFunded + Number(w.contributionFunded || 0));
      g.otherFunding = round2(g.otherFunding + Number(w.otherFunding || 0));
      g.spentToDate = round2(g.spentToDate + Number(w.spentToDate || 0));
    }
    const plans = await this.tenant.query<any>(council,
      `SELECT id, code, name FROM property.contribution_plan WHERE is_active ORDER BY code`);
    const positions: any[] = [];
    for (const p of plans) positions.push({ ...p, ...(await this.planPosition(council, p.id)) });
    const s: any = await this.settings(council);
    return {
      works,
      byYear: [...byYear.values()],
      plans: positions,
      settings: s,
      /* THE TWO THINGS THE SCREEN CANNOT WORK OUT FOR ITSELF, counted once. */
      withoutYear: works.filter((w: any) => !w.currentYear).length,
      slipped: works.filter((w: any) => w.revisedYear).length,
      shortPlans: positions.filter((p: any) => Number(p.shortfall) > 0).length,
      note: 'A works schedule is what the council adopted after exhibiting the plan. Nothing in this product '
        + 'decides what is in it, what share the contributions carry, or which year a work belongs in: those are '
        + 'the plan\'s, and this screen is what lets a council see whether the plan it adopted can be delivered.',
    };
  }

  // =========================================================================
  // THE WORK A DEVELOPER BUILT INSTEAD OF PAYING
  // =========================================================================
  async wikList(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.planId) { params.push(q.planId); where.push(`k.plan_id = $${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`k.status = $${params.length}`); }
    if (q.live === 'true') where.push(`k.status IN ('offered','agreed','delivered')`);
    return this.tenant.query(council,
      `SELECT k.id, k.wik_number AS "wikNumber", k.description, k.status,
              k.offered_at AS "offeredAt", k.offered_by_name AS "offeredByName",
              k.offered_value AS "offeredValue", k.agreed_value AS "agreedValue",
              k.accepted_value AS "acceptedValue",
              k.agreed_at AS "agreedAt", k.agreed_by_name AS "agreedByName",
              k.declined_at AS "declinedAt", k.declined_reason AS "declinedReason",
              k.delivered_on AS "deliveredOn", k.accepted_at AS "acceptedAt",
              k.accepted_by_name AS "acceptedByName", k.withdrawn_at AS "withdrawnAt", k.notes,
              p.id AS "planId", p.code AS "planCode", p.name AS "planName",
              w.id AS "workId", w.work_ref AS "workRef", w.description AS "workDescription",
              l.id AS "levyId", l.amount AS "levyAmount", l.status AS "levyStatus"
         FROM property.contribution_wik k
         JOIN property.contribution_plan p ON p.id = k.plan_id
         LEFT JOIN property.contribution_work w ON w.id = k.work_id
         LEFT JOIN property.contribution_levy l ON l.id = k.levy_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY k.offered_at DESC LIMIT 1000`, params);
  }

  /**
   * A developer offers to build the work instead of paying for it.
   *
   * THIS IS NOT A WAIVER AND THE DIFFERENCE IS THE POINT. A waiver says the
   * council decided not to collect. This says the council GOT WHAT IT WAS
   * COLLECTING FOR: the plan's works are one closer to done, the council's
   * income is lower by the agreed value, and both of those belong in the annual
   * statement. Recorded as a waiver, which was the only way before this build,
   * the council's own figures said it had given the money away.
   */
  async wikOffer(council: string, user: string | null, officerName: string | null, planId: string, dto: any) {
    const description = String(dto.description || '').trim();
    if (!description) {
      throw new BadRequestException(
        'Describe the work the developer is offering to build. It is what the council is agreeing to accept '
        + 'instead of money, and "works in kind" on its own is not a description of anything.');
    }
    const offered = Number(dto.offeredValue || 0);
    if (!Number.isFinite(offered) || offered <= 0) {
      throw new BadRequestException('Give the value the developer puts on the work.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [plan] = (await c.query(
        `SELECT id, code FROM property.contribution_plan WHERE id = $1`, [planId])).rows;
      if (!plan) throw new NotFoundException('Plan not found');
      if (dto.levyId) {
        const [l] = (await c.query(
          `SELECT id, plan_id, status FROM property.contribution_levy WHERE id = $1`, [dto.levyId])).rows;
        if (!l) throw new NotFoundException('That levy is not on this council’s register.');
        if (l.plan_id !== planId) {
          throw new BadRequestException(
            'That levy was raised under a different plan. A work in kind is credited against a levy of the plan '
            + 'whose works it delivers, for the same reason expenditure cannot cross plans: the money was '
            + 'collected for a purpose.');
        }
        if (l.status === 'paid') {
          throw new BadRequestException(
            'That contribution has already been paid, so there is nothing to credit a work against. If the '
            + 'council has agreed to accept works after taking the money, that is a refund and a fresh levy, '
            + 'and both belong on the ledger rather than here.');
        }
      }
      if (dto.workId) {
        const [w] = (await c.query(
          `SELECT id, plan_id FROM property.contribution_work WHERE id = $1`, [dto.workId])).rows;
        if (!w) throw new NotFoundException('That work is not in any plan.');
        if (w.plan_id !== planId) {
          throw new BadRequestException('That work belongs to a different plan.');
        }
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('CONTRIB_WIK_NUMBER') AS v`)).rows[0].v;
      const [row] = (await c.query(
        `INSERT INTO property.contribution_wik
           (wik_number, plan_id, levy_id, work_id, description, offered_by_name, offered_value, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING id, wik_number AS "wikNumber"`,
        [num, planId, dto.levyId || null, dto.workId || null, description,
         String(dto.offeredByName || '').trim() || null, offered,
         String(dto.notes || '').trim() || null, user])).rows;
      return {
        ...row, status: 'offered',
        note: 'Recorded as OFFERED. The council has agreed nothing: accepting works instead of money is a decision '
          + 'about whether the work the developer proposes is the work the plan wanted, built to the standard the '
          + 'plan assumed, and worth what they say it is. All three are the council\'s to judge.',
      };
    });
  }

  /** The council agrees the offer, at a value it decides. */
  async wikAgree(council: string, user: string | null, officerName: string | null, id: string, dto: any) {
    const agreed = Number(dto.agreedValue);
    if (!Number.isFinite(agreed) || agreed <= 0) {
      throw new BadRequestException(
        'Give the value the council agrees. It is almost never the value the developer offered, and it is the '
        + 'figure the levy is credited by, so it is the council\'s own number rather than the developer\'s.');
    }
    if (!officerName) {
      throw new BadRequestException('Agreeing a work in kind records who agreed it, so your account needs a name on it.');
    }
    if (!dto.workId) {
      throw new BadRequestException(
        'Say which work in the schedule this delivers. A work in kind that delivers nothing on the schedule is a '
        + 'gift, and crediting a levy against one reduces the council\'s income for nothing.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [k] = (await c.query(
        `SELECT * FROM property.contribution_wik WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!k) throw new NotFoundException('That works-in-kind offer is not on this council’s register.');
      if (k.status !== 'offered') throw new BadRequestException(`${k.wik_number} is already ${k.status}.`);
      const [w] = (await c.query(
        `SELECT id, plan_id, description FROM property.contribution_work WHERE id = $1`, [dto.workId])).rows;
      if (!w) throw new NotFoundException('That work is not in any plan.');
      if (w.plan_id !== k.plan_id) throw new BadRequestException('That work belongs to a different plan.');
      await c.query(
        `UPDATE property.contribution_wik
            SET status = 'agreed', work_id = $2, agreed_value = $3, agreed_at = now(),
                agreed_by = $4, agreed_by_name = $5, notes = COALESCE($6, notes), updated_at = now()
          WHERE id = $1`, [id, dto.workId, agreed, user, officerName, String(dto.notes || '').trim() || null]);
      await c.query(
        `INSERT INTO property.contribution_work_event (work_id, kind, detail, officer_id, officer_name)
         VALUES ($1,'works_in_kind',$2,$3,$4)`,
        [dto.workId,
         `${k.wik_number} agreed at ${agreed}: the developer builds this work in lieu of paying the contribution.`,
         user, officerName]);
      return {
        ok: true,
        note: `Agreed at ${agreed}. The levy is credited by that figure when the work is delivered and accepted, `
          + 'not now: a work agreed and never built would otherwise have reduced the council\'s income for nothing.',
      };
    });
  }

  async wikDecline(council: string, user: string | null, officerName: string | null, id: string, dto: any) {
    const reason = String(dto.reason || '').trim();
    if (!reason) {
      throw new BadRequestException(
        'Give the reason. The developer offered to build something and is being told no, and the reason is what '
        + 'they will act on and what the council will be asked about.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [k] = (await c.query(
        `SELECT wik_number, status FROM property.contribution_wik WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!k) throw new NotFoundException('That works-in-kind offer is not on this council’s register.');
      if (k.status !== 'offered') throw new BadRequestException(`${k.wik_number} is already ${k.status}.`);
      await c.query(
        `UPDATE property.contribution_wik
            SET status = 'declined', declined_at = now(), declined_reason = $2, updated_at = now()
          WHERE id = $1`, [id, reason]);
      return { ok: true, note: 'Declined, with the reason on the file. The contribution is payable as levied.' };
    });
  }

  /**
   * The work has been built and the council accepts it. THIS is the act that
   * credits the levy, and it needs the final value: a work built to a different
   * standard, or finished under the agreed figure, is credited at what the
   * council certified rather than at what was agreed in advance.
   */
  async wikAccept(council: string, user: string | null, officerName: string | null, id: string, dto: any) {
    const value = Number(dto.acceptedValue);
    const delivered = String(dto.deliveredOn || '').trim();
    if (!Number.isFinite(value) || value <= 0) {
      throw new BadRequestException(
        'Give the value the council certifies on delivery. It is often not the agreed figure, and it is the one '
        + 'the levy is credited by.');
    }
    if (!delivered) {
      throw new BadRequestException('Give the date the work was delivered.');
    }
    if (!officerName) {
      throw new BadRequestException('Accepting a work in kind records who accepted it, so your account needs a name on it.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [k] = (await c.query(
        `SELECT * FROM property.contribution_wik WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!k) throw new NotFoundException('That works-in-kind offer is not on this council’s register.');
      if (!['agreed', 'delivered'].includes(k.status)) {
        throw new BadRequestException(
          `${k.wik_number} is ${k.status}. A work has to have been AGREED before it can be accepted: the council `
          + 'cannot certify the delivery of something it never agreed to take.');
      }
      if (!k.work_id) {
        throw new BadRequestException(
          'This offer names no work in the schedule, so there is nothing for the delivery to complete.');
      }
      await c.query(
        `UPDATE property.contribution_wik
            SET status = 'accepted', delivered_on = $2::date, accepted_value = $3, accepted_at = now(),
                accepted_by = $4, accepted_by_name = $5, notes = COALESCE($6, notes), updated_at = now()
          WHERE id = $1`, [id, delivered, value, user, officerName, String(dto.notes || '').trim() || null]);
      /* THE WORK IS DONE, and the schedule says so: it comes out of the
         committed figure, because the council no longer has to fund it. */
      await c.query(
        `UPDATE property.contribution_work
            SET status = 'completed',
                completed_on = COALESCE(completed_on, $2::date),
                commenced_on = COALESCE(commenced_on, $2::date),
                actual_cost = CASE WHEN actual_cost = 0 THEN $3 ELSE actual_cost END,
                updated_at = now()
          WHERE id = $1`, [k.work_id, delivered, value]);
      await c.query(
        `INSERT INTO property.contribution_work_event (work_id, kind, detail, officer_id, officer_name)
         VALUES ($1,'works_in_kind',$2,$3,$4)`,
        [k.work_id,
         `${k.wik_number} delivered and accepted at ${value}. The work is complete and cost the council nothing: `
         + 'the contribution was taken as the work rather than as money.',
         user, officerName]);
      /* AND THE LEVY IS CREDITED, which is a credit and not a waiver. The levy's
         own waiver field is deliberately left alone: a waiver says the council
         chose not to collect, and this says it collected in a different form. */
      let levyNote = '';
      if (k.levy_id) {
        const [l] = (await c.query(
          `SELECT amount, status FROM property.contribution_levy WHERE id = $1 FOR UPDATE`, [k.levy_id])).rows;
        if (l && l.status === 'outstanding') {
          const credited = Math.min(Number(l.amount), value);
          await c.query(
            `UPDATE property.contribution_levy
                SET paid_amount = COALESCE(paid_amount, 0) + $2,
                    status = CASE WHEN COALESCE(paid_amount, 0) + $2 >= amount - 0.005 THEN 'paid' ELSE status END,
                    paid_date = CASE WHEN COALESCE(paid_amount, 0) + $2 >= amount - 0.005
                                     THEN $3::date ELSE paid_date END,
                    description = COALESCE(description, '')
                      || ' Satisfied in part or in full by works in kind ' || $4 || '.',
                    updated_at = now()
              WHERE id = $1`, [k.levy_id, credited, delivered, k.wik_number]);
          levyNote = ` The contribution has been credited by ${credited}, as a contribution SATISFIED IN WORKS `
            + 'rather than as a waiver: the council got what it was collecting for.';
        }
      }
      return { ok: true, note: `Accepted at ${value}. The work is recorded as complete.${levyNote}` };
    });
  }

  // =========================================================================
  // WHAT NEEDS SOMEBODY, AND WHAT DOES NOT ADD UP
  // =========================================================================
  async worklist(council: string) {
    const plans = await this.tenant.query<any>(council,
      `SELECT id, code, name FROM property.contribution_plan WHERE is_active ORDER BY code`);
    const positions: any[] = [];
    for (const p of plans) positions.push({ ...p, ...(await this.planPosition(council, p.id)) });
    const [slipped, noYear, noNexus, wik, overdueLevies] = await Promise.all([
      this.tenant.query(council,
        `SELECT w.id, w.work_ref AS "workRef", w.description, w.programme_year AS "programmeYear",
                w.revised_year AS "revisedYear", w.revised_reason AS "revisedReason",
                p.code AS "planCode"
           FROM property.contribution_work w JOIN property.contribution_plan p ON p.id = w.plan_id
          WHERE w.revised_year IS NOT NULL AND w.status NOT IN ('completed','abandoned')
          ORDER BY w.programme_year LIMIT 300`),
      this.tenant.query(council,
        `SELECT w.id, w.work_ref AS "workRef", w.description, w.contribution_funded AS "contributionFunded",
                p.code AS "planCode"
           FROM property.contribution_work w JOIN property.contribution_plan p ON p.id = w.plan_id
          WHERE COALESCE(w.revised_year, w.programme_year) IS NULL
            AND w.status NOT IN ('completed','abandoned')
          ORDER BY p.code, w.sort_order LIMIT 300`),
      this.tenant.query(council,
        `SELECT w.id, w.work_ref AS "workRef", w.description, p.code AS "planCode"
           FROM property.contribution_work w JOIN property.contribution_plan p ON p.id = w.plan_id
          WHERE COALESCE(btrim(w.nexus), '') = '' AND w.status NOT IN ('completed','abandoned')
          ORDER BY p.code, w.sort_order LIMIT 300`),
      this.wikList(council, { live: 'true' }),
      this.tenant.query(council,
        `SELECT l.id, l.amount, l.levied_date AS "leviedDate", l.description,
                (current_date - l.levied_date) AS "daysSinceLevied",
                p.code AS "planCode", da.application_number AS "applicationNumber"
           FROM property.contribution_levy l
           JOIN property.contribution_plan p ON p.id = l.plan_id
           LEFT JOIN property.da_application da ON da.id = l.application_id
          WHERE l.status = 'outstanding' AND l.levied_date < current_date - 365
          ORDER BY l.levied_date LIMIT 300`),
    ]);
    const mismatched = await this.tenant.query(council,
      `SELECT m.*, p1.code AS "spentFromCode", p2.code AS "workPlanCode"
         FROM property.contribution_expenditure_mismatch m
         JOIN property.contribution_plan p1 ON p1.id = m.spent_from_plan
         JOIN property.contribution_plan p2 ON p2.id = m.work_plan
        ORDER BY m.spent_date DESC LIMIT 300`);
    return {
      plansShort: positions.filter((p) => Number(p.shortfall) > 0),
      plansHoldingTooLong: positions.filter((p) => p.heldNote),
      slipped, noYear, noNexus,
      wikAwaiting: (wik as any[]).filter((k) => k.status === 'offered'),
      wikAgreedNotDelivered: (wik as any[]).filter((k) => k.status === 'agreed'),
      overdueLevies,
      /* THE ONE GROUP THAT IS AN ERROR RATHER THAN A PIECE OF WORK. Empty in a
         council that has only ever used this product; not necessarily empty in
         one that loaded its plans from somewhere else. */
      expenditureInTheWrongPlan: mismatched,
      positions,
    };
  }

  /** The DEVELOPER'S own view of what they were levied and what it funds. */
  async forApplication(council: string, applicationId: string) {
    const levies = await this.tenant.query<any>(council,
      `SELECT l.id, l.amount, l.levied_date AS "leviedDate", l.status, l.paid_date AS "paidDate",
              l.paid_amount AS "paidAmount", l.description, l.index_factor AS "indexFactor",
              p.id AS "planId", p.code AS "planCode", p.name AS "planName", p.plan_type AS "planType"
         FROM property.contribution_levy l JOIN property.contribution_plan p ON p.id = l.plan_id
        WHERE l.application_id = $1 ORDER BY l.levied_date`, [applicationId]);
    const s: any = await this.settings(council);
    const out: any[] = [];
    for (const l of levies) {
      const payable = l.status === 'outstanding' ? await this.currentPayable(council, l.id) : null;
      const works = await this.tenant.query(council,
        `SELECT w.work_ref AS "workRef", w.description, w.category, w.status,
                COALESCE(w.revised_year, w.programme_year) AS "year",
                w.contribution_funded AS "contributionFunded"
           FROM property.contribution_work w
          WHERE w.plan_id = $1 AND w.status NOT IN ('abandoned')
          ORDER BY COALESCE(w.revised_year, w.programme_year) NULLS LAST, w.priority NULLS LAST, w.sort_order`,
        [l.planId]);
      out.push({ ...l, payable, works });
    }
    return {
      levies: out,
      councilWording: s.portalWording || null,
      /* WHAT A DEVELOPER IS ENTITLED TO BE TOLD, and it is more than the figure.
         The plan was exhibited publicly before it was adopted, the works
         schedule is in it, and the contribution is levied under it. A council
         that showed only the amount would be asking for money and declining to
         say what for. */
      note: 'A contribution is levied under a plan the council adopted after public exhibition, and the works '
        + 'schedule above is what that plan says the money is for. An outstanding contribution is INDEXED from '
        + 'the date of the consent to the date it is paid, which is why the amount payable today is not the '
        + 'amount on the consent.',
    };
  }

  // =========================================================================
  // DC-06, DC-09, DC-10: what a levy sits on, refunds, and the receipt
  // =========================================================================
  /** The land, project and due trigger of a levy, set after it was raised. */
  async setLevyDetails(council: string, user: string | null, levyId: string, dto: any) {
    const trig = dto?.dueTrigger;
    if (trig != null && !['construction_certificate', 'occupation_certificate', 'subdivision_certificate', 'by_date', 'on_consent'].includes(trig)) {
      throw new BadRequestException('Choose what makes the levy due.');
    }
    if (trig === 'by_date' && !isYmd(dto?.dueDate)) throw new BadRequestException('A levy due by a date needs that date.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.contribution_levy SET
            parcel_id = CASE WHEN $2::boolean THEN $3::uuid ELSE parcel_id END,
            property_id = CASE WHEN $4::boolean THEN $5::uuid ELSE property_id END,
            project_id = CASE WHEN $6::boolean THEN $7::uuid ELSE project_id END,
            due_trigger = COALESCE($8, due_trigger),
            due_date = CASE WHEN $9::boolean THEN $10::date ELSE due_date END,
            updated_by = $11
          WHERE id=$1 RETURNING id`,
        [levyId, dto?.parcelId !== undefined, isUuid(dto?.parcelId) ? dto.parcelId : null,
         dto?.propertyId !== undefined, isUuid(dto?.propertyId) ? dto.propertyId : null,
         dto?.projectId !== undefined, isUuid(dto?.projectId) ? dto.projectId : null,
         trig || null, dto?.dueDate !== undefined, isYmd(dto?.dueDate) ? dto.dueDate : null, user]);
      if (!r.rowCount) throw new NotFoundException('Levy not found');
      return { id: levyId };
    });
  }

  refunds(council: string, levyId?: string) {
    const p: any[] = []; let w = '';
    if (isUuid(levyId)) { p.push(levyId); w = 'WHERE r.levy_id=$1'; }
    return this.tenant.query(council,
      `SELECT r.id, r.levy_id AS "levyId", r.obligation_id AS "obligationId", r.amount, r.refund_date AS "refundDate", r.reason, p.code AS "planCode",
              l.levy_number AS "levyNumber", o.reference AS "obligationReference"
         FROM property.contribution_refund r LEFT JOIN property.contribution_plan p ON p.id=r.plan_id
         LEFT JOIN property.contribution_levy l ON l.id=r.levy_id LEFT JOIN property.planning_agreement_obligation o ON o.id=r.obligation_id
        ${w} ORDER BY r.refund_date DESC`, p);
  }

  /** The receipt for a paid levy, with the TechnologyOne receipt number where the
   *  money was taken there. */
  async levyReceiptHtml(council: string, levyId: string): Promise<string> {
    const [l] = await this.tenant.query<any>(council,
      `SELECT l.*, p.code AS plan_code, p.name AS plan_name, a.application_number, a.applicant_name, pp.formatted_address, j.journal_number
         FROM property.contribution_levy l JOIN property.contribution_plan p ON p.id=l.plan_id
         LEFT JOIN property.da_application a ON a.id=l.application_id LEFT JOIN property.property pp ON pp.id=COALESCE(l.property_id, a.property_id)
         LEFT JOIN property.gl_journal j ON j.id=l.journal_id WHERE l.id=$1`, [levyId]);
    if (!l) throw new NotFoundException('Levy not found');
    if (l.status !== 'paid') throw new BadRequestException('A receipt is issued once the contribution is paid.');
    const councilName = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'Council';
    const T = printTheme(await this.brand.tokens(council));
    const row = (k: string, v: any) => (v == null || v === '' ? '' : `<tr><td>${escH(k)}</td><td><b>${escH(v)}</b></td></tr>`);
    return `<!doctype html><html><head><meta charset="utf-8"><title>Receipt ${escH(l.levy_number)}</title><style>
      body{font-family:Arial,sans-serif;color:#222;margin:32px;font-size:13px;max-width:640px} h1{color:${T.brand};font-size:20px;margin:0 0 4px}
      table{border-collapse:collapse;width:100%;margin-top:12px} td{padding:6px 8px;border-bottom:1px solid ${T.edge}} @media print{body{margin:0}}</style></head><body>
      <h1>${escH(councilName)}: Receipt for a development contribution</h1>
      <table>${row('Levy', l.levy_number)}${row('Payment reference', l.pay_reference)}${row('Application', l.application_number)}
      ${row('Property', l.formatted_address)}${row('Plan', `${l.plan_code} ${l.plan_name}`)}${row('Contribution', l.description)}
      ${row('Date paid', ymd(l.paid_date))}${row('Amount levied', moneyH(l.amount))}${row('Index factor', l.index_factor && Number(l.index_factor) !== 1 ? String(l.index_factor) : '')}
      ${row('Amount paid', moneyH(l.paid_amount ?? l.amount))}${row('TechnologyOne receipt', l.t1_receipt_number)}${row('Ledger journal', l.journal_number)}</table>
      ${printButton(T)}</body></html>`;
  }
}
