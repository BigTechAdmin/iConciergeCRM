import { Injectable, BadRequestException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { AssetsService } from '../assets/assets.service';
import { BrandService } from '../brand/brand.service';
import { printTheme, escPrint } from '../common/print-theme';

import { round2 } from '../common/money';
/* =============================================================================
 * StatementsService — the NSW general-purpose annual financial statements (GPFS).
 *
 * Builds the full statutory package from the general ledger, every statement
 * reconciling back to it:
 *   • Income Statement                       (income − expenses = net result)
 *   • Statement of Financial Position        (A = L + E)
 *   • Statement of Cash Flows                (direct method; ties to the movement
 *                                             in cash & cash equivalents)
 *   • Statement of Changes in Equity         (opening + result + revaluation +
 *                                             transfers = closing = SoFP equity)
 *   • Special Schedule 2 (income & expenses by function)
 *   • Special Schedule 7 (asset condition & replacement cost)
 *   • Notes (cash, receivables, payables, IPP&E movement, restricted reserves)
 *
 * Every statement carries the prior-year comparative. Nothing here posts to the
 * ledger — it only reads and presents it.
 * ===========================================================================*/

const near = (a: number, b: number, eps = 0.02) => Math.abs(a - b) <= eps;

// Cash & cash equivalents, and the classification anchors for the cash-flow.
const CASH = ['1100', '1150'];
const PPE = ['1400', '1490'];

/* A DTO, so camelCase. It used to be `start_date`/`end_date`/`is_current`
   straight off the column, and because every one of the ten annual-statement
   endpoints returns this row inside its answer, that single un-aliased SELECT
   was ten endpoints handing a client a raw column name. db/apishapetest.js
   counts those; this is ten of them closed in one line. */
type YearRow = { id: string; code: string; label: string; startDate: string; endDate: string; isCurrent: boolean; status: string };

@Injectable()
export class StatementsService {
  constructor(
    private readonly tenant: TenantService,
    private readonly finance: FinanceService,
    private readonly assets: AssetsService,
    private readonly brand: BrandService,
  ) {}

  // ---- year helpers ---------------------------------------------------------
  private async year(council: string, yearId?: string): Promise<YearRow> {
    const y = (await this.tenant.query<any>(council,
      `SELECT id, code, label, start_date::text AS "startDate", end_date::text AS "endDate", is_current AS "isCurrent", status
         FROM property.financial_year WHERE ${yearId ? 'id=$1' : 'is_current'} LIMIT 1`, yearId ? [yearId] : []))[0];
    if (!y) throw new BadRequestException('No financial year found');
    return y;
  }
  private async priorYear(council: string, y: YearRow): Promise<YearRow | null> {
    return (await this.tenant.query<any>(council,
      `SELECT id, code, label, start_date::text AS "startDate", end_date::text AS "endDate", is_current AS "isCurrent", status
         FROM property.financial_year WHERE end_date < $1::date ORDER BY end_date DESC LIMIT 1`, [y.startDate]))[0] || null;
  }

  /** Account nets over a scope. Returns rows keyed by code with raw debit/credit. */
  private async nets(council: string, opts: { toDate?: string; beforeDate?: string; yearId?: string; excludeClose?: boolean; fund?: string } = {}) {
    const params: any[] = []; const where: string[] = [`j.status<>'draft'`];
    if (opts.toDate) { params.push(opts.toDate); where.push(`j.journal_date<=$${params.length}`); }
    if (opts.beforeDate) { params.push(opts.beforeDate); where.push(`j.journal_date<$${params.length}`); }
    if (opts.yearId) { params.push(opts.yearId); where.push(`j.financial_year_id=$${params.length}`); }
    if (opts.fund) { params.push(opts.fund); where.push(`j.fund=$${params.length}`); }
    if (opts.excludeClose) where.push(`j.source<>'close'`);
    return this.tenant.query<any>(council,
      `SELECT a.code, a.name, a.account_type AS "accountType", a.normal_side AS "normalSide",
              COALESCE(sum(e.debit) FILTER (WHERE j.id IS NOT NULL),0) AS debit,
              COALESCE(sum(e.credit) FILTER (WHERE j.id IS NOT NULL),0) AS credit
         FROM property.gl_account a
         LEFT JOIN property.gl_entry e ON e.account_id=a.id
         LEFT JOIN property.gl_journal j ON j.id=e.journal_id AND ${where.join(' AND ')}
        GROUP BY a.id ORDER BY a.sort_order, a.code`, params);
  }
  /** Signed balance of one account in its natural (normal-side) direction. */
  private bal(rows: any[], code: string): number {
    const r = rows.find((x) => x.code === code);
    if (!r) return 0;
    const d = Number(r.debit), c = Number(r.credit);
    return round2(r.normalSide === 'debit' ? d - c : c - d);
  }
  private sum(rows: any[], codes: string[]): number { return round2(codes.reduce((s, c) => s + this.bal(rows, c), 0)); }

  /** Financial years for the statement-year picker (newest first). */
  years(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, label, start_date::text AS "startDate", end_date::text AS "endDate", is_current AS "isCurrent", status
         FROM property.financial_year ORDER BY start_date DESC`);
  }

  // ---- 1. Income statement (with comparative) -------------------------------
  async incomeStatement(council: string, yearId?: string) {
    const y = await this.year(council, yearId);
    const prior = await this.priorYear(council, y);
    const current = await this.finance.incomeStatement(council, y.id);
    const comparative = prior ? await this.finance.incomeStatement(council, prior.id) : null;
    return { year: y, priorYear: prior, current, comparative };
  }

  // ---- 2. Statement of financial position (with comparative) ----------------
  async financialPosition(council: string, yearId?: string) {
    const y = await this.year(council, yearId);
    const prior = await this.priorYear(council, y);
    const current = await this.finance.balanceSheet(council, y.endDate);
    const comparative = prior ? await this.finance.balanceSheet(council, prior.endDate) : null;
    return { year: y, priorYear: prior, current, comparative };
  }

  // ---- 3. Statement of cash flows (direct method) ---------------------------
  /** Classify a whole cash-bearing journal by its non-cash legs. */
  private classifyJournal(legs: Array<{ code: string; accountType: string; debit: number; credit: number }>) {
    const nonCash = legs.filter((l) => !CASH.includes(l.code));
    if (nonCash.some((l) => PPE.includes(l.code))) return 'investing';
    // financing = borrowings (none in the base chart) or contributed equity moved through cash
    if (nonCash.some((l) => l.accountType === 'equity')) return 'financing';
    return 'operating';
  }
  /** Operating sub-line for a journal, from its largest non-cash leg. */
  private operatingLine(legs: Array<{ code: string; debit: number; credit: number }>): { label: string; kind: 'receipt' | 'payment' } {
    const nonCash = legs.filter((l) => !CASH.includes(l.code));
    let top = nonCash[0]; let topAmt = -1;
    for (const l of nonCash) { const a = Math.abs(Number(l.debit) - Number(l.credit)); if (a > topAmt) { topAmt = a; top = l; } }
    const code = top?.code || '';
    const M: Record<string, { label: string; kind: 'receipt' | 'payment' }> = {
      '1200': { label: 'Rates & annual charges', kind: 'receipt' },
      '4100': { label: 'Rates & annual charges', kind: 'receipt' },
      '4200': { label: 'Interest & investment revenue', kind: 'receipt' },
      '4600': { label: 'Interest & investment revenue', kind: 'receipt' },
      '4300': { label: 'User charges, fees & other', kind: 'receipt' },
      '4400': { label: 'User charges & fees', kind: 'receipt' },
      '1210': { label: 'User charges, fees & other', kind: 'receipt' },
      '4500': { label: 'Grants & contributions', kind: 'receipt' },
      '2100': { label: 'Payments to suppliers (materials & contracts)', kind: 'payment' },
      '5400': { label: 'Materials & contracts', kind: 'payment' },
      '5300': { label: 'Payments to employees', kind: 'payment' },
      '5100': { label: 'Other operating payments', kind: 'payment' },
      '5200': { label: 'Other operating payments', kind: 'payment' },
      '5600': { label: 'Other operating payments', kind: 'payment' },
      '1300': { label: 'Net GST', kind: 'payment' },
      '2200': { label: 'Net GST', kind: 'payment' },
    };
    return M[code] || { label: 'Other operating', kind: 'receipt' };
  }

  private async cashFlowFor(council: string, y: YearRow) {
    const openRows = await this.nets(council, { beforeDate: y.startDate });
    const endRows = await this.nets(council, { toDate: y.endDate });
    const cashOpen = this.sum(openRows, CASH);
    const cashClose = this.sum(endRows, CASH);

    // every entry in the year, grouped by journal
    const entries = await this.tenant.query<any>(council,
      `SELECT j.id AS jid, a.code, a.account_type AS "accountType", e.debit, e.credit
         FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' AND j.financial_year_id=$1
         JOIN property.gl_account a ON a.id=e.account_id`, [y.id]);
    const byJournal = new Map<string, any[]>();
    for (const e of entries) { const arr = byJournal.get(e.jid) || []; arr.push(e); byJournal.set(e.jid, arr); }

    const operating = new Map<string, { label: string; kind: 'receipt' | 'payment'; amount: number }>();
    let investing = 0, financing = 0;
    const investLines = new Map<string, number>();
    for (const legs of byJournal.values()) {
      const netCash = round2(legs.filter((l) => CASH.includes(l.code)).reduce((s, l) => s + (Number(l.debit) - Number(l.credit)), 0));
      if (netCash === 0) continue;                       // no cash effect
      const cat = this.classifyJournal(legs);
      if (cat === 'investing') {
        investing = round2(investing + netCash);
        const key = netCash < 0 ? 'Purchase of infrastructure, property, plant & equipment' : 'Proceeds from sale of assets';
        investLines.set(key, round2((investLines.get(key) || 0) + netCash));
      } else if (cat === 'financing') {
        financing = round2(financing + netCash);
      } else {
        const line = this.operatingLine(legs);
        const cur = operating.get(line.label) || { ...line, amount: 0 };
        cur.amount = round2(cur.amount + netCash);
        operating.set(line.label, cur);
      }
    }

    const opLines = [...operating.values()].filter((l) => l.amount !== 0);
    const receipts = opLines.filter((l) => l.amount > 0).map((l) => ({ label: l.label, amount: l.amount })).sort((a, b) => b.amount - a.amount);
    const payments = opLines.filter((l) => l.amount < 0).map((l) => ({ label: l.label, amount: l.amount })).sort((a, b) => a.amount - b.amount);
    const operatingTotal = round2(opLines.reduce((s, l) => s + l.amount, 0));
    const investingLines = [...investLines.entries()].map(([label, amount]) => ({ label, amount: round2(amount) })).filter((l) => l.amount !== 0);
    const netCashFlow = round2(operatingTotal + investing + financing);

    return {
      operating: { receipts, payments, total: operatingTotal },
      investing: { lines: investingLines, total: round2(investing) },
      financing: { total: round2(financing) },
      netCashFlow,
      cashOpen, cashClose,
      // by construction net cash flow should equal the movement in cash
      reconciles: near(netCashFlow, round2(cashClose - cashOpen)),
      movementInCash: round2(cashClose - cashOpen),
    };
  }
  async cashFlow(council: string, yearId?: string) {
    const y = await this.year(council, yearId);
    const prior = await this.priorYear(council, y);
    const current = await this.cashFlowFor(council, y);
    const comparative = prior ? await this.cashFlowFor(council, prior) : null;
    return { year: y, priorYear: prior, current, comparative };
  }

  // ---- 4. Statement of changes in equity ------------------------------------
  private async changesInEquityFor(council: string, y: YearRow) {
    const openRows = await this.nets(council, { beforeDate: y.startDate });
    const bsEnd = await this.finance.balanceSheet(council, y.endDate);
    const endRows = await this.nets(council, { toDate: y.endDate });
    const is = await this.finance.incomeStatement(council, y.id);

    const openAS = this.bal(openRows, '3100'), openRR = this.bal(openRows, '3400'), openOR = this.sum(openRows, ['3200', '3300']);
    const closeRR = this.bal(endRows, '3400');
    const closeOR = this.sum(endRows, ['3200', '3300']);
    const closeAS = round2(bsEnd.totalEquity - closeRR - closeOR);   // absorbs the (uncosed) net result
    const netResult = round2(is.netResult);
    const revaluation = round2(closeRR - openRR);
    const transferOR = round2(closeOR - openOR);
    const transferAS = round2(closeAS - openAS - netResult);          // = −transferOR when only inter-fund transfers

    return {
      opening: { accumulatedSurplus: openAS, revaluationReserve: openRR, otherReserves: openOR, total: round2(openAS + openRR + openOR) },
      netResult: { accumulatedSurplus: netResult, revaluationReserve: 0, otherReserves: 0, total: netResult },
      revaluation: { accumulatedSurplus: 0, revaluationReserve: revaluation, otherReserves: 0, total: revaluation },
      transfers: { accumulatedSurplus: transferAS, revaluationReserve: 0, otherReserves: transferOR, total: round2(transferAS + transferOR) },
      closing: { accumulatedSurplus: closeAS, revaluationReserve: closeRR, otherReserves: closeOR, total: round2(closeAS + closeRR + closeOR) },
      tiesToPosition: near(round2(closeAS + closeRR + closeOR), round2(bsEnd.totalEquity)),
      positionEquity: round2(bsEnd.totalEquity),
    };
  }
  async changesInEquity(council: string, yearId?: string) {
    const y = await this.year(council, yearId);
    const prior = await this.priorYear(council, y);
    const current = await this.changesInEquityFor(council, y);
    const comparative = prior ? await this.changesInEquityFor(council, prior) : null;
    return { year: y, priorYear: prior, current, comparative };
  }

  // ---- 5. Special Schedule 2 (by function) ----------------------------------
  async specialSchedule2(council: string, yearId?: string) {
    const y = await this.year(council, yearId);
    const prior = await this.priorYear(council, y);
    const current = await this.finance.byFunction(council, y.id);
    const comparative = prior ? await this.finance.byFunction(council, prior.id) : null;
    return { year: y, priorYear: prior, current, comparative };
  }

  // ---- 6. Special Schedule 7 (asset condition) ------------------------------
  async specialSchedule7(council: string) {
    return this.assets.specialSchedule7(council);
  }

  // ---- Special Schedule 1 (permissible income for general rates) -------------
  /** Reconciles the general rates actually levied to the IPART-permissible
   *  general income: last year's permissible income grown by the rate peg (and
   *  any special variation) plus adjustments. Only ordinary/general rates count —
   *  annual charges (DWM, stormwater) are excluded. */
  async specialSchedule1(council: string, yearId?: string) {
    const y = await this.year(council, yearId);
    const prior = await this.priorYear(council, y);
    const generalLevied = async (fyId: string) => round2(Number((await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(ac.amount),0) AS v FROM property.assessment_charge ac JOIN property.rate_charge rc ON rc.id=ac.rate_charge_id
        WHERE ac.financial_year_id=$1 AND lower(rc.charge_kind)='general'`, [fyId]))[0].v));
    const actual = await generalLevied(y.id);
    const pi = (await this.tenant.query<any>(council, `SELECT * FROM property.permissible_income WHERE financial_year_id=$1`, [y.id]))[0];
    const priorActual = prior ? await generalLevied(prior.id) : 0;
    const notionalPrior = pi ? round2(Number(pi.notional_prior)) : priorActual;
    const peg = Number((await this.tenant.query<any>(council, `SELECT rate_peg_percent AS p FROM property.financial_year WHERE id=$1`, [y.id]))[0]?.p ?? 0);
    const sv = pi ? Number(pi.special_variation_pct || 0) : 0;
    const v = (k: string) => (pi ? round2(Number(pi[k] || 0)) : 0);
    /* ML-07: the IPART permissible income framework, in the order Special
       Schedule 1 sets it out. Notional general income is last year's yield
       adjusted for valuation changes; the rate peg (or the special variation)
       grows it; the Crown land adjustment, last year's carry forward (a
       catch-up added, an excess deducted), prior year adjustments and the
       valuation objections claimed last year follow; an expiring variation
       comes off. Every new figure defaults to nil, so a council that enters
       none of them gets the figure this schedule always gave. */
    const valuationAdjustment = v('valuation_adjustment');
    const notionalIncome = round2(notionalPrior + valuationAdjustment);
    const pegAmount = round2(notionalIncome * peg / 100);
    const svAmount = round2(notionalIncome * sv / 100);
    const crownLandAdjustment = v('crown_land_adjustment');
    const catchUp = v('catch_up');
    const excessBroughtForward = v('excess_brought_forward');
    const priorYearAdjustment = v('prior_year_adjustment');
    const valuationObjections = v('valuation_objections');
    const expiringVariation = v('expiring_variation');
    const permissibleIncome = round2(notionalIncome + pegAmount + svAmount + crownLandAdjustment + catchUp - excessBroughtForward + priorYearAdjustment - valuationObjections - expiringVariation);
    const variance = round2(actual - permissibleIncome);
    const withinLimit = variance <= Math.max(0.001 * permissibleIncome, 0.5); // must not EXCEED permissible (small tolerance)
    // What this year carries to the next: income not taken (a catch-up) or taken over the limit (an excess, to come off next year).
    const catchUpOrExcess = round2(permissibleIncome - actual);
    return {
      year: y, priorYear: prior,
      notionalPrior, valuationAdjustment, notionalIncome, ratePegPercent: peg, pegAmount, specialVariationPct: sv, specialVariationAmount: svAmount,
      crownLandAdjustment, catchUp, excessBroughtForward, priorYearAdjustment, valuationObjections, expiringVariation, permissibleIncome,
      actualGeneralIncome: actual, variance, withinLimit,
      carryForward: { catchUp: catchUpOrExcess > 0 ? catchUpOrExcess : 0, excess: catchUpOrExcess < 0 ? -catchUpOrExcess : 0 },
      entered: !!pi,
    };
  }

  /** ML-07: the figures Special Schedule 1 needs that only the council knows. */
  async savePermissibleIncome(council: string, user: string | null, b: any) {
    const y = await this.year(council, b?.yearId);
    const n = (k: string) => { const x = Number(b?.[k] ?? 0); if (!Number.isFinite(x)) throw new BadRequestException(`${k} must be a number.`); return round2(x); };
    const f = { notional_prior: n('notionalPrior'), special_variation_pct: n('specialVariationPct'), expiring_variation: n('expiringVariation'), valuation_adjustment: n('valuationAdjustment'),
      catch_up: n('catchUp'), crown_land_adjustment: n('crownLandAdjustment'), prior_year_adjustment: n('priorYearAdjustment'), excess_brought_forward: n('excessBroughtForward'), valuation_objections: n('valuationObjections') };
    if (f.catch_up < 0 || f.excess_brought_forward < 0 || f.valuation_objections < 0 || f.expiring_variation < 0) throw new BadRequestException('A catch-up, an excess, valuation objections and an expiring variation are entered as positive amounts; the schedule adds or deducts each.');
    const keys = Object.keys(f) as Array<keyof typeof f>;
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.permissible_income (financial_year_id, ${keys.join(', ')}, notes) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')}, $${keys.length + 2})
       ON CONFLICT (financial_year_id) DO UPDATE SET ${keys.map((k) => `${k} = EXCLUDED.${k}`).join(', ')}, notes = EXCLUDED.notes, updated_at = now()`,
      [y.id, ...keys.map((k) => f[k]), String(b?.notes || '').trim() || null]));
    return this.specialSchedule1(council, y.id);
  }

  // ---- Special Purpose Financial Statements (NCP business activities) --------
  /** A special-purpose income statement + balance sheet for each declared
   *  business activity fund (Water, Sewer, DWM), from the fund-tagged ledger,
   *  with the National Competition Policy notional income-tax adjustment. */
  async spfs(council: string, yearId?: string) {
    const y = await this.year(council, yearId);
    const NCP_TAX = 0.25; // indicative notional income-tax rate
    const businesses = [
      { fund: 'water', name: 'Water Supply Business' },
      { fund: 'sewer', name: 'Sewerage Business' },
      { fund: 'dwm', name: 'Domestic Waste Management' },
    ];
    const out: any[] = [];
    for (const b of businesses) {
      const yr = await this.nets(council, { yearId: y.id, fund: b.fund, excludeClose: true });
      const end = await this.nets(council, { toDate: y.endDate, fund: b.fund });
      const income = round2(yr.filter((r: any) => r.accountType === 'income').reduce((s: number, r: any) => s + (Number(r.credit) - Number(r.debit)), 0));
      const expenses = round2(yr.filter((r: any) => r.accountType === 'expense').reduce((s: number, r: any) => s + (Number(r.debit) - Number(r.credit)), 0));
      const surplusBeforeTax = round2(income - expenses);
      const notionalIncomeTax = round2(Math.max(0, surplusBeforeTax) * NCP_TAX);
      const surplusAfterTax = round2(surplusBeforeTax - notionalIncomeTax);
      const assets = round2(end.filter((r: any) => r.accountType === 'asset').reduce((s: number, r: any) => s + (Number(r.debit) - Number(r.credit)), 0));
      const liabilities = round2(end.filter((r: any) => r.accountType === 'liability').reduce((s: number, r: any) => s + (Number(r.credit) - Number(r.debit)), 0));
      const equity = round2(assets - liabilities);
      const returnOnAssetsPct = assets > 0 ? round2(surplusBeforeTax / assets * 100) : null;
      out.push({ fund: b.fund, name: b.name, income, expenses, surplusBeforeTax, notionalIncomeTax, surplusAfterTax, assets, liabilities, equity, returnOnAssetsPct, hasActivity: income !== 0 || expenses !== 0 || assets !== 0 || liabilities !== 0 });
    }
    return { year: y, notionalTaxRatePct: round2(NCP_TAX * 100), businesses: out };
  }

  // ---- 7. Notes -------------------------------------------------------------
  /**
   * Note 17 — Borrowings, from the loans register's amortising schedule. The
   * outstanding balance as at a date is the contractual balance (principal less
   * the principal of repayments falling due up to that date); the current portion
   * is the principal due in the following 12 months. Also returns the year's debt
   * service (principal + interest falling due within the year) for the ratio.
   */
  private async borrowingsNote(council: string, y: YearRow) {
    const loans = await this.tenant.query<any>(council,
      `SELECT b.fund, b.principal,
              COALESCE((SELECT sum(r.principal) FROM property.borrowing_repayment r WHERE r.borrowing_id=b.id AND r.due_date <= $1),0) AS repaid_to_end,
              COALESCE((SELECT sum(r.principal) FROM property.borrowing_repayment r WHERE r.borrowing_id=b.id AND r.due_date > $1 AND r.due_date <= ($1::date + interval '12 months')),0) AS current_portion
         FROM property.borrowing b WHERE b.status <> 'cancelled'`, [y.endDate]);
    const ds = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(r.principal),0) AS principal, COALESCE(sum(r.interest),0) AS interest
         FROM property.borrowing_repayment r JOIN property.borrowing b ON b.id=r.borrowing_id
        WHERE b.status <> 'cancelled' AND r.due_date >= $1 AND r.due_date <= $2`, [y.startDate, y.endDate]))[0];
    let outstanding = 0, current = 0;
    const fundMap = new Map<string, number>();
    for (const l of loans) {
      const out = round2(Number(l.principal) - Number(l.repaid_to_end));
      if (out <= 0) continue;
      const cur = Math.min(out, round2(Number(l.current_portion)));
      outstanding = round2(outstanding + out);
      current = round2(current + cur);
      fundMap.set(l.fund || 'general', round2((fundMap.get(l.fund || 'general') || 0) + out));
    }
    const principalThisYear = round2(Number(ds.principal));
    const interestThisYear = round2(Number(ds.interest));
    return {
      title: 'Borrowings', outstanding, current, nonCurrent: round2(outstanding - current),
      byFund: [...fundMap.entries()].map(([fund, amount]) => ({ fund, amount })),
      principalThisYear, interestThisYear, debtServiceThisYear: round2(principalThisYear + interestThisYear),
    };
  }

  private async notesFor(council: string, y: YearRow, prior: YearRow | null) {
    const end = await this.nets(council, { toDate: y.endDate });
    const priorEnd = prior ? await this.nets(council, { toDate: prior.endDate }) : [];
    const twoCol = (codes: Array<[string, string]>) => codes.map(([code, label]) => ({ code, label, current: this.bal(end, code), prior: prior ? this.bal(priorEnd, code) : null }));

    // IPP&E movement (Note). Opening-balance journals (source opening/asset-opening)
    // are the OPENING position even when dated on day one of the year; real in-year
    // movements exclude them, and revaluations (journals that also touch the
    // revaluation reserve 3400) are shown apart from acquisitions.
    const ppeCloseGross = this.bal(end, '1400'), accumClose = this.bal(end, '1490');
    const openRow = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(CASE WHEN a.code='1400' THEN e.debit-e.credit ELSE 0 END),0) AS gross,
              COALESCE(sum(CASE WHEN a.code='1490' THEN e.credit-e.debit ELSE 0 END),0) AS accum
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id
         JOIN property.gl_account a ON a.id=e.account_id
        WHERE j.status<>'draft' AND a.code IN ('1400','1490')
          AND (j.journal_date < $1::date OR j.source IN ('opening','asset-opening'))`, [y.startDate]))[0];
    const ppeOpenGross = round2(Number(openRow.gross)), accumOpen = round2(Number(openRow.accum));
    // revaluation gross-up = net movement on 1400 in in-year journals that also hit 3400
    const revalRow = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit-e.credit),0) AS g FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id=e.journal_id
         JOIN property.gl_account a ON a.id=e.account_id
        WHERE j.status<>'draft' AND j.financial_year_id=$1 AND j.source NOT IN ('opening','asset-opening')
          AND a.code='1400' AND EXISTS (SELECT 1 FROM property.gl_entry e2 JOIN property.gl_account a2 ON a2.id=e2.account_id WHERE e2.journal_id=j.id AND a2.code='3400')`, [y.id]))[0];
    const revaluation = round2(Number(revalRow.g));
    // real acquisitions / disposals = 1400 moves in in-year, non-opening, non-revaluation journals
    const mvRow = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit),0) AS dr, COALESCE(sum(e.credit),0) AS cr FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id=e.journal_id
         JOIN property.gl_account a ON a.id=e.account_id
        WHERE j.status<>'draft' AND j.financial_year_id=$1 AND j.source NOT IN ('opening','asset-opening')
          AND a.code='1400' AND NOT EXISTS (SELECT 1 FROM property.gl_entry e2 JOIN property.gl_account a2 ON a2.id=e2.account_id WHERE e2.journal_id=j.id AND a2.code='3400')`, [y.id]))[0];
    const additions = round2(Number(mvRow.dr));
    const disposalsCost = round2(Number(mvRow.cr));
    const accumRow = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.credit),0) AS cr, COALESCE(sum(e.debit),0) AS dr FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id=e.journal_id
         JOIN property.gl_account a ON a.id=e.account_id
        WHERE j.status<>'draft' AND j.financial_year_id=$1 AND j.source NOT IN ('opening','asset-opening') AND a.code='1490'
          AND NOT EXISTS (SELECT 1 FROM property.gl_entry e2 JOIN property.gl_account a2 ON a2.id=e2.account_id WHERE e2.journal_id=j.id AND a2.code='3400')`, [y.id]))[0];
    const depreciation = round2(Number(accumRow.cr));             // Cr 1490 = charge for the year
    const accumOnDisposal = round2(Number(accumRow.dr));          // Dr 1490 = accum removed on disposal

    return {
      cash: { title: 'Cash & cash equivalents', lines: twoCol([['1100', 'Cash at bank'], ['1150', 'Cash — investments']]), total: this.sum(end, CASH), priorTotal: prior ? this.sum(priorEnd, CASH) : null },
      receivables: { title: 'Receivables', lines: twoCol([['1200', 'Rates & annual charges'], ['1210', 'Sundry debtors'], ['1300', 'GST receivable']]), total: this.sum(end, ['1200', '1210', '1300']), priorTotal: prior ? this.sum(priorEnd, ['1200', '1210', '1300']) : null },
      payables: { title: 'Payables', lines: twoCol([['2100', 'Creditors'], ['2200', 'GST payable'], ['2300', 'Income received in advance'], ['2400', 'Provisions & accruals']]), total: this.sum(end, ['2100', '2200', '2300', '2400']), priorTotal: prior ? this.sum(priorEnd, ['2100', '2200', '2300', '2400']) : null },
      ippe: {
        title: 'Infrastructure, property, plant & equipment',
        grossOpen: ppeOpenGross, additions, revaluation, disposalsCost, grossClose: ppeCloseGross,
        accumOpen, depreciation, accumOnDisposal, accumClose,
        carryingOpen: round2(ppeOpenGross - accumOpen), carryingClose: round2(ppeCloseGross - accumClose),
      },
      reserves: { title: 'Restricted reserves & revaluation reserve', lines: twoCol([['3200', 'Externally restricted reserves'], ['3300', 'Internally restricted reserves'], ['3400', 'Asset revaluation reserve']]), total: this.sum(end, ['3200', '3300', '3400']), priorTotal: prior ? this.sum(priorEnd, ['3200', '3300', '3400']) : null },
      borrowings: await this.borrowingsNote(council, y),
    };
  }
  async notes(council: string, yearId?: string) {
    const y = await this.year(council, yearId);
    const prior = await this.priorYear(council, y);
    return { year: y, priorYear: prior, notes: await this.notesFor(council, y, prior) };
  }

  // ---- 8. Statutory performance ratios --------------------------------------
  /**
   * The NSW OLG performance-measurement ratios (the "Your Council" indicators),
   * computed from the ledger and the asset register. Each ratio reports its value,
   * the OLG benchmark and whether it meets it. Ratios that need data the system
   * doesn't yet model (borrowings, a maintenance register, a cost-to-bring-to-
   * satisfactory-standard estimate) are returned flagged `requiresData` rather
   * than fabricated, so the report is honest about its limits.
   */
  private async ratiosFor(council: string, y: YearRow, prior: YearRow | null) {
    const is = await this.finance.incomeStatement(council, y.id);
    const endRows = await this.nets(council, { toDate: y.endDate });
    const openRows = await this.nets(council, { beforeDate: y.startDate });
    const cf = await this.cashFlowFor(council, y);
    const notes = await this.notesFor(council, y, prior);
    const ss7 = await this.assets.specialSchedule7(council);

    const inc = (code: string) => is.income.find((r: any) => r.code === code)?.amount || 0;
    const exp = (code: string) => is.expenses.find((r: any) => r.code === code)?.amount || 0;
    const gain = inc('4700'), loss = exp('5700'), grants = inc('4500'), ratesIncome = inc('4100');
    const totalIncome = round2(is.totalIncome), totalExpenses = round2(is.totalExpenses);

    const operatingRevenue = round2(totalIncome - gain);
    const operatingExpenses = round2(totalExpenses - loss);
    const currentAssets = this.sum(endRows, ['1100', '1150', '1200', '1210', '1300']);
    const currentLiabs = this.sum(endRows, ['2100', '2200', '2300', '2400']);
    const extRestricted = this.bal(endRows, '3200');
    const unrestrictedCA = round2(currentAssets - extRestricted);
    const endRates = this.bal(endRows, '1200'), openRates = this.bal(openRows, '1200');
    const collectible = round2(openRates + ratesIncome);
    const cash = this.sum(endRows, ['1100', '1150']);
    const annualPayments = round2(Math.abs(cf.operating.payments.reduce((s: number, l: any) => s + l.amount, 0)) + Math.max(0, -cf.financing.total));
    const additions = notes.ippe.additions, depreciation = notes.ippe.depreciation;

    const R = (code: string, name: string, category: 'financial' | 'infrastructure', value: number | null, unit: string, benchmark: string, meets: boolean | null, note?: string, requiresData = false) =>
      ({ code, name, category, value: value == null ? null : round2(value), unit, benchmark, meets, note: note || null, requiresData });

    const ratios = [
      R('operating_performance', 'Operating performance ratio', 'financial',
        operatingRevenue ? (operatingRevenue - operatingExpenses) / operatingRevenue * 100 : null, '%', '≥ 0%',
        operatingRevenue ? (operatingRevenue - operatingExpenses) >= 0 : null,
        'Operating revenue and expenses exclude gains/losses on disposal. Capital grants are not separately modelled, so all grants are treated as operating.'),
      R('own_source_revenue', 'Own-source operating revenue ratio', 'financial',
        totalIncome ? (totalIncome - grants) / totalIncome * 100 : null, '%', '≥ 60%',
        totalIncome ? (totalIncome - grants) / totalIncome * 100 >= 60 : null,
        'Own-source = total income less grants & contributions.'),
      R('unrestricted_current', 'Unrestricted current ratio', 'financial',
        currentLiabs > 0 ? unrestrictedCA / currentLiabs : null, 'x', '≥ 1.5x',
        currentLiabs > 0 ? (unrestrictedCA / currentLiabs) >= 1.5 : null,
        currentLiabs > 0 ? 'Current assets less externally restricted reserves, over current liabilities (restricted-cash split is approximated by the externally restricted reserve).' : 'No current liabilities on the ledger.',
        currentLiabs <= 0),
      // Debt service cover = operating result before interest & depreciation over
      // the year's principal + interest repayments (from the loans register).
      ...(() => {
        const bw = notes.borrowings;
        const denom = round2(bw.principalThisYear + bw.interestThisYear);
        if (denom <= 0) {
          return [R('debt_service_cover', 'Debt service cover ratio', 'financial', null, 'x', '> 2x', null,
            'No loan repayments fall due this year (the borrowings register is empty).', true)];
        }
        const numerator = round2((operatingRevenue - operatingExpenses) + depreciation + bw.interestThisYear);
        return [R('debt_service_cover', 'Debt service cover ratio', 'financial', numerator / denom, 'x', '> 2x', (numerator / denom) > 2,
          'Operating result before interest & depreciation over principal + interest repayments for the year (from the loans/borrowings register).')];
      })(),
      R('rates_outstanding', 'Rates & annual charges outstanding percentage', 'financial',
        collectible > 0 ? endRates / collectible * 100 : null, '%', '< 5% (metro) / < 10% (rural)',
        collectible > 0 ? (endRates / collectible * 100) < 10 : null,
        'Outstanding rates debtors (1200) at year end over collectible (opening debtors + rates levied).'),
      R('cash_expense_cover', 'Cash expense cover ratio', 'financial',
        annualPayments > 0 ? cash / annualPayments * 12 : null, 'months', '> 3 months',
        annualPayments > 0 ? (cash / annualPayments * 12) > 3 : null,
        'Cash & cash equivalents over monthly cash payments from operating & financing activities.'),
      R('asset_renewals', 'Building & infrastructure asset renewals ratio', 'infrastructure',
        depreciation > 0 ? additions / depreciation * 100 : null, '%', '≥ 100%',
        depreciation > 0 ? (additions / depreciation * 100) >= 100 : null,
        'Renewals are not yet separated from new capital works — uses total IPP&E additions as a proxy for renewals.'),
      R('infrastructure_backlog', 'Infrastructure backlog ratio', 'infrastructure', null, '%', '< 2%', null,
        'Requires a cost-to-bring-assets-to-a-satisfactory-standard estimate per asset (not yet captured in Special Schedule 7).', true),
      R('asset_maintenance', 'Asset maintenance ratio', 'infrastructure', null, '%', '≥ 100%', null,
        'Requires actual vs required maintenance from a maintenance register (not yet modelled).', true),
    ];
    const infraCarrying = round2(ss7.totals.carrying);
    return { ratios, meta: { operatingRevenue, operatingExpenses, currentAssets, currentLiabs, infraCarrying } };
  }
  async performanceRatios(council: string, yearId?: string) {
    const y = await this.year(council, yearId);
    const prior = await this.priorYear(council, y);
    const current = await this.ratiosFor(council, y, prior);
    return { year: y, priorYear: prior, ...current };
  }

  // ---- The full package -----------------------------------------------------
  async annualStatements(council: string, yearId?: string) {
    const y = await this.year(council, yearId);
    const prior = await this.priorYear(council, y);
    const [incomeStatement, financialPosition, cashFlow, changesInEquity, specialSchedule2, specialSchedule7, notesObj, ratios] = await Promise.all([
      this.finance.incomeStatement(council, y.id),
      this.finance.balanceSheet(council, y.endDate),
      this.cashFlowFor(council, y),
      this.changesInEquityFor(council, y),
      this.finance.byFunction(council, y.id),
      this.assets.specialSchedule7(council),
      this.notesFor(council, y, prior),
      this.ratiosFor(council, y, prior),
    ]);
    const comp = prior ? await Promise.all([
      this.finance.incomeStatement(council, prior.id),
      this.finance.balanceSheet(council, prior.endDate),
      this.cashFlowFor(council, prior),
      this.changesInEquityFor(council, prior),
      this.finance.byFunction(council, prior.id),
    ]) : null;
    return {
      year: y, priorYear: prior,
      incomeStatement: { current: incomeStatement, comparative: comp?.[0] || null },
      financialPosition: { current: financialPosition, comparative: comp?.[1] || null },
      cashFlow: { current: cashFlow, comparative: comp?.[2] || null },
      changesInEquity: { current: changesInEquity, comparative: comp?.[3] || null },
      specialSchedule1: await this.specialSchedule1(council, y.id),
      specialSchedule2: { current: specialSchedule2, comparative: comp?.[4] || null },
      specialSchedule7,
      spfs: await this.spfs(council, y.id),
      notes: notesObj,
      performanceRatios: ratios,
    };
  }

  // ---- Printable HTML package ----------------------------------------------
  private m(v: any) { const n = Number(v) || 0; const s = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 }); return n < 0 ? `(${s})` : s; }
  async annualStatementsHtml(council: string, yearId?: string): Promise<string> {
    const p = await this.annualStatements(council, yearId);
    const T = printTheme(await this.brand.tokens(council));
    const y = p.year, py = p.priorYear;
    const cy = y.code, pyc = py?.code || '—';
    const row = (label: string, cur: any, prior: any, opts: { bold?: boolean; indent?: number } = {}) =>
      `<tr style="${opts.bold ? 'font-weight:700;' : ''}"><td style="padding-left:${(opts.indent || 0) * 18 + 8}px">${escPrint(label)}</td><td class=n>${this.m(cur)}</td><td class=n>${prior == null ? '' : this.m(prior)}</td></tr>`;
    const is = p.incomeStatement, sofp = p.financialPosition, cf = p.cashFlow, soce = p.changesInEquity, ss2 = p.specialSchedule2, nn = p.notes;

    const incomeRows = is.current.income.map((r: any) => row(r.name, r.amount, is.comparative?.income.find((x: any) => x.code === r.code)?.amount ?? 0, { indent: 1 })).join('');
    const expenseRows = is.current.expenses.map((r: any) => row(r.name, r.amount, is.comparative?.expenses.find((x: any) => x.code === r.code)?.amount ?? 0, { indent: 1 })).join('');
    const assetRows = sofp.current.assets.map((r: any) => row(r.name, r.amount, sofp.comparative?.assets.find((x: any) => x.code === r.code)?.amount ?? 0, { indent: 1 })).join('');
    const liabRows = sofp.current.liabilities.map((r: any) => row(r.name, r.amount, sofp.comparative?.liabilities.find((x: any) => x.code === r.code)?.amount ?? 0, { indent: 1 })).join('');
    const eqRows = sofp.current.equity.map((r: any) => row(r.name, r.amount, sofp.comparative?.equity.find((x: any) => x.code === r.code)?.amount ?? 0, { indent: 1 }));
    // present the unclosed current result inside equity so the section foots to total equity
    eqRows.push(row('Current year surplus/(deficit)', sofp.current.netResult, sofp.comparative?.netResult ?? 0, { indent: 1 }));

    const cfc = cf.current, cfp = cf.comparative;
    const cfReceipts = cfc.operating.receipts.map((l: any) => row(l.label, l.amount, cfp?.operating.receipts.find((x: any) => x.label === l.label)?.amount ?? 0, { indent: 1 })).join('');
    const cfPayments = cfc.operating.payments.map((l: any) => row(l.label, l.amount, cfp?.operating.payments.find((x: any) => x.label === l.label)?.amount ?? 0, { indent: 1 })).join('');
    const cfInvest = cfc.investing.lines.map((l: any) => row(l.label, l.amount, cfp?.investing.lines.find((x: any) => x.label === l.label)?.amount ?? 0, { indent: 1 })).join('');

    const eqCol = (o: any) => `<td class=n>${this.m(o.accumulatedSurplus)}</td><td class=n>${this.m(o.revaluationReserve)}</td><td class=n>${this.m(o.otherReserves)}</td><td class=n>${this.m(o.total)}</td>`;
    const eqRow = (label: string, o: any, bold = false) => `<tr style="${bold ? 'font-weight:700;' : ''}"><td>${escPrint(label)}</td>${eqCol(o)}</tr>`;

    const ss2Rows = ss2.current.functions.map((f: any) => `<tr><td>${escPrint(f.name)}</td><td class=n>${this.m(f.income)}</td><td class=n>${this.m(f.expenses)}</td><td class=n>${this.m(f.net)}</td></tr>`).join('');
    const ss7Rows = p.specialSchedule7.classes.map((c: any) => `<tr><td>${escPrint(c.class)}</td><td class=n>${c.assets}</td><td class=n>${this.m(c.cost)}</td><td class=n>${this.m(c.carrying)}</td><td class=n>${this.m(c.replacementCost)}</td><td class=n>${c.avgCondition ?? ''}</td></tr>`).join('');

    const noteTable = (n: any) => `<table class=fin><thead><tr><th>${escPrint(n.title)}</th><th class=n>${cy}</th><th class=n>${pyc}</th></tr></thead><tbody>${n.lines.map((l: any) => row(l.label, l.current, l.prior)).join('')}${row('Total', n.total, n.priorTotal, { bold: true })}</tbody></table>`;
    const ippe = nn.ippe;

    return `<!doctype html><html><head><meta charset=utf-8><title>Annual Financial Statements ${cy} — ${council}</title>
<style>
 body{font-family:Georgia,'Times New Roman',serif;color:#222;max-width:900px;margin:0 auto;padding:28px}
 h1{font-size:22px;margin:0 0 2px} h2{font-size:16px;border-bottom:2px solid ${T.brand};padding-bottom:4px;margin:28px 0 8px;color:${T.brand}}
 .sub{color:#666;font-size:13px;margin-bottom:10px}
 table.fin{width:100%;border-collapse:collapse;font-size:13px;margin:6px 0 4px}
 table.fin th{text-align:left;border-bottom:1px solid #999;padding:5px 8px;font-size:12px}
 table.fin td{padding:3px 8px;border-bottom:1px solid #f0f0f0}
 td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
 .tot td{border-top:1px solid #999;border-bottom:2px solid #333;font-weight:700}
 .note{font-size:12px;color:#777;margin-top:4px}
 @media print{h2{page-break-after:avoid}}
</style></head><body>
 <h1>${council} — General Purpose Financial Statements</h1>
 <div class=sub>For the financial year ${y.label || cy}${py ? ` (with ${py.label || pyc} comparatives)` : ''}. Prepared from the general ledger; all figures in whole dollars.</div>

 <h2>Income Statement</h2>
 <table class=fin><thead><tr><th></th><th class=n>${cy}</th><th class=n>${pyc}</th></tr></thead><tbody>
  <tr style="font-weight:700"><td>Income from continuing operations</td><td></td><td></td></tr>
  ${incomeRows}
  ${row('Total income', is.current.totalIncome, is.comparative?.totalIncome ?? 0, { bold: true })}
  <tr style="font-weight:700"><td>Expenses from continuing operations</td><td></td><td></td></tr>
  ${expenseRows}
  ${row('Total expenses', is.current.totalExpenses, is.comparative?.totalExpenses ?? 0, { bold: true })}
  <tr class=tot><td>Net operating result for the year</td><td class=n>${this.m(is.current.netResult)}</td><td class=n>${this.m(is.comparative?.netResult ?? 0)}</td></tr>
 </tbody></table>

 <h2>Statement of Financial Position</h2>
 <table class=fin><thead><tr><th></th><th class=n>${cy}</th><th class=n>${pyc}</th></tr></thead><tbody>
  <tr style="font-weight:700"><td>Assets</td><td></td><td></td></tr>${assetRows}
  ${row('Total assets', sofp.current.totalAssets, sofp.comparative?.totalAssets ?? 0, { bold: true })}
  <tr style="font-weight:700"><td>Liabilities</td><td></td><td></td></tr>${liabRows}
  ${row('Total liabilities', sofp.current.totalLiabilities, sofp.comparative?.totalLiabilities ?? 0, { bold: true })}
  <tr class=tot><td>Net assets</td><td class=n>${this.m(round2(sofp.current.totalAssets - sofp.current.totalLiabilities))}</td><td class=n>${this.m(round2((sofp.comparative?.totalAssets ?? 0) - (sofp.comparative?.totalLiabilities ?? 0)))}</td></tr>
  <tr style="font-weight:700"><td>Equity</td><td></td><td></td></tr>${eqRows.join('')}
  ${row('Total equity', sofp.current.totalEquity, sofp.comparative?.totalEquity ?? 0, { bold: true })}
 </tbody></table>

 <h2>Statement of Cash Flows</h2>
 <table class=fin><thead><tr><th></th><th class=n>${cy}</th><th class=n>${pyc}</th></tr></thead><tbody>
  <tr style="font-weight:700"><td>Cash flows from operating activities — Receipts</td><td></td><td></td></tr>${cfReceipts}
  <tr style="font-weight:700"><td>Payments</td><td></td><td></td></tr>${cfPayments}
  ${row('Net cash from operating activities', cfc.operating.total, cfp?.operating.total ?? 0, { bold: true })}
  <tr style="font-weight:700"><td>Cash flows from investing activities</td><td></td><td></td></tr>${cfInvest}
  ${row('Net cash from investing activities', cfc.investing.total, cfp?.investing.total ?? 0, { bold: true })}
  ${row('Net cash from financing activities', cfc.financing.total, cfp?.financing.total ?? 0, { bold: true })}
  ${row('Net increase/(decrease) in cash held', cfc.netCashFlow, cfp?.netCashFlow ?? 0, { bold: true })}
  ${row('Cash & cash equivalents — beginning of year', cfc.cashOpen, cfp?.cashOpen ?? 0)}
  <tr class=tot><td>Cash & cash equivalents — end of year</td><td class=n>${this.m(cfc.cashClose)}</td><td class=n>${this.m(cfp?.cashClose ?? 0)}</td></tr>
 </tbody></table>
 <div class=note>Prepared on the direct method. Cash &amp; cash equivalents = accounts 1100 + 1150. ${cfc.reconciles ? 'Ties to the movement in cash.' : 'NOTE: does not tie — review.'}</div>

 <h2>Statement of Changes in Equity</h2>
 <table class=fin><thead><tr><th></th><th class=n>Accumulated Surplus</th><th class=n>Revaluation Reserve</th><th class=n>Other Reserves</th><th class=n>Total</th></tr></thead><tbody>
  ${eqRow('Opening balance', soce.current.opening)}
  ${eqRow('Net operating result for the year', soce.current.netResult)}
  ${eqRow('Asset revaluation', soce.current.revaluation)}
  ${eqRow('Transfers between funds', soce.current.transfers)}
  <tr class=tot>${(() => `<td>Closing balance</td>${eqCol(soce.current.closing)}`)()}</tr>
 </tbody></table>
 <div class=note>${soce.current.tiesToPosition ? 'Closing equity ties to the Statement of Financial Position.' : 'NOTE: closing equity does not tie to the balance sheet — review.'}</div>

 <h2>Special Schedule 2 — Income &amp; Expenses by Function</h2>
 <table class=fin><thead><tr><th>Function</th><th class=n>Income</th><th class=n>Expenses</th><th class=n>Net</th></tr></thead><tbody>
  ${ss2Rows}
  <tr class=tot><td>Total</td><td class=n>${this.m(ss2.current.totals.income)}</td><td class=n>${this.m(ss2.current.totals.expenses)}</td><td class=n>${this.m(ss2.current.totals.net)}</td></tr>
 </tbody></table>

 <h2>Special Schedule 7 — Report on Infrastructure Assets</h2>
 <table class=fin><thead><tr><th>Asset class</th><th class=n>#</th><th class=n>Gross cost</th><th class=n>Carrying</th><th class=n>Replacement cost</th><th class=n>Avg condition</th></tr></thead><tbody>
  ${ss7Rows}
  <tr class=tot><td>Total</td><td class=n>${p.specialSchedule7.totals.assets}</td><td class=n>${this.m(p.specialSchedule7.totals.cost)}</td><td class=n>${this.m(p.specialSchedule7.totals.carrying)}</td><td class=n>${this.m(p.specialSchedule7.totals.replacementCost)}</td><td></td></tr>
 </tbody></table>

 <h2>Notes to the Financial Statements</h2>
 ${noteTable(nn.cash)}
 ${noteTable(nn.receivables)}
 ${noteTable(nn.payables)}
 <table class=fin><thead><tr><th>${ippe.title}</th><th class=n>Gross</th><th class=n>Accum. dep.</th><th class=n>Carrying</th></tr></thead><tbody>
  <tr><td>Opening balance</td><td class=n>${this.m(ippe.grossOpen)}</td><td class=n>${this.m(ippe.accumOpen)}</td><td class=n>${this.m(ippe.carryingOpen)}</td></tr>
  <tr><td>Additions</td><td class=n>${this.m(ippe.additions)}</td><td class=n></td><td class=n>${this.m(ippe.additions)}</td></tr>
  <tr><td>Revaluation</td><td class=n>${this.m(ippe.revaluation)}</td><td class=n></td><td class=n>${this.m(ippe.revaluation)}</td></tr>
  <tr><td>Disposals</td><td class=n>${this.m(-ippe.disposalsCost)}</td><td class=n>${this.m(-ippe.accumOnDisposal)}</td><td class=n>${this.m(round2(-(ippe.disposalsCost - ippe.accumOnDisposal)))}</td></tr>
  <tr><td>Depreciation for the year</td><td class=n></td><td class=n>${this.m(ippe.depreciation)}</td><td class=n>${this.m(-ippe.depreciation)}</td></tr>
  <tr class=tot><td>Closing balance</td><td class=n>${this.m(ippe.grossClose)}</td><td class=n>${this.m(ippe.accumClose)}</td><td class=n>${this.m(ippe.carryingClose)}</td></tr>
 </tbody></table>
 ${noteTable(nn.reserves)}

 <h2>Performance Measurement Ratios</h2>
 <table class=fin><thead><tr><th>Ratio</th><th class=n>${cy}</th><th>Benchmark</th><th>Result</th></tr></thead><tbody>
  ${p.performanceRatios.ratios.map((r: any) => {
    const v = r.requiresData || r.value == null ? '—' : (r.unit === '%' ? `${r.value.toFixed(1)}%` : r.unit === 'x' ? `${r.value.toFixed(2)}x` : r.unit === 'months' ? `${r.value.toFixed(1)} mths` : `${r.value}`);
    const res = r.requiresData ? 'Requires more data' : r.meets == null ? '—' : r.meets ? 'Meets' : 'Review';
    return `<tr><td>${r.name}${r.note ? `<div class=note>${r.note}</div>` : ''}</td><td class=n>${v}</td><td>${r.benchmark}</td><td>${res}</td></tr>`;
  }).join('')}
 </tbody></table>

 <div class=note style="margin-top:24px">These general purpose financial statements are prepared from the iConciergeCRM general ledger in accordance with the presentation of the NSW Local Government Code of Accounting Practice. They are a system-generated draft and do not replace the audited statements or the accompanying full note disclosures.</div>
</body></html>`;
  }
}
