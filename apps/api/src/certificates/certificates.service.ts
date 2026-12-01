import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { FinanceService } from '../finance/finance.service';
import { BrandService } from '../brand/brand.service';
import { MessageTemplateService } from '../messaging/message-template.service';
import { printTheme, printButton } from '../common/print-theme';
import { printedAttachment } from '../common/pdf-attachment';


import { round2 } from '../common/money';
/**
 * Property certificates (NSW conveyancing set). Issuing a certificate captures a
 * point-in-time snapshot of the property, its owners, planning notations (the
 * attributes flagged "print on certificate") and rates, so the certificate is a
 * faithful record of what was true on the day it was issued.
 *
 * The fee comes from the adopted Fees & Charges schedule (never typed free-hand)
 * and is receipted through the unified Payments register / General Ledger on
 * issue, so certificate income reconciles like every other fee.
 */
@Injectable()
export class CertificatesService {
  constructor(private readonly tenant: TenantService, private readonly email: EmailService, private readonly finance: FinanceService,
              private readonly brand: BrandService, private readonly templates: MessageTemplateService) {}

  /**
   * THE COVERING NOTE, IN THE COUNCIL'S OWN WORDS.
   *
   * The DOCUMENT is produced by this service and attached; the template governs
   * the subject and the words above it. That split is deliberate: a council
   * should be able to say how it sends a certificate without being able to alter
   * the certificate itself.
   *
   * An officer's own typed message still wins where they wrote one, and no
   * template written means exactly what happened before.
   */
  private async cover(council: string, eventKey: string, values: Record<string, any>,
                      fallbackSubject: string, documentHtml: string, note?: string) {
    const intro = note
      ? `<p style="white-space:pre-wrap">${String(note).replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[m])}</p><hr>`
      : '';
    const t = await this.templates
      .render(council, eventKey, { ...values, message: note || '' }, { appendHtml: documentHtml })
      .catch(() => null);
    return { subject: t ? t.subject : fallbackSubject, html: t ? t.html : intro + documentHtml };
  }


  /** Email an issued certificate to a recipient (HTML body + attached copy). */
  async emailCertificate(council: string, userId: string | null, id: string, dto: { to: string; subject?: string; message?: string }) {
    const cert = await this.getOne(council, id);
    const html = await this.printHtml(council, id);
    const subject = dto.subject || `${cert.typeLabel} — ${cert.certificateNumber}`;
    const c = await this.cover(council, 'certificate.sent', { customerName: cert.applicantCustomerName || cert.applicantName || undefined, certificateType: cert.typeLabel || '', certificateNumber: cert.certificateNumber || '' }, subject, html, dto.message);
    return this.email.send(council, {
      to: dto.to, subject: c.subject,
      html: c.html,
      // A PDF, falling back to the HTML if it cannot be built. See
      // common/pdf-attachment.ts for why a council was not sending .html files.
      attachments: [printedAttachment(html, String(cert.certificateNumber || 'certificate'))],
    }, { userId, commsBody: `Certificate “${subject}” emailed to ${dto.to}.${dto.message ? '\n\n' + dto.message : ''}` });
  }

  async types(council: string) {
    // Each type carries its adopted fee (amount + linked GL revenue account) from
    // the schedule for the current financial year, so the UI shows the fee rather
    // than asking an officer to type one.
    return this.tenant.query(council,
      `SELECT lv.code, lv.label,
              ctf.fee_id AS "feeId", f.fee_code AS "feeCode", f.name AS "feeName",
              f.gl_account_code AS "glAccount", COALESCE(sch.amount, NULL) AS "fee"
         FROM meta.lookup_value lv
         JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
         LEFT JOIN property.certificate_type_fee ctf ON ctf.certificate_type_code=lv.code
         LEFT JOIN property.fee f ON f.id=ctf.fee_id
         LEFT JOIN property.fee_schedule sch ON sch.fee_id=f.id AND sch.financial_year_id=(SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
        WHERE ls.code='CERTIFICATE_TYPE' AND lv.is_active
        ORDER BY lv.sort_order NULLS LAST, lv.label`);
  }

