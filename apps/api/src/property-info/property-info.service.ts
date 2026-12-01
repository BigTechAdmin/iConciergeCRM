import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { CertificatesService } from '../certificates/certificates.service';
import { NotificationsService } from '../notifications/notifications.service';
import { printedAttachment } from '../common/pdf-attachment';

/* =============================================================================
 * CERTIFICATES, MAPS, INFORMATION ACCESS AND STREET NUMBERING (build 21b).
 *
 * Four things a resident used to do with a paper form, a cheque and a wait.
 *
 * ORDERING A CERTIFICATE. A resident orders a s603, s10.7, s735A or s121ZP
 * certificate for a property linked to their own account and pays the invoice
 * in the app. A certificate the council can issue from data it already holds
 * (a s603 is the rates ledger) is issued as soon as the invoice is paid, and
 * the resident downloads it. The others wait for an officer, who checks and
 * issues them from the same register the counter uses. The council decides
 * which certificates may be ordered this way and which issue by themselves;
 * the fee is the one adopted in its fee schedule.
 *
 * A MAP OR AERIAL PHOTO EXTRACT. Ordered and paid the same way; an officer
 * prepares it and sends it.
 *
 * AN INFORMATION ACCESS APPLICATION (GIPA). Informal, formal, or an internal
 * review of a formal decision. The due date is counted in working days, using
 * the council's own public holiday calendar, and stamped on the application so
 * a holiday added later does not move a date the council has already told the
 * applicant. An internal review is decided by an officer other than the one who
 * made the original decision. The fees, the periods and the hourly charge are
 * the council's to set and confirm before use: this product does not state the
 * law.
 *
 * STREET NUMBERING. Numbers for new dwellings, or a change of number or
 * address, allocated by an officer.
 *
 * A resident sees only their own orders, applications and requests, and orders
 * only for a property linked to their own account.
 * ===========================================================================*/

const trim = (v: any, max = 2000): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const money = (v: any) => (v == null ? null : Math.round(Number(v) * 100) / 100);

const GIPA_DECISIONS = ['released_full', 'released_part', 'refused', 'not_held', 'already_available', 'refused_to_deal'];
const REVIEW_DECISIONS = ['upheld', 'varied', 'overturned'];
const ADDRESS_KINDS = ['new_dwellings', 'change_number', 'change_address'];
const INFO_RULES = ['gipa_formal_fee', 'gipa_review_fee', 'gipa_hourly_charge', 'gipa_formal_days', 'gipa_review_days', 'gipa_review_lodge_days', 'map_extract_fee', 'numbering_fee'];

