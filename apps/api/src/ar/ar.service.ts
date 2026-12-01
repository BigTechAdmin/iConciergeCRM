import { resolveAccountString } from '../finance/account-string';
import { resolveTracking, saveTracking, trackingOf, trackingKey, TrackingMap } from '../finance/tracking';
import { Injectable, BadRequestException, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PoolClient } from 'pg';
import { ApprovalsService } from '../org/approvals.service';
import { ApprovalAuthorityService } from '../org/approval-authority.service';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { EmailService } from '../email/email.service';
import { BrandService } from '../brand/brand.service';
import { MessageTemplateService } from '../messaging/message-template.service';
import { NotificationsService } from '../notifications/notifications.service';
import { printTheme, escPrint } from '../common/print-theme';
import { CollectionsService } from './collections.service';
import { RegisterCount } from '../common/register-cap';
import { printedAttachment, printedNoticeAttachment } from '../common/pdf-attachment';

import { round2 } from '../common/money';
/* The row ceiling the sundry invoice register applies, named once so the list
   read and the count endpoint beside it cannot drift apart. */
const INVOICES_CAP = 500;

/* How many dunning runs the collections panel's activity list shows. Named here
   rather than left inline so the reasoning above `listDunningRuns` has something
   to point at; the screen deliberately does NOT hold a copy of this number. */
const DUNNING_RUNS_CAP = 100;

const GST_RATE = 0.10;
// control / clearing accounts
const DEBTORS_CONTROL = '1210';   // Sundry Debtors Control
const BANK = '1100';              // Cash at Bank
const GST_COLLECTED = '2200';     // GST Collected
const DEFAULT_REVENUE = '4400';   // User Charges & Fees
const INTEREST_INCOME = '4600';   // Interest & Investment Income
const WRITEOFF_EXPENSE = '5600';  // Other Operating Expenses (bad debts)

/** One overdue debtor a dunning run is about to act on. */
type DunningTarget = {
  id: string;
  debtorNumber: string;
  /** The debtor's own name, so the covering note can address them. */
  name: string;
  /** The customer this debtor is, where the council has linked the two. Null for
   *  a business, a trust or an estate with no resident record, which is the only
   *  case that still emails directly - see `runDunning`. */
  customerId: string | null;
  stage: string;
  /** The council's own step row. Null where no step applies, which is the
   *  honest answer for a debt below the floor. */
  stageId: string | null;
  stageLabel: string;
  stageIsReferral: boolean;
  stageAppliesFee: boolean;
  /** Whether this debtor is to be written to at all, and why not. Decided once,
   *  in CollectionsService, so the preview and the run cannot differ. */
  willChase: boolean;
  skipReason: string | null;
  delivery: string;
  overdue: number;
  oldestDays: number;
  email: string | null;
};

/**
 * Accounts Receivable (debtors). Billing for anyone who owes the council money
 * other than rates. Every invoice, receipt and credit note posts a balanced
 * journal to the general ledger, so the Sundry Debtors Control account always
 * reconciles to the sum of debtor balances.
 */
