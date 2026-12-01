import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ApExtrasService } from './ap-extras.service';
import { AiService } from '../ai/ai.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * THE INVOICE CAPTURE QUEUE (build 46, demo requirements C8 and C9).
 *
 *   C8  Supplier invoices arrive two ways: dragged onto the screen (any number
 *       of files at once) or into the AP mailbox, which is an inbound mailbox
 *       (Email In, CRM-09) whose purpose is "Supplier invoices". Each file waits
 *       in one queue with its status (new, read, in progress, done, rejected)
 *       and the name of the officer working on it, so two people never key the
 *       same invoice.
 *   C9  Each file is read on the council's own server (the PDF text layer, or
 *       OCR for a scan: ApExtrasService.capture, common/ocr.service.ts), down to
 *       its lines: description, quantity, unit price and amount, each with how
 *       sure the reader is. Each line is then matched against the supplier's
 *       open order lines (ordered, received and not yet invoiced), with the
 *       best suggestion first. A council can switch on its configured AI as a
 *       cloud reader of the lines (AI governance: document_reader); it is off
 *       until switched on and the text, never the image, is what is sent.
 *
 * Nothing is posted here. The officer opens the item, confirms the matches and
 * saves the bill through the ordinary matching (ProcurementService.matchInvoice),
 * which keeps every check it already makes.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (v: string) => Number(String(v).replace(/[,$\s]/g, ''));
const words = (s: string) => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2));

export type InvoiceLine = { description: string; quantity: number | null; unitPrice: number | null; amount: number; confidence: number };

/** The lines of an invoice from its text. A line ends in an amount; before it
 *  may be a quantity and a unit price. Totals, GST and subtotal lines are not lines. */
export function readLines(text: string, baseConfidence = 95): InvoiceLine[] {
  const out: InvoiceLine[] = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const l = raw.replace(/\s+/g, ' ').trim();
    if (!l || /\b(sub\s*total|total|gst|balance|amount due|tax|freight total|invoice|abn|due date|bsb|account)\b/i.test(l)) continue;
    let m = l.match(/^(.*?[A-Za-z].*?)\s+(\d+(?:\.\d+)?)\s*(?:x|@|ea|each|hrs?|units?)?\s+\$?([\d,]+\.\d{2})\s+\$?([\d,]+\.\d{2})$/i);
    if (m) {
      const q = Number(m[2]), up = num(m[3]), amt = num(m[4]);
      const consistent = Math.abs(r2(q * up) - amt) <= 0.02;
      out.push({ description: m[1].trim(), quantity: q, unitPrice: up, amount: amt, confidence: Math.min(baseConfidence, consistent ? 95 : 60) });
      continue;
    }
    m = l.match(/^(.*?[A-Za-z].*?)\s+\$?([\d,]+\.\d{2})$/);
    if (m && m[1].length >= 3) out.push({ description: m[1].trim(), quantity: null, unitPrice: null, amount: num(m[2]), confidence: Math.min(baseConfidence, 70) });
  }
  return out.slice(0, 60);
}

@Injectable()
export class ApCaptureService {
  constructor(private readonly tenant: TenantService, private readonly extras: ApExtrasService, @Optional() private readonly ai?: AiService) {}

  /** C8: one or many files dropped on the screen. Each is read as it arrives. */
  async upload(council: string, user: string | null, dto: any) {
    const files: any[] = Array.isArray(dto?.files) ? dto.files : [];
    if (!files.length) throw new BadRequestException('Choose or drop at least one invoice file.');
    if (files.length > 25) throw new BadRequestException('Up to 25 files at a time.');
    const ids: string[] = [];
    for (const f of files) {
      const buf = Buffer.from(String(f?.dataBase64 || ''), 'base64');
      if (!buf.length) throw new BadRequestException(`${f?.fileName || 'A file'} is empty.`);
      if (buf.length > 15 * 1024 * 1024) throw new BadRequestException(`${f?.fileName || 'A file'} is larger than 15 MB.`);
      const [row] = await this.tenant.query<any>(council,
        `INSERT INTO property.ap_capture_item (source, file_name, mime, bytes, content, created_by) VALUES ('upload',$1,$2,$3,$4,$5) RETURNING id`,
        [String(f?.fileName || 'invoice').slice(0, 200), f?.contentType || null, buf.length, buf, user]);
      ids.push(row.id);
    }
    for (const id of ids) await this.read(council, id).catch(() => undefined);
    return { added: ids.length, ids };
  }

