import { resolveTracking, saveTracking, trackingOf, trackingKey, TrackingMap } from '../finance/tracking';
import { VendorIntegrationsService } from '../integration/vendor-integrations.service';
import { resolveAccountString } from '../finance/account-string';
import { InventoryService } from '../inventory/inventory.service';
import { Injectable, BadRequestException, NotFoundException, OnModuleInit } from '@nestjs/common';
import { ApprovalsService } from '../org/approvals.service';
import { ApprovalAuthorityService } from '../org/approval-authority.service';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { BrandService } from '../brand/brand.service';
import { printTheme, escPrint } from '../common/print-theme';
import { RegisterCount } from '../common/register-cap';

import { round2 } from '../common/money';
/* The row ceiling the bills register applies, named once so the list read and
   the count endpoint beside it cannot drift apart. */
const BILLS_CAP = 500;

const GST_RATE = 0.10;
// control / clearing accounts
const CREDITORS_CONTROL = '2100';  // Creditors Control
const BANK = '1100';               // Cash at Bank
const GST_PAID = '1300';           // GST Paid (input credits)
const WITHHOLDING_PAYABLE = '2210'; // PAYG Withholding Payable (owed to the ATO)
const NO_ABN_RATE = 0.47;          // ATO no-ABN withholding rate
const NO_ABN_THRESHOLD = 75;       // no withholding on a payment of $75 or less
const DEFAULT_EXPENSE = '5400';    // Materials & Contracts
const METHODS = ['eft', 'cheque', 'bpay', 'direct_debit', 'card'];
const OPEN_BILL = `status NOT IN ('cancelled','awaiting_approval','declined')`;
/** The ATO's ABN check: subtract one from the first digit, weight the eleven
 *  digits 10,1,3,5,7,9,11,13,15,17,19, and the sum divides by 89. */
