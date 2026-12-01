/* =============================================================================
 * record-views.service.ts: who looked at a record (CRM-13).
 *
 * One call from each detail route that opens a sensitive record. The insert is
 * a single indexed statement (migration 0443 property.record_view_log) and is
 * deliberately NOT awaited by the route: a view log that slows the screen down
 * is a view log somebody turns off, and one that can fail the screen is worse.
 * A failure to log is written to the server log, which the watchdog reads.
 * ===========================================================================*/
import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class RecordViewsService implements OnModuleInit {
  private readonly log = new Logger('RecordViews');
  private lastPurge = '';
  constructor(private readonly tenant: TenantService, private readonly maintenance: MaintenanceService) {}

  onModuleInit() {
    this.maintenance.onCouncilTick('record-views.purge', async (council) => {
      const today = new Date().toISOString().slice(0, 10);
      const key = `${council}:${today}`;
      if (this.lastPurge === key) return;
      this.lastPurge = key;
      await this.tenant.query(council, `SELECT property.record_view_purge()`);
    });
  }

  /** Record that the signed-in user opened this record. Never throws. */
  record(council: string, req: any, entity: string, recordId: string): Promise<boolean> {
    const user = req?.user || null;
    const id = String(recordId || '');
    if (!UUID.test(id)) return Promise.resolve(false);
    const screen = String(req?.headers?.['x-lgerp-screen'] || '').slice(0, 120) || null;
    const via = screen ? 'screen' : 'api';
    const name = user?.displayName || user?.username || (user?.clientName ? `Integration: ${user.clientName}` : null);
    const uid = typeof user?.id === 'string' && UUID.test(user.id) ? user.id : null;
    return this.tenant.query<any>(council, `SELECT property.record_view_log($1,$2,$3,$4,$5,$6) AS ok`, [entity, id, uid, name, via, screen])
      .then((r) => r[0]?.ok === true)
      .catch((e) => { this.log.warn(`A view of ${entity} ${id} could not be logged: ${e?.message || e}`); return false; });
  }

  /** Who viewed one record, newest first. */
  async forRecord(council: string, entity: string, recordId: string) {
    if (!UUID.test(String(recordId || ''))) throw new BadRequestException('A record id is required.');
    return this.tenant.query(council,
      `SELECT v.id::text AS id, v.user_id AS "userId", COALESCE(v.user_name, u.display_name, u.username, 'Unknown') AS "userName",
              v.via, v.screen, v.viewed_at AS "viewedAt"
         FROM property.record_view v LEFT JOIN platform.app_user u ON u.id = v.user_id
        WHERE v.entity=$1 AND v.record_id=$2 ORDER BY v.viewed_at DESC LIMIT 500`, [entity, recordId]);
  }

  /** The cross-record report for a privacy officer. */
  async report(council: string, q: any) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(q?.from || '')) ? q.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(q?.to || '')) ? q.to : null;
    const entity = q?.entity ? String(q.entity) : null;
    const userId = UUID.test(String(q?.userId || '')) ? q.userId : null;
    const recordId = UUID.test(String(q?.recordId || '')) ? q.recordId : null;
    const rows = await this.tenant.query(council,
      `SELECT v.id::text AS id, v.entity, s.label AS "entityLabel", v.record_id AS "recordId",
              CASE v.entity
                WHEN 'customer' THEN (SELECT full_name FROM property.customer WHERE id=v.record_id)
                WHEN 'service_request' THEN (SELECT reference_number FROM property.service_request WHERE id=v.record_id)
                WHEN 'complaint' THEN (SELECT reference_number FROM property.complaint WHERE id=v.record_id)
                WHEN 'attachment' THEN (SELECT file_name FROM property.attachment WHERE id=v.record_id)
              END AS "recordLabel",
              v.user_id AS "userId", COALESCE(v.user_name, u.display_name, u.username, 'Unknown') AS "userName",
              v.via, v.screen, v.viewed_at AS "viewedAt"
         FROM property.record_view v
         LEFT JOIN platform.app_user u ON u.id = v.user_id
         LEFT JOIN property.record_view_setting s ON s.entity = v.entity
        WHERE ($1::date IS NULL OR v.viewed_at >= ($1::date::timestamp AT TIME ZONE property.council_timezone()))
          AND ($2::date IS NULL OR v.viewed_at < (($2::date + 1)::timestamp AT TIME ZONE property.council_timezone()))
          AND ($3::text IS NULL OR v.entity = $3) AND ($4::uuid IS NULL OR v.user_id = $4) AND ($5::uuid IS NULL OR v.record_id = $5)
        ORDER BY v.viewed_at DESC LIMIT 2000`, [from, to, entity, userId, recordId]);
    return { rows, cap: 2000 };
  }

  async settings(council: string) {
    const kinds = await this.tenant.query(council, `SELECT entity, label, is_logged AS "isLogged" FROM property.record_view_setting ORDER BY label`);
    const r = (await this.tenant.query<any>(council, `SELECT retention_days AS "retentionDays" FROM property.record_view_retention WHERE id=1`))[0];
    return { kinds, retentionDays: r?.retentionDays ?? 2555 };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      for (const k of Array.isArray(dto?.kinds) ? dto.kinds : []) {
        await c.query(`UPDATE property.record_view_setting SET is_logged=$2, updated_at=now(), updated_by=$3 WHERE entity=$1`, [String(k.entity), k.isLogged === true, user]);
      }
      if (dto?.retentionDays !== undefined) {
        const d = Number(dto.retentionDays);
        if (!Number.isInteger(d) || d < 30) throw new BadRequestException('Keep the view log for at least 30 days.');
        await c.query(`UPDATE property.record_view_retention SET retention_days=$1, updated_at=now(), updated_by=$2 WHERE id=1`, [d, user]);
      }
      return { ok: true };
    });
  }
}
