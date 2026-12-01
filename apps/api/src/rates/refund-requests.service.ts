import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RatesService } from './rates.service';
import { ApService } from '../ap/ap.service';

import { round2 } from '../common/money';
/* =============================================================================
 * RATES REFUNDS THROUGH ACCOUNTS PAYABLE (M06 WP01.12; migration 0364)
 *
 * A refund of a credit is a request, then a bank verification, then an
 * electronic approval by somebody else, and only then money. Approval makes
 * the ratepayer an accounts payable creditor (or uses the one already linked
 * to them), raises the bill, and posts the refund to the rates ledger with
 * the bill number, all in one transaction. The bill is paid in the ordinary
 * AP payment run; the request reads as paid once the bill has no balance.
 *
 * SEPARATION. The person who approves is neither the person who raised the
 * request nor the person who verified the bank details, and holds the
 * Financials edit permission as well as rates.refund (the controller checks
 * the second). The person who verifies is not the person who raised it.
 *
 * BANK DETAILS. A ratepayer already set up as a supplier keeps the bank
 * account on their supplier record: a refund to a different account is
 * refused rather than quietly changing where the council pays that supplier,
 * which is exactly what the supplier bank hold exists to stop. The account is
 * shown masked in the list; in full only to someone working the refund.
 * ========================================================================== */
const digits = (s: any) => String(s ?? '').replace(/\D/g, '');
const mask = (acct: string | null) => (acct ? '*'.repeat(Math.max(0, acct.length - 3)) + acct.slice(-3) : null);
const METHODS = ['call_back', 'document', 'in_person'];

