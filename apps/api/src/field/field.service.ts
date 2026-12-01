import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { PlanningService } from '../planning/planning.service';
import { RangerService } from '../ranger/ranger.service';
import { hasPermission } from '../auth/auth.decorators';

/* =============================================================================
 * FIELD INSPECTIONS, OFFLINE (the Market Leadership Requirements, ML-27;
 * migration 0470)
 *
 * Inspectors work where there is no signal: a pool behind a house, a basement
 * kitchen, a firebreak on a ridge. The Field Inspections app (apps/web/public/
 * field, installed from the staff site and working with no connection) takes
 * the officer's work list with it, captures each visit with its photos and
 * location on the device, and sends everything when the device is back online.
 *
 *   worklist  what this officer has to inspect in the next fortnight: building
 *             inspections, ranger inspections, food premises and pools due
 *   sync      a batch of captures from the device. Each carries the id the
 *             device gave it, so a batch sent twice (the connection dropped
 *             after the server had it) is filed once.
 *
 * WHAT HAPPENS TO A CAPTURE
 *   A building inspection and a ranger inspection are FILED as they arrive,
 *   through the same code the office screens use, so the rules are the same
 *   (a non compliant ranger result still needs its findings).
 *   A food premises, pool or fire safety visit is RECEIVED: each of those has
 *   its own assessment (points and a star rating, a certificate with a term,
 *   the essential measures) that is completed in its own screen, so the
 *   capture waits in Field Captures, with its notes and photos, for the
 *   officer to open the record and finish it. Nothing is made up to fill the
 *   assessment in.
 *   A capture the server refuses is kept, with the reason, and shown to the
 *   officer on the device and in Field Captures; nothing is lost.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODULES = ['building', 'ranger', 'health', 'pool', 'firesafety'] as const;
const MAX_PHOTOS = 8, MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const txt = (v: any, n = 4000) => String(v ?? '').trim().slice(0, n) || null;
/* A capture does nothing the officer could not do in the office screen: each
   kind is offered, and filed, under that module's own permissions. */
const READ: Record<string, string> = { building: 'planning.view', ranger: 'orders.view', health: 'health.view', pool: 'poolfire.view', firesafety: 'poolfire.view' };
const WRITE: Record<string, string> = { building: 'planning.edit', ranger: 'orders.edit', health: 'health.edit', pool: 'poolfire.edit', firesafety: 'poolfire.edit' };
const may = (perms: string[] | undefined, p: string) => !!perms && (perms.includes('*') || hasPermission(perms, p));

@Injectable()
export class FieldService {
  private readonly log = new Logger('FieldInspections');
  constructor(private readonly tenant: TenantService, private readonly planning: PlanningService, private readonly ranger: RangerService) {}