  /** The adopted fee for a certificate type (amount + GL revenue account), from
   *  the schedule for the current financial year. */
  private async feeForType(c: any, typeCode: string): Promise<{ feeId: string; amount: number; glAccount: string } | null> {
    const row = (await c.query(
      `SELECT f.id AS fee_id, f.gl_account_code, COALESCE(sch.amount, 0) AS amount
         FROM property.certificate_type_fee ctf
         JOIN property.fee f ON f.id=ctf.fee_id
         LEFT JOIN property.fee_schedule sch ON sch.fee_id=f.id AND sch.financial_year_id=(SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
        WHERE ctf.certificate_type_code=$1`, [typeCode])).rows[0];
    if (!row) return null;
    return { feeId: row.fee_id, amount: round2(row.amount), glAccount: row.gl_account_code || '4400' };
  }

  async register(council: string, f: { type?: string; q?: string; status?: string } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (f.type) { params.push(f.type); where.push(`lv.code = $${params.length}`); }
    if (f.status) { params.push(f.status); where.push(`c.status = $${params.length}`); }
    if (f.q && f.q.trim()) {
      params.push(`%${f.q.trim()}%`);
      where.push(`(c.certificate_number ILIKE $${params.length} OR c.applicant_name ILIKE $${params.length} OR c.applicant_reference ILIKE $${params.length} OR p.formatted_address ILIKE $${params.length})`);
    }
    return this.tenant.query(council,
      `SELECT c.id, c.certificate_number AS "certificateNumber", lv.code AS "typeCode", lv.label AS "typeLabel",
              c.property_id AS "propertyId", p.formatted_address AS "address",
              c.applicant_name AS "applicantName", c.applicant_reference AS "applicantReference",
              c.fee, c.status, c.issued_at AS "issuedAt"
         FROM property.certificate c JOIN meta.lookup_value lv ON lv.id=c.certificate_type_id
         LEFT JOIN property.property p ON p.id=c.property_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY c.issued_at DESC LIMIT 1000`, params);
  }

  async listForProperty(council: string, propertyId: string) {
    return this.tenant.query(council,
      `SELECT c.id, c.certificate_number AS "certificateNumber", lv.code AS "typeCode", lv.label AS "typeLabel",
              c.applicant_name AS "applicantName", c.applicant_reference AS "applicantReference",
              c.applicant_customer_id AS "applicantCustomerId", cu.full_name AS "applicantCustomerName", cu.customer_number AS "applicantCustomerNumber",
              c.fee, c.status, c.issued_at AS "issuedAt"
         FROM property.certificate c JOIN meta.lookup_value lv ON lv.id=c.certificate_type_id
         LEFT JOIN property.customer cu ON cu.id=c.applicant_customer_id
        WHERE c.property_id=$1 ORDER BY c.issued_at DESC`, [propertyId]);
  }

  async getOne(council: string, id: string) {
    const rows = await this.tenant.query(council,
      `SELECT c.id, c.certificate_number AS "certificateNumber", lv.code AS "typeCode", lv.label AS "typeLabel",
              c.applicant_name AS "applicantName", c.applicant_reference AS "applicantReference",
              c.applicant_customer_id AS "applicantCustomerId", cu.full_name AS "applicantCustomerName", cu.customer_number AS "applicantCustomerNumber",
              c.property_id AS "propertyId",
              c.fee, c.status, c.issued_at AS "issuedAt", c.snapshot, c.notes, c.additional_text AS "additionalText"
         FROM property.certificate c JOIN meta.lookup_value lv ON lv.id=c.certificate_type_id
         LEFT JOIN property.customer cu ON cu.id=c.applicant_customer_id
        WHERE c.id=$1`, [id]);
    if (!rows.length) throw new NotFoundException('Certificate not found');
    return rows[0];
  }

