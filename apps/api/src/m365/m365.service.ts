import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';

/* =============================================================================
 * MICROSOFT 365: EXCHANGE CALENDARS AND SHAREPOINT (WP17.15; migration 0354)
 *
 * Calls Microsoft Graph with the council's own app registration (the email
 * settings). Each sync is best-effort beside the work it follows: it records
 * its outcome on the row, never throws into the caller, and is withheld from a
 * test or training copy like every other outbound channel.
 * ========================================================================== */
const PERSONAL_REGISTERS = new Set(['customer', 'employee', 'hardship', 'hardship_application', 'applicant', 'candidate', 'recruitment_application', 'whs_incident', 'person']);
const SMALL_UPLOAD = 4 * 1024 * 1024;
const safe = (s: string) => String(s || '').replace(/[\\/:*?"<>|#%]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'file';

@Injectable()
export class M365Service {
  private readonly log = new Logger('M365');
  constructor(private readonly tenant: TenantService, private readonly email: EmailService) {}

  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT calendar_enabled AS "calendarEnabled", calendar_time_zone AS "calendarTimeZone", sharepoint_enabled AS "sharepointEnabled",
              sharepoint_drive_id AS "sharepointDriveId", sharepoint_root AS "sharepointRoot", sharepoint_registers AS "sharepointRegisters"
         FROM property.m365_settings WHERE id=1`);
    return s || { calendarEnabled: false, sharepointEnabled: false, sharepointRegisters: [] };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const regs = dto.sharepointRegisters === undefined ? undefined
      : (Array.isArray(dto.sharepointRegisters) ? dto.sharepointRegisters : String(dto.sharepointRegisters).split(/[\s,]+/)).map((x: any) => String(x).trim()).filter(Boolean);
    if (regs && regs.some((r: string) => !/^[a-z][a-z0-9_]{0,40}$/.test(r))) throw new BadRequestException('Registers are named by their codes, for example property, da_application, contract.');
    /* Documents filed against a person stay in LGERP alone, so an erasure or a
       disclosure request reaches every copy of them. */
    if (regs && regs.some((r: string) => PERSONAL_REGISTERS.has(r))) throw new BadRequestException('Documents about a person (customer, employee, hardship, applicant) are kept in LGERP only, so that erasure and access requests reach every copy. Choose registers about properties, applications, contracts or assets.');
    const root = dto.sharepointRoot === undefined ? undefined : safe(String(dto.sharepointRoot || 'LGERP'));
    const tz = dto.calendarTimeZone === undefined ? undefined : String(dto.calendarTimeZone);
    if (tz && !/^[A-Za-z_]+\/[A-Za-z_]+$/.test(tz)) throw new BadRequestException('Give the time zone as a region and city, for example Australia/Perth.');
    try {
      await this.tenant.withUser(council, user, (c) => c.query(
        `UPDATE property.m365_settings SET calendar_enabled=COALESCE($1, calendar_enabled), calendar_time_zone=COALESCE($2, calendar_time_zone),
           sharepoint_enabled=COALESCE($3, sharepoint_enabled), sharepoint_drive_id=CASE WHEN $4::boolean THEN $5 ELSE sharepoint_drive_id END,
           sharepoint_root=COALESCE($6, sharepoint_root), sharepoint_registers=COALESCE($7, sharepoint_registers), updated_at=now() WHERE id=1`,
        [typeof dto.calendarEnabled === 'boolean' ? dto.calendarEnabled : null, tz ?? null, typeof dto.sharepointEnabled === 'boolean' ? dto.sharepointEnabled : null,
         dto.sharepointDriveId !== undefined, dto.sharepointDriveId ? String(dto.sharepointDriveId).trim() : null, root ?? null, regs ?? null]));
    } catch (e: any) {
      if (e?.code === '23514') throw new BadRequestException('SharePoint needs the document library\'s drive id before it can be switched on.');
      throw e;
    }
    return this.settings(council);
  }

  /** Prove the connection: a token, and (if set) the SharePoint library. */
  async test(council: string) {
    const s = await this.settings(council);
    const out: any = { graph: false, drive: null };
    const r = await this.email.graphFetch(council, 'GET', s.sharepointDriveId ? `/drives/${encodeURIComponent(s.sharepointDriveId)}` : '/organization');
    out.graph = r.status < 300 || r.status === 403;
    if (s.sharepointDriveId) out.drive = r.status < 300 ? { name: r.json?.name || null, webUrl: r.json?.webUrl || null } : { error: r.json?.error?.message || `Microsoft answered ${r.status}` };
    return out;
  }

  private async allowed(council: string, what: string) {
    const gate = await outboundGateFor(council, 'm365', what);
    if (!gate.allowed) { await recordWithheld(council, gate, { target: 'microsoft365', summary: what }); return false; }
    return true;
  }

  /* ---- Exchange calendar --------------------------------------------------- */
  async syncAppointment(council: string, appointmentId: string): Promise<void> {
    try {
      const s = await this.settings(council);
      if (!s.calendarEnabled) return;
      const [a] = await this.tenant.query<any>(council,
        `SELECT a.id, a.appointment_number, a.subject, a.notes, a.location, a.start_at, a.end_at, a.status, a.calendar_event_id,
                h.calendar_upn, h.name AS host
           FROM property.appointment a LEFT JOIN property.appointment_host h ON h.id=a.host_id
           WHERE a.id=$1`, [appointmentId]);
      if (!a) return;
      const upn = a.calendar_upn;
      const ended = ['cancelled', 'no_show'].includes(a.status);
      if (!upn) return;
      if (!(await this.allowed(council, `calendar ${a.appointment_number}`))) return;
      const base = `/users/${encodeURIComponent(upn)}/events`;
      if (ended) {
        if (a.calendar_event_id) {
          const r = await this.email.graphFetch(council, 'DELETE', `${base}/${encodeURIComponent(a.calendar_event_id)}`);
          await this.record(council, a.id, r.status < 300 || r.status === 404 ? null : `Microsoft answered ${r.status} removing the event`, r.status < 300 || r.status === 404 ? 'clear' : 'keep');
        }
        return;
      }
      /* What goes in the host's calendar: the subject, the time and where.
         Not who it is with, nor the notes: an Outlook calendar is outside the
         reach of a resident's erasure or access request, so nothing about the
         person is put there. */
      const event = {
        subject: `${a.subject || 'Appointment'} (${a.appointment_number})`,
        body: { contentType: 'text', content: `Booked in LGERP as ${a.appointment_number}. Who it is with, and their details, are in LGERP.` },
        start: { dateTime: new Date(a.start_at).toISOString().replace('Z', ''), timeZone: 'UTC' },
        end: { dateTime: new Date(a.end_at).toISOString().replace('Z', ''), timeZone: 'UTC' },
        location: a.location ? { displayName: String(a.location).slice(0, 200) } : undefined,
        transactionId: `lgerp-${a.id}`,
      };
      const r = a.calendar_event_id
        ? await this.email.graphFetch(council, 'PATCH', `${base}/${encodeURIComponent(a.calendar_event_id)}`, event)
        : await this.email.graphFetch(council, 'POST', base, event);
      if (r.status < 300 && r.json?.id) {
        await this.tenant.query(council, `UPDATE property.appointment SET calendar_event_id=$2, calendar_synced_at=now(), calendar_error=NULL WHERE id=$1`, [a.id, r.json.id]);
      } else if (r.status === 404 && a.calendar_event_id) {
        /* Deleted in Outlook: put it back as a new event. */
        await this.tenant.query(council, `UPDATE property.appointment SET calendar_event_id=NULL WHERE id=$1`, [a.id]);
        return this.syncAppointment(council, appointmentId);
      } else {
        await this.record(council, a.id, r.json?.error?.message || `Microsoft answered ${r.status}`, 'keep');
      }
    } catch (e: any) {
      this.log.warn(`Calendar sync for appointment ${appointmentId} failed: ${e?.message || e}`);
      await this.record(council, appointmentId, String(e?.message || e).slice(0, 300), 'keep').catch(() => undefined);
    }
  }

  private async record(council: string, id: string, error: string | null, event: 'clear' | 'keep') {
    await this.tenant.query(council,
      `UPDATE property.appointment SET calendar_error=$2, calendar_synced_at=CASE WHEN $2::text IS NULL THEN now() ELSE calendar_synced_at END,
              calendar_event_id=CASE WHEN $3 THEN NULL ELSE calendar_event_id END WHERE id=$1`, [id, error ? error.slice(0, 300) : null, event === 'clear']);
  }

  /* ---- SharePoint ---------------------------------------------------------- */
  async copyAttachment(council: string, user: string | null, attachmentId: string, buf: Buffer, fileName: string, mimeType: string, entityCode: string, recordId: string): Promise<void> {
    try {
      const s = await this.settings(council);
      if (!s.sharepointEnabled || !s.sharepointDriveId || !(s.sharepointRegisters || []).includes(entityCode)) return;
      if (!(await this.allowed(council, `sharepoint ${entityCode}`))) return;
      const folder = [safe(s.sharepointRoot || 'LGERP'), safe(entityCode), safe(recordId)].map(encodeURIComponent).join('/');
      const name = encodeURIComponent(`${attachmentId.slice(0, 8)} ${safe(fileName)}`);
      const drive = `/drives/${encodeURIComponent(s.sharepointDriveId)}`;
      let r: { status: number; json: any };
      if (buf.length <= SMALL_UPLOAD) {
        r = await this.email.graphFetch(council, 'PUT', `${drive}/root:/${folder}/${name}:/content`, buf, mimeType || 'application/octet-stream');
      } else {
        const sess = await this.email.graphFetch(council, 'POST', `${drive}/root:/${folder}/${name}:/createUploadSession`, { item: { '@microsoft.graph.conflictBehavior': 'rename' } });
        if (sess.status >= 300 || !sess.json?.uploadUrl) throw new Error(sess.json?.error?.message || `Microsoft answered ${sess.status} opening the upload`);
        const up = await fetch(sess.json.uploadUrl, { method: 'PUT', headers: { 'Content-Length': String(buf.length), 'Content-Range': `bytes 0-${buf.length - 1}/${buf.length}` }, body: buf as any });
        const t = await up.text(); let j: any = null; try { j = JSON.parse(t); } catch { /* none */ }
        r = { status: up.status, json: j };
      }
      if (r.status < 300 && r.json?.id) {
        await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.attachment SET sharepoint_item_id=$2, sharepoint_url=$3, sharepoint_synced_at=now(), sharepoint_error=NULL WHERE id=$1`, [attachmentId, r.json.id, r.json.webUrl || null]));
      } else {
        await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.attachment SET sharepoint_error=$2 WHERE id=$1`, [attachmentId, String(r.json?.error?.message || `Microsoft answered ${r.status}`).slice(0, 300)]));
      }
    } catch (e: any) {
      this.log.warn(`SharePoint copy of ${attachmentId} failed: ${e?.message || e}`);
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.attachment SET sharepoint_error=$2 WHERE id=$1`, [attachmentId, String(e?.message || e).slice(0, 300)])).catch(() => undefined);
    }
  }

  /** Take the SharePoint copy away once the document has been removed in LGERP.
   *  Called after the row is gone, with the item id read before. */
  async removeAttachmentCopy(council: string, itemId: string | null): Promise<void> {
    if (!itemId) return;
    try {
      const s = await this.settings(council);
      if (!s.sharepointDriveId || !(await this.allowed(council, 'sharepoint remove'))) return;
      const r = await this.email.graphFetch(council, 'DELETE', `/drives/${encodeURIComponent(s.sharepointDriveId)}/items/${encodeURIComponent(itemId)}`);
      if (r.status >= 300 && r.status !== 404) this.log.warn(`Microsoft answered ${r.status} removing SharePoint item ${itemId}`);
    } catch (e: any) { this.log.warn(`Removing SharePoint item ${itemId} failed: ${e?.message || e}`); }
  }

  async status(council: string) {
    const [c] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE calendar_event_id IS NOT NULL)::int AS synced, count(*) FILTER (WHERE calendar_error IS NOT NULL)::int AS failed FROM property.appointment`);
    const [d] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE sharepoint_item_id IS NOT NULL)::int AS filed, count(*) FILTER (WHERE sharepoint_error IS NOT NULL AND sharepoint_item_id IS NULL)::int AS failed FROM property.attachment`);
    const failures = await this.tenant.query<any>(council,
      `SELECT 'appointment' AS kind, id, appointment_number AS ref, calendar_error AS error FROM property.appointment WHERE calendar_error IS NOT NULL
       UNION ALL SELECT 'attachment', id, file_name, sharepoint_error FROM property.attachment WHERE sharepoint_error IS NOT NULL AND sharepoint_item_id IS NULL
       LIMIT 100`);
    return { calendar: c, sharepoint: d, failures };
  }
}
