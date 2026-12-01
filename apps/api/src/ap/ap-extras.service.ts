import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { inflateSync } from 'zlib';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { OcrService, imageKind } from '../common/ocr.service';
import { ApService, validAbn } from './ap.service';
import { parseDate, splitCsv } from '../finance/statement-parsers';

import { round2 } from '../common/money';
/* =============================================================================
 * ACCOUNTS PAYABLE: SETTINGS, REPORTS, FILES AND CAPTURE (M09; migration 0381)
 *
 *   settings          bill approval on or off, the council's local postcodes,
 *                     the contractor superannuation rate
 *   trial balance     each creditor's opening, billed, paid, adjusted and
 *                     closing for any period, against the creditors control
 *                     (WP05.15); open items as at any date
 *   active creditors  with the date each was last used (WP05.16)
 *   bank details      supplier bank details, a restricted report (WP05.21)
 *   spend by flag     Aboriginal and Torres Strait Islander, local and out of
 *                     region, contractor super and the council's own flags
 *                     (WP05.02)
 *   contractor super  super payable on the labour part of contractors' bills
 *                     paid in a period, and the clearing-house file (WP05.03)
 *   reimbursements    payments to staff in a period (WP05.31)
 *   bank file         the payment run as a CSV for the bank, EFT and BPAY
 *                     (WP05.10)
 *   remittances       emailed to suppliers after a run (WP05.20)
 *   import            recurring bills from a CSV, one row at a time (WP05.23)
 *   capture           an emailed or PDF invoice read for supplier, ABN,
 *                     invoice number, PO number, date, total and GST (WP05.01)
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const fyStart = () => { const n = new Date(); return `${n.getUTCMonth() >= 6 ? n.getUTCFullYear() : n.getUTCFullYear() - 1}-07-01`; };
const today = () => new Date().toISOString().slice(0, 10);
const csvCell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

@Injectable()
export class ApExtrasService {
  constructor(private readonly tenant: TenantService, private readonly ap: ApService, private readonly email: EmailService, private readonly ocr: OcrService) {}

  /* ---- Settings -------------------------------------------------------------- */
  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT local_postcodes AS "localPostcodes", require_bill_approval AS "requireBillApproval", contractor_super_rate AS "contractorSuperRate", cloud_reader AS "cloudReader" FROM property.ap_settings WHERE id=1`);
    return { localPostcodes: s?.localPostcodes || [], requireBillApproval: !!s?.requireBillApproval, contractorSuperRate: Number(s?.contractorSuperRate ?? 12) };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    const pcs = (Array.isArray(dto.localPostcodes) ? dto.localPostcodes : String(dto.localPostcodes || '').split(/[\s,]+/)).map((x: any) => String(x).trim()).filter(Boolean);
    if (pcs.some((p: string) => !/^\d{4}$/.test(p))) throw new BadRequestException('A postcode is four digits.');
    const rate = Number(dto.contractorSuperRate ?? 12);
    if (!(rate >= 0 && rate <= 30)) throw new BadRequestException('The super rate is a percentage between 0 and 30.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ap_settings SET local_postcodes=$1, require_bill_approval=$2, contractor_super_rate=$3, updated_at=now() WHERE id=1`, [pcs, !!dto.requireBillApproval, rate]));
    /* Build 46 (demo C9): the optional cloud reader of invoice lines, off until switched on. */
    if (typeof dto.cloudReader === 'boolean') await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ap_settings SET cloud_reader=$1 WHERE id=1`, [dto.cloudReader]));
    return this.settings(council);
  }
  flags(council: string) { return this.tenant.query(council, `SELECT code, name, is_active AS "isActive" FROM property.ap_supplier_flag ORDER BY name`); }
  async saveFlag(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_'), name = String(dto.name || '').trim();
    if (!code || !name) throw new BadRequestException('A flag needs a code and a name.');
    await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.ap_supplier_flag (code, name, is_active) VALUES ($1,$2,$3) ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, is_active=EXCLUDED.is_active`, [code, name, dto.isActive !== false]));
    return { code };
  }

  /* ---- Reports ----------------------------------------------------------------- */
  async trialBalance(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : fyStart(), to = D.test(q.to || '') ? q.to : today();
    const rows = await this.tenant.query<any>(council,
      `SELECT c.creditor_number AS "creditorNumber", c.name, c.creditor_type AS type,
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_date < $1::date),0) AS opening,
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_date BETWEEN $1::date AND $2::date AND t.txn_type='bill'),0) AS billed,
              COALESCE(sum(-t.amount) FILTER (WHERE t.txn_date BETWEEN $1::date AND $2::date AND t.txn_type='payment'),0) AS paid,
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_date BETWEEN $1::date AND $2::date AND t.txn_type NOT IN ('bill','payment')),0) AS adjusted,
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_date <= $2::date),0) AS closing
         FROM property.ap_creditor c LEFT JOIN property.ap_transaction t ON t.creditor_id=c.id
        GROUP BY c.id HAVING COALESCE(sum(t.amount) FILTER (WHERE t.txn_date <= $2::date),0) <> 0 OR COALESCE(sum(abs(t.amount)) FILTER (WHERE t.txn_date BETWEEN $1::date AND $2::date),0) <> 0
        ORDER BY c.name`, [from, to]);
    const out = rows.map((r) => ({ ...r, opening: round2(r.opening), billed: round2(r.billed), paid: round2(r.paid), adjusted: round2(r.adjusted), closing: round2(r.closing) }));
    const sum = (k: string) => round2(out.reduce((t: number, r: any) => t + r[k], 0));
    const [ctl] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.credit - e.debit),0) AS v FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE a.code='2100' AND j.status<>'draft' AND j.journal_date <= $1::date`, [to]);
    const totals = { opening: sum('opening'), billed: sum('billed'), paid: sum('paid'), adjusted: sum('adjusted'), closing: sum('closing') };
    return { from, to, rows: out, totals, control: round2(ctl?.v), difference: round2(Number(ctl?.v || 0) - totals.closing) };
  }

  async openItems(council: string, q: any) {
    const asAt = D.test(q.asAt || '') ? q.asAt : today();
    const rows = await this.tenant.query<any>(council,
      `SELECT c.creditor_number AS "creditorNumber", c.name AS creditor, i.bill_number AS "billNumber", i.supplier_ref AS "supplierRef", i.invoice_date AS "invoiceDate", i.due_date AS "dueDate",
              i.total, i.total - COALESCE((SELECT sum(al.amount) FROM property.ap_allocation al JOIN property.ap_payment p ON p.id=al.payment_id WHERE al.invoice_id=i.id AND NOT al.reversed AND p.payment_date <= $1::date),0) AS owing,
              ($1::date - i.due_date) AS "daysOverdue"
         FROM property.ap_invoice i JOIN property.ap_creditor c ON c.id=i.creditor_id
        WHERE i.invoice_date <= $1::date AND i.status NOT IN ('cancelled','declined')
          AND NOT (i.status='cancelled')`, [asAt]);
    const items = rows.map((r) => ({ ...r, total: round2(r.total), owing: round2(r.owing) })).filter((r) => r.owing > 0.005);
    return { asAt, items, total: round2(items.reduce((t, r) => t + r.owing, 0)) };
  }

  activeCreditors(council: string) {
    return this.tenant.query(council,
      `SELECT c.creditor_number AS "creditorNumber", c.name, c.abn, c.creditor_type AS type, c.status, c.payment_method AS "paymentMethod", c.balance,
              GREATEST((SELECT max(invoice_date) FROM property.ap_invoice WHERE creditor_id=c.id),
                       (SELECT max(payment_date) FROM property.ap_payment WHERE creditor_id=c.id),
                       (SELECT max(created_at)::date FROM property.purchase_order WHERE creditor_id=c.id)) AS "lastUsed"
         FROM property.ap_creditor c WHERE c.status='active' ORDER BY c.name`);
  }

  bankDetails(council: string) {
    return this.tenant.query(council,
      `SELECT c.creditor_number AS "creditorNumber", c.name, c.abn, c.payment_method AS "paymentMethod", c.bank_account_name AS "accountName", c.bank_bsb AS bsb, c.bank_account AS "accountNumber",
              c.bpay_biller AS "bpayBiller", c.bpay_crn AS "bpayCrn", c.updated_at AS "lastChanged"
         FROM property.ap_creditor c WHERE c.status <> 'closed' ORDER BY c.name`);
  }

  async spendByFlag(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : fyStart(), to = D.test(q.to || '') ? q.to : today();
    const s = await this.settings(council);
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id, c.creditor_number AS "creditorNumber", c.name, c.is_indigenous, c.contractor_super, c.flags, cat.name AS category,
              COALESCE(c.is_local, c.postal_postcode = ANY($3::text[])) AS local, sum(i.subtotal) AS spend
         FROM property.ap_invoice i JOIN property.ap_creditor c ON c.id=i.creditor_id LEFT JOIN property.ap_creditor_category cat ON cat.id=c.category_id
        WHERE i.status NOT IN ('cancelled','declined') AND i.invoice_date BETWEEN $1::date AND $2::date AND c.creditor_type='supplier'
        GROUP BY c.id, cat.name`, [from, to, s.localPostcodes]);
    const total = round2(rows.reduce((t, r) => t + Number(r.spend), 0));
    const sumWhere = (f: (r: any) => boolean) => round2(rows.filter(f).reduce((t, r) => t + Number(r.spend), 0));
    const flagNames = new Map((await this.flags(council)).map((f: any) => [f.code, f.name]));
    const byFlag: any[] = [
      { flag: 'Aboriginal and Torres Strait Islander business', spend: sumWhere((r) => r.is_indigenous), suppliers: rows.filter((r) => r.is_indigenous).length },
      { flag: 'Local', spend: sumWhere((r) => r.local === true), suppliers: rows.filter((r) => r.local === true).length },
      { flag: 'Out of region', spend: sumWhere((r) => r.local !== true), suppliers: rows.filter((r) => r.local !== true).length },
      { flag: 'Subject to contractor superannuation', spend: sumWhere((r) => r.contractor_super), suppliers: rows.filter((r) => r.contractor_super).length },
    ];
    for (const [code, name] of flagNames) byFlag.push({ flag: name, spend: sumWhere((r) => (r.flags || []).includes(code)), suppliers: rows.filter((r) => (r.flags || []).includes(code)).length });
    const byCategory = new Map<string, number>();
    for (const r of rows) byCategory.set(r.category || 'No category', round2((byCategory.get(r.category || 'No category') || 0) + Number(r.spend)));
    return { from, to, total, localShare: total ? round2(sumWhere((r) => r.local === true) / total * 100) : 0, byFlag: byFlag.map((b) => ({ ...b, share: total ? round2(b.spend / total * 100) : 0 })),
      byCategory: [...byCategory.entries()].map(([category, spend]) => ({ category, spend })).sort((a, b) => b.spend - a.spend),
      suppliers: rows.map((r) => ({ creditorNumber: r.creditorNumber, name: r.name, spend: round2(r.spend), local: r.local === true, indigenous: r.is_indigenous, flags: r.flags })) };
  }

  /** Super on the labour part of each contractor's bills, counted when the
   *  bill is paid (the allocation's payment date) in the period. */
  async contractorSuper(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : fyStart(), to = D.test(q.to || '') ? q.to : today();
    const rate = (await this.settings(council)).contractorSuperRate;
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id, c.creditor_number AS "creditorNumber", c.name, c.abn, c.super_fund_name AS "fundName", c.super_fund_abn AS "fundAbn", c.super_fund_usi AS "fundUsi", c.super_member_number AS "memberNumber",
              sum(al.amount / NULLIF(i.total,0) * (SELECT COALESCE(sum(l.labour_amount),0) FROM property.ap_invoice_line l WHERE l.invoice_id=i.id)) AS labour
         FROM property.ap_allocation al JOIN property.ap_payment p ON p.id=al.payment_id AND p.status='paid' JOIN property.ap_invoice i ON i.id=al.invoice_id
         JOIN property.ap_creditor c ON c.id=i.creditor_id AND c.contractor_super
        WHERE NOT al.reversed AND p.payment_date BETWEEN $1::date AND $2::date
        GROUP BY c.id ORDER BY c.name`, [from, to]);
    const lines = rows.map((r) => ({ ...r, labour: round2(r.labour), super: round2(Number(r.labour) * rate / 100), missingFund: !r.fundUsi || !r.memberNumber }));
    return { from, to, rate, lines: lines.filter((l) => l.labour > 0), total: round2(lines.reduce((t, l) => t + l.super, 0)) };
  }

  /** The clearing house file in the SuperStream Alternative File Format
   *  (SAFF) column order, one row per contractor, the contribution as
   *  employer SG. Proposed layout, to be confirmed with the council's clearing
   *  house before first use. */
  async contractorSuperFile(council: string, q: any) {
    const r = await this.contractorSuper(council, q);
    const missing = r.lines.filter((l: any) => l.missingFund);
    if (missing.length) throw new BadRequestException(`${missing.map((m: any) => m.name).join(', ')} ${missing.length === 1 ? 'has' : 'have'} no super fund USI or member number. Add them on the creditor before writing the file.`);
    const [cn] = await this.tenant.query<any>(council, `SELECT name, settings #>> '{rates,notice,abn}' AS abn FROM platform.council ORDER BY created_at LIMIT 1`).catch(() => [] as any[]);
    const head = ['Line', 'Employer ABN', 'Employer name', 'Payee ABN', 'Payee name', 'Fund ABN', 'Fund USI', 'Member number', 'Period start', 'Period end', 'Employer SG contribution', 'Fund name'];
    const body = r.lines.map((l: any, i: number) => [i + 1, cn?.abn || '', cn?.name || '', l.abn || '', l.name, l.fundAbn || '', l.fundUsi, l.memberNumber, r.from, r.to, l.super.toFixed(2), l.fundName || '']);
    return [head, ...body].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  async reimbursements(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : fyStart(), to = D.test(q.to || '') ? q.to : today();
    const rows = await this.tenant.query<any>(council,
      `SELECT p.payment_number AS "paymentNumber", p.payment_date AS "paymentDate", c.name AS payee, c.creditor_number AS "creditorNumber", p.amount, p.method, p.status,
              (SELECT string_agg(i.bill_number || COALESCE(' ' || i.description, ''), '; ') FROM property.ap_allocation al JOIN property.ap_invoice i ON i.id=al.invoice_id WHERE al.payment_id=p.id) AS "forWhat"
         FROM property.ap_payment p JOIN property.ap_creditor c ON c.id=p.creditor_id AND c.creditor_type='staff'
        WHERE p.payment_date BETWEEN $1::date AND $2::date ORDER BY p.payment_date, c.name`, [from, to]);
    return { from, to, rows, total: round2(rows.filter((r) => r.status === 'paid').reduce((t, r) => t + Number(r.amount), 0)) };
  }

  paymentRuns(council: string) {
    return this.tenant.query(council,
      `SELECT p.run_id AS "runId", min(p.payment_date) AS "paymentDate", count(*)::int AS payments, sum(p.amount) FILTER (WHERE p.status='paid') AS total,
              count(*) FILTER (WHERE p.status='cancelled')::int AS cancelled, count(*) FILTER (WHERE p.remittance_sent_at IS NOT NULL)::int AS "remittancesSent"
         FROM property.ap_payment p WHERE p.run_id IS NOT NULL GROUP BY p.run_id ORDER BY min(p.created_at) DESC LIMIT 50`);
  }
  creditorPayments(council: string, creditorId: string) {
    return this.tenant.query(council,
      `SELECT id, payment_number AS "paymentNumber", payment_date AS "paymentDate", amount, method, status, cancel_reason AS "cancelReason", run_id AS "runId"
         FROM property.ap_payment WHERE creditor_id=$1 ORDER BY payment_date DESC, created_at DESC LIMIT 100`, [creditorId]);
  }

  /* ---- The bank file and remittances ------------------------------------------- */
  async bankFileCsv(council: string, runId: string) {
    const pays = await this.tenant.query<any>(council,
      `SELECT p.payment_number, COALESCE(p.net_paid, p.amount) AS amount, p.method, p.payment_date::text AS d, c.name, c.bank_bsb, c.bank_account, c.bank_account_name, c.bpay_biller, c.bpay_crn
         FROM property.ap_payment p JOIN property.ap_creditor c ON c.id=p.creditor_id
        WHERE p.run_id=$1 AND p.status='paid' AND p.method IN ('eft','bpay') ORDER BY p.method, c.name`, [runId]);
    if (!pays.length) throw new BadRequestException('This run has no EFT or BPAY payments to put in a bank file.');
    const bad = pays.filter((p) => p.method === 'eft' ? !(p.bank_bsb && p.bank_account) : !(p.bpay_biller && p.bpay_crn));
    if (bad.length) throw new BadRequestException(`${bad.map((b) => b.name).join(', ')} ${bad.length === 1 ? 'has' : 'have'} no bank or BPAY details.`);
    const head = ['Payment type', 'Payment date', 'Payee name', 'BSB', 'Account number', 'Account name', 'BPAY biller code', 'BPAY reference', 'Amount', 'Our reference'];
    const body = pays.map((p) => [p.method === 'eft' ? 'EFT' : 'BPAY', p.d, p.name, p.method === 'eft' ? String(p.bank_bsb).replace(/\D/g, '').replace(/^(\d{3})(\d{3})$/, '$1-$2') : '', p.method === 'eft' ? String(p.bank_account).replace(/\D/g, '') : '',
      p.method === 'eft' ? (p.bank_account_name || p.name) : '', p.method === 'bpay' ? p.bpay_biller : '', p.method === 'bpay' ? p.bpay_crn : '', Number(p.amount).toFixed(2), p.payment_number]);
    return [head, ...body].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  async emailRemittances(council: string, user: string | null, dto: any) {
    const ids: string[] = dto.runId
      ? (await this.tenant.query<any>(council, `SELECT id FROM property.ap_payment WHERE run_id=$1 AND status='paid'`, [dto.runId])).map((r) => r.id)
      : (Array.isArray(dto.paymentIds) ? dto.paymentIds : []);
    if (!ids.length) throw new BadRequestException('Choose the payments or the run to send remittances for.');
    const sent: string[] = []; const noEmail: string[] = [];
    for (const id of ids) {
      const [p] = await this.tenant.query<any>(council, `SELECT p.payment_number, c.name, c.email FROM property.ap_payment p JOIN property.ap_creditor c ON c.id=p.creditor_id WHERE p.id=$1`, [id]);
      if (!p) continue;
      if (!p.email) { noEmail.push(p.name); continue; }
      const html = await this.ap.remittanceHtml(council, id);
      await this.email.sendQueued(council, { to: p.email, subject: `Remittance advice ${p.payment_number}`, html }, { userId: user, logComms: false, dedupeKey: `ap.remittance:${id}` });
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ap_payment SET remittance_sent_at=now() WHERE id=$1`, [id]));
      sent.push(p.payment_number);
    }
    return { sent: sent.length, noEmail };
  }

  /* ---- Importing recurring bills (WP05.23) --------------------------------------- */
  async importBills(council: string, user: string | null, dto: any) {
    const rows = String(dto.content || '').split(/\r?\n/).filter((r) => r.trim());
    if (rows.length < 2) throw new BadRequestException('The file needs a header row and at least one bill.');
    const h = splitCsv(rows[0]).map((x) => x.toLowerCase().replace(/[^a-z]/g, ''));
    const col = (...n: string[]) => h.findIndex((x) => n.includes(x));
    const iCred = col('creditor', 'creditornumber', 'supplier', 'suppliernumber'), iAbn = col('abn'), iRef = col('invoicenumber', 'supplierref', 'invoice', 'reference');
    const iDate = col('invoicedate', 'date'), iDesc = col('description', 'details'), iAmt = col('amount', 'amountexgst', 'net'), iGst = col('gst'), iAcct = col('account', 'accountcode', 'glaccount'), iJob = col('job', 'jobnumber');
    if (iAmt < 0 || (iCred < 0 && iAbn < 0)) throw new BadRequestException('The file needs an amount column and a creditor number or ABN column.');
    const s = await this.settings(council);
    const results: any[] = [];
    for (let r = 1; r < rows.length; r++) {
      const f = splitCsv(rows[r]);
      const line = r + 1;
      try {
        const key = iCred >= 0 ? f[iCred] : '';
        const abn = iAbn >= 0 ? String(f[iAbn] || '').replace(/\s/g, '') : '';
        const [cred] = await this.tenant.query<any>(council, `SELECT id, name FROM property.ap_creditor WHERE ($1 <> '' AND creditor_number=$1) OR ($2 <> '' AND replace(COALESCE(abn,''),' ','')=$2) ORDER BY (creditor_number=$1) DESC LIMIT 1`, [key || '', abn]);
        if (!cred) throw new Error(`no creditor ${key || abn}`);
        const amount = round2(String(f[iAmt]).replace(/[$,]/g, ''));
        if (!(amount > 0)) throw new Error('no amount');
        const gst = iGst >= 0 && f[iGst] !== '' ? round2(String(f[iGst]).replace(/[$,]/g, '')) : null;
        const date = iDate >= 0 ? parseDate(f[iDate]) : today();
        if (!date) throw new Error('the date cannot be read');
        let jobId: string | null = null;
        if (iJob >= 0 && f[iJob]) { const [j] = await this.tenant.query<any>(council, `SELECT id FROM property.job WHERE job_number=$1`, [f[iJob]]).catch(() => [] as any[]); if (!j) throw new Error(`no job ${f[iJob]}`); jobId = j.id; }
        const dtoLine = { description: iDesc >= 0 ? f[iDesc] : 'Imported', amount, taxable: gst == null ? true : gst > 0, gstAmount: gst, expenseAccountCode: iAcct >= 0 && f[iAcct] ? f[iAcct] : undefined, jobId };
        if (dto.preview) { results.push({ line, creditor: cred.name, supplierRef: iRef >= 0 ? f[iRef] : null, amount, gst, ok: true }); continue; }
        const b: any = await this.tenant.withUser(council, user, (c) => this.ap.createInvoiceTx(c, user, { creditorId: cred.id, supplierRef: iRef >= 0 ? f[iRef] : null, invoiceDate: date, description: iDesc >= 0 ? f[iDesc] : 'Imported', lines: [dtoLine], awaitApproval: s.requireBillApproval, checkDuplicate: true, capturedFrom: 'import' }));
        results.push({ line, creditor: cred.name, billNumber: b.billNumber, total: b.total, ok: true });
      } catch (e: any) { results.push({ line, ok: false, reason: String(e?.message || e) }); }
    }
    return { preview: !!dto.preview, loaded: results.filter((x) => x.ok).length, rejected: results.filter((x) => !x.ok).length, results };
  }

  /* ---- Capture (WP05.01) --------------------------------------------------------- */
  /** The text of a PDF's text layer: every content stream, inflated where it is
   *  compressed, with the strings drawn by Tj and TJ joined into lines. A scan
   *  with no text layer gives nothing, and the screen says so. */
  private pdfText(buf: Buffer): string {
    const raw = buf.toString('latin1'); const out: string[] = [];
    const re = /<<([^]*?)>>\s*stream\r?\n([^]*?)\r?\nendstream/g; let m: RegExpExecArray | null;
    while ((m = re.exec(raw))) {
      // Images, fonts and embedded files are not page text; a scanned page's
      // JPEG would otherwise be read as random "strings".
      if (/\/Subtype\s*\/(Image|Type1C|CIDFontType0C|OpenType|XML)|DCTDecode|JPXDecode|CCITTFax|JBIG2|\/Length1/.test(m[1])) continue;
      let body = Buffer.from(m[2], 'latin1');
      if (/FlateDecode/.test(m[1])) { try { body = inflateSync(body); } catch { continue; } }
      const s = body.toString('latin1');
      const lines: string[] = []; let cur = '';
      const tok = /\((?:\\.|[^\\)])*\)|\[[^\]]*\]\s*TJ|T\*|Td|TD|ET|'|"/g; let t: RegExpExecArray | null;
      while ((t = tok.exec(s))) {
        const v = t[0];
        if (v.startsWith('(')) cur += v.slice(1, -1).replace(/\\([nrt\\()])/g, (_x, ch) => ({ n: '\n', r: '', t: ' ', '\\': '\\', '(': '(', ')': ')' } as any)[ch]);
        else if (v.startsWith('[')) cur += (v.match(/\((?:\\.|[^\\)])*\)/g) || []).map((x) => x.slice(1, -1)).join('');
        else if (cur) { lines.push(cur); cur = ''; }
      }
      if (cur) lines.push(cur);
      out.push(lines.join('\n'));
    }
    return out.join('\n');
  }

  async capture(council: string, dto: any) {
    let text = String(dto.text || '');
    let source = 'email';
    let ocr: { confidence: number; ms: number } | null = null;
    if (!text && dto.fileBase64) {
      const buf = Buffer.from(String(dto.fileBase64), 'base64');
      const kind = imageKind(buf);
      if (!kind) throw new BadRequestException('Only a PDF invoice, a scanned image (PNG, JPEG, BMP or WebP), or the text of an emailed invoice, can be read here.');
      if (kind === 'pdf') { text = this.pdfText(buf); source = 'pdf'; }
      // A scan: no text layer, so the page image is read by OCR, here on the
      // council's own server (common/ocr.service.ts).
      if (!text.trim()) {
        const r = await this.ocr.read(buf);
        text = r.text; source = 'ocr'; ocr = { confidence: r.confidence, ms: r.ms };
        if (!text.trim()) return { source, hasText: false, fields: {}, ocr, note: 'No writing could be read from this scan. Enter the invoice details from the image; the file is kept with the bill.' };
      }
    }
    if (!text.trim()) throw new BadRequestException('Paste the invoice text or choose the PDF.');
    const flat = text.replace(/[ \t]+/g, ' ');
    const pick = (re: RegExp) => { const m = flat.match(re); return m ? m[1].trim() : null; };
    const money = (v: string | null) => v == null ? null : round2(v.replace(/[,$\s]/g, ''));
    const abns = [...flat.matchAll(/\b(\d{2}\s?\d{3}\s?\d{3}\s?\d{3})\b/g)].map((m) => m[1].replace(/\s/g, '')).filter(validAbn);
    const [cn] = await this.tenant.query<any>(council, `SELECT name, settings #>> '{rates,notice,abn}' AS abn FROM platform.council ORDER BY created_at LIMIT 1`).catch(() => [] as any[]);
    const ownAbn = String(cn?.abn || '').replace(/\s/g, '');
    const supplierAbn = abns.find((a) => a !== ownAbn) || null;
    const [cred] = supplierAbn ? await this.tenant.query<any>(council, `SELECT id, creditor_number AS "creditorNumber", name FROM property.ap_creditor WHERE replace(COALESCE(abn,''),' ','')=$1 AND status <> 'closed' LIMIT 1`, [supplierAbn]) : [];
    const invoiceNumber = pick(/(?:tax\s+)?invoice\s*(?:no\.?|number|num|#)\s*[:.\-]?\s*([A-Z0-9][A-Z0-9\-\/]{1,30})/i);
    const poNumber = pick(/(?:purchase\s+order|order\s+no\.?|p\.?\s?o\.?)\s*(?:no\.?|number|#)?\s*[:.\-]?\s*([A-Z0-9][A-Z0-9\-]{2,30})/i);
    const [po] = poNumber ? await this.tenant.query<any>(council, `SELECT id, po_number AS "poNumber" FROM property.purchase_order WHERE upper(po_number)=upper($1) OR upper(regexp_replace(po_number,'[^A-Za-z0-9]','','g'))=upper(regexp_replace($1,'[^A-Za-z0-9]','','g')) LIMIT 1`, [poNumber]) : [];
    const dateRaw = pick(/(?:invoice\s+date|date\s+of\s+issue|issue\s+date|date)\s*[:.\-]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|\d{4}-\d{2}-\d{2})/i);
    const total = money(pick(/(?:total\s+amount\s+(?:due|payable)|amount\s+(?:due|payable)|balance\s+due|total\s+(?:inc(?:luding|l\.?)?\s*gst|due|payable))\s*(?:\(inc[^)]*\))?\s*[:.\-]?\s*(?:AUD\s*)?\$?\s*([\d,]+\.\d{2})/i)
      ?? pick(/(?<!sub)(?<!sub\s)\btotal\b\s*(?:\(inc[^)]*\))?\s*[:.\-]?\s*(?:AUD\s*)?\$?\s*([\d,]+\.\d{2})/i));
    const gst = money(pick(/(?:total\s+)?GST(?:\s+amount)?(?:\s+\(10%\))?\s*[:.\-]?\s*\$?\s*([\d,]+\.\d{2})/i));
    const issuedToCouncil = cn?.name ? new RegExp(String(cn.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(flat) || (!!ownAbn && flat.replace(/\s/g, '').includes(ownAbn)) : null;
    return {
      source, hasText: true, ...(dto.keepText ? { text } : {}),
      fields: { supplierAbn, creditor: cred || null, invoiceNumber, poNumber, purchaseOrder: po || null, invoiceDate: dateRaw ? parseDate(dateRaw.replace(/\s+/g, ' ').replace(/ /g, '-')) || parseDate(dateRaw) : null, total, gst, net: total != null && gst != null ? round2(total - gst) : null, issuedToCouncil },
      found: ['supplierAbn', 'invoiceNumber', 'poNumber', 'total', 'gst'].filter((k) => ({ supplierAbn, invoiceNumber, poNumber, total, gst } as any)[k] != null).length,
      ...(ocr ? { ocr, note: ocr.confidence < 70
        ? `This was read from a scan and the engine was only ${ocr.confidence}% sure of the writing. Check every field against the image before saving.`
        : 'This was read from a scan. Check the fields against the image before saving.' } : {}),
    };
  }
}