  /** What this officer has to inspect in the next fortnight (and anything overdue). */
  async worklist(council: string, user: string | null, perms?: string[]) {
    if (!user) throw new ForbiddenException('Sign in as a staff member.');
    const q = <T = any>(sql: string, p: any[] = [], module = '') => (perms && module && !may(perms, READ[module]) ? Promise.resolve([] as T[]) : this.tenant.query<T>(council, sql, p).catch((e: any) => { this.log.warn(`Field work list (${module}): ${e?.message || e}`); return [] as T[]; }));
    const building = await q(
      `SELECT 'building' AS module, i.id AS "recordId", a.application_number || ' ' || initcap(replace(i.inspection_type,'_',' ')) || ' inspection' AS title,
              COALESCE(p.formatted_address, '') AS address, i.scheduled_date::text AS due, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>1)::numeric END AS lat, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>0)::numeric END AS lng
         FROM property.da_inspection i JOIN property.da_application a ON a.id = i.application_id LEFT JOIN property.property p ON p.id = a.property_id
        WHERE i.completed_date IS NULL AND (i.officer_id = $1 OR i.officer_id IS NULL) AND (i.scheduled_date IS NULL OR i.scheduled_date <= current_date + 14)
        ORDER BY i.scheduled_date NULLS LAST`, [user], 'building');
    const ranger = await q(
      `SELECT 'ranger' AS module, i.id AS "recordId", i.inspection_number || ' ' || initcap(replace(i.kind,'_',' ')) AS title,
              COALESCE(p.formatted_address, rp.name, '') AS address, i.scheduled_for::text AS due, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>1)::numeric END AS lat, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>0)::numeric END AS lng
         FROM property.ranger_inspection i LEFT JOIN property.ranger_premises rp ON rp.id = i.premises_id LEFT JOIN property.property p ON p.id = COALESCE(i.property_id, rp.property_id)
        WHERE i.conducted_at IS NULL AND (i.officer_id = $1 OR i.officer_id IS NULL) AND (i.scheduled_for IS NULL OR i.scheduled_for <= current_date + 14)
        ORDER BY i.scheduled_for NULLS LAST`, [user], 'ranger');
    const health = await q(
      `SELECT 'health' AS module, pr.id AS "recordId", pr.premises_number || ' ' || pr.trading_name AS title, COALESCE(p.formatted_address, pr.address_text, '') AS address,
              pr.next_due_on::text AS due, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>1)::numeric END AS lat, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>0)::numeric END AS lng
         FROM property.premises pr LEFT JOIN property.property p ON p.id = pr.property_id
        WHERE pr.status = 'active' AND pr.next_due_on IS NOT NULL AND pr.next_due_on <= current_date + 14 ORDER BY pr.next_due_on`, [], 'health');
    const pool = await q(
      `SELECT 'pool' AS module, po.id AS "recordId", po.pool_number || ' pool barrier' AS title, COALESCE(p.formatted_address, po.address_text, '') AS address,
              po.next_due_on::text AS due, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>1)::numeric END AS lat, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>0)::numeric END AS lng
         FROM property.pool po LEFT JOIN property.property p ON p.id = po.property_id
        WHERE po.status = 'active' AND po.next_due_on IS NOT NULL AND po.next_due_on <= current_date + 14 ORDER BY po.next_due_on`, [], 'pool');
    const items = [...building, ...ranger, ...health, ...pool].map((r: any) => ({ ...r, lat: r.lat == null ? null : Number(r.lat), lng: r.lng == null ? null : Number(r.lng) }));
    return { generatedAt: new Date().toISOString(), items,
      results: {
        building: [['pass', 'Pass'], ['fail', 'Fail'], ['na', 'Not applicable']],
        ranger: [['compliant', 'Compliant'], ['non_compliant', 'Non compliant'], ['not_inspected', 'Not inspected']],
        health: [['inspected', 'Inspected, to be assessed in the office'], ['not_inspected', 'Could not inspect']],
        pool: [['complied', 'Complied'], ['not_complied', 'Not complied'], ['could_not_inspect', 'Could not inspect']],
        firesafety: [['visited', 'Visited, to be completed in the office'], ['not_inspected', 'Could not inspect']],
      } };
  }

  /** A batch of captures from a device. Each is filed or received once. */
  async sync(council: string, user: string | null, b: any, perms?: string[]) {
    if (!user) throw new ForbiddenException('Sign in as a staff member.');
    const list: any[] = Array.isArray(b?.captures) ? b.captures.slice(0, 50) : [];
    if (!list.length) throw new BadRequestException('There is nothing to send.');
    const out: any[] = [];
    for (const cap of list) out.push(await this.one(council, user, cap, perms).catch((e: any) => ({ clientId: cap?.clientId, status: 'rejected', error: String(e?.message || e).slice(0, 400) })));
    return { results: out, received: out.filter((r) => r.status !== 'rejected').length, rejected: out.filter((r) => r.status === 'rejected').length };
  }

