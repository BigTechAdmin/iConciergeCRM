import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { splitCsv } from '../finance/statement-parsers';
import { PayrollService } from './payroll.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * CLOSING A PAY PERIOD (M12 WF-C1, WF-C8, WF-F1 to WF-F5, WF-G3; migration 0388)
 *
 * One place for payroll to see what is in, what is missing and what is odd
 * about a period, to compare it with the last one, to lock it, to check it
 * against the payroll system's own results, and to correct an approved
 * timesheet without losing what it said before.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (d: string, n: number) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
const span = (a: string, b: string) => Math.round((new Date(b + 'T00:00:00Z').getTime() - new Date(a + 'T00:00:00Z').getTime()) / 86400000) + 1;
/** The week endings (Sundays) that fall in a period. */
const sundays = (from: string, to: string) => { const out: string[] = []; let d = from; while (new Date(d + 'T00:00:00Z').getUTCDay() !== 0) d = addDays(d, 1); for (; d <= to; d = addDays(d, 7)) out.push(d); return out; };

@Injectable()
export class PayCloseService {
  constructor(private readonly tenant: TenantService, private readonly payroll: PayrollService) {}

  private period(q: any) {
    if (!D.test(q.from || '') || !D.test(q.to || '') || q.to < q.from) throw new BadRequestException('Give the pay period, from and to.');
    return { from: q.from as string, to: q.to as string, group: (q.payGroupId || null) as string | null };
  }

