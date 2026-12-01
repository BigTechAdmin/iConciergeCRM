import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { hasPermission } from '../auth/auth.decorators';
import { SecuritySettingsService } from '../storage/security-settings.service';
import { buildTableFile, type TableInput } from './table-file';

/* =============================================================================
 * APPROVAL FOR BULK EXPORTS (build 34, CRM compliance pack item 27).
 *
 * The council sets, in Administration, Security settings, the number of rows
 * above which an export needs approval, and whether an export of a whole
 * register always does. Blank means no approval, which is how every council
 * starts.
 *
 * Above the limit the export is not made. A request is kept with the rows the
 * officer was looking at, and everyone holding the approve exports permission
 * (exports.approve) is told. An approver cannot approve their own request. Once
 * approved, the person who asked downloads it from Export requests for seven
 * days. Someone who holds the permission themselves exports straight through,
 * and that is logged as theirs.
 *
 * A scheduled report that would go over the limit waits until someone with the
 * permission approves the schedule (reporting/report-schedule.service.ts);
 * once approved it runs on its own, which is the "approved scheduled export".
 *
 * Every request, approval, refusal, download and straight-through export is in
 * audit.audit_access, beside the audit trail's own exports, and is forwarded to
 * the SIEM as an access event.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEEP_DAYS = 7;

@Injectable()
export class ExportApprovalService {
  constructor(private readonly tenant: TenantService, private readonly settings: SecuritySettingsService) {}

  /** Whether this export needs approval, and why. */
  async needs(council: string, user: any, rowCount: number, fullRegister: boolean): Promise<{ needed: boolean; reason: string | null; configured: boolean; approver: boolean }> {
    const s = await this.settings.get(council);
    const approver = hasPermission(user?.permissions || [], 'exports.approve');
    if (s.exportThreshold == null) return { needed: false, reason: null, configured: false, approver };
    let reason: string | null = null;
    if (rowCount > s.exportThreshold) reason = `${rowCount.toLocaleString('en-AU')} rows is more than the council's limit of ${s.exportThreshold.toLocaleString('en-AU')} for an export without approval.`;
    else if (fullRegister && s.exportFullRegister && rowCount > 0) reason = 'An export of a whole register needs approval.';
    return { needed: !!reason && !approver, reason, configured: true, approver };
  }

  async scheduleNeedsApproval(council: string, rowCount: number): Promise<boolean> {
    const s = await this.settings.get(council);
    return s.exportThreshold != null && rowCount > s.exportThreshold;
  }

  private async log(council: string, userId: string | null, kind: string, detail: any, rowCount: number | null) {
    await this.tenant.query(council, `INSERT INTO audit.audit_access (user_id, kind, detail, row_count) VALUES ($1,$2,$3,$4)`, [userId, kind, JSON.stringify(detail), rowCount]);
  }

  async logDirect(council: string, user: any, input: TableInput, gate: { configured: boolean; reason: string | null; approver: boolean }) {
    if (!gate.configured) return;
    await this.log(council, user?.id || null, 'list_export', { title: input.title, format: input.format, filters: input.filters, fullRegister: input.fullRegister,
      ...(gate.reason && gate.approver ? { approvedBy: 'self (holds exports.approve)', why: gate.reason } : {}) }, input.rows.length);
  }

  async request(council: string, user: any, input: TableInput, reason: string | null) {
    if (!user?.id) throw new ForbiddenException('Sign in to export.');
    const [r] = await this.tenant.query<any>(council,
      `INSERT INTO platform.export_request (title, format, row_count, full_register, reason, payload, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [input.title, input.format, input.rows.length, input.fullRegister, reason, JSON.stringify(input), user.id]);
    await this.log(council, user.id, 'export_requested', { requestId: r.id, title: input.title, format: input.format, why: reason, filters: input.filters }, input.rows.length);
    const who = user.displayName || user.display_name || user.username || 'An officer';
    await this.tenant.query(council,
      `INSERT INTO property.staff_notification (user_id, kind, title, body)
       SELECT u.id, 'export_approval', $1, $2 FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id
        WHERE u.is_active AND COALESCE(u.is_service_account,false)=false AND u.id <> $3
          AND ('*' = ANY(r.permissions) OR 'exports.approve' = ANY(r.permissions) OR 'exports.*' = ANY(r.permissions))`,
      ['An export is waiting for approval', `${who} asked to export ${input.rows.length.toLocaleString('en-AU')} rows of ${input.title}. Open Export requests to approve or refuse it.`, user.id]).catch(() => undefined);
    return { pendingApproval: true, requestId: r.id, message: `${reason || 'This export needs approval.'} It has been sent for approval. You will be told when it is decided, and can download it from Export requests.` };
  }

  async list(council: string, user: any, status?: string) {
    await this.tenant.query(council, `UPDATE platform.export_request SET status='expired' WHERE status='approved' AND decided_at < now() - interval '${KEEP_DAYS} days'`);
    const approver = hasPermission(user?.permissions || [], 'exports.approve');
    const p: any[] = [user?.id || null]; const where: string[] = [approver ? 'true' : 'x.requested_by = $1'];
    if (status && ['pending', 'approved', 'refused', 'expired'].includes(status)) { p.push(status); where.push(`x.status = $${p.length}`); }
    const rows = await this.tenant.query<any>(council,
      `SELECT x.id, x.title, x.format, x.row_count AS "rowCount", x.full_register AS "fullRegister", x.reason, x.status, x.requested_at AS "requestedAt",
              ru.display_name AS "requestedBy", x.requested_by AS "requestedById", du.display_name AS "decidedBy", x.decided_at AS "decidedAt", x.decision_note AS "decisionNote",
              x.download_count AS "downloadCount", x.downloaded_at AS "downloadedAt", (x.requested_by = $1) AS mine
         FROM platform.export_request x LEFT JOIN platform.app_user ru ON ru.id=x.requested_by LEFT JOIN platform.app_user du ON du.id=x.decided_by
        WHERE ${where.join(' AND ')} ORDER BY (x.status='pending') DESC, x.requested_at DESC LIMIT 300`, p);
    return { approver, keepDays: KEEP_DAYS, rows };
  }

  async decide(council: string, user: any, id: string, approve: boolean, note?: any) {
    if (!UUID.test(id)) throw new BadRequestException('That is not an export request.');
    const [x] = await this.tenant.query<any>(council, `SELECT id, title, status, requested_by, row_count FROM platform.export_request WHERE id=$1`, [id]);
    if (!x) throw new NotFoundException('There is no such export request.');
    if (x.status !== 'pending') throw new BadRequestException('That export has already been decided.');
    if (x.requested_by && x.requested_by === user?.id) throw new ForbiddenException('Someone else with the approve exports permission decides your own export requests.');
    const text = String(note ?? '').trim().slice(0, 1000) || null;
    if (!approve && !text) throw new BadRequestException('Say why the export is refused. The person who asked is told.');
    await this.tenant.withUser(council, user?.id || null, (c) => c.query(
      `UPDATE platform.export_request SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1 AND status='pending'`,
      [id, approve ? 'approved' : 'refused', user?.id || null, text]));
    await this.log(council, user?.id || null, approve ? 'export_approved' : 'export_refused', { requestId: id, title: x.title, requestedBy: x.requested_by, note: text }, x.row_count);
    if (x.requested_by) await this.tenant.query(council,
      `INSERT INTO property.staff_notification (user_id, kind, title, body) VALUES ($1,'export_approval',$2,$3)`,
      [x.requested_by, approve ? 'Your export was approved' : 'Your export was refused',
       approve ? `${x.title} can be downloaded from Export requests for ${KEEP_DAYS} days.` : `${x.title}: ${text}`]).catch(() => undefined);
    return { id, status: approve ? 'approved' : 'refused' };
  }

  async download(council: string, user: any, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('That is not an export request.');
    const [x] = await this.tenant.query<any>(council, `SELECT id, title, status, requested_by, payload, row_count, decided_at FROM platform.export_request WHERE id=$1`, [id]);
    if (!x) throw new NotFoundException('There is no such export request.');
    if (x.requested_by !== user?.id) throw new ForbiddenException('Only the person who asked for the export can download it.');
    if (x.status === 'pending') throw new BadRequestException('That export is still waiting for approval.');
    if (x.status === 'refused') throw new BadRequestException('That export was refused.');
    if (x.status === 'expired' || (x.decided_at && Date.now() - new Date(x.decided_at).getTime() > KEEP_DAYS * 86_400_000))
      throw new BadRequestException(`Approved exports can be downloaded for ${KEEP_DAYS} days. Ask again from the list.`);
    const file = await buildTableFile(this.tenant, council, x.payload as TableInput);
    await this.tenant.query(council, `UPDATE platform.export_request SET download_count=download_count+1, downloaded_at=now() WHERE id=$1`, [id]);
    await this.log(council, user?.id || null, 'export_download', { requestId: id, title: x.title }, x.row_count);
    return file;
  }
}