@Injectable()
export class ArService implements OnModuleInit {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService, private readonly email: EmailService,
              private readonly brand: BrandService, private readonly templates: MessageTemplateService,
              private readonly notifications: NotificationsService,
    /* COLLECTIONS DECIDES WHO IS CHASED AND AT WHICH STEP; this service is what
       SENDS. The split is deliberate and it is the one that keeps the preview
       honest: the screen an officer reads before pressing the button and the run
       that follows ask the same object the same question. */
    private readonly collections: CollectionsService,
    private readonly approvals: ApprovalsService,
    private readonly authority: ApprovalAuthorityService) {}

  /* Write-offs held for approval (WP04.20, migration 0329): applied, when
     approved, by the same code a direct write-off runs, against the invoice
     as it stands at that moment. */
  onModuleInit() {
    this.approvals.registerApplier('write_off', async (c, h, user) => {
      await this.postWriteOff(c, user, { invoiceId: h.after?.invoiceId, amount: h.after?.amount, date: h.after?.date || null });
    });
  }

  /**
   * THE COVERING NOTE, IN THE COUNCIL'S OWN WORDS.
   *
   * These three emails carry a rendered DOCUMENT - a statement, an invoice, an
   * overdue-account demand - and the document is produced here and attached.
   * What a council wants to write is the note above it, and until now that was
   * one hardcoded subject line and whatever the officer typed in the box.
   *
   * So the template governs the subject and the covering note, and the document
   * is appended below it. That is the same split `kb.article_sent` uses, and it
   * is the right one: a council should be able to say how it asks for money
   * without being able to alter the invoice.
   *
   * No template written means exactly what happened before, which is why every
   * caller falls back rather than failing.
   */
  private async cover(council: string, eventKey: string, values: Record<string, any>,
                      fallbackSubject: string, documentHtml: string, note?: string) {
    const intro = note
      ? `<p style="white-space:pre-wrap">${String(note).replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[m])}</p><hr>`
      : '';
    const t = await this.templates
      .render(council, eventKey, { ...values, message: note || '' }, { appendHtml: documentHtml })
      .catch(() => null);
    return {
      subject: t ? t.subject : fallbackSubject,
      html: t ? t.html : intro + documentHtml,
    };
  }

  // ---- reference ------------------------------------------------------------
  listCategories(council: string) {
    return this.tenant.query(council,
      `SELECT dc.id, dc.code, dc.name, a.code AS "revenueAccountCode", a.name AS "revenueAccountName", dc.is_active AS "isActive"
         FROM property.ar_debtor_category dc LEFT JOIN property.gl_account a ON a.id=dc.revenue_account_id
        WHERE dc.is_active ORDER BY dc.sort_order, dc.name`);
  }

  // ---- debtors --------------------------------------------------------------
  async listDebtors(council: string, q?: string) {
    const params: any[] = []; let where = 'd.is_active';
    if (q) { params.push(`%${q}%`); where += ` AND (d.name ILIKE $1 OR d.debtor_number ILIKE $1 OR d.email ILIKE $1)`; }
    return this.tenant.query(council,
      `SELECT d.id, d.debtor_number AS "debtorNumber", d.name, d.email, d.phone, d.balance, c.name AS "category", d.terms_days AS "termsDays"
         FROM property.ar_debtor d LEFT JOIN property.ar_debtor_category c ON c.id=d.category_id
        WHERE ${where} ORDER BY d.name`, params);
  }

  async getDebtor(council: string, id: string) {
    const d = (await this.tenant.query<any>(council,
      `SELECT d.id, d.debtor_number AS "debtorNumber", d.customer_id AS "customerId", d.name, d.email, d.phone, d.abn,
              d.category_id AS "categoryId", c.name AS "category", d.terms_days AS "termsDays", d.interest_applies AS "interestApplies",
              d.postal_line1 AS "postalLine1", d.postal_line2 AS "postalLine2", d.postal_suburb AS "postalSuburb", d.postal_state AS "postalState", d.postal_postcode AS "postalPostcode",
              d.balance, d.notes
         FROM property.ar_debtor d LEFT JOIN property.ar_debtor_category c ON c.id=d.category_id WHERE d.id=$1`, [id]))[0];
    if (!d) throw new NotFoundException('Debtor not found');
    d.invoices = await this.tenant.query(council,
      /* Build 59 (Changes v19): the reference of what each invoice is for (a venue
         booking's number, say) and a short description of it (the booking's subject),
         so the counter can tell one invoice from another. */
      `SELECT i.id, i.invoice_number AS "invoiceNumber", i.invoice_date AS "invoiceDate", i.due_date AS "dueDate", i.description, i.total, i.balance, i.status,
              COALESCE(i.reference, vb.booking_number) AS reference,
              left(COALESCE(NULLIF(vb.event_name, ''), NULLIF(vb.purpose, ''), NULLIF(i.description, ''),
                   (SELECT l.description FROM property.ar_invoice_line l WHERE l.invoice_id=i.id ORDER BY l.sort_order LIMIT 1)), 120) AS "whatFor"
         FROM property.ar_invoice i
         LEFT JOIN LATERAL (SELECT b.booking_number, b.event_name, b.purpose FROM property.venue_booking b WHERE b.fee_invoice_id=i.id OR b.extra_invoice_id=i.id LIMIT 1) vb ON true
        WHERE i.debtor_id=$1 ORDER BY i.invoice_date DESC, i.invoice_number DESC`, [id]);
    d.transactions = await this.tenant.query(council,
      `SELECT id, txn_type AS "txnType", txn_date AS "txnDate", amount, unallocated, reference, narration, method
         FROM property.ar_transaction WHERE debtor_id=$1 ORDER BY txn_date DESC, created_at DESC LIMIT 100`, [id]);
    d.aging = await this.debtorAging(council, id);
    return d;
  }

  async saveDebtor(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto.name) throw new BadRequestException('A debtor needs a name');
      const cat = dto.categoryId || (dto.categoryCode ? (await c.query(`SELECT id FROM property.ar_debtor_category WHERE code=$1`, [dto.categoryCode])).rows[0]?.id : null);
      if (dto.id) {
        await c.query(
          `UPDATE property.ar_debtor SET name=$2, email=$3, phone=$4, abn=$5, category_id=$6, terms_days=$7, interest_applies=$8,
             postal_line1=$9, postal_line2=$10, postal_suburb=$11, postal_state=$12, postal_postcode=$13, notes=$14, customer_id=$15 WHERE id=$1`,
          [dto.id, dto.name, dto.email || null, dto.phone || null, dto.abn || null, cat, dto.termsDays ?? 30, dto.interestApplies !== false,
           dto.postalLine1 || null, dto.postalLine2 || null, dto.postalSuburb || null, dto.postalState || null, dto.postalPostcode || null, dto.notes || null, dto.customerId || null]);
        return { id: dto.id };
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('AR_DEBTOR_NUMBER') AS n`)).rows[0].n;
      const r = await c.query(
        `INSERT INTO property.ar_debtor (debtor_number, customer_id, name, email, phone, abn, category_id, terms_days, interest_applies, postal_line1, postal_line2, postal_suburb, postal_state, postal_postcode, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [num, dto.customerId || null, dto.name, dto.email || null, dto.phone || null, dto.abn || null, cat, dto.termsDays ?? 30, dto.interestApplies !== false,
         dto.postalLine1 || null, dto.postalLine2 || null, dto.postalSuburb || null, dto.postalState || null, dto.postalPostcode || null, dto.notes || null]);
      return { id: r.rows[0].id, debtorNumber: num };
    });
  }

  private async debtorAging(council: string, debtorId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT balance, (current_date - due_date) AS days_over FROM property.ar_invoice WHERE debtor_id=$1 AND balance>0.005`, [debtorId]);
    const b = { current: 0, d30: 0, d60: 0, d90: 0, d90plus: 0, total: 0 };
    for (const r of rows) {
      const bal = Number(r.balance), over = Number(r.days_over);
      if (over <= 0) b.current += bal; else if (over <= 30) b.d30 += bal; else if (over <= 60) b.d60 += bal; else if (over <= 90) b.d90 += bal; else b.d90plus += bal;
      b.total += bal;
    }
    for (const k of Object.keys(b) as (keyof typeof b)[]) b[k] = round2(b[k]);
    return b;
  }

  // ---- invoices -------------------------------------------------------------
  /* One predicate for the register and the count beside it. */
  private invoicesWhere(opts: { debtorId?: string; status?: string }) {
    const params: any[] = []; const where: string[] = [];
    if (opts.debtorId) { params.push(opts.debtorId); where.push(`i.debtor_id=$${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`i.status=$${params.length}`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  listInvoices(council: string, opts: { debtorId?: string; status?: string } = {}) {
    const { wsql, params } = this.invoicesWhere(opts);
    return this.tenant.query(council,
      `SELECT i.id, i.invoice_number AS "invoiceNumber", i.invoice_date AS "invoiceDate", i.due_date AS "dueDate", d.name AS "debtor",
              i.description, i.total, i.balance, i.status
         FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id=i.debtor_id
        ${wsql} ORDER BY i.invoice_date DESC, i.invoice_number DESC LIMIT ${INVOICES_CAP}`, params);
  }

  /**
   * How many sundry invoices the filters really match, and what is still owed
   * across all of them, against the 500 the register shows.
   *
   * The exact mirror of the bills register in AP, and the failure is the mirror
   * too, except that in AR it is the council's own money. Sundry debtors is
   * where a council bills everything that is not rates: hall hire, private
   * works, animal impounding, food inspections, lease recoveries. A mid-sized
   * council raises several thousand of them a year, so a register ordered by
   * invoice date was showing a few months and calling itself the invoice
   * register. A clerk taking a phone call about an invoice number typed it into
   * the column filter, was told no such invoice existed, and the caller was
   * left holding an invoice the council had no record of - which is how a debt
   * gets written off by accident and how a genuine dispute gets dismissed.
   *
   * The outstanding balance is summed in the database over the WHOLE filtered
   * set. The figure somebody reads off this screen to answer "how much are we
   * owed?" cannot be the balance of whatever five hundred invoices happen to be
   * the most recent. Understating debtors is the direction that does the damage:
   * it is the direction where nobody goes looking for the missing money.
   */
  async invoicesCount(council: string, opts: { debtorId?: string; status?: string } = {}): Promise<RegisterCount & { totalOutstanding: number }> {
    const { wsql, params } = this.invoicesWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(i.balance),0) AS balance
         FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id=i.debtor_id
        ${wsql}`, params);
    return {
      total: Number(r?.n || 0), cap: INVOICES_CAP,
      totalOutstanding: round2(Number(r?.balance || 0)),
    };
  }

  async getInvoice(council: string, id: string) {
    const inv = (await this.tenant.query<any>(council,
      `SELECT i.id, i.invoice_number AS "invoiceNumber", i.invoice_date AS "invoiceDate", i.due_date AS "dueDate", i.description,
              i.subtotal, i.gst, i.total, i.balance, i.status, d.id AS "debtorId", d.name AS "debtor", d.debtor_number AS "debtorNumber"
         FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id=i.debtor_id WHERE i.id=$1`, [id]))[0];
    if (!inv) throw new NotFoundException('Invoice not found');
    inv.lines = await this.tenant.query(council,
      `SELECT l.id, l.description, l.quantity, l.unit_price AS "unitPrice", l.amount, l.taxable, l.gst_amount AS "gstAmount", a.code AS "revenueAccountCode",
              CASE WHEN l.cost_centre_id IS NOT NULL THEN property.gl_account_string(l.cost_centre_id, l.revenue_account_id, l.project_id, l.sub_project_id) END AS "accountString"
         FROM property.ar_invoice_line l LEFT JOIN property.gl_account a ON a.id=l.revenue_account_id WHERE l.invoice_id=$1 ORDER BY l.sort_order`, [id]);
    { const tg = await this.tenant.withUser(council, null, (c) => trackingOf(c, 'AR', inv.lines.map((l: any) => l.id))); for (const l of inv.lines) l.tracking = tg.get(l.id) || {}; }
    inv.allocations = await this.tenant.query(council,
      `SELECT t.txn_type AS "txnType", t.txn_date AS "txnDate", t.reference, al.amount
         FROM property.ar_allocation al JOIN property.ar_transaction t ON t.id=al.transaction_id WHERE al.invoice_id=$1 ORDER BY t.txn_date`, [id]);
    return inv;
  }

  async createInvoice(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => this.createInvoiceTx(c, user, dto));
  }

  /** Raise an invoice on an existing transaction, so a caller (a grant claim to
   *  its funder, say) can record what the invoice is for in the same commit. */
  async createInvoiceTx(c: any, user: string | null, dto: any) {
    /* A template (WP07.11) supplies the group, the description and the lines;
       anything the officer typed takes precedence. Fee lines on a template are
       priced from this year's schedule below, as any fee line is. */
    if (dto.templateId) {
      const t = (await c.query(`SELECT group_id, description, lines FROM property.ar_invoice_template WHERE id=$1 AND is_active`, [dto.templateId])).rows[0];
      if (!t) throw new BadRequestException('That invoice template is not in use.');
      dto = { ...dto, groupId: dto.groupId || t.group_id, description: dto.description || t.description, lines: (dto.lines && dto.lines.length) ? dto.lines : (t.lines || []) };
    }
    if (dto.groupId && dto.termsDays == null && !dto.dueDate) {
      const g = (await c.query(`SELECT terms_days FROM property.ar_invoice_group WHERE id=$1`, [dto.groupId])).rows[0];
      if (!g) throw new BadRequestException('That invoice group does not exist.');
      if (g.terms_days != null) { const d = new Date(String(dto.invoiceDate || new Date().toISOString().slice(0, 10)) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + Number(g.terms_days)); dto = { ...dto, dueDate: d.toISOString().slice(0, 10) }; }
    }
    let lines = (dto.lines || []).filter((l: any) => l.description || Number(l.unitPrice) || l.feeId);
    if (!dto.debtorId) throw new BadRequestException('Choose a debtor');
    if (!lines.length) throw new BadRequestException('Add at least one line');
    /* A line picked from the fees and charges schedule (WP07.11) takes the fee's
       name, this year's amount (net of GST), its GST treatment and its account. */
    lines = await Promise.all(lines.map(async (l: any) => {
      if (!l.feeId) return l;
      const f = (await c.query(
        `SELECT f.name, f.gst_treatment, f.gl_account_code, f.fee_kind, sch.amount
           FROM property.fee f LEFT JOIN property.fee_schedule sch ON sch.fee_id=f.id AND sch.financial_year_id=(SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
          WHERE f.id=$1`, [l.feeId])).rows[0];
      if (!f) throw new BadRequestException('That fee is not on the schedule.');
      if (f.amount == null && l.unitPrice == null) throw new BadRequestException(`${f.name} has no amount for this year.`);
      const gross = l.unitPrice != null && l.unitPrice !== '' ? null : Number(f.amount);
      const taxable = f.gst_treatment === 'taxable';
      const net = gross == null ? Number(l.unitPrice) : (taxable ? round2(gross / (1 + GST_RATE)) : gross);
      return { ...l, description: l.description || f.name, unitPrice: net, taxable: l.taxable ?? taxable, revenueAccountCode: l.revenueAccountCode || f.gl_account_code || undefined };
    }));
    /* The invoicing threshold (WP07.01): below it an item is receipted, not
       invoiced, unless the officer gives a reason, which the invoice keeps. */
    const st = (await c.query(`SELECT invoice_min_amount, invoice_min_quantity FROM property.ar_settings WHERE id=1`)).rows[0];
    if (st && (st.invoice_min_amount != null || st.invoice_min_quantity != null)) {
      const est = round2(lines.reduce((t: number, l: any) => t + Number(l.quantity || 1) * Number(l.unitPrice || 0) * (l.taxable !== false ? 1 + GST_RATE : 1), 0));
      const qty = lines.reduce((t: number, l: any) => t + Number(l.quantity || 1), 0);
      const below = (st.invoice_min_amount != null && est < Number(st.invoice_min_amount)) || (st.invoice_min_quantity != null && qty < Number(st.invoice_min_quantity));
      if (below && !String(dto.thresholdOverrideReason || '').trim()) {
        throw new BadRequestException(`This is below the council's invoicing threshold${st.invoice_min_amount != null ? ` of $${Number(st.invoice_min_amount).toFixed(2)}` : ''}${st.invoice_min_quantity != null ? ` or ${Number(st.invoice_min_quantity)} items` : ''}, so it is receipted at the counter. To invoice it anyway, give the reason.`);
      }
    }
    {
      const debtor = (await c.query(`SELECT id, terms_days, category_id FROM property.ar_debtor WHERE id=$1`, [dto.debtorId])).rows[0];
      if (!debtor) throw new NotFoundException('Debtor not found');
      const catRow = debtor.category_id ? (await c.query(`SELECT a.code AS rev, cc.code AS cc FROM property.ar_debtor_category dc LEFT JOIN property.gl_account a ON a.id=dc.revenue_account_id LEFT JOIN property.gl_cost_centre cc ON cc.id=dc.cost_centre_id WHERE dc.id=$1`, [debtor.category_id])).rows[0] : null;
      const catRev = catRow?.rev || null; const catCC = catRow?.cc || null;
      const invDate = dto.invoiceDate || new Date().toISOString().slice(0, 10);
      const dueDate = dto.dueDate || (await c.query(`SELECT ($1::date + ($2 || ' days')::interval)::date AS d`, [invDate, String(debtor.terms_days || 30)])).rows[0].d;
      // compute lines
      /* Build 52: a line may be coded with the four-part account number (its
         project and sub project optional), and carry tracking tags. */
      const fourPart = new Map<number, any>(); const tracked = new Map<number, TrackingMap>();
      for (let i = 0; i < lines.length; i++) {
        const l: any = lines[i];
        if (l.accountString) { try { fourPart.set(i, await resolveAccountString(c, l.accountString)); } catch (e: any) { throw new BadRequestException(`"${l.description || 'A line'}": ${e.message}`); } }
        if (l.tracking) tracked.set(i, await resolveTracking(c, l.tracking, `"${l.description || 'A line'}"`));
      }
      const revenue = new Map<string, number>();   // account code and job → net revenue
      const revenueCoding = new Map<string, { cc: string | null; projectId: string | null; subProjectId: string | null; tracking: TrackingMap | null }>();
      let subtotal = 0, gst = 0;
      const prepared = lines.map((l: any, li: number) => {
        const fp = fourPart.get(li);
        const qty = Number(l.quantity || 1), price = round2(l.unitPrice);
        const amount = round2(qty * price);
        const taxable = l.taxable !== false;
        const gstAmount = taxable ? round2(amount * GST_RATE) : 0;
        const acct = fp?.parts?.account || l.revenueAccountCode || catRev || DEFAULT_REVENUE;
        const jobId: string | null = l.jobId || null;
        const cc: string | null = fp?.parts?.costCentre || catCC || null;
        const projectId: string | null = fp?.projectId || null, subProjectId: string | null = fp?.subProjectId || null;
        subtotal = round2(subtotal + amount); gst = round2(gst + gstAmount);
        const key = `${acct}|${jobId || ''}|${cc || ''}|${projectId || ''}|${subProjectId || ''}|${trackingKey(l.tracking)}`;
        revenue.set(key, round2((revenue.get(key) || 0) + amount));
        revenueCoding.set(key, { cc, projectId, subProjectId, tracking: tracked.get(li) || null });
        return { description: l.description || '', quantity: qty, unitPrice: price, amount, taxable, gstAmount, acct, jobId, feeId: l.feeId || null, cc, projectId, subProjectId, tracking: tracked.get(li) || null };
      });
      const total = round2(subtotal + gst);
      if (total <= 0) throw new BadRequestException('The invoice total must be greater than zero');
      const num = (await c.query(`SELECT meta.next_sequence_value('AR_INVOICE_NUMBER') AS n`)).rows[0].n;
      const invId = (await c.query(
        `INSERT INTO property.ar_invoice (invoice_number, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status, threshold_override_reason, group_id, template_id, reference)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,'issued',$9,$10,$11,$12) RETURNING id`,
        [num, dto.debtorId, invDate, dueDate, dto.description || null, subtotal, gst, total, String(dto.thresholdOverrideReason || '').trim() || null, dto.groupId || null, dto.templateId || null,
         /* Build 59: the source's own reference (a booking number, say), shown when receipting. */
         String(dto.reference || '').trim().slice(0, 60) || null])).rows[0].id;
      let seq = 1;
      for (const p of prepared) {
        const acctId = (await c.query(`SELECT id FROM property.gl_account WHERE code=$1`, [p.acct])).rows[0]?.id;
        const ccId = p.cc ? (await c.query(`SELECT id FROM property.gl_cost_centre WHERE code=$1 OR legacy_code=$1 LIMIT 1`, [p.cc])).rows[0]?.id || null : null;
        const arLineId = (await c.query(`INSERT INTO property.ar_invoice_line (invoice_id, description, quantity, unit_price, amount, taxable, gst_amount, revenue_account_id, sort_order, job_id, fee_id, cost_centre_id, project_id, sub_project_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
          [invId, p.description, p.quantity, p.unitPrice, p.amount, p.taxable, p.gstAmount, acctId, seq++, p.jobId, p.feeId, ccId, p.projectId, p.subProjectId])).rows[0].id;
        if (p.tracking?.size) await saveTracking(c, 'AR', arLineId, p.tracking);
      }
      // GL: Dr debtors control (total); Cr revenue (per account); Cr GST
      const glLines: any[] = [{ accountCode: DEBTORS_CONTROL, debit: total, credit: 0, narration: `Invoice ${num}` }];
      for (const [key, amt] of revenue.entries()) { const [acct, jobId] = key.split('|'); const k = revenueCoding.get(key)!;
        glLines.push({ accountCode: acct, debit: 0, credit: amt, narration: `Invoice ${num}`, costCentreCode: k.cc, jobId: jobId || null, projectId: k.projectId, subProjectId: k.subProjectId, ...(k.tracking?.size ? { _tracking: k.tracking } : {}) }); }
      if (gst > 0) glLines.push({ accountCode: GST_COLLECTED, debit: 0, credit: gst, narration: `GST on ${num}` });
      const jr = await this.finance.postSubledgerJournal(c, user, { date: invDate, narration: `AR invoice ${num}`, source: 'ar', lines: glLines });
      await c.query(`UPDATE property.ar_invoice SET gl_journal_id=$2 WHERE id=$1`, [invId, jr.id]);
      // debtor ledger + balance
      await c.query(`INSERT INTO property.ar_transaction (debtor_id, invoice_id, txn_type, txn_date, amount, reference, narration, gl_journal_id) VALUES ($1,$2,'invoice',$3,$4,$5,$6,$7)`,
        [dto.debtorId, invId, invDate, total, num, dto.description || null, jr.id]);
      await c.query(`UPDATE property.ar_debtor SET balance = balance + $2 WHERE id=$1`, [dto.debtorId, total]);
      return { id: invId, invoiceNumber: num, total, subtotal, gst };
    }
  }

  async cancelInvoice(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const inv = (await c.query(`SELECT * FROM property.ar_invoice WHERE id=$1`, [id])).rows[0];
      if (!inv) throw new NotFoundException('Invoice not found');
      if (Number(inv.balance) !== Number(inv.total)) throw new BadRequestException('Only an unpaid invoice can be cancelled — raise a credit note instead.');
      if (inv.status === 'cancelled') throw new BadRequestException('Already cancelled');
      // reverse the GL journal
      /* On THIS connection, inside this transaction, and not swallowed. The
         reversal and the cancellation are one event: a cancelled invoice whose
         journal is still posted overstates the control account permanently, and
         a reversed journal on a live invoice does the same in reverse. If the
         reversal cannot be made - a closed period is the realistic one - the
         cancellation fails with the reason, which is what the officer needs in
         order to reopen the period and try again. */
      if (inv.gl_journal_id) await this.finance.reverseJournalOn(c, user, inv.gl_journal_id);
      await c.query(`UPDATE property.ar_invoice SET status='cancelled', balance=0 WHERE id=$1`, [id]);
      await c.query(`INSERT INTO property.ar_transaction (debtor_id, invoice_id, txn_type, amount, reference, narration) VALUES ($1,$2,'adjustment',$3,$4,'Invoice cancelled')`,
        [inv.debtor_id, id, -Number(inv.total), inv.invoice_number]);
      await c.query(`UPDATE property.ar_debtor SET balance = balance - $2 WHERE id=$1`, [inv.debtor_id, Number(inv.total)]);
      return { ok: true };
    });
  }

  // ---- receipts (with open-item allocation) --------------------------------
  /**
   * Lock, in a stable order, every invoice an allocation could write down: the
   * debtor's open items plus any invoice named explicitly. Runs on the caller's
   * open transaction, so the locks are held until that transaction commits.
   *
   * Two separate problems make this necessary.
   *
   * Correctness. Every allocation site reads `ar_invoice.balance`, subtracts an
   * allocation in JavaScript and writes the result back, while the debtor-level
   * rollup is atomic (`balance = balance - $2`). Unlocked, two staff receipting
   * the same debtor at once both read balance 100, both allocate 100 and both
   * write 0: the invoice absorbs 200 of allocation, the debtor balance and the
   * Debtors Control journal correctly fall by 200, and the open-item sub-ledger
   * no longer ties to the control account. Under the lock the second receipt
   * re-reads 0, allocates nothing, and lands in `unallocated` where it belongs.
   *
   * Lock ordering. meta.next_sequence_value() takes a row lock on
   * meta.sequence_generator that is held until COMMIT, and every money path in
   * the ledger takes at least one. The rule for ar_invoice is therefore: a
   * transaction acquires EVERY invoice lock it will need, in id order, BEFORE it
   * takes its first sequence number. That gives the invariant that a transaction
   * waiting on an invoice holds nothing but invoice locks, while a transaction
   * holding a sequence already holds all of its invoices — so the two can never
   * wait on each other. `ORDER BY id FOR UPDATE` also fixes the order in which
   * the invoices themselves are taken, so two receipts for the same debtor queue
   * up rather than grabbing the same pair in opposite orders.
   */
  async lockOpenInvoices(c: any, debtorId: string | null, invoiceIds: Array<string | null | undefined> = []) {
    const ids = invoiceIds.filter((i): i is string => !!i);
    await c.query(
      `SELECT id FROM property.ar_invoice
        WHERE (debtor_id=$1::uuid AND status<>'cancelled' AND balance>0.005) OR id = ANY($2::uuid[])
        ORDER BY id FOR UPDATE`, [debtorId || null, ids]);
  }

  async createReceipt(council: string, user: string | null, dto: any) {
    const amount = round2(dto.amount);
    if (!dto.debtorId || amount <= 0) throw new BadRequestException('Choose a debtor and enter a positive amount');
    return this.tenant.withUser(council, user, async (c) => {
      const debtor = (await c.query(`SELECT id FROM property.ar_debtor WHERE id=$1`, [dto.debtorId])).rows[0];
      if (!debtor) throw new NotFoundException('Debtor not found');
      // Before the receipt number, the GL journal or anything else that takes a
      // sequence lock — see lockOpenInvoices for why the order matters.
      await this.lockOpenInvoices(c, dto.debtorId, Array.isArray(dto.allocations) ? dto.allocations.map((a: any) => a.invoiceId) : []);
      const date = dto.date || new Date().toISOString().slice(0, 10);
      const num = (await c.query(`SELECT meta.next_sequence_value('AR_RECEIPT_NUMBER') AS n`)).rows[0].n;
      // GL: Dr bank, Cr debtors control
      const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `AR receipt ${num}`, source: 'ar', lines: [
        { accountCode: BANK, debit: amount, credit: 0, narration: `Receipt ${num}` },
        { accountCode: DEBTORS_CONTROL, debit: 0, credit: amount, narration: `Receipt ${num}` },
      ] });
      const txnId = (await c.query(
        `INSERT INTO property.ar_transaction (debtor_id, txn_type, txn_date, amount, unallocated, reference, method, gl_journal_id) VALUES ($1,'receipt',$2,$3,$3,$4,$5,$6) RETURNING id`,
        [dto.debtorId, date, -amount, dto.reference || num, dto.method || 'eftpos', jr.id])).rows[0].id;
      // allocate: explicit or oldest-first
      let remaining = amount;
      const targets: Array<{ id: string; amount: number }> = [];
      if (dto.leaveUnallocated === true) {
        /* WP07.03: held on account, to be applied when the debtor says what it is for. */
      } else if (Array.isArray(dto.allocations) && dto.allocations.length) {
        for (const a of dto.allocations) targets.push({ id: a.invoiceId, amount: round2(a.amount) });
      } else {
        const open = (await c.query(`SELECT id, balance FROM property.ar_invoice WHERE debtor_id=$1 AND balance>0.005 AND status<>'cancelled' ORDER BY due_date, invoice_date`, [dto.debtorId])).rows;
        for (const inv of open) { if (remaining <= 0) break; const alloc = Math.min(remaining, Number(inv.balance)); targets.push({ id: inv.id, amount: round2(alloc) }); remaining = round2(remaining - alloc); }
      }
      let allocated = 0;
      let left = amount;   // never allocate more than the receipt tendered
      for (const t of targets) {
        if (t.amount <= 0 || left <= 0.005) continue;
        // FOR UPDATE: this balance is written back two lines down, so the read and
        // the write have to be one atomic step. lockOpenInvoices above has already
        // taken this row, so this is a re-lock of a lock we hold; it is stated here
        // as well because it is this read/write pair that must not interleave.
        const inv = (await c.query(`SELECT balance, total, debtor_id FROM property.ar_invoice WHERE id=$1 FOR UPDATE`, [t.id])).rows[0];
        if (!inv || inv.debtor_id !== dto.debtorId) continue;   // never pay down another debtor's invoice
        const use = round2(Math.min(t.amount, Number(inv.balance), left));
        if (use <= 0) continue;
        const newBal = round2(Number(inv.balance) - use);
        await c.query(`UPDATE property.ar_invoice SET balance=$2, status=$3 WHERE id=$1`, [t.id, newBal, newBal <= 0.005 ? 'paid' : 'part_paid']);
        await c.query(`INSERT INTO property.ar_allocation (transaction_id, invoice_id, amount) VALUES ($1,$2,$3)`, [txnId, t.id, use]);
        allocated = round2(allocated + use); left = round2(left - use);
      }
      await c.query(`UPDATE property.ar_transaction SET unallocated=$2 WHERE id=$1`, [txnId, round2(amount - allocated)]);
      await c.query(`UPDATE property.ar_debtor SET balance = balance - $2 WHERE id=$1`, [dto.debtorId, amount]);
      /* The same hook as recordReceiptInTxn, for the same reason: a receipt
         taken at the counter is the commonest way an arrangement instalment
         arrives, and the arrangement has to move without anybody remembering. */
      const arrangement = await this.collections.applyReceipt(c, dto.debtorId, amount, user, null);
      return { id: txnId, receiptNumber: num, allocated, unallocated: round2(amount - allocated), arrangement };
    });
  }

  /**
   * Settle a customer receipt whose bank-side GL entry has ALREADY been posted by
   * the caller (e.g. the payments register when a counter/card payment is taken
   * against a venue-hire invoice). Records the AR receipt transaction, allocates it
   * to the named invoice first (then oldest-first), and reduces the debtor balance.
   * It does NOT post GL — the caller owns the Dr Bank / Cr Debtors journal, passed
   * in as glJournalId. Runs inside the caller's open transaction `c`.
   */
  async recordReceiptInTxn(c: any, _user: string | null, dto: { debtorId: string; amount: number; glJournalId?: string | null; reference?: string; method?: string; invoiceId?: string; date?: string }) {
    const amount = round2(dto.amount);
    if (!dto.debtorId || amount <= 0) throw new BadRequestException('A receipt needs a debtor and a positive amount');
    const date = dto.date || new Date().toISOString().slice(0, 10);
    // Before the receipt sequence, for the reasons in lockOpenInvoices. The one
    // caller (the payments register taking a card payment against an invoice) has
    // already taken these same locks, so this normally acquires nothing new — it is
    // here so the method is safe to call from anywhere, not only from that caller.
    await this.lockOpenInvoices(c, dto.debtorId, [dto.invoiceId]);
    const num = (await c.query(`SELECT meta.next_sequence_value('AR_RECEIPT_NUMBER') AS n`)).rows[0].n;
    const txnId = (await c.query(
      `INSERT INTO property.ar_transaction (debtor_id, txn_type, txn_date, amount, unallocated, reference, method, gl_journal_id) VALUES ($1,'receipt',$2,$3,$3,$4,$5,$6) RETURNING id`,
      [dto.debtorId, date, -amount, dto.reference || num, dto.method || 'card', dto.glJournalId || null])).rows[0].id;
    // allocate: the named invoice first, then oldest-first across the debtor's open items.
    let remaining = amount;
    const targets: Array<{ id: string; amount: number }> = [];
    if (dto.invoiceId) {
      const inv = (await c.query(`SELECT balance FROM property.ar_invoice WHERE id=$1 AND debtor_id=$2 AND status<>'cancelled' FOR UPDATE`, [dto.invoiceId, dto.debtorId])).rows[0];
      if (inv) { const alloc = Math.min(remaining, Number(inv.balance)); if (alloc > 0) { targets.push({ id: dto.invoiceId, amount: round2(alloc) }); remaining = round2(remaining - alloc); } }
    }
    if (remaining > 0.005) {
      const open = (await c.query(`SELECT id, balance FROM property.ar_invoice WHERE debtor_id=$1 AND balance>0.005 AND status<>'cancelled' AND ($2::uuid IS NULL OR id<>$2) ORDER BY due_date, invoice_date`, [dto.debtorId, dto.invoiceId || null])).rows;
      for (const inv of open) { if (remaining <= 0.005) break; const alloc = Math.min(remaining, Number(inv.balance)); if (alloc > 0) { targets.push({ id: inv.id, amount: round2(alloc) }); remaining = round2(remaining - alloc); } }
    }
    let allocated = 0; let left = amount;
    for (const t of targets) {
      if (t.amount <= 0 || left <= 0.005) continue;
      // FOR UPDATE for the same reason as in createReceipt: the balance read here
      // is written back below, so nobody else may allocate against it in between.
      const inv = (await c.query(`SELECT balance FROM property.ar_invoice WHERE id=$1 FOR UPDATE`, [t.id])).rows[0];
      const use = round2(Math.min(t.amount, Number(inv.balance), left));
      if (use <= 0) continue;
      const newBal = round2(Number(inv.balance) - use);
      await c.query(`UPDATE property.ar_invoice SET balance=$2, status=$3 WHERE id=$1`, [t.id, newBal, newBal <= 0.005 ? 'paid' : 'part_paid']);
      await c.query(`INSERT INTO property.ar_allocation (transaction_id, invoice_id, amount) VALUES ($1,$2,$3)`, [txnId, t.id, use]);
      allocated = round2(allocated + use); left = round2(left - use);
    }
    await c.query(`UPDATE property.ar_transaction SET unallocated=$2 WHERE id=$1`, [txnId, round2(amount - allocated)]);
    await c.query(`UPDATE property.ar_debtor SET balance = balance - $2 WHERE id=$1`, [dto.debtorId, amount]);
    /* THE THING THAT MOVES AN ARRANGEMENT FORWARD IS MONEY ARRIVING, so it
       happens here rather than on a screen. An officer who had to remember to
       tick an arrangement after taking a receipt is an officer who will not, and
       the debtor then gets a final notice for a payment they made at the
       counter. Returns null when there is no live arrangement, which is the
       ordinary case. */
    const arrangement = await this.collections.applyReceipt(c, dto.debtorId, amount, _user, null);
    return { id: txnId, receiptNumber: num, allocated, unallocated: round2(amount - allocated), arrangement };
  }

  // ---- credit notes ---------------------------------------------------------
  async createCreditNote(council: string, user: string | null, dto: any) {
    const amount = round2(dto.amount);
    if (!dto.debtorId || amount <= 0) throw new BadRequestException('Choose a debtor and a positive amount');
    return this.tenant.withUser(council, user, async (c) => {
      // The invoice this credit is applied to is written down at the end of this
      // transaction, so take its lock before the credit-note sequence — see
      // lockOpenInvoices for the ordering rule and the divergence it prevents.
      await this.lockOpenInvoices(c, null, [dto.invoiceId]);
      const date = dto.date || new Date().toISOString().slice(0, 10);
      const num = (await c.query(`SELECT meta.next_sequence_value('AR_CREDIT_NUMBER') AS n`)).rows[0].n;
      const taxable = dto.taxable !== false;
      const gst = taxable ? round2(amount - amount / (1 + GST_RATE)) : 0;   // GST-inclusive
      const net = round2(amount - gst);
      const rev = dto.revenueAccountCode || DEFAULT_REVENUE;
      const glLines: any[] = [{ accountCode: rev, debit: net, credit: 0, narration: `Credit note ${num}` }];
      if (gst > 0) glLines.push({ accountCode: GST_COLLECTED, debit: gst, credit: 0, narration: `GST reversal ${num}` });
      glLines.push({ accountCode: DEBTORS_CONTROL, debit: 0, credit: amount, narration: `Credit note ${num}` });
      const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `AR credit note ${num}`, source: 'ar', lines: glLines });
      const txnId = (await c.query(
        `INSERT INTO property.ar_transaction (debtor_id, invoice_id, txn_type, txn_date, amount, unallocated, reference, narration, gl_journal_id) VALUES ($1,$2,'credit',$3,$4,$5,$6,$7,$8) RETURNING id`,
        [dto.debtorId, dto.invoiceId || null, date, -amount, amount, num, dto.reason || null, jr.id])).rows[0].id;
      // apply to an invoice if given
      if (dto.invoiceId) {
        // FOR UPDATE: read the balance, subtract the credit, write it back — one
        // step, or a receipt landing in between is silently overwritten.
        const inv = (await c.query(`SELECT balance FROM property.ar_invoice WHERE id=$1 FOR UPDATE`, [dto.invoiceId])).rows[0];
        if (inv) {
          const use = Math.min(amount, Number(inv.balance));
          if (use > 0) {
            const newBal = round2(Number(inv.balance) - use);
            await c.query(`UPDATE property.ar_invoice SET balance=$2, status=$3 WHERE id=$1`, [dto.invoiceId, newBal, newBal <= 0.005 ? 'paid' : 'part_paid']);
            await c.query(`INSERT INTO property.ar_allocation (transaction_id, invoice_id, amount) VALUES ($1,$2,$3)`, [txnId, dto.invoiceId, use]);
            await c.query(`UPDATE property.ar_transaction SET unallocated = unallocated - $2 WHERE id=$1`, [txnId, use]);
          }
        }
      }
      await c.query(`UPDATE property.ar_debtor SET balance = balance - $2 WHERE id=$1`, [dto.debtorId, amount]);
      return { id: txnId, creditNumber: num, amount, gst, net };
    });
  }

  // ---- write-off (bad debt) -------------------------------------------------
  async writeOff(council: string, user: string | null, dto: any) {
    const amount = round2(dto.amount);
    if (!dto.invoiceId || amount <= 0) throw new BadRequestException('Choose an invoice and amount to write off');
    let mail: any[] = [];
    const out = await this.tenant.withUser(council, user, async (c) => {
      /* A WRITE-OFF HELD FOR APPROVAL. At or over the council's amount, the
         write-off is not posted: it is raised, at the amount it would write
         off, and posted when somebody else approves it. Nothing changes on
         the invoice or the debtor until then. */
      const over = (await this.authority.settings(council, c)).hold.writeOffOver;
      if (over != null) {
        const inv = (await c.query(`SELECT i.invoice_number, i.balance, d.name AS debtor FROM property.ar_invoice i LEFT JOIN property.ar_debtor d ON d.id = i.debtor_id WHERE i.id=$1`, [dto.invoiceId])).rows[0];
        if (!inv) throw new NotFoundException('Invoice not found');
        const use = Math.min(amount, Number(inv.balance));
        if (use <= 0) throw new BadRequestException('Nothing outstanding to write off');
        if (use >= over) {
          const h = await this.approvals.holdChange(c, council, user, {
            kind: 'write_off', recordId: dto.invoiceId, recordLabel: `${inv.invoice_number}${inv.debtor ? `, ${inv.debtor}` : ''}`,
            summary: `Write off $${use.toFixed(2)} of invoice ${inv.invoice_number}${inv.debtor ? ` (${inv.debtor})` : ''}.${dto.reason ? ` Reason: ${String(dto.reason).slice(0, 300)}` : ''}`,
            before: { balance: Number(inv.balance) }, after: { invoiceId: dto.invoiceId, amount: use, date: dto.date || null, reason: dto.reason || null },
            amount: use, title: `Write-off: ${inv.invoice_number}, $${use.toFixed(2)}`,
          });
          mail = h.mail;
          return { ok: true, held: { approvalId: h.result.approvalId, reference: h.result.reference }, writtenOff: 0, toWriteOff: use };
        }
      }
      return this.postWriteOff(c, user, dto);
    });
    if (mail.length) await this.approvals.sendRaised(council, mail);
    return out;
  }

  /** Post a write-off, within the caller's transaction. */
  private async postWriteOff(c: PoolClient, user: string | null, dto: any) {
    const amount = round2(dto.amount);
    if (!dto.invoiceId || amount <= 0) throw new BadRequestException('Choose an invoice and amount to write off');
    {
      // FOR UPDATE, and taken before the GL journal's sequence number: the balance
      // read here both caps the write-off (`use`) and is the value the journal is
      // posted for, and it is written back below. Unlocked, a receipt paying the
      // invoice between this read and the update would be wiped out — the invoice
      // would show written off, the debtor would show the receipt, and the bad-debt
      // expense would be overstated by the amount the debtor actually paid.
      const inv = (await c.query(`SELECT * FROM property.ar_invoice WHERE id=$1 FOR UPDATE`, [dto.invoiceId])).rows[0];
      if (!inv) throw new NotFoundException('Invoice not found');
      const use = Math.min(amount, Number(inv.balance));
      if (use <= 0) throw new BadRequestException('Nothing outstanding to write off');
      const date = dto.date || new Date().toISOString().slice(0, 10);
      const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `AR write-off ${inv.invoice_number}`, source: 'ar', lines: [
        { accountCode: WRITEOFF_EXPENSE, debit: use, credit: 0, narration: `Bad debt ${inv.invoice_number}` },
        { accountCode: DEBTORS_CONTROL, debit: 0, credit: use, narration: `Write-off ${inv.invoice_number}` },
      ] });
      const newBal = round2(Number(inv.balance) - use);
      await c.query(`UPDATE property.ar_invoice SET balance=$2, status=$3 WHERE id=$1`, [dto.invoiceId, newBal, newBal <= 0.005 ? 'paid' : 'part_paid']);
      const txnId = (await c.query(`INSERT INTO property.ar_transaction (debtor_id, invoice_id, txn_type, txn_date, amount, reference, narration, gl_journal_id) VALUES ($1,$2,'adjustment',$3,$4,$5,'Written off',$6) RETURNING id`,
        [inv.debtor_id, dto.invoiceId, date, -use, inv.invoice_number, jr.id])).rows[0].id;
      await c.query(`INSERT INTO property.ar_allocation (transaction_id, invoice_id, amount) VALUES ($1,$2,$3)`, [txnId, dto.invoiceId, use]);
      await c.query(`UPDATE property.ar_debtor SET balance = balance - $2 WHERE id=$1`, [inv.debtor_id, use]);
      return { ok: true, writtenOff: use };
    }
  }

  // ---- interest on overdue --------------------------------------------------
  async runInterest(council: string, user: string | null, opts: { ratePercent?: number; asAt?: string; preview?: boolean } = {}) {
    const rate = Number(opts.ratePercent ?? 10) / 100;
    const asAt = opts.asAt || new Date().toISOString().slice(0, 10);
    const overdue = await this.tenant.query<any>(council,
      `SELECT i.id, i.debtor_id, i.balance, i.due_date, d.name, d.interest_applies
         FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id=i.debtor_id
        WHERE i.balance>0.005 AND i.status<>'cancelled' AND i.due_date < $1::date AND d.interest_applies`, [asAt]);
    const byDebtor = new Map<string, { debtorId: string; name: string; interest: number }>();
    for (const inv of overdue) {
      const days = Math.max(0, Math.round((new Date(asAt).getTime() - new Date(inv.due_date).getTime()) / 86400000));
      const interest = round2(Number(inv.balance) * rate * days / 365);
      if (interest <= 0) continue;
      const g = byDebtor.get(inv.debtor_id) || { debtorId: inv.debtor_id, name: inv.name, interest: 0 };
      g.interest = round2(g.interest + interest); byDebtor.set(inv.debtor_id, g);
    }
    const details = [...byDebtor.values()].filter((g) => g.interest > 0);
    const totalInterest = round2(details.reduce((s, g) => s + g.interest, 0));
    if (opts.preview) return { preview: true, rate: rate * 100, asAt, debtors: details.length, totalInterest, details };
    if (!details.length) return { charged: 0, totalInterest: 0 };
    return this.tenant.withUser(council, user, async (c) => {
      for (const g of details) {
        // raise an interest invoice (single non-taxable line to interest income)
        await this.createInvoiceInternal(c, user, { debtorId: g.debtorId, invoiceDate: asAt, description: 'Interest on overdue account', lines: [{ description: `Interest to ${asAt}`, quantity: 1, unitPrice: g.interest, taxable: false, revenueAccountCode: INTEREST_INCOME }], txnType: 'interest' });
      }
      return { charged: details.length, totalInterest };
    });
  }

  // internal invoice builder reused by interest run (already inside a transaction)
  private async createInvoiceInternal(c: any, user: string | null, dto: any) {
    const debtor = (await c.query(`SELECT id, terms_days FROM property.ar_debtor WHERE id=$1`, [dto.debtorId])).rows[0];
    const invDate = dto.invoiceDate;
    const dueDate = (await c.query(`SELECT ($1::date + ($2 || ' days')::interval)::date AS d`, [invDate, String(debtor.terms_days || 30)])).rows[0].d;
    let subtotal = 0, gst = 0; const revenue = new Map<string, number>();
    const prepared = dto.lines.map((l: any) => {
      const amount = round2(Number(l.quantity || 1) * round2(l.unitPrice));
      const gstAmount = l.taxable !== false ? round2(amount * GST_RATE) : 0;
      const acct = l.revenueAccountCode || DEFAULT_REVENUE;
      subtotal = round2(subtotal + amount); gst = round2(gst + gstAmount);
      revenue.set(acct, round2((revenue.get(acct) || 0) + amount));
      return { ...l, amount, gstAmount, acct };
    });
    const total = round2(subtotal + gst);
    const num = (await c.query(`SELECT meta.next_sequence_value('AR_INVOICE_NUMBER') AS n`)).rows[0].n;
    const invId = (await c.query(`INSERT INTO property.ar_invoice (invoice_number, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status, reference) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,'issued',$9) RETURNING id`,
      [num, dto.debtorId, invDate, dueDate, dto.description || null, subtotal, gst, total, dto.reference ? String(dto.reference).slice(0, 60) : null])).rows[0].id;
    let seq = 1;
    for (const p of prepared) {
      const acctId = (await c.query(`SELECT id FROM property.gl_account WHERE code=$1`, [p.acct])).rows[0]?.id;
      await c.query(`INSERT INTO property.ar_invoice_line (invoice_id, description, quantity, unit_price, amount, taxable, gst_amount, revenue_account_id, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [invId, p.description || '', Number(p.quantity || 1), round2(p.unitPrice), p.amount, p.taxable !== false, p.gstAmount, acctId, seq++]);
    }
    const glLines: any[] = [{ accountCode: DEBTORS_CONTROL, debit: total, credit: 0, narration: `Invoice ${num}` }];
    for (const [acct, amt] of revenue.entries()) glLines.push({ accountCode: acct, debit: 0, credit: amt, narration: `Invoice ${num}` });
    if (gst > 0) glLines.push({ accountCode: GST_COLLECTED, debit: 0, credit: gst, narration: `GST on ${num}` });
    const jr = await this.finance.postSubledgerJournal(c, user, { date: invDate, narration: `AR invoice ${num}`, source: 'ar', lines: glLines });
    await c.query(`UPDATE property.ar_invoice SET gl_journal_id=$2 WHERE id=$1`, [invId, jr.id]);
    await c.query(`INSERT INTO property.ar_transaction (debtor_id, invoice_id, txn_type, txn_date, amount, reference, gl_journal_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [dto.debtorId, invId, dto.txnType || 'invoice', invDate, total, num, jr.id]);
    await c.query(`UPDATE property.ar_debtor SET balance = balance + $2 WHERE id=$1`, [dto.debtorId, total]);
    return { id: invId, invoiceNumber: num, total };
  }

  // ---- standing invoices ----------------------------------------------------
  listStanding(council: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.description, s.frequency, s.lines, s.is_active AS "isActive", s.next_run_date AS "nextRunDate", s.last_run_date AS "lastRunDate",
              d.name AS "debtor", s.debtor_id AS "debtorId"
         FROM property.ar_standing_invoice s JOIN property.ar_debtor d ON d.id=s.debtor_id ORDER BY d.name`);
  }
  async saveStanding(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const lines = (dto.lines || []).filter((l: any) => l.description || Number(l.unitPrice));
      if (!dto.debtorId || !lines.length) throw new BadRequestException('Choose a debtor and add at least one line');
      if (dto.id) { await c.query(`UPDATE property.ar_standing_invoice SET description=$2, frequency=$3, lines=$4, is_active=$5, next_run_date=$6 WHERE id=$1`,
        [dto.id, dto.description || null, dto.frequency || 'monthly', JSON.stringify(lines), dto.isActive !== false, dto.nextRunDate || null]); return { id: dto.id }; }
      const r = await c.query(`INSERT INTO property.ar_standing_invoice (debtor_id, description, frequency, lines, is_active, next_run_date) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [dto.debtorId, dto.description || null, dto.frequency || 'monthly', JSON.stringify(lines), dto.isActive !== false, dto.nextRunDate || null]);
      return { id: r.rows[0].id };
    });
  }
  async postStanding(council: string, user: string | null, id: string, date?: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const s = (await c.query(`SELECT * FROM property.ar_standing_invoice WHERE id=$1`, [id])).rows[0];
      if (!s) throw new NotFoundException('Standing invoice not found');
      const res = await this.createInvoiceInternal(c, user, { debtorId: s.debtor_id, invoiceDate: date || new Date().toISOString().slice(0, 10), description: s.description, lines: s.lines || [] });
      await c.query(`UPDATE property.ar_standing_invoice SET last_run_date=current_date, next_run_date = CASE frequency
          WHEN 'monthly' THEN COALESCE(next_run_date,current_date)+interval '1 month'
          WHEN 'quarterly' THEN COALESCE(next_run_date,current_date)+interval '3 months'
          ELSE COALESCE(next_run_date,current_date)+interval '1 year' END WHERE id=$1`, [id]);
      return res;
    });
  }
  /**
   * Raise every standing invoice that has fallen due, INCLUDING the ones that
   * fell due more than once since anybody last ran it.
   *
   * It used to post exactly one invoice per standing item however far behind the
   * council was, and leave `next_run_date` still in the past. A monthly hall
   * licence that nobody had run since July got ONE invoice in October, the
   * screen said "1 raised", and the council was two months out of pocket with
   * nothing anywhere saying so. The two periods it skipped were not recorded as
   * skipped — they were simply never billed.
   *
   * So it catches up: one invoice per period actually missed. CATCH_UP_LIMIT is
   * there because a standing invoice with a next-run date typed as 1998 would
   * otherwise raise three hundred invoices; past the limit it stops and SAYS the
   * item is still behind rather than quietly doing part of the job.
   */
  private static readonly CATCH_UP_LIMIT = 36;

  async runDueStanding(council: string, user: string | null, asAt?: string) {
    const due = await this.tenant.query<any>(council,
      `SELECT id, description FROM property.ar_standing_invoice
        WHERE is_active AND next_run_date IS NOT NULL AND next_run_date <= COALESCE($1::date, current_date)`, [asAt || null]);
    let posted = 0;
    const items: any[] = [];
    const stillBehind: string[] = [];
    for (const d of due) {
      let n = 0;
      for (; n < ArService.CATCH_UP_LIMIT; n++) {
        const stillDue = (await this.tenant.query<any>(council,
          `SELECT 1 FROM property.ar_standing_invoice
            WHERE id=$1 AND is_active AND next_run_date IS NOT NULL AND next_run_date <= COALESCE($2::date, current_date)`,
          [d.id, asAt || null]))[0];
        if (!stillDue) break;
        await this.postStanding(council, user, d.id, asAt);
        posted++;
      }
      items.push({ id: d.id, description: d.description, invoices: n });
      if (n >= ArService.CATCH_UP_LIMIT) stillBehind.push(d.description || d.id);
    }
    return { posted, items, stillBehind };
  }

  // ---- statements & aging ---------------------------------------------------
  async agedDebtors(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT d.id, d.debtor_number AS "debtorNumber", d.name, d.balance,
              i.balance AS inv_balance, (current_date - i.due_date) AS days_over
         FROM property.ar_debtor d LEFT JOIN property.ar_invoice i ON i.debtor_id=d.id AND i.balance>0.005 AND i.status<>'cancelled'
        WHERE d.is_active ORDER BY d.name`);
    const map = new Map<string, any>();
    for (const r of rows) {
      let g = map.get(r.id); if (!g) { g = { debtorNumber: r.debtorNumber, name: r.name, current: 0, d30: 0, d60: 0, d90: 0, d90plus: 0, total: 0 }; map.set(r.id, g); }
      if (r.inv_balance == null) continue;
      const bal = Number(r.inv_balance), over = Number(r.days_over);
      if (over <= 0) g.current += bal; else if (over <= 30) g.d30 += bal; else if (over <= 60) g.d60 += bal; else if (over <= 90) g.d90 += bal; else g.d90plus += bal;
      g.total += bal;
    }
    const debtors = [...map.values()].filter((g) => g.total > 0.005).map((g) => { for (const k of ['current', 'd30', 'd60', 'd90', 'd90plus', 'total']) g[k] = round2(g[k]); return g; });
    const totals = debtors.reduce((t, g) => { for (const k of ['current', 'd30', 'd60', 'd90', 'd90plus', 'total']) t[k] = round2(t[k] + g[k]); return t; }, { current: 0, d30: 0, d60: 0, d90: 0, d90plus: 0, total: 0 });
    return { debtors, totals };
  }

  async statementHtml(council: string, debtorId: string) {
    const d = await this.getDebtor(council, debtorId);
    const T = printTheme(await this.brand.tokens(council));
    const sup = await this.supplierBlock(council);
    const open = d.invoices.filter((i: any) => Number(i.balance) > 0.005 && i.status !== 'cancelled');
    const rows = open.map((i: any) => `<tr><td>${String(i.invoiceDate).slice(0, 10)}</td><td>${i.invoiceNumber}</td><td>${i.description || ''}</td><td>${String(i.dueDate).slice(0, 10)}</td><td class="r">${money(i.total)}</td><td class="r">${money(i.balance)}</td></tr>`).join('');
    const ag = d.aging;
    return `<!doctype html><html><head><meta charset="utf-8"><title>Statement ${d.debtorNumber}</title><style>
      body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#222;margin:32px;font-size:13px}
      h1{color:${T.brand};font-size:20px;margin:0} .muted{color:#888} table{width:100%;border-collapse:collapse;margin-top:14px}
      th{text-align:left;color:#888;font-size:11px;text-transform:uppercase;border-bottom:2px solid ${T.edge};padding:7px 10px}
      td{padding:7px 10px;border-bottom:1px solid ${T.edge}} .r{text-align:right} .aging{display:flex;gap:0;margin-top:16px;border:1px solid #eee;border-radius:8px;overflow:hidden}
      .aging div{flex:1;padding:10px;text-align:center;border-right:1px solid #eee} .aging .lbl{font-size:11px;color:#888} .tot{font-weight:800}
      .supplier{font-size:12px;line-height:1.45;color:#333}
      @media print{body{margin:0}}</style></head><body>
      ${this.supplierHtml(sup)}
      <div style="display:flex;justify-content:space-between;margin-top:14px"><div><h1>Statement of Account</h1><div class="muted">${d.name} · ${d.debtorNumber}</div></div>
      <div class="r"><div class="muted">Balance due</div><div style="font-size:24px;font-weight:800;color:${T.brand}">${money(d.balance)}</div></div></div>
      <table><thead><tr><th>Date</th><th>Invoice</th><th>Description</th><th>Due</th><th class="r">Amount</th><th class="r">Outstanding</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="muted">No outstanding invoices.</td></tr>'}</tbody></table>
      <div class="aging"><div><div class="lbl">Current</div><div>${money(ag.current)}</div></div><div><div class="lbl">1–30 days</div><div>${money(ag.d30)}</div></div>
      <div><div class="lbl">31–60 days</div><div>${money(ag.d60)}</div></div><div><div class="lbl">61–90 days</div><div>${money(ag.d90)}</div></div>
      <div><div class="lbl">90+ days</div><div>${money(ag.d90plus)}</div></div><div style="border-right:none"><div class="lbl">Total</div><div class="tot">${money(ag.total)}</div></div></div>
      </body></html>`;
    function money(n: any) { return '$' + Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  }

  // ---- Dunning (collections) ------------------------------------------------
  /** Map the oldest overdue days to a dunning stage. */
  /* ===========================================================================
   * THE LADDER USED TO BE WRITTEN HERE, AND THAT WAS THE DEFECT.
   *
   * Three methods stood at this point in the file. One said a debt is at the
   * final notice at sixty days, the first notice at thirty and a reminder at
   * one. One turned those into the words "Final notice" and "First notice". One
   * put them in order. Between them they were a debt recovery policy, and no
   * council adopted it.
   *
   * A council's policy is a resolution: it names the steps, the days, whether an
   * administration fee is charged, how long each step is allowed and what
   * happens at the end. One council chases at seven days and one at twenty-one;
   * one has two steps and one has five. So the ladder is now rows in
   * `property.ar_dunning_stage`, which the council keeps on the Recovery Ladder
   * screen, and `CollectionsService` is what reads it.
   *
   * These three are kept, deprecated, for ONE job: an action row written before
   * 0323 stored its stage as the text 'first_notice', and the register still has
   * to be able to print what a debtor was told in 2026. They are not used to
   * decide anything.
   * ========================================================================= */
  /** @deprecated Reads a legacy stage code stored on an old action row. */
  private stageLabel(stage: string): string {
    return ({ current: 'Current', reminder: 'Reminder', first_notice: 'First notice', final_notice: 'Final notice', referred: 'Referred for recovery' } as any)[stage] || stage;
  }

  /**
   * The chase register, which is now ONE question asked of ONE object.
   *
   * It used to compute the overdue balance here with its own SQL and its own
   * reading of what "overdue" means. That reading was: every open invoice past
   * its due date, with no grace period, no floor, and no notion that an invoice
   * the debtor has asked a question about should be left out. So this screen,
   * the run, and the debtor's own screen could each answer differently.
   *
   * `CollectionsService.register` is the one answer now, and the shape returned
   * here keeps every field the collections panel already drew so the screen did
   * not have to be rewritten to gain the new ones.
   */
  async dunningRegister(council: string) {
    const reg = await this.collections.register(council);
    const debtors = (reg.debtors as any[]).map((d) => ({
      id: d.id, debtorNumber: d.debtorNumber, name: d.name, email: d.email,
      customerId: d.customerId,
      overdue: d.overdue, oldestDays: d.oldestDays, invoiceCount: d.invoices,
      /* The stage is the council's own row now, so the code and the label both
         come off it rather than out of a map in this file. */
      stage: d.stageCode || 'none', stageId: d.stageId || null,
      stageLabel: d.stageName || 'Below the amount this council chases',
      stageIsReferral: d.stageIsReferral, stageAppliesFee: d.stageAppliesFee,
      /* THE THREE THINGS THE OLD REGISTER COULD NOT SAY, and the reason an
         officer could not answer "did the run go to Mrs Nguyen". */
      willChase: d.willChase, skipReason: d.skipReason,
      queriedInvoices: d.queried,
      arrangementNumber: d.arrangementNumber, arrangementStatus: d.arrangementStatus,
      arrangementNextDueOn: d.arrangementNextDueOn,
      held: d.held, holdReason: d.holdReason, holdReviewOn: d.holdReviewOn,
      referredAt: d.referredAt, referredTo: d.referredTo,
      delivery: d.delivery,
      lastStage: d.lastStage ? this.stageLabel(d.lastStage) : null,
      lastActionDate: d.lastActionDate || null, lastMethod: null,
      daysSinceLastAction: d.daysSinceLastAction,
    }));
    return {
      debtors, totalOverdue: reg.totalOverdue, count: debtors.length,
      chaseable: reg.chaseable, skipped: reg.skipped,
      maySend: (reg.settings as any).maySend === true,
      note: reg.note,
    };
  }

  async dunningHistory(council: string, debtorId: string) {
    return this.tenant.query(council,
      `SELECT a.id, a.stage, a.balance, a.oldest_days AS "oldestDays", a.method, a.status, a.email, a.note,
              a.action_date AS "actionDate", r.run_date AS "runDate"
         FROM property.ar_dunning_action a LEFT JOIN property.ar_dunning_run r ON r.id=a.run_id
        WHERE a.debtor_id=$1 ORDER BY a.action_date DESC, a.created_at DESC`, [debtorId]);
  }

  /**
   * The most recent dunning runs, the collections panel's activity list.
   *
   * ---- WHY THIS CAP STAYS, AND STAYS AT A HUNDRED --------------------------
   *
   * Every other capped read in this product was given a count endpoint and the
   * shared notice (see common/register-cap.ts). This one is deliberately left
   * capped, and the census is the reason rather than the cost.
   *
   * ONE ROW PER RUN, AND ONLY A PERSON MAKES ONE. `runDunning` inserts here, a
   * preview inserts nothing, and there is no scheduler anywhere in the API that
   * calls it - grep ar.service for `runDunning` and the only caller is the Run
   * dunning button in ArWorkspace.tsx. So a hundred rows is a hundred deliberate
   * presses by a revenue officer. A council that runs collections monthly reaches
   * it in eight years; weekly, in two. It is reachable, so this is not a claim
   * that it cannot be.
   *
   * WHAT AN OFFICER LOSES WHEN A RUN FALLS OFF THE END, WHICH IS ALMOST NOTHING.
   * Two things have to be true for a cap to be the damaging kind, and neither is
   * true here.
   *
   *   Nothing on the screen aggregates over these rows. Each row prints figures
   *   that were STORED on it when the run happened - debtors_count, total_amount,
   *   emailed_count - so there is no money total computed over whatever hundred
   *   rows came back. That is the failure the other three passes each found once,
   *   and each time it had reached a screen heading: an officer can accept seeing
   *   a hundred of three hundred runs, but a figure that silently adds up only a
   *   hundred of them is a wrong number on a report somebody signs.
   *
   *   The record an officer actually goes looking for is not in here. The question
   *   asked at the counter is "has Mrs Nguyen been chased, and when", and that is
   *   answered by the Last action column of the register above, which comes from
   *   `dunningRegister` - a DISTINCT ON over every row of ar_dunning_action, with
   *   no cap of any kind - so a debtor chased four years ago still shows it
   *   whether or not that run appears in this list. This list is an activity log,
   *   useful for "did the month's run go out", and not the evidence trail.
   *
   *   (`dunningHistory` below is the FULL per-debtor trail, is also uncapped, and
   *   IS NOW REACHABLE FROM A SCREEN. It was not when this note was first written:
   *   api.arDunningHistory existed and nothing in apps/web called it, which was
   *   reported rather than fixed because the screen was not that pass's to build.
   *   It has since been built. The debtor drawer on the AR screen draws it as
   *   "Reminders and demands sent" (DebtorView in apps/web/src/ArWorkspace.tsx),
   *   and it says under the heading that the trail is complete rather than a recent
   *   page of it, which is a promise this method has to keep: do not put a LIMIT on
   *   it. So the sentence above holds for the reason it always did, and now for a
   *   better one. The evidence trail is not in this capped list, and an officer
   *   asked at the counter can reach all of it.)
   *
   * SO WHY NOT SIMPLY RAISE IT. Because the screen draws every row it is given
   * into one table with no paging. Measured on the scale database with 4,000
   * runs, LIMIT 2000 costs 1.6 ms against 0.95 ms at 100, so the database does
   * not care; a two-thousand-row table under a heading that reads "Recent runs"
   * is simply a worse screen than a hundred-row one, and it would still be a
   * blunt cut, just further away. The honest fix for a recent-activity list is to
   * stop it reading as complete, which is done in the panel itself: it says the
   * list is the most recent runs, and it says where the full trail for any one
   * debtor is. No count is added because nothing would use one - a number here
   * answers no question an officer has.
   */
  async listDunningRuns(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.run_date AS "runDate", r.min_stage AS "minStage", r.debtors_count AS "debtorsCount",
              r.total_amount AS "totalAmount", r.emailed_count AS "emailedCount"
         FROM property.ar_dunning_run r ORDER BY r.run_date DESC, r.created_at DESC LIMIT ${DUNNING_RUNS_CAP}`);
  }

  /**
   * Run dunning: record an action for every overdue debtor at or above the
   * minimum stage, optionally emailing each a statement. Preview returns the
   * candidate list without writing anything.
   *
   * NOTHING IS ENQUEUED INSIDE THE TRANSACTION, and the notices are rendered
   * before it opens. Both halves matter, and both are about the same run.
   *
   * `sendQueued` writes the job through `tenant.query`, on a DIFFERENT pooled
   * connection — so a job enqueued from inside `withUser` is committed the
   * moment it is written, whatever happens to the transaction around it. If the
   * run then fails, `ar_dunning_run` and every `ar_dunning_action` roll back and
   * the register shows the run never happened, while the jobs for the first N
   * final notices are already committed and the worker sends them within one
   * poll. Ratepayers receive "FINAL NOTICE — unless the overdue amount is paid
   * within 14 days, your account may be referred for debt recovery" with nothing
   * in the register to prove it was sent. So the messages are collected here and
   * handed to the queue only after the transaction has committed, exactly as
   * governance/publishing.service.ts and disposal/run/disposal-run.service.ts do.
   *
   * Rendering each notice calls `getDebtor` and `statementHtml` ON THE POOL. Done
   * inside the transaction, that acquires a SECOND connection while holding the
   * transaction's own — and with PG_POOL_MAX connections and enough officers, the
   * acquire waits while the transaction sits idle in transaction. Exceed
   * PG_IDLE_TX_MS and Postgres terminates the session, `withUser`'s ROLLBACK
   * throws, and the officer gets a 500. Rendering first means the transaction
   * holds one connection, does only inserts, and closes.
   *
   * The dedupe key is the run DATE and the debtor, not the run id: a run that
   * rolled back took its id with it, so keying on the id minted a fresh set of
   * keys on the retry and sent every debtor a second final notice. The date is
   * stable across the retry, which is what "at most one notice per debtor today"
   * actually needs.
   */
  private trimLocal(v: any): string | null {
    const t = v === null || v === undefined ? '' : String(v).trim();
    return t === '' ? null : t;
  }

  async runDunning(council: string, user: string | null,
                   opts: { minStage?: string; email?: boolean; preview?: boolean; officerName?: string | null }) {
    const reg = await this.dunningRegister(council);
    const all: DunningTarget[] = reg.debtors as any;
    /* `minStage` is still accepted, because an officer who wants only the final
       notices out this week is doing an ordinary thing. It now names a STEP OF
       THE COUNCIL'S OWN LADDER rather than one of four words this file used to
       know, and an unknown one is ignored rather than silently reinterpreted as
       the bottom rung. */
    const minStage = this.trimLocal(opts.minStage);
    const ladder = await this.collections.stages(council) as any[];
    const order = new Map(ladder.map((st, i) => [st.code, i]));
    const floor = minStage && order.has(minStage) ? order.get(minStage)! : -1;
    const inScope = all.filter((d) => !minStage || !order.has(minStage)
      || (d.stageId ? (order.get(d.stage) ?? -1) >= floor : false));

    /* THE TWO LISTS, AND WHY THE SECOND ONE IS WRITTEN DOWN. A debtor the ladder
       deliberately passes over is an action ROW saying so, not an absence: "did
       the run go to Mrs Nguyen" has three answers and an absence is the one an
       officer cannot explain at the counter. */
    const targets = inScope.filter((d) => d.willChase);
    const skipped = inScope.filter((d) => !d.willChase);
    const total = round2(targets.reduce((t: number, d) => t + d.overdue, 0));
    const maySend = reg.maySend === true;
    if (opts.preview) {
      return {
        preview: true, minStage: minStage || null, count: targets.length, totalAmount: total,
        debtors: targets, skipped, skippedCount: skipped.length, maySend,
        /* The preview is the same list the run acts on, from the same call, so
           the figure on the screen and the figure in the register agree. */
        note: maySend
          ? null
          : 'Sending is off, so this run will record what it would have done and post nothing. Collections Settings '
            + 'is where that is switched on, and it cannot be switched on while a step of the ladder has no wording.',
      };
    }

    // 1. Render every notice first, on the pool, outside any transaction.
    //    A debtor whose notice will not render is recorded as 'failed' below —
    //    the register's job is to say what really happened.
    const notices = new Map<string, string>();
    const renderFailed = new Set<string>();
    const renderError = new Map<string, string>();
    /* A STEP WITH NO WORDING RENDERS NOTHING, and `dunningNoticeHtml` throws
       with the sentence that says why. It is caught per debtor rather than
       aborting the run, because a council whose ladder is three-quarters written
       should still get the other three quarters out, and the register then says
       which debtors were not written to and why. */
    if (opts.email && maySend) {
      for (const d of targets) {
        if (!d.email || d.delivery === 'post') continue;
        try { notices.set(d.id, await this.dunningNoticeHtml(council, d.id, d.stage)); }
        catch (e: any) { renderFailed.add(d.id); renderError.set(d.id, String(e?.message || e).slice(0, 300)); }
      }
    }

    // 2. Record the run and its actions. One connection, inserts only.
    const recorded = await this.tenant.withUser(council, user, async (c) => {
      // run_date comes back as TEXT, not as a date the driver turns into a JS
      // Date at local midnight — converting that back to a string is how an
      // Australian council's dedupe key ends up carrying yesterday's date.
      const run = (await c.query(
        `INSERT INTO property.ar_dunning_run
           (min_stage, debtors_count, total_amount, emailed_count, skipped_count, officer_name, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, to_char(run_date,'YYYY-MM-DD') AS run_date_text`,
        [minStage, targets.length, total, notices.size, skipped.length, opts.officerName || null, user])).rows[0];
      const actions: Array<{ actionId: string; target: DunningTarget }> = [];
      let feesRaised = 0; let postedCount = 0;
      for (const d of targets) {
        const queued = notices.has(d.id);
        /* 'posted' is a real outcome and not a failure. A debtor the council
           writes to on paper, or one with no email address, gets a notice
           printed from the register, and a run that recorded that as 'recorded'
           could not tell the officer which pile to print. */
        const toPost = !queued && !renderFailed.has(d.id)
          && (d.delivery === 'post' || d.delivery === 'both' || !d.email);
        const method = queued || renderFailed.has(d.id) ? 'email' : (toPost ? 'post' : 'recorded');
        // 'queued' rather than 'sent' because that is what has actually happened
        // at this instant, and a dunning register has to be able to prove what it
        // did. Delivery outcome lands in the communications log, as it always has.
        const status = queued ? 'queued' : renderFailed.has(d.id) ? 'failed' : (toPost ? 'posted' : 'recorded');
        if (toPost) postedCount++;
        /* THE FEE AT A STEP, raised through Fees & Charges so it posts where
           every other charge in this product posts. Raised before the notice is
           sent, because the notice carries the statement and the statement has
           to show the fee the notice says has been added. A debtor with no
           customer record cannot be charged, and that is reported on the row
           rather than failing the run. */
        let feeChargeId: string | null = null;
        if (d.stageAppliesFee && d.stageId) {
          try { feeChargeId = await this.collections.raiseStageFee(c, user, d); if (feeChargeId) feesRaised++; }
          catch { feeChargeId = null; }
        }
        const ins = await c.query(
          `INSERT INTO property.ar_dunning_action
             (run_id, debtor_id, stage, stage_id, balance, oldest_days, method, email, status,
              note, fee_charge_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [run.id, d.id, d.stage, d.stageId, d.overdue, d.oldestDays, method, d.email || null, status,
           renderError.get(d.id) || null, feeChargeId, user]);
        if (queued) actions.push({ actionId: ins.rows[0].id, target: d });
      }
      /* AND THE ROW FOR EVERY DEBTOR THE LADDER PASSED OVER, carrying the
         reason in the words the register showed the officer before they pressed
         the button. */
      for (const d of skipped) {
        await c.query(
          `INSERT INTO property.ar_dunning_action
             (run_id, debtor_id, stage, stage_id, balance, oldest_days, method, email, status,
              skipped_reason, arrangement_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,'recorded',$7,'skipped',$8,$9,$10)`,
          [run.id, d.id, d.stage, d.stageId, d.overdue, d.oldestDays, d.email || null,
           d.skipReason, (d as any).arrangementId || null, user]);
      }
      await c.query(
        `UPDATE property.ar_dunning_run SET fees_raised = $2, posted_count = $3 WHERE id = $1`,
        [run.id, feesRaised, postedCount]);
      return {
        runId: run.id as string, runDate: run.run_date_text as string, actions,
        feesRaised, postedCount,
      };
    });

    // 3. Queue the notices, now that the run they belong to is durable.
    //    A send that will not queue is corrected back onto its own action row, so
    //    the register never claims a notice went out that did not.
    let emailed = 0;
    const unqueued: string[] = [];
    for (const { actionId, target } of recorded.actions) {
      try {
        const html = notices.get(target.id)!;
        /* The wording of a demand for money is the email on this list a council
           most wants to write itself: the same overdue balance can be a polite
           reminder or a final notice, and the difference is all in the words.
           Rendered per notice rather than once for the run, because the stage
           and the amount differ per debtor - and the template is looked up from
           a cache inside the renderer, so this is not a query each time. */
        const merge = {
          customerName: target.name,
          stage: this.stageLabel(target.stage),
          debtorNumber: target.debtorNumber,
          overdue: `$${target.overdue.toFixed(2)}`,
          oldestDays: String(target.oldestDays ?? ''),
          runDate: recorded.runDate,
        };
        const subject = `${this.stageLabel(target.stage)} — account ${target.debtorNumber}`;
        /* TWO SHAPES OF THE SAME ATTACHMENT, and they are not interchangeable.
           A debtor WITH a customer record is told through the notification
           fan-out, which stores the attachment in a jsonb column before sending
           it, so the bytes travel as base64. A debtor WITHOUT one is emailed
           through the queue, which is also jsonb — handled by sendQueued itself.
           See the note in EmailService.send. */
        const attachment = printedAttachment(html, `statement-${target.debtorNumber}`);
        const attachments = [attachment];
        const noticeAttachments = [printedNoticeAttachment(html, `statement-${target.debtorNumber}`)];

        /* THIS RUN USED TO EMAIL PEOPLE DIRECTLY, AND THAT WAS THE SAME DEFECT
           THE VENUE MODULE WAS FIXED FOR.
           ==================================================================
           It called the mail service, so nothing was written to the resident's
           app, nothing tied the email to their customer record, and no
           preference of any kind was consulted. A debtor could be sent a final
           notice and have no way to see afterwards what they had been sent.
           It now goes through the one fan-out, which gives them the in-app copy
           and puts the notice on their file. Delivery itself is unchanged: an
           overdue account is in ALWAYS_DELIVERED, so it is sent whatever they
           have switched off. See the note on that list for why it is the notice,
           and not the resident's preference, that is the exception. */
        if (target.customerId) {
          await this.notifications.notifyCustomer(council, {
            customerId: target.customerId,
            categoryCode: 'service_updates',
            title: subject,
            body: `Your account ${target.debtorNumber} has an overdue balance of $${target.overdue.toFixed(2)}.`,
            moduleCode: 'ar',
            sourceRecordId: target.id,
            eventKey: 'ar.dunning_notice',
            merge,
            attachments: noticeAttachments,
          });
        } else {
          /* A debtor with no customer record: a company, a trust, an estate. It
             has no app to be notified in and no preferences to consult, so the
             email is the whole of the message and goes out as it always did. */
          const c = await this.cover(council, 'ar.dunning_notice', merge, subject, html);
          await this.email.sendQueued(council, {
            to: target.email!, subject: c.subject, html: c.html, attachments,
          }, {
            userId: user,
            commsBody: `${this.stageLabel(target.stage)} sent to ${target.email} for overdue balance $${target.overdue.toFixed(2)}.`,
            // At most one notice per debtor per DAY, however often the run is
            // repeated — including after a run that rolled back.
            dedupeKey: `dunning:${recorded.runDate}:${target.id}`,
          });
        }
        emailed++;
      } catch { unqueued.push(actionId); }
    }
    if (unqueued.length) {
      /* Through withUser rather than query: both of these tables carry an audit
         trigger as of 0298, and this correction is part of the same act as the
         run. The officer who pressed the button is the person who caused these
         rows to say 'failed', so their name belongs on them. */
      await this.tenant.withUser(council, user, async (c) => {
        await c.query(`UPDATE property.ar_dunning_action SET status='failed' WHERE id = ANY($1::uuid[])`, [unqueued]);
        await c.query(`UPDATE property.ar_dunning_run SET emailed_count=$2 WHERE id=$1`, [recorded.runId, emailed]);
      });
    }
    return {
      runId: recorded.runId, count: targets.length, totalAmount: total, emailed,
      skipped: skipped.length, posted: recorded.postedCount, feesRaised: recorded.feesRaised,
      maySend,
      /* THE ANSWER SAYS WHAT WAS NOT DONE, because that is the half an officer
         is asked about. A run that reported only "47 emailed" over a register of
         sixty-two debtors is a run whose other fifteen nobody can account for. */
      note: `${targets.length} debtor${targets.length === 1 ? '' : 's'} written to`
        + `${emailed ? `, ${emailed} by email` : ''}`
        + `${recorded.postedCount ? `, ${recorded.postedCount} to be printed and posted` : ''}`
        + `${recorded.feesRaised ? `, ${recorded.feesRaised} administration fee${recorded.feesRaised === 1 ? '' : 's'} raised` : ''}`
        + `. ${skipped.length} passed over, each with its reason on the register.`
        + (maySend ? '' : ' SENDING IS OFF, so nothing was posted to anybody: every row says what would have happened.'),
    };
  }

  /** Email a debtor their statement of account (HTML body + attached copy). */
  async emailStatement(council: string, user: string | null, debtorId: string, dto: { to?: string; message?: string }) {
    const d = await this.getDebtor(council, debtorId);
    const to = (dto.to || d.email || '').trim();
    if (!to || !to.includes('@')) throw new BadRequestException('This debtor has no email address — add one first.');
    const html = await this.statementHtml(council, debtorId);
    const c = await this.cover(council, 'ar.statement_sent',
      { customerName: d.name, debtorNumber: d.debtorNumber }, `Statement of account — ${d.debtorNumber}`, html, dto.message);
    const r = await this.email.send(council, {
      to, subject: c.subject, html: c.html,
      attachments: [printedAttachment(html, `statement-${d.debtorNumber}`)],
    }, { userId: user, commsBody: `Statement of account emailed to ${to}.` });
    /* The REASON travels with the answer. `send` deliberately returns
       `{ sent:false, reason }` for "email is not set up yet" and
       `{ sent:false, withheld:true, reason }` for "this is not a production
       database, so nothing was sent to a real ratepayer" — two completely
       different situations, and the screen was turning both into the guess
       "Email isn't configured yet", which sends an officer to the wrong
       settings page. EmailDialog.tsx has read this shape since it was written. */
    return { sent: r.sent, to, reason: (r as any).reason, withheld: (r as any).withheld === true };
  }

  /** Email a debtor a tax invoice (HTML body + attached copy). */
  async emailInvoice(council: string, user: string | null, invoiceId: string, dto: { to?: string; message?: string }) {
    const inv = await this.getInvoice(council, invoiceId);
    const d = await this.getDebtor(council, inv.debtorId || (await this.tenant.query<any>(council, `SELECT debtor_id FROM property.ar_invoice WHERE id=$1`, [invoiceId]))[0]?.debtor_id);
    const to = (dto.to || d?.email || '').trim();
    if (!to || !to.includes('@')) throw new BadRequestException('No email address for this debtor — add one first.');
    const html = await this.invoiceHtml(council, invoiceId);
    const c = await this.cover(council, 'ar.invoice_sent',
      { customerName: d?.name || undefined, invoiceNumber: inv.invoiceNumber, debtorNumber: d?.debtorNumber || '' },
      `Tax invoice ${inv.invoiceNumber}`, html, dto.message);
    const r = await this.email.send(council, {
      to, subject: c.subject, html: c.html,
      attachments: [printedAttachment(html, `invoice-${inv.invoiceNumber}`)],
    }, { userId: user, commsBody: `Tax invoice ${inv.invoiceNumber} emailed to ${to}.` });
    /* The REASON travels with the answer. `send` deliberately returns
       `{ sent:false, reason }` for "email is not set up yet" and
       `{ sent:false, withheld:true, reason }` for "this is not a production
       database, so nothing was sent to a real ratepayer" — two completely
       different situations, and the screen was turning both into the guess
       "Email isn't configured yet", which sends an officer to the wrong
       settings page. EmailDialog.tsx has read this shape since it was written. */
    return { sent: r.sent, to, reason: (r as any).reason, withheld: (r as any).withheld === true };
  }

  /**
   * A DUNNING NOTICE: the debtor's statement of account with THE COUNCIL'S OWN
   * WORDS at the top of it.
   *
   * ================== WHAT THIS METHOD USED TO DO, AND WHY IT WAS WRONG =======
   *
   * It held four banners, written into this file, and sent whichever one matched
   * the stage. One of them read:
   *
   *   "FINAL NOTICE — unless the overdue amount is paid within 14 days, your
   *    account may be referred for debt recovery, and recovery costs may be
   *    added."
   *
   * That is a demand, a deadline and a threat of costs, composed by this product
   * and sent out over a council's name to a resident or a business. Fourteen
   * days was not any council's figure. "Recovery costs may be added" was not any
   * council's policy. Nobody at the council had read the sentence, and the
   * officer at the counter the following week had to defend it.
   *
   * So the words now come off the step, where the council wrote them, and a step
   * with no words renders NOTHING rather than something invented. `may_send` in
   * the collections settings cannot be switched on while a sending step is
   * blank, which is the other half of the same rule.
   */
  async dunningNoticeHtml(council: string, debtorId: string, stageCode?: string): Promise<string> {
    /* ONE PARAMETER PER BRANCH. The first draft passed [debtorId, stageCode] to
       a statement that referenced only $2, and an unused bind parameter is a
       statement Postgres cannot prepare: it answered "could not determine data
       type of parameter $1" and the officer got a 500. Third time this product
       has been bitten by it. */
    const [st] = stageCode
      ? await this.tenant.query<any>(council,
        `SELECT code, name, wording, is_referral FROM property.ar_dunning_stage
          WHERE code = $1 AND is_active`, [stageCode])
      : await this.tenant.query<any>(council,
        `SELECT code, name, wording, is_referral FROM property.ar_dunning_stage
          WHERE id = (SELECT property.ar_stage_for(ch.oldest_days, ch.overdue)
                        FROM property.ar_chaseable($1) ch)`, [debtorId]);
    const stmt = await this.statementHtml(council, debtorId);
    if (!st) {
      /* No step applies. The statement itself is still a document the council
         may want, so it is returned unchanged rather than refused: what is not
         added is a demand nobody is entitled to make. */
      return stmt;
    }
    const words = String(st.wording || '').trim();
    if (!words) {
      throw new BadRequestException(
        `The step "${st.name}" has no wording, so there is nothing to put on the notice. The words in a demand for `
        + 'money are your council’s statement to a debtor and this product does not write them. Open Recovery '
        + 'Ladder, write what this step says, and the notice will render.');
    }
    const heading = escPrint(String(st.name));
    const body = escPrint(words).replace(/\n/g, '<br>');
    const banner = `<div style="background:#fdf0e3;color:#8a4b00;border:1px solid #e8c9a3;border-radius:8px;`
      + `padding:12px 14px;margin:0 0 4px"><div style="font-weight:700;text-transform:uppercase;letter-spacing:.3px;`
      + `font-size:12.5px;margin-bottom:4px">${heading}</div><div>${body}</div></div>`;
    return stmt.replace('<body>', '<body>' + banner);
  }



  /* ---------------------------------------------------------------------------
   * WHO IS SENDING THE INVOICE.
   *
   * A TAX INVOICE THAT DOES NOT NAME ITS SUPPLIER IS NOT A TAX INVOICE. The
   * documents this method feeds carried the DEBTOR's name, the lines, the GST and
   * the total, and said nothing at all about the council: no name, no ABN, no
   * address, nothing to pay it to. A recipient cannot claim an input tax credit
   * from a document like that, which makes it useless to every business the
   * council invoices, and a statement of account with no sender on it reads like
   * a scam. It was found by printing one as a PDF and looking at it.
   *
   * The ABN and the correspondence block come from the SAME council setting the
   * rate notice reads (`settings #> '{rates,notice}'`, Administration → Rates →
   * Notice), so a council fills them in once and every document the council sends
   * carries them. Read here rather than through RatesService, because receivables
   * depending on the rates module to print an invoice is a dependency nobody
   * would defend; it is one query against the council row.
   * ------------------------------------------------------------------------- */
  private async supplierBlock(council: string): Promise<{ name: string; abn: string; lines: string[] }> {
    const r = await this.tenant.query<any>(council,
      `SELECT c.name, c.settings #> '{rates,notice}' AS notice FROM platform.council c WHERE c.code=$1`, [council]);
    const name = r[0]?.name || 'Council';
    const cfg = r[0]?.notice || {};
    const lines = [
      ...(Array.isArray(cfg.correspondence) ? cfg.correspondence : []),
      cfg.phone ? `Telephone: ${cfg.phone}` : '',
      cfg.email || '', cfg.website || '',
    ].filter(Boolean).map(String);
    return { name, abn: String(cfg.abn || ''), lines };
  }

  /** The supplier block as the head of a printed document. */
  private supplierHtml(s: { name: string; abn: string; lines: string[] }): string {
    return `<div class="supplier"><b>${escPrint(s.name)}</b>`
      + (s.abn ? `<br>ABN ${escPrint(s.abn)}` : '')
      + (s.lines.length ? `<br>${s.lines.map((l) => escPrint(l)).join('<br>')}` : '')
      + `</div>`;
  }

  async invoiceHtml(council: string, id: string) {
    const T = printTheme(await this.brand.tokens(council));
    const sup = await this.supplierBlock(council);
    const grp = (await this.tenant.query<any>(council, `SELECT g.header_text, g.footer_text FROM property.ar_invoice i JOIN property.ar_invoice_group g ON g.id=i.group_id WHERE i.id=$1`, [id]))[0];
    return this.getInvoice(council, id).then((inv: any) => {
      const lines = inv.lines.map((l: any) => `<tr><td>${l.description || ''}</td><td class="r">${l.quantity}</td><td class="r">$${Number(l.unitPrice).toFixed(2)}</td><td class="r">$${Number(l.amount).toFixed(2)}</td><td class="r">$${Number(l.gstAmount).toFixed(2)}</td></tr>`).join('');
      return `<!doctype html><html><head><meta charset="utf-8"><title>Invoice ${inv.invoiceNumber}</title><style>
        body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#222;margin:32px;font-size:13px}
        h1{color:${T.brand};font-size:22px;margin:0} .muted{color:#888} table{width:100%;border-collapse:collapse;margin-top:16px}
        th{text-align:left;color:#888;font-size:11px;text-transform:uppercase;border-bottom:2px solid ${T.edge};padding:7px 10px} td{padding:7px 10px;border-bottom:1px solid ${T.edge}}
        .r{text-align:right} tfoot td{font-weight:700} .supplier{font-size:12px;line-height:1.45;color:#333}
        @media print{body{margin:0}}</style></head><body>
        ${this.supplierHtml(sup)}
        <div style="display:flex;justify-content:space-between;margin-top:14px"><div><h1>Tax Invoice</h1><div class="muted">${inv.invoiceNumber}</div></div>
        <div class="r"><div>${inv.debtor}</div><div class="muted">Issued ${String(inv.invoiceDate).slice(0, 10)} · Due ${String(inv.dueDate).slice(0, 10)}</div></div></div>
        ${grp?.header_text ? `<div style="margin-top:10px">${escPrint(grp.header_text)}</div>` : ''}
        ${inv.description ? `<div style="margin-top:10px">${escPrint(inv.description)}</div>` : ''}
        <table><thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Unit</th><th class="r">Amount</th><th class="r">GST</th></tr></thead>
        <tbody>${lines}</tbody>
        <tfoot><tr><td colspan="3"></td><td class="r">Subtotal</td><td class="r">$${Number(inv.subtotal).toFixed(2)}</td></tr>
        <tr><td colspan="3"></td><td class="r">GST</td><td class="r">$${Number(inv.gst).toFixed(2)}</td></tr>
        <tr><td colspan="3"></td><td class="r">Total</td><td class="r">$${Number(inv.total).toFixed(2)}</td></tr></tfoot></table>
        ${grp?.footer_text ? `<div style="margin-top:16px;font-size:12px">${escPrint(grp.footer_text)}</div>` : ''}
        </body></html>`;
    });
  }

  // ---- reconciliation & summary --------------------------------------------
  async reconcile(council: string) {
    const control = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit - e.credit),0) AS bal FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id
        JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' WHERE a.code=$1`, [DEBTORS_CONTROL]))[0];
    const debtorSum = (await this.tenant.query<any>(council, `SELECT COALESCE(sum(balance),0) AS bal FROM property.ar_debtor`))[0];
    const invoiceSum = (await this.tenant.query<any>(council, `SELECT COALESCE(sum(balance),0) AS bal FROM property.ar_invoice WHERE status<>'cancelled'`))[0];
    const controlBalance = round2(control.bal), debtorBalances = round2(debtorSum.bal), openInvoices = round2(invoiceSum.bal);
    return { controlBalance, debtorBalances, openInvoices, matched: Math.abs(controlBalance - debtorBalances) < 0.01 };
  }

  async summary(council: string) {
    const d = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n, COALESCE(sum(balance),0) AS bal FROM property.ar_debtor WHERE is_active`))[0];
    const overdue = (await this.tenant.query<any>(council, `SELECT COALESCE(sum(balance),0) AS bal, count(*)::int AS n FROM property.ar_invoice WHERE balance>0.005 AND status<>'cancelled' AND due_date<current_date`))[0];
    const recon = await this.reconcile(council);
    return { debtors: d.n, totalOwed: round2(d.bal), overdueAmount: round2(overdue.bal), overdueInvoices: overdue.n, reconciled: recon.matched, controlBalance: recon.controlBalance };
  }

  /* ---- WP07.03: applying a receipt later, and reallocating one ----------------- */
  async receiptAllocations(council: string, txnId: string) {
    const [t] = await this.tenant.query<any>(council, `SELECT id, debtor_id AS "debtorId", -amount AS amount, unallocated, reference, txn_date AS "date" FROM property.ar_transaction WHERE id=$1 AND txn_type='receipt'`, [txnId]);
    if (!t) throw new NotFoundException('There is no such receipt.');
    t.allocations = await this.tenant.query(council,
      `SELECT al.id, al.invoice_id AS "invoiceId", i.invoice_number AS "invoiceNumber", al.amount, al.reversed_at AS "reversedAt", al.reversal_reason AS "reversalReason"
         FROM property.ar_allocation al JOIN property.ar_invoice i ON i.id=al.invoice_id WHERE al.transaction_id=$1 ORDER BY al.created_at`, [txnId]);
    t.openInvoices = await this.tenant.query(council, `SELECT id, invoice_number AS "invoiceNumber", balance, due_date AS "dueDate" FROM property.ar_invoice WHERE debtor_id=$1 AND balance>0.005 AND status<>'cancelled' ORDER BY due_date`, [t.debtorId]);
    return t;
  }

  /** Apply what is unallocated on a receipt to the debtor's invoices. */
  async applyReceipt(council: string, user: string | null, txnId: string, dto: any) {
    const allocations: Array<{ invoiceId: string; amount: number }> = Array.isArray(dto.allocations) ? dto.allocations : [];
    if (!allocations.length) throw new BadRequestException('Say which invoices the receipt pays, and how much of each.');
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT * FROM property.ar_transaction WHERE id=$1 AND txn_type='receipt' FOR UPDATE`, [txnId])).rows[0];
      if (!t) throw new NotFoundException('There is no such receipt.');
      await this.lockOpenInvoices(c, t.debtor_id, allocations.map((a) => a.invoiceId));
      let left = round2(Number(t.unallocated)); let applied = 0;
      const want = round2(allocations.reduce((s2, a) => s2 + round2(a.amount), 0));
      if (want > left + 0.001) throw new BadRequestException(`Only ${left.toFixed(2)} of this receipt is unallocated.`);
      for (const a of allocations) {
        const inv = (await c.query(`SELECT balance, debtor_id, status FROM property.ar_invoice WHERE id=$1 FOR UPDATE`, [a.invoiceId])).rows[0];
        if (!inv || inv.debtor_id !== t.debtor_id || inv.status === 'cancelled') throw new BadRequestException('A receipt is applied only to its own debtor\'s open invoices.');
        const use = round2(Math.min(round2(a.amount), Number(inv.balance), left));
        if (use <= 0) continue;
        const newBal = round2(Number(inv.balance) - use);
        await c.query(`UPDATE property.ar_invoice SET balance=$2, status=$3 WHERE id=$1`, [a.invoiceId, newBal, newBal <= 0.005 ? 'paid' : 'part_paid']);
        await c.query(`INSERT INTO property.ar_allocation (transaction_id, invoice_id, amount) VALUES ($1,$2,$3)`, [txnId, a.invoiceId, use]);
        left = round2(left - use); applied = round2(applied + use);
      }
      await c.query(`UPDATE property.ar_transaction SET unallocated=$2 WHERE id=$1`, [txnId, left]);
      return { id: txnId, applied, unallocated: left };
    });
  }

  /** Take an allocation back off an invoice, with the reason. The money goes
   *  back to unallocated on the receipt, to be applied elsewhere. */
  async reverseAllocation(council: string, user: string | null, allocationId: string, dto: any) {
    const why = String(dto.reason || '').trim();
    if (!why) throw new BadRequestException('Give the reason the allocation is being taken back.');
    return this.tenant.withUser(council, user, async (c) => {
      const al = (await c.query(`SELECT * FROM property.ar_allocation WHERE id=$1 FOR UPDATE`, [allocationId])).rows[0];
      if (!al) throw new NotFoundException('There is no such allocation.');
      if (al.reversed_at) throw new BadRequestException('This allocation has already been taken back.');
      const inv = (await c.query(`SELECT balance, total, status FROM property.ar_invoice WHERE id=$1 FOR UPDATE`, [al.invoice_id])).rows[0];
      if (inv.status === 'cancelled') throw new BadRequestException('The invoice has been cancelled.');
      const newBal = round2(Number(inv.balance) + Number(al.amount));
      await c.query(`UPDATE property.ar_invoice SET balance=$2, status=$3 WHERE id=$1`, [al.invoice_id, newBal, newBal >= Number(inv.total) - 0.005 ? 'issued' : 'part_paid']);
      await c.query(`UPDATE property.ar_allocation SET reversed_at=now(), reversed_by=$2, reversal_reason=$3 WHERE id=$1`, [allocationId, user, why]);
      await c.query(`UPDATE property.ar_transaction SET unallocated=unallocated+$2 WHERE id=$1`, [al.transaction_id, Number(al.amount)]);
      return { id: allocationId, reversed: Number(al.amount) };
    });
  }

  /* ---- WP07.01: the invoicing threshold ------------------------------------------ */
  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT invoice_min_amount AS "invoiceMinAmount", invoice_min_quantity AS "invoiceMinQuantity" FROM property.ar_settings WHERE id=1`);
    return s || { invoiceMinAmount: null, invoiceMinQuantity: null };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    const amt = dto.invoiceMinAmount === '' || dto.invoiceMinAmount == null ? null : Number(dto.invoiceMinAmount);
    const qty = dto.invoiceMinQuantity === '' || dto.invoiceMinQuantity == null ? null : Number(dto.invoiceMinQuantity);
    if ((amt != null && !(amt >= 0)) || (qty != null && !(qty >= 0))) throw new BadRequestException('A threshold cannot be negative.');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`INSERT INTO property.ar_settings (id, invoice_min_amount, invoice_min_quantity) VALUES (1,$1,$2) ON CONFLICT (id) DO UPDATE SET invoice_min_amount=$1, invoice_min_quantity=$2, updated_at=now()`, [amt, qty]);
      return { invoiceMinAmount: amt, invoiceMinQuantity: qty };
    });
  }
  /** Invoice or receipt? For a screen to ask before it builds either. */
  async route(council: string, q: { amount?: any; quantity?: any }) {
    const s = await this.settings(council);
    const amount = Number(q.amount || 0), qty = Number(q.quantity || 1);
    const below = (s.invoiceMinAmount != null && amount < Number(s.invoiceMinAmount)) || (s.invoiceMinQuantity != null && qty < Number(s.invoiceMinQuantity));
    return { route: below ? 'receipt' : 'invoice', threshold: s };
  }

  /* ---- WP07.09, WP07.10: debtor reports ------------------------------------------- */
  /** The debtors trial balance for a period: each debtor's opening balance,
   *  what was invoiced, received, credited and written off, and the closing
   *  balance, against the debtors control account at the end of the period. */
  async trialBalance(council: string, q: { from?: string; to?: string }) {
    const d = /^\d{4}-\d{2}-\d{2}$/;
    const now = new Date();
    const from = q.from && d.test(q.from) ? q.from : `${now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1}-07-01`;
    const to = q.to && d.test(q.to) ? q.to : now.toISOString().slice(0, 10);
    const rows = await this.tenant.query<any>(council,
      `SELECT d.debtor_number AS "debtorNumber", d.name, COALESCE(cat.name, 'General') AS category,
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_date < $1::date),0) AS opening,
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_date BETWEEN $1::date AND $2::date AND t.txn_type='invoice'),0) AS invoiced,
              COALESCE(sum(-t.amount) FILTER (WHERE t.txn_date BETWEEN $1::date AND $2::date AND t.txn_type='receipt'),0) AS received,
              COALESCE(sum(-t.amount) FILTER (WHERE t.txn_date BETWEEN $1::date AND $2::date AND t.txn_type IN ('credit_note','credit')),0) AS credited,
              COALESCE(sum(-t.amount) FILTER (WHERE t.txn_date BETWEEN $1::date AND $2::date AND t.txn_type='adjustment' AND t.narration='Written off'),0) AS written_off,
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_date BETWEEN $1::date AND $2::date AND t.txn_type NOT IN ('invoice','receipt','credit_note','credit') AND NOT (t.txn_type='adjustment' AND t.narration IS NOT DISTINCT FROM 'Written off')),0) AS other,
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_date <= $2::date),0) AS closing
         FROM property.ar_debtor d LEFT JOIN property.ar_debtor_category cat ON cat.id=d.category_id
         LEFT JOIN property.ar_transaction t ON t.debtor_id=d.id
        GROUP BY d.id, d.debtor_number, d.name, cat.name
       HAVING COALESCE(sum(t.amount) FILTER (WHERE t.txn_date <= $2::date),0) <> 0 OR COALESCE(sum(abs(t.amount)) FILTER (WHERE t.txn_date BETWEEN $1::date AND $2::date),0) <> 0
        ORDER BY d.name`, [from, to]);
    const out = rows.map((r) => ({ debtorNumber: r.debtorNumber, name: r.name, category: r.category, opening: round2(r.opening), invoiced: round2(r.invoiced), received: round2(r.received), credited: round2(r.credited), writtenOff: round2(r.written_off), other: round2(r.other), closing: round2(r.closing) }));
    const sum = (k: string) => round2(out.reduce((t, r: any) => t + Number(r[k]), 0));
    const [ctl] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit - e.credit),0) AS v FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' WHERE a.code=$1 AND j.journal_date <= $2::date`, [DEBTORS_CONTROL, to]);
    const totals = { opening: sum('opening'), invoiced: sum('invoiced'), received: sum('received'), credited: sum('credited'), writtenOff: sum('writtenOff'), other: sum('other'), closing: sum('closing') };
    return { from, to, rows: out, totals, control: round2(ctl?.v || 0), difference: round2(Number(ctl?.v || 0) - totals.closing) };
  }

  /** Debtor balances by type and age as at a day, general debtors by category and
   *  infringements alongside; and write-offs in a period from both. */
  async balancesByType(council: string, q: { asAt?: string }) {
    const asAt = q.asAt && /^\d{4}-\d{2}-\d{2}$/.test(q.asAt) ? q.asAt : new Date().toISOString().slice(0, 10);
    const ar = await this.tenant.query<any>(council,
      `SELECT COALESCE(cat.name, 'General debtors') AS type,
              COALESCE(sum(i.balance) FILTER (WHERE $1::date - i.due_date <= 0),0) AS current,
              COALESCE(sum(i.balance) FILTER (WHERE $1::date - i.due_date BETWEEN 1 AND 30),0) AS d30,
              COALESCE(sum(i.balance) FILTER (WHERE $1::date - i.due_date BETWEEN 31 AND 60),0) AS d60,
              COALESCE(sum(i.balance) FILTER (WHERE $1::date - i.due_date BETWEEN 61 AND 90),0) AS d90,
              COALESCE(sum(i.balance) FILTER (WHERE $1::date - i.due_date > 90),0) AS d90p,
              count(DISTINCT i.debtor_id)::int AS debtors
         FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id=i.debtor_id LEFT JOIN property.ar_debtor_category cat ON cat.id=d.category_id
        WHERE i.balance > 0.005 AND i.status <> 'cancelled' AND i.invoice_date <= $1::date GROUP BY 1 ORDER BY 1`, [asAt]);
    let inf: any[] = [];
    try {
      inf = await this.tenant.query<any>(council,
        `WITH o AS (
           SELECT GREATEST(n.amount - COALESCE((SELECT sum(p.amount) FROM property.payment_transaction p WHERE p.fee_charge_id = n.fee_charge_id AND n.fee_charge_id IS NOT NULL AND p.status='approved'),0), 0) AS owed,
                  $1::date - COALESCE(n.due_date, n.issued_at::date) AS days
             FROM property.infringement n
            WHERE n.status IN ('issued','served','under_review','court_elected') AND n.issued_at::date <= $1::date)
         SELECT 'Infringements' AS type,
                COALESCE(sum(owed) FILTER (WHERE days <= 0),0) AS current,
                COALESCE(sum(owed) FILTER (WHERE days BETWEEN 1 AND 30),0) AS d30,
                COALESCE(sum(owed) FILTER (WHERE days BETWEEN 31 AND 60),0) AS d60,
                COALESCE(sum(owed) FILTER (WHERE days BETWEEN 61 AND 90),0) AS d90,
                COALESCE(sum(owed) FILTER (WHERE days > 90),0) AS d90p,
                count(*) FILTER (WHERE owed > 0)::int AS debtors
           FROM o`, [asAt]);
    } catch { inf = []; }
    const shape = (r: any) => ({ type: r.type, debtors: r.debtors, current: round2(r.current), d30: round2(r.d30), d60: round2(r.d60), d90: round2(r.d90), d90plus: round2(r.d90p), total: round2(Number(r.current) + Number(r.d30) + Number(r.d60) + Number(r.d90) + Number(r.d90p)) });
    return { asAt, rows: [...ar.map(shape), ...inf.filter((x) => Number(x.debtors) > 0).map(shape)] };
  }

  async writeOffsReport(council: string, q: { from?: string; to?: string }) {
    const d = /^\d{4}-\d{2}-\d{2}$/;
    const from = q.from && d.test(q.from) ? q.from : `${new Date().getUTCFullYear()}-01-01`;
    const to = q.to && d.test(q.to) ? q.to : new Date().toISOString().slice(0, 10);
    const ar = await this.tenant.query<any>(council,
      `SELECT 'General debtors' AS source, t.txn_date AS date, d.debtor_number AS ref, d.name, -t.amount AS amount, COALESCE(i.invoice_number, t.reference) AS reason
         FROM property.ar_transaction t JOIN property.ar_debtor d ON d.id=t.debtor_id LEFT JOIN property.ar_invoice i ON i.id=t.invoice_id WHERE t.txn_type='adjustment' AND t.narration='Written off' AND t.txn_date BETWEEN $1::date AND $2::date ORDER BY t.txn_date`, [from, to]);
    let inf: any[] = [];
    try {
      inf = await this.tenant.query<any>(council,
        `SELECT 'Infringements' AS source, n.withdrawn_at::date AS date, n.notice_number AS ref, '' AS name, n.amount AS amount, n.withdrawal_reason AS reason
           FROM property.infringement n WHERE n.status='withdrawn' AND n.withdrawn_at::date BETWEEN $1::date AND $2::date ORDER BY 2`, [from, to]);
    } catch { inf = []; }
    const rows = [...ar, ...inf].map((r) => ({ source: r.source, date: r.date, reference: r.ref, name: r.name, amount: round2(r.amount), reason: r.reason }));
    return { from, to, rows, totals: { generalDebtors: round2(rows.filter((r) => r.source === 'General debtors').reduce((t, r) => t + r.amount, 0)), infringements: round2(rows.filter((r) => r.source === 'Infringements').reduce((t, r) => t + r.amount, 0)) } };
  }

  /* ---- WP07.11: receipt and invoice groups and templates ------------------------ */
  invoiceGroups(council: string) {
    return this.tenant.query(council,
      `SELECT g.id, g.code, g.name, g.header_text AS "headerText", g.footer_text AS "footerText", g.terms_days AS "termsDays", g.is_active AS "isActive",
              (SELECT count(*)::int FROM property.ar_invoice_template t WHERE t.group_id=g.id AND t.is_active) AS templates
         FROM property.ar_invoice_group g ORDER BY g.name`);
  }
  async saveInvoiceGroup(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toUpperCase(), name = String(dto.name || '').trim();
    if (!code || !name) throw new BadRequestException('A group needs a code and a name.');
    const terms = dto.termsDays === '' || dto.termsDays == null ? null : Number(dto.termsDays);
    if (terms != null && !(Number.isInteger(terms) && terms >= 0)) throw new BadRequestException('Payment terms are a whole number of days.');
    return this.tenant.withUser(council, user, async (c) => {
      const vals = [code, name, dto.headerText || null, dto.footerText || null, terms, dto.isActive !== false];
      const r = dto.id
        ? await c.query(`UPDATE property.ar_invoice_group SET code=$2, name=$3, header_text=$4, footer_text=$5, terms_days=$6, is_active=$7 WHERE id=$1 RETURNING id`, [dto.id, ...vals])
        : await c.query(`INSERT INTO property.ar_invoice_group (code, name, header_text, footer_text, terms_days, is_active) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (code) DO NOTHING RETURNING id`, vals);
      if (!r.rowCount) throw new BadRequestException('That group could not be saved; the code may already be used.');
      return { id: r.rows[0].id };
    });
  }
  invoiceTemplates(council: string, q: { groupId?: string } = {}) {
    return this.tenant.query(council,
      `SELECT t.id, t.name, t.description, t.lines, t.is_active AS "isActive", t.group_id AS "groupId", g.name AS "group"
         FROM property.ar_invoice_template t LEFT JOIN property.ar_invoice_group g ON g.id=t.group_id
        WHERE ($1::uuid IS NULL OR t.group_id=$1::uuid) ORDER BY g.name NULLS LAST, t.name`, [q.groupId || null]);
  }
  async saveInvoiceTemplate(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('A template needs a name.');
    const lines = (Array.isArray(dto.lines) ? dto.lines : []).filter((l: any) => l.feeId || l.description).map((l: any) => ({
      feeId: l.feeId || undefined, description: l.description || undefined, quantity: Number(l.quantity || 1),
      unitPrice: l.feeId ? undefined : round2(l.unitPrice), taxable: l.feeId ? undefined : l.taxable !== false, revenueAccountCode: l.revenueAccountCode || undefined, jobId: l.jobId || undefined,
    }));
    if (!lines.length) throw new BadRequestException('A template needs at least one line: a fee from the schedule or a typed line.');
    return this.tenant.withUser(council, user, async (c) => {
      for (const l of lines) if (l.feeId && !(await c.query(`SELECT 1 FROM property.fee WHERE id=$1`, [l.feeId])).rowCount) throw new BadRequestException('A fee on the template is not on the schedule.');
      const vals = [dto.groupId || null, name, dto.description || null, JSON.stringify(lines), dto.isActive !== false];
      const r = dto.id
        ? await c.query(`UPDATE property.ar_invoice_template SET group_id=$2, name=$3, description=$4, lines=$5, is_active=$6 WHERE id=$1 RETURNING id`, [dto.id, ...vals])
        : await c.query(`INSERT INTO property.ar_invoice_template (group_id, name, description, lines, is_active, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [...vals, user]);
      if (!r.rowCount) throw new NotFoundException('There is no such template.');
      return { id: r.rows[0].id };
    });
  }
}
