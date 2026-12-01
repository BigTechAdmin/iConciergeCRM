import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { LowcodeQueryService } from '../lowcode/lowcode.query.service';
import { EmailService } from '../email/email.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { hasPermission } from '../auth/auth.decorators';
import { ExportApprovalService } from './export-approval.service';
import { SftpService } from '../exchange/sftp.service';
import { SecuritySettingsService } from '../storage/security-settings.service';
import { withMarking } from '../common/marking';
import { buildXlsx } from '../common/xlsx';
import { buildPdf, type Block } from '../common/pdf';
import { buildDocx, DOCX_CONTENT_TYPE } from '../common/docx';

/* =============================================================================
 * SCHEDULED REPORTS (BR-22; migration 0409)
 *
 * A published list sent on a schedule to named staff as Excel, CSV or PDF. The list
 * is run separately for each recipient WITH THAT RECIPIENT'S PERMISSIONS, so a
 * schedule can never send somebody data they could not open on screen.
 * ========================================================================== */
const csvCell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

@Injectable()
export class ReportScheduleService implements OnApplicationBootstrap {
  private readonly log = new Logger(ReportScheduleService.name);
  private readonly lastTick = new Map<string, number>();
  constructor(private readonly tenant: TenantService, private readonly queries: LowcodeQueryService, private readonly email: EmailService, private readonly maintenance: MaintenanceService,
    private readonly approvals: ExportApprovalService, private readonly sftp: SftpService, private readonly security: SecuritySettingsService) {}

  onApplicationBootstrap(): void {
    this.maintenance.onCouncilTick('reports.scheduled', async (council) => {
      const now = Date.now();
      if (now - (this.lastTick.get(council) || 0) < 10 * 60 * 1000) return;
      this.lastTick.set(council, now);
      const due = await this.tenant.query<any>(council, `SELECT id FROM property.report_schedule WHERE NOT is_paused AND next_run_at IS NOT NULL AND next_run_at <= now() LIMIT 20`).catch(() => [] as any[]);
      for (const d of due) await this.runNow(council, null, d.id, { system: true }).catch((e) => this.log.warn(`Scheduled report ${d.id} for ${council}: ${e?.message || e}`));
    });
  }

  /** The next time a schedule falls due after `from`, in server time. */
  static nextRun(s: { frequency: string; day_of_week?: number | null; day_of_month?: number | null; hour: number }, from = new Date()): Date {
    const d = new Date(from.getTime()); d.setMinutes(0, 0, 0); d.setHours(Number(s.hour));
    if (d <= from) d.setDate(d.getDate() + 1);
    for (let i = 0; i < 400; i++) {
      if (s.frequency === 'daily') return d;
      if (s.frequency === 'weekly' && d.getDay() === Number(s.day_of_week ?? 1)) return d;
      if (s.frequency === 'monthly' && d.getDate() === Number(s.day_of_month ?? 1)) return d;
      d.setDate(d.getDate() + 1);
    }
    return d;
  }

  private canManage(user: any, ownerId: string | null) {
    return hasPermission(user?.permissions || [], 'admin.config') || (ownerId && user?.id === ownerId);
  }

  /** The staff a report can be sent to: names only. */
  recipients(council: string) {
    return this.tenant.query(council, `SELECT id, display_name AS "displayName", username FROM platform.app_user WHERE is_active AND NOT is_service_account ORDER BY display_name`);
  }

