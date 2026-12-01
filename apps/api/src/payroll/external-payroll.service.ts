import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { createHash } from 'crypto';
import { mkdir, readFile, readdir, rename, stat } from 'fs/promises';
import { join, resolve } from 'path';
import { MaintenanceService } from '../jobs/maintenance.service';
import { TenantService } from '../database/tenant.service';
import { splitCsv } from '../finance/statement-parsers';
import { PayrollService } from './payroll.service';
import { PayCloseService } from './pay-close.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * THE EXTERNAL PAYROLL INTERFACE (M11 WF-A1 to WF-A8; migration 0386)
 *
 * For a council whose pay is calculated in another system. LGERP interprets
 * the approved timesheets and leave against the award, maps each bucket to the
 * other system's pay code, and sends one file per pay group per period. The
 * file layout (employee number, pay code, date, hours, cost centre, line key)
 * is a proposal to confirm against the receiving system's import.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const csvCell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const dayBefore = (d: string) => new Date(new Date(d + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10);
const HEAD = ['Employee number', 'Pay code', 'Date', 'Hours', 'Cost centre', 'Line key'];

function rowsOf(text: string): Record<string, string>[] {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const head = splitCsv(lines[0]).map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  return lines.slice(1).map((l) => { const c = splitCsv(l); const o: Record<string, string> = {}; head.forEach((h, i) => { o[h] = (c[i] ?? '').trim(); }); return o; });
}

@Injectable()
export class ExternalPayrollService implements OnApplicationBootstrap {
  private readonly log = new Logger('ExternalPayrollPickup');
  private readonly lastPick = new Map<string, number>();
  constructor(private readonly tenant: TenantService, private readonly payroll: PayrollService, private readonly close: PayCloseService,
              private readonly maintenance: MaintenanceService) {}