  private async one(council: string, user: string, cap: any, perms?: string[]) {
    const clientId = String(cap?.clientId || '').trim();
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientId)) throw new BadRequestException('Each capture needs the id the device gave it.');
    const module = String(cap?.module || '');
    if (!(MODULES as readonly string[]).includes(module)) throw new BadRequestException('That kind of inspection is not captured in the field app.');
    if (perms && !may(perms, WRITE[module])) throw new ForbiddenException(`Recording this inspection needs the ${WRITE[module]} permission, as it does in the office.`);
    const recordId = String(cap?.recordId || '');
    if (!UUID.test(recordId)) throw new BadRequestException('The capture does not say which record it is for.');
    const [seen] = await this.tenant.query<any>(council, `SELECT id, status, error, filed_record_id FROM property.field_capture WHERE officer_id=$1 AND client_id=$2`, [user, clientId]);
    if (seen) return { clientId, id: seen.id, status: seen.status, error: seen.error, duplicate: true };
    const capturedAt = Number.isFinite(Date.parse(cap?.capturedAt)) ? new Date(cap.capturedAt).toISOString() : new Date().toISOString();
    const lat = Number(cap?.lat), lng = Number(cap?.lng);
    const photos: any[] = Array.isArray(cap?.photos) ? cap.photos : [];
    if (photos.length > MAX_PHOTOS) throw new BadRequestException(`At most ${MAX_PHOTOS} photographs go with one inspection.`);
    const decoded = photos.map((p) => {
      const m = String(p?.dataUrl || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
      if (!m) throw new BadRequestException('A photograph is not a JPEG, PNG or WebP image.');
      const bytes = Buffer.from(m[2], 'base64');
      if (bytes.length > MAX_PHOTO_BYTES) throw new BadRequestException('A photograph is larger than 6 MB.');
      return { type: m[1], bytes, name: txt(p?.name, 120) || 'photo' };
    });
    const id = await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.field_capture (client_id, officer_id, module, record_id, captured_at, lat, lng, result, notes, answers, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'received') ON CONFLICT (officer_id, client_id) DO NOTHING RETURNING id`,
        [clientId, user, module, recordId, capturedAt, Number.isFinite(lat) && Math.abs(lat) <= 90 ? lat : null, Number.isFinite(lng) && Math.abs(lng) <= 180 ? lng : null,
         txt(cap?.result, 40), txt(cap?.notes), cap?.answers && typeof cap.answers === 'object' ? JSON.stringify(cap.answers) : null]);
      if (!r.rows[0]) return null;
      for (const p of decoded) await c.query(`INSERT INTO property.field_capture_photo (capture_id, file_name, content_type, data) VALUES ($1,$2,$3,$4)`, [r.rows[0].id, p.name, p.type, p.bytes]);
      return r.rows[0].id as string;
    });
    if (!id) { const [s] = await this.tenant.query<any>(council, `SELECT id, status FROM property.field_capture WHERE officer_id=$1 AND client_id=$2`, [user, clientId]); return { clientId, id: s?.id, status: s?.status, duplicate: true }; }
    // File the two kinds whose office screen is a plain result.
    try {
      if (module === 'building') {
        if (!['pass', 'fail', 'na'].includes(String(cap?.result))) throw new BadRequestException('Record the result: pass, fail or not applicable.');
        await this.planning.recordInspection(council, user, recordId, { completedDate: capturedAt.slice(0, 10), outcome: cap.result, notes: txt(cap?.notes) });
        await this.filed(council, user, id, recordId);
        return { clientId, id, status: 'filed' };
      }
      if (module === 'ranger') {
        await this.ranger.record(council, user, recordId, { result: cap?.result, findings: txt(cap?.notes), conductedAt: capturedAt, complyBy: cap?.answers?.complyBy });
        await this.filed(council, user, id, recordId);
        return { clientId, id, status: 'filed' };
      }
    } catch (e: any) {
      const why = String(e?.response?.message || e?.message || e).slice(0, 400);
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.field_capture SET status='rejected', error=$2 WHERE id=$1`, [id, why]));
      return { clientId, id, status: 'rejected', error: why };
    }
    return { clientId, id, status: 'received' };
  }

  private filed(council: string, user: string, id: string, recordId: string) {
    return this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.field_capture SET status='filed', filed_record_id=$2, filed_at=now(), filed_by=$3, error=NULL WHERE id=$1`, [id, recordId, user]));
  }

  /** The captures waiting to be finished in the office, and the ones refused. */
  async captures(council: string, q: { status?: string } = {}) {
    const st = ['received', 'filed', 'rejected'].includes(String(q.status)) ? q.status : null;
    return this.tenant.query(council,
      `SELECT f.id, f.client_id AS "clientId", f.module, f.record_id AS "recordId", f.captured_at AS "capturedAt", f.synced_at AS "syncedAt", f.lat, f.lng, f.result, f.notes, f.answers,
              f.status, f.error, f.filed_at AS "filedAt", u.display_name AS officer,
              (SELECT count(*)::int FROM property.field_capture_photo ph WHERE ph.capture_id = f.id) AS photos
         FROM property.field_capture f LEFT JOIN platform.app_user u ON u.id = f.officer_id
        ${st ? 'WHERE f.status = $1' : ''} ORDER BY f.synced_at DESC LIMIT 500`, st ? [st] : []);
  }

  async photo(council: string, captureId: string, n: number) {
    if (!UUID.test(captureId)) throw new BadRequestException('That is not a capture id.');
    const [p] = await this.tenant.query<any>(council, `SELECT file_name, content_type, data FROM property.field_capture_photo WHERE capture_id=$1 ORDER BY created_at OFFSET $2 LIMIT 1`, [captureId, Math.max(0, Math.floor(n || 0))]);
    if (!p) throw new NotFoundException('There is no such photograph.');
    return p;
  }

  /** The office has finished the assessment in the module's own screen. */
  async markFiled(council: string, user: string | null, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('That is not a capture id.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.field_capture SET status='filed', filed_at=now(), filed_by=$2 WHERE id=$1 AND status IN ('received','rejected') RETURNING id`, [id, user]));
    if (!r.rowCount) throw new NotFoundException('That capture is not waiting to be filed.');
    return { id, status: 'filed' };
  }
}
