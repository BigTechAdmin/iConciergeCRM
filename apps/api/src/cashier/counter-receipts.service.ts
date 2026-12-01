import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RatesService } from '../rates/rates.service';
import { ArService } from '../ar/ar.service';
import { FinanceService } from '../finance/finance.service';
import { EmailService } from '../email/email.service';
import { MessageTemplateService } from '../messaging/message-template.service';
import { GatewayService } from '../payments/gateway.service';
import { hostedFrom } from '../payments/hosted';
import { LinklyService } from '../eftpos/linkly.service';
import { randomUUID } from 'crypto';
import { resolveAccountString } from '../finance/account-string';
import { round2 } from '../common/money';

/* =============================================================================
 * COUNTER RECEIPTS BY RECEIPT TYPE (build 58, Changes for Claude version 18).
 *
 * "Councils have many transactions or receipting codes for ad hoc payments, example:
 *  paying for a new bin. Or paying for a new Certificate over the counter by cash,
 *  cheque, EFTPOS or credit card. The Receipting module must have the ability to
 *  receipt such transactions."
 *
 * RECEIPT TYPES are the council's own list (property.receipt_type): a code, a
 * description, where the money goes (a destination), the ledger account, a default
 * amount and a GST code. Each council keeps its own, and can load a list from a
 * spreadsheet saved as CSV.
 *
 * ONE RECEIPT, SEVERAL LINES, SEVERAL TENDERS. A counter receipt has one or more
 * lines, each a receipting code, and is paid by one or more tenders (cash, cheque,
 * EFTPOS, card, money order) at once. Change is given from cash only.
 *
 * WHERE EACH LINE GOES, by its destination's behaviour:
 *   ledger  Dr bank, Cr the receipting code's account (GST inclusive amounts, so the
 *           GST is split out to the GST account). An account that is not in the
 *           chart of accounts posts to the council's receipting suspense account,
 *           and the line says so, so nothing is ever lost or silently misfiled.
 *   rates   becomes a rates receipt on the assessment (the rates ledger posts it).
 *   debtor  becomes a receivables receipt for the debtor (the debtors ledger posts it).
 * A rates or debtor receipt made this way carries counter_receipt_id, and the
 * cashier's session counts its money once, in the counter receipt's tenders.
 *
 * PRINT AND EMAIL. The staff app prints the receipt on a slip printer (80 mm) or A4;
 * the email is sent through the council's own email settings, and says why when
 * email is not switched on. Both can be done for the same receipt.
 * ========================================================================== */
const TENDERS = ['cash', 'cheque', 'eftpos', 'card', 'money_order'];
const TENDER_LABEL: Record<string, string> = { cash: 'Cash', cheque: 'Cheque', eftpos: 'EFTPOS', card: 'Credit card', money_order: 'Money order', other: 'Other' };
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