  /** Edit an issued certificate's officer-added content: extra matters and free
   *  text. The auto-assembled property details stay as snapshotted. */
  async updateContent(council: string, userId: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const rows = (await c.query(`SELECT snapshot FROM property.certificate WHERE id=$1`, [id])).rows;
      if (!rows.length) throw new NotFoundException('Certificate not found');
      const snapshot = rows[0].snapshot || {};
      if (Array.isArray(dto.notations)) {
        snapshot.notations = dto.notations
          .filter((n: any) => (n?.attribute || '').trim() || (n?.message || '').trim())
          .map((n: any) => ({ attribute: String(n.attribute || '').trim(), message: String(n.message || '').trim() || undefined }));
      }
      await c.query(`UPDATE property.certificate SET snapshot=$2, additional_text=$3 WHERE id=$1`,
        [id, JSON.stringify(snapshot), dto.additionalText != null ? String(dto.additionalText) : null]);
      return { updated: id };
    });
  }

  /** Build the snapshot from live data at issue time. */
  private async buildSnapshot(council: string, propertyId: string) {
    // A s603 certificate is relied on at settlement, so the rates figure MUST be
    // the live outstanding balance of the property's active rate assessment(s) —
    // not a cached snapshot. Sum the balances of every active assessment on the
    // property and take the linked assessment number.
    const prop = (await this.tenant.query(council,
      `SELECT p.property_number AS "number", p.formatted_address AS "address",
              cls.label AS "classification",
              COALESCE((SELECT ra.assessment_number FROM property.rate_assessment ra WHERE ra.property_id=p.id AND ra.status='active' ORDER BY ra.created_at LIMIT 1), p.rate_assessment_number) AS "rateAssessment",
              COALESCE((SELECT sum(ra.balance) FROM property.rate_assessment ra WHERE ra.property_id=p.id AND ra.status='active'), 0) AS "ratesBalance"
         FROM property.property p
         LEFT JOIN meta.lookup_value cls ON cls.id=p.classification_id
        WHERE p.id=$1`, [propertyId]))[0];
    if (!prop) throw new NotFoundException('Property not found');
    const owners = await this.tenant.query(council,
      `SELECT cu.full_name AS name, r.role FROM property.property_role r
         JOIN property.customer cu ON cu.id=r.customer_id
        WHERE r.property_id=$1 AND r.is_current ORDER BY r.role`, [propertyId]);
    const parcels = await this.tenant.query(council,
      `SELECT par.formatted_title AS title, par.lpi_lot_id AS "lpiLotId"
         FROM property.property_parcel pp JOIN property.parcel par ON par.id=pp.parcel_id
        WHERE pp.property_id=$1`, [propertyId]);
    // Planning notations = attributes flagged to print on a certificate. Each may
    // carry structured sub-fields (e.g. Zoning → Instrument / Zone / Gazettal) and
    // an amount (e.g. a s7.11 contribution), which are folded into the message.
    const rawNotations = await this.tenant.query<any>(council,
      `SELECT lv.label AS attribute, a.message, a.amount, a.subfield_values AS "subfieldValues",
              c.fields AS "configFields", c.amount_label AS "amountLabel"
         FROM property.property_attribute a
         JOIN meta.lookup_value lv ON lv.id=a.attribute_value_id
         LEFT JOIN property.property_attribute_type_config c ON c.attribute_value_id=a.attribute_value_id
        WHERE a.property_id=$1 AND a.print_on_certificate AND (a.end_date IS NULL OR a.end_date > now())
        ORDER BY lv.label`, [propertyId]);
    const notations = rawNotations.map((n) => {
      const parts: string[] = [];
      const sv = n.subfieldValues || {};
      for (const f of (n.configFields || [])) { const v = sv[f.code]; if (v != null && String(v).trim() !== '') parts.push(`${f.label}: ${v}`); }
      if (n.amount != null) parts.push(`${n.amountLabel || 'Amount'}: $${Number(n.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
      const detail = parts.join('; ');
      const message = [n.message, detail].filter((x) => x && String(x).trim()).join(detail && n.message ? ' — ' : '');
      return { attribute: n.attribute, message: message || undefined };
    });
    return { property: prop, owners, parcels, notations };
  }

  async issue(council: string, userId: string | null, dto: any) {
    if (!dto.propertyId) throw new BadRequestException('propertyId is required');
    const typeCode = String(dto.typeCode || '');
    const type = (await this.tenant.query(council,
      `SELECT lv.id, lv.label FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
        WHERE ls.code='CERTIFICATE_TYPE' AND lv.code=$1`, [typeCode]))[0];
    if (!type) throw new BadRequestException('Unknown certificate type');

    const snapshot: any = await this.buildSnapshot(council, dto.propertyId);
    snapshot.typeCode = typeCode; snapshot.typeLabel = type.label;
    snapshot.applicant = { name: dto.applicantName || null, reference: dto.applicantReference || null, customerId: dto.applicantCustomerId || null };
    // Officer-added matters (extra notations they type in at issue time).
    if (Array.isArray(dto.extraNotations)) {
      for (const n of dto.extraNotations) {
        const attribute = String(n?.attribute || '').trim(); const message = String(n?.message || '').trim();
        if (attribute || message) snapshot.notations.push({ attribute, message: message || undefined });
      }
    }

    return this.tenant.withUser(council, userId, async (c) => {
      // The fee comes from the adopted schedule, not free text. A council can
      // waive it (e.g. a pensioner/hardship concession), which issues at $0.
      const sched = await this.feeForType(c, typeCode);
      const waived = dto.waiveFee === true;
      /* An order paid on its own invoice in the resident app (21b): the fee was
         receipted when the invoice was paid, so it is recorded here but not
         receipted a second time at the counter. */
      const prepaid = dto.prepaid === true;
      const feeAmount = waived ? 0 : (sched ? sched.amount : 0);
      const glAccount = sched ? sched.glAccount : null;

      const num = (await c.query(`SELECT meta.next_sequence_value('CERTIFICATE_NUMBER') AS n`)).rows[0].n;
      snapshot.fee = feeAmount;
      const r = await c.query(
        `INSERT INTO property.certificate
           (property_id, certificate_type_id, certificate_number, applicant_name, applicant_reference, applicant_customer_id, fee, fee_id, gl_account_code, fee_waived, status, issued_by, snapshot, notes, additional_text)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'issued',$11,$12,$13,$14) RETURNING id`,
        [dto.propertyId, type.id, num, dto.applicantName || null, dto.applicantReference || null, dto.applicantCustomerId || null,
         feeAmount, sched?.feeId || null, glAccount, waived, userId, JSON.stringify(snapshot), dto.notes || null,
         dto.additionalText != null && String(dto.additionalText).trim() ? String(dto.additionalText) : null]);
      const certId = r.rows[0].id;

      // Receipt the fee through the unified Payments register (Dr Cash at Bank /
      // Cr the fee's revenue account), so certificate income reconciles to the GL.
      if (feeAmount > 0 && glAccount && !prepaid) {
        const receipt = (await c.query(`SELECT meta.next_sequence_value('PAYMENT_RECEIPT_NUMBER') AS v`)).rows[0].v;
        const jr = await this.finance.postSubledgerJournal(c, userId, {
          narration: `Receipt ${receipt} — certificate ${num} — ${type.label}`.slice(0, 200),
          source: 'payment',
          lines: [
            { accountCode: '1100', debit: feeAmount, credit: 0 },
            { accountCode: glAccount, debit: 0, credit: feeAmount },
          ],
        });
        const pt = await c.query(
          `INSERT INTO property.payment_transaction
             (council_receipt, action, status, customer_id, payment_for, regarding, module_code, source_record_id,
              amount, gst_amount, is_bond, method, gateway_code, processed_on, gl_journal_id, created_by)
           VALUES ($1,'payment','approved',$2,$3,$4,'certificates',$5,$6,0,false,$7,'COUNTER',now(),$8,$9)
           RETURNING id`,
          [receipt, dto.customerId || null, `Certificate fee — ${type.label}`.slice(0, 200), num, certId, feeAmount, dto.method || 'other', jr?.id || null, userId]);
        await c.query(`UPDATE property.certificate SET payment_transaction_id=$2, gl_journal_id=$3 WHERE id=$1`, [certId, pt.rows[0].id, jr?.id || null]);
      }
      return { id: certId, certificateNumber: num, fee: feeAmount, feeWaived: waived };
    });
  }

  async cancel(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const cert = (await c.query(
        `SELECT status, certificate_number, fee, gl_account_code, gl_journal_id, payment_transaction_id
           FROM property.certificate WHERE id=$1`, [id])).rows[0];
      if (!cert) throw new NotFoundException('Certificate not found');
      if (cert.status === 'cancelled') return { cancelled: id };
      await c.query(`UPDATE property.certificate SET status='cancelled' WHERE id=$1`, [id]);
      // If a fee was receipted, reverse it so the ledger stays honest (Dr the
      // revenue account / Cr Cash at Bank) and record the reversal as a refund.
      const feeAmount = round2(cert.fee);
      if (cert.gl_journal_id && feeAmount > 0 && cert.gl_account_code) {
        const receipt = (await c.query(`SELECT meta.next_sequence_value('PAYMENT_RECEIPT_NUMBER') AS v`)).rows[0].v;
        const jr = await this.finance.postSubledgerJournal(c, userId, {
          narration: `Reversal ${receipt} — certificate ${cert.certificate_number} cancelled`.slice(0, 200),
          source: 'payment',
          lines: [
            { accountCode: cert.gl_account_code, debit: feeAmount, credit: 0 },
            { accountCode: '1100', debit: 0, credit: feeAmount },
          ],
        });
        await c.query(
          `INSERT INTO property.payment_transaction
             (council_receipt, action, status, customer_id, payment_for, regarding, module_code, source_record_id,
              amount, gst_amount, is_bond, method, gateway_code, processed_on, gl_journal_id, created_by)
           VALUES ($1,'refund','approved',$2,$3,$4,'certificates',$5,$6,0,false,'other','COUNTER',now(),$7,$8)`,
          [receipt, null, `Certificate fee reversal — ${cert.certificate_number}`.slice(0, 200), cert.certificate_number, id, feeAmount, jr?.id || null, userId]);
      }
      return { cancelled: id };
    });
  }

  // ---- Printable HTML --------------------------------------------------------
  async printHtml(council: string, id: string): Promise<string> {
    const cert = await this.getOne(council, id);
    const s = cert.snapshot || {};
    const councilRow = (await this.tenant.query(council, `SELECT name FROM platform.council LIMIT 1`))[0];
    const councilName = councilRow?.name || 'Council';
    const T = printTheme(await this.brand.tokens(council));
    const esc = (v: any) => String(v ?? '').replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[m]);
    const date = cert.issuedAt ? new Date(cert.issuedAt).toISOString().slice(0, 10) : '';
    const owners = (s.owners || []).map((o: any) => `${esc(o.name)} (${esc(o.role)})`).join('; ') || 'Not recorded';
    const parcels = (s.parcels || []).map((p: any) => esc(p.title || p.lpiLotId)).filter(Boolean).join('; ') || '';

    let body = this.certificateBody(cert.typeCode, s, esc);
    if (cert.additionalText && String(cert.additionalText).trim()) {
      body += `<h2>Additional information</h2><div class="note" style="white-space:pre-wrap">${esc(cert.additionalText)}</div>`;
    }

    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(cert.certificateNumber)} — ${esc(cert.typeLabel)}</title>
<style>
  body{font-family:"Segoe UI",system-ui,Arial,sans-serif;color:#222;max-width:820px;margin:24px auto;padding:0 24px;line-height:1.5}
  .head{border-bottom:3px solid ${T.brand};padding-bottom:12px;margin-bottom:18px;display:flex;justify-content:space-between;align-items:flex-end}
  .council{font-size:22px;font-weight:700;color:${T.brand}}
  h1{font-size:18px;margin:6px 0 2px}
  .meta{font-size:13px;color:#555}
  table.kv{border-collapse:collapse;width:100%;margin:14px 0;font-size:14px}
  table.kv td{padding:6px 8px;border-bottom:1px solid #eee;vertical-align:top}
  table.kv td.k{width:200px;color:#666;font-weight:600}
  h2{font-size:15px;color:${T.brand};margin:20px 0 6px;border-bottom:1px solid ${T.edge};padding-bottom:4px}
  .note{font-size:14px}
  ul{margin:6px 0 6px 18px}
  .foot{margin-top:34px;font-size:12px;color:#777;border-top:1px solid #eee;padding-top:12px}
  @media print{body{margin:0}.noprint{display:none}}
  .sign{margin-top:40px;display:flex;justify-content:space-between}
  .sign div{border-top:1px solid #333;padding-top:4px;width:45%;font-size:12px;color:#555}
</style></head><body>
  <div class="head"><div><div class="council">${esc(councilName)}</div><h1>${esc(cert.typeLabel)}</h1></div>
    <div class="meta">Certificate No. <b>${esc(cert.certificateNumber)}</b><br>Issued ${esc(date)}${cert.fee != null ? `<br>Fee $${esc(cert.fee)}` : ''}</div></div>
  <table class="kv">
    <tr><td class="k">Property</td><td>${esc(s.property?.address)}</td></tr>
    <tr><td class="k">Property No.</td><td>${esc(s.property?.number)}</td></tr>
    ${parcels ? `<tr><td class="k">Title(s)</td><td>${parcels}</td></tr>` : ''}
    <tr><td class="k">Zoning</td><td>${esc(s.property?.classification) || 'Not recorded'}</td></tr>
    <tr><td class="k">Owner(s)</td><td>${owners}</td></tr>
    <tr><td class="k">Applicant</td><td>${esc(s.applicant?.name) || '—'}${s.applicant?.reference ? ` (Ref: ${esc(s.applicant.reference)})` : ''}</td></tr>
  </table>
  ${body}
  ${cert.notes ? `<h2>Notes</h2><div class="note">${esc(cert.notes)}</div>` : ''}
  <div class="sign"><div>Authorised officer</div><div>Date</div></div>
  <div class="foot">This certificate was issued by ${esc(councilName)} on ${esc(date)} and reflects the information held as at that date. Certificate ${esc(cert.certificateNumber)}.</div>
  ${printButton(T)}
</body></html>`;
  }

  private certificateBody(typeCode: string, s: any, esc: (v: any) => string): string {
    const notations = s.notations || [];
    const notationList = notations.length
      ? `<ul>${notations.map((n: any) => `<li><b>${esc(n.attribute)}</b>${n.message ? ` — ${esc(n.message)}` : ''}</li>`).join('')}</ul>`
      : '<div class="note">No relevant matters are recorded against this land.</div>';

    if (typeCode === 'S10_7_2' || typeCode === 'S10_7_2_5') {
      return `<h2>Planning matters affecting the land</h2>
        <div class="note">The following matters apply to the land under the <i>Environmental Planning and Assessment Act 1979</i>:</div>
        ${notationList}
        ${typeCode === 'S10_7_2_5' ? '<h2>Additional information — s10.7(5)</h2><div class="note">The Council draws attention to the above matters. This is advisory information provided at the Council’s discretion under section 10.7(5).</div>' : ''}`;
    }
    if (typeCode === 'S603') {
      const bal = s.property?.ratesBalance;
      const owing = bal != null && Number(bal) !== 0;
      return `<h2>Rates &amp; charges</h2>
        <table class="kv"><tr><td class="k">Rate assessment</td><td>${esc(s.property?.rateAssessment) || 'Not recorded'}</td></tr>
        <tr><td class="k">Amount owing</td><td>${owing ? `$${esc(bal)}` : '$0.00 — no amount outstanding'}</td></tr></table>
        <div class="note">This certificate is issued under section 603 of the <i>Local Government Act 1993</i> and states the rates, charges and debts due to the Council in respect of the land as at the date of issue.</div>`;
    }
    if (typeCode === 'S735A' || typeCode === 'S121ZP') {
      const act = typeCode === 'S735A' ? 'section 735A of the Local Government Act 1993' : 'section 121ZP of the Environmental Planning and Assessment Act 1979';
      return `<h2>Outstanding notices &amp; orders</h2>
        ${notations.length ? notationList : '<div class="note">There are no outstanding notices or orders recorded against this land as at the date of issue.</div>'}
        <div class="note" style="margin-top:8px">Issued under ${act}.</div>`;
    }
    if (typeCode === 'S88G') {
      return `<h2>Positive covenant</h2><div class="note">There are no amounts outstanding for work carried out by the Council in connection with a positive covenant on this land, under section 88G of the <i>Conveyancing Act 1919</i>, as at the date of issue.</div>`;
    }
    if (typeCode === 'BUILDING_INFO') {
      return `<h2>Building information</h2><div class="note">This Building Information Certificate relates to the building(s) on the land. The Council will not take action to order the demolition, alteration or rebuilding of the building(s) to which this certificate relates for the period allowed by the <i>Environmental Planning and Assessment Act</i>, subject to the matters recorded above.</div>`;
    }
    if (typeCode === 'POOL') {
      return `<h2>Swimming pool</h2><div class="note">This certificate relates to the swimming pool on the land under the <i>Swimming Pools Act 1992</i>. Refer to the notations above for any recorded compliance matters.</div>`;
    }
    return `<h2>Details</h2>${notationList}`;
  }
}