export function validAbn(abn: string): boolean {
  const d = String(abn || '').replace(/\s/g, '');
  if (!/^\d{11}$/.test(d)) return false;
  const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const n = d.split('').map(Number); n[0] -= 1;
  return n.reduce((t, x, i) => t + x * w[i], 0) % 89 === 0;
}
const normRef = (r: any) => String(r || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Accounts Payable (creditors). The mirror of AR: what the council owes its
 * suppliers. Every bill and payment posts a balanced journal to the general
 * ledger, so the Creditors Control account always reconciles to the sum of
 * creditor balances.
 */
@Injectable()
export class ApService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService,
              private readonly brand: BrandService,
              private readonly approvals: ApprovalsService,
              private readonly authority: ApprovalAuthorityService,
              private readonly inventory: InventoryService) {}

  /* Supplier bank details held for a second person (WP04.21, migration 0329).
     A changed account number is the classic payment redirection fraud, so a
     council can require that one officer keys it and another confirms it. */
  onModuleInit() {
    this.approvals.registerApplier('supplier_bank', async (c, h) => {
      const r = await c.query(
        `UPDATE property.ap_creditor SET bank_bsb=$2, bank_account=$3, bank_account_name=$4 WHERE id=$1`,
        [h.record_id, h.after?.bankBsb ?? null, h.after?.bankAccount ?? null, h.after?.bankAccountName ?? null]);
      if (!r.rowCount) throw new BadRequestException('The supplier this change was for no longer exists, so it cannot be applied. Decline it.');
    });
  }

  // ---- reference ------------------------------------------------------------
  listCategories(council: string) {
    return this.tenant.query(council,
      `SELECT cc.id, cc.code, cc.name, a.code AS "expenseAccountCode", a.name AS "expenseAccountName", cc.is_active AS "isActive"
         FROM property.ap_creditor_category cc LEFT JOIN property.gl_account a ON a.id=cc.expense_account_id
        WHERE cc.is_active ORDER BY cc.sort_order, cc.name`);
  }

  // ---- creditors ------------------------------------------------------------
  async listCreditors(council: string, q?: string) {
    const params: any[] = []; let where = `c.status <> 'closed' AND c.is_active`;
    if (q) { params.push(`%${q}%`); where += ` AND (c.name ILIKE $1 OR c.creditor_number ILIKE $1 OR c.email ILIKE $1 OR c.abn ILIKE $1)`; }
    return this.tenant.query(council,
      `SELECT c.id, c.creditor_number AS "creditorNumber", c.name, c.email, c.phone, c.abn, c.balance,
              cat.name AS "category", c.terms_days AS "termsDays", c.payment_method AS "paymentMethod"
         FROM property.ap_creditor c LEFT JOIN property.ap_creditor_category cat ON cat.id=c.category_id
        WHERE ${where} ORDER BY c.name`, params);
  }

  async getCreditor(council: string, id: string) {
    const cr = (await this.tenant.query<any>(council,
      `SELECT c.id, c.creditor_number AS "creditorNumber", c.name, c.email, c.phone, c.abn,
              c.category_id AS "categoryId", cat.name AS "category", c.terms_days AS "termsDays", c.payment_method AS "paymentMethod",
              c.bank_bsb AS "bankBsb", c.bank_account AS "bankAccount", c.bank_account_name AS "bankAccountName",
              c.postal_line1 AS "postalLine1", c.postal_line2 AS "postalLine2", c.postal_suburb AS "postalSuburb", c.postal_state AS "postalState", c.postal_postcode AS "postalPostcode",
              c.balance, c.notes, c.creditor_type AS "creditorType", c.status, c.status_reason AS "statusReason",
              c.is_indigenous AS "isIndigenous", c.is_local AS "isLocal", c.contractor_super AS "contractorSuper", c.super_fund_name AS "superFundName",
              c.super_fund_abn AS "superFundAbn", c.super_fund_usi AS "superFundUsi", c.super_member_number AS "superMemberNumber",
              c.bpay_biller AS "bpayBiller", c.bpay_crn AS "bpayCrn", c.flags, c.employee_id AS "employeeId", c.tpar_reportable AS "tparReportable", c.orders_email AS "ordersEmail"
         FROM property.ap_creditor c LEFT JOIN property.ap_creditor_category cat ON cat.id=c.category_id WHERE c.id=$1`, [id]))[0];
    if (!cr) throw new NotFoundException('Creditor not found');
    cr.invoices = await this.tenant.query(council,
      `SELECT id, bill_number AS "billNumber", supplier_ref AS "supplierRef", invoice_date AS "invoiceDate", due_date AS "dueDate", description, total, balance, status
         FROM property.ap_invoice WHERE creditor_id=$1 ORDER BY invoice_date DESC, bill_number DESC`, [id]);
    cr.transactions = await this.tenant.query(council,
      `SELECT id, txn_type AS "txnType", txn_date AS "txnDate", amount, reference, narration
         FROM property.ap_transaction WHERE creditor_id=$1 ORDER BY txn_date DESC, created_at DESC LIMIT 100`, [id]);
    cr.aging = await this.creditorAging(council, id);
    return cr;
  }

  async saveCreditor(council: string, user: string | null, dto: any) {
    let mail: any[] = [];
    const out = await this.tenant.withUser(council, user, async (c) => {
      if (!dto.name) throw new BadRequestException('A creditor needs a name');
      this.checkCreditor(dto);
      const cat = dto.categoryId || (dto.categoryCode ? (await c.query(`SELECT id FROM property.ap_creditor_category WHERE code=$1`, [dto.categoryCode])).rows[0]?.id : null);
      const method = METHODS.includes(dto.paymentMethod) ? dto.paymentMethod : 'eft';
      if (dto.id) {
        /* Where the council holds supplier bank changes, a save that changes
           the BSB, account number or account name keeps the stored ones and
           raises the new ones for approval. Everything else saves as usual. */
        let held: any = null;
        if ((await this.authority.settings(council, c)).hold.supplierBank) {
          const cur = (await c.query(`SELECT creditor_number, name, bank_bsb, bank_account, bank_account_name FROM property.ap_creditor WHERE id=$1`, [dto.id])).rows[0];
          if (!cur) throw new NotFoundException('Creditor not found');
          const next = { bankBsb: dto.bankBsb || null, bankAccount: dto.bankAccount || null, bankAccountName: dto.bankAccountName || null };
          const was = { bankBsb: cur.bank_bsb || null, bankAccount: cur.bank_account || null, bankAccountName: cur.bank_account_name || null };
          if (next.bankBsb !== was.bankBsb || next.bankAccount !== was.bankAccount || next.bankAccountName !== was.bankAccountName) {
            const who = `${cur.creditor_number} ${cur.name}`;
            const h = await this.approvals.holdChange(c, council, user, {
              kind: 'supplier_bank', recordId: dto.id, recordLabel: who,
              summary: `Change to the bank details of supplier ${who}. Payments keep going to the account on file until somebody else approves it.`,
              before: was, after: next, title: `Supplier bank details: ${who}`,
            });
            mail = h.mail;
            held = { approvalId: h.result.approvalId, reference: h.result.reference };
            dto = { ...dto, bankBsb: was.bankBsb, bankAccount: was.bankAccount, bankAccountName: was.bankAccountName };
          }
        }
        await c.query(
          `UPDATE property.ap_creditor SET name=$2, email=$3, phone=$4, abn=$5, category_id=$6, terms_days=$7, payment_method=$8,
             bank_bsb=$9, bank_account=$10, bank_account_name=$11,
             postal_line1=$12, postal_line2=$13, postal_suburb=$14, postal_state=$15, postal_postcode=$16, notes=$17 WHERE id=$1`,
          [dto.id, dto.name, dto.email || null, dto.phone || null, dto.abn || null, cat, dto.termsDays ?? 30, method,
           dto.bankBsb || null, dto.bankAccount || null, dto.bankAccountName || null,
           dto.postalLine1 || null, dto.postalLine2 || null, dto.postalSuburb || null, dto.postalState || null, dto.postalPostcode || null, dto.notes || null]);
        await this.saveCreditorExtras(c, dto.id, dto);
        return held ? { id: dto.id, held } : { id: dto.id };
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('AP_CREDITOR_NUMBER') AS n`)).rows[0].n;
      const r = await c.query(
        `INSERT INTO property.ap_creditor (creditor_number, name, email, phone, abn, category_id, terms_days, payment_method, bank_bsb, bank_account, bank_account_name, postal_line1, postal_line2, postal_suburb, postal_state, postal_postcode, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
        [num, dto.name, dto.email || null, dto.phone || null, dto.abn || null, cat, dto.termsDays ?? 30, method,
         dto.bankBsb || null, dto.bankAccount || null, dto.bankAccountName || null,
         dto.postalLine1 || null, dto.postalLine2 || null, dto.postalSuburb || null, dto.postalState || null, dto.postalPostcode || null, dto.notes || null]);
      await this.saveCreditorExtras(c, r.rows[0].id, dto);
      return { id: r.rows[0].id, creditorNumber: num };
    });
    if (mail.length) await this.approvals.sendRaised(council, mail);
    return out;
  }

  /** WP05.07: validate at the point of entry. The ABN by the ATO checksum; the
   *  BSB as six digits; the account as five to nine digits; BPAY details as the
   *  numbers they are. ABN Lookup itself needs the internet and a council GUID,
   *  so it is offered as a check the officer runs, not a gate on saving. */
  private checkCreditor(dto: any) {
    if (dto.abn && !validAbn(dto.abn)) throw new BadRequestException(`${dto.abn} is not a valid ABN: it fails the ATO check digit test. Check it against the invoice.`);
    if (dto.bankBsb && !/^\d{3}-?\d{3}$/.test(String(dto.bankBsb).replace(/\s/g, ''))) throw new BadRequestException('A BSB is six digits, written 062-000 or 062000.');
    if (dto.bankAccount && !/^\d{5,9}$/.test(String(dto.bankAccount).replace(/[\s-]/g, ''))) throw new BadRequestException('An account number is five to nine digits.');
    if (dto.paymentMethod === 'bpay' && (!/^\d{3,10}$/.test(String(dto.bpayBiller || '')) || !/^\d{2,20}$/.test(String(dto.bpayCrn || '')))) throw new BadRequestException('Paying by BPAY needs the biller code and the customer reference number, both digits.');
    if (dto.superFundAbn && !validAbn(dto.superFundAbn)) throw new BadRequestException('The super fund ABN fails the ATO check digit test.');
    if (dto.status && !['active', 'inactive', 'closed'].includes(dto.status)) throw new BadRequestException('A creditor is active, inactive or closed.');
    if (dto.status && dto.status !== 'active' && !String(dto.statusReason || '').trim()) throw new BadRequestException('Say why the creditor is being made inactive or closed.');
    if (dto.creditorType && !['supplier', 'staff', 'customer', 'one_off'].includes(dto.creditorType)) throw new BadRequestException('A payee is a supplier, a staff member, a customer or a one-off payee.');
  }
  private async saveCreditorExtras(c: any, id: string, dto: any) {
    const has = (k: string) => Object.prototype.hasOwnProperty.call(dto, k);
    const sets: string[] = []; const vals: any[] = [id];
    const put = (col: string, v: any) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
    if (has('creditorType')) put('creditor_type', dto.creditorType || 'supplier');
    if (has('status')) { put('status', dto.status || 'active'); put('status_reason', dto.status && dto.status !== 'active' ? dto.statusReason : null); put('is_active', (dto.status || 'active') === 'active'); }
    if (has('isIndigenous')) put('is_indigenous', !!dto.isIndigenous);
    if (has('isLocal')) put('is_local', dto.isLocal == null || dto.isLocal === '' ? null : !!dto.isLocal);
    if (has('contractorSuper')) put('contractor_super', !!dto.contractorSuper);
    for (const [k, col] of [['superFundName', 'super_fund_name'], ['superFundAbn', 'super_fund_abn'], ['superFundUsi', 'super_fund_usi'], ['superMemberNumber', 'super_member_number'], ['bpayBiller', 'bpay_biller'], ['bpayCrn', 'bpay_crn'], ['employeeId', 'employee_id']]) if (has(k)) put(col, dto[k] || null);
    if (has('flags')) put('flags', Array.isArray(dto.flags) ? dto.flags.map(String) : []);
    if (has('tparReportable')) put('tpar_reportable', !!dto.tparReportable);
    /* Build 46 (demo C4): where purchase orders are emailed. Blank uses the ordinary email. */
    if (has('ordersEmail')) {
      const e = String(dto.ordersEmail || '').trim();
      if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new BadRequestException('The orders email is not an email address.');
      put('orders_email', e || null);
    }
    if (sets.length) await c.query(`UPDATE property.ap_creditor SET ${sets.join(', ')} WHERE id=$1`, vals);
  }

  private async creditorAging(council: string, creditorId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT balance, (current_date - due_date) AS days_over FROM property.ap_invoice WHERE creditor_id=$1 AND balance>0.005`, [creditorId]);
    const b = { current: 0, d30: 0, d60: 0, d90: 0, d90plus: 0, total: 0 };
    for (const r of rows) {
      const bal = Number(r.balance), over = Number(r.days_over);
      if (over <= 0) b.current += bal; else if (over <= 30) b.d30 += bal; else if (over <= 60) b.d60 += bal; else if (over <= 90) b.d90 += bal; else b.d90plus += bal;
      b.total += bal;
    }
    for (const k of Object.keys(b) as (keyof typeof b)[]) b[k] = round2(b[k]);
    return b;
  }

  // ---- bills (supplier invoices) -------------------------------------------
  /* One predicate for the register and the count beside it. */
  private invoicesWhere(opts: { creditorId?: string; status?: string }) {
    const params: any[] = []; const where: string[] = [];
    if (opts.creditorId) { params.push(opts.creditorId); where.push(`i.creditor_id=$${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`i.status=$${params.length}`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  listInvoices(council: string, opts: { creditorId?: string; status?: string } = {}) {
    const { wsql, params } = this.invoicesWhere(opts);
    return this.tenant.query(council,
      `SELECT i.id, i.bill_number AS "billNumber", i.supplier_ref AS "supplierRef", i.invoice_date AS "invoiceDate", i.due_date AS "dueDate", c.name AS "creditor",
              i.description, i.total, i.balance, i.status
         FROM property.ap_invoice i JOIN property.ap_creditor c ON c.id=i.creditor_id
        ${wsql} ORDER BY i.invoice_date DESC, i.bill_number DESC LIMIT ${BILLS_CAP}`, params);
  }

  /**
   * How many supplier bills the filters really match, and what is still owed
   * across all of them, against the 500 the register shows.
   *
   * A council pays several thousand supplier invoices a year, so the register,
   * ordered by invoice date, was showing a few months and calling itself the
   * bills register. Two failures came out of the one cap. A clerk chasing a
   * supplier reference off a statement typed it into the column filter and was
   * told the bill had never been entered, which is the first step towards paying
   * it twice. And the outstanding figure - the number somebody reads off this
   * screen to answer "what do we owe?" - was the balance of whatever five
   * hundred bills happened to be most recent.
   *
   * The balance is summed in the database over the whole filtered set. A
   * creditors figure that quietly covers only the visible page is not an
   * approximation of what the council owes; it is a different number entirely,
   * and it is smaller, which is the direction that does the damage.
   */
  async invoicesCount(council: string, opts: { creditorId?: string; status?: string } = {}): Promise<RegisterCount & { totalOutstanding: number }> {
    const { wsql, params } = this.invoicesWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(i.balance),0) AS balance
         FROM property.ap_invoice i JOIN property.ap_creditor c ON c.id=i.creditor_id
        ${wsql}`, params);
    return {
      total: Number(r?.n || 0), cap: BILLS_CAP,
      totalOutstanding: Math.round(Number(r?.balance || 0) * 100) / 100,
    };
  }

  async getInvoice(council: string, id: string) {
    const inv = (await this.tenant.query<any>(council,
      `SELECT i.id, i.bill_number AS "billNumber", i.supplier_ref AS "supplierRef", i.invoice_date AS "invoiceDate", i.due_date AS "dueDate", i.description,
              i.subtotal, i.gst, i.total, i.balance, i.status, c.id AS "creditorId", c.name AS "creditor", c.creditor_number AS "creditorNumber"
         FROM property.ap_invoice i JOIN property.ap_creditor c ON c.id=i.creditor_id WHERE i.id=$1`, [id]))[0];
    if (!inv) throw new NotFoundException('Bill not found');
    inv.lines = await this.tenant.query(council,
      `SELECT l.id, l.description, l.amount, l.taxable, l.gst_amount AS "gstAmount", a.code AS "expenseAccountCode", a.name AS "expenseAccountName", l.fund,
              property.gl_account_string(l.cost_centre_id, l.expense_account_id, l.project_id, l.sub_project_id) AS "accountString"
         FROM property.ap_invoice_line l LEFT JOIN property.gl_account a ON a.id=l.expense_account_id WHERE l.invoice_id=$1 ORDER BY l.sort_order`, [id]);
    { const tg = await this.tenant.withUser(council, null, (c) => trackingOf(c, 'AP', inv.lines.map((l: any) => l.id))); for (const l of inv.lines) l.tracking = tg.get(l.id) || {}; }
    inv.allocations = await this.tenant.query(council,
      `SELECT p.payment_number AS "paymentNumber", p.payment_date AS "paymentDate", p.method, al.amount
         FROM property.ap_allocation al JOIN property.ap_payment p ON p.id=al.payment_id WHERE al.invoice_id=$1 ORDER BY p.payment_date`, [id]);
    return inv;
  }

  async createInvoice(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const s = (await c.query(`SELECT require_bill_approval FROM property.ap_settings WHERE id=1`)).rows[0];
      const r: any = await this.createInvoiceTx(c, user, { ...dto, awaitApproval: !!s?.require_bill_approval, checkDuplicate: true });
      /* Build 56 (remediation plan FIN-04): the same supplier invoice number is
         refused above; a bill from the same supplier for the same total within
         fourteen days, under a different or no reference, is the other shape a
         duplicate takes (a statement keyed as an invoice, a re-sent PDF). It is
         a warning, because it is sometimes genuine (a monthly fixed charge). */
      const near = (await c.query(
        `SELECT bill_number AS "billNumber", supplier_ref AS "supplierRef", invoice_date AS "invoiceDate"
           FROM property.ap_invoice
          WHERE creditor_id=$1 AND id<>$2 AND status<>'cancelled' AND total=$3
            AND invoice_date BETWEEN ($4::date - 14) AND ($4::date + 14)
          ORDER BY invoice_date DESC LIMIT 3`,
        [dto.creditorId, r.id, r.total, dto.invoiceDate || new Date().toISOString().slice(0, 10)])).rows;
      if (near.length) r.duplicateWarning = `Possible duplicate: ${near.map((x: any) => `bill ${x.billNumber}${x.supplierRef ? ` (${x.supplierRef})` : ''}`).join(', ')} from the same supplier for the same total within fourteen days. Check before it is paid.`;
      return r;
    });
  }

  /* ---- Build 56 (remediation plan FIN-01): supplier credit notes ---------------
   * A credit against a posted bill, line by line. Each credited amount reverses
   * the expense on the SAME account, fund, cost centre, project, sub project and
   * job as the bill line, and the GST in proportion, so the special purpose
   * statements by fund stay right after a credit. A line cannot be credited for
   * more than it has left, and a credit cannot exceed what is still owed on the
   * bill (a paid bill's money back is a refund, recorded as one). */
  async creditInvoice(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const inv = (await c.query(`SELECT * FROM property.ap_invoice WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!inv) throw new NotFoundException('Bill not found');
      if (inv.status === 'cancelled') throw new BadRequestException(`Bill ${inv.bill_number} is cancelled, so there is nothing to credit.`);
      if (!inv.gl_journal_id || ['awaiting_approval', 'declined'].includes(inv.status)) throw new BadRequestException(`Bill ${inv.bill_number} has not been posted yet. Change or decline it instead of crediting it.`);
      const reason = String(dto?.reason || '').trim();
      if (!reason) throw new BadRequestException('Say why the supplier is crediting this bill.');
      const asked = (Array.isArray(dto?.lines) ? dto.lines : []).map((x: any) => ({ lineId: String(x?.lineId || ''), amount: round2(x?.amount) })).filter((x: any) => x.lineId && x.amount > 0);
      if (!asked.length) throw new BadRequestException('Choose at least one line and the amount credited on it (excluding GST).');
      const lines = (await c.query(
        `SELECT l.id, l.description, l.amount, l.gst_amount, l.taxable, l.fund, l.cost_centre_id, l.project_id, l.sub_project_id, l.job_id,
                a.code AS acct, a.fund AS account_fund, fc.code AS cc,
                COALESCE((SELECT sum(x.amount) FROM property.ap_credit_note_line x WHERE x.invoice_line_id=l.id), 0) AS credited
           FROM property.ap_invoice_line l
           LEFT JOIN property.gl_account a ON a.id=l.expense_account_id
           LEFT JOIN property.gl_cost_centre fc ON fc.id=l.cost_centre_id
          WHERE l.invoice_id=$1`, [id])).rows;
      const byId = new Map(lines.map((l: any) => [l.id, l]));
      const parts: any[] = [];
      for (const a of asked) {
        const l: any = byId.get(a.lineId);
        if (!l) throw new BadRequestException('One of the lines chosen is not on this bill.');
        const left = round2(Number(l.amount) - Number(l.credited));
        if (a.amount > left + 0.004) throw new BadRequestException(`"${l.description || 'A line'}" has $${left.toFixed(2)} left to credit, less than the $${a.amount.toFixed(2)} asked for.`);
        const gst = Number(l.amount) ? round2(Number(l.gst_amount || 0) * a.amount / Number(l.amount)) : 0;
        parts.push({ l, amount: a.amount, gst, fund: l.fund || l.account_fund || null });
      }
      const subtotal = round2(parts.reduce((s2, p) => s2 + p.amount, 0));
      const gst = round2(parts.reduce((s2, p) => s2 + p.gst, 0));
      const total = round2(subtotal + gst);
      if (total > round2(Number(inv.balance)) + 0.004) throw new BadRequestException(`The credit ($${total.toFixed(2)} with GST) is more than the $${Number(inv.balance).toFixed(2)} still owed on bill ${inv.bill_number}. Money back on a paid bill is recorded as a refund.`);
      const n = Number((await c.query(`SELECT nextval('property.ap_credit_note_seq') AS n`)).rows[0].n);
      const num = `APC${String(n).padStart(6, '0')}`;
      const date = dto?.date || new Date().toISOString().slice(0, 10);
      const gl: any[] = [{ accountCode: CREDITORS_CONTROL, debit: total, credit: 0, narration: `Credit ${num} on bill ${inv.bill_number}` }];
      for (const p of parts) gl.push({ accountCode: p.l.acct || DEFAULT_EXPENSE, debit: 0, credit: p.amount, narration: `Credit ${num}: ${p.l.description || ''}`.trim(), ...(p.l.cc ? { costCentreCode: p.l.cc } : {}), jobId: p.l.job_id || null, projectId: p.l.project_id || null, subProjectId: p.l.sub_project_id || null, ...(p.fund ? { fund: p.fund } : {}) });
      if (gst > 0) gl.push({ accountCode: GST_PAID, debit: 0, credit: gst, narration: `GST on credit ${num}` });
      const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `AP credit ${num} on bill ${inv.bill_number}`, source: 'ap', lines: gl });
      const cn = (await c.query(
        `INSERT INTO property.ap_credit_note (credit_number, invoice_id, creditor_id, credit_date, supplier_ref, reason, subtotal, gst, total, gl_journal_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [num, id, inv.creditor_id, date, dto?.supplierRef || null, reason, subtotal, gst, total, jr?.id || null, user])).rows[0].id;
      for (const p of parts) await c.query(`INSERT INTO property.ap_credit_note_line (credit_note_id, invoice_line_id, amount, gst_amount, fund) VALUES ($1,$2,$3,$4,$5)`, [cn, p.l.id, p.amount, p.gst, p.fund]);
      const newBal = round2(Number(inv.balance) - total);
      await c.query(`UPDATE property.ap_invoice SET balance=$2, status=$3 WHERE id=$1`, [id, newBal, newBal <= 0.005 ? 'paid' : (newBal < Number(inv.total) - 0.005 ? 'part_paid' : inv.status)]);
      await c.query(`INSERT INTO property.ap_transaction (creditor_id, invoice_id, txn_type, txn_date, amount, reference, narration, gl_journal_id, created_by) VALUES ($1,$2,'credit',$3,$4,$5,$6,$7,$8)`,
        [inv.creditor_id, id, date, -total, num, `Credit on bill ${inv.bill_number}: ${reason}`.slice(0, 300), jr?.id || null, user]);
      await c.query(`UPDATE property.ap_creditor SET balance = balance - $2 WHERE id=$1`, [inv.creditor_id, total]);
      return { id: cn, creditNumber: num, subtotal, gst, total, billBalance: newBal, lines: parts.map((p) => ({ lineId: p.l.id, amount: p.amount, gst: p.gst, fund: p.fund })) };
    });
  }
  creditNotes(council: string, invoiceId: string) {
    return this.tenant.query(council,
      `SELECT n.id, n.credit_number AS "creditNumber", n.credit_date AS "creditDate", n.reason, n.subtotal, n.gst, n.total,
              (SELECT json_agg(json_build_object('lineId', x.invoice_line_id, 'amount', x.amount, 'gst', x.gst_amount, 'fund', x.fund)) FROM property.ap_credit_note_line x WHERE x.credit_note_id=n.id) AS lines
         FROM property.ap_credit_note n WHERE n.invoice_id=$1 ORDER BY n.created_at`, [invoiceId]);
  }
  /** FIN-01: bill lines that belong to no fund (neither the line nor its account
   *  names one). REPORTED, never assigned: which fund an old expense belonged to
   *  is an accounting decision, not something to guess. */
  fundUnallocated(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT i.bill_number AS "billNumber", i.invoice_date AS "invoiceDate", c.name AS creditor, l.description, l.amount, a.code AS "accountCode", a.name AS "accountName"
         FROM property.ap_invoice_line l
         JOIN property.ap_invoice i ON i.id=l.invoice_id AND i.status<>'cancelled'
         JOIN property.ap_creditor c ON c.id=i.creditor_id
         LEFT JOIN property.gl_account a ON a.id=l.expense_account_id
        WHERE l.fund IS NULL AND a.fund IS NULL
          AND ($1::date IS NULL OR i.invoice_date >= $1) AND ($2::date IS NULL OR i.invoice_date <= $2)
        ORDER BY i.invoice_date DESC, i.bill_number LIMIT 2000`, [q.from || null, q.to || null]);
  }

  /** Post an AP bill on an EXISTING transaction client — so callers (e.g. the
   *  procurement 3-way match) can create a bill and update their own records
   *  atomically in one transaction. Accepts an optional purchaseOrderId link. */
  async createInvoiceTx(c: any, user: string | null, dto: any) {
    const lines = (dto.lines || []).filter((l: any) => l.description || Number(l.amount));
    if (!dto.creditorId) throw new BadRequestException('Choose a creditor');
    if (!lines.length) throw new BadRequestException('Add at least one line');
    {
      const creditor = (await c.query(`SELECT id, terms_days, category_id, status, name FROM property.ap_creditor WHERE id=$1`, [dto.creditorId])).rows[0];
      if (!creditor) throw new NotFoundException('Creditor not found');
      /* WP05.08: an inactive or closed creditor takes no new bills. */
      if (creditor.status && creditor.status !== 'active') throw new BadRequestException(`${creditor.name} is ${creditor.status}, so no new bill can be entered against it.`);
      /* WP05.09: the same supplier invoice number twice for one supplier. */
      if (dto.checkDuplicate && normRef(dto.supplierRef)) {
        const dup = (await c.query(`SELECT bill_number FROM property.ap_invoice WHERE creditor_id=$1 AND status<>'cancelled' AND upper(regexp_replace(COALESCE(supplier_ref,''), '[^A-Za-z0-9]', '', 'g'))=$2 LIMIT 1`, [dto.creditorId, normRef(dto.supplierRef)])).rows[0];
        if (dup && !String(dto.duplicateOverrideReason || '').trim()) throw new BadRequestException(`Invoice ${dto.supplierRef} from ${creditor.name} has already been entered as bill ${dup.bill_number}. If this really is a different invoice, say why.`);
      }
      const catRow = creditor.category_id ? (await c.query(`SELECT a.code AS exp, fc.code AS cc FROM property.ap_creditor_category cc LEFT JOIN property.gl_account a ON a.id=cc.expense_account_id LEFT JOIN property.gl_cost_centre fc ON fc.id=cc.cost_centre_id WHERE cc.id=$1`, [creditor.category_id])).rows[0] : null;
      const catExp = catRow?.exp || null; const catCC = catRow?.cc || null;
      const invDate = dto.invoiceDate || new Date().toISOString().slice(0, 10);
      const dueDate = dto.dueDate || (await c.query(`SELECT ($1::date + ($2 || ' days')::interval)::date AS d`, [invDate, String(creditor.terms_days || 30)])).rows[0].d;
      /* THE EXPENSE IS GROUPED BY ACCOUNT **AND JOB**, not by account alone.
       *
       * It used to be keyed on the account code, which was right while a ledger
       * line had only an account to carry. A bill line can now name a job
       * (migration 0301), and two lines on one account for two different jobs
       * would have been summed into one journal line and the job dimension lost
       * on both — so the money would reach the general ledger correctly and
       * vanish from both works managers' job reports. The key is the pair. */
      const expense = new Map<string, { acct: string; jobId: string | null; fund: string | null; amount: number; cc?: string | null; projectId?: string | null; subProjectId?: string | null; tracking?: TrackingMap | null }>();
      let subtotal = 0, gst = 0;
      /* Build 50: a line may be coded with the four-part account number. Its
         parts are resolved first so a bad one is refused before anything is written. */
      const fourPart = new Map<number, any>();
      for (let i = 0; i < lines.length; i++) {
        const l: any = lines[i];
        if (l.accountString) {
          try { fourPart.set(i, await resolveAccountString(c, l.accountString)); } catch (e: any) { throw new BadRequestException(`"${l.description || 'A line'}": ${e.message}`); }
        } else if (l.projectId || l.subProjectId || l.projectCode || l.subProjectCode) {
          fourPart.set(i, { parts: null, ...(await this.finance.projectCoding(c, l)) });
        }
      }
      /* Build 52: tracking tags. A line matched to an order line takes the order
         line's tags unless it brings its own; each line's tags are checked now. */
      for (const l of lines as any[]) {
        if (l.poLineId && !l.tracking) { const t = (await trackingOf(c, 'PO', [l.poLineId])).get(l.poLineId); if (t) l.tracking = t; }
      }
      const tracked = new Map<number, TrackingMap>();
      for (let i = 0; i < lines.length; i++) { const l: any = lines[i]; if (l.tracking) tracked.set(i, await resolveTracking(c, l.tracking, `"${l.description || 'A line'}"`)); }
      const prepared = lines.map((l: any, li: number) => {
        const fp = fourPart.get(li);
        const amount = round2(l.amount);
        const taxable = l.taxable !== false;
        const calcGst = taxable ? round2(amount * GST_RATE) : 0;
        /* WP05.09, WP05.05: GST as entered from the invoice, checked against
           the line's GST code: none on a GST-free line, and within a cent of
           one eleventh of the gross (one tenth of the net) on a taxable one.
           An authorised officer correcting it at matching passes gstAmount. */
        let gstAmount = calcGst;
        if (l.gstAmount != null && l.gstAmount !== '') {
          const g = round2(l.gstAmount);
          if (!taxable && Math.abs(g) > 0.004) throw new BadRequestException(`"${l.description || 'A line'}" is GST-free but carries ${g.toFixed(2)} GST.`);
          if (taxable && Math.abs(g - calcGst) > 0.011 && !dto.gstOverride) throw new BadRequestException(`"${l.description || 'A line'}" shows ${g.toFixed(2)} GST; at 10% on ${amount.toFixed(2)} it should be ${calcGst.toFixed(2)}.`);
          gstAmount = g;
        }
        const labour = round2(l.labourAmount || 0);
        if (labour < 0 || labour > amount + 0.001) throw new BadRequestException('The labour part of a line is between nothing and the line amount.');
        const acct = fp?.parts?.account || l.expenseAccountCode || catExp || DEFAULT_EXPENSE;
        const jobId: string | null = l.jobId || null;
        /* ML-07: the fund a line belongs to, so special purpose statements match
           expense by fund. Blank means the account's fund, or the General Fund. */
        const fund: string | null = l.fund ? String(l.fund) : null;
        if (fund && !['general', 'water', 'sewer', 'dwm'].includes(fund)) throw new BadRequestException(`"${l.description || 'A line'}" names a fund this council does not keep: choose General, Water, Sewer or Domestic Waste.`);
        subtotal = round2(subtotal + amount); gst = round2(gst + gstAmount);
        /* Build 46 (demo C6): a direct line on an invoice that also matches
           orders can carry its own cost centre. */
        const cc: string | null = fp?.parts?.costCentre || (l.costCentreCode ? String(l.costCentreCode) : null);
        const projectId: string | null = fp?.projectId || null, subProjectId: string | null = fp?.subProjectId || null;
        const tk = trackingKey(l.tracking);
        const key = `${acct}|${jobId || ''}|${fund || ''}|${cc || ''}|${projectId || ''}|${subProjectId || ''}|${tk}`;
        const at = expense.get(key);
        expense.set(key, { acct, jobId, fund, cc, projectId, subProjectId, amount: round2((at?.amount || 0) + amount), tracking: tracked.get(li) || null });
        return { tracking: tracked.get(li) || null, poLineId: l.poLineId || null, description: l.description || '', amount, taxable, gstAmount, acct, jobId, fund, labour, cc, projectId, subProjectId, plantId: l.plantId || null, stockItemId: l.stockItemId || null, poId: l.purchaseOrderId || dto.purchaseOrderId || null, quantity: l.quantity != null && l.quantity !== '' ? Number(l.quantity) : null };
      });
      if (dto.gst != null && dto.gst !== '' && Math.abs(round2(dto.gst) - gst) > 0.011 && !dto.gstOverride) throw new BadRequestException(`The invoice shows ${round2(dto.gst).toFixed(2)} GST, but its lines come to ${gst.toFixed(2)}. Check the GST codes on the lines.`);
      const total = round2(subtotal + gst);
      if (total <= 0) throw new BadRequestException('The bill total must be greater than zero');
      const num = (await c.query(`SELECT meta.next_sequence_value('AP_BILL_NUMBER') AS n`)).rows[0].n;
      const invId = (await c.query(
        `INSERT INTO property.ap_invoice (bill_number, supplier_ref, creditor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status, purchase_order_id,
                                          issued_to_council, captured_from, duplicate_override_reason, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [num, dto.supplierRef || null, dto.creditorId, invDate, dueDate, dto.description || null, subtotal, gst, total, dto.awaitApproval ? 'awaiting_approval' : 'approved', dto.purchaseOrderId || null,
         dto.issuedToCouncil == null || dto.issuedToCouncil === '' ? null : !!dto.issuedToCouncil, dto.capturedFrom || null, String(dto.duplicateOverrideReason || '').trim() || null, user])).rows[0].id;
      if (dto.awaitApproval) await c.query(`INSERT INTO property.ap_invoice_approval (invoice_id, decision, decided_by) VALUES ($1,'submitted',$2)`, [invId, user]);
      let seq = 1;
      for (const p of prepared) {
        const acctId = (await c.query(`SELECT id FROM property.gl_account WHERE code=$1`, [p.acct])).rows[0]?.id;
        const lineCc = p.cc || catCC ? (await c.query(`SELECT id FROM property.gl_cost_centre WHERE code=$1`, [p.cc || catCC])).rows[0]?.id || null : null;
        const apLineId = (await c.query(`INSERT INTO property.ap_invoice_line (invoice_id, description, amount, taxable, gst_amount, expense_account_id, sort_order, labour_amount, plant_id, stock_item_id, purchase_order_id, job_id, quantity, fund, cost_centre_id, project_id, sub_project_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
          [invId, p.description, p.amount, p.taxable, p.gstAmount, acctId, seq++, p.labour, p.plantId, p.stockItemId, p.poId, p.jobId, p.quantity, p.fund, lineCc, p.projectId, p.subProjectId])).rows[0].id;
        if (p.tracking?.size) await saveTracking(c, 'AP', apLineId, p.tracking);
        /* WP11.01: a line coded to a designated inventory account (bulk fuel,
           say) is a stock receipt of its quantity at its cost, into the item
           and location the account holds. The bill's journal already debits
           that account, so the store and the ledger move together. */
        const rule = acctId ? (await c.query(`SELECT stock_item_id, location_id FROM property.inventory_account_rule WHERE account_id=$1`, [acctId])).rows[0] : null;
        if (rule || (p.stockItemId && p.quantity)) {
          if (!(p.quantity! > 0)) throw new BadRequestException(`"${p.description || 'A line'}" is coded to a stock account, so it needs the quantity received.`);
          const loc = rule?.location_id || (await c.query(`SELECT location_id FROM property.stock_item_location WHERE stock_item_id=$1 ORDER BY on_hand DESC LIMIT 1`, [p.stockItemId])).rows[0]?.location_id;
          if (!loc) throw new BadRequestException(`"${p.description || 'A line'}" names a stock item with no store location to receive it into.`);
          await this.inventory.receiveFromInvoice(c, user, { itemId: rule?.stock_item_id || p.stockItemId, locationId: loc, quantity: p.quantity!, unitCost: p.amount / p.quantity!, date: invDate, apInvoiceId: invId, note: `Bill ${num}: ${p.description || ''}`.trim() });
        }
      }
      // GL: Dr expense (per account) + Dr GST paid; Cr creditors control (total)
      const glLines: any[] = [];
      for (const e of expense.values()) glLines.push({ accountCode: e.acct, debit: e.amount, credit: 0, narration: `Bill ${num}`, costCentreCode: e.cc || catCC, jobId: e.jobId, projectId: e.projectId || null, subProjectId: e.subProjectId || null, ...(e.fund ? { fund: e.fund } : {}), ...(e.tracking?.size ? { _tracking: e.tracking } : {}) });
      if (gst > 0) glLines.push({ accountCode: GST_PAID, debit: gst, credit: 0, narration: `GST on ${num}` });
      glLines.push({ accountCode: CREDITORS_CONTROL, debit: 0, credit: total, narration: `Bill ${num}` });
      const jr = await this.finance.postSubledgerJournal(c, user, { date: invDate, narration: `AP bill ${num}`, source: 'ap', lines: glLines });
      await c.query(`UPDATE property.ap_invoice SET gl_journal_id=$2 WHERE id=$1`, [invId, jr.id]);
      // creditor ledger + balance
      await c.query(`INSERT INTO property.ap_transaction (creditor_id, invoice_id, txn_type, txn_date, amount, reference, narration, gl_journal_id) VALUES ($1,$2,'bill',$3,$4,$5,$6,$7)`,
        [dto.creditorId, invId, invDate, total, num, dto.description || null, jr.id]);
      await c.query(`UPDATE property.ap_creditor SET balance = balance + $2 WHERE id=$1`, [dto.creditorId, total]);
      return { id: invId, billNumber: num, total, subtotal, gst, status: dto.awaitApproval ? 'awaiting_approval' : 'approved' };
    }
  }

  /** WP05.01: approve or decline a bill held for approval. Somebody other than
   *  the officer who entered it decides; a decline cancels the bill and reverses
   *  its journal, with the reason. Every step is kept. */
  async decideBill(council: string, user: string | null, id: string, dto: any) {
    const decision = dto.decision === 'decline' ? 'declined' : dto.decision === 'approve' ? 'approved' : null;
    if (!decision) throw new BadRequestException('A bill is approved or declined.');
    if (decision === 'declined' && !String(dto.note || '').trim()) throw new BadRequestException('Say why the bill is declined.');
    return this.tenant.withUser(council, user, async (c) => {
      const inv = (await c.query(`SELECT * FROM property.ap_invoice WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!inv) throw new NotFoundException('Bill not found');
      if (inv.status !== 'awaiting_approval') throw new BadRequestException(`Bill ${inv.bill_number} is not waiting for approval.`);
      if (user && inv.created_by === user) throw new BadRequestException('A bill is approved by somebody other than the officer who entered it.');
      await c.query(`INSERT INTO property.ap_invoice_approval (invoice_id, decision, note, decided_by) VALUES ($1,$2,$3,$4)`, [id, decision, dto.note || null, user]);
      if (decision === 'approved') {
        /* Build 46 (demo C5): where the council asks for both signatures, a bill
           against an order is held until somebody has signed for the receipt. */
        const hold = inv.purchase_order_id ? (await c.query(
          `SELECT 1 FROM property.procurement_settings s WHERE s.id=1 AND s.receipt_signatures_required
              AND NOT EXISTS (SELECT 1 FROM property.goods_receipt g WHERE g.po_id=$1 AND g.status <> 'cancelled' AND COALESCE(g.signed_name, g.received_name) IS NOT NULL)`, [inv.purchase_order_id])).rows[0] : null;
        if (hold) {
          await c.query(`UPDATE property.ap_invoice SET held_reason=$2 WHERE id=$1`, [id, 'Waiting for the receipt to be signed for']);
          throw new BadRequestException(`Bill ${inv.bill_number} is held: nobody has signed for the goods or service on its order yet. Ask the requisitioner to receipt it, then approve.`);
        }
        await c.query(`UPDATE property.ap_invoice SET status='approved', approved_by=$2, approved_at=now(), held_reason=NULL WHERE id=$1`, [id, user]);
        return { id, status: 'approved' };
      }
      if (inv.gl_journal_id) await this.finance.reverseJournalOn(c, user, inv.gl_journal_id);
      await c.query(`UPDATE property.ap_invoice SET status='declined', balance=0, declined_reason=$2 WHERE id=$1`, [id, dto.note]);
      await c.query(`INSERT INTO property.ap_transaction (creditor_id, invoice_id, txn_type, amount, reference, narration) VALUES ($1,$2,'adjustment',$3,$4,'Bill declined')`, [inv.creditor_id, id, -Number(inv.total), inv.bill_number]);
      await c.query(`UPDATE property.ap_creditor SET balance = balance - $2 WHERE id=$1`, [inv.creditor_id, Number(inv.total)]);
      return { id, status: 'declined' };
    });
  }

  billApprovals(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT a.decision, a.note, a.decided_at AS "decidedAt", u.display_name AS "decidedBy" FROM property.ap_invoice_approval a LEFT JOIN platform.app_user u ON u.id=a.decided_by WHERE a.invoice_id=$1 ORDER BY a.decided_at`, [id]);
  }

  awaitingApproval(council: string) {
    return this.tenant.query(council,
      `SELECT i.id, i.bill_number AS "billNumber", i.supplier_ref AS "supplierRef", c.name AS creditor, i.invoice_date AS "invoiceDate", i.total, u.display_name AS "enteredBy", i.created_at AS "enteredAt"
         FROM property.ap_invoice i JOIN property.ap_creditor c ON c.id=i.creditor_id LEFT JOIN platform.app_user u ON u.id=i.created_by
        WHERE i.status='awaiting_approval' ORDER BY i.created_at`);
  }

  /** WP05.11: a payment the bank rejected is cancelled with the reason. Its
   *  journal is reversed, the bills it paid go back to what they owed, and the
   *  creditor's balance is restored. A payment already reconciled to the bank
   *  statement cannot be cancelled. */
  async cancelPayment(council: string, user: string | null, id: string, dto: any) {
    const why = String(dto.reason || '').trim();
    if (!why) throw new BadRequestException('Say why the payment failed.');
    return this.tenant.withUser(council, user, async (c) => {
      const p = (await c.query(`SELECT * FROM property.ap_payment WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!p) throw new NotFoundException('Payment not found');
      if (p.status === 'cancelled') throw new BadRequestException(`Payment ${p.payment_number} is already cancelled.`);
      await this.lockCreditor(c, p.creditor_id);
      const rec = p.gl_journal_id ? (await c.query(`SELECT 1 FROM property.gl_entry WHERE journal_id=$1 AND bank_reconciled LIMIT 1`, [p.gl_journal_id])).rows[0] : null;
      if (rec) throw new BadRequestException(`Payment ${p.payment_number} has been reconciled to the bank statement, so the bank paid it. Raise a refund from the supplier instead.`);
      const rev = p.gl_journal_id ? await this.finance.reverseJournalOn(c, user, p.gl_journal_id) : null;
      const allocs = (await c.query(`SELECT id, invoice_id, amount FROM property.ap_allocation WHERE payment_id=$1 AND NOT reversed`, [id])).rows;
      for (const a of allocs) {
        const inv = (await c.query(`SELECT balance, total FROM property.ap_invoice WHERE id=$1 FOR UPDATE`, [a.invoice_id])).rows[0];
        const bal = round2(Number(inv.balance) + Number(a.amount));
        await c.query(`UPDATE property.ap_invoice SET balance=$2, status=$3 WHERE id=$1`, [a.invoice_id, bal, bal >= Number(inv.total) - 0.005 ? 'approved' : 'part_paid']);
        await c.query(`UPDATE property.ap_allocation SET reversed=true WHERE id=$1`, [a.id]);
      }
      await c.query(`UPDATE property.ap_payment SET status='cancelled', cancelled_at=now(), cancelled_by=$2, cancel_reason=$3, reversal_journal_id=$4 WHERE id=$1`, [id, user, why, (rev as any)?.id || null]);
      await c.query(`INSERT INTO property.ap_transaction (creditor_id, txn_type, amount, reference, narration) VALUES ($1,'adjustment',$2,$3,$4)`, [p.creditor_id, Number(p.amount), p.payment_number, `Payment cancelled: ${why}`]);
      await c.query(`UPDATE property.ap_creditor SET balance = balance + $2 WHERE id=$1`, [p.creditor_id, Number(p.amount)]);
      return { id, status: 'cancelled', billsReopened: allocs.length };
    });
  }

  async cancelInvoice(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const inv = (await c.query(`SELECT * FROM property.ap_invoice WHERE id=$1`, [id])).rows[0];
      if (!inv) throw new NotFoundException('Bill not found');
      if (Number(inv.balance) !== Number(inv.total)) throw new BadRequestException('Only an unpaid bill can be cancelled — raise a credit or adjustment instead.');
      if (inv.status === 'cancelled') throw new BadRequestException('Already cancelled');
      /* On THIS connection, inside this transaction, and not swallowed. The
         reversal and the cancellation are one event: a cancelled invoice whose
         journal is still posted overstates the control account permanently, and
         a reversed journal on a live invoice does the same in reverse. If the
         reversal cannot be made - a closed period is the realistic one - the
         cancellation fails with the reason, which is what the officer needs in
         order to reopen the period and try again. */
      if (inv.gl_journal_id) await this.finance.reverseJournalOn(c, user, inv.gl_journal_id);
      await c.query(`UPDATE property.ap_invoice SET status='cancelled', balance=0 WHERE id=$1`, [id]);
      await c.query(`INSERT INTO property.ap_transaction (creditor_id, invoice_id, txn_type, amount, reference, narration) VALUES ($1,$2,'adjustment',$3,$4,'Bill cancelled')`,
        [inv.creditor_id, id, -Number(inv.total), inv.bill_number]);
      await c.query(`UPDATE property.ap_creditor SET balance = balance - $2 WHERE id=$1`, [inv.creditor_id, Number(inv.total)]);
      return { ok: true };
    });
  }

  // ---- payments (with open-item allocation) --------------------------------
  /** No-ABN withholding for a payment: 47% is withheld from a supplier that
   *  quoted no ABN (and is not exempt) when the payment exceeds the $75 threshold.
   *  Returns the amount to withhold (0 when it doesn't apply). */
  private async withholdingFor(c: any, creditorId: string, amount: number): Promise<number> {
    const cr = (await c.query(`SELECT abn, withholding_exempt FROM property.ap_creditor WHERE id=$1`, [creditorId])).rows[0];
    if (!cr) return 0;
    const noAbn = !cr.abn || String(cr.abn).trim() === '';
    if (!noAbn || cr.withholding_exempt || amount <= NO_ABN_THRESHOLD) return 0;
    return round2(amount * NO_ABN_RATE);
  }
  /** GL legs for an AP payment: Dr creditors control (settled in full); Cr bank
   *  (net paid to the supplier); Cr PAYG withholding payable (any amount withheld). */
  private paymentGlLines(num: string, amount: number, withheld: number, bank: string = BANK) {
    const net = round2(amount - withheld);
    const lines: any[] = [
      { accountCode: CREDITORS_CONTROL, debit: amount, credit: 0, narration: `Payment ${num}` },
      { accountCode: bank, debit: 0, credit: net, narration: `Payment ${num}` },
    ];
    if (withheld > 0) lines.push({ accountCode: WITHHOLDING_PAYABLE, debit: 0, credit: withheld, narration: `No-ABN withholding ${num}` });
    return lines;
  }

  /**
   * Serialise everything that pays one creditor.
   *
   * Both payment paths — a person entering a payment, and a payment run — derive
   * or allocate against the creditor's open bills, take sequence numbers, post a
   * GL journal, then lock invoice rows. Taking a transaction-scoped advisory lock
   * on the CREDITOR first, in both paths, gives them one agreed ordering
   * (creditor → sequences → invoice rows) so they queue behind each other rather
   * than interleaving. It is also what makes it safe for a payment run to
   * re-derive its amounts inside the transaction: without it the recomputed
   * figure could go stale between the read and the write it guards.
   *
   * Transaction-scoped, so COMMIT or ROLLBACK releases it with nothing to clean
   * up. `hashtext` turns the uuid into the bigint the advisory-lock API wants.
   */
  private async lockCreditor(c: any, creditorId: string): Promise<void> {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [String(creditorId)]);
  }

  async createPayment(council: string, user: string | null, dto: any) {
    const amount = round2(dto.amount);
    if (!dto.creditorId || amount <= 0) throw new BadRequestException('Choose a creditor and enter a positive amount');
    return this.tenant.withUser(council, user, async (c) => {
      await this.lockCreditor(c, dto.creditorId);
      const creditor = (await c.query(`SELECT id, payment_method, status, name FROM property.ap_creditor WHERE id=$1`, [dto.creditorId])).rows[0];
      if (!creditor) throw new NotFoundException('Creditor not found');
      if (creditor.status === 'closed') throw new BadRequestException(`${creditor.name} is closed, so no payment can be made to it.`);
      const date = dto.date || new Date().toISOString().slice(0, 10);
      const method = dto.method || creditor.payment_method || 'eft';
      if (!METHODS.includes(method)) throw new BadRequestException('A payment is by EFT, cheque, BPAY, direct debit or card.');
      const num = (await c.query(`SELECT meta.next_sequence_value('AP_PAYMENT_NUMBER') AS n`)).rows[0].n;
      // GL: Dr creditors control; Cr bank (net); Cr PAYG withholding payable (if no ABN)
      const withheld = await this.withholdingFor(c, dto.creditorId, amount);
      const netPaid = round2(amount - withheld);
      const bank = await this.payingAccount(c, dto.bankAccountCode);
      const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `AP payment ${num}`, source: 'ap', lines: this.paymentGlLines(num, amount, withheld, bank) });
      const payId = (await c.query(
        `INSERT INTO property.ap_payment (payment_number, creditor_id, payment_date, amount, withheld, net_paid, method, reference, gl_journal_id, run_id, bank_account_code) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [num, dto.creditorId, date, amount, withheld, netPaid, method, dto.reference || null, jr.id, dto.runId || null, bank])).rows[0].id;
      await c.query(`INSERT INTO property.ap_transaction (creditor_id, txn_type, txn_date, amount, reference, narration, gl_journal_id) VALUES ($1,'payment',$2,$3,$4,$5,$6)`,
        [dto.creditorId, date, -amount, num, dto.reference || null, jr.id]);
      // allocate: explicit or oldest-first
      let remaining = amount;
      const targets: Array<{ id: string; amount: number }> = [];
      if (Array.isArray(dto.allocations) && dto.allocations.length) {
        for (const a of dto.allocations) targets.push({ id: a.invoiceId, amount: round2(a.amount) });
      } else {
        const open = (await c.query(`SELECT id, balance FROM property.ap_invoice WHERE creditor_id=$1 AND balance>0.005 AND ${OPEN_BILL} ORDER BY due_date, invoice_date`, [dto.creditorId])).rows;
        for (const inv of open) { if (remaining <= 0) break; const alloc = Math.min(remaining, Number(inv.balance)); targets.push({ id: inv.id, amount: round2(alloc) }); remaining = round2(remaining - alloc); }
      }
      let allocated = 0;
      let left = amount;   // never allocate more than the payment made
      for (const t of targets) {
        if (t.amount <= 0 || left <= 0.005) continue;
        // FOR UPDATE: this balance is read, an allocation subtracted from it in
        // JavaScript, and the result written back two lines down. The creditor-level
        // rollup below is atomic (`balance = balance - $2`), so unlocked the two
        // diverge: two staff paying the same bill at once both read balance 500,
        // both allocate 500 and both write 0, the bill absorbs 1000 of allocation,
        // and open bills stop tying to the Creditors Control account.
        //
        // Lock ordering: AP takes its sequence numbers (AP payment number, then the
        // GL journal number) before it touches any bill, and every AP path — this
        // one, the payment run, cancelInvoice — does it that way. The lock goes here,
        // where the value is used, rather than earlier, so that order is unchanged.
        const inv = (await c.query(`SELECT balance, creditor_id, status FROM property.ap_invoice WHERE id=$1 FOR UPDATE`, [t.id])).rows[0];
        if (!inv || inv.creditor_id !== dto.creditorId) continue;   // never pay down another creditor's bill
        if (['awaiting_approval', 'declined', 'cancelled'].includes(inv.status)) throw new BadRequestException('A bill waiting for approval, declined or cancelled cannot be paid.');
        const use = round2(Math.min(t.amount, Number(inv.balance), left));
        if (use <= 0) continue;
        const newBal = round2(Number(inv.balance) - use);
        await c.query(`UPDATE property.ap_invoice SET balance=$2, status=$3 WHERE id=$1`, [t.id, newBal, newBal <= 0.005 ? 'paid' : 'part_paid']);
        await c.query(`INSERT INTO property.ap_allocation (payment_id, invoice_id, amount) VALUES ($1,$2,$3)`, [payId, t.id, use]);
        allocated = round2(allocated + use); left = round2(left - use);
      }
      await c.query(`UPDATE property.ap_creditor SET balance = balance - $2 WHERE id=$1`, [dto.creditorId, amount]);
      return { id: payId, paymentNumber: num, method, allocated, unallocated: round2(amount - allocated), withheld, netPaid };
    });
  }

  // ---- payment run (pay all approved bills due on/before a date) ------------
  async paymentRunPreview(council: string, opts: { asAt?: string; creditorId?: string } = {}) {
    const asAt = opts.asAt || new Date().toISOString().slice(0, 10);
    const params: any[] = [asAt]; let extra = '';
    if (opts.creditorId) { params.push(opts.creditorId); extra = ` AND c.id=$${params.length}`; }
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id AS "creditorId", c.creditor_number AS "creditorNumber", c.name, c.payment_method AS "paymentMethod",
              c.bank_bsb AS "bankBsb", c.bank_account AS "bankAccount",
              COALESCE(sum(i.balance),0) AS "amount", count(i.id)::int AS "billCount"
         FROM property.ap_creditor c
         JOIN property.ap_invoice i ON i.creditor_id=c.id AND i.balance>0.005 AND i.${OPEN_BILL} AND i.due_date <= $1::date
        WHERE c.status <> 'closed'${extra}
        GROUP BY c.id, c.creditor_number, c.name, c.payment_method, c.bank_bsb, c.bank_account
        HAVING sum(i.balance) > 0.005 ORDER BY c.name`, params);
    /* Build 39: whether each EFT supplier's CURRENT bank details have been verified
       (EftSure, Credit Sense or an officer's call back), and whether the council
       holds unverified ones out of a run. */
    const check = await this.bankChecks(council, rows.filter((r: any) => r.paymentMethod === 'eft').map((r: any) => r.creditorId));
    const creditors = rows.map((r: any) => ({ ...r, amount: round2(r.amount), bankVerified: r.paymentMethod === 'eft' ? check.verified.has(String(r.creditorId)) : null }));
    const total = round2(creditors.reduce((s: number, r: any) => s + r.amount, 0));
    return { asAt, creditors, total, count: creditors.length, blockUnverified: check.block };
  }

  /** Build 39: verified supplier bank details (property.bank_verification), read
   *  here directly so finance does not depend on the integrations module. */
  private async bankChecks(council: string, ids: string[]): Promise<{ verified: Set<string>; block: boolean }> {
    const verified = new Set<string>();
    const cfg = await this.tenant.query<any>(council, `SELECT bool_or(enabled AND (settings->>'blockUnverified')::boolean) AS block FROM property.vendor_integration WHERE code IN ('eftsure','creditsense')`).catch(() => [] as any[]);
    if (ids.length) {
      const rows = await this.tenant.query<any>(council,
        `SELECT c.id::text AS id, c.bank_bsb, c.bank_account, c.bank_account_name,
                (SELECT array_agg(v.details_hash) FROM property.bank_verification v WHERE v.subject_kind='supplier' AND v.subject_id=c.id AND v.status='verified') AS hashes
           FROM property.ap_creditor c WHERE c.id = ANY($1::uuid[])`, [ids]).catch(() => [] as any[]);
      for (const r of rows) if ((r.hashes || []).includes(VendorIntegrationsService.detailsHash(r.bank_bsb, r.bank_account, r.bank_account_name))) verified.add(r.id);
    }
    return { verified, block: cfg[0]?.block === true };
  }

  async paymentRunExecute(council: string, user: string | null, dto: any) {
    const asAt = dto.asAt || new Date().toISOString().slice(0, 10);
    const preview = await this.paymentRunPreview(council, { asAt });
    let selected = preview.creditors;
    if (Array.isArray(dto.creditorIds) && dto.creditorIds.length) {
      const set = new Set(dto.creditorIds);
      selected = selected.filter((c: any) => set.has(c.creditorId));
    }
    if (!selected.length) return { paid: 0, total: 0, payments: [], skipped: [] };
    // Deterministic order, so two runs covering overlapping creditors take their
    // locks in the same sequence and queue rather than deadlock. (The preview
    // already orders by name, but that is a presentation choice; this does not
    // depend on it.)
    selected = [...selected].sort((a: any, b: any) => String(a.creditorId).localeCompare(String(b.creditorId)));
    /* Build 39: where the council holds unverified bank details out of a run, an EFT
       supplier whose current details are not verified is skipped and named. */
    const held: any[] = preview.blockUnverified
      ? selected.filter((cr: any) => cr.paymentMethod === 'eft' && cr.bankVerified === false).map((cr: any) => ({ creditor: cr.name, previewed: cr.amount, paid: 0, reason: 'Bank details not verified' }))
      : [];
    if (held.length) selected = selected.filter((cr: any) => !(cr.paymentMethod === 'eft' && cr.bankVerified === false));
    if (!selected.length) return { paid: 0, total: 0, payments: [], skipped: held };

    return this.tenant.withUser(council, user, async (c) => {
      const runId = (await c.query(`SELECT gen_random_uuid() AS id`)).rows[0].id;
      const payments: any[] = [];
      const skipped: any[] = [];
      let total = 0;
      for (const cr of selected) {
        // The preview ran on the pool, OUTSIDE this transaction — which is the
        // whole defect. Between previewing and executing, another payment run or
        // a manual payment can settle some or all of these bills, and the run
        // would still write an ap_payment, a Dr Creditors / Cr Bank journal and a
        // creditor-balance decrement for the stale figure: the bank pays twice
        // and the creditor balance goes negative. So re-derive what is ACTUALLY
        // payable, under the creditor lock, using the SAME predicate the preview
        // used.
        await this.lockCreditor(c, cr.creditorId);
        const payableNow = round2(Number((await c.query(
          `SELECT COALESCE(sum(balance),0) AS amt
             FROM property.ap_invoice
            WHERE creditor_id=$1 AND balance > 0.005 AND ${OPEN_BILL} AND due_date <= $2::date`,
          [cr.creditorId, asAt])).rows[0].amt));

        // Never pay MORE than the operator saw and approved in the preview — a
        // bill raised in the meantime must not silently enlarge an authorised
        // run. Paying LESS is correct and expected: it means someone else has
        // already settled part of it.
        const previewed = round2(cr.amount);
        const amount = round2(Math.min(previewed, payableNow));
        if (amount <= 0.005) {
          skipped.push({ creditor: cr.name, previewed, paid: 0, reason: 'Already paid since the preview was taken' });
          continue;
        }
        const res = await this.createPaymentInternal(c, user, { creditorId: cr.creditorId, amount, date: asAt, method: cr.paymentMethod, reference: `Run ${String(asAt)}`, runId, bankAccountCode: dto.bankAccountCode || null });
        payments.push({ creditor: cr.name, paymentNumber: res.paymentNumber, amount, method: cr.paymentMethod, ...(amount < previewed ? { previewed, reducedBecause: 'Part of this balance was paid after the preview was taken' } : {}) });
        total = round2(total + amount);
      }
      return { paid: payments.length, total, runId, asAt, payments, skipped: [...held, ...skipped] };
    });
  }

  /** The bank account a payment is paid from (WP02.14): an active asset account,
   *  the municipal bank by default. */
  private async payingAccount(c: any, code?: string | null): Promise<string> {
    if (!code || code === BANK) return BANK;
    const a = (await c.query(`SELECT code, account_type, is_active FROM property.gl_account WHERE code=$1`, [String(code)])).rows[0];
    if (!a) throw new BadRequestException(`There is no account ${code} to pay from.`);
    if (a.account_type !== 'asset' || a.is_active === false) throw new BadRequestException(`${code} is not an active bank or cash account, so a payment cannot be made from it.`);
    return a.code;
  }

  // internal payment builder reused by the payment run (already inside a transaction)
  private async createPaymentInternal(c: any, user: string | null, dto: any) {
    const amount = round2(dto.amount);
    const date = dto.date;
    const method = dto.method || 'eft';
    const num = (await c.query(`SELECT meta.next_sequence_value('AP_PAYMENT_NUMBER') AS n`)).rows[0].n;
    const withheld = await this.withholdingFor(c, dto.creditorId, amount);
    const netPaid = round2(amount - withheld);
    const bank = await this.payingAccount(c, dto.bankAccountCode);
    const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `AP payment ${num}`, source: 'ap', lines: this.paymentGlLines(num, amount, withheld, bank) });
    const payId = (await c.query(
      `INSERT INTO property.ap_payment (payment_number, creditor_id, payment_date, amount, withheld, net_paid, method, reference, gl_journal_id, run_id, bank_account_code) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [num, dto.creditorId, date, amount, withheld, netPaid, method, dto.reference || null, jr.id, dto.runId || null, bank])).rows[0].id;
    await c.query(`INSERT INTO property.ap_transaction (creditor_id, txn_type, txn_date, amount, reference, narration, gl_journal_id) VALUES ($1,'payment',$2,$3,$4,$5,$6)`,
      [dto.creditorId, date, -amount, num, dto.reference || null, jr.id]);
    // oldest-first allocation
    let remaining = amount, allocated = 0;
    // FOR UPDATE: unlike createPayment, this loop writes back the balance it read
    // in THIS query — there is no second read — so the lock has to be taken here or
    // the read/write pair is not atomic at all. Without it two payment runs started
    // at the same moment both read balance 500 on the same bill and both wrote 0,
    // and the bill showed settled once while the bank paid twice. The rows are
    // locked after the AP payment and GL journal sequence numbers, which is the
    // order every AP path uses. `ORDER BY due_date, invoice_date` is also the order
    // they are locked in, and it is the same order createPayment allocates in.
    const open = (await c.query(`SELECT id, balance FROM property.ap_invoice WHERE creditor_id=$1 AND balance>0.005 AND ${OPEN_BILL} ORDER BY due_date, invoice_date FOR UPDATE`, [dto.creditorId])).rows;
    for (const inv of open) {
      if (remaining <= 0.005) break;
      const use = Math.min(remaining, Number(inv.balance));
      if (use <= 0) continue;
      const newBal = round2(Number(inv.balance) - use);
      await c.query(`UPDATE property.ap_invoice SET balance=$2, status=$3 WHERE id=$1`, [inv.id, newBal, newBal <= 0.005 ? 'paid' : 'part_paid']);
      await c.query(`INSERT INTO property.ap_allocation (payment_id, invoice_id, amount) VALUES ($1,$2,$3)`, [payId, inv.id, use]);
      allocated = round2(allocated + use); remaining = round2(remaining - use);
    }
    await c.query(`UPDATE property.ap_creditor SET balance = balance - $2 WHERE id=$1`, [dto.creditorId, amount]);
    return { id: payId, paymentNumber: num, allocated, withheld, netPaid };
  }

  // ---- ABA (bank payment file) ---------------------------------------------
  // Generates a Cemtex/ABA direct-entry file for a completed EFT payment run.
  async abaFile(council: string, runId: string, opts: { bsb?: string; account?: string; name?: string } = {}) {
    const pays = await this.tenant.query<any>(council,
      `SELECT COALESCE(p.net_paid, p.amount) AS amount, p.payment_number, c.name, c.bank_bsb, c.bank_account
         FROM property.ap_payment p JOIN property.ap_creditor c ON c.id=p.creditor_id
        WHERE p.run_id=$1 AND p.method='eft' AND c.bank_bsb IS NOT NULL AND c.bank_account IS NOT NULL
          AND COALESCE(p.net_paid, p.amount) > 0
        ORDER BY c.name`, [runId]);
    if (!pays.length) throw new BadRequestException('No EFT payments with bank details in this run');
    const selfBsb = (opts.bsb || '000-000').replace(/[^0-9-]/g, '');
    const selfAcct = opts.account || '000000000';
    const selfName = (opts.name || 'COUNCIL').toUpperCase();
    const pad = (s: string, n: number) => (s || '').toString().slice(0, n).padEnd(n, ' ');
    const padNum = (n: number, len: number) => Math.round(n * 100).toString().padStart(len, '0');
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '').slice(2); // DDMMYY-ish placeholder
    const lines: string[] = [];
    // Type 0 — descriptive record
    lines.push('0' + ' '.repeat(17) + '01' + pad(selfName, 26) + '  ' + pad(selfName, 26).slice(0, 26).padEnd(26) + pad('CREDITORS', 12) + today + ' '.repeat(40));
    let totalCents = 0;
    for (const p of pays) {
      const bsb = (p.bank_bsb || '').replace(/[^0-9-]/g, '').padEnd(7, ' ').slice(0, 7);
      const acct = pad(p.bank_account, 9);
      const amt = padNum(Number(p.amount), 10);
      totalCents += Math.round(Number(p.amount) * 100);
      // Type 1 — detail record (50 = general credit)
      lines.push('1' + bsb + acct + ' ' + '50' + amt + pad(p.name, 32) + pad(p.payment_number, 18) + selfBsb.padEnd(7, ' ').slice(0, 7) + pad(selfAcct, 9) + pad(selfName, 16) + '00000000');
    }
    // Type 7 — total record
    const total = padNum(totalCents / 100, 10);
    lines.push('7' + '999-999' + ' '.repeat(12) + total + total + '0'.repeat(10) + ' '.repeat(24) + pays.length.toString().padStart(6, '0') + ' '.repeat(40));
    return lines.join('\r\n') + '\r\n';
  }

  // ---- aged creditors -------------------------------------------------------
  async agedCreditors(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id, c.creditor_number AS "creditorNumber", c.name, c.balance,
              i.balance AS inv_balance, (current_date - i.due_date) AS days_over
         FROM property.ap_creditor c LEFT JOIN property.ap_invoice i ON i.creditor_id=c.id AND i.balance>0.005 AND i.status<>'cancelled'
        WHERE c.is_active ORDER BY c.name`);
    const map = new Map<string, any>();
    for (const r of rows) {
      let g = map.get(r.id); if (!g) { g = { creditorNumber: r.creditorNumber, name: r.name, current: 0, d30: 0, d60: 0, d90: 0, d90plus: 0, total: 0 }; map.set(r.id, g); }
      if (r.inv_balance == null) continue;
      const bal = Number(r.inv_balance), over = Number(r.days_over);
      if (over <= 0) g.current += bal; else if (over <= 30) g.d30 += bal; else if (over <= 60) g.d60 += bal; else if (over <= 90) g.d90 += bal; else g.d90plus += bal;
      g.total += bal;
    }
    const creditors = [...map.values()].filter((g) => g.total > 0.005).map((g) => { for (const k of ['current', 'd30', 'd60', 'd90', 'd90plus', 'total']) g[k] = round2(g[k]); return g; });
    const totals = creditors.reduce((t, g) => { for (const k of ['current', 'd30', 'd60', 'd90', 'd90plus', 'total']) t[k] = round2(t[k] + g[k]); return t; }, { current: 0, d30: 0, d60: 0, d90: 0, d90plus: 0, total: 0 });
    return { creditors, totals };
  }

  // ---- remittance advice (printable) ---------------------------------------
  async remittanceHtml(council: string, paymentId: string) {
    const p = (await this.tenant.query<any>(council,
      `SELECT p.payment_number, p.payment_date, p.amount, p.withheld, COALESCE(p.net_paid, p.amount) AS net_paid, p.method, p.reference, c.name, c.creditor_number
         FROM property.ap_payment p JOIN property.ap_creditor c ON c.id=p.creditor_id WHERE p.id=$1`, [paymentId]))[0];
    if (!p) throw new NotFoundException('Payment not found');
    const T = printTheme(await this.brand.tokens(council));
    const payer = await this.payerHtml(council);
    const withheld = Number(p.withheld || 0);
    const allocs = await this.tenant.query<any>(council,
      `SELECT i.bill_number, i.supplier_ref, i.invoice_date, al.amount
         FROM property.ap_allocation al JOIN property.ap_invoice i ON i.id=al.invoice_id WHERE al.payment_id=$1 ORDER BY i.invoice_date`, [paymentId]);
    const rows = allocs.map((a: any) => `<tr><td>${String(a.invoice_date).slice(0, 10)}</td><td>${a.bill_number}</td><td>${a.supplier_ref || ''}</td><td class="r">${money(a.amount)}</td></tr>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Remittance ${p.payment_number}</title><style>
      body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#222;margin:32px;font-size:13px}
      h1{color:${T.brand};font-size:20px;margin:0} .muted{color:#888} table{width:100%;border-collapse:collapse;margin-top:14px}
      th{text-align:left;color:#888;font-size:11px;text-transform:uppercase;border-bottom:2px solid ${T.edge};padding:7px 10px}
      td{padding:7px 10px;border-bottom:1px solid ${T.edge}} .r{text-align:right} tfoot td{font-weight:700}
      .payer{font-size:12px;line-height:1.45;color:#333}
      @media print{body{margin:0}}</style></head><body>
      ${payer}
      <div style="display:flex;justify-content:space-between;margin-top:14px"><div><h1>Remittance Advice</h1><div class="muted">${p.name} · ${p.creditor_number}</div></div>
      <div class="r"><div class="muted">Paid ${String(p.payment_date).slice(0, 10)} · ${String(p.method).toUpperCase()}</div><div style="font-size:24px;font-weight:800;color:${T.brand}">${money(p.net_paid)}</div></div></div>
      <table><thead><tr><th>Bill date</th><th>Our ref</th><th>Supplier ref</th><th class="r">Amount</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="4" class="muted">Payment on account.</td></tr>'}</tbody>
      <tfoot><tr><td colspan="3" class="r">Amount settled</td><td class="r">${money(p.amount)}</td></tr>
      ${withheld > 0 ? `<tr><td colspan="3" class="r">Less PAYG withheld — no ABN quoted (47%)</td><td class="r">−${money(withheld)}</td></tr><tr><td colspan="3" class="r">Net paid to you</td><td class="r">${money(p.net_paid)}</td></tr>` : ''}</tfoot></table>
      ${withheld > 0 ? `<div class="muted" style="margin-top:12px">As no ABN was quoted, 47% has been withheld and remitted to the ATO. This amount counts towards your income tax; see your payment summary.</div>` : ''}
      </body></html>`;
    function money(n: any) { return '$' + Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  }


  /* ---------------------------------------------------------------------------
   * WHO IS PAYING.
   *
   * A remittance advice is a document that LEAVES THE BUILDING: it goes to a
   * supplier to tell them what the money in their account was for. This one named
   * the supplier, the bills and the amount, and never said who had paid it. A
   * supplier reconciling a bank deposit against it has nothing to match it to.
   *
   * Same source as the tax invoice and the rate notice — the council's name and
   * the ABN block from `settings #> '{rates,notice}'` — so a council fills it in
   * once in Administration → Rates → Notice and it appears on everything it
   * sends. One query against the council row.
   * ------------------------------------------------------------------------- */
  private async payerHtml(council: string): Promise<string> {
    const r = await this.tenant.query<any>(council,
      `SELECT c.name, c.settings #> '{rates,notice}' AS notice FROM platform.council c WHERE c.code=$1`, [council]);
    const name = r[0]?.name || 'Council';
    const cfg = r[0]?.notice || {};
    const lines = [
      ...(Array.isArray(cfg.correspondence) ? cfg.correspondence : []),
      cfg.phone ? `Telephone: ${cfg.phone}` : '', cfg.email || '', cfg.website || '',
    ].filter(Boolean).map(String);
    return `<div class="payer"><b>${escPrint(name)}</b>`
      + (cfg.abn ? `<br>ABN ${escPrint(String(cfg.abn))}` : '')
      + (lines.length ? `<br>${lines.map((l) => escPrint(l)).join('<br>')}` : '')
      + `</div>`;
  }

  async billHtml(council: string, id: string) {
    const T = printTheme(await this.brand.tokens(council));
    return this.getInvoice(council, id).then((inv: any) => {
      const lines = inv.lines.map((l: any) => `<tr><td>${l.description || ''}</td><td>${l.expenseAccountCode || ''} ${l.expenseAccountName || ''}</td><td class="r">$${Number(l.amount).toFixed(2)}</td><td class="r">$${Number(l.gstAmount).toFixed(2)}</td></tr>`).join('');
      return `<!doctype html><html><head><meta charset="utf-8"><title>Bill ${inv.billNumber}</title><style>
        body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#222;margin:32px;font-size:13px}
        h1{color:${T.brand};font-size:22px;margin:0} .muted{color:#888} table{width:100%;border-collapse:collapse;margin-top:16px}
        th{text-align:left;color:#888;font-size:11px;text-transform:uppercase;border-bottom:2px solid ${T.edge};padding:7px 10px} td{padding:7px 10px;border-bottom:1px solid ${T.edge}}
        .r{text-align:right} tfoot td{font-weight:700} @media print{body{margin:0}}</style></head><body>
        <div style="display:flex;justify-content:space-between"><div><h1>Supplier Bill</h1><div class="muted">${inv.billNumber}${inv.supplierRef ? ' · supplier ref ' + inv.supplierRef : ''}</div></div>
        <div class="r"><div>${inv.creditor}</div><div class="muted">Dated ${String(inv.invoiceDate).slice(0, 10)} · Due ${String(inv.dueDate).slice(0, 10)}</div></div></div>
        ${inv.description ? `<div style="margin-top:10px">${escPrint(inv.description)}</div>` : ''}
        <table><thead><tr><th>Description</th><th>Account</th><th class="r">Amount</th><th class="r">GST</th></tr></thead>
        <tbody>${lines}</tbody>
        <tfoot><tr><td colspan="2"></td><td class="r">Subtotal</td><td class="r">$${Number(inv.subtotal).toFixed(2)}</td></tr>
        <tr><td colspan="2"></td><td class="r">GST</td><td class="r">$${Number(inv.gst).toFixed(2)}</td></tr>
        <tr><td colspan="2"></td><td class="r">Total</td><td class="r">$${Number(inv.total).toFixed(2)}</td></tr></tfoot></table>
        </body></html>`;
    });
  }

  // ---- reconciliation & summary --------------------------------------------
  async reconcile(council: string) {
    const control = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.credit - e.debit),0) AS bal FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id
        JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' WHERE a.code=$1`, [CREDITORS_CONTROL]))[0];
    const creditorSum = (await this.tenant.query<any>(council, `SELECT COALESCE(sum(balance),0) AS bal FROM property.ap_creditor`))[0];
    const invoiceSum = (await this.tenant.query<any>(council, `SELECT COALESCE(sum(balance),0) AS bal FROM property.ap_invoice WHERE status<>'cancelled'`))[0];
    const controlBalance = round2(control.bal), creditorBalances = round2(creditorSum.bal), openBills = round2(invoiceSum.bal);
    return { controlBalance, creditorBalances, openBills, matched: Math.abs(controlBalance - creditorBalances) < 0.01 };
  }

  async summary(council: string) {
    const c = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n, COALESCE(sum(balance),0) AS bal FROM property.ap_creditor WHERE is_active`))[0];
    const due = (await this.tenant.query<any>(council, `SELECT COALESCE(sum(balance),0) AS bal, count(*)::int AS n FROM property.ap_invoice WHERE balance>0.005 AND status<>'cancelled' AND due_date<=current_date`))[0];
    const recon = await this.reconcile(council);
    return { creditors: c.n, totalOwed: round2(c.bal), dueAmount: round2(due.bal), dueBills: due.n, reconciled: recon.matched, controlBalance: recon.controlBalance };
  }
}
