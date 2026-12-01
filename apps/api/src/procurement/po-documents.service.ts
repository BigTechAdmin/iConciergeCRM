import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { buildPdf, Block, Run } from '../common/pdf';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * THE PURCHASE ORDER AS A DOCUMENT (build 46, demo requirements C3, C4, C5, C7).
 *
 *   C3  The order prints in the council's layout, portrait or landscape (one
 *       setting, Procurement settings), with who asked for it, who authorised it
 *       and under which delegation, the council's terms, and a "Received in good
 *       order and condition" block that the goods receipt fills.
 *   C4  It is emailed to the supplier's orders address (a creditor field, the
 *       ordinary email when that is blank). The council chooses: sent when the
 *       order is approved, sent by hand, or held by the requisitioner until they
 *       release it. Every send is logged, the PDF is filed to the order's
 *       records, and a failed send waits on a worklist. With email not set up a
 *       send is logged as off and nothing leaves the building.
 *   C5  A service is receipted like goods (the receipt says which), with the
 *       name of the person who signed for it. An invoice waiting on a receipt
 *       prompts the requisitioner, and a bill shows both signatures (receipt and
 *       approval) and is held while either is missing, where the council says so.
 *   C7  Each order line says what is ordered, received, invoiced and still
 *       outstanding, and the order says "partially completed" until it is done.
 * ===========================================================================*/