  /** Read every item still new (the mailbox puts them here unread). */
  async readNew(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT id FROM property.ap_capture_item WHERE status='new' ORDER BY created_at LIMIT 20`);
    for (const r of rows) await this.read(council, r.id).catch(() => undefined);
    return { read: rows.length };
  }

  /** C9: the header fields, the lines and the match suggestions for one item. */
  async read(council: string, id: string) {
    const [it] = await this.tenant.query<any>(council, `SELECT id, content, file_name FROM property.ap_capture_item WHERE id=$1`, [id]);
    if (!it) throw new NotFoundException('That item is not in the queue.');
    try {
      const head: any = await this.extras.capture(council, { fileBase64: Buffer.from(it.content).toString('base64'), keepText: true });
      const base = head?.ocr ? Math.max(30, Math.min(95, Number(head.ocr.confidence) || 50)) : 95;
      let lines = readLines(head?.text || '', base);
      let engine = head?.ocr ? 'ocr' : 'text';
      const [cfg] = await this.tenant.query<any>(council, `SELECT cloud_reader FROM property.ap_settings WHERE id=1`);
      if (cfg?.cloud_reader && this.ai && head?.text) {
        const got = await this.ai.completeJson<any>(council,
          'You read supplier invoices for a council. Reply with JSON only: {"lines":[{"description":"","quantity":null,"unitPrice":null,"amount":0}]}. Leave out totals, GST and freight summaries.',
          String(head.text).slice(0, 12000), { maxTokens: 1500, timeoutMs: 20000 }).catch(() => null);
        if (Array.isArray(got?.lines) && got.lines.length) {
          lines = got.lines.filter((l: any) => l && Number(l.amount) > 0).slice(0, 60).map((l: any) => ({ description: String(l.description || '').slice(0, 300), quantity: l.quantity == null ? null : Number(l.quantity), unitPrice: l.unitPrice == null ? null : Number(l.unitPrice), amount: r2(l.amount), confidence: 80 }));
          engine = 'cloud';
        }
      }
      const reading = { ...head, text: undefined, lines, engine, lowConfidence: lines.filter((l) => l.confidence < 70).length };
      const suggestions = await this.suggest(council, head?.fields?.creditor?.id || null, lines);
      await this.tenant.query(council, `UPDATE property.ap_capture_item SET status=CASE WHEN status='new' THEN 'read' ELSE status END, reading=$2::jsonb, suggestions=$3::jsonb, updated_at=now() WHERE id=$1`,
        [id, JSON.stringify(reading), JSON.stringify(suggestions)]);
      return { reading, suggestions };
    } catch (e: any) {
      await this.tenant.query(council, `UPDATE property.ap_capture_item SET status='failed', note=$2, updated_at=now() WHERE id=$1`, [id, String(e?.message || e).slice(0, 400)]);
      throw e;
    }
  }

  /** C9: each invoice line against the supplier's open order lines, best first. */
  async suggest(council: string, creditorId: string | null, lines: InvoiceLine[]) {
    if (!creditorId || !UUID.test(creditorId)) return lines.map(() => []);
    const open = await this.tenant.query<any>(council,
      `SELECT l.id AS "poLineId", po.id AS "poId", po.po_number AS "poNumber", l.description, l.unit_price AS "unitPrice",
              (l.quantity_received - l.quantity_invoiced) AS invoiceable, l.quantity, l.quantity_invoiced AS invoiced
         FROM property.purchase_order_line l JOIN property.purchase_order po ON po.id=l.po_id
        WHERE po.creditor_id=$1 AND po.status IN ('approved','sent','part_received','received','part_invoiced')
          AND l.quantity_invoiced < l.quantity ORDER BY po.order_date DESC LIMIT 200`, [creditorId]);
    return lines.map((il) => {
      const w = words(il.description);
      return open.map((ol: any) => {
        const ow = words(ol.description);
        const overlap = w.size && ow.size ? [...w].filter((x) => ow.has(x)).length / Math.max(w.size, ow.size) : 0;
        const price = il.unitPrice != null && Number(ol.unitPrice) > 0 ? 1 - Math.min(1, Math.abs(il.unitPrice - Number(ol.unitPrice)) / Number(ol.unitPrice)) : 0;
        const qtyFits = il.quantity == null || il.quantity <= Number(ol.invoiceable) + 0.0001;
        const score = Math.round((overlap * 0.6 + price * 0.3 + (qtyFits ? 0.1 : 0)) * 100);
        return { ...ol, invoiceable: Number(ol.invoiceable), unitPrice: Number(ol.unitPrice), score, qtyFits };
      }).filter((x: any) => x.score >= 20).sort((a: any, b: any) => b.score - a.score).slice(0, 3);
    });
  }

  list(council: string, status?: string) {
    return this.tenant.query(council,
      `SELECT i.id, i.source, i.file_name AS "fileName", i.bytes, i.from_email AS "fromEmail", i.subject, i.status, i.claimed_name AS "claimedBy", i.claimed_by AS "claimedById",
              i.claimed_at AS "claimedAt", i.created_at AS "receivedAt", i.note, b.bill_number AS "billNumber",
              i.reading #>> '{fields,creditor,name}' AS supplier, i.reading #>> '{fields,invoiceNumber}' AS "invoiceNumber", (i.reading #>> '{fields,total}')::numeric AS total,
              jsonb_array_length(COALESCE(i.reading->'lines','[]'::jsonb)) AS lines, (i.reading->>'lowConfidence')::int AS "lowConfidence"
         FROM property.ap_capture_item i LEFT JOIN property.ap_invoice b ON b.id=i.invoice_id
        WHERE ($1::text IS NULL OR i.status=$1) ORDER BY i.created_at DESC LIMIT 500`, [status || null]);
  }

  async get(council: string, id: string) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT id, source, file_name AS "fileName", mime, status, reading, suggestions, claimed_name AS "claimedBy", note, invoice_id AS "invoiceId" FROM property.ap_capture_item WHERE id=$1`, [id]);
    if (!r) throw new NotFoundException('That item is not in the queue.');
    return r;
  }

  async file(council: string, id: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT file_name, mime, content FROM property.ap_capture_item WHERE id=$1`, [id]);
    if (!r) throw new NotFoundException('That item is not in the queue.');
    return { name: r.file_name, mime: r.mime || 'application/octet-stream', data: Buffer.from(r.content) };
  }

  /** C8: who is working on it. One officer at a time; a stale claim (a day) can be taken over. */
  async claim(council: string, user: string | null, id: string) {
    if (!user) throw new ForbiddenException('Sign in to work on an invoice.');
    return this.tenant.withUser(council, user, async (c) => {
      const it = (await c.query(`SELECT status, claimed_by, claimed_name, claimed_at FROM property.ap_capture_item WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!it) throw new NotFoundException('That item is not in the queue.');
      if (['done', 'rejected'].includes(it.status)) throw new BadRequestException('That invoice has already been dealt with.');
      if (it.claimed_by && it.claimed_by !== user && it.claimed_at && Date.now() - new Date(it.claimed_at).getTime() < 86400000) {
        throw new BadRequestException(`${it.claimed_name || 'Another officer'} is working on this invoice.`);
      }
      const me = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0];
      await c.query(`UPDATE property.ap_capture_item SET status='in_progress', claimed_by=$2, claimed_name=$3, claimed_at=now(), updated_at=now() WHERE id=$1`, [id, user, me?.display_name || null]);
      return { ok: true, status: 'in_progress' };
    });
  }

  async release(council: string, user: string | null, id: string) {
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ap_capture_item SET status='read', claimed_by=NULL, claimed_name=NULL, claimed_at=NULL, updated_at=now() WHERE id=$1 AND status='in_progress'`, [id]));
    return { ok: true };
  }

  async finish(council: string, user: string | null, id: string, dto: any) {
    const outcome = dto?.outcome === 'rejected' ? 'rejected' : 'done';
    if (outcome === 'rejected' && !String(dto?.note || '').trim()) throw new BadRequestException('Say why the file is set aside.');
    if (dto?.invoiceId && !UUID.test(String(dto.invoiceId))) throw new BadRequestException('That bill is not recognised.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.ap_capture_item SET status=$2, invoice_id=COALESCE($3::uuid, invoice_id), note=COALESCE($4, note), updated_at=now() WHERE id=$1`,
      [id, outcome, dto?.invoiceId || null, dto?.note ? String(dto.note).slice(0, 400) : null]));
    return { ok: true, status: outcome };
  }
}