@Injectable()
export class RefundRequestsService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService, private readonly ap: ApService) {}

  private readonly select = `
    SELECT r.id, r.request_number AS "requestNumber", r.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber",
           r.customer_id AS "customerId", cu.full_name AS "payeeName", r.amount, r.reason,
           r.bank_bsb AS "bankBsb", r.bank_account AS "bankAccount", r.bank_account_name AS "bankAccountName",
           CASE WHEN r.status='approved' AND inv.id IS NOT NULL AND inv.balance <= 0.005 THEN 'paid' ELSE r.status END AS status,
           r.requested_at AS "requestedAt", rq.display_name AS "requestedBy", r.requested_by AS "requestedById",
           r.verification_method AS "verificationMethod", r.verification_note AS "verificationNote",
           r.verified_at AS "verifiedAt", vf.display_name AS "verifiedBy", r.verified_by AS "verifiedById",
           r.approved_at AS "approvedAt", ap.display_name AS "approvedBy",
           r.declined_at AS "declinedAt", dc.display_name AS "declinedBy", r.decline_reason AS "declineReason",
           r.bill_number AS "billNumber", r.ap_invoice_id AS "apInvoiceId", inv.balance AS "billBalance"
      FROM property.rate_refund_request r
      JOIN property.rate_assessment ra ON ra.id=r.assessment_id
      LEFT JOIN property.customer cu ON cu.id=r.customer_id
      LEFT JOIN property.ap_invoice inv ON inv.id=r.ap_invoice_id
      LEFT JOIN platform.app_user rq ON rq.id=r.requested_by
      LEFT JOIN platform.app_user vf ON vf.id=r.verified_by
      LEFT JOIN platform.app_user ap ON ap.id=r.approved_by
      LEFT JOIN platform.app_user dc ON dc.id=r.declined_by`;

  async list(council: string, status?: string) {
    const rows = await this.tenant.query<any>(council, `${this.select} ORDER BY r.requested_at DESC LIMIT 500`);
    return rows.filter((x) => !status || x.status === status).map((x) => ({ ...x, bankAccount: mask(x.bankAccount) }));
  }

  async get(council: string, id: string) {
    const [row] = await this.tenant.query<any>(council, `${this.select} WHERE r.id=$1`, [id]);
    if (!row) throw new NotFoundException('There is no such refund request.');
    return row;
  }

  /** Raise a request. The amount is no more than the credit left after any
   *  other request still open on the same assessment. */
  async request(council: string, user: string | null, dto: any) {
    const amount = round2(dto.amount);
    if (!dto.assessmentId) throw new BadRequestException('Choose the assessment in credit.');
    if (!(amount > 0)) throw new BadRequestException('Enter a refund amount greater than zero.');
    const bsb = digits(dto.bankBsb), acct = digits(dto.bankAccount), name = String(dto.bankAccountName || '').trim();
    if (bsb.length !== 6) throw new BadRequestException('A BSB is six digits.');
    if (acct.length < 5 || acct.length > 10) throw new BadRequestException('An account number is five to ten digits.');
    if (!name) throw new BadRequestException('Enter the name on the bank account.');
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT id, balance, ratepayer_customer_id FROM property.rate_assessment WHERE id=$1 FOR UPDATE`, [dto.assessmentId])).rows[0];
      if (!a) throw new NotFoundException('There is no such assessment.');
      if (!a.ratepayer_customer_id) throw new BadRequestException('The assessment has no ratepayer to refund.');
      const open = Number((await c.query(`SELECT COALESCE(sum(amount),0) AS v FROM property.rate_refund_request WHERE assessment_id=$1 AND status IN ('requested','verified')`, [a.id])).rows[0].v);
      const available = round2(-Number(a.balance) - open);
      if (amount > available + 0.001) throw new BadRequestException(`The refund is more than the credit available to refund, ${Math.max(0, available).toFixed(2)}.`);
      const no = (await c.query(`SELECT meta.next_sequence_value('RATE_REFUND_NUMBER') AS n`)).rows[0].n;
      const id = (await c.query(
        `INSERT INTO property.rate_refund_request (request_number, assessment_id, customer_id, amount, reason, bank_bsb, bank_account, bank_account_name, requested_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [no, a.id, a.ratepayer_customer_id, amount, dto.reason || null, bsb, acct, name, user])).rows[0].id;
      return { id, requestNumber: no, amount };
    });
  }

  /** Record that the bank details were confirmed as the ratepayer's, and how. */
  async verify(council: string, user: string | null, id: string, dto: any) {
    if (!METHODS.includes(dto.method)) throw new BadRequestException('Say how the bank details were confirmed: a call back, a document sighted, or in person.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT * FROM property.rate_refund_request WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new NotFoundException('There is no such refund request.');
      if (r.status !== 'requested') throw new BadRequestException('Only a request waiting for verification can be verified.');
      if (user && r.requested_by === user) throw new ForbiddenException('The bank details are verified by somebody other than the person who raised the request.');
      await c.query(`UPDATE property.rate_refund_request SET status='verified', verification_method=$2, verification_note=$3, verified_by=$4, verified_at=now() WHERE id=$1`,
        [id, dto.method, dto.note || null, user]);
      return { id, status: 'verified' };
    });
  }

  /** Approve: the creditor, the AP bill and the rates ledger posting, together. */
  async approve(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT * FROM property.rate_refund_request WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new NotFoundException('There is no such refund request.');
      if (r.status !== 'verified') throw new BadRequestException('A refund is approved once its bank details have been verified.');
      if (user && (r.requested_by === user || r.verified_by === user)) throw new ForbiddenException('A refund is approved by somebody other than the people who raised it and verified it.');
      const a = (await c.query(`SELECT id, assessment_number, balance FROM property.rate_assessment WHERE id=$1 FOR UPDATE`, [r.assessment_id])).rows[0];
      const amount = round2(r.amount);
      if (amount > -Number(a.balance) + 0.001) throw new BadRequestException(`The assessment no longer has ${amount.toFixed(2)} in credit; its balance is ${Number(a.balance).toFixed(2)}.`);
      const cust = r.customer_id ? (await c.query(`SELECT id, full_name, email, phone FROM property.customer WHERE id=$1`, [r.customer_id])).rows[0] : null;
      if (!cust) throw new BadRequestException('The ratepayer this refund was raised for is no longer on record.');

      /* The creditor: the one already linked to this ratepayer, or a new one. */
      let creditor = (await c.query(`SELECT id, bank_bsb, bank_account, bank_account_name FROM property.ap_creditor WHERE customer_id=$1 ORDER BY creditor_number LIMIT 1`, [cust.id])).rows[0];
      if (creditor) {
        if (digits(creditor.bank_bsb) !== r.bank_bsb || digits(creditor.bank_account) !== r.bank_account) {
          throw new BadRequestException('This ratepayer is already a supplier with a different bank account. Refund to the account on the supplier record, or change it there, where a change of bank details is approved in its own right.');
        }
      } else {
        const no = (await c.query(`SELECT meta.next_sequence_value('AP_CREDITOR_NUMBER') AS n`)).rows[0].n;
        creditor = (await c.query(
          `INSERT INTO property.ap_creditor (creditor_number, name, email, phone, terms_days, payment_method, bank_bsb, bank_account, bank_account_name, customer_id, notes)
           VALUES ($1,$2,$3,$4,7,'eft',$5,$6,$7,$8,'Set up for a rates refund') RETURNING id`,
          [no, cust.full_name, cust.email || null, cust.phone || null, r.bank_bsb, r.bank_account, r.bank_account_name, cust.id])).rows[0];
      }

      /* The bill debits what the council's refund posting rule debits. */
      const debitCode = (await c.query(
        `SELECT a.code FROM property.gl_posting_rule r JOIN property.gl_account a ON a.id=r.debit_account_id WHERE r.event_code='refund' AND r.is_active`)).rows[0]?.code || '1200';
      const bill = await this.ap.createInvoiceTx(c, user, {
        creditorId: creditor.id, supplierRef: r.request_number,
        description: `Rates refund ${r.request_number}, assessment ${a.assessment_number}`,
        lines: [{ description: `Refund of rates credit, assessment ${a.assessment_number}`, amount, taxable: false, expenseAccountCode: debitCode }],
      });
      const fy = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const txn = (await c.query(
        `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, method, reason, reference, effective_date, created_by)
         VALUES ($1,$2,'refund',$3,'ap',$4,$5,current_date,$6) RETURNING id`,
        [a.id, fy?.id || null, amount, `Refund ${r.request_number} through AP bill ${bill.billNumber}`, bill.billNumber, user])).rows[0];
      await this.rates.recalcBalance(c, a.id);
      await c.query(
        `UPDATE property.rate_refund_request SET status='approved', approved_by=$2, approved_at=now(), creditor_id=$3, ap_invoice_id=$4, bill_number=$5, transaction_id=$6 WHERE id=$1`,
        [id, user, creditor.id, bill.id, bill.billNumber, txn.id]);
      return { id, status: 'approved', billNumber: bill.billNumber, creditorId: creditor.id };
    });
  }

  async decline(council: string, user: string | null, id: string, dto: any) {
    const why = String(dto.reason || '').trim();
    if (!why) throw new BadRequestException('Say why the refund is declined.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT status FROM property.rate_refund_request WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new NotFoundException('There is no such refund request.');
      if (!['requested', 'verified'].includes(r.status)) throw new BadRequestException('Only a refund not yet approved can be declined.');
      await c.query(`UPDATE property.rate_refund_request SET status='declined', declined_by=$2, declined_at=now(), decline_reason=$3 WHERE id=$1`, [id, user, why]);
      return { id, status: 'declined' };
    });
  }
}