  async list(council: string, user: any) {
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.name, s.query_key AS "queryKey", q.name AS "queryName", s.frequency, s.day_of_week AS "dayOfWeek", s.day_of_month AS "dayOfMonth", s.hour, s.format,
              s.is_paused AS "isPaused", s.owner_id AS "ownerId", u.display_name AS owner,
              s.sftp_destination AS "sftpDestination", s.email_too AS "emailToo", s.approved_at AS "approvedAt", au.display_name AS "approvedBy", s.last_run_at AS "lastRunAt", s.next_run_at AS "nextRunAt",
              COALESCE((SELECT json_agg(json_build_object('userId', r.user_id, 'name', ru.display_name) ORDER BY ru.display_name) FROM property.report_schedule_recipient r JOIN platform.app_user ru ON ru.id=r.user_id WHERE r.schedule_id=s.id), '[]') AS recipients
         FROM property.report_schedule s LEFT JOIN meta.query q ON q.key=s.query_key LEFT JOIN platform.app_user u ON u.id=s.owner_id LEFT JOIN platform.app_user au ON au.id=s.approved_by ORDER BY s.name`);
    const admin = hasPermission(user?.permissions || [], 'admin.config');
    return rows.filter((r) => admin || r.ownerId === user?.id || (r.recipients || []).some((x: any) => x.userId === user?.id)).map((r) => ({ ...r, mine: r.ownerId === user?.id }));
  }

  async save(council: string, user: any, dto: any) {
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('Name the schedule.');
    if (!['daily', 'weekly', 'monthly'].includes(dto?.frequency)) throw new BadRequestException('A schedule runs daily, weekly or monthly.');
    const hour = dto.hour == null || dto.hour === '' ? 7 : Number(dto.hour);
    if (!(hour >= 0 && hour <= 23)) throw new BadRequestException('The hour is 0 to 23.');
    const dow = dto.frequency === 'weekly' ? Number(dto.dayOfWeek ?? 1) : null;
    const dom = dto.frequency === 'monthly' ? Number(dto.dayOfMonth ?? 1) : null;
    if (dow !== null && !(dow >= 0 && dow <= 6)) throw new BadRequestException('The day of the week is 0 (Sunday) to 6.');
    if (dom !== null && !(dom >= 1 && dom <= 28)) throw new BadRequestException('The day of the month is 1 to 28, so it falls in every month.');
    const format = dto.format === 'csv' ? 'csv' : dto.format === 'pdf' ? 'pdf' : dto.format === 'docx' ? 'docx' : 'xlsx';
    const recipients: string[] = Array.isArray(dto.recipients) ? [...new Set(dto.recipients.map(String))] as string[] : [];
    /* Build 34 (item 21): a schedule can push its file to an SFTP destination, by itself or as well as the emails. */
    const sftpDestination = String(dto.sftpDestination || '').trim() || null;
    const emailToo = sftpDestination ? dto.emailToo !== false : true;
    if (sftpDestination && !(await this.tenant.query(council, `SELECT 1 FROM property.sftp_destination WHERE code=$1 AND is_active`, [sftpDestination])).length)
      throw new BadRequestException('Choose an SFTP destination that is switched on.');
    if (!recipients.length && emailToo) throw new BadRequestException('Choose at least one member of staff to send it to.');
    /* The person setting it up must be able to run the list themselves. */
    const q = await this.queries.publishedList(council, user?.permissions || []);
    if (!q.some((x: any) => x.key === dto.queryKey)) throw new BadRequestException('Choose a published list you can run yourself.');
    const next = ReportScheduleService.nextRun({ frequency: dto.frequency, day_of_week: dow, day_of_month: dom, hour });
    return this.tenant.withUser(council, user?.id || null, async (c) => {
      let id = dto.id as string | undefined;
      if (id) {
        const ex = (await c.query(`SELECT owner_id FROM property.report_schedule WHERE id=$1`, [id])).rows[0];
        if (!ex) throw new NotFoundException('That schedule does not exist.');
        if (!this.canManage(user, ex.owner_id)) throw new ForbiddenException('Only the person who set it up, or an administrator, can change a schedule.');
        /* Build 34 (item 27): changing a schedule withdraws its approval, so what runs is what was approved. */
        await c.query(`UPDATE property.report_schedule SET name=$2, query_key=$3, frequency=$4, day_of_week=$5, day_of_month=$6, hour=$7, format=$8, is_paused=COALESCE($9, is_paused), next_run_at=$10,
                         sftp_destination=$11, email_too=$12, approved_by=NULL, approved_at=NULL, updated_at=now() WHERE id=$1`,
          [id, name, dto.queryKey, dto.frequency, dow, dom, hour, format, dto.isPaused == null ? null : !!dto.isPaused, next, sftpDestination, emailToo]);
        await c.query(`DELETE FROM property.report_schedule_recipient WHERE schedule_id=$1`, [id]);
      } else {
        id = (await c.query(`INSERT INTO property.report_schedule (name, query_key, frequency, day_of_week, day_of_month, hour, format, owner_id, next_run_at, sftp_destination, email_too) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [name, dto.queryKey, dto.frequency, dow, dom, hour, format, user?.id || null, next, sftpDestination, emailToo])).rows[0].id;
      }
      for (const r of recipients) {
        if (!(await c.query(`SELECT 1 FROM platform.app_user WHERE id=$1 AND is_active AND NOT is_service_account`, [r])).rowCount) throw new BadRequestException('A recipient is not an active member of staff.');
        await c.query(`INSERT INTO property.report_schedule_recipient (schedule_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, r]);
      }
      return { id, nextRunAt: next.toISOString() };
    });
  }

  async setPaused(council: string, user: any, id: string, paused: boolean) {
    const [s] = await this.tenant.query<any>(council, `SELECT owner_id, frequency, day_of_week, day_of_month, hour FROM property.report_schedule WHERE id=$1`, [id]);
    if (!s) throw new NotFoundException('That schedule does not exist.');
    if (!this.canManage(user, s.owner_id)) throw new ForbiddenException('Only the person who set it up, or an administrator, can pause a schedule.');
    await this.tenant.withUser(council, user?.id || null, (c) => c.query(`UPDATE property.report_schedule SET is_paused=$2, next_run_at=$3, updated_at=now() WHERE id=$1`, [id, paused, paused ? null : ReportScheduleService.nextRun(s)]));
    return { id, isPaused: paused };
  }

  async remove(council: string, user: any, id: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT owner_id FROM property.report_schedule WHERE id=$1`, [id]);
    if (!s) throw new NotFoundException('That schedule does not exist.');
    if (!this.canManage(user, s.owner_id)) throw new ForbiddenException('Only the person who set it up, or an administrator, can delete a schedule.');
    await this.tenant.withUser(council, user?.id || null, (c) => c.query(`DELETE FROM property.report_schedule WHERE id=$1`, [id]));
    return { deleted: true };
  }

  async runs(council: string, user: any, id: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT owner_id FROM property.report_schedule WHERE id=$1`, [id]);
    if (!s) throw new NotFoundException('That schedule does not exist.');
    if (!this.canManage(user, s.owner_id)) throw new ForbiddenException('Only the person who set it up, or an administrator, can see its sends.');
    return this.tenant.query(council, `SELECT r.ran_at AS "ranAt", u.display_name AS recipient, r.email, r.status, r.row_count AS "rowCount", r.reason FROM property.report_schedule_run r LEFT JOIN platform.app_user u ON u.id=r.user_id WHERE r.schedule_id=$1 ORDER BY r.ran_at DESC LIMIT 200`, [id]);
  }

  /** The file a recipient receives, in the schedule's format. */
  private async buildFile(council: string, s: any, res: any, forName: string | null) {
    const cols = res.columns as Array<{ key: string; label: string }>;
    const stamp = new Date().toISOString().slice(0, 10);
    const base = `${String(s.name).replace(/[^A-Za-z0-9 _-]/g, '')} ${stamp}`;
    if (s.format === 'csv') {
      return { filename: `${base}.csv`, contentBase64: Buffer.from('\uFEFF' + [cols.map((c) => csvCell(c.label)).join(','), ...res.rows.map((row: any) => cols.map((c) => csvCell(row[c.key])).join(','))].join('\r\n'), 'utf8').toString('base64'), contentType: 'text/csv' };
    }
    if (s.format === 'docx') {
      /* Build 33 (item 17): the same list as Word, with the council's masthead and the date. */
      const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`).catch(() => [] as any[]);
      const txt = (v: any) => (v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : /^\d{4}-\d{2}-\d{2}T/.test(String(v)) ? String(v).slice(0, 10) : String(v));
      const bytes = buildDocx({ masthead: cn?.name || undefined, title: String(s.name),
        lines: [`${res.rows.length} row(s) from the list ${res.name}, run on ${stamp}${forName ? ` for ${forName}` : ''} with that person's own permissions.`],
        table: { head: cols.map((c) => c.label), rows: res.rows.map((row: any) => cols.map((c) => txt(row[c.key]))) }, emptyText: 'The list returned no rows this time.' });
      return { filename: `${base}.docx`, contentBase64: bytes.toString('base64'), contentType: DOCX_CONTENT_TYPE };
    }
    if (s.format === 'pdf') {
      const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`).catch(() => [] as any[]);
      const cell = (v: any) => {
        if (v == null) return '';
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        const t = String(v);
        return /^\d{4}-\d{2}-\d{2}T/.test(t) ? t.slice(0, 10) : t;
      };
      const numeric = cols.map((c) => res.rows.length > 0 && res.rows.every((row: any) => row[c.key] == null || (typeof row[c.key] === 'number') || /^-?\d+(\.\d+)?$/.test(String(row[c.key]))));
      const blocks: Block[] = [
        { kind: 'para', runs: [{ text: `${res.rows.length} row(s) from the list ${res.name}, run on ${stamp}${forName ? ` for ${forName}` : ''} with that person's own permissions.`, style: 'italic' }] },
        { kind: 'spacer', height: 6 },
        res.rows.length
          ? { kind: 'table', head: cols.map((c) => c.label), rows: res.rows.map((row: any) => cols.map((c) => [{ text: cell(row[c.key]) }])), align: numeric.map((n) => (n ? 'right' : 'left')) }
          : { kind: 'para', runs: [{ text: 'The list returned no rows this time.' }] },
      ];
      const pdf = buildPdf(blocks, { title: String(s.name), masthead: cn?.name || null, footer: `${s.name}, ${stamp}` });
      return { filename: `${base}.pdf`, contentBase64: pdf.toString('base64'), contentType: 'application/pdf' };
    }
    return { filename: `${base}.xlsx`, contentBase64: buildXlsx([{ name: String(s.name).slice(0, 31), columns: cols.map((c) => ({ header: c.label })), rows: res.rows.map((row: any) => cols.map((c) => row[c.key] ?? null)) }]).toString('base64'), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  }

  /** The file exactly as a recipient would receive it, run with the CALLER's
   *  own permissions, so the person setting it up can look before it goes. */
  async preview(council: string, user: any, id: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.report_schedule WHERE id=$1`, [id]);
    if (!s) throw new NotFoundException('That schedule does not exist.');
    if (!this.canManage(user, s.owner_id)) throw new ForbiddenException('Only the person who set it up, or an administrator, can look at what it sends.');
    const res = await this.queries.run(council, s.query_key, user?.permissions || []);
    return this.buildFile(council, s, res, user?.displayName || user?.display_name || null);
  }

  /** Build 34 (item 27): someone with the approve exports permission approves a schedule, so it runs above the row limit. */
  async approve(council: string, user: any, id: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT id, name, owner_id FROM property.report_schedule WHERE id=$1`, [id]);
    if (!s) throw new NotFoundException('That schedule does not exist.');
    if (s.owner_id && s.owner_id === user?.id && !hasPermission(user?.permissions || [], '*')) throw new ForbiddenException('Someone else with the approve exports permission approves your own schedules.');
    await this.tenant.withUser(council, user?.id || null, (c) => c.query(`UPDATE property.report_schedule SET approved_by=$2, approved_at=now() WHERE id=$1`, [id, user?.id || null]));
    await this.tenant.query(council, `INSERT INTO audit.audit_access (user_id, kind, detail, row_count) VALUES ($1,'export_approved',$2,NULL)`,
      [user?.id || null, JSON.stringify({ scheduleId: id, schedule: s.name })]);
    return { id, approved: true };
  }

  /** Run a schedule now, once per recipient with their own permissions. The
   *  council's classification is printed on every file (build 34, item 26). */
  async runNow(council: string, user: any, id: string, opts: { system?: boolean } = {}) {
    const marking = await this.security.marking(council).catch(() => null);
    return withMarking(marking, () => this.runNowInner(council, user, id, opts));
  }

  private async runNowInner(council: string, user: any, id: string, opts: { system?: boolean } = {}) {
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.report_schedule WHERE id=$1`, [id]);
    if (!s) throw new NotFoundException('That schedule does not exist.');
    if (!opts.system && !this.canManage(user, s.owner_id)) throw new ForbiddenException('Only the person who set it up, or an administrator, can run a schedule.');
    const recips = await this.tenant.query<any>(council,
      `SELECT u.id, u.email, u.display_name AS name, platform.user_permissions(u.id, ro.permissions) AS permissions
         FROM property.report_schedule_recipient r JOIN platform.app_user u ON u.id=r.user_id LEFT JOIN platform.app_role ro ON ro.id=u.role_id
        WHERE r.schedule_id=$1 AND u.is_active`, [id]);
    const out: any[] = [];
    /* Build 34 (item 27): above the row limit, an unapproved schedule waits. */
    const waits = async (rows: number) => !s.approved_at && (await this.approvals.scheduleNeedsApproval(council, rows));
    let askedApproval = false;
    const askApproval = async (rows: number) => {
      if (askedApproval) return; askedApproval = true;
      await this.tenant.query(council,
        `INSERT INTO property.staff_notification (user_id, kind, title, body)
         SELECT u.id, 'export_approval', $1, $2 FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id
          WHERE u.is_active AND COALESCE(u.is_service_account,false)=false AND ('*' = ANY(r.permissions) OR 'exports.approve' = ANY(r.permissions))`,
        ['A scheduled report is waiting for approval', `${s.name} would send ${rows} rows, more than the council's limit. Approve it under Scheduled reports.`]).catch(() => undefined);
    };
    /* Build 34 (item 21): the file pushed to the SFTP destination, run once with the owner's permissions. */
    if (s.sftp_destination && s.owner_id) {
      const [owner] = await this.tenant.query<any>(council,
        `SELECT u.id, u.display_name AS name, platform.user_permissions(u.id, ro.permissions) AS permissions FROM platform.app_user u LEFT JOIN platform.app_role ro ON ro.id=u.role_id WHERE u.id=$1 AND u.is_active`, [s.owner_id]);
      const recordSftp = async (status: string, rows: number | null, reason: string | null) => {
        await this.tenant.withUser(council, null, (c) => c.query(`INSERT INTO property.report_schedule_run (schedule_id, user_id, email, status, row_count, reason) VALUES ($1,$2,NULL,$3,$4,$5)`, [id, s.owner_id, status, rows, reason]));
        out.push({ userId: s.owner_id, name: `SFTP ${s.sftp_destination}`, status, rowCount: rows, reason });
      };
      if (!owner) await recordSftp('failed', null, 'The person who set it up is no longer active.');
      else {
        try {
          const res = await this.queries.run(council, s.query_key, owner.permissions || []);
          if (await waits(res.rows.length)) { await askApproval(res.rows.length); await recordSftp('awaiting_approval', res.rows.length, 'More rows than the council allows without approval'); }
          else {
            const file = await this.buildFile(council, s, res, owner.name);
            const ext = String(file.filename).split('.').pop() || 'xlsx';
            const q = await this.sftp.queue(council, { destination: s.sftp_destination, source: 'report_schedule', sourceId: id, name: String(s.name), ext, content: Buffer.from(file.contentBase64, 'base64') });
            await recordSftp('sftp_queued', res.rows.length, `Queued as ${q.fileName}`);
          }
        } catch (e: any) { await recordSftp('failed', null, e?.message || String(e)); }
      }
    }
    for (const r of (s.email_too === false ? [] : recips)) {
      const record = async (status: string, rows: number | null, reason: string | null) => {
        await this.tenant.withUser(council, null, (c) => c.query(`INSERT INTO property.report_schedule_run (schedule_id, user_id, email, status, row_count, reason) VALUES ($1,$2,$3,$4,$5,$6)`, [id, r.id, r.email || null, status, rows, reason]));
        out.push({ userId: r.id, name: r.name, status, rowCount: rows, reason });
      };
      if (!hasPermission(r.permissions || [], 'lowcode.run')) { await record('not_permitted', null, 'Cannot run lists (lowcode.run)'); continue; }
      let res: any;
      try { res = await this.queries.run(council, s.query_key, r.permissions || []); }
      catch (e: any) { await record(e?.status === 403 ? 'not_permitted' : 'failed', null, e?.message || String(e)); continue; }
      if (await waits(res.rows.length)) { await askApproval(res.rows.length); await record('awaiting_approval', res.rows.length, 'More rows than the council allows without approval'); continue; }
      if (!r.email) { await record('no_email', res.rows.length, 'No email address on the account'); continue; }
      const stamp = new Date().toISOString().slice(0, 10);
      const file = await this.buildFile(council, s, res, r.name);
      const sent: any = await this.email.send(council, {
        to: r.email, subject: `${s.name}, ${stamp}`,
        html: `<p>${s.name}: ${res.rows.length} row(s) from the list ${res.name}, attached.</p><p>You receive this because you are a recipient of a scheduled report. The person who set it up can pause or change it.</p>`,
        attachments: [file],
      }, { userId: s.owner_id }).catch((e: any) => ({ sent: false, reason: e?.message || String(e) }));
      await record(sent?.sent ? 'sent' : sent?.withheld ? 'withheld' : 'failed', res.rows.length, sent?.sent ? null : (sent?.reason || null));
    }
    const next = s.is_paused ? null : ReportScheduleService.nextRun(s);
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.report_schedule SET last_run_at=now(), next_run_at=$2 WHERE id=$1`, [id, next]));
    return { id, recipients: out, nextRunAt: next ? next.toISOString() : null };
  }
}