const money = (n: any) => `$${r2(n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const d = (v: any) => (v ? new Date(v).toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney' }) : '');
const run = (text: any, style?: 'bold' | 'italic'): Run[] => [{ text: String(text ?? ''), ...(style ? { style } : {}) }];

@Injectable()
export class PoDocumentsService {
  constructor(private readonly tenant: TenantService, private readonly email: EmailService, private readonly attachments: AttachmentsService) {}

  private async load(council: string, poId: string) {
    const [po] = await this.tenant.query<any>(council,
      `SELECT po.*, cr.name AS supplier, cr.creditor_number, COALESCE(NULLIF(cr.orders_email,''), cr.email) AS orders_email, cr.abn AS supplier_abn,
              concat_ws(', ', cr.postal_line1, cr.postal_line2, cr.postal_suburb, cr.postal_state, cr.postal_postcode) AS supplier_address,
              rq.req_number, rq.requested_name, rq.requested_by,
              au.display_name AS authorised_by, au2.display_name AS second_by
         FROM property.purchase_order po JOIN property.ap_creditor cr ON cr.id=po.creditor_id
         LEFT JOIN property.purchase_requisition rq ON rq.id=po.requisition_id
         LEFT JOIN platform.app_user au ON au.id=po.first_approved_by
         LEFT JOIN platform.app_user au2 ON au2.id=po.second_approved_by
        WHERE po.id=$1`, [poId]);
    if (!po) throw new NotFoundException('Purchase order not found');
    const lines = await this.tenant.query<any>(council,
      `SELECT l.line_no, l.description, l.quantity, l.unit, l.unit_price, l.line_total, l.quantity_received, l.quantity_invoiced, a.code AS account
         FROM property.purchase_order_line l LEFT JOIN property.gl_account a ON a.id=l.account_id WHERE l.po_id=$1 ORDER BY l.line_no`, [poId]);
    const receipts = await this.tenant.query<any>(council,
      `SELECT grn_number, received_date, received_name, docket_ref, receipt_kind, signed_name, signed_at FROM property.goods_receipt
        WHERE po_id=$1 AND status <> 'cancelled' ORDER BY received_date DESC, created_at DESC`, [poId]);
    const [cfg] = await this.tenant.query<any>(council, `SELECT po_layout, po_terms, po_email_mode FROM property.procurement_settings WHERE id=1`);
    const [cn] = await this.tenant.query<any>(council, `SELECT name, settings #>> '{rates,notice,abn}' AS abn FROM platform.council ORDER BY created_at LIMIT 1`).catch(() => [] as any[]);
    return { po, lines, receipts, cfg: cfg || {}, council: cn || {} };
  }

  /** C7: what each line still has to come, and whether the order is partly done. */
  async progress(council: string, poId: string) {
    const { po, lines } = await this.load(council, poId);
    const out = lines.map((l: any) => ({
      lineNo: l.line_no, description: l.description, ordered: Number(l.quantity), received: Number(l.quantity_received), invoiced: Number(l.quantity_invoiced),
      outstandingToReceive: r2(Math.max(0, Number(l.quantity) - Number(l.quantity_received))),
      outstandingToInvoice: r2(Math.max(0, Number(l.quantity) - Number(l.quantity_invoiced))),
      outstandingValue: r2(Math.max(0, Number(l.quantity) - Number(l.quantity_invoiced)) * Number(l.unit_price)),
    }));
    const any = out.some((l: any) => l.invoiced > 0 || l.received > 0);
    const done = out.every((l: any) => l.outstandingToInvoice <= 0.0001);
    return { poNumber: po.po_number, status: po.status, completion: done ? 'completed' : any ? 'partially completed' : 'not started', lines: out,
      outstandingValue: r2(out.reduce((t: number, l: any) => t + l.outstandingValue, 0)) };
  }

  /** C3: the order as a PDF, in the council's layout (or the one asked for). */
  async pdf(council: string, poId: string, layout?: string) {
    const { po, lines, receipts, cfg, council: cn } = await this.load(council, poId);
    const landscape = (layout || cfg.po_layout) === 'landscape';
    const blocks: Block[] = [];
    blocks.push({ kind: 'table', rows: [
      [run('Order number', 'bold'), run(po.po_number), run('Order date', 'bold'), run(d(po.order_date))],
      [run('Supplier', 'bold'), run(`${po.supplier}${po.creditor_number ? ` (${po.creditor_number})` : ''}`), run('Required by', 'bold'), run(d(po.required_date) || 'Not set')],
      [run('Supplier address', 'bold'), run(po.supplier_address || ''), run('Supplier ABN', 'bold'), run(po.supplier_abn || '')],
      [run('Deliver to', 'bold'), run(po.delivery_to || ''), run('Delivery instructions', 'bold'), run(po.delivery_instructions || '')],
      [run('Requisitioner', 'bold'), run(po.requested_name ? `${po.requested_name}${po.req_number ? ` (requisition ${po.req_number})` : ''}` : 'Raised directly'), run('Payment terms', 'bold'), run(`${po.terms_days || 30} days`)],
      [run('Authorised officer', 'bold'), run(po.authorised_by ? `${po.authorised_by}${po.first_approved_position ? `, ${po.first_approved_position}` : ''}` : 'Not yet authorised'),
       run('Delegation', 'bold'), run(po.first_approved_via ? String(po.first_approved_via).replace(/_/g, ' ') : '')],
      ...(po.second_by ? [[run('Second approval', 'bold'), run(po.second_by), run('Approved on', 'bold'), run(d(po.second_approved_at))]] : []),
    ] });
    blocks.push({ kind: 'spacer', height: 8 });
    blocks.push({ kind: 'table', head: landscape ? ['Line', 'Description', 'Account', 'Quantity', 'Unit', 'Unit price', 'Amount'] : ['Line', 'Description', 'Quantity', 'Unit price', 'Amount'],
      align: landscape ? ['left', 'left', 'left', 'right', 'left', 'right', 'right'] : ['left', 'left', 'right', 'right', 'right'],
      rows: lines.map((l: any) => landscape
        ? [run(l.line_no), run(l.description), run(l.account || ''), run(Number(l.quantity)), run(l.unit || ''), run(money(l.unit_price)), run(money(l.line_total))]
        : [run(l.line_no), run(l.description), run(`${Number(l.quantity)}${l.unit ? ` ${l.unit}` : ''}`), run(money(l.unit_price)), run(money(l.line_total))]) });
    blocks.push({ kind: 'table', align: ['left', 'right'], rows: [
      [run('Subtotal', 'bold'), run(money(po.subtotal))], [run('GST', 'bold'), run(money(po.gst))], [run('Total', 'bold'), run(money(po.total), 'bold')]] });
    if (cfg.po_terms) { blocks.push({ kind: 'heading', level: 3, text: 'Terms and conditions' }); for (const p of String(cfg.po_terms).split(/\n{2,}/)) blocks.push({ kind: 'para', runs: run(p.replace(/\n/g, ' ')) }); }
    blocks.push({ kind: 'heading', level: 3, text: 'Received in good order and condition' });
    const g = receipts[0];
    blocks.push({ kind: 'table', rows: [
      [run('Received by', 'bold'), run(g ? (g.signed_name || g.received_name || '') : ''), run('Date', 'bold'), run(g ? d(g.received_date) : '')],
      [run('Receipt', 'bold'), run(g ? `${g.grn_number}${g.receipt_kind === 'service' ? ' (service delivered)' : ''}` : ''), run('Docket', 'bold'), run(g?.docket_ref || '')],
      [run('Signature', 'bold'), run(g?.signed_name ? `Signed by ${g.signed_name} ${d(g.signed_at)}` : '____________________________'), run('', 'bold'), run('')],
    ] });
    const pdf = buildPdf(blocks, { title: `Purchase order ${po.po_number}`, masthead: cn.name || null, author: cn.name || 'iConciergeCRM', footer: `Purchase order ${po.po_number}${cn.abn ? ` · ABN ${cn.abn}` : ''}`, landscape });
    return { pdf, fileName: `Purchase order ${po.po_number}.pdf`, po, layout: landscape ? 'landscape' : 'portrait' };
  }

  /** C4: email the order to the supplier's orders address, log it and file it. */
  async send(council: string, user: string | null, poId: string, opts: { mode?: 'auto' | 'manual'; to?: string; release?: boolean } = {}) {
    const { po, cfg } = await this.load(council, poId);
    if (!['approved', 'sent', 'part_received', 'received', 'part_invoiced'].includes(po.status)) throw new BadRequestException('Only an approved order can be sent to the supplier.');
    const mode = opts.mode || 'manual';
    if (po.email_hold && !opts.release) {
      await this.log(council, poId, null, mode, 'held', 'The requisitioner is holding this order. Release it to send it.', null, null, user);
      return { status: 'held' };
    }
    const to = String(opts.to || po.orders_email || '').trim();
    if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
      await this.log(council, poId, to || null, mode, 'failed', 'The supplier has no orders email (or ordinary email) on its creditor record.', null, null, user);
      return { status: 'failed', reason: 'no email' };
    }
    const doc = await this.pdf(council, poId);
    let recordId: string | null = null;
    try {
      const att: any = await this.attachments.upload(council, user, { entityCode: 'purchase_order', recordId: poId, fileName: doc.fileName, contentType: 'application/pdf', dataBase64: doc.pdf.toString('base64'), docType: 'purchase_order' });
      recordId = att?.id || null;
    } catch { /* filing never stops the send */ }
    if (!(await this.email.canSend(council).catch(() => false))) {
      await this.log(council, poId, to, mode, 'off', 'Email is not set up for this council, so the order was filed but not emailed.', doc.layout, recordId, user);
      return { status: 'off', to, filed: !!recordId };
    }
    try {
      await this.email.send(council, { to, subject: `Purchase order ${po.po_number}`, html: `<p>Please find attached purchase order ${po.po_number}. Quote the order number on your invoice.</p>`,
        attachments: [{ filename: doc.fileName, contentType: 'application/pdf', content: doc.pdf }] }, { userId: user, logComms: false });
      await this.log(council, poId, to, mode, 'sent', null, doc.layout, recordId, user);
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.purchase_order SET status=CASE WHEN status='approved' THEN 'sent' ELSE status END, sent_at=COALESCE(sent_at, now()), email_hold=false WHERE id=$1`, [poId]));
      return { status: 'sent', to, filed: !!recordId };
    } catch (e: any) {
      await this.log(council, poId, to, mode, 'failed', String(e?.message || e).slice(0, 500), doc.layout, recordId, user);
      return { status: 'failed', reason: String(e?.message || e) };
    }
  }

  /** After approval: send by itself when the council says so; hold when the requisitioner asked. */
  async afterApproval(council: string, user: string | null, poId: string) {
    const [cfg] = await this.tenant.query<any>(council, `SELECT po_email_mode FROM property.procurement_settings WHERE id=1`);
    if (cfg?.po_email_mode === 'hold') { await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.purchase_order SET email_hold=true WHERE id=$1`, [poId])); return { status: 'held' }; }
    if (cfg?.po_email_mode === 'auto') return this.send(council, user, poId, { mode: 'auto' });
    return { status: 'manual' };
  }

  private async log(council: string, poId: string, to: string | null, mode: string, status: string, error: string | null, layout: string | null, recordId: string | null, user: string | null) {
    await this.tenant.query(council, `INSERT INTO property.po_send_log (po_id, to_email, mode, status, error, layout, record_id, sent_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [poId, to, mode, status, error, layout, recordId, user]);
  }

  sendLog(council: string, poId: string) {
    return this.tenant.query(council, `SELECT l.id, l.to_email AS "to", l.mode, l.status, l.error, l.layout, l.created_at AS "at", u.display_name AS "by"
      FROM property.po_send_log l LEFT JOIN platform.app_user u ON u.id=l.sent_by WHERE l.po_id=$1 ORDER BY l.created_at DESC`, [poId]);
  }

  /** C4: the worklist of orders whose last send failed or is held. */
  failedSends(council: string) {
    return this.tenant.query(council,
      `SELECT DISTINCT ON (l.po_id) l.po_id AS "poId", po.po_number AS "poNumber", cr.name AS supplier, l.status, l.error, l.to_email AS "to", l.created_at AS "at"
         FROM property.po_send_log l JOIN property.purchase_order po ON po.id=l.po_id JOIN property.ap_creditor cr ON cr.id=po.creditor_id
        ORDER BY l.po_id, l.created_at DESC`).then((rows: any[]) => rows.filter((r) => r.status === 'failed' || r.status === 'held'));
  }

  /** C5: a receipt for a service, signed for by the person who saw it delivered. */
  async signReceipt(council: string, user: string | null, grnId: string, dto: any) {
    const name = String(dto?.signedName || '').trim();
    if (!name) throw new BadRequestException('Give the name of the person signing for the goods or service.');
    const kind = dto?.receiptKind === 'service' ? 'service' : dto?.receiptKind === 'goods' ? 'goods' : null;
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.goods_receipt SET signed_name=$2, signed_at=now(), signed_by=$3, receipt_kind=COALESCE($4, receipt_kind) WHERE id=$1 RETURNING po_id`, [grnId, name.slice(0, 120), user, kind]));
    if (!r.rowCount) throw new NotFoundException('Receipt not found');
    return { ok: true };
  }

  /** C5: bills waiting on a receipt, with the requisitioner to prompt; and both signatures on a bill. */
  async waitingOnReceipt(council: string) {
    return this.tenant.query(council,
      `SELECT i.id AS "invoiceId", i.bill_number AS "billNumber", i.total, po.po_number AS "poNumber", rq.requested_name AS requisitioner, u.email AS "requisitionerEmail", i.receipt_prompted_at AS "promptedAt"
         FROM property.ap_invoice i JOIN property.purchase_order po ON po.id=i.purchase_order_id
         LEFT JOIN property.purchase_requisition rq ON rq.id=po.requisition_id LEFT JOIN platform.app_user u ON u.id=rq.requested_by
        WHERE i.status IN ('draft','awaiting_approval','held','approved') AND NOT EXISTS (SELECT 1 FROM property.goods_receipt g WHERE g.po_id=po.id AND g.status <> 'cancelled')
        ORDER BY i.created_at`).catch(() => [] as any[]);
  }

  async promptRequisitioner(council: string, user: string | null, invoiceId: string) {
    const [x] = (await this.waitingOnReceipt(council)).filter((r: any) => r.invoiceId === invoiceId);
    if (!x) throw new BadRequestException('That bill is not waiting on a receipt.');
    let sent = false;
    if (x.requisitionerEmail && await this.email.canSend(council).catch(() => false)) {
      await this.email.sendQueued(council, { to: x.requisitionerEmail, subject: `Please receipt order ${x.poNumber}`, html: `<p>An invoice (${x.billNumber}) has arrived for order ${x.poNumber}. Please record the goods or service as received so it can be paid.</p>` }, { userId: user, logComms: false, dedupeKey: `po-receipt-prompt:${invoiceId}:${new Date().toISOString().slice(0, 10)}` }).catch(() => undefined);
      sent = true;
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ap_invoice SET receipt_prompted_at=now() WHERE id=$1`, [invoiceId]));
    return { prompted: true, emailed: sent, to: x.requisitionerEmail || null };
  }

  async signatures(council: string, invoiceId: string) {
    const [x] = await this.tenant.query<any>(council,
      `SELECT i.id, i.status, i.approved_at, au.display_name AS approver, po.id AS po_id,
              (SELECT row_to_json(g) FROM (SELECT g.signed_name, g.received_name, g.signed_at, g.received_date, g.receipt_kind FROM property.goods_receipt g WHERE g.po_id=po.id AND g.status <> 'cancelled' ORDER BY g.received_date DESC LIMIT 1) g) AS receipt,
              (SELECT receipt_signatures_required FROM property.procurement_settings WHERE id=1) AS required
         FROM property.ap_invoice i LEFT JOIN property.purchase_order po ON po.id=i.purchase_order_id LEFT JOIN platform.app_user au ON au.id=i.approved_by
        WHERE i.id=$1`, [invoiceId]);
    if (!x) throw new NotFoundException('Bill not found');
    const receiptSigned = !!(x.receipt?.signed_name || x.receipt?.received_name);
    const missing = [!receiptSigned && x.po_id ? 'the receipt signature' : null, !x.approver ? 'the approval' : null].filter(Boolean) as string[];
    return { receipt: x.receipt || null, approval: x.approver ? { name: x.approver, at: x.approved_at } : null, required: !!x.required, missing, hold: !!x.required && !!x.po_id && !receiptSigned };
  }
}