@Injectable()
export class CounterReceiptsService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService, private readonly ar: ArService,
    private readonly finance: FinanceService, private readonly email: EmailService, private readonly templates: MessageTemplateService,
    /* Build 59 (Changes v19): a card is taken live through the council's payment gateway, and
       EFTPOS through the PIN pad (Linkly), before the receipt is written. */
    private readonly gateway: GatewayService, private readonly eftpos: LinklyService) {}

  // ===========================================================================
  //  RECEIPT TYPES, DESTINATIONS, GST CODES, SETTINGS
  // ===========================================================================
  types(council: string, q: { all?: string } = {}) {
    return this.tenant.query(council,
      `SELECT t.id, t.code, t.description, t.destination_code AS "destinationCode", d.name AS "destinationName", d.behaviour,
              d.reference_label AS "referenceLabel", t.gl_account AS "glAccount", t.default_amount AS "defaultAmount",
              t.gst_code AS "gstCode", g.name AS "gstName", COALESCE(g.rate, 0) AS "gstRate", t.is_active AS "isActive", t.notes,
              (t.gl_account IS NULL OR EXISTS (SELECT 1 FROM property.gl_account a WHERE a.code = t.gl_account)) AS "accountKnown",
              (SELECT count(*)::int FROM property.counter_receipt_line l WHERE l.receipt_type_id = t.id) AS "timesUsed"
         FROM property.receipt_type t
         LEFT JOIN property.receipt_destination d ON d.code = t.destination_code
         LEFT JOIN property.receipt_gst_code g ON g.code = t.gst_code
        WHERE ($1::boolean OR t.is_active)
        ORDER BY CASE WHEN t.code ~ '^[0-9]+$' THEN lpad(t.code, 12, '0') ELSE t.code END`, [q.all === 'true' || q.all === '1']);
  }

  destinations(council: string) {
    return this.tenant.query(council, `SELECT code, name, behaviour, reference_label AS "referenceLabel", is_active AS "isActive" FROM property.receipt_destination ORDER BY sort_order, code`);
  }
  gstCodes(council: string) {
    return this.tenant.query(council, `SELECT code, name, rate, is_active AS "isActive" FROM property.receipt_gst_code ORDER BY code`);
  }

  async saveType(council: string, user: string | null, dto: any) {
    const code = String(dto.code ?? '').trim();
    const description = String(dto.description ?? '').trim();
    if (!code || code.length > 20) throw new BadRequestException('A receipting code needs a code of up to 20 characters.');
    if (!description || description.length > 120) throw new BadRequestException('A receipting code needs a description of up to 120 characters.');
    const dest = String(dto.destinationCode || 'GL').trim().toUpperCase();
    if (!(await this.tenant.query(council, `SELECT 1 FROM property.receipt_destination WHERE code=$1`, [dest])).length) throw new BadRequestException(`There is no destination ${dest}. Add it under Destinations first.`);
    const gst = dto.gstCode == null || dto.gstCode === '' ? null : String(dto.gstCode).trim();
    if (gst && !(await this.tenant.query(council, `SELECT 1 FROM property.receipt_gst_code WHERE code=$1`, [gst])).length) throw new BadRequestException(`There is no GST code ${gst}. Add it under GST codes first.`);
    const def = dto.defaultAmount == null || dto.defaultAmount === '' ? null : round2(Number(dto.defaultAmount));
    if (def != null && !(def >= 0)) throw new BadRequestException('The default amount cannot be negative.');
    const gl = dto.glAccount == null || String(dto.glAccount).trim() === '' ? null : String(dto.glAccount).trim();
    return this.tenant.withUser(council, user, async (c) => {
      const clash = (await c.query(`SELECT id FROM property.receipt_type WHERE code=$1 AND ($2::uuid IS NULL OR id<>$2)`, [code, dto.id || null])).rows[0];
      if (clash) throw new BadRequestException(`Receipting code ${code} already exists. Each code is used once.`);
      const r = dto.id
        ? await c.query(`UPDATE property.receipt_type SET code=$2, description=$3, destination_code=$4, gl_account=$5, default_amount=$6, gst_code=$7, is_active=$8, notes=$9, updated_by=$10, updated_at=now() WHERE id=$1 RETURNING id`,
          [dto.id, code, description, dest, gl, def, gst, dto.isActive !== false, dto.notes || null, user])
        : await c.query(`INSERT INTO property.receipt_type (code, description, destination_code, gl_account, default_amount, gst_code, is_active, notes, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`,
          [code, description, dest, gl, def, gst, dto.isActive !== false, dto.notes || null, user]);
      if (!r.rowCount) throw new NotFoundException('That receipting code is not on the list.');
      return { id: r.rows[0].id };
    });
  }

  async saveDestination(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toUpperCase(), name = String(dto.name || '').trim();
    if (!/^[A-Z0-9]{1,6}$/.test(code)) throw new BadRequestException('A destination code is up to six letters or numbers.');
    if (!name) throw new BadRequestException('Give the destination a name.');
    const behaviour = ['ledger', 'rates', 'debtor'].includes(dto.behaviour) ? dto.behaviour : 'ledger';
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.receipt_destination (code, name, behaviour, reference_label, is_active) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, behaviour=EXCLUDED.behaviour, reference_label=EXCLUDED.reference_label, is_active=EXCLUDED.is_active`,
      [code, name, behaviour, dto.referenceLabel || null, dto.isActive !== false]));
    return this.destinations(council);
  }

  async saveGstCode(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim(), name = String(dto.name || '').trim(), rate = Number(dto.rate);
    if (!code || code.length > 10) throw new BadRequestException('A GST code is up to ten characters.');
    if (!name) throw new BadRequestException('Say what the GST code means.');
    if (!(rate >= 0 && rate < 100)) throw new BadRequestException('The GST rate is a percentage from 0 to under 100.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.receipt_gst_code (code, name, rate, is_active) VALUES ($1,$2,$3,$4)
       ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, rate=EXCLUDED.rate, is_active=EXCLUDED.is_active`, [code, name, rate, dto.isActive !== false]));
    return this.gstCodes(council);
  }

  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT default_format AS "defaultFormat", print_by_default AS "printByDefault", email_by_default AS "emailByDefault",
              bank_account_code AS "bankAccountCode", gst_account_code AS "gstAccountCode", suspense_account_code AS "suspenseAccountCode", receipt_footer AS "receiptFooter"
         FROM property.receipting_settings WHERE id=1`);
    return s || { defaultFormat: 'slip', printByDefault: true, emailByDefault: false, bankAccountCode: '1100', gstAccountCode: '2200', suspenseAccountCode: '4400', receiptFooter: null };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const fmt = dto.defaultFormat === 'a4' ? 'a4' : 'slip';
    for (const k of ['bankAccountCode', 'gstAccountCode', 'suspenseAccountCode']) {
      const v = String(dto[k] || '').trim();
      if (!v) throw new BadRequestException('Choose the bank, GST and suspense accounts.');
      if (!(await this.tenant.query(council, `SELECT 1 FROM property.gl_account WHERE code=$1`, [v])).length) throw new BadRequestException(`Account ${v} is not in the chart of accounts.`);
    }
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.receipting_settings (id, default_format, print_by_default, email_by_default, bank_account_code, gst_account_code, suspense_account_code, receipt_footer, updated_by, updated_at)
       VALUES (1,$1,$2,$3,$4,$5,$6,$7,$8,now())
       ON CONFLICT (id) DO UPDATE SET default_format=EXCLUDED.default_format, print_by_default=EXCLUDED.print_by_default, email_by_default=EXCLUDED.email_by_default,
         bank_account_code=EXCLUDED.bank_account_code, gst_account_code=EXCLUDED.gst_account_code, suspense_account_code=EXCLUDED.suspense_account_code,
         receipt_footer=EXCLUDED.receipt_footer, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [fmt, dto.printByDefault !== false, !!dto.emailByDefault, String(dto.bankAccountCode).trim(), String(dto.gstAccountCode).trim(), String(dto.suspenseAccountCode).trim(), dto.receiptFooter ? String(dto.receiptFooter).slice(0, 400) : null, user]));
    return this.settings(council);
  }

  /** Load receipting codes from CSV text (the council's spreadsheet saved as CSV).
   *  Columns are found by their heading: ReceiptType, ReceiptTypeDescription,
   *  DestinationModule, GL Number, DefaultAmount, GSTCode. NULL means empty. A code
   *  already on the list is updated; nothing is removed. Destinations and GST codes
   *  the list names and the council does not have yet are added, for the council to
   *  name properly afterwards. */
  async importTypes(council: string, user: string | null, dto: any) {
    const text = String(dto?.csv || '');
    if (!text.trim()) throw new BadRequestException('Choose the CSV file to load.');
    const rows = parseCsv(text);
    if (rows.length < 2) throw new BadRequestException('The file has no rows under its headings.');
    const head = rows[0].map((h) => h.replace(/^﻿/, '').trim().toLowerCase().replace(/[^a-z]/g, ''));
    const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
    const ix = { code: col('receipttype', 'code', 'receipttypecode'), desc: col('receipttypedescription', 'description'), dest: col('destinationmodule', 'destination'),
      gl: col('glnumber', 'glaccount', 'account'), def: col('defaultamount', 'amount'), gst: col('gstcode', 'gst') };
    if (ix.code < 0 || ix.desc < 0) throw new BadRequestException('The file needs a ReceiptType column and a ReceiptTypeDescription column.');
    const clean = (v: any) => { const s = String(v ?? '').trim(); return !s || s.toUpperCase() === 'NULL' ? null : s; };
    let added = 0, updated = 0, inactive = 0; const problems: string[] = [];
    await this.tenant.withUser(council, user, async (c) => {
      for (let i = 1; i < rows.length; i++) {
        const r = rows[i]; if (!r.some((x) => String(x).trim())) continue;
        const code = clean(r[ix.code]); const desc = clean(r[ix.desc]);
        if (!code || !desc) { problems.push(`Row ${i + 1}: no code or description, skipped.`); continue; }
        const dest = (clean(ix.dest >= 0 ? r[ix.dest] : null) || 'GL').toUpperCase().slice(0, 6);
        const gst = clean(ix.gst >= 0 ? r[ix.gst] : null);
        const defRaw = clean(ix.def >= 0 ? r[ix.def] : null); const def = defRaw == null ? null : Number(defRaw);
        if (def != null && !(def >= 0)) { problems.push(`Row ${i + 1}: default amount ${defRaw} is not a number, left empty.`); }
        await c.query(`INSERT INTO property.receipt_destination (code, name, behaviour, sort_order) VALUES ($1, $1, 'ledger', 500) ON CONFLICT (code) DO NOTHING`, [dest]);
        if (gst) await c.query(`INSERT INTO property.receipt_gst_code (code, name, rate) VALUES ($1, 'GST code ' || $1, 0) ON CONFLICT (code) DO NOTHING`, [gst.slice(0, 10)]);
        const active = !/do not use|duplicate|duplcate/i.test(desc);
        if (!active) inactive++;
        const res = await c.query(
          `INSERT INTO property.receipt_type (code, description, destination_code, gl_account, default_amount, gst_code, is_active, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)
           ON CONFLICT (code) DO UPDATE SET description=EXCLUDED.description, destination_code=EXCLUDED.destination_code, gl_account=EXCLUDED.gl_account,
             default_amount=EXCLUDED.default_amount, gst_code=EXCLUDED.gst_code, is_active=EXCLUDED.is_active, updated_by=EXCLUDED.updated_by, updated_at=now()
           RETURNING (xmax = 0) AS inserted`,
          [code.slice(0, 20), desc.slice(0, 120), dest, clean(ix.gl >= 0 ? r[ix.gl] : null), def != null && def >= 0 ? round2(def) : null, gst ? gst.slice(0, 10) : null, active, user]);
        if (res.rows[0]?.inserted) added++; else updated++;
      }
    });
    return { added, updated, markedNotInUse: inactive, problems: problems.slice(0, 50) };
  }

  /** Build 59 (Changes v19): delete, or change, any or all receipting codes at once.
   *  A code already used on a receipt cannot be deleted (the receipt has to keep
   *  saying what it was for), so it is marked not in use instead, and said so. */
  async bulkTypes(council: string, user: string | null, dto: any) {
    const ids: string[] = Array.isArray(dto?.ids) ? dto.ids.map(String).filter((x: string) => /^[0-9a-f-]{36}$/i.test(x)) : [];
    const action = String(dto?.action || '');
    if (!ids.length) throw new BadRequestException('Choose the receipting codes first.');
    if (!['delete', 'activate', 'deactivate', 'set'].includes(action)) throw new BadRequestException('Choose what to do with them.');
    return this.tenant.withUser(council, user, async (c) => {
      if (action === 'delete') {
        const used = (await c.query(`SELECT t.id, t.code FROM property.receipt_type t WHERE t.id = ANY($1::uuid[]) AND EXISTS (SELECT 1 FROM property.counter_receipt_line l WHERE l.receipt_type_id=t.id)`, [ids])).rows;
        const usedIds = used.map((u: any) => u.id);
        const del = await c.query(`DELETE FROM property.receipt_type WHERE id = ANY($1::uuid[]) AND NOT (id = ANY($2::uuid[]))`, [ids, usedIds]);
        if (usedIds.length) await c.query(`UPDATE property.receipt_type SET is_active=false, updated_by=$2, updated_at=now() WHERE id = ANY($1::uuid[])`, [usedIds, user]);
        return { deleted: del.rowCount || 0, keptNotInUse: used.map((u: any) => u.code) };
      }
      if (action === 'activate' || action === 'deactivate') {
        const r = await c.query(`UPDATE property.receipt_type SET is_active=$2, updated_by=$3, updated_at=now() WHERE id = ANY($1::uuid[])`, [ids, action === 'activate', user]);
        return { changed: r.rowCount || 0 };
      }
      const set = dto?.set || {};
      const parts: string[] = []; const vals: any[] = [ids, user];
      const add = (col: string, v: any) => { vals.push(v); parts.push(`${col}=$${vals.length}`); };
      if (set.destinationCode) {
        const d = String(set.destinationCode).toUpperCase();
        if (!(await c.query(`SELECT 1 FROM property.receipt_destination WHERE code=$1`, [d])).rowCount) throw new BadRequestException(`There is no destination ${d}.`);
        add('destination_code', d);
      }
      if (set.gstCode !== undefined && set.gstCode !== '') {
        if (set.gstCode !== null && !(await c.query(`SELECT 1 FROM property.receipt_gst_code WHERE code=$1`, [String(set.gstCode)])).rowCount) throw new BadRequestException(`There is no GST code ${set.gstCode}.`);
        add('gst_code', set.gstCode === null ? null : String(set.gstCode));
      }
      if (set.glAccount !== undefined && set.glAccount !== '') add('gl_account', String(set.glAccount).trim() || null);
      if (set.defaultAmount !== undefined && set.defaultAmount !== '') {
        const v = set.defaultAmount === null ? null : round2(Number(set.defaultAmount));
        if (v != null && !(v >= 0)) throw new BadRequestException('The default amount cannot be negative.');
        add('default_amount', v);
      }
      if (!parts.length) throw new BadRequestException('Say what to change on the chosen codes.');
      const r = await c.query(`UPDATE property.receipt_type SET ${parts.join(', ')}, updated_by=$2, updated_at=now() WHERE id = ANY($1::uuid[])`, vals);
      return { changed: r.rowCount || 0 };
    });
  }

  removeType(council: string, user: string | null, id: string) { return this.bulkTypes(council, user, { ids: [id], action: 'delete' }); }

  /** Build 59 (Changes v19): every payment taken on a day, at every counter and by every
   *  channel, with the totals by cashier and by tender. With a cashier chosen, theirs only. */
  async paymentsTaken(council: string, q: any) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(q?.date || '') ? q.date : new Date().toISOString().slice(0, 10);
    const rows = (await this.enquiry(council, { from: date, to: date })).filter((r: any) => r.status !== 'reversed' && r.status !== 'declined' && !r.partOf);
    const cashier = String(q?.cashier || '').trim();
    const shown = cashier ? rows.filter((r: any) => (r.cashier || 'Online and other channels') === cashier) : rows;
    const byCashier = new Map<string, { cashier: string; receipts: number; amount: number }>();
    const byTender = new Map<string, number>();
    for (const r of shown) {
      const who = r.cashier || 'Online and other channels';
      const b = byCashier.get(who) || { cashier: who, receipts: 0, amount: 0 };
      b.receipts++; b.amount = round2(b.amount + Number(r.amount)); byCashier.set(who, b);
      const t = String(r.tender || 'other').includes(',') ? 'split' : String(r.tender || 'other');
      byTender.set(t, round2((byTender.get(t) || 0) + Number(r.amount)));
    }
    const cashiers = [...new Set(rows.map((r: any) => r.cashier || 'Online and other channels'))].sort();
    return { date, cashier: cashier || null, cashiers, rows: shown, byCashier: [...byCashier.values()].sort((a, b) => a.cashier.localeCompare(b.cashier)),
      byTender: [...byTender.entries()].map(([tender, amount]) => ({ tender, label: tender === 'split' ? 'More than one way' : (TENDER_LABEL[tender] || tender), amount })),
      total: round2(shown.reduce((a: number, r: any) => a + Number(r.amount), 0)), receipts: shown.length };
  }

  // ===========================================================================
  //  TAKE A COUNTER RECEIPT
  // ===========================================================================
  private async resolvePosting(c: any, gl: string | null, suspense: string): Promise<{ line: any; posted: string; known: boolean }> {
    const t = String(gl || '').trim();
    if (t) {
      const a = (await c.query(`SELECT code FROM property.gl_account WHERE code=$1`, [t])).rows[0];
      if (a) return { line: { accountCode: t }, posted: t, known: true };
      if (/^[^-\s]+-[^-\s]+/.test(t)) {
        try { const r = await resolveAccountString(c, t); return { line: { accountString: t }, posted: r.text, known: true }; } catch { /* fall through to suspense */ }
      }
    }
    return { line: { accountCode: suspense }, posted: suspense, known: false };
  }

  async create(council: string, user: string | null, dto: any) {
    if (!user) throw new BadRequestException('Sign in to take a receipt.');
    const rawLines: any[] = Array.isArray(dto?.lines) ? dto.lines : [];
    const rawTenders: any[] = Array.isArray(dto?.tenders) ? dto.tenders : [];
    if (!rawLines.length) throw new BadRequestException('Add at least one receipting code to the receipt.');
    if (rawLines.length > 50) throw new BadRequestException('A receipt has at most 50 lines.');
    const settings = await this.settings(council);
    /* Build 59 (Changes v19): who paid is a customer record, always. */
    const [cust] = dto.customerId ? await this.tenant.query<any>(council, `SELECT id, full_name, email FROM property.customer WHERE id::text=$1`, [String(dto.customerId)]) : [];
    if (!cust) throw new BadRequestException('Choose who is paying: find their customer record, or add them as a new customer.');
    dto.payerName = cust.full_name || dto.payerName;
    if (!String(dto.payerEmail || '').trim() && dto.email && cust.email) dto.payerEmail = cust.email;
    const payerEmail = String(dto.payerEmail || '').trim();
    if (payerEmail && !isEmail(payerEmail)) throw new BadRequestException('The email address does not look right.');
    if (dto.email && !payerEmail) throw new BadRequestException('Enter the email address to send the receipt to, or untick Email.');

    /* Every line is checked before anything is written, so a receipt never stops half way. */
    const lines: any[] = [];
    for (const [i, l] of rawLines.entries()) {
      const [t] = await this.tenant.query<any>(council,
        `SELECT t.id, t.code, t.description, t.destination_code, t.gl_account, t.gst_code, t.is_active, d.behaviour, COALESCE(g.rate, 0) AS rate
           FROM property.receipt_type t LEFT JOIN property.receipt_destination d ON d.code=t.destination_code LEFT JOIN property.receipt_gst_code g ON g.code=t.gst_code
          WHERE t.id::text=$1 OR t.code=$1`, [String(l.receiptTypeId || l.receiptTypeCode || '')]);
      if (!t) throw new BadRequestException(`Line ${i + 1}: choose a receipting code.`);
      if (!t.is_active) throw new BadRequestException(`Line ${i + 1}: receipting code ${t.code} ${t.description} is not in use.`);
      const qty = l.quantity == null || l.quantity === '' ? 1 : Number(l.quantity);
      if (!(qty > 0) || qty > 100000) throw new BadRequestException(`Line ${i + 1}: the quantity must be more than nothing.`);
      const unit = l.unitAmount != null && l.unitAmount !== '' ? round2(Number(l.unitAmount)) : null;
      const amount = round2(l.amount != null && l.amount !== '' ? Number(l.amount) : (unit ?? 0) * qty);
      if (!(amount > 0)) throw new BadRequestException(`Line ${i + 1}: enter an amount for ${t.description}.`);
      /* The counter may give the assessment or debtor number instead of picking the record. */
      if (t.behaviour === 'rates' && !l.assessmentId && l.assessmentNumber) l.assessmentId = (await this.tenant.query<any>(council, `SELECT id FROM property.rate_assessment WHERE assessment_number::text=$1`, [String(l.assessmentNumber).trim()]))[0]?.id || null;
      if (t.behaviour === 'debtor' && !l.debtorId && l.debtorNumber) l.debtorId = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE debtor_number::text=$1`, [String(l.debtorNumber).trim()]))[0]?.id || null;
      if (t.behaviour === 'rates') {
        if (!l.assessmentId || !(await this.tenant.query(council, `SELECT 1 FROM property.rate_assessment WHERE id::text=$1`, [l.assessmentId])).length) throw new BadRequestException(`Line ${i + 1}: choose the assessment this rates payment is for.`);
      } else if (t.behaviour === 'debtor') {
        if (!l.debtorId || !(await this.tenant.query(council, `SELECT 1 FROM property.ar_debtor WHERE id::text=$1`, [l.debtorId])).length) throw new BadRequestException(`Line ${i + 1}: choose the debtor this payment is for.`);
        if (l.invoiceId && !(await this.tenant.query(council, `SELECT 1 FROM property.ar_invoice WHERE id::text=$1 AND debtor_id::text=$2 AND status<>'cancelled'`, [l.invoiceId, l.debtorId])).length) throw new BadRequestException(`Line ${i + 1}: that invoice is not the debtor's.`);
      }
      const rate = Number(t.rate) || 0;
      const gstAmount = t.behaviour === 'ledger' && rate > 0 ? round2(amount * rate / (100 + rate)) : 0;
      lines.push({ t, qty, unit: unit ?? round2(amount / qty), amount, gstAmount, reference: String(l.reference || '').trim().slice(0, 80) || null,
        description: String(l.description || '').trim().slice(0, 200) || t.description, assessmentId: l.assessmentId || null, debtorId: l.debtorId || null, invoiceId: l.invoiceId || null });
    }
    const total = round2(lines.reduce((a, l) => a + l.amount, 0));

    const tenders: any[] = [];
    for (const [i, x] of rawTenders.entries()) {
      const tender = String(x.tender || '').toLowerCase();
      if (!TENDERS.includes(tender)) throw new BadRequestException(`Payment ${i + 1}: choose cash, cheque, EFTPOS, credit card or money order.`);
      const amount = round2(Number(x.amount));
      if (!(amount > 0)) continue;
      if (tender === 'cheque' && !String(x.chequeNumber || '').trim()) throw new BadRequestException('Enter the cheque number, so the cheque can be found at banking.');
      const last4 = String(x.cardLast4 || '').replace(/\D/g, '');
      if (last4 && last4.length !== 4) throw new BadRequestException('Enter only the last four digits of the card.');
      tenders.push({ tender, amount, chequeNumber: String(x.chequeNumber || '').trim().slice(0, 30) || null, drawer: String(x.drawer || '').trim().slice(0, 80) || null,
        bsb: String(x.bankBsb || x.bsb || '').trim().slice(0, 10) || null, last4: last4 || null, reference: String(x.reference || '').trim().slice(0, 60) || null,
        raw: x, eftposTransactionId: x.eftposTransactionId || null, how: null as string | null, auth: null as any });
    }
    if (tenders.filter((x) => x.tender === 'card').length > 1) throw new BadRequestException('Take one credit card payment per receipt. For two cards, take two receipts.');
    if (!tenders.length) throw new BadRequestException('Say how the customer paid: add at least one payment.');
    const tendered = round2(tenders.reduce((a, x) => a + x.amount, 0));
    const cash = round2(tenders.filter((x) => x.tender === 'cash').reduce((a, x) => a + x.amount, 0));
    const nonCash = round2(tendered - cash);
    if (tendered + 0.001 < total) throw new BadRequestException(`The payments add up to ${money(tendered)}, less than the ${money(total)} on the receipt.`);
    if (nonCash > total + 0.001) throw new BadRequestException(`Cheque, EFTPOS, card and money order payments add up to ${money(nonCash)}, more than the ${money(total)} on the receipt. Change is only given from cash.`);
    const change = round2(tendered - total);

    const tenderForLinked = new Set(tenders.map((x) => x.tender)).size === 1 ? tenders[0].tender : 'other';
    const receiptId = randomUUID();
    /* EFTPOS: a payment approved on the PIN pad is checked for its amount before
       anything is written; one keyed on a separate terminal is recorded as such. */
    for (const x of tenders.filter((t) => t.tender === 'eftpos')) {
      if (x.eftposTransactionId) await this.eftpos.checkClaimable(council, x.eftposTransactionId, x.amount);
      else x.how = 'separate terminal';
    }
    /* A CARD IS TAKEN LIVE. The gateway is asked last, once everything else has been
       checked, so a refusal for any other reason never charges the card. A decline is
       said plainly and nothing is written. */
    const card = tenders.find((t) => t.tender === 'card');
    if (card) {
      const r = card.raw || {};
      const hosted = hostedFrom(r);
      const pan = String(r.cardNumber || '').replace(/\D/g, '');
      if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter the card details, or press Take the card payment to use the bank\'s page.');
      const auth = await this.gateway.authoriseCard(council, {
        gatewayCode: r.gatewayCode || undefined, amount: card.amount, cardNumber: pan, ...hosted, cvn: r.cvn,
        expiryMonth: r.expiryMonth, expiryYear: r.expiryYear, cardHolder: r.cardHolder || dto.payerName || null,
        crn: `CR-${receiptId.slice(0, 8)}`, reference: `CR-${receiptId.slice(0, 8)}`,
      } as any);
      if (!auth.approved) throw new BadRequestException(`The card was declined: ${auth.responseText || 'declined'}. Nothing was receipted.`);
      card.auth = auth; card.last4 = auth.cardLast4 || card.last4; card.how = auth.mode === 'live' ? 'gateway' : 'gateway (test mode)';
    }
    const out = await this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('COUNTER_RECEIPT_NUMBER') AS v`)).rows[0].v;
      const sid = (await c.query(`SELECT property.cashier_session_for_current_user() AS s`)).rows[0]?.s || null;
      const loc = sid ? (await c.query(`SELECT location_id FROM property.cashier_session WHERE id=$1`, [sid])).rows[0]?.location_id : null;
      const gstTotal = round2(lines.reduce((a, l) => a + l.gstAmount, 0));
      const rec = (await c.query(
        `INSERT INTO property.counter_receipt (id, receipt_number, cashier_session_id, location_id, customer_id, payer_name, payer_email, total, gst_total, tendered_total, change_given, notes, created_by)
         VALUES ($13,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id, receipt_date`,
        [num, sid, loc, dto.customerId || null, String(dto.payerName || '').trim().slice(0, 120) || null, payerEmail || null, total, gstTotal, tendered, change, String(dto.notes || '').trim().slice(0, 500) || null, user, receiptId])).rows[0];
      /* The ledger lines in one journal: Dr bank, Cr each account net of GST, Cr GST. */
      const jl: any[] = []; let ledgerGross = 0, ledgerGst = 0;
      for (const [i, l] of lines.entries()) {
        let posted: string | null = null;
        if (l.t.behaviour === 'ledger') {
          const p = await this.resolvePosting(c, l.t.gl_account, settings.suspenseAccountCode);
          posted = p.known ? p.posted : `${p.posted} (suspense: ${l.t.gl_account || 'no account on the receipting code'})`;
          jl.push({ ...p.line, debit: 0, credit: round2(l.amount - l.gstAmount), narration: `${l.t.code} ${l.description}${l.reference ? ` ${l.reference}` : ''}`.slice(0, 200) });
          ledgerGross = round2(ledgerGross + l.amount); ledgerGst = round2(ledgerGst + l.gstAmount);
        }
        l.posted = posted;
        await c.query(
          `INSERT INTO property.counter_receipt_line (receipt_id, line_no, receipt_type_id, receipt_type_code, description, reference, quantity, unit_amount, amount, gst_amount, gst_code, destination_code, gl_account, posted_account, assessment_id, debtor_id, invoice_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [rec.id, i + 1, l.t.id, l.t.code, l.description, l.reference, l.qty, l.unit, l.amount, l.gstAmount, l.t.gst_code, l.t.destination_code, l.t.gl_account, posted, l.assessmentId, l.debtorId, l.invoiceId]);
      }
      for (const x of tenders) {
        if (x.eftposTransactionId) x.reference = await this.eftpos.claim(council, user, x.eftposTransactionId, x.amount, receiptId);
        await c.query(`INSERT INTO property.counter_receipt_tender (receipt_id, tender, amount, cheque_number, drawer, bank_bsb, card_last4, reference, gateway_code, auth_code, bank_receipt, bank_trans_no, card_type, eftpos_transaction_id, how)
                       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [rec.id, x.tender, x.amount, x.chequeNumber, x.drawer, x.bsb, x.last4, x.reference, x.auth?.gatewayCode || null, x.auth?.authCode || null, x.auth?.bankReceipt || null,
           x.auth?.bankTransNo || null, x.auth?.cardType || null, x.eftposTransactionId || null, x.how]);
      }
      if (ledgerGross > 0) {
        const lines2 = [{ accountCode: settings.bankAccountCode, debit: ledgerGross, credit: 0 }, ...jl, ...(ledgerGst > 0 ? [{ accountCode: settings.gstAccountCode, debit: 0, credit: ledgerGst }] : [])];
        const j = await this.finance.postSubledgerJournal(c, user, { narration: `Counter receipt ${num}${dto.payerName ? ` from ${String(dto.payerName).slice(0, 60)}` : ''}`, source: 'counter_receipt', lines: lines2 });
        if (j?.id) await c.query(`UPDATE property.counter_receipt SET gl_journal_id=$2 WHERE id=$1`, [rec.id, j.id]);
      }
      return { id: rec.id as string, receiptNumber: num as string, sessionId: sid as string | null };
    });

    /* Rates and debtor lines become receipts in their own ledgers, which post them. */
    const linkProblems: string[] = [];
    for (const [i, l] of lines.entries()) {
      if (l.t.behaviour === 'ledger') continue;
      try {
        let r: any;
        if (l.t.behaviour === 'rates') {
          r = await this.rates.createReceipt(council, user, { assessmentId: l.assessmentId, amount: l.amount, tenderType: tenderForLinked, reference: out.receiptNumber, notes: `Counter receipt ${out.receiptNumber}, ${l.t.code} ${l.description}`.slice(0, 200) });
          await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.rate_receipt SET counter_receipt_id=$2, counter_transaction=$2, cashier_session_id=COALESCE($3, cashier_session_id) WHERE id=$1`, [r.id, out.id, out.sessionId]));
        } else {
          r = await this.ar.createReceipt(council, user, { debtorId: l.debtorId, amount: l.amount, method: tenderForLinked, reference: out.receiptNumber, allocations: l.invoiceId ? [{ invoiceId: l.invoiceId, amount: l.amount }] : undefined });
          await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ar_transaction SET counter_receipt_id=$2, counter_transaction=$2, cashier_session_id=COALESCE($3, cashier_session_id) WHERE id=$1`, [r.id, out.id, out.sessionId]));
        }
        await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.counter_receipt_line SET linked_receipt_number=$3 WHERE receipt_id=$1 AND line_no=$2`, [out.id, i + 1, r.receiptNumber]));
      } catch (e: any) {
        linkProblems.push(`Line ${i + 1} (${l.t.description}) could not be receipted in ${l.t.behaviour === 'rates' ? 'rates' : 'receivables'}: ${e?.message || e}. Receipt it there by hand against ${out.receiptNumber}.`);
      }
    }
    let emailed: any = null;
    if (dto.email && payerEmail) emailed = await this.sendEmail(council, user, out.id, payerEmail).catch((e: any) => ({ sent: false, reason: String(e?.message || e) }));
    const receipt = await this.get(council, out.id);
    return { ...receipt, change, emailed, problems: linkProblems };
  }

  async get(council: string, id: string) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT r.id, r.receipt_number AS "receiptNumber", r.receipt_date AS "receiptDate", r.created_at AS "createdAt", r.payer_name AS "payerName", r.payer_email AS "payerEmail",
              r.customer_id AS "customerId", r.total, r.gst_total AS "gstTotal", r.tendered_total AS "tendered", r.change_given AS "change", r.status, r.notes,
              r.emailed_to AS "emailedTo", r.emailed_at AS "emailedAt", r.print_count AS "printCount", r.reversed_at AS "reversedAt", r.reversal_reason AS "reversalReason",
              u.display_name AS cashier, l.name AS location, s.status AS "sessionStatus"
         FROM property.counter_receipt r LEFT JOIN platform.app_user u ON u.id=r.created_by LEFT JOIN property.cashier_location l ON l.id=r.location_id
         LEFT JOIN property.cashier_session s ON s.id=r.cashier_session_id
        WHERE r.id::text=$1 OR r.receipt_number=$1`, [id]);
    if (!r) throw new NotFoundException('There is no such counter receipt.');
    const lines = await this.tenant.query(council,
      `SELECT line_no AS "lineNo", receipt_type_code AS "receiptTypeCode", description, reference, quantity, unit_amount AS "unitAmount", amount, gst_amount AS "gstAmount",
              destination_code AS "destinationCode", gl_account AS "glAccount", posted_account AS "postedAccount", linked_receipt_number AS "linkedReceiptNumber"
         FROM property.counter_receipt_line WHERE receipt_id=$1 ORDER BY line_no`, [r.id]);
    const tenders = await this.tenant.query(council,
      `SELECT tender, amount, cheque_number AS "chequeNumber", drawer, bank_bsb AS "bankBsb", card_last4 AS "cardLast4", reference,
              card_type AS "cardType", auth_code AS "authCode", bank_receipt AS "bankReceipt", gateway_code AS "gatewayCode", how
         FROM property.counter_receipt_tender WHERE receipt_id=$1 ORDER BY tender, amount DESC`, [r.id]);
    const [cn] = await this.tenant.query<any>(council, `SELECT name, settings #>> '{rates,notice,abn}' AS abn FROM platform.council ORDER BY created_at LIMIT 1`).catch(() => [] as any[]);
    const st = await this.settings(council);
    return { ...r, lines, tenders, council: { name: cn?.name || '', abn: cn?.abn || '' }, footer: st.receiptFooter || null, defaultFormat: st.defaultFormat };
  }

  async markPrinted(council: string, user: string | null, id: string) {
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.counter_receipt SET print_count=print_count+1, last_printed_at=now() WHERE id::text=$1`, [id]));
    return { printed: true };
  }

  receiptHtml(r: any): string {
    const rows = r.lines.map((l: any) => `<tr><td>${esc(l.receiptTypeCode)} ${esc(l.description)}${l.reference ? `<br><small>${esc(l.reference)}</small>` : ''}${Number(l.quantity) !== 1 ? `<br><small>${Number(l.quantity)} x ${money(l.unitAmount)}</small>` : ''}</td><td style="text-align:right">${money(l.amount)}</td></tr>`).join('');
    const tenders = r.tenders.map((t: any) => `<tr><td>${esc(TENDER_LABEL[t.tender] || t.tender)}${t.chequeNumber ? ` ${esc(t.chequeNumber)}` : ''}${t.cardLast4 ? ` ending ${esc(t.cardLast4)}` : ''}</td><td style="text-align:right">${money(t.amount)}</td></tr>`).join('');
    return `<!doctype html><html><body style="font-family:Arial,sans-serif;font-size:14px;color:#1f2933">
<div style="max-width:520px;margin:0 auto">
<h2 style="margin:0 0 4px">${esc(r.council?.name || 'Council')}</h2>${r.council?.abn ? `<div>ABN ${esc(r.council.abn)}</div>` : ''}
<h3 style="margin:16px 0 4px">Tax invoice and receipt ${esc(r.receiptNumber)}</h3>
<div>${esc(new Date(r.createdAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' }))}${r.payerName ? `<br>Received from ${esc(r.payerName)}` : ''}</div>
<table style="width:100%;border-collapse:collapse;margin-top:12px">${rows}
<tr><td style="border-top:1px solid #999;font-weight:bold">Total</td><td style="border-top:1px solid #999;text-align:right;font-weight:bold">${money(r.total)}</td></tr>
<tr><td>GST included</td><td style="text-align:right">${money(r.gstTotal)}</td></tr></table>
<table style="width:100%;border-collapse:collapse;margin-top:12px">${tenders}${Number(r.change) > 0 ? `<tr><td>Change</td><td style="text-align:right">${money(r.change)}</td></tr>` : ''}</table>
${r.status === 'reversed' ? '<p style="font-weight:bold">This receipt has been reversed.</p>' : ''}
${r.footer ? `<p style="margin-top:16px">${esc(r.footer)}</p>` : ''}
<p style="margin-top:16px;color:#555">Thank you for your payment.</p></div></body></html>`;
  }

  async sendEmail(council: string, user: string | null, id: string, to?: string) {
    const r = await this.get(council, id);
    const addr = String(to || r.payerEmail || '').trim();
    if (!addr || !isEmail(addr)) throw new BadRequestException('Enter the email address to send the receipt to.');
    /* The council can write the words around the receipt (Message Templates, event
       receipting.receipt_sent); the receipt itself is always appended as it was issued. */
    const doc = this.receiptHtml(r);
    const t = await this.templates.render(council, 'receipting.receipt_sent',
      { receiptNumber: r.receiptNumber, total: money(r.total), payerName: r.payerName || '', message: '' }, { appendHtml: doc }).catch(() => null);
    const res: any = await this.email.send(council, { to: addr, subject: t ? t.subject : `Receipt ${r.receiptNumber} from ${r.council?.name || 'the council'}`, html: t ? t.html : doc }, { userId: user, logComms: !!r.customerId, commsKind: 'receipt' });
    if (res?.sent === false) return { sent: false, reason: res.reason || 'Email is not switched on for this council.' };
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.counter_receipt SET emailed_to=$2, emailed_at=now() WHERE id=$1`, [r.id, addr]));
    return { sent: true, to: addr };
  }

  /** Reverse a counter receipt taken in error. The ledger journal is reversed and a
   *  rates receipt it made is reversed too. A debtor receipt is not undone from here,
   *  because the allocation to invoices has to be taken back in Receivables first. */
  async reverse(council: string, user: string | null, id: string, dto: any) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('Say why the receipt is being reversed.');
    const r = await this.get(council, id);
    if (r.status === 'reversed') throw new BadRequestException('This receipt is already reversed.');
    const debtorDest = new Set((await this.tenant.query<any>(council, `SELECT code FROM property.receipt_destination WHERE behaviour='debtor'`)).map((d) => d.code));
    if (r.lines.some((l: any) => l.linkedReceiptNumber && debtorDest.has(l.destinationCode)))
      throw new BadRequestException('This receipt paid a debtor. Take the debtor receipt\'s allocation back on Apply Receipts and reverse it in Receivables, then reverse this receipt.');
    await this.tenant.withUser(council, user, async (c) => {
      const j = (await c.query(`SELECT gl_journal_id FROM property.counter_receipt WHERE id=$1 FOR UPDATE`, [r.id])).rows[0];
      let revId: string | null = null;
      if (j?.gl_journal_id) {
        const ents = (await c.query(`SELECT e.account_id, e.debit, e.credit, e.narration, e.cost_centre_id, e.project_id, e.sub_project_id FROM property.gl_entry e WHERE e.journal_id=$1`, [j.gl_journal_id])).rows;
        if (ents.length) {
          const jr = await this.finance.postSubledgerJournal(c, user, { narration: `Reversal of counter receipt ${r.receiptNumber}: ${reason}`.slice(0, 240), source: 'counter_receipt',
            lines: ents.map((e: any) => ({ accountId: e.account_id, debit: Number(e.credit), credit: Number(e.debit), narration: `Reversal: ${e.narration || ''}`.slice(0, 200),
              costCentreId: e.cost_centre_id || undefined, projectId: e.project_id || undefined, subProjectId: e.sub_project_id || undefined })) });
          revId = jr?.id || null;
        }
      }
      await c.query(`UPDATE property.counter_receipt SET status='reversed', reversed_at=now(), reversed_by=$2, reversal_reason=$3, reversal_journal_id=$4 WHERE id=$1`, [r.id, user, reason.slice(0, 400), revId]);
    });
    const linked = await this.tenant.query<any>(council, `SELECT id FROM property.rate_receipt WHERE counter_receipt_id=$1 AND status<>'reversed'`, [r.id]);
    for (const x of linked) await this.rates.reverseReceipt(council, user, x.id);
    return this.get(council, r.id);
  }

  // ===========================================================================
  //  FIND A RECEIPT, WHEREVER IT WAS TAKEN
  // ===========================================================================
  async enquiry(council: string, q: any) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(q?.from || '') ? q.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(q?.to || '') ? q.to : null;
    const text = String(q?.q || '').trim().slice(0, 80);
    const kind = ['counter', 'rates', 'receivables', 'payments'].includes(q?.kind) ? q.kind : null;
    const tender = String(q?.tender || '').trim() || null;
    const typeId = q?.receiptTypeId || null;
    const amount = q?.amount != null && q.amount !== '' && Number.isFinite(Number(q.amount)) ? round2(Number(q.amount)) : null;
    const rows = await this.tenant.query<any>(council,
      `WITH r AS (
         SELECT 'counter'::text AS kind, cr.id::text AS id, cr.receipt_number AS number, cr.receipt_date AS date, cr.created_at AS at, cr.payer_name AS payer,
                (SELECT string_agg(l.receipt_type_code || ' ' || l.description || COALESCE(' ' || l.reference, ''), '; ' ORDER BY l.line_no) FROM property.counter_receipt_line l WHERE l.receipt_id = cr.id) AS what,
                cr.total AS amount,
                (SELECT string_agg(DISTINCT t.tender, ', ') FROM property.counter_receipt_tender t WHERE t.receipt_id = cr.id) AS tender,
                cr.status, NULL::text AS part_of, cr.created_by,
                EXISTS (SELECT 1 FROM property.counter_receipt_line l WHERE l.receipt_id = cr.id AND l.receipt_type_id::text = $6) AS has_type
           FROM property.counter_receipt cr
         UNION ALL
         SELECT 'rates', rr.id::text, rr.receipt_number, rr.receipt_date, rr.created_at, c.full_name,
                'Rates, assessment ' || a.assessment_number, rr.amount, rr.tender_type, rr.status,
                (SELECT x.receipt_number FROM property.counter_receipt x WHERE x.id = rr.counter_receipt_id), rr.created_by, false
           FROM property.rate_receipt rr JOIN property.rate_assessment a ON a.id = rr.assessment_id
           LEFT JOIN property.customer c ON c.id = rr.paid_by_customer_id
         UNION ALL
         SELECT 'receivables', t.id::text, COALESCE(t.reference, ''), t.txn_date, t.created_at, d.name,
                'Debtor ' || d.debtor_number, -t.amount, t.method, 'issued',
                (SELECT x.receipt_number FROM property.counter_receipt x WHERE x.id = t.counter_receipt_id), t.created_by, false
           FROM property.ar_transaction t JOIN property.ar_debtor d ON d.id = t.debtor_id WHERE t.txn_type = 'receipt'
         UNION ALL
         SELECT 'payments', p.id::text, p.council_receipt, p.processed_on::date, p.created_at, p.card_holder,
                COALESCE(p.payment_for, p.module_code, 'Payment'), p.amount, p.method, p.status, NULL, p.created_by, false
           FROM property.payment_transaction p WHERE p.action = 'payment')
       SELECT r.kind, r.id, r.number, r.date, r.at, r.payer, r.what, r.amount, r.tender, r.status, r.part_of AS "partOf", u.display_name AS cashier
         FROM r LEFT JOIN platform.app_user u ON u.id = r.created_by
        WHERE ($1::date IS NULL OR r.date >= $1) AND ($2::date IS NULL OR r.date <= $2)
          AND ($3::text = '' OR r.number ILIKE '%' || $3 || '%' OR r.payer ILIKE '%' || $3 || '%' OR r.what ILIKE '%' || $3 || '%')
          AND ($4::text IS NULL OR r.kind = $4) AND ($5::text IS NULL OR r.tender ILIKE '%' || $5 || '%')
          AND ($6::text IS NULL OR r.has_type) AND ($7::numeric IS NULL OR r.amount = $7)
        ORDER BY r.at DESC NULLS LAST LIMIT 500`, [from, to, text, kind, tender, typeId, amount]);
    const label: Record<string, string> = { counter: 'Counter receipt', rates: 'Rates', receivables: 'Receivables', payments: 'Payments register' };
    return rows.map((r) => ({ ...r, kindLabel: label[r.kind], amount: round2(r.amount) }));
  }

  // ===========================================================================
  //  END OF DAY AND RECONCILIATION
  // ===========================================================================
  /** The close-off report for one cashier's session: every receipt, the tenders, the
   *  cheques to bank, and what was counted against what the receipts say. */
  async sessionReport(council: string, sessionId: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT s.id, s.status, s.opened_at AS "openedAt", s.closed_at AS "closedAt", s.counted, s.expected, s.variance, s.close_note AS "closeNote",
              u.display_name AS cashier, l.name AS location
         FROM property.cashier_session s LEFT JOIN platform.app_user u ON u.id=s.user_id LEFT JOIN property.cashier_location l ON l.id=s.location_id WHERE s.id::text=$1`, [sessionId]);
    if (!s) throw new NotFoundException('There is no such cashier session.');
    const receipts = await this.tenant.query<any>(council,
      `SELECT 'Counter receipt' AS kind, cr.receipt_number AS number, cr.created_at AS at, cr.payer_name AS payer, cr.total AS amount,
              (SELECT string_agg(t.tender || ' ' || t.amount::text, ', ') FROM property.counter_receipt_tender t WHERE t.receipt_id=cr.id) AS tenders, cr.status
         FROM property.counter_receipt cr WHERE cr.cashier_session_id=$1
       UNION ALL
       SELECT 'Rates', rr.receipt_number, rr.created_at, NULL, rr.amount, rr.tender_type, rr.status FROM property.rate_receipt rr WHERE rr.cashier_session_id=$1 AND rr.counter_receipt_id IS NULL
       UNION ALL
       SELECT 'Receivables', COALESCE(t.reference,''), t.created_at, NULL, -t.amount, t.method, 'issued' FROM property.ar_transaction t WHERE t.cashier_session_id=$1 AND t.txn_type='receipt' AND t.counter_receipt_id IS NULL
       UNION ALL
       SELECT 'Payments register', p.council_receipt, p.created_at, p.card_holder, p.amount, p.method, p.status FROM property.payment_transaction p WHERE p.cashier_session_id=$1 AND p.status='approved'
       ORDER BY 3`, [s.id]);
    const cheques = await this.tenant.query<any>(council,
      `SELECT cr.receipt_number AS "receiptNumber", t.cheque_number AS "chequeNumber", t.drawer, t.bank_bsb AS "bankBsb", t.amount
         FROM property.counter_receipt_tender t JOIN property.counter_receipt cr ON cr.id=t.receipt_id
        WHERE cr.cashier_session_id=$1 AND cr.status='issued' AND t.tender='cheque' ORDER BY cr.receipt_number`, [s.id]);
    const byTender = await this.expectedByTender(council, s.id);
    const counted = s.counted || {};
    const tenders = [...new Set([...Object.keys(byTender), ...Object.keys(counted)])].sort();
    const lines = tenders.map((t) => ({ tender: t, label: TENDER_LABEL[t] || t, expected: byTender[t] || 0, counted: counted[t] != null ? Number(counted[t]) : null,
      difference: counted[t] != null ? round2(Number(counted[t]) - (byTender[t] || 0)) : null }));
    return { session: s, receipts: receipts.map((r) => ({ ...r, amount: round2(r.amount) })), cheques: cheques.map((c) => ({ ...c, amount: round2(c.amount) })),
      tenders: lines, total: round2(Object.values(byTender).reduce((a, b) => a + b, 0)), chequeTotal: round2(cheques.reduce((a, c) => a + Number(c.amount), 0)) };
  }

  /** What a session's receipts say, by tender, counter receipts included and their
   *  linked rates and debtor receipts counted once. */
  async expectedByTender(council: string, sessionId: string): Promise<Record<string, number>> {
    const rows = await this.tenant.query<any>(council,
      `SELECT tender_type AS tender, sum(amount) AS amount FROM property.rate_receipt WHERE cashier_session_id=$1 AND status<>'reversed' AND counter_receipt_id IS NULL GROUP BY tender_type
       UNION ALL SELECT method, sum(-amount) FROM property.ar_transaction WHERE cashier_session_id=$1 AND txn_type='receipt' AND counter_receipt_id IS NULL GROUP BY method
       UNION ALL SELECT method, sum(amount + CASE WHEN action='payment' THEN COALESCE(surcharge_amount,0) ELSE 0 END) FROM property.payment_transaction WHERE cashier_session_id=$1 AND status='approved' GROUP BY method
       UNION ALL SELECT t.tender, sum(t.amount) FROM property.counter_receipt_tender t JOIN property.counter_receipt cr ON cr.id=t.receipt_id WHERE cr.cashier_session_id=$1 AND cr.status='issued' GROUP BY t.tender
       UNION ALL SELECT 'cash', -sum(cr.change_given) FROM property.counter_receipt cr WHERE cr.cashier_session_id=$1 AND cr.status='issued' HAVING sum(cr.change_given) > 0`, [sessionId]);
    const out: Record<string, number> = {};
    const known = ['cash', 'cheque', 'eftpos', 'card', 'money_order'];
    for (const r of rows) { const t = known.includes(r.tender) ? r.tender : 'other'; out[t] = round2((out[t] || 0) + Number(r.amount || 0)); }
    return out;
  }

  /** The reconciliation for a day: for every session, what the receipts say against
   *  what was counted, by tender; the cheques and cash to go to the bank; and what
   *  the receipting codes took, by ledger account. */
  async reconciliation(council: string, q: { date?: string; locationId?: string; userId?: string }) {
    const date = q?.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : new Date().toISOString().slice(0, 10);
    const sessions = await this.tenant.query<any>(council,
      `SELECT s.id, s.user_id AS "userId", u.display_name AS cashier, l.name AS location, s.status, s.counted, s.variance, s.close_note AS "closeNote", s.opened_at AS "openedAt", s.closed_at AS "closedAt"
         FROM property.cashier_session s LEFT JOIN platform.app_user u ON u.id=s.user_id LEFT JOIN property.cashier_location l ON l.id=s.location_id
        WHERE s.opened_at::date = $1::date AND ($2::uuid IS NULL OR s.location_id=$2::uuid) AND ($3::uuid IS NULL OR s.user_id=$3::uuid) ORDER BY l.name, s.opened_at`, [date, q?.locationId || null, (q as any)?.userId || null]);
    const out: any[] = []; const totals: Record<string, { expected: number; counted: number }> = {};
    for (const s of sessions) {
      const exp = await this.expectedByTender(council, s.id);
      const counted = s.counted || {};
      const ts = [...new Set([...Object.keys(exp), ...Object.keys(counted)])].sort();
      const lines = ts.map((t) => {
        const e = exp[t] || 0, c = counted[t] != null ? Number(counted[t]) : null;
        totals[t] = totals[t] || { expected: 0, counted: 0 }; totals[t].expected = round2(totals[t].expected + e); totals[t].counted = round2(totals[t].counted + (c ?? 0));
        return { tender: t, label: TENDER_LABEL[t] || t, expected: e, counted: c, difference: c == null ? null : round2(c - e) };
      });
      out.push({ ...s, lines, open: s.status === 'open' });
    }
    const cheques = await this.tenant.query<any>(council,
      `SELECT cr.receipt_number AS "receiptNumber", t.cheque_number AS "chequeNumber", t.drawer, t.bank_bsb AS "bankBsb", t.amount, u.display_name AS cashier
         FROM property.counter_receipt_tender t JOIN property.counter_receipt cr ON cr.id=t.receipt_id LEFT JOIN platform.app_user u ON u.id=cr.created_by
         LEFT JOIN property.cashier_session s ON s.id=cr.cashier_session_id
        WHERE cr.receipt_date=$1::date AND cr.status='issued' AND t.tender='cheque' AND ($2::uuid IS NULL OR s.location_id=$2::uuid) AND ($3::uuid IS NULL OR cr.created_by=$3::uuid) ORDER BY cr.receipt_number`, [date, q?.locationId || null, q?.userId || null]);
    const byAccount = await this.tenant.query<any>(council,
      `SELECT COALESCE(l.posted_account, CASE l.destination_code WHEN 'RT' THEN 'Rates ledger' ELSE 'Debtors ledger' END) AS account,
              l.receipt_type_code AS "receiptType", min(l.description) AS description, count(*)::int AS lines, sum(l.amount) AS amount, sum(l.gst_amount) AS gst
         FROM property.counter_receipt_line l JOIN property.counter_receipt cr ON cr.id=l.receipt_id LEFT JOIN property.cashier_session s ON s.id=cr.cashier_session_id
        WHERE cr.receipt_date=$1::date AND cr.status='issued' AND ($2::uuid IS NULL OR s.location_id=$2::uuid) AND ($3::uuid IS NULL OR cr.created_by=$3::uuid)
        GROUP BY 1, 2 ORDER BY 1, 2`, [date, q?.locationId || null, q?.userId || null]);
    const suspense = byAccount.filter((a) => /suspense/i.test(a.account));
    return {
      date, sessions: out,
      totals: Object.entries(totals).map(([t, v]) => ({ tender: t, label: TENDER_LABEL[t] || t, expected: v.expected, counted: v.counted, difference: round2(v.counted - v.expected) })),
      cheques: cheques.map((c) => ({ ...c, amount: round2(c.amount) })), chequeTotal: round2(cheques.reduce((a, c) => a + Number(c.amount), 0)),
      bankDeposit: round2((totals.cash?.counted || 0) + (totals.cheque?.counted || 0) + (totals.money_order?.counted || 0)),
      byAccount: byAccount.map((a) => ({ ...a, amount: round2(a.amount), gst: round2(a.gst) })),
      stillOpen: out.filter((s) => s.open).length,
      warnings: [
        ...(out.some((s) => s.open) ? [`${out.filter((s) => s.open).length} session(s) are still open, so their counts are not in yet.`] : []),
        ...(suspense.length ? [`${suspense.length} receipting code(s) posted to the suspense account because their ledger account is not in the chart of accounts. Fix the account on the receipting code and journal the amount across.`] : []),
      ],
    };
  }
}

/** A small CSV reader: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(f); out.push(row); row = []; f = ''; }
    else f += ch;
  }
  if (f !== '' || row.length) { row.push(f); out.push(row); }
  return out;
}