  /* ---- WF-A6: the employee file, picked up from a folder on a schedule ---------------- */
  onApplicationBootstrap(): void {
    if (!process.env.PAYROLL_PICKUP_DIR) return;
    this.maintenance.onCouncilTick('payroll.pickup', async (council) => {
      const now = Date.now();
      if (now - (this.lastPick.get(council) || 0) < 15 * 60 * 1000) return;
      this.lastPick.set(council, now);
      await this.pickUp(council, null).catch((e) => this.log.warn(`Payroll file pick-up for ${council}: ${e?.message || e}`));
    });
  }
  /** The folder for this council: a subfolder named by the council code where
   *  there is one (a server hosting several councils), otherwise the folder. */
  private async pickupDir(council: string): Promise<string | null> {
    const root = String(process.env.PAYROLL_PICKUP_DIR || '').trim();
    if (!root) return null;
    const sub = resolve(root, council);
    try { if ((await stat(sub)).isDirectory()) return sub; } catch { /* no subfolder */ }
    return resolve(root);
  }
  pickupStatus(council: string) {
    return this.pickupDir(council).then(async (dir) => ({
      configured: !!dir,
      waiting: dir ? (await readdir(dir).catch(() => [] as string[])).filter((f) => /\.csv$/i.test(f)).length : 0,
      lastPicked: (await this.tenant.query<any>(council, `SELECT source_file AS "sourceFile", imported_at AS "importedAt", rows_read AS "rowsRead", rows_applied AS "rowsApplied" FROM property.external_payroll_import WHERE picked_up ORDER BY imported_at DESC LIMIT 1`))[0] || null,
    }));
  }
  /** Read every employee file waiting in the folder, once each, and move it to
   *  processed/. A file already read (by the hash of its bytes) is moved
   *  without being read again. */
  async pickUp(council: string, user: string | null) {
    const dir = await this.pickupDir(council);
    if (!dir) throw new BadRequestException('No pick-up folder is set on this server. The administrator sets PAYROLL_PICKUP_DIR in the environment file to the folder the payroll system writes its employee file to, and restarts the API. The folder is not typed on a screen on purpose.');
    const files = (await readdir(dir).catch(() => { throw new BadRequestException('The pick-up folder cannot be read. Check that it exists and that the iConciergeCRM service can read it.'); }))
      .filter((f) => /\.csv$/i.test(f)).sort();
    const done = join(dir, 'processed');
    const out: any[] = [];
    for (const f of files) {
      const full = join(dir, f);
      const bytes = await readFile(full);
      const sha = createHash('sha256').update(bytes).digest('hex');
      const seen = (await this.tenant.query<any>(council, `SELECT id FROM property.external_payroll_import WHERE file_sha=$1`, [sha]))[0];
      let result: any = { file: f, status: 'already_read' };
      if (!seen) {
        try {
          const r = await this.importEmployees(council, user, { csv: bytes.toString('utf8').replace(/^\uFEFF/, '') });
          await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.external_payroll_import SET source_file=$2, file_sha=$3, picked_up=true WHERE id=$1`, [r.id, f, sha]));
          result = { file: f, status: 'read', read: r.read, applied: r.applied, exceptions: r.exceptions.length };
        } catch (e: any) {
          result = { file: f, status: 'refused', reason: e?.message || String(e) };
        }
      }
      if (result.status !== 'refused') {
        await mkdir(done, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await rename(full, join(done, `${stamp}-${f}`));
      }
      out.push(result);
    }
    return { folder: dir, files: out };
  }

  /* ---- WF-A2: the pay code map, effective dated ------------------------------------- */
  payCodes(council: string, all = false) {
    return this.tenant.query(council,
      `SELECT x.id, x.bucket, x.pay_code AS "payCode", x.effective_from::text AS "effectiveFrom", x.effective_to::text AS "effectiveTo", u.display_name AS "createdBy", x.created_at AS "createdAt"
         FROM property.external_pay_code x LEFT JOIN platform.app_user u ON u.id = x.created_by
        ${all ? '' : 'WHERE x.effective_to IS NULL'} ORDER BY x.bucket, x.effective_from`);
  }
  async savePayCode(council: string, user: string | null, dto: any) {
    const bucket = String(dto.bucket || '').trim().toUpperCase(), code = String(dto.payCode || '').trim();
    if (!/^[A-Z0-9_]{2,30}$/.test(bucket)) throw new BadRequestException('Name the bucket, for example ORD or LV_ANNUAL.');
    if (!code) throw new BadRequestException('Give the pay code in the external payroll.');
    if (!D.test(dto.effectiveFrom || '')) throw new BadRequestException('Give the date the mapping takes effect.');
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT id, effective_from::text AS f FROM property.external_pay_code WHERE bucket=$1 AND effective_to IS NULL`, [bucket])).rows[0];
      if (cur && cur.f >= dto.effectiveFrom) throw new BadRequestException(`The current mapping for ${bucket} took effect on ${cur.f}. A new one must start after that.`);
      if (cur) await c.query(`UPDATE property.external_pay_code SET effective_to=$2, closed_by=$3, closed_at=now() WHERE id=$1`, [cur.id, dayBefore(dto.effectiveFrom), user]);
      const id = (await c.query(`INSERT INTO property.external_pay_code (bucket, pay_code, effective_from, created_by) VALUES ($1,$2,$3,$4) RETURNING id`, [bucket, code, dto.effectiveFrom, user])).rows[0].id;
      return { id, bucket, payCode: code, effectiveFrom: dto.effectiveFrom };
    });
  }

  private async mapper(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT bucket, pay_code, effective_from::text AS f, effective_to::text AS t FROM property.external_pay_code`);
    return (bucket: string, date: string) => rows.find((r) => r.bucket === bucket && r.f <= date && (!r.t || r.t >= date))?.pay_code || null;
  }

  private async settings(council: string) {
    return (await this.tenant.query<any>(council, `SELECT external_payroll, external_system, external_payslip_url FROM property.payroll_settings WHERE id=1`))[0] || {};
  }

  /* ---- WF-A3: preview and export ---------------------------------------------------- */
  private async build(council: string, dto: any) {
    if (!D.test(dto.from || '') || !D.test(dto.to || '') || dto.to < dto.from) throw new BadRequestException('Give the period, from and to.');
    const s = await this.settings(council);
    if (!s.external_payroll) throw new BadRequestException('The council calculates pay in iConciergeCRM. Switch on the external payroll in Payroll settings first.');
    const map = await this.mapper(council);
    const raw = await this.payroll.interpretedHours(council, dto.payGroupId || null, dto.from, dto.to);
    const lines: any[] = raw.map((l) => ({ ...l, payCode: map(l.bucket, l.workDate), lineKey: sha(`${l.employeeNumber}|${l.bucket}|${l.workDate}`).slice(0, 16) }));
    /* WF-C8 and WF-F4: approved corrections to a period already locked go in
       as adjustment lines, the difference each makes, bucket by bucket. */
    const corr = await this.close.correctionLines(council, dto.payGroupId || null);
    for (const l of corr.filter((x) => !x.none)) lines.push({ ...l, adjustment: true, payCode: map(l.bucket, l.workDate), lineKey: sha(`ADJ|${l.correctionId}|${l.bucket}`).slice(0, 16) });
    const unmapped = [...new Set(lines.filter((l) => !l.payCode).map((l) => l.bucket))];
    return { lines, unmapped, system: s.external_system, correctionIds: [...new Set(corr.map((x) => x.correctionId))] };
  }
  async preview(council: string, q: any) {
    const b = await this.build(council, q);
    return { lines: b.lines, unmapped: b.unmapped, employees: new Set(b.lines.map((l) => l.employeeNumber)).size, totalHours: r2(b.lines.reduce((t, l) => t + l.hours, 0)) };
  }
  private fileOf(lines: any[]) {
    return [HEAD, ...lines.map((l) => [l.employeeNumber, l.payCode, l.workDate, Number(l.hours).toFixed(2), l.costCentre || '', l.lineKey])].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }
  private async writeExport(c: any, user: string | null, head: any, lines: any[]) {
    const n = Number((await c.query(`SELECT count(*) AS n FROM property.external_pay_export`)).rows[0].n) + 1;
    const reference = `EXP-${String(head.periodEnd).slice(0, 4)}-${String(n).padStart(4, '0')}`;
    const content = this.fileOf(lines);
    const id = (await c.query(
      `INSERT INTO property.external_pay_export (reference, pay_group_id, period_start, period_end, kind, rerun_reason, supersedes_id, line_count, employee_count, total_hours, file_sha256, content, exported_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [reference, head.payGroupId || null, head.periodStart, head.periodEnd, head.kind, head.reason || null, head.supersedesId || null, lines.length,
        new Set(lines.map((l) => l.employeeNumber)).size, r2(lines.reduce((t, l) => t + Number(l.hours), 0)), sha(content), content, user])).rows[0].id;
    let i = 0;
    for (const l of lines) {
      await c.query(`INSERT INTO property.external_pay_export_line (export_id, line_no, line_key, employee_id, employee_number, bucket, pay_code, work_date, hours, cost_centre) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [id, ++i, l.lineKey, l.employeeId || null, l.employeeNumber, l.bucket, l.payCode, l.workDate, l.hours, l.costCentre || null]);
    }
    return { id, reference, lines: lines.length, sha256: sha(content) };
  }
  async export(council: string, user: string | null, dto: any) {
    const b = await this.build(council, dto);
    if (b.unmapped.length) throw new BadRequestException(`These buckets have no ${b.system} pay code for the period: ${b.unmapped.join(', ')}. Map them first.`);
    if (!b.lines.length) throw new BadRequestException('There are no approved timesheets or leave for this pay group and period.');
    return this.tenant.withUser(council, user, async (c) => {
      const prior = (await c.query(`SELECT id, reference FROM property.external_pay_export WHERE pay_group_id IS NOT DISTINCT FROM $1 AND period_start=$2 AND period_end=$3 AND kind IN ('period','rerun') AND status <> 'superseded' ORDER BY exported_at DESC LIMIT 1`,
        [dto.payGroupId || null, dto.from, dto.to])).rows[0];
      const reason = String(dto.rerunReason || '').trim();
      if (prior && !reason) throw new BadRequestException(`${prior.reference} already sent this period. Sending it again needs a reason.`);
      if (prior) await c.query(`UPDATE property.external_pay_export SET status='superseded' WHERE id=$1`, [prior.id]);
      const out = await this.writeExport(c, user, { payGroupId: dto.payGroupId, periodStart: dto.from, periodEnd: dto.to, kind: prior ? 'rerun' : 'period', reason, supersedesId: prior?.id }, b.lines);
      if (b.correctionIds.length) await c.query(`UPDATE property.timesheet_correction SET exported_in=$2 WHERE id = ANY($1::uuid[])`, [b.correctionIds, out.id]);
      await this.close.lock(council, user, { payGroupId: dto.payGroupId, from: dto.from, to: dto.to }, out.id, c);
      return { ...out, adjustments: b.lines.filter((l) => l.adjustment).length, locked: true };
    });
  }

  /* ---- WF-A4: the export log and reconciliation -------------------------------------- */
  exports(council: string) {
    return this.tenant.query(council,
      `SELECT x.id, x.reference, g.name AS "payGroup", x.period_start::text AS "periodStart", x.period_end::text AS "periodEnd", x.kind, x.rerun_reason AS "rerunReason", x.status,
              x.line_count AS "lineCount", x.employee_count AS "employeeCount", x.total_hours AS "totalHours", x.file_sha256 AS "sha256", x.accepted_lines AS "acceptedLines", x.rejected_lines AS "rejectedLines",
              u.display_name AS "exportedBy", x.exported_at AS "exportedAt"
         FROM property.external_pay_export x LEFT JOIN property.pay_group g ON g.id=x.pay_group_id LEFT JOIN platform.app_user u ON u.id=x.exported_by ORDER BY x.exported_at DESC`);
  }
  async file(council: string, id: string) {
    const [x] = await this.tenant.query<any>(council, `SELECT content FROM property.external_pay_export WHERE id=$1`, [id]);
    if (!x) throw new NotFoundException('There is no such export.');
    return x.content;
  }
  async reconciliation(council: string, id: string) {
    const [x] = await this.tenant.query<any>(council, `SELECT reference, status, line_count, total_hours FROM property.external_pay_export WHERE id=$1`, [id]);
    if (!x) throw new NotFoundException('There is no such export.');
    const by = await this.tenant.query<any>(council, `SELECT status, count(*)::int AS lines, COALESCE(sum(hours),0) AS hours FROM property.external_pay_export_line WHERE export_id=$1 GROUP BY status`, [id]);
    const rejected = await this.tenant.query<any>(council, `SELECT line_no AS "lineNo", employee_number AS "employeeNumber", pay_code AS "payCode", work_date::text AS "date", hours, reject_reason AS reason, status FROM property.external_pay_export_line WHERE export_id=$1 AND status IN ('rejected','resent') ORDER BY line_no`, [id]);
    const st = (k: string) => by.find((b) => b.status === k) || { lines: 0, hours: 0 };
    return { reference: x.reference, status: x.status, sent: { lines: x.line_count, hours: Number(x.total_hours) }, accepted: { lines: st('accepted').lines, hours: r2(st('accepted').hours) },
      rejected: { lines: st('rejected').lines, hours: r2(st('rejected').hours) }, resent: { lines: st('resent').lines, hours: r2(st('resent').hours) }, awaiting: { lines: st('sent').lines, hours: r2(st('sent').hours) }, rejectedLines: rejected };
  }

  /* ---- WF-A5: the external system's result, and resending what it rejected ------------ */
  async recordResult(council: string, user: string | null, id: string, dto: any) {
    const rej: Array<{ line: number; reason: string }> = Array.isArray(dto.rejections) ? dto.rejections.map((r: any) => ({ line: Number(r.line ?? r.lineNo), reason: String(r.reason || '') }))
      : rowsOf(dto.csv || '').map((r) => ({ line: Number(r.line || r.line_no), reason: r.reason || r.message || '' }));
    return this.tenant.withUser(council, user, async (c) => {
      const [x] = (await c.query(`SELECT id, status, line_count FROM property.external_pay_export WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!x) throw new NotFoundException('There is no such export.');
      if (x.status === 'superseded') throw new BadRequestException('That export was superseded by a later one.');
      const bad = rej.filter((r) => !(r.line >= 1 && r.line <= x.line_count));
      if (bad.length) throw new BadRequestException(`These lines are not in the export: ${bad.map((b) => b.line || '?').join(', ')}.`);
      for (const r of rej) await c.query(`UPDATE property.external_pay_export_line SET status='rejected', reject_reason=$3 WHERE export_id=$1 AND line_no=$2 AND status='sent'`, [id, r.line, r.reason || 'Rejected']);
      await c.query(`UPDATE property.external_pay_export_line SET status='accepted' WHERE export_id=$1 AND status='sent'`, [id]);
      const n = (await c.query(`SELECT count(*) FILTER (WHERE status='accepted')::int AS a, count(*) FILTER (WHERE status IN ('rejected','resent'))::int AS r FROM property.external_pay_export_line WHERE export_id=$1`, [id])).rows[0];
      await c.query(`UPDATE property.external_pay_export SET status=$2, accepted_lines=$3, rejected_lines=$4 WHERE id=$1`, [id, n.r ? 'partly_rejected' : 'accepted', n.a, n.r]);
      return { id, accepted: n.a, rejected: n.r };
    });
  }
  /** Rebuilds only the rejected lines, with the employee's CURRENT number and
   *  the pay code map in force, so a correction made since is what goes. A line
   *  is resent once; asking again with nothing left rejected is refused. */
  async resend(council: string, user: string | null, id: string) {
    const map = await this.mapper(council);
    return this.tenant.withUser(council, user, async (c) => {
      const [x] = (await c.query(`SELECT id, pay_group_id, period_start::text AS ps, period_end::text AS pe FROM property.external_pay_export WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!x) throw new NotFoundException('There is no such export.');
      const rej = (await c.query(
        `SELECT l.id, l.employee_id, COALESCE(e.employee_number, l.employee_number) AS employee_number, l.bucket, l.work_date::text AS work_date, l.hours, COALESCE(e.cost_centre_code, l.cost_centre) AS cost_centre
           FROM property.external_pay_export_line l LEFT JOIN property.employee e ON e.id=l.employee_id WHERE l.export_id=$1 AND l.status='rejected' ORDER BY l.line_no`, [id])).rows;
      if (!rej.length) throw new BadRequestException('Nothing on this export is waiting to be resent.');
      const lines = rej.map((l: any) => ({ employeeId: l.employee_id, employeeNumber: l.employee_number, bucket: l.bucket, workDate: l.work_date, hours: Number(l.hours), costCentre: l.cost_centre, payCode: map(l.bucket, l.work_date), lineKey: sha(`${l.employee_number}|${l.bucket}|${l.work_date}`).slice(0, 16) }));
      const unmapped = [...new Set(lines.filter((l: any) => !l.payCode).map((l: any) => l.bucket))];
      if (unmapped.length) throw new BadRequestException(`These buckets still have no pay code: ${unmapped.join(', ')}.`);
      await c.query(`UPDATE property.external_pay_export_line SET status='resent' WHERE id = ANY($1::uuid[])`, [rej.map((l: any) => l.id)]);
      return this.writeExport(c, user, { payGroupId: x.pay_group_id, periodStart: x.ps, periodEnd: x.pe, kind: 'resend', supersedesId: id }, lines);
    });
  }

  /* ---- WF-A6: pay group, ordinary hours and base rate from the payroll --------------- */
  async importEmployees(council: string, user: string | null, dto: any) {
    const rows = rowsOf(dto.csv || '');
    if (!rows.length) throw new BadRequestException('The file needs a header row and at least one employee.');
    const groups = new Map((await this.tenant.query<any>(council, `SELECT id, code FROM property.pay_group`)).map((g) => [String(g.code).toUpperCase(), g.id]));
    return this.tenant.withUser(council, user, async (c) => {
      const exceptions: any[] = []; let applied = 0; const seen = new Set<string>();
      for (const r of rows) {
        const num = r.employee_number || r.employee || '';
        const e = (await c.query(`SELECT id FROM property.employee WHERE employee_number=$1`, [num])).rows[0];
        if (!e) { exceptions.push({ employeeNumber: num, problem: 'Not an employee in iConciergeCRM' }); continue; }
        seen.add(num);
        const g = r.pay_group ? groups.get(r.pay_group.toUpperCase()) : undefined;
        if (r.pay_group && !g) { exceptions.push({ employeeNumber: num, problem: `No pay group ${r.pay_group}` }); continue; }
        const hrs = r.ordinary_weekly_hours || r.ordinary_hours, rate = r.base_rate;
        if ((hrs && !(Number(hrs) > 0 && Number(hrs) <= 76)) || (rate && !(Number(rate) > 0))) { exceptions.push({ employeeNumber: num, problem: 'Hours or rate is not a number' }); continue; }
        await c.query(`UPDATE property.employee SET pay_group_id=COALESCE($2, pay_group_id), ordinary_weekly_hours=COALESCE($3, ordinary_weekly_hours), external_base_rate=COALESCE($4, external_base_rate) WHERE id=$1`,
          [e.id, g || null, hrs ? Number(hrs) : null, rate ? Number(rate) : null]);
        applied++;
      }
      const missing = (await c.query(`SELECT employee_number FROM property.employee WHERE status <> 'terminated' AND employee_number IS NOT NULL AND NOT (employee_number = ANY($1::text[])) ORDER BY employee_number`, [[...seen]])).rows;
      for (const m of missing) exceptions.push({ employeeNumber: m.employee_number, problem: 'Active in iConciergeCRM but not in the payroll file' });
      const id = (await c.query(`INSERT INTO property.external_payroll_import (kind, rows_read, rows_applied, exceptions, imported_by) VALUES ('employees',$1,$2,$3,$4) RETURNING id`, [rows.length, applied, JSON.stringify(exceptions), user])).rows[0].id;
      return { id, read: rows.length, applied, exceptions };
    });
  }

  /* ---- WF-A7: leave balances from the payroll, for the types it is master of ---------- */
  leaveTypes(council: string) {
    return this.tenant.query(council, `SELECT code, name, balance_master AS "balanceMaster" FROM property.leave_type ORDER BY sort_order`);
  }
  async saveLeaveMaster(council: string, user: string | null, code: string, dto: any) {
    if (!['lgerp', 'external'].includes(dto.balanceMaster)) throw new BadRequestException('The balance is kept either in iConciergeCRM or in the external payroll.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.leave_type SET balance_master=$2 WHERE code=$1 RETURNING code`, [code, dto.balanceMaster]);
      if (!r.rowCount) throw new NotFoundException('There is no such leave type.');
      return { code, balanceMaster: dto.balanceMaster };
    });
  }
  async importLeaveBalances(council: string, user: string | null, dto: any) {
    if (!D.test(dto.asAt || '')) throw new BadRequestException('Give the date the balances are as at.');
    const rows = rowsOf(dto.csv || '');
    if (!rows.length) throw new BadRequestException('The file needs a header row and at least one balance.');
    const types = new Map((await this.tenant.query<any>(council, `SELECT id, code, balance_master FROM property.leave_type`)).map((t) => [String(t.code).toUpperCase(), t]));
    return this.tenant.withUser(council, user, async (c) => {
      const exceptions: any[] = []; let applied = 0;
      for (const r of rows) {
        const num = r.employee_number || r.employee || '', t = types.get(String(r.leave_type || '').toUpperCase()), bal = Number(r.balance_hours ?? r.balance);
        const e = (await c.query(`SELECT id FROM property.employee WHERE employee_number=$1`, [num])).rows[0];
        if (!e) { exceptions.push({ employeeNumber: num, problem: 'Not an employee in iConciergeCRM' }); continue; }
        if (!t) { exceptions.push({ employeeNumber: num, problem: `No leave type ${r.leave_type}` }); continue; }
        if (t.balance_master !== 'external') { exceptions.push({ employeeNumber: num, problem: `${t.code} balances are kept in LGERP` }); continue; }
        if (!Number.isFinite(bal)) { exceptions.push({ employeeNumber: num, problem: 'The balance is not a number' }); continue; }
        await c.query(`INSERT INTO property.leave_balance (employee_id, leave_type_id, balance_hours, as_at, updated_at) VALUES ($1,$2,$3,$4,now())
                       ON CONFLICT (employee_id, leave_type_id) DO UPDATE SET balance_hours=EXCLUDED.balance_hours, as_at=EXCLUDED.as_at, updated_at=now()`, [e.id, t.id, r2(bal), dto.asAt]);
        applied++;
      }
      const id = (await c.query(`INSERT INTO property.external_payroll_import (kind, as_at, rows_read, rows_applied, exceptions, imported_by) VALUES ('leave_balances',$1,$2,$3,$4,$5) RETURNING id`, [dto.asAt, rows.length, applied, JSON.stringify(exceptions), user])).rows[0].id;
      return { id, read: rows.length, applied, exceptions };
    });
  }
  imports(council: string) {
    return this.tenant.query(council,
      `SELECT i.id, i.kind, i.as_at::text AS "asAt", i.rows_read AS "rowsRead", i.rows_applied AS "rowsApplied", jsonb_array_length(i.exceptions)::int AS "exceptionCount", i.exceptions, u.display_name AS "importedBy", i.imported_at AS "importedAt", i.source_file AS "sourceFile", i.picked_up AS "pickedUp"
         FROM property.external_payroll_import i LEFT JOIN platform.app_user u ON u.id=i.imported_by ORDER BY i.imported_at DESC LIMIT 50`);
  }

  /* ---- WF-A8: where staff see their payslips ---------------------------------------- */
  async payslipLink(council: string) {
    const s = await this.settings(council);
    return { external: !!s.external_payroll, system: s.external_system || null, url: s.external_payroll ? s.external_payslip_url || null : null };
  }
}