@Injectable()
export class PropertyInfoService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService, private readonly certificates: CertificatesService,
              private readonly notifications: NotificationsService) {}

  // ---- the council's fees and periods -------------------------------------------
  async rules(council: string) {
    /* Only this module's settings: the same table holds other modules' too. */
    const rows = await this.tenant.query<any>(council, `SELECT code, label, amount, confirmed_at AS "confirmedAt" FROM property.info_rule WHERE code = ANY($1) ORDER BY code`, [INFO_RULES]);
    return rows.map((r) => ({ ...r, amount: r.amount == null ? null : Number(r.amount), confirmed: !!r.confirmedAt, isDays: /_days$/.test(r.code) }));
  }
  async saveRule(council: string, user: string | null, code: string, dto: any) {
    const amount = dto?.amount === '' || dto?.amount == null ? null : Number(dto.amount);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new BadRequestException('The amount is 0 or more.');
    if (/_days$/.test(code) && amount != null && (!Number.isInteger(amount) || amount < 1)) throw new BadRequestException('A period is a whole number of working days, 1 or more.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.info_rule SET amount=$2,
              confirmed_at = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_at END,
              confirmed_by = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_by END, updated_at=now()
        WHERE code=$1 AND code = ANY($3) RETURNING code`, [code, amount, INFO_RULES]));
    if (!r.rowCount) throw new NotFoundException('That is not one of these settings.');
    return this.rules(council);
  }
  async confirmRule(council: string, user: string | null, code: string) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.info_rule SET confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE code=$1 AND code = ANY($3) AND amount IS NOT NULL RETURNING code`, [code, user, INFO_RULES]));
    if (!r.rowCount) throw new BadRequestException('Set it before confirming it.');
    return this.rules(council);
  }
  private async rule(council: string, code: string, what: string): Promise<number> {
    const r = (await this.tenant.query<any>(council, `SELECT amount, confirmed_at FROM property.info_rule WHERE code=$1`, [code]))[0];
    if (!r || !r.confirmed_at || r.amount == null) throw new BadRequestException(`The council has not confirmed the ${what} yet.`);
    return Number(r.amount);
  }
  private async addWorkingDays(council: string, from: string, days: number): Promise<string> {
    return (await this.tenant.query<any>(council, `SELECT property.add_business_days($1::date, $2::int, property.council_state_code())::text AS d`, [from, days]))[0].d;
  }
  private async workingDaysBetween(council: string, a: string, b: string): Promise<number> {
    return Number((await this.tenant.query<any>(council, `SELECT property.business_days_between($1::date, $2::date, property.council_state_code()) AS n`, [a, b]))[0].n);
  }
  private async debtorFor(council: string, user: string | null, customerId: string, name: string) {
    let debtor = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0]?.id;
    if (!debtor) {
      const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
      debtor = (await this.ar.saveDebtor(council, user, { name: cust?.full_name || name, email: cust?.email || null, phone: cust?.phone || null, customerId })).id;
    }
    return debtor as string;
  }
  private async invoice(council: string, user: string | null, customerId: string | null, name: string, description: string, amount: number, revenueAccountCode?: string | null) {
    if (!customerId || !(amount > 0.005)) return null;
    const debtor = await this.debtorFor(council, user, customerId, name);
    const line: any = { description, quantity: 1, unitPrice: amount, taxable: false };
    if (revenueAccountCode) line.revenueAccountCode = revenueAccountCode;
    return (await this.ar.createInvoice(council, user, { debtorId: debtor, description, lines: [line] })).id as string;
  }
  private async customerName(council: string, customerId: string) {
    return (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [customerId]))[0]?.full_name || 'Resident';
  }
  private async ownsProperty(council: string, customerId: string, propertyId: string) {
    if (!propertyId || !/^[0-9a-f-]{36}$/i.test(propertyId)) return false;
    return !!(await this.tenant.query<any>(council, `SELECT 1 FROM property.resident_property_access WHERE customer_id=$1 AND property_id=$2 LIMIT 1`, [customerId, propertyId]))[0];
  }
  private async residentProperties(council: string, customerId: string) {
    return this.tenant.query<any>(council,
      `SELECT DISTINCT p.id, p.formatted_address AS address FROM property.resident_property_access a JOIN property.property p ON p.id=a.property_id
        WHERE a.customer_id=$1 ORDER BY 2`, [customerId]);
  }
  private async tell(council: string, customerId: string | null, title: string, body: string, linkScreen: string, sourceRecordId: string) {
    if (!customerId) return;
    try {
      await this.notifications.notifyCustomer(council, { customerId, categoryCode: 'service_updates', topicCode: 'service_requests', title, body, linkScreen, linkParams: {}, moduleCode: 'property_info', sourceRecordId });
    } catch { /* A notice that could not be sent never undoes the decision it reports. */ }
  }

  // ---- certificate order types ------------------------------------------------------
  async orderTypes(council: string) {
    const fees = new Map<string, any>((await this.certificates.types(council) as any[]).map((t) => [t.code, t]));
    const rows = await this.tenant.query<any>(council, `SELECT type_code AS "typeCode", resident_orderable AS "residentOrderable", auto_issue AS "autoIssue", note FROM property.certificate_order_type ORDER BY type_code`);
    return rows.map((r) => { const f = fees.get(r.typeCode); return { ...r, label: f?.label || r.typeCode, fee: f?.fee == null ? null : money(f.fee), glAccount: f?.glAccount || null, feeSet: f?.fee != null }; });
  }
  async saveOrderType(council: string, user: string | null, code: string, dto: any) {
    const t = (await this.orderTypes(council)).find((x) => x.typeCode === code);
    if (!t) throw new NotFoundException('That certificate cannot be ordered in the app.');
    const orderable = dto?.residentOrderable === true; const auto = dto?.autoIssue === true;
    if (orderable && !t.feeSet) throw new BadRequestException(`Set a fee for the ${t.label} in the fee schedule before residents can order it.`);
    if (auto && code !== 'S603') throw new BadRequestException('Only a rates certificate (s603) is issued by itself. The others are checked by an officer first.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.certificate_order_type SET resident_orderable=$2, auto_issue=$3, updated_at=now() WHERE type_code=$1`, [code, orderable, auto]));
    return this.orderTypes(council);
  }

  // ---- certificate and map orders ---------------------------------------------------
  private static orderCols = `o.id, o.order_number AS "orderNumber", o.kind, o.type_code AS "typeCode", o.property_id AS "propertyId", p.formatted_address AS address,
    o.customer_id AS "customerId", cu.full_name AS "customerName", o.purpose, o.extract_detail AS "extractDetail", o.fee, o.status, o.status_note AS "statusNote",
    o.ordered_in_app AS "orderedInApp", o.created_at AS "orderedAt", o.done_at AS "doneAt", o.certificate_id AS "certificateId", c.certificate_number AS "certificateNumber",
    i.invoice_number AS "invoiceNumber", i.balance AS "invoiceBalance", i.status AS "invoiceStatus", lv.label AS "typeLabel"`;
  private static orderFrom = `property.certificate_order o JOIN property.property p ON p.id=o.property_id LEFT JOIN property.customer cu ON cu.id=o.customer_id
    LEFT JOIN property.ar_invoice i ON i.id=o.invoice_id LEFT JOIN property.certificate c ON c.id=o.certificate_id
    LEFT JOIN meta.lookup_value lv ON lv.code=o.type_code AND lv.lookup_set_id=(SELECT id FROM meta.lookup_set WHERE code='CERTIFICATE_TYPE')`;
  private static orderShape(r: any) {
    return { ...r, fee: money(r.fee), invoiceBalance: money(r.invoiceBalance), what: r.kind === 'map_extract' ? 'Map or aerial photo extract' : (r.typeLabel || r.typeCode) };
  }
  async getOrder(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${PropertyInfoService.orderCols} FROM ${PropertyInfoService.orderFrom} WHERE o.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('Order not found.');
    return PropertyInfoService.orderShape(r);
  }
  async listOrders(council: string, status?: string) {
    await this.settle(council);
    const params: any[] = []; let where = '';
    if (status) { params.push(status); where = `WHERE o.status=$1`; }
    return (await this.tenant.query<any>(council, `SELECT ${PropertyInfoService.orderCols} FROM ${PropertyInfoService.orderFrom} ${where} ORDER BY o.created_at DESC LIMIT 500`, params)).map(PropertyInfoService.orderShape);
  }
  async placeOrder(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const kind = dto?.kind === 'map_extract' ? 'map_extract' : 'certificate';
    const propertyId = String(dto?.propertyId || '');
    const customerId = opts.residentCustomerId || (dto?.customerId ? String(dto.customerId) : null);
    if (opts.residentCustomerId && !(await this.ownsProperty(council, opts.residentCustomerId, propertyId))) throw new ForbiddenException('That property is not on your account.');
    if (!(await this.tenant.query<any>(council, `SELECT 1 FROM property.property WHERE id=$1`, [propertyId]))[0]) throw new BadRequestException('Choose the property.');
    let typeCode: string | null = null; let fee = 0; let glAccount: string | null = null; let what = 'Map or aerial photo extract';
    let detail: string | null = null;
    if (kind === 'certificate') {
      const t = (await this.orderTypes(council)).find((x) => x.typeCode === String(dto?.typeCode || ''));
      if (!t) throw new BadRequestException('Choose the certificate.');
      if (opts.residentCustomerId && !t.residentOrderable) throw new BadRequestException(`The ${t.label} is not ordered in the app. The council can help you with it.`);
      if (!t.feeSet) throw new BadRequestException(`The council has not set the fee for the ${t.label} yet.`);
      typeCode = t.typeCode; fee = Number(t.fee); glAccount = t.glAccount; what = t.label;
    } else {
      detail = trim(dto?.extractDetail, 1000);
      if (!detail || detail.length < 10) throw new BadRequestException('Say what the extract should show (the area, aerial photo or map, any year or scale).');
      fee = await this.rule(council, 'map_extract_fee', 'fee for a map or aerial photo extract');
    }
    const purpose = trim(dto?.purpose, 300);
    const name = customerId ? await this.customerName(council, customerId) : (trim(dto?.applicantName, 200) || 'Applicant');
    const id = await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('CERT_ORDER') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.certificate_order (order_number, kind, type_code, property_id, customer_id, purpose, extract_detail, fee, status, ordered_in_app, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [n, kind, typeCode, propertyId, customerId, purpose, detail, fee, fee > 0.005 && customerId ? 'awaiting_payment' : 'ready', !!opts.residentCustomerId, user])).rows[0].id;
    });
    const o = await this.getOrder(council, id);
    const inv = await this.invoice(council, user, customerId, name, `${what}, ${o.orderNumber}, ${o.address}`.slice(0, 200), fee, glAccount);
    if (inv) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.certificate_order SET invoice_id=$2 WHERE id=$1`, [id, inv]));
    await this.settle(council);
    return this.getOrder(council, id);
  }
  /** Orders whose invoice has been paid become ready; a certificate the council
   *  issues by itself is then issued. Run on every read, so a payment made by
   *  card in the app, at the counter or by BPAY is picked up the next time
   *  anybody looks. */
  async settle(council: string) {
    await this.tenant.withUser(council, null, (c) => c.query(
      `UPDATE property.certificate_order o SET status='ready', updated_at=now() FROM property.ar_invoice i
        WHERE o.invoice_id=i.id AND o.status='awaiting_payment' AND (i.status='paid' OR i.balance <= 0.005)`));
    const due = await this.tenant.query<any>(council,
      `SELECT o.id FROM property.certificate_order o JOIN property.certificate_order_type t ON t.type_code=o.type_code
        WHERE o.status='ready' AND o.kind='certificate' AND t.auto_issue ORDER BY o.created_at LIMIT 50`);
    for (const d of due) { try { await this.issueOrder(council, null, d.id, {}); } catch { /* left ready for an officer */ } }
  }
  async issueOrder(council: string, user: string | null, id: string, dto: any) {
    const o = await this.getOrder(council, id);
    if (o.kind !== 'certificate') throw new BadRequestException('A map extract is sent, not issued.');
    if (o.status === 'awaiting_payment') throw new BadRequestException('This order has not been paid yet.');
    if (o.status !== 'ready') throw new BadRequestException('This order has already been dealt with.');
    const name = o.customerId ? await this.customerName(council, o.customerId) : null;
    const cert: any = await this.certificates.issue(council, user, {
      propertyId: o.propertyId, typeCode: o.typeCode, applicantName: name, applicantReference: o.orderNumber, applicantCustomerId: o.customerId, customerId: o.customerId,
      prepaid: !!o.invoiceNumber, extraNotations: Array.isArray(dto?.extraNotations) ? dto.extraNotations : undefined,
      notes: `Ordered ${o.orderedInApp ? 'in the resident app' : 'by the council'}, ${o.orderNumber}${o.invoiceNumber ? `, paid on invoice ${o.invoiceNumber}` : ''}.`,
    });
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.certificate_order SET status='issued', certificate_id=$2, done_by=$3, done_at=now(), updated_at=now() WHERE id=$1`, [id, cert.id, user]));
    await this.tell(council, o.customerId, `${o.orderNumber}: your certificate is ready`, `Your ${o.what} for ${o.address} has been issued. Download it in the app.`, 'PropertyInfo', id);
    return this.getOrder(council, id);
  }
  async markSent(council: string, user: string | null, id: string, dto: any) {
    const o = await this.getOrder(council, id);
    if (o.kind !== 'map_extract') throw new BadRequestException('A certificate is issued, not sent.');
    if (o.status !== 'ready') throw new BadRequestException(o.status === 'awaiting_payment' ? 'This order has not been paid yet.' : 'This order has already been dealt with.');
    const note = trim(dto?.note, 1000);
    if (!note) throw new BadRequestException('Say how it was sent (for example, emailed to the address on the account).');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.certificate_order SET status='sent', status_note=$2, done_by=$3, done_at=now(), updated_at=now() WHERE id=$1`, [id, note, user]));
    await this.tell(council, o.customerId, `${o.orderNumber}: your extract has been sent`, note, 'PropertyInfo', id);
    return this.getOrder(council, id);
  }
  async cancelOrder(council: string, user: string | null, id: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const o = await this.getOrder(council, id);
    if (opts.residentCustomerId && o.customerId !== opts.residentCustomerId) throw new ForbiddenException('That order is not yours.');
    if (opts.residentCustomerId && o.status !== 'awaiting_payment') throw new BadRequestException('Only an order not yet paid is cancelled in the app. The council can help with a paid one.');
    if (!['awaiting_payment', 'ready'].includes(o.status)) throw new BadRequestException('This order has already been dealt with.');
    const note = opts.residentCustomerId ? 'Cancelled by the resident before paying.' : trim(dto?.note, 1000);
    if (!note) throw new BadRequestException('Say why the order is cancelled.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.certificate_order SET status='cancelled', status_note=$2, done_by=$3, done_at=now(), updated_at=now() WHERE id=$1`, [id, note, user]));
    return this.getOrder(council, id);
  }
  /** The issued certificate as a PDF, for the resident who ordered it. */
  async orderDocument(council: string, customerId: string, id: string) {
    const o = await this.getOrder(council, id);
    if (o.customerId !== customerId) throw new ForbiddenException('That order is not yours.');
    if (o.status !== 'issued' || !o.certificateId) throw new BadRequestException('This certificate has not been issued yet.');
    const cert: any = await this.certificates.getOne(council, o.certificateId);
    if (cert.status === 'cancelled') throw new BadRequestException('This certificate has been cancelled. The council can tell you why.');
    const att = printedAttachment(await this.certificates.printHtml(council, o.certificateId), String(o.certificateNumber || o.orderNumber));
    return { fileName: att.filename, contentType: att.contentType, data: Buffer.isBuffer(att.content) ? att.content : Buffer.from(String(att.content), 'utf8') };
  }

  // ---- information access (GIPA) --------------------------------------------------
  private static gipaCols = `g.id, g.application_number AS "applicationNumber", g.kind, g.review_of AS "reviewOf", o.application_number AS "reviewOfNumber",
    g.customer_id AS "customerId", g.applicant_name AS "applicantName", g.information_sought AS "informationSought", g.about_self AS "aboutSelf",
    g.preferred_format AS "preferredFormat", g.lodged_on AS "lodgedOn", g.due_on AS "dueOn", g.extended_to AS "extendedTo", g.extension_reason AS "extensionReason",
    g.status, g.decision, g.decision_note AS "decisionNote", g.decided_on AS "decidedOn", g.decided_by AS "decidedBy", g.processing_hours AS "processingHours",
    g.processing_charge AS "processingCharge", g.disclosure_log AS "disclosureLog", g.lodged_in_app AS "lodgedInApp", i.invoice_number AS "invoiceNumber", i.balance AS "invoiceBalance",
    o.decided_by AS "originalDecider"`;
  private static gipaFrom = `property.gipa_application g LEFT JOIN property.gipa_application o ON o.id=g.review_of LEFT JOIN property.ar_invoice i ON i.id=g.fee_invoice_id`;
  private static gipaShape(r: any) {
    const due = asYmd(r.extendedTo) || asYmd(r.dueOn);
    return { ...r, lodgedOn: asYmd(r.lodgedOn), dueOn: asYmd(r.dueOn), extendedTo: asYmd(r.extendedTo), decidedOn: asYmd(r.decidedOn), dueBy: due,
      overdue: !!due && ['lodged', 'consulting'].includes(r.status) && due < ymd(new Date()),
      processingHours: r.processingHours == null ? null : Number(r.processingHours), processingCharge: money(r.processingCharge), invoiceBalance: money(r.invoiceBalance) };
  }
  async getGipa(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${PropertyInfoService.gipaCols} FROM ${PropertyInfoService.gipaFrom} WHERE g.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('Application not found.');
    return PropertyInfoService.gipaShape(r);
  }
  async listGipa(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status === 'open') where = `WHERE g.status IN ('lodged','consulting')`;
    else if (status) { params.push(status); where = `WHERE g.status=$1`; }
    return (await this.tenant.query<any>(council, `SELECT ${PropertyInfoService.gipaCols} FROM ${PropertyInfoService.gipaFrom} ${where} ORDER BY coalesce(g.extended_to, g.due_on, g.lodged_on), g.created_at LIMIT 500`, params)).map(PropertyInfoService.gipaShape);
  }
  async lodgeGipa(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const kind = ['informal', 'formal'].includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose an informal or a formal application.');
    const sought = trim(dto?.informationSought, 4000);
    if (!sought || sought.length < 20) throw new BadRequestException('Describe the information you are asking for, clearly enough for the council to find it (a few sentences).');
    const customerId = opts.residentCustomerId || (dto?.customerId ? String(dto.customerId) : null);
    const name = customerId ? await this.customerName(council, customerId) : trim(dto?.applicantName, 200);
    if (!name) throw new BadRequestException('Enter the applicant’s name.');
    const today = ymd(new Date());
    let due: string | null = null; let fee = 0;
    if (kind === 'formal') {
      const days = await this.rule(council, 'gipa_formal_days', 'period for deciding a formal application');
      fee = await this.rule(council, 'gipa_formal_fee', 'formal application fee');
      due = await this.addWorkingDays(council, today, days);
    }
    const id = await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('GIPA_NUMBER') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.gipa_application (application_number, kind, customer_id, applicant_name, information_sought, about_self, preferred_format, lodged_on, due_on, lodged_in_app, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [n, kind, customerId, name, sought, dto?.aboutSelf === true, trim(dto?.preferredFormat, 100), today, due, !!opts.residentCustomerId, user])).rows[0].id;
    });
    const g = await this.getGipa(council, id);
    const inv = await this.invoice(council, user, customerId, name, `Information access application ${g.applicationNumber}`, fee);
    if (inv) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.gipa_application SET fee_invoice_id=$2 WHERE id=$1`, [id, inv]));
    return this.getGipa(council, id);
  }
  async reviewable(council: string, id: string) {
    const g = await this.getGipa(council, id);
    let reason: string | null = null; let daysLeft: number | null = null;
    if (g.kind !== 'formal') reason = 'Only a formal application’s decision has an internal review.';
    else if (g.status !== 'decided') reason = 'The application has not been decided yet.';
    else {
      const open = (await this.tenant.query<any>(council, `SELECT application_number FROM property.gipa_application WHERE review_of=$1 AND status <> 'withdrawn' LIMIT 1`, [id]))[0];
      if (open) reason = `An internal review has already been asked for (${open.application_number}).`;
      else {
        const r = (await this.tenant.query<any>(council, `SELECT amount, confirmed_at FROM property.info_rule WHERE code='gipa_review_lodge_days'`))[0];
        if (!r?.confirmed_at) reason = 'The council has not confirmed the period for asking for an internal review yet.';
        else { daysLeft = Number(r.amount) - (await this.workingDaysBetween(council, g.decidedOn!, ymd(new Date()))); if (daysLeft < 0) reason = `The ${Number(r.amount)} working days to ask for an internal review have passed.`; }
      }
    }
    return { application: g, canReview: !reason, reason, daysLeft };
  }
  async askForReview(council: string, user: string | null, id: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const rv = await this.reviewable(council, id);
    if (opts.residentCustomerId && rv.application.customerId !== opts.residentCustomerId) throw new ForbiddenException('That application is not yours.');
    if (!rv.canReview) throw new BadRequestException(rv.reason);
    const grounds = trim(dto?.grounds, 4000);
    if (!grounds || grounds.length < 20) throw new BadRequestException('Explain why the decision should be reviewed (a few sentences).');
    const days = await this.rule(council, 'gipa_review_days', 'period for deciding an internal review');
    const fee = await this.rule(council, 'gipa_review_fee', 'internal review fee');
    const today = ymd(new Date()); const due = await this.addWorkingDays(council, today, days);
    const a = rv.application;
    const newId = await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('GIPA_NUMBER') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.gipa_application (application_number, kind, review_of, customer_id, applicant_name, information_sought, about_self, lodged_on, due_on, lodged_in_app, created_by)
        VALUES ($1,'internal_review',$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [n, id, a.customerId, a.applicantName, grounds, a.aboutSelf, today, due, !!opts.residentCustomerId, user])).rows[0].id;
    });
    const g = await this.getGipa(council, newId);
    const inv = await this.invoice(council, user, a.customerId, a.applicantName, `Internal review ${g.applicationNumber}`, fee);
    if (inv) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.gipa_application SET fee_invoice_id=$2 WHERE id=$1`, [newId, inv]));
    return this.getGipa(council, newId);
  }
  async consultGipa(council: string, user: string | null, id: string) {
    const g = await this.getGipa(council, id);
    if (g.status !== 'lodged') throw new BadRequestException('Only a newly lodged application moves to consultation.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.gipa_application SET status='consulting', updated_at=now() WHERE id=$1`, [id]));
    return this.getGipa(council, id);
  }
  async extendGipa(council: string, user: string | null, id: string, dto: any) {
    const g = await this.getGipa(council, id);
    if (!['lodged', 'consulting'].includes(g.status)) throw new BadRequestException('Only an open application is extended.');
    if (g.kind === 'informal') throw new BadRequestException('An informal application carries no statutory due date to extend.');
    const to = asYmd(dto?.extendedTo); const reason = trim(dto?.reason, 1000);
    if (!to || !g.dueBy || to <= g.dueBy) throw new BadRequestException('The new due date is after the current one.');
    if (!reason) throw new BadRequestException('Record why it is extended (third party consultation, or agreed with the applicant).');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.gipa_application SET extended_to=$2, extension_reason=$3, updated_at=now() WHERE id=$1`, [id, to, reason]));
    await this.tell(council, g.customerId, `${g.applicationNumber}: new due date`, `The council now expects to decide your application by ${to}. ${reason}`, 'InfoAccess', id);
    return this.getGipa(council, id);
  }
  async decideGipa(council: string, user: string | null, id: string, dto: any) {
    const g = await this.getGipa(council, id);
    if (!['lodged', 'consulting'].includes(g.status)) throw new BadRequestException('This application has already been dealt with.');
    const allowed = g.kind === 'internal_review' ? REVIEW_DECISIONS : GIPA_DECISIONS;
    const decision = allowed.includes(dto?.decision) ? dto.decision : null;
    if (!decision) throw new BadRequestException('Choose the decision.');
    if (g.kind === 'internal_review' && user && g.originalDecider && g.originalDecider === user) throw new ForbiddenException('An internal review is decided by an officer other than the one who made the original decision.');
    if (g.kind === 'informal' && decision === 'refused_to_deal') throw new BadRequestException('An informal application is released, refused or not held.');
    const note = trim(dto?.decisionNote, 4000);
    if (!note) throw new BadRequestException('Write the decision and the reasons, as they go to the applicant.');
    const hours = dto?.processingHours === '' || dto?.processingHours == null ? null : Number(dto.processingHours);
    if (hours != null && (!Number.isFinite(hours) || hours < 0 || hours > 999)) throw new BadRequestException('Processing hours are 0 or more.');
    let charge: number | null = null;
    if (hours && hours > 0 && g.kind === 'formal') charge = Math.round(hours * (await this.rule(council, 'gipa_hourly_charge', 'hourly processing charge')) * 100) / 100;
    if (dto?.waiveCharge === true) charge = 0;
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.gipa_application SET status='decided', decision=$2, decision_note=$3, decided_on=current_date, decided_by=$4, processing_hours=$5, processing_charge=$6,
              disclosure_log=$7, updated_at=now() WHERE id=$1`, [id, decision, note, user, hours, charge, dto?.disclosureLog === true && g.kind !== 'informal']));
    if (charge && charge > 0.005 && g.customerId) {
      const inv = await this.invoice(council, user, g.customerId, g.applicantName, `Processing charge, ${g.applicationNumber} (${hours} hours)`, charge);
      if (inv && !g.invoiceNumber) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.gipa_application SET fee_invoice_id=$2 WHERE id=$1`, [id, inv]));
    }
    await this.tell(council, g.customerId, `${g.applicationNumber}: decided`, note.slice(0, 600), 'InfoAccess', id);
    return this.getGipa(council, id);
  }
  async invalidGipa(council: string, user: string | null, id: string, dto: any) {
    const g = await this.getGipa(council, id);
    if (g.status !== 'lodged') throw new BadRequestException('Only a newly lodged application is found invalid.');
    const note = trim(dto?.note, 2000);
    if (!note) throw new BadRequestException('Say what makes it invalid and what the applicant can do, as it goes to them.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.gipa_application SET status='invalid', decision_note=$2, decided_on=current_date, decided_by=$3, updated_at=now() WHERE id=$1`, [id, note, user]));
    await this.tell(council, g.customerId, `${g.applicationNumber}: more is needed`, note.slice(0, 600), 'InfoAccess', id);
    return this.getGipa(council, id);
  }
  async withdrawGipa(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const g = await this.getGipa(council, id);
    if (opts.residentCustomerId && g.customerId !== opts.residentCustomerId) throw new ForbiddenException('That application is not yours.');
    if (!['lodged', 'consulting'].includes(g.status)) throw new BadRequestException('Only an open application is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.gipa_application SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getGipa(council, id);
  }
  /** The disclosure log: decided formal applications the council marked for it.
   *  The applicant's name is never part of it. */
  async disclosureLog(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT application_number AS "applicationNumber", decided_on AS "decidedOn", information_sought AS "informationSought", decision
         FROM property.gipa_application WHERE disclosure_log AND status='decided' ORDER BY decided_on DESC`)).map((r) => ({ ...r, decidedOn: asYmd(r.decidedOn) }));
  }

  // ---- street numbering ---------------------------------------------------------------
  private static addrCols = `a.id, a.request_number AS "requestNumber", a.kind, a.property_id AS "propertyId", p.formatted_address AS address, a.customer_id AS "customerId",
    a.applicant_name AS "applicantName", a.consent_number AS "consentNumber", a.dwellings, a.proposed, a.reason, a.status, a.allocated, a.decision_note AS "decisionNote",
    a.decided_on AS "decidedOn", a.lodged_in_app AS "lodgedInApp", a.created_at AS "lodgedAt", i.invoice_number AS "invoiceNumber", i.balance AS "invoiceBalance"`;
  private static addrFrom = `property.address_request a LEFT JOIN property.property p ON p.id=a.property_id LEFT JOIN property.ar_invoice i ON i.id=a.fee_invoice_id`;
  private static addrShape(r: any) { return { ...r, decidedOn: asYmd(r.decidedOn), invoiceBalance: money(r.invoiceBalance) }; }
  async getAddress(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${PropertyInfoService.addrCols} FROM ${PropertyInfoService.addrFrom} WHERE a.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('Request not found.');
    return PropertyInfoService.addrShape(r);
  }
  async listAddress(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status) { params.push(status); where = `WHERE a.status=$1`; }
    return (await this.tenant.query<any>(council, `SELECT ${PropertyInfoService.addrCols} FROM ${PropertyInfoService.addrFrom} ${where} ORDER BY a.created_at DESC LIMIT 500`, params)).map(PropertyInfoService.addrShape);
  }
  async lodgeAddress(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const kind = ADDRESS_KINDS.includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose numbers for new dwellings, a change of number, or a change of address.');
    const propertyId = String(dto?.propertyId || '');
    if (opts.residentCustomerId && !(await this.ownsProperty(council, opts.residentCustomerId, propertyId))) throw new ForbiddenException('That property is not on your account.');
    if (!(await this.tenant.query<any>(council, `SELECT 1 FROM property.property WHERE id=$1`, [propertyId]))[0]) throw new BadRequestException('Choose the property.');
    const reason = trim(dto?.reason, 2000);
    if (!reason || reason.length < 10) throw new BadRequestException('Say what is needed and why.');
    const dwellings = kind === 'new_dwellings' ? Number(dto?.dwellings) : null;
    if (kind === 'new_dwellings' && (!Number.isInteger(dwellings) || dwellings! < 1 || dwellings! > 500)) throw new BadRequestException('Enter how many dwellings need a number (1 to 500).');
    const consent = trim(dto?.consentNumber, 60);
    if (kind === 'new_dwellings' && !consent) throw new BadRequestException('Enter the development consent or complying development certificate number.');
    const customerId = opts.residentCustomerId || (dto?.customerId ? String(dto.customerId) : null);
    const name = customerId ? await this.customerName(council, customerId) : trim(dto?.applicantName, 200);
    if (!name) throw new BadRequestException('Enter the applicant’s name.');
    const fee = await this.rule(council, 'numbering_fee', 'street numbering fee');
    const id = await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('ADDRESS_REQUEST') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.address_request (request_number, kind, property_id, customer_id, applicant_name, consent_number, dwellings, proposed, reason, lodged_in_app, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [n, kind, propertyId, customerId, name, consent, dwellings, trim(dto?.proposed, 300), reason, !!opts.residentCustomerId, user])).rows[0].id;
    });
    const a = await this.getAddress(council, id);
    const inv = await this.invoice(council, user, customerId, name, `Street numbering ${a.requestNumber}`, fee);
    if (inv) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.address_request SET fee_invoice_id=$2 WHERE id=$1`, [id, inv]));
    return this.getAddress(council, id);
  }
  async allocateAddress(council: string, user: string | null, id: string, dto: any) {
    const a = await this.getAddress(council, id);
    if (a.status !== 'lodged') throw new BadRequestException('This request has already been dealt with.');
    const allocated = trim(dto?.allocated, 2000);
    if (!allocated) throw new BadRequestException('Enter the numbers or address allocated.');
    const note = trim(dto?.note, 2000);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.address_request SET status='allocated', allocated=$2, decision_note=$3, decided_by=$4, decided_on=current_date, updated_at=now() WHERE id=$1`, [id, allocated, note, user]));
    await this.tell(council, a.customerId, `${a.requestNumber}: numbering allocated`, `Allocated: ${allocated}.${note ? ' ' + note : ''}`.slice(0, 600), 'AddressRequests', id);
    return this.getAddress(council, id);
  }
  async refuseAddress(council: string, user: string | null, id: string, dto: any) {
    const a = await this.getAddress(council, id);
    if (a.status !== 'lodged') throw new BadRequestException('This request has already been dealt with.');
    const note = trim(dto?.note, 2000);
    if (!note) throw new BadRequestException('Give the reasons, as they go to the applicant.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.address_request SET status='refused', decision_note=$2, decided_by=$3, decided_on=current_date, updated_at=now() WHERE id=$1`, [id, note, user]));
    await this.tell(council, a.customerId, `${a.requestNumber}: not allocated`, note.slice(0, 600), 'AddressRequests', id);
    return this.getAddress(council, id);
  }
  async withdrawAddress(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const a = await this.getAddress(council, id);
    if (opts.residentCustomerId && a.customerId !== opts.residentCustomerId) throw new ForbiddenException('That request is not yours.');
    if (a.status !== 'lodged') throw new BadRequestException('Only a request not yet decided is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.address_request SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getAddress(council, id);
  }

  // ---- the resident's own view -------------------------------------------------------
  private static strip = (o: any) => { const { customerId, customerName, originalDecider, decidedBy, ...rest } = o; return rest; };
  async residentCertificates(council: string, customerId: string) {
    await this.settle(council);
    const types = (await this.orderTypes(council)).filter((t) => t.residentOrderable).map((t) => ({ typeCode: t.typeCode, label: t.label, fee: t.fee, issuedStraightAway: t.autoIssue }));
    const mapFee = (await this.tenant.query<any>(council, `SELECT amount FROM property.info_rule WHERE code='map_extract_fee' AND confirmed_at IS NOT NULL`))[0];
    const orders = (await this.tenant.query<any>(council, `SELECT ${PropertyInfoService.orderCols} FROM ${PropertyInfoService.orderFrom} WHERE o.customer_id=$1 ORDER BY o.created_at DESC`, [customerId]))
      .map(PropertyInfoService.orderShape).map((o) => ({ ...PropertyInfoService.strip(o), canDownload: o.status === 'issued' && !!o.certificateId, canCancel: o.status === 'awaiting_payment' }));
    return { properties: await this.residentProperties(council, customerId), types, mapExtract: mapFee ? { fee: money(mapFee.amount) } : null, orders };
  }
  async residentAddress(council: string, customerId: string) {
    const fee = (await this.tenant.query<any>(council, `SELECT amount FROM property.info_rule WHERE code='numbering_fee' AND confirmed_at IS NOT NULL`))[0];
    const requests = (await this.tenant.query<any>(council, `SELECT ${PropertyInfoService.addrCols} FROM ${PropertyInfoService.addrFrom} WHERE a.customer_id=$1 ORDER BY a.created_at DESC`, [customerId]))
      .map(PropertyInfoService.addrShape).map((a) => ({ ...PropertyInfoService.strip(a), canWithdraw: a.status === 'lodged' }));
    return { properties: await this.residentProperties(council, customerId), open: !!fee, fee: fee ? money(fee.amount) : null, requests };
  }
  async residentGipa(council: string, customerId: string) {
    const rules = new Map((await this.rules(council)).map((r) => [r.code, r]));
    const formalOpen = ['gipa_formal_fee', 'gipa_formal_days'].every((k) => rules.get(k)?.confirmed);
    const rows = (await this.tenant.query<any>(council, `SELECT ${PropertyInfoService.gipaCols} FROM ${PropertyInfoService.gipaFrom} WHERE g.customer_id=$1 ORDER BY g.created_at DESC`, [customerId])).map(PropertyInfoService.gipaShape);
    const applications: any[] = [];
    for (const g of rows) {
      const rv = g.kind === 'formal' && g.status === 'decided' ? await this.reviewable(council, g.id) : null;
      applications.push({ ...PropertyInfoService.strip(g), canWithdraw: ['lodged', 'consulting'].includes(g.status), canReview: !!rv?.canReview, reviewDaysLeft: rv?.daysLeft ?? null, reviewReason: rv && !rv.canReview ? rv.reason : null });
    }
    return { formalOpen, formalFee: formalOpen ? rules.get('gipa_formal_fee')!.amount : null, formalDays: formalOpen ? rules.get('gipa_formal_days')!.amount : null, applications };
  }

  async dashboard(council: string) {
    await this.settle(council);
    return (await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.certificate_order WHERE status='ready') AS "ordersReady",
              (SELECT count(*)::int FROM property.certificate_order WHERE status='awaiting_payment') AS "ordersAwaitingPayment",
              (SELECT count(*)::int FROM property.gipa_application WHERE status IN ('lodged','consulting')) AS "gipaOpen",
              (SELECT count(*)::int FROM property.gipa_application WHERE status IN ('lodged','consulting') AND coalesce(extended_to, due_on) < current_date) AS "gipaOverdue",
              (SELECT count(*)::int FROM property.address_request WHERE status='lodged') AS "addressWaiting"`))[0];
  }
}