  /* ---- WF-C1: the pay calendar ------------------------------------------------------ */
  calendar(council: string, payGroupId?: string) {
    return this.tenant.query(council,
      `SELECT pc.id, pc.pay_group_id AS "payGroupId", COALESCE(g.name,'All staff') AS "payGroup", pc.period_start::text AS "periodStart", pc.period_end::text AS "periodEnd", pc.pay_date::text AS "payDate",
              pc.status, pc.locked_at AS "lockedAt", u.display_name AS "lockedBy", pc.lock_reason AS "lockReason", x.reference AS "export"
         FROM property.pay_calendar pc LEFT JOIN property.pay_group g ON g.id=pc.pay_group_id LEFT JOIN platform.app_user u ON u.id=pc.locked_by LEFT JOIN property.external_pay_export x ON x.id=pc.export_id
        WHERE ($1::uuid IS NULL OR pc.pay_group_id=$1::uuid) ORDER BY pc.period_start DESC LIMIT 200`, [payGroupId || null]);
  }
  /** Generates the periods for a pay group from a first period start, on the
   *  group's frequency, for the number of periods asked (a year by default). */
  async generateCalendar(council: string, user: string | null, dto: any) {
    if (!dto.payGroupId) throw new BadRequestException('Choose the pay group.');
    if (!D.test(dto.firstStart || '')) throw new BadRequestException('Give the first day of the first period.');
    const [g] = await this.tenant.query<any>(council, `SELECT frequency FROM property.pay_group WHERE id=$1`, [dto.payGroupId]);
    if (!g) throw new NotFoundException('There is no such pay group.');
    const len = g.frequency === 'weekly' ? 7 : g.frequency === 'fortnightly' ? 14 : 0;
    const count = Math.min(60, Math.max(1, Number(dto.periods || (g.frequency === 'monthly' ? 12 : g.frequency === 'weekly' ? 52 : 26))));
    const payLag = Number(dto.payDaysAfterEnd ?? 4);
    return this.tenant.withUser(council, user, async (c) => {
      let start = dto.firstStart as string, made = 0;
      for (let i = 0; i < count; i++) {
        let end: string;
        if (len) end = addDays(start, len - 1);
        else { const s = new Date(start + 'T00:00:00Z'); end = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, s.getUTCDate()) - 86400000).toISOString().slice(0, 10); }
        const r = await c.query(`INSERT INTO property.pay_calendar (pay_group_id, period_start, period_end, pay_date) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [dto.payGroupId, start, end, addDays(end, payLag)]);
        made += r.rowCount || 0;
        start = addDays(end, 1);
      }
      return { created: made };
    });
  }
  async lock(council: string, user: string | null, dto: any, exportId: string | null = null, c0?: any) {
    const p = this.period(dto);
    const run = async (c: any) => {
      const cur = (await c.query(`SELECT id, status FROM property.pay_calendar WHERE pay_group_id IS NOT DISTINCT FROM $1 AND period_start=$2`, [p.group, p.from])).rows[0];
      if (cur?.status === 'locked' && !exportId) throw new BadRequestException('That period is already locked.');
      if (cur) await c.query(`UPDATE property.pay_calendar SET status='locked', period_end=$2, locked_at=COALESCE(locked_at, now()), locked_by=COALESCE(locked_by,$3), lock_reason=COALESCE(lock_reason,$4), export_id=COALESCE($5, export_id) WHERE id=$1`,
        [cur.id, p.to, user, dto.reason || (exportId ? 'Sent to the external payroll' : null), exportId]);
      else await c.query(`INSERT INTO property.pay_calendar (pay_group_id, period_start, period_end, status, locked_at, locked_by, lock_reason, export_id) VALUES ($1,$2,$3,'locked',now(),$4,$5,$6)`,
        [p.group, p.from, p.to, user, dto.reason || (exportId ? 'Sent to the external payroll' : null), exportId]);
      return { locked: true, payGroupId: p.group, from: p.from, to: p.to };
    };
    return c0 ? run(c0) : this.tenant.withUser(council, user, run);
  }
  async unlock(council: string, user: string | null, id: string, dto: any) {
    const reason = String(dto.reason || '').trim();
    if (!reason) throw new BadRequestException('Say why the period is being opened again.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.pay_calendar SET status='open', lock_reason=$2 WHERE id=$1 AND status='locked' RETURNING id`, [id, `Opened again: ${reason}`]);
      if (!r.rowCount) throw new BadRequestException('That period is not locked.');
      return { id, status: 'open' };
    });
  }

  /* ---- WF-F1: the close workspace ---------------------------------------------------- */
  async status(council: string, q: any) {
    const p = this.period(q);
    const emps = await this.tenant.query<any>(council,
      `SELECT e.id, e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name, COALESCE(e.pay_basis,'timesheet') AS basis,
              COALESCE(ap.title, 'No approver set') AS approver
         FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id LEFT JOIN property.position ap ON ap.id=p.reports_to_id
        WHERE e.status <> 'terminated' AND ($1::uuid IS NULL OR e.pay_group_id=$1::uuid) ORDER BY e.last_name`, [p.group]);
    const sheets = await this.tenant.query<any>(council,
      `SELECT t.id, t.employee_id AS "employeeId", t.week_ending::text AS "weekEnding", t.status, (t.returned_at IS NOT NULL AND t.status='draft') AS returned
         FROM property.timesheet t WHERE t.week_ending BETWEEN $1 AND $2 AND t.employee_id = ANY($3::uuid[])`, [p.from, p.to, emps.map((e) => e.id)]);
    const leave = await this.tenant.query<any>(council,
      `SELECT lr.employee_id AS "employeeId", lr.status, count(*)::int AS n, sum(lr.hours) AS hours FROM property.leave_request lr
        WHERE lr.start_date <= $2 AND lr.end_date >= $1 AND lr.employee_id = ANY($3::uuid[]) AND lr.status IN ('submitted','approved','taken') GROUP BY 1,2`, [p.from, p.to, emps.map((e) => e.id)]);
    const weeks = sundays(p.from, p.to);
    const counts = { draft: 0, submitted: 0, approved: 0, returned: 0, rejected: 0, missing: 0, leaveSubmitted: 0, leaveApproved: 0 };
    const byApprover = new Map<string, any>();
    const rows = emps.map((e) => {
      const mine = sheets.filter((s) => s.employeeId === e.id);
      const missing = e.basis === 'timesheet' ? weeks.filter((w) => !mine.some((s) => s.weekEnding === w)) : [];
      const st = (k: string) => mine.filter((s) => (k === 'returned' ? s.returned : s.status === k && !s.returned)).length;
      const lv = leave.filter((l) => l.employeeId === e.id);
      const row = { ...e, draft: st('draft'), submitted: st('submitted'), approved: st('approved'), returned: st('returned'), rejected: st('rejected'), missing: missing.length, missingWeeks: missing,
        leaveSubmitted: lv.filter((l) => l.status === 'submitted').reduce((t, l) => t + l.n, 0), leaveApproved: lv.filter((l) => l.status !== 'submitted').reduce((t, l) => t + l.n, 0) };
      for (const k of Object.keys(counts)) (counts as any)[k] += (row as any)[k];
      const a = byApprover.get(e.approver) || { approver: e.approver, submitted: 0, leaveSubmitted: 0, employees: 0 };
      a.submitted += row.submitted; a.leaveSubmitted += row.leaveSubmitted; a.employees++;
      byApprover.set(e.approver, a);
      return row;
    });
    const [cal] = await this.tenant.query<any>(council, `SELECT status FROM property.pay_calendar WHERE pay_group_id IS NOT DISTINCT FROM $1 AND period_start=$2`, [p.group, p.from]);
    return { from: p.from, to: p.to, weekEndings: weeks, locked: cal?.status === 'locked', counts, employees: rows, byApprover: [...byApprover.values()].sort((x, y) => y.submitted + y.leaveSubmitted - x.submitted - x.leaveSubmitted) };
  }

  /* ---- WF-F2: exceptions to resolve before export ------------------------------------ */
  async exceptions(council: string, q: any) {
    const p = this.period(q);
    const otLimit = Number(q.overtimeHours || 10);
    const out: any[] = [];
    const lines = await this.payroll.interpretedHours(council, p.group, p.from, p.to);
    const ot = new Map<string, number>();
    for (const l of lines) if (l.bucket === 'OT15' || l.bucket === 'OT20') ot.set(`${l.employeeNumber}|${l.workDate}`, (ot.get(`${l.employeeNumber}|${l.workDate}`) || 0) + l.hours);
    for (const [k, h] of ot) if (h > otLimit) { const [num, we] = k.split('|'); out.push({ kind: 'high_overtime', employeeNumber: num, date: we, detail: `${r2(h)} hours of overtime in the week ending ${we}, over ${otLimit}` }); }
    const neg = await this.tenant.query<any>(council,
      `SELECT e.employee_number AS num, t.name, b.balance_hours AS bal FROM property.leave_balance b JOIN property.leave_type t ON t.id=b.leave_type_id JOIN property.employee e ON e.id=b.employee_id
        WHERE b.balance_hours < 0 AND e.status <> 'terminated' AND ($1::uuid IS NULL OR e.pay_group_id=$1::uuid)`, [p.group]);
    for (const n of neg) out.push({ kind: 'negative_balance', employeeNumber: n.num, detail: `${n.name} balance is ${r2(n.bal)} hours` });
    const pend = await this.tenant.query<any>(council,
      `SELECT e.employee_number AS num, t.week_ending::text AS we, t.status FROM property.timesheet t JOIN property.employee e ON e.id=t.employee_id
        WHERE t.week_ending BETWEEN $1 AND $2 AND t.status IN ('draft','submitted','verifying') AND ($3::uuid IS NULL OR e.pay_group_id=$3::uuid)`, [p.from, p.to, p.group]);
    for (const x of pend) out.push({ kind: x.status === 'draft' ? 'timesheet_not_submitted' : 'timesheet_not_approved', employeeNumber: x.num, date: x.we, detail: `Timesheet for the period ending ${x.we} is ${x.status === 'draft' ? 'not submitted' : x.status === 'verifying' ? 'waiting for payroll to verify it' : 'waiting for approval'}` });
    const lv = await this.tenant.query<any>(council,
      `SELECT e.employee_number AS num, lr.reference, lr.start_date::text AS sd FROM property.leave_request lr JOIN property.employee e ON e.id=lr.employee_id
        WHERE lr.status='submitted' AND lr.start_date <= $2 AND lr.end_date >= $1 AND ($3::uuid IS NULL OR e.pay_group_id=$3::uuid)`, [p.from, p.to, p.group]);
    for (const x of lv) out.push({ kind: 'leave_not_approved', employeeNumber: x.num, date: x.sd, detail: `Leave ${x.reference} is waiting for approval` });
    const bad = await this.tenant.query<any>(council,
      `SELECT e.employee_number AS num, te.work_date::text AS d, CASE WHEN te.start_min IS NULL OR te.end_min IS NULL THEN 'no start or finish time' WHEN te.end_min <= te.start_min THEN 'finishes before it starts'
              WHEN te.break_min >= te.end_min - te.start_min THEN 'break as long as the shift' WHEN (te.end_min - te.start_min - te.break_min) > 12*60 THEN 'more than 12 hours worked in a day' END AS problem
         FROM property.timesheet_entry te JOIN property.timesheet t ON t.id=te.timesheet_id JOIN property.employee e ON e.id=t.employee_id
        WHERE NOT te.is_absent AND t.week_ending BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR e.pay_group_id=$3::uuid)`, [p.from, p.to, p.group]);
    for (const x of bad.filter((b) => b.problem)) out.push({ kind: 'invalid_entry', employeeNumber: x.num, date: x.d, detail: `Entry on ${x.d}: ${x.problem}` });
    const ov = await this.tenant.query<any>(council,
      `SELECT DISTINCT e.employee_number AS num, a.work_date::text AS d FROM property.timesheet_entry a JOIN property.timesheet_entry b ON b.timesheet_id=a.timesheet_id AND b.work_date=a.work_date AND b.id<>a.id
          AND a.start_min < b.end_min AND b.start_min < a.end_min JOIN property.timesheet t ON t.id=a.timesheet_id JOIN property.employee e ON e.id=t.employee_id
        WHERE NOT a.is_absent AND NOT b.is_absent AND t.week_ending BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR e.pay_group_id=$3::uuid)`, [p.from, p.to, p.group]);
    for (const x of ov) out.push({ kind: 'overlapping_entries', employeeNumber: x.num, date: x.d, detail: `Two entries overlap on ${x.d}` });
    const hd = await this.tenant.query<any>(council,
      `SELECT e.employee_number AS num, h.from_date::text AS f FROM property.higher_duties h JOIN property.employee e ON e.id=h.employee_id
        WHERE h.status='submitted' AND h.from_date <= $2 AND h.to_date >= $1 AND ($3::uuid IS NULL OR e.pay_group_id=$3::uuid)`, [p.from, p.to, p.group]);
    for (const x of hd) out.push({ kind: 'higher_duties_not_approved', employeeNumber: x.num, date: x.f, detail: `Higher duties from ${x.f} are not approved, so they will not be paid` });
    /* WF-B9: the rest break after a call-out before the next start. */
    const rest = Number(q.restHours || 10);
    const segs = await this.tenant.query<any>(council,
      `SELECT e.employee_number AS num, te.kind, te.work_date::text AS d, te.start_min AS s, te.end_min AS f FROM property.timesheet_entry te JOIN property.timesheet t ON t.id=te.timesheet_id JOIN property.employee e ON e.id=t.employee_id
        WHERE NOT te.is_absent AND te.start_min IS NOT NULL AND te.kind IN ('work','callout') AND t.week_ending BETWEEN $1 AND ($2::date + 6) AND ($3::uuid IS NULL OR e.pay_group_id=$3::uuid)
        ORDER BY e.employee_number, te.work_date, te.start_min`, [p.from, p.to, p.group]);
    const at = (l: any, m: number) => new Date(l.d + 'T00:00:00Z').getTime() / 60000 + m;
    for (let i = 0; i < segs.length - 1; i++) {
      const a = segs[i], b = segs[i + 1];
      if (a.kind !== 'callout' || b.num !== a.num || b.kind !== 'work') continue;
      const gap = (at(b, b.s) - at(a, a.f)) / 60;
      if (gap >= 0 && gap < rest) out.push({ kind: 'rest_break_short', employeeNumber: a.num, date: b.d, detail: `Only ${Math.round(gap * 10) / 10} hours between a call-out ending on ${a.d} and the next start, short of ${rest}` });
    }
    const corr = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.timesheet_correction WHERE status='submitted'`);
    if (corr[0]?.n) out.push({ kind: 'correction_not_decided', detail: `${corr[0].n} timesheet correction(s) waiting for a decision` });
    const kinds: Record<string, number> = {};
    for (const x of out) kinds[x.kind] = (kinds[x.kind] || 0) + 1;
    return { from: p.from, to: p.to, total: out.length, byKind: kinds, items: out };
  }

  /* ---- WF-F3: totals by pay code and cost centre, against the period before ------------ */
  private async valued(council: string, group: string | null, from: string, to: string) {
    const lines = await this.payroll.interpretedHours(council, group, from, to);
    const map = await this.tenant.query<any>(council, `SELECT bucket, pay_code, effective_from::text AS f, effective_to::text AS t FROM property.external_pay_code`);
    const code = (b: string, d: string) => map.find((m) => m.bucket === b && m.f <= d && (!m.t || m.t >= d))?.pay_code || b;
    const rates = new Map((await this.tenant.query<any>(council,
      `SELECT e.employee_number AS num, COALESCE(e.external_base_rate, CASE WHEN e.pay_basis='salary' AND e.annual_salary > 0 THEN e.annual_salary/52/38 END, pr.hourly_rate, 0) AS rate
         FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id LEFT JOIN property.pay_rate pr ON pr.grade=p.grade AND pr.step=p.step`)).map((r) => [r.num, Number(r.rate)]));
    const mult: Record<string, number> = { ORD: 1, OT15: 1.5, OT20: 2, SAT: 1.25, SUN: 1.5, PH: 2.5 };
    const agg = new Map<string, any>();
    for (const l of lines) {
      const k = `${code(l.bucket, l.workDate)}|${l.costCentre || ''}`;
      const a = agg.get(k) || { payCode: code(l.bucket, l.workDate), bucket: l.bucket, costCentre: l.costCentre || null, hours: 0, value: 0 };
      a.hours = r2(a.hours + l.hours); a.value = r2(a.value + l.hours * (rates.get(l.employeeNumber) || 0) * (mult[l.bucket] ?? 1));
      agg.set(k, a);
    }
    return agg;
  }
  async totals(council: string, q: any) {
    const p = this.period(q);
    const len = span(p.from, p.to);
    const pf = addDays(p.from, -len), pt = addDays(p.from, -1);
    const now = await this.valued(council, p.group, p.from, p.to), before = await this.valued(council, p.group, pf, pt);
    const keys = [...new Set([...now.keys(), ...before.keys()])].sort();
    const rows = keys.map((k) => {
      const a = now.get(k), b = before.get(k);
      const x = a || b;
      return { payCode: x.payCode, bucket: x.bucket, costCentre: x.costCentre, hours: a?.hours || 0, value: a?.value || 0, previousHours: b?.hours || 0, previousValue: b?.value || 0,
        hoursChange: r2((a?.hours || 0) - (b?.hours || 0)), valueChange: r2((a?.value || 0) - (b?.value || 0)) };
    });
    const sum = (f: string) => r2(rows.reduce((t, r: any) => t + r[f], 0));
    return { from: p.from, to: p.to, previous: { from: pf, to: pt }, rows, totals: { hours: sum('hours'), value: sum('value'), previousHours: sum('previousHours'), previousValue: sum('previousValue') },
      note: 'Values are an estimate at each employee\'s base rate and the award multiplier, for comparison only.' };
  }

  /* ---- WF-F5: a parallel run against the payroll system's own results ----------------- */
  async parallel(council: string, user: string | null, dto: any) {
    const p = this.period(dto);
    const tol = Number(dto.toleranceHours ?? 0.1);
    if (!(tol >= 0)) throw new BadRequestException('The tolerance is a number of hours.');
    const text = String(dto.csv || '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
    if (text.length < 2) throw new BadRequestException('The payroll results need a header row (Employee number, Pay code, Hours) and at least one line.');
    const head = splitCsv(text[0]).map((h) => h.trim().toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, ''));
    const ie = head.indexOf('employee_number'), ic = head.indexOf('pay_code'), ih = head.indexOf('hours');
    if (ie < 0 || ic < 0 || ih < 0) throw new BadRequestException('The payroll results need the columns Employee number, Pay code and Hours.');
    const theirs = new Map<string, number>();
    for (const l of text.slice(1)) { const c = splitCsv(l); const k = `${c[ie].trim()}|${c[ic].trim()}`; theirs.set(k, r2((theirs.get(k) || 0) + Number(c[ih] || 0))); }
    const lines = await this.payroll.interpretedHours(council, p.group, p.from, p.to);
    const map = await this.tenant.query<any>(council, `SELECT bucket, pay_code, effective_from::text AS f, effective_to::text AS t FROM property.external_pay_code`);
    const code = (b: string, d: string) => map.find((m) => m.bucket === b && m.f <= d && (!m.t || m.t >= d))?.pay_code || b;
    const ours = new Map<string, number>();
    for (const l of lines) { const k = `${l.employeeNumber}|${code(l.bucket, l.workDate)}`; ours.set(k, r2((ours.get(k) || 0) + l.hours)); }
    const keys = [...new Set([...ours.keys(), ...theirs.keys()])].sort();
    const rows = keys.map((k) => {
      const [employeeNumber, payCode] = k.split('|'); const a = ours.get(k), b = theirs.get(k);
      const outcome = a == null ? 'only_in_payroll' : b == null ? 'only_in_lgerp' : Math.abs(a - b) <= tol ? 'match' : 'differs';
      return { employeeNumber, payCode, lgerpHours: a ?? null, payrollHours: b ?? null, difference: r2((a || 0) - (b || 0)), outcome };
    });
    const matched = rows.filter((r) => r.outcome === 'match').length;
    return this.tenant.withUser(council, user, async (c) => {
      const id = (await c.query(`INSERT INTO property.payroll_parallel_run (pay_group_id, period_start, period_end, tolerance_hours, lines_compared, lines_matched, lines_differ, result, run_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [p.group, p.from, p.to, tol, rows.length, matched, rows.length - matched, JSON.stringify(rows), user])).rows[0].id;
      return { id, from: p.from, to: p.to, toleranceHours: tol, compared: rows.length, matched, differ: rows.length - matched, rows };
    });
  }
  parallelRuns(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, COALESCE(g.name,'All staff') AS "payGroup", r.period_start::text AS "periodStart", r.period_end::text AS "periodEnd", r.tolerance_hours AS "toleranceHours",
              r.lines_compared AS "compared", r.lines_matched AS "matched", r.lines_differ AS "differ", u.display_name AS "runBy", r.run_at AS "runAt"
         FROM property.payroll_parallel_run r LEFT JOIN property.pay_group g ON g.id=r.pay_group_id LEFT JOIN platform.app_user u ON u.id=r.run_by ORDER BY r.run_at DESC LIMIT 50`);
  }
  async parallelRun(council: string, id: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT result FROM property.payroll_parallel_run WHERE id=$1`, [id]);
    if (!r) throw new NotFoundException('There is no such parallel run.');
    return r.result;
  }

  /* ---- WF-G3: the integration outcome report ---------------------------------------- */
  async outcome(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : '1900-01-01', to = D.test(q.to || '') ? q.to : '2999-12-31';
    const exports = await this.tenant.query<any>(council,
      `SELECT x.reference, COALESCE(g.name,'All staff') AS "payGroup", x.period_start::text AS "periodStart", x.period_end::text AS "periodEnd", x.kind, x.status, x.line_count AS lines, x.total_hours AS hours,
              (SELECT count(*)::int FROM property.external_pay_export_line l WHERE l.export_id=x.id AND l.status='accepted') AS accepted,
              (SELECT count(*)::int FROM property.external_pay_export_line l WHERE l.export_id=x.id AND l.status IN ('rejected','resent')) AS rejected,
              (SELECT count(*)::int FROM property.external_pay_export_line l WHERE l.export_id=x.id AND l.status='sent') AS awaiting, x.exported_at AS "exportedAt"
         FROM property.external_pay_export x LEFT JOIN property.pay_group g ON g.id=x.pay_group_id WHERE x.exported_at::date BETWEEN $1 AND $2 ORDER BY x.exported_at`, [from, to]);
    const reasons = await this.tenant.query<any>(council,
      `SELECT l.reject_reason AS reason, count(*)::int AS lines FROM property.external_pay_export_line l JOIN property.external_pay_export x ON x.id=l.export_id
        WHERE l.status IN ('rejected','resent') AND x.exported_at::date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 2 DESC`, [from, to]);
    const parallel = await this.tenant.query<any>(council, `SELECT period_start::text AS "periodStart", period_end::text AS "periodEnd", lines_compared AS compared, lines_matched AS matched, lines_differ AS differ FROM property.payroll_parallel_run WHERE run_at::date BETWEEN $1 AND $2 ORDER BY run_at`, [from, to]);
    const t = (f: string) => exports.reduce((s, x) => s + Number(x[f] || 0), 0);
    return { from, to, exports, totals: { exports: exports.length, lines: t('lines'), accepted: t('accepted'), rejected: t('rejected'), awaiting: t('awaiting') }, rejectionReasons: reasons, parallelRuns: parallel };
  }

  /* ---- WF-C8: correcting an approved timesheet --------------------------------------- */
  private validate(entries: any[]) {
    if (!Array.isArray(entries)) throw new BadRequestException('Give the corrected entries.');
    const clean: any[] = entries.map((e) => ({ workDate: e.workDate, startMin: e.isAbsent ? null : Number(e.startMin), endMin: e.isAbsent ? null : Number(e.endMin), breakMin: e.isAbsent ? 0 : Number(e.breakMin || 0), isAbsent: !!e.isAbsent, note: e.note ? String(e.note).slice(0, 500) : null }));
    for (const e of clean) {
      if (!D.test(e.workDate || '')) throw new BadRequestException('Every entry needs its date.');
      if (e.isAbsent) continue;
      if (!(e.startMin >= 0 && e.endMin <= 1440 && e.endMin > e.startMin)) throw new BadRequestException(`The entry on ${e.workDate} must finish after it starts.`);
      if (!(e.breakMin >= 0 && e.breakMin < e.endMin - e.startMin)) throw new BadRequestException(`The break on ${e.workDate} is longer than the shift.`);
    }
    for (let i = 0; i < clean.length; i++) for (let j = i + 1; j < clean.length; j++) {
      const a = clean[i], b = clean[j];
      if (!a.isAbsent && !b.isAbsent && a.workDate === b.workDate && a.startMin! < b.endMin! && b.startMin! < a.endMin!) throw new BadRequestException(`Two entries overlap on ${a.workDate}.`);
    }
    return clean;
  }
  async requestCorrection(council: string, user: string | null, dto: any) {
    const reason = String(dto.reason || '').trim();
    if (!reason) throw new BadRequestException('Say why the timesheet is being corrected.');
    const entries = this.validate(dto.entries);
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT id, status, week_ending::text AS we FROM property.timesheet WHERE id=$1`, [dto.timesheetId])).rows[0];
      if (!t) throw new NotFoundException('There is no such timesheet.');
      if (t.status !== 'approved') throw new BadRequestException('Only an approved timesheet is corrected this way. A draft is edited directly.');
      for (const e of entries) if (e.workDate > t.we || e.workDate < addDays(t.we, -6)) throw new BadRequestException(`${e.workDate} is not in the week ending ${t.we}.`);
      if ((await c.query(`SELECT 1 FROM property.timesheet_correction WHERE timesheet_id=$1 AND status='submitted'`, [t.id])).rowCount) throw new BadRequestException('A correction to this timesheet is already waiting for a decision.');
      const original = (await c.query(`SELECT work_date::text AS "workDate", start_min AS "startMin", end_min AS "endMin", break_min AS "breakMin", is_absent AS "isAbsent", note FROM property.timesheet_entry WHERE timesheet_id=$1 ORDER BY work_date, start_min`, [t.id])).rows;
      const id = (await c.query(`INSERT INTO property.timesheet_correction (timesheet_id, original, corrected, reason, requested_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [t.id, JSON.stringify(original), JSON.stringify(entries), reason, user])).rows[0].id;
      return { id, status: 'submitted' };
    });
  }
  corrections(council: string, status?: string) {
    return this.tenant.query(council,
      `SELECT tc.id, tc.timesheet_id AS "timesheetId", e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name, t.week_ending::text AS "weekEnding", tc.reason, tc.status,
              tc.original, tc.corrected, ru.display_name AS "requestedBy", tc.requested_at AS "requestedAt", du.display_name AS "decidedBy", tc.decided_at AS "decidedAt", tc.decision_note AS "decisionNote",
              tc.for_next_export AS "forNextExport", x.reference AS "exportedIn"
         FROM property.timesheet_correction tc JOIN property.timesheet t ON t.id=tc.timesheet_id JOIN property.employee e ON e.id=t.employee_id
         LEFT JOIN platform.app_user ru ON ru.id=tc.requested_by LEFT JOIN platform.app_user du ON du.id=tc.decided_by LEFT JOIN property.external_pay_export x ON x.id=tc.exported_in
        WHERE ($1::text IS NULL OR tc.status=$1) ORDER BY tc.requested_at DESC LIMIT 200`, [status || null]);
  }
  async decideCorrection(council: string, user: string | null, id: string, dto: any) {
    const approve = dto.approve === true;
    if (!approve && !String(dto.note || '').trim()) throw new BadRequestException('Declining a correction needs a reason.');
    return this.tenant.withUser(council, user, async (c) => {
      const tc = (await c.query(`SELECT tc.*, t.week_ending::text AS we, t.employee_id, e.pay_group_id FROM property.timesheet_correction tc JOIN property.timesheet t ON t.id=tc.timesheet_id JOIN property.employee e ON e.id=t.employee_id WHERE tc.id=$1 FOR UPDATE OF tc`, [id])).rows[0];
      if (!tc) throw new NotFoundException('There is no such correction.');
      if (tc.status !== 'submitted') throw new BadRequestException(`This correction is already ${tc.status}.`);
      if (approve && tc.requested_by && tc.requested_by === user) throw new ForbiddenException('Somebody other than the officer who asked for the correction has to approve it.');
      if (!approve) {
        await c.query(`UPDATE property.timesheet_correction SET status='declined', decided_by=$2, decided_at=now(), decision_note=$3 WHERE id=$1`, [id, user, dto.note]);
        return { id, status: 'declined' };
      }
      await c.query(`DELETE FROM property.timesheet_entry WHERE timesheet_id=$1`, [tc.timesheet_id]);
      for (const e of tc.corrected) await c.query(`INSERT INTO property.timesheet_entry (timesheet_id, work_date, start_min, end_min, break_min, note, is_absent) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [tc.timesheet_id, e.workDate, e.startMin, e.endMin, e.breakMin, e.note, e.isAbsent]);
      const locked = (await c.query(`SELECT 1 FROM property.pay_calendar WHERE status='locked' AND $1::date BETWEEN period_start AND period_end AND (pay_group_id IS NULL OR pay_group_id IS NOT DISTINCT FROM $2::uuid)`, [tc.we, tc.pay_group_id])).rowCount;
      await c.query(`UPDATE property.timesheet_correction SET status='approved', decided_by=$2, decided_at=now(), decision_note=$3, for_next_export=$4 WHERE id=$1`, [id, user, dto.note || null, !!locked]);
      return { id, status: 'approved', forNextExport: !!locked };
    });
  }
  /** The adjustment lines for approved corrections to locked periods not yet
   *  sent: the corrected week's buckets less the original's, per bucket. */
  async correctionLines(council: string, payGroupId: string | null) {
    const rows = await this.tenant.query<any>(council,
      `SELECT tc.id, tc.original, tc.corrected, t.week_ending::text AS we, t.employee_id AS "employeeId", e.employee_number AS num, e.cost_centre_code AS cc, e.ordinary_days AS od
         FROM property.timesheet_correction tc JOIN property.timesheet t ON t.id=tc.timesheet_id JOIN property.employee e ON e.id=t.employee_id
        WHERE tc.status='approved' AND tc.for_next_export AND tc.exported_in IS NULL AND ($1::uuid IS NULL OR e.pay_group_id=$1::uuid)`, [payGroupId]);
    const out: any[] = [];
    for (const r of rows) {
      const a = await this.payroll.interpretEntries(council, r.corrected, r.od, r.we), b = await this.payroll.interpretEntries(council, r.original, r.od, r.we);
      for (const k of Object.keys(a)) { const d = r2(a[k] - (b[k] || 0)); if (d) out.push({ correctionId: r.id, employeeId: r.employeeId, employeeNumber: r.num, costCentre: r.cc, workDate: r.we, bucket: k, hours: d }); }
      if (!out.some((o) => o.correctionId === r.id)) out.push({ correctionId: r.id, none: true });
    }
    return out;
  }

  /* ---- WF-G1: the workforce dashboard ------------------------------------------------- */
  /** By part of the organisation, for a span: overtime and allowances paid,
   *  leave taken, timesheets submitted on time (by the day after the week
   *  ends), and how long timesheet approvals took. */
  async dashboard(council: string, q: any) {
    if (!D.test(q.from || '') || !D.test(q.to || '') || q.to < q.from) throw new BadRequestException('Give the span, from and to.');
    const pay = await this.tenant.query<any>(council,
      `SELECT COALESCE(ou.name,'No unit') AS unit,
              COALESCE(sum(pl.amount) FILTER (WHERE pl.description ILIKE '%overtime%' OR pl.description='Call-out'),0) AS "overtimeValue",
              COALESCE(sum(pl.hours) FILTER (WHERE pl.description ILIKE '%overtime%'),0) AS "overtimeHours",
              COALESCE(sum(pl.amount) FILTER (WHERE pl.description ILIKE '%allowance%'),0) AS allowances
         FROM property.payslip_line pl JOIN property.payslip ps ON ps.id=pl.payslip_id JOIN property.pay_run pr ON pr.id=ps.pay_run_id JOIN property.employee e ON e.id=ps.employee_id
         LEFT JOIN property.position p ON p.id=e.position_id LEFT JOIN property.org_unit ou ON ou.id=p.org_unit_id
        WHERE pr.status IN ('approved','paid') AND pr.period_end BETWEEN $1 AND $2 AND pl.category='earning' GROUP BY 1`, [q.from, q.to]);
    const leave = await this.tenant.query<any>(council,
      `SELECT COALESCE(ou.name,'No unit') AS unit, COALESCE(sum(lr.hours),0) AS "leaveHours" FROM property.leave_request lr JOIN property.employee e ON e.id=lr.employee_id
         LEFT JOIN property.position p ON p.id=e.position_id LEFT JOIN property.org_unit ou ON ou.id=p.org_unit_id
        WHERE lr.status IN ('approved','taken') AND lr.start_date BETWEEN $1 AND $2 GROUP BY 1`, [q.from, q.to]);
    const ts = await this.tenant.query<any>(council,
      `SELECT COALESCE(ou.name,'No unit') AS unit, count(*)::int AS timesheets,
              count(*) FILTER (WHERE t.submitted_at IS NOT NULL AND t.submitted_at::date <= t.week_ending + 1)::int AS "onTime",
              avg(EXTRACT(EPOCH FROM (ar.decided_at - ar.created_at))/3600) FILTER (WHERE ar.decided_at IS NOT NULL) AS "approvalHours"
         FROM property.timesheet t JOIN property.employee e ON e.id=t.employee_id LEFT JOIN property.position p ON p.id=e.position_id LEFT JOIN property.org_unit ou ON ou.id=p.org_unit_id
         LEFT JOIN property.approval_request ar ON ar.id=t.approval_id
        WHERE t.week_ending BETWEEN $1 AND $2 GROUP BY 1`, [q.from, q.to]);
    const units = [...new Set([...pay, ...leave, ...ts].map((r) => r.unit))].sort();
    const rows = units.map((u) => {
      const a = pay.find((r) => r.unit === u) || {}, l = leave.find((r) => r.unit === u) || {}, t = ts.find((r) => r.unit === u) || {};
      return { unit: u, overtimeHours: r2(a.overtimeHours), overtimeValue: r2(a.overtimeValue), allowances: r2(a.allowances), leaveHours: r2(l.leaveHours), timesheets: t.timesheets || 0,
        submittedOnTimePct: t.timesheets ? Math.round((t.onTime / t.timesheets) * 100) : null, approvalHours: t.approvalHours == null ? null : r2(t.approvalHours) };
    });
    const sum = (k: string) => r2(rows.reduce((x, r: any) => x + (Number(r[k]) || 0), 0));
    return { from: q.from, to: q.to, rows, totals: { overtimeHours: sum('overtimeHours'), overtimeValue: sum('overtimeValue'), allowances: sum('allowances'), leaveHours: sum('leaveHours'), timesheets: sum('timesheets') } };
  }
}
