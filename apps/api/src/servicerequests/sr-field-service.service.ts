import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { AgencyExchangeService } from '../exchange/agency-exchange.service';
import { secrets } from '../identity/secret-store';
import { INBOUND_SECRET } from '../identity/sealed-columns';
import { SrService } from './sr.service';

/* =============================================================================
 * FIELD SERVICE CONNECTOR (build 34, CRM compliance pack item 20).
 *
 * Built on the outside connections exchange (exchange/agency-exchange.service),
 * which already queues, signs, retries with back-off, records every attempt and
 * lets an officer send a failed message again. The field service system is one
 * more channel on it, "field_service", so there is one queue, one log and one
 * screen for everything the council sends out.
 *
 * OUT. A request becomes a work order with its type, location, description,
 * priority, due date and up to five photos. The council maps its request types,
 * priorities and field names to the other system's on screen
 * (property.field_service_map). Sent by hand from the request, or automatically
 * for the mapped types when the council switches that on. The transport is the
 * channel's: REST to the system's interface, REST through the council's
 * integration platform, or a file (to a folder or an SFTP destination).
 *
 * BACK. The other system posts status, notes, completion details and photos to
 * /api/field-service/inbound, signed with the shared secret (HMAC SHA-256 over
 * the body, in X-Signature). The note and photos are written to the request as
 * an internal comment, the mapped status is applied through the ordinary change
 * of status (so the workflow, the history and the resident's notice behave as
 * they would for an officer), and the update is recorded in communications.
 *
 * FAILURES. The exchange retries; a message given up on, or rejected, is noted on
 * the request, and System Health counts failing outside connections and alerts.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ['type', 'status_in', 'field', 'priority'] as const;
const FIELDS = ['reference', 'type', 'typeName', 'address', 'latitude', 'longitude', 'description', 'priority', 'dueDate', 'photos', 'category', 'receivedAt'];
const PHOTO_LIMIT = 5;
const PHOTO_MAX = 5 * 1024 * 1024;

export function signatureOk(raw: Buffer | undefined, secret: string | null, header: string | undefined): boolean {
  if (!raw || !secret || !header) return false;
  const got = String(header).replace(/^sha256=/i, '').trim().toLowerCase();
  const want = createHmac('sha256', secret).update(raw).digest('hex');
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

@Injectable()
export class SrFieldServiceService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('FieldService');
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  constructor(private readonly tenant: TenantService, private readonly exchange: AgencyExchangeService, private readonly sr: SrService) {}

  onModuleInit() {
    this.exchange.onOutcome('service_request', (council, o) => this.outcome(council, o));
    if (process.env.FIELD_SERVICE_AUTO === 'false') return;
    const every = Math.max(1000, Number(process.env.FIELD_SERVICE_POLL_MS || 30000));
    this.timer = setInterval(() => { void this.tick(); }, every);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      for (const council of this.tenant.councils()) {
        try { await this.autoSend(council); } catch (e: any) { if (!/does not exist/.test(String(e?.message))) this.log.warn(`${council}: ${e?.message || e}`); }
      }
    } finally { this.running = false; }
  }

  // ===========================================================================
  //  THE MAPPING
  // ===========================================================================
  async mapping(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT id, kind, local_value AS "localValue", remote_value AS "remoteValue", updated_at AS "updatedAt" FROM property.field_service_map ORDER BY kind, local_value`);
    const types = await this.tenant.query<any>(council, `SELECT code, name FROM property.sr_request_type WHERE is_active ORDER BY name`);
    const statuses = await this.tenant.query<any>(council, `SELECT code, name, is_final AS "isFinal" FROM property.sr_status ORDER BY sort_order NULLS LAST, name`).catch(() =>
      this.tenant.query<any>(council, `SELECT code, name, is_final AS "isFinal" FROM property.sr_status ORDER BY name`));
    return { rows, types, statuses, fields: FIELDS, priorities: ['low', 'normal', 'high', 'urgent'] };
  }

  async saveMapping(council: string, user: string | null, b: any) {
    const kind = String(b?.kind || '');
    if (!(KINDS as readonly string[]).includes(kind)) throw new BadRequestException('Choose what is being mapped: a request type, a returned status, a field or a priority.');
    const local = String(b?.localValue || '').trim().slice(0, 120);
    const remote = String(b?.remoteValue ?? '').trim().slice(0, 200);
    if (!local) throw new BadRequestException(kind === 'status_in' ? 'Enter the status the other system sends.' : 'Choose the value in iConciergeCRM.');
    if (kind === 'status_in' && remote && !(await this.tenant.query(council, `SELECT 1 FROM property.sr_status WHERE code=$1`, [remote])).length)
      throw new BadRequestException('Choose an iConciergeCRM status for it.');
    if (kind === 'type' && !(await this.tenant.query(council, `SELECT 1 FROM property.sr_request_type WHERE code=$1`, [local])).length)
      throw new BadRequestException('Choose a request type.');
    if (kind === 'field' && !FIELDS.includes(local)) throw new BadRequestException('Choose one of the work order fields.');
    if (!remote) {
      await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.field_service_map WHERE kind=$1 AND local_value=$2`, [kind, local]));
      return this.mapping(council);
    }
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.field_service_map (kind, local_value, remote_value, updated_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (kind, local_value) DO UPDATE SET remote_value=$3, updated_by=$4, updated_at=now()`, [kind, local, remote, user]));
    return this.mapping(council);
  }

  private async maps(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT kind, local_value, remote_value FROM property.field_service_map`);
    const m: Record<string, Map<string, string>> = { type: new Map(), status_in: new Map(), field: new Map(), priority: new Map() };
    for (const r of rows) m[r.kind]?.set(r.local_value, r.remote_value);
    return m;
  }

  // ===========================================================================
  //  OUT: THE WORK ORDER
  // ===========================================================================
  /** The work order as the other system receives it, with the council's field names. */
  async workOrder(council: string, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('That is not a request id.');
    const [r] = await this.tenant.query<any>(council,
      `SELECT sr.id, sr.reference_number, sr.description, sr.location_text, sr.latitude, sr.longitude, sr.priority, sr.due_date, sr.received_date,
              t.code AS type_code, t.name AS type_name, c.name AS category_name
         FROM property.service_request sr LEFT JOIN property.sr_request_type t ON t.id=sr.type_id LEFT JOIN property.sr_category c ON c.id=sr.category_id
        WHERE sr.id=$1 AND sr.deleted_at IS NULL`, [id]).catch(async () => this.tenant.query<any>(council,
      `SELECT sr.id, sr.reference_number, sr.description, sr.location_text, sr.latitude, sr.longitude, sr.priority, sr.due_date, sr.received_date,
              t.code AS type_code, t.name AS type_name, NULL AS category_name
         FROM property.service_request sr LEFT JOIN property.sr_request_type t ON t.id=sr.type_id WHERE sr.id=$1 AND sr.deleted_at IS NULL`, [id]));
    if (!r) throw new NotFoundException('There is no such request.');
    const m = await this.maps(council);
    const photos: any[] = [];
    const atts = await this.tenant.query<any>(council,
      `SELECT id FROM property.sr_attachment WHERE request_id=$1 AND content_type LIKE 'image/%' AND byte_size <= $2 ORDER BY created_at LIMIT ${PHOTO_LIMIT}`, [id, PHOTO_MAX]);
    for (const a of atts) {
      try {
        const o = await this.sr.openAttachment(council, a.id);
        const d = await o.body();
        let buf: Buffer;
        if (d.kind === 'buffer') buf = d.data;
        else { const parts: Buffer[] = []; for await (const ch of d.stream as any) parts.push(Buffer.from(ch)); buf = Buffer.concat(parts); }
        photos.push({ fileName: o.filename, contentType: o.contentType, dataBase64: buf.toString('base64') });
      } catch { /* a photo that cannot be read is left out rather than stopping the work order */ }
    }
    const order: Record<string, any> = {
      reference: r.reference_number,
      type: m.type.get(r.type_code) || r.type_code,
      typeName: r.type_name,
      category: r.category_name || null,
      address: r.location_text || null,
      latitude: r.latitude == null ? null : Number(r.latitude),
      longitude: r.longitude == null ? null : Number(r.longitude),
      description: r.description || '',
      priority: m.priority.get(String(r.priority || 'normal')) || r.priority || 'normal',
      dueDate: r.due_date ? new Date(r.due_date).toISOString() : null,
      receivedAt: r.received_date ? new Date(r.received_date).toISOString() : null,
      photos,
    };
    const out: Record<string, any> = { requestId: r.id };
    for (const [k, v] of Object.entries(order)) out[m.field.get(k) || k] = v;
    return { request: r, payload: out };
  }

  /** Send a request to the field service system now. */
  async send(council: string, user: string | null, id: string, opts: { again?: boolean } = {}) {
    const ch = await this.exchange.channel(council, 'field_service');
    if (!(await this.exchange.isOn(council, 'field_service')))
      throw new BadRequestException('The field service connection is switched off. Set it up under Outside Connections.');
    const { request, payload } = await this.workOrder(council, id);
    const key = opts.again ? `${id}:${Date.now()}` : id;
    const q = await this.exchange.enqueue(council, user, { channel: 'field_service', kind: 'work_order', subjectType: 'service_request', subjectId: id,
      subjectLabel: request.reference_number, key, payload });
    if (q?.queued) {
      await this.tenant.withUser(council, user, (c) => c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by)
         VALUES ('service_request',$1,'note','outbound',$2,$3,now(),$4)`,
        [id, 'Sent to field service', `Sent to ${ch?.agency || 'the field service system'} as a work order.`, user]));
      void this.exchange.dispatch(council).catch(() => undefined);
    }
    return { queued: !!q?.queued, messageId: q?.id || null, status: (q as any)?.status || 'queued' };
  }

  /** Automatic sending for the mapped types, when the council has switched it on. */
  async autoSend(council: string) {
    const ch = await this.exchange.channel(council, 'field_service');
    if (!ch?.auto_send || !(await this.exchange.isOn(council, 'field_service'))) return { sent: 0 };
    const due = await this.tenant.query<any>(council,
      `SELECT sr.id FROM property.service_request sr JOIN property.sr_request_type t ON t.id=sr.type_id
         JOIN property.field_service_map fm ON fm.kind='type' AND fm.local_value=t.code
         JOIN property.sr_status st ON st.id=sr.status_id
        WHERE sr.deleted_at IS NULL AND NOT sr.is_draft AND NOT st.is_final AND sr.field_work_order IS NULL
          AND sr.created_at > now() - interval '7 days'
          AND NOT EXISTS (SELECT 1 FROM property.agency_message m WHERE m.channel='field_service' AND m.subject_id=sr.id)
        ORDER BY sr.created_at LIMIT 25`);
    let sent = 0;
    for (const d of due) { try { if ((await this.send(council, null, d.id)).queued) sent++; } catch (e: any) { this.log.warn(`${council}: auto send ${d.id}: ${e?.message || e}`); } }
    return { sent };
  }

  /** What the exchange tells us happened to a work order. */
  private async outcome(council: string, o: { subjectId: string; status: string; reference: string | null; message: string | null }) {
    const text = o.status === 'accepted'
      ? `The field service system accepted the work order${o.reference ? ` (${o.reference})` : ''}.`
      : o.status === 'rejected' ? `The field service system refused the work order: ${o.message || 'no reason given'}.`
      : `The work order could not be delivered after repeated tries: ${o.message || 'no reason given'}. It can be sent again from the request.`;
    await this.tenant.withUser(council, null, async (c) => {
      if (o.status === 'accepted' && o.reference) await c.query(`UPDATE property.service_request SET field_work_order=$2 WHERE id=$1`, [o.subjectId, o.reference.slice(0, 120)]);
      await c.query(`INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at) VALUES ('service_request',$1,'note','internal',$2,$3,now())`,
        [o.subjectId, o.status === 'accepted' ? 'Work order created' : 'Work order not delivered', text]);
    });
  }

  /** The panel on a request: its work order and every message sent about it. */
  async forRequest(council: string, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('That is not a request id.');
    const [r] = await this.tenant.query<any>(council, `SELECT field_work_order AS "workOrder" FROM property.service_request WHERE id=$1`, [id]);
    if (!r) throw new NotFoundException('There is no such request.');
    const on = await this.exchange.isOn(council, 'field_service');
    const messages = (await this.exchange.forSubject(council, 'service_request', id)).filter((m: any) => m.channel === 'field_service');
    return { on, workOrder: r.workOrder || null, messages };
  }

  // ===========================================================================
  //  BACK: STATUS, NOTES, COMPLETION AND PHOTOS
  // ===========================================================================
  async inbound(council: string, raw: Buffer | undefined, signature: string | undefined, b: any) {
    const ch = await this.exchange.channel(council, 'field_service');
    if (!ch || !ch.enabled) throw new UnauthorizedException('The message is not accepted.');
    const secret = await secrets.readOrNull(this.tenant, council, INBOUND_SECRET(council, 'field_service'), ch.inbound_secret).catch(() => null);
    if (!signatureOk(raw, secret, signature)) throw new UnauthorizedException('The message is not accepted.');
    const workOrder = String(b?.workOrder || '').trim().slice(0, 120);
    const ref = String(b?.requestReference || b?.reference || '').trim().slice(0, 60);
    if (!workOrder && !ref) throw new BadRequestException('The message needs workOrder or requestReference.');
    const [sr] = await this.tenant.query<any>(council,
      `SELECT sr.id, sr.reference_number, st.code AS status_code FROM property.service_request sr JOIN property.sr_status st ON st.id=sr.status_id
        WHERE sr.deleted_at IS NULL AND (($1 <> '' AND sr.field_work_order=$1) OR ($2 <> '' AND sr.reference_number=$2)) LIMIT 1`, [workOrder, ref]);
    if (!sr) throw new NotFoundException('No request matches that work order.');
    const m = await this.maps(council);
    const remoteStatus = String(b?.status || '').trim().slice(0, 80);
    const local = remoteStatus ? m.status_in.get(remoteStatus) || null : null;
    const note = String(b?.note || '').trim().slice(0, 4000);
    const completion = String(b?.completionNotes || '').trim().slice(0, 4000);
    const completedAt = b?.completedAt ? new Date(b.completedAt) : null;
    const photos = (Array.isArray(b?.photos) ? b.photos : []).slice(0, 10).filter((p: any) => p && (p.dataBase64 || p.data))
      .map((p: any) => ({ filename: String(p.fileName || p.filename || 'photo.jpg').slice(0, 200), contentType: String(p.contentType || 'image/jpeg'), dataBase64: p.dataBase64 || p.data }));
    const agency = ch.agency || 'Field service';
    if (workOrder) await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.service_request SET field_work_order=COALESCE(field_work_order,$2) WHERE id=$1`, [sr.id, workOrder]));
    const lines = [
      remoteStatus ? `Status in ${agency}: ${remoteStatus}${local ? '' : ' (not mapped to an iConciergeCRM status)'}.` : '',
      note,
      completion ? `Completion: ${completion}` : '',
      completedAt && !isNaN(completedAt.getTime()) ? `Completed ${completedAt.toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}.` : '',
    ].filter(Boolean);
    if (lines.length || photos.length) {
      await this.sr.addComment(council, null, sr.id, { body: `From ${agency}${workOrder ? ` (work order ${workOrder})` : ''}: ${lines.join(' ')}`.slice(0, 8000), isInternal: true, attachments: photos });
    }
    let statusApplied = false; let statusProblem: string | null = null;
    if (local && local !== sr.status_code) {
      try {
        await this.sr.changeStatus(council, null, sr.id, { statusCode: local, comment: completion || note || `Completed in ${agency}.`, commentPublic: false,
          note: `Returned by ${agency}` });
        statusApplied = true;
      } catch (e: any) {
        statusProblem = String(e?.message || e).slice(0, 300);
        await this.tenant.withUser(council, null, (c) => c.query(`INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at) VALUES ('service_request',$1,'note','internal',$2,$3,now())`,
          [sr.id, 'Field service status not applied', `${agency} returned "${remoteStatus}", which could not be applied: ${statusProblem}`]));
      }
    }
    await this.tenant.withUser(council, null, (c) => c.query(
      `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at) VALUES ('service_request',$1,'note','inbound',$2,$3,now())`,
      [sr.id, `Update from ${agency}`, (lines.join(' ') || 'Update received.') + (photos.length ? ` ${photos.length} photo(s) attached.` : '')]));
    return { ok: true, reference: sr.reference_number, statusApplied, statusProblem, photos: photos.length };
  }
}
