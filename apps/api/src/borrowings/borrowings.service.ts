import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { ApService } from '../ap/ap.service';

import { round2 } from '../common/money';
const num = (v: any) => (v == null || v === '' ? 0 : Number(v));
const PER_YEAR: Record<string, number> = { monthly: 12, quarterly: 4, annual: 1 };

/**
 * Loans / borrowings register with an amortising repayment schedule. Councils
 * disclose borrowings (GPFS Note 17) and debt-service ratios; each loan is split
 * into a schedule of periodic principal + interest repayments. Recording a
 * repayment reduces the outstanding balance and can post to the general ledger
 * (Dr Borrowings / Dr Borrowing Costs / Cr Cash at Bank).
 */
@Injectable()
export class BorrowingsService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService, private readonly ap: ApService) {}

  /** Build an amortising schedule (equal periodic repayments; final row clears the balance). */
  private buildSchedule(principal: number, annualRatePct: number, termMonths: number, freq: string, drawdown: string) {
    const perYear = PER_YEAR[freq] || 4;
    const n = Math.max(1, Math.round(termMonths / (12 / perYear)));
    const i = annualRatePct / 100 / perYear;
    const pmt = i === 0 ? principal / n : principal * i / (1 - Math.pow(1 + i, -n));
    const monthsPerPeriod = 12 / perYear;
    const rows: any[] = [];
    let bal = round2(principal);
    const start = new Date(drawdown);
    for (let k = 1; k <= n; k++) {
      const due = new Date(start); due.setMonth(due.getMonth() + Math.round(k * monthsPerPeriod));
      const interest = round2(bal * i);
      let prin = k === n ? bal : round2(pmt - interest);
      if (prin > bal) prin = bal;
      const closing = round2(bal - prin);
      rows.push({ seq: k, dueDate: due.toISOString().slice(0, 10), opening: bal, principal: prin, interest, total: round2(prin + interest), closing });
      bal = closing;
    }
    return rows;
  }

  list(council: string, status?: string) {
    const where = status ? `WHERE b.status=$1` : '';
    return this.tenant.query(council,
      `SELECT b.id, b.reference, b.lender, b.purpose, b.fund, b.principal, b.interest_rate AS "interestRate",
              b.drawdown_date AS "drawdownDate", b.term_months AS "termMonths", b.repayment_frequency AS "repaymentFrequency", b.status,
              COALESCE((SELECT closing_balance FROM property.borrowing_repayment r WHERE r.borrowing_id=b.id AND r.is_paid ORDER BY seq DESC LIMIT 1), b.principal) AS "outstanding"
         FROM property.borrowing b ${where} ORDER BY b.status, b.lender`,
      status ? [status] : []);
  }

  async get(council: string, id: string) {
    const b = (await this.tenant.query<any>(council,
      `SELECT id, reference, lender, purpose, fund, principal, interest_rate AS "interestRate", drawdown_date AS "drawdownDate",
              term_months AS "termMonths", repayment_frequency AS "repaymentFrequency", status,
              liability_account_code AS "liabilityAccountCode", interest_account_code AS "interestAccountCode", notes
         FROM property.borrowing WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Loan not found');
    const schedule = await this.tenant.query(council,
      `SELECT id, seq, due_date AS "dueDate", opening_balance AS "openingBalance", principal, interest, total,
              closing_balance AS "closingBalance", is_paid AS "isPaid", paid_date AS "paidDate"
         FROM property.borrowing_repayment WHERE borrowing_id=$1 ORDER BY seq`, [id]);
    const paidPrincipal = round2(schedule.filter((r: any) => r.isPaid).reduce((s: number, r: any) => s + num(r.principal), 0));
    return { ...b, outstanding: round2(num(b.principal) - paidPrincipal), schedule };
  }

  async save(council: string, user: string | null, dto: any) {
    if (!dto.lender) throw new BadRequestException('Enter the lender');
    if (num(dto.principal) <= 0) throw new BadRequestException('Enter the amount borrowed');
    if (!dto.drawdownDate) throw new BadRequestException('Enter the drawdown date');
    const term = Math.max(1, Math.round(num(dto.termMonths) || 120));
    const freq = PER_YEAR[dto.repaymentFrequency] ? dto.repaymentFrequency : 'quarterly';
    return this.tenant.withUser(council, user, async (c) => {
      // LOAN###### from a sequence. The last six digits of Date.now() are the
      // milliseconds inside a ~16-minute window, so the number repeats every 16
      // minutes — against a reference that is quoted to the lender and carried on
      // the GL drawdown narration below, it must never be re-used. Still LOAN plus
      // six digits.
      const ref = dto.reference || (await c.query(`SELECT meta.next_ref('seq_borrowing','LOAN',6) AS ref`)).rows[0].ref;
      const ins = await c.query(
        `INSERT INTO property.borrowing (reference, lender, purpose, fund, principal, interest_rate, drawdown_date, term_months, repayment_frequency, liability_account_code, interest_account_code, notes, created_by, status, creditor_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [ref, dto.lender, dto.purpose || null, dto.fund || 'general', round2(dto.principal), num(dto.interestRate), dto.drawdownDate, term, freq,
         dto.liabilityAccountCode || '2600', dto.interestAccountCode || '5700', dto.notes || null, user, dto.proposed === true ? 'proposed' : 'active', dto.creditorId || null]);
      const id = ins.rows[0].id;
      if (Array.isArray(dto.allocations) && dto.allocations.length) await this.writeAllocations(c, id, dto.allocations);
      const schedule = this.buildSchedule(round2(dto.principal), num(dto.interestRate), term, freq, dto.drawdownDate);
      for (const r of schedule) {
        await c.query(
          `INSERT INTO property.borrowing_repayment (borrowing_id, seq, due_date, opening_balance, principal, interest, total, closing_balance)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, r.seq, r.dueDate, r.opening, r.principal, r.interest, r.total, r.closing]);
      }
      // Recognise the drawdown in the GL (Dr Cash at Bank / Cr Borrowings) so the
      // register reconciles to the borrowings account. `postDrawdown: false` lets
      // a migration load a pre-existing loan without a fresh cash movement.
      let drawdownJournalId: string | null = null;
      if (dto.postDrawdown !== false && dto.proposed !== true) {
        const jr = await this.finance.postSubledgerJournal(c, user, {
          date: dto.drawdownDate,
          narration: `Loan drawdown — ${ref} (${dto.lender})`.slice(0, 200),
          source: 'borrowings', fund: dto.fund || 'general',
          lines: [
            { accountCode: '1100', debit: round2(dto.principal), credit: 0 },
            { accountCode: dto.liabilityAccountCode || '2600', debit: 0, credit: round2(dto.principal) },
          ],
        });
        drawdownJournalId = jr?.id || null;
        await c.query(`UPDATE property.borrowing SET drawdown_journal_id=$2 WHERE id=$1`, [id, drawdownJournalId]);
      }
      return { id, reference: ref, repayments: schedule.length, drawdownJournalId };
    });
  }

  /** Record a scheduled repayment as paid; optionally post it to the GL. */
  async payRepayment(council: string, user: string | null, repaymentId: string, dto: { date?: string; postToGl?: boolean } = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(
        `SELECT rp.*, b.reference, b.fund, b.liability_account_code, b.interest_account_code
           FROM property.borrowing_repayment rp JOIN property.borrowing b ON b.id=rp.borrowing_id WHERE rp.id=$1`, [repaymentId])).rows[0];
      if (!r) throw new NotFoundException('Repayment not found');
      if (r.is_paid) throw new BadRequestException('This repayment is already recorded as paid');
      if (r.ap_invoice_id) throw new BadRequestException(`This repayment is on AP bill ${r.bill_number} and is paid when the bill is.`);
      let journalId: string | null = null;
      if (dto.postToGl !== false) {
        const jr = await this.finance.postSubledgerJournal(c, user, {
          date: dto.date || undefined,
          narration: `Loan repayment — ${r.reference} #${r.seq}`.slice(0, 200),
          source: 'payment', fund: r.fund || 'general',
          lines: [
            { accountCode: r.liability_account_code || '2600', debit: round2(r.principal), credit: 0 },
            { accountCode: r.interest_account_code || '5700', debit: round2(r.interest), credit: 0 },
            { accountCode: '1100', debit: 0, credit: round2(num(r.principal) + num(r.interest)) },
          ],
        });
        journalId = jr?.id || null;
      }
      await c.query(`UPDATE property.borrowing_repayment SET is_paid=true, paid_date=COALESCE($2,current_date), gl_journal_id=$3 WHERE id=$1`,
        [repaymentId, dto.date || null, journalId]);
      // If every scheduled repayment is now paid, the loan is repaid.
      const remaining = (await c.query(`SELECT count(*)::int AS n FROM property.borrowing_repayment WHERE borrowing_id=$1 AND NOT is_paid`, [r.borrowing_id])).rows[0].n;
      if (remaining === 0) await c.query(`UPDATE property.borrowing SET status='repaid' WHERE id=$1`, [r.borrowing_id]);
      return { id: repaymentId, journalId, loanRepaid: remaining === 0 };
    });
  }

  /** Register-wide position: total outstanding, and principal + interest due in the next 12 months. */
  async summary(council: string) {
    const loans = await this.tenant.query<any>(council,
      `SELECT b.id, b.reference, b.lender, b.fund, b.principal, b.drawdown_journal_id AS "drawdownJournalId",
              round(b.principal - COALESCE((SELECT sum(principal) FROM property.borrowing_repayment r WHERE r.borrowing_id=b.id AND r.is_paid),0), 2) AS outstanding
         FROM property.borrowing b WHERE b.status='active' ORDER BY b.lender`);
    const totalOutstanding = round2(loans.reduce((s, l) => s + num(l.outstanding), 0));
    const next12 = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(r.principal),0) AS principal, COALESCE(sum(r.interest),0) AS interest
         FROM property.borrowing_repayment r JOIN property.borrowing b ON b.id=r.borrowing_id
        WHERE b.status='active' AND NOT r.is_paid AND r.due_date <= (current_date + interval '12 months')`))[0];
    const byFund = new Map<string, number>();
    for (const l of loans) byFund.set(l.fund || 'general', round2((byFund.get(l.fund || 'general') || 0) + num(l.outstanding)));
    // Reconcile the register to the GL borrowings account (2600). Loans recognised
    // in the GL (a drawdown was posted) net to their outstanding balance; loans
    // entered before go-live without a drawdown journal show as "not yet in the GL".
    const glBorrowings = round2(Number((await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.credit - e.debit),0) AS v FROM property.gl_entry e
         JOIN property.gl_account a ON a.id=e.account_id
         JOIN property.gl_journal j ON j.id=e.journal_id
        WHERE a.code='2600' AND j.status<>'draft'`))[0]?.v || 0));
    const recognisedOutstanding = round2(loans.filter((l) => l.drawdownJournalId).reduce((s, l) => s + num(l.outstanding), 0));
    const notYetInGl = round2(totalOutstanding - recognisedOutstanding);
    return {
      count: loans.length, totalOutstanding,
      annualDebtService: round2(num(next12.principal) + num(next12.interest)),
      principalDueNext12: round2(next12.principal), interestDueNext12: round2(next12.interest),
      byFund: [...byFund.entries()].map(([fund, outstanding]) => ({ fund, outstanding })),
      reconciliation: { glBorrowings, recognisedOutstanding, notYetInGl, reconciled: Math.abs(glBorrowings - recognisedOutstanding) < 0.01 },
      loans,
    };
  }

  /* ---- WP02.23: interest shared across business units, and proposed loans ---- */
  private async writeAllocations(c: any, id: string, allocations: any[]) {
    const rows = allocations.filter((a) => String(a.businessUnit || '').trim());
    const total = round2(rows.reduce((t, a) => t + num(a.percent), 0));
    if (rows.length && Math.abs(total - 100) > 0.001) throw new BadRequestException(`The business units' shares add to ${total} per cent, not 100.`);
    await c.query(`DELETE FROM property.borrowing_allocation WHERE borrowing_id=$1`, [id]);
    for (const a of rows) await c.query(`INSERT INTO property.borrowing_allocation (borrowing_id, business_unit, percent) VALUES ($1,$2,$3)`, [id, String(a.businessUnit).trim(), num(a.percent)]);
  }

  async saveAllocations(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.borrowing WHERE id=$1`, [id])).rowCount) throw new NotFoundException('Loan not found');
      await this.writeAllocations(c, id, Array.isArray(dto.allocations) ? dto.allocations : []);
      return { id };
    });
  }

  /** A proposed loan is drawn down: it becomes active and the drawdown posts. */
  async drawdown(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const b = (await c.query(`SELECT * FROM property.borrowing WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!b) throw new NotFoundException('Loan not found');
      if (b.status !== 'proposed') throw new BadRequestException('Only a proposed loan is drawn down.');
      const jr = await this.finance.postSubledgerJournal(c, user, { date: dto.date || String(b.drawdown_date instanceof Date ? b.drawdown_date.toISOString() : b.drawdown_date).slice(0, 10), narration: `Loan drawdown, ${b.reference} (${b.lender})`.slice(0, 200), source: 'borrowings', fund: b.fund || 'general',
        lines: [{ accountCode: '1100', debit: round2(b.principal), credit: 0 }, { accountCode: b.liability_account_code || '2600', debit: 0, credit: round2(b.principal) }] });
      await c.query(`UPDATE property.borrowing SET status='active', drawdown_journal_id=$2 WHERE id=$1`, [id, jr.id]);
      return { id, status: 'active', journalId: jr.id };
    });
  }

  /** Interest in a period shared across business units by each loan's percentages. */
  async interestAllocation(council: string, q: { from?: string; to?: string }) {
    const { from, to } = this.period(q);
    const rows = await this.tenant.query<any>(council,
      `SELECT b.reference, b.lender, COALESCE(a.business_unit, 'Not allocated') AS unit, COALESCE(a.percent, 100) AS pct,
              COALESCE(sum(r.interest),0) AS interest
         FROM property.borrowing b JOIN property.borrowing_repayment r ON r.borrowing_id=b.id AND r.due_date BETWEEN $1::date AND $2::date
         LEFT JOIN property.borrowing_allocation a ON a.borrowing_id=b.id
        WHERE b.status IN ('active','repaid','proposed') GROUP BY b.reference, b.lender, a.business_unit, a.percent ORDER BY b.reference, unit`, [from, to]);
    const lines = rows.map((r) => ({ reference: r.reference, lender: r.lender, businessUnit: r.unit, percent: num(r.pct), interest: round2(num(r.interest) * num(r.pct) / 100) }));
    const byUnit = new Map<string, number>();
    for (const l of lines) byUnit.set(l.businessUnit, round2((byUnit.get(l.businessUnit) || 0) + l.interest));
    return { from, to, lines, byUnit: [...byUnit.entries()].map(([businessUnit, interest]) => ({ businessUnit, interest })) };
  }

  /** Debt service by financial year, active and proposed loans apart, for the
   *  budget and the long-term financial plan. */
  async debtServiceModel(council: string, years = 10) {
    const rows = await this.tenant.query<any>(council,
      `SELECT CASE WHEN extract(month FROM r.due_date) >= 7 THEN extract(year FROM r.due_date)::int ELSE extract(year FROM r.due_date)::int - 1 END AS fy,
              b.status, COALESCE(sum(r.principal),0) AS principal, COALESCE(sum(r.interest),0) AS interest
         FROM property.borrowing_repayment r JOIN property.borrowing b ON b.id=r.borrowing_id
        WHERE b.status IN ('active','proposed') AND NOT r.is_paid GROUP BY 1, 2 ORDER BY 1`);
    const start = new Date().getUTCMonth() >= 6 ? new Date().getUTCFullYear() : new Date().getUTCFullYear() - 1;
    const out: any[] = [];
    for (let y = start; y < start + Math.min(30, Math.max(1, years)); y++) {
      const f = (st: string, k: string) => round2(rows.filter((r) => r.fy === y && r.status === st).reduce((t, r) => t + num(r[k]), 0));
      out.push({ year: `${y}/${String((y + 1) % 100).padStart(2, '0')}`, existingPrincipal: f('active', 'principal'), existingInterest: f('active', 'interest'), proposedPrincipal: f('proposed', 'principal'), proposedInterest: f('proposed', 'interest') });
    }
    return out;
  }

  /* ---- WP02.11, WP02.12: the period report ------------------------------------ */
  private period(q: { from?: string; to?: string }) {
    const d = /^\d{4}-\d{2}-\d{2}$/;
    const now = new Date();
    const fyStart = `${now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1}-07-01`;
    const from = q.from && d.test(q.from) ? q.from : fyStart;
    const to = q.to && d.test(q.to) ? q.to : new Date().toISOString().slice(0, 10);
    if (to < from) throw new BadRequestException('The period ends before it starts.');
    return { from, to };
  }

  /** Each loan and each lease over a period: the opening balance, what was
   *  drawn or recognised in it, principal and interest paid in it, and the
   *  closing balance. Paid means recorded as paid, directly or through AP. */
  async periodReport(council: string, q: { from?: string; to?: string }) {
    const { from, to } = this.period(q);
    const loans = await this.tenant.query<any>(council,
      `SELECT b.reference, b.lender AS party, b.principal, b.drawdown_date AS start,
              COALESCE(sum(r.principal) FILTER (WHERE r.is_paid AND r.paid_date < $1::date),0) AS before_p,
              COALESCE(sum(r.principal) FILTER (WHERE r.is_paid AND r.paid_date BETWEEN $1::date AND $2::date),0) AS p,
              COALESCE(sum(r.interest) FILTER (WHERE r.is_paid AND r.paid_date BETWEEN $1::date AND $2::date),0) AS i
         FROM property.borrowing b LEFT JOIN property.borrowing_repayment r ON r.borrowing_id=b.id
        WHERE b.status IN ('active','repaid') AND b.drawdown_date <= $2::date GROUP BY b.id ORDER BY b.reference`, [from, to]);
    const leases = await this.tenant.query<any>(council,
      `SELECT l.reference, l.lessor AS party, l.initial_liability AS principal, l.commencement_date AS start,
              COALESCE(sum(p.principal) FILTER (WHERE p.is_paid AND p.paid_date < $1::date),0) AS before_p,
              COALESCE(sum(p.principal) FILTER (WHERE p.is_paid AND p.paid_date BETWEEN $1::date AND $2::date),0) AS p,
              COALESCE(sum(p.interest) FILTER (WHERE p.is_paid AND p.paid_date BETWEEN $1::date AND $2::date),0) AS i
         FROM property.lease_liability l LEFT JOIN property.lease_liability_payment p ON p.lease_id=l.id
        WHERE l.status IN ('active','ended') AND l.commencement_date <= $2::date GROUP BY l.id ORDER BY l.reference`, [from, to]);
    const shape = (r: any) => {
      const startStr = String(r.start instanceof Date ? r.start.toISOString() : r.start).slice(0, 10);
      const drawnBefore = startStr < from;
      const opening = drawnBefore ? round2(num(r.principal) - num(r.before_p)) : 0;
      const drawn = drawnBefore ? 0 : round2(r.principal);
      const closing = round2(opening + drawn - num(r.p));
      return { reference: r.reference, party: r.party, opening, drawn, principalPaid: round2(r.p), interestPaid: round2(r.i), closing };
    };
    const tot = (xs: any[]) => ({ opening: round2(xs.reduce((t, x) => t + x.opening, 0)), drawn: round2(xs.reduce((t, x) => t + x.drawn, 0)), principalPaid: round2(xs.reduce((t, x) => t + x.principalPaid, 0)), interestPaid: round2(xs.reduce((t, x) => t + x.interestPaid, 0)), closing: round2(xs.reduce((t, x) => t + x.closing, 0)) });
    const L = loans.map(shape), S = leases.map(shape);
    return { from, to, loans: L, loanTotals: tot(L), leases: S, leaseTotals: tot(S) };
  }

  /* ---- WP02.21: repayments through the AP payment schedule --------------------- */
  /** Raise an AP bill to the lender (or lessor) for every loan repayment and lease
   *  payment due by the date that is not paid or billed yet. The repayment is
   *  recorded as paid when the bill is paid (trigger, migration 0372). */
  async raiseBills(council: string, user: string | null, dto: any) {
    const asAt = /^\d{4}-\d{2}-\d{2}$/.test(String(dto.asAt || '')) ? dto.asAt : new Date().toISOString().slice(0, 10);
    return this.tenant.withUser(council, user, async (c) => {
      const loanRows = (await c.query(
        `SELECT r.id, r.seq, r.due_date, r.principal, r.interest, b.reference, b.creditor_id, b.liability_account_code AS liab, b.interest_account_code AS intacct
           FROM property.borrowing_repayment r JOIN property.borrowing b ON b.id=r.borrowing_id
          WHERE b.status='active' AND b.creditor_id IS NOT NULL AND NOT r.is_paid AND r.ap_invoice_id IS NULL AND r.due_date <= $1::date ORDER BY r.due_date FOR UPDATE OF r`, [asAt])).rows;
      const leaseRows = (await c.query(
        `SELECT p.id, p.seq, p.due_date, p.principal, p.interest, l.reference, l.creditor_id, l.liability_account_code AS liab, l.interest_account_code AS intacct
           FROM property.lease_liability_payment p JOIN property.lease_liability l ON l.id=p.lease_id
          WHERE l.status='active' AND l.creditor_id IS NOT NULL AND NOT p.is_paid AND p.ap_invoice_id IS NULL AND p.due_date <= $1::date ORDER BY p.due_date FOR UPDATE OF p`, [asAt])).rows;
      const bills: string[] = [];
      const make = async (r: any, what: string, table: string) => {
        const lines = [{ description: `${what} ${r.reference} #${r.seq}: principal`, amount: round2(r.principal), taxable: false, expenseAccountCode: r.liab }];
        if (num(r.interest) > 0) lines.push({ description: `${what} ${r.reference} #${r.seq}: interest`, amount: round2(r.interest), taxable: false, expenseAccountCode: r.intacct });
        const due = String(r.due_date instanceof Date ? r.due_date.toISOString() : r.due_date).slice(0, 10);
        const bill = await this.ap.createInvoiceTx(c, user, { creditorId: r.creditor_id, supplierRef: `${r.reference}-${r.seq}`, invoiceDate: due, dueDate: due, description: `${what} ${r.reference} #${r.seq}`, lines });
        await c.query(`UPDATE property.${table} SET ap_invoice_id=$2, bill_number=$3 WHERE id=$1`, [r.id, bill.id, bill.billNumber]);
        bills.push(bill.billNumber);
      };
      for (const r of loanRows) await make(r, 'Loan repayment', 'borrowing_repayment');
      for (const r of leaseRows) await make(r, 'Lease payment', 'lease_liability_payment');
      return { asAt, loanBills: loanRows.length, leaseBills: leaseRows.length, bills };
    });
  }

  /* ---- WP02.12: AASB 16 lease liabilities -------------------------------------- */
  leases(council: string) {
    return this.tenant.query(council,
      `SELECT l.id, l.reference, l.lessor, l.description, l.commencement_date AS "commencementDate", l.term_months AS "termMonths", l.payment_amount AS "paymentAmount",
              l.payment_frequency AS "paymentFrequency", l.discount_rate AS "discountRate", l.initial_liability AS "initialLiability", l.status,
              round(l.initial_liability - COALESCE((SELECT sum(principal) FROM property.lease_liability_payment p WHERE p.lease_id=l.id AND p.is_paid),0), 2) AS outstanding
         FROM property.lease_liability l ORDER BY l.status, l.reference`);
  }

  async lease(council: string, id: string) {
    const [l] = await this.tenant.query<any>(council, `SELECT * FROM property.lease_liability WHERE id=$1`, [id]);
    if (!l) throw new NotFoundException('Lease not found');
    const schedule = await this.tenant.query(council,
      `SELECT id, seq, due_date AS "dueDate", opening_balance AS "openingBalance", principal, interest, total, closing_balance AS "closingBalance", is_paid AS "isPaid", paid_date AS "paidDate", bill_number AS "billNumber"
         FROM property.lease_liability_payment WHERE lease_id=$1 ORDER BY seq`, [id]);
    return { ...l, schedule };
  }

  /** Recognise a lease: the liability is the present value of the payments
   *  (in arrears) at the discount rate, and the schedule amortises it with the
   *  loan schedule, so each period's payment is the lease payment. */
  async saveLease(council: string, user: string | null, dto: any) {
    if (!String(dto.lessor || '').trim()) throw new BadRequestException('Enter the lessor.');
    if (!dto.commencementDate) throw new BadRequestException('Enter the commencement date.');
    const term = Math.round(num(dto.termMonths)); const pay = round2(dto.paymentAmount); const rate = num(dto.discountRate);
    if (!(term > 0) || !(pay > 0) || !(rate >= 0)) throw new BadRequestException('Enter the term, the payment and the discount rate.');
    const freq = PER_YEAR[dto.paymentFrequency] ? dto.paymentFrequency : 'monthly';
    const perYear = PER_YEAR[freq]; const n = Math.max(1, Math.round(term / (12 / perYear))); const i = rate / 100 / perYear;
    const pv = round2(i === 0 ? pay * n : pay * (1 - Math.pow(1 + i, -n)) / i);
    const schedule = this.buildSchedule(pv, rate, term, freq, dto.commencementDate);
    return this.tenant.withUser(council, user, async (c) => {
      const ref = dto.reference || `LSE${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
      const id = (await c.query(
        `INSERT INTO property.lease_liability (reference, lessor, description, creditor_id, asset_id, commencement_date, term_months, payment_amount, payment_frequency, discount_rate, initial_liability, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [ref, String(dto.lessor).trim(), dto.description || null, dto.creditorId || null, dto.assetId || null, dto.commencementDate, term, pay, freq, rate, pv, user])).rows[0].id;
      for (const r of schedule) await c.query(`INSERT INTO property.lease_liability_payment (lease_id, seq, due_date, opening_balance, principal, interest, total, closing_balance) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, r.seq, r.dueDate, r.opening, r.principal, r.interest, r.total, r.closing]);
      let jid: string | null = null;
      if (dto.postRecognition !== false) {
        const jr = await this.finance.postSubledgerJournal(c, user, { date: dto.commencementDate, narration: `Lease recognised, ${ref} (${String(dto.lessor).trim()})`.slice(0, 200), source: 'borrowings',
          lines: [{ accountCode: '1700', debit: pv, credit: 0 }, { accountCode: '2650', debit: 0, credit: pv }] });
        jid = jr.id;
        await c.query(`UPDATE property.lease_liability SET recognition_journal_id=$2 WHERE id=$1`, [id, jid]);
      }
      return { id, reference: ref, initialLiability: pv, payments: schedule.length, recognitionJournalId: jid };
    });
  }

  async payLease(council: string, user: string | null, paymentId: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const p = (await c.query(`SELECT p.*, l.reference, l.liability_account_code AS liab, l.interest_account_code AS intacct FROM property.lease_liability_payment p JOIN property.lease_liability l ON l.id=p.lease_id WHERE p.id=$1 FOR UPDATE OF p`, [paymentId])).rows[0];
      if (!p) throw new NotFoundException('Lease payment not found');
      if (p.is_paid) throw new BadRequestException('This payment is already recorded as paid.');
      if (p.ap_invoice_id) throw new BadRequestException(`This payment is on AP bill ${p.bill_number} and is paid when the bill is.`);
      const jr = await this.finance.postSubledgerJournal(c, user, { date: dto.date || undefined, narration: `Lease payment, ${p.reference} #${p.seq}`, source: 'payment',
        lines: [{ accountCode: p.liab, debit: round2(p.principal), credit: 0 }, { accountCode: p.intacct, debit: round2(p.interest), credit: 0 }, { accountCode: '1100', debit: 0, credit: round2(num(p.principal) + num(p.interest)) }] });
      await c.query(`UPDATE property.lease_liability_payment SET is_paid=true, paid_date=COALESCE($2,current_date), gl_journal_id=$3 WHERE id=$1`, [paymentId, dto.date || null, jr.id]);
      return { id: paymentId, journalId: jr.id };
    });
  }
}
