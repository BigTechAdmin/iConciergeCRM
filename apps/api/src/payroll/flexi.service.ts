import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * FLEXI-TIME (M12 WF-B6; migration 0392)
 *
 * Hours inside the scheme's bandwidth count; hours outside it do not. Each
 * weekday that is not a public holiday expects the standard day, less any
 * leave other than a flexi day (a flexi day is taken from the balance, so it
 * is expected and not worked). The balance is the opening carried from the
 * last settlement plus worked less expected. At settlement, credit above the
 * carry-over limit is forfeited and debit beyond the limit is reported.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (d: string, n: number) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

@Injectable()
export class FlexiService {
  constructor(private readonly tenant: TenantService) {}

  schemes(council: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.name, s.bandwidth_start AS "bandwidthStart", s.bandwidth_end AS "bandwidthEnd", s.core_start AS "coreStart", s.core_end AS "coreEnd",
              s.standard_daily_hours AS "standardDailyHours", s.settlement_weeks AS "settlementWeeks", s.anchor_date::text AS "anchorDate",
              s.carry_over_max AS "carryOverMax", s.debit_max AS "debitMax", s.flexi_days_per_period AS "flexiDaysPerPeriod", s.is_active AS "isActive",
              (SELECT count(*)::int FROM property.employee e WHERE e.flexi_scheme_id=s.id AND e.status <> 'terminated') AS employees
         FROM property.flexi_scheme s ORDER BY s.name`);
  }
  async saveScheme(council: string, user: string | null, dto: any) {
    const n = (k: string, d: number) => dto[k] == null || dto[k] === '' ? d : Number(dto[k]);
    const v = { bs: n('bandwidthStart', 420), be: n('bandwidthEnd', 1140), cs: n('coreStart', 600), ce: n('coreEnd', 900), std: n('standardDailyHours', 7.6), wk: n('settlementWeeks', 4), carry: n('carryOverMax', 10), debit: n('debitMax', 10), days: n('flexiDaysPerPeriod', 1) };
    if (!String(dto.name || '').trim()) throw new BadRequestException('Name the flexi scheme.');
    if (!(v.be > v.bs && v.ce > v.cs && v.cs >= v.bs && v.ce <= v.be)) throw new BadRequestException('Core hours must sit inside the bandwidth.');
    if (!(v.wk >= 1 && v.wk <= 13)) throw new BadRequestException('A settlement period is 1 to 13 weeks.');
    if (dto.anchorDate && (!D.test(dto.anchorDate) || new Date(dto.anchorDate + 'T00:00:00Z').getUTCDay() !== 1)) throw new BadRequestException('A settlement period starts on a Monday.');
    return this.tenant.withUser(council, user, async (c) => ({
      id: (await c.query(`INSERT INTO property.flexi_scheme (name, bandwidth_start, bandwidth_end, core_start, core_end, standard_daily_hours, settlement_weeks, anchor_date, carry_over_max, debit_max, flexi_days_per_period)
                          VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::date, DATE '2026-07-06'),$9,$10,$11)
                          ON CONFLICT (name) DO UPDATE SET bandwidth_start=EXCLUDED.bandwidth_start, bandwidth_end=EXCLUDED.bandwidth_end, core_start=EXCLUDED.core_start, core_end=EXCLUDED.core_end,
                            standard_daily_hours=EXCLUDED.standard_daily_hours, settlement_weeks=EXCLUDED.settlement_weeks, anchor_date=EXCLUDED.anchor_date, carry_over_max=EXCLUDED.carry_over_max,
                            debit_max=EXCLUDED.debit_max, flexi_days_per_period=EXCLUDED.flexi_days_per_period RETURNING id`,
        [String(dto.name).trim(), v.bs, v.be, v.cs, v.ce, v.std, v.wk, dto.anchorDate || null, v.carry, v.debit, v.days])).rows[0].id }));
  }
  async assign(council: string, user: string | null, employeeId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.employee SET flexi_scheme_id=$2 WHERE id=$1 RETURNING id`, [employeeId, dto.schemeId || null]);
      if (!r.rowCount) throw new NotFoundException('There is no such employee.');
      return { id: employeeId, schemeId: dto.schemeId || null };
    });
  }

  private async scheme(council: string, employeeId: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT s.*, s.anchor_date::text AS anchor FROM property.flexi_scheme s JOIN property.employee e ON e.flexi_scheme_id=s.id WHERE e.id=$1`, [employeeId]);
    if (!s) throw new BadRequestException('The employee is not on a flexi scheme.');
    return s;
  }
  /** The settlement period that contains a date. */
  periodFor(s: any, date: string) {
    const len = Number(s.settlement_weeks) * 7;
    const k = Math.floor((new Date(date + 'T00:00:00Z').getTime() - new Date(s.anchor + 'T00:00:00Z').getTime()) / 86400000 / len);
    const start = addDays(s.anchor, k * len);
    return { start, end: addDays(start, len - 1) };
  }

  /** The employee's flexi position at a date: the period so far, worked and
   *  expected, the balance, days that missed core hours, and hours outside the
   *  bandwidth that did not count. */
  async balance(council: string, employeeId: string, asAt?: string) {
    const s = await this.scheme(council, employeeId);
    const at = D.test(asAt || '') ? asAt! : new Date().toISOString().slice(0, 10);
    const p = this.periodFor(s, at);
    const to = at < p.end ? at : p.end;
    const [last] = await this.tenant.query<any>(council, `SELECT carried FROM property.flexi_settlement WHERE employee_id=$1 AND period_end < $2 ORDER BY period_end DESC LIMIT 1`, [employeeId, p.start]);
    const opening = Number(last?.carried || 0);
    const entries = await this.tenant.query<any>(council,
      `SELECT te.work_date::text AS d, te.start_min AS s, te.end_min AS e, te.break_min AS b FROM property.timesheet_entry te JOIN property.timesheet t ON t.id=te.timesheet_id
        WHERE t.employee_id=$1 AND t.status <> 'rejected' AND te.work_date BETWEEN $2 AND $3 AND NOT te.is_absent AND COALESCE(te.kind,'work')='work' AND te.start_min IS NOT NULL`, [employeeId, p.start, to]);
    const hols = new Set((await this.tenant.query<any>(council, `SELECT holiday_date::text AS d FROM property.public_holiday WHERE is_observed AND holiday_kind IN ('public','regional') AND jurisdiction = property.council_state_code() AND holiday_date BETWEEN $1 AND $2`, [p.start, to])).map((h) => h.d));
    const leave = await this.tenant.query<any>(council,
      `SELECT lr.start_date::text AS sd, lr.end_date::text AS ed, lr.hours, t.code FROM property.leave_request lr JOIN property.leave_type t ON t.id=lr.leave_type_id
        WHERE lr.employee_id=$1 AND lr.status IN ('approved','taken') AND lr.start_date <= $3 AND lr.end_date >= $2`, [employeeId, p.start, to]);
    let worked = 0, outside = 0;
    const byDay = new Map<string, any[]>();
    for (const e of entries) {
      const s0 = Math.max(e.s, s.bandwidth_start), e0 = Math.min(e.e, s.bandwidth_end);
      const inside = Math.max(0, e0 - s0), all = Math.max(0, e.e - e.s);
      worked += Math.max(0, inside - (e.b || 0)) / 60; outside += (all - inside) / 60;
      if (!byDay.has(e.d)) byDay.set(e.d, []); byDay.get(e.d)!.push(e);
    }
    let expected = 0, leaveHours = 0, flexiDays = 0;
    const coreMissed: string[] = [];
    for (let d = p.start; d <= to; d = addDays(d, 1)) {
      const dow = new Date(d + 'T00:00:00Z').getUTCDay();
      if (dow === 0 || dow === 6 || hols.has(d)) continue;
      expected += Number(s.standard_daily_hours);
      const lv = leave.filter((l) => l.sd <= d && l.ed >= d);
      for (const l of lv) {
        let days = 0; for (let x = l.sd; x <= l.ed; x = addDays(x, 1)) { const w = new Date(x + 'T00:00:00Z').getUTCDay(); if (w !== 0 && w !== 6) days++; }
        const h = Number(l.hours) / Math.max(1, days);
        if (l.code === 'FLEXI') flexiDays++; else leaveHours += h;
      }
      const day = byDay.get(d) || [];
      if (day.length && !lv.length && !day.some((e) => e.s <= s.core_start && e.e >= s.core_end)) coreMissed.push(d);
    }
    expected = r2(expected - leaveHours);
    worked = r2(worked);
    const bal = r2(opening + worked - expected);
    return { schemeId: s.id, scheme: s.name, period: p, asAt: to, opening: r2(opening), worked, expected, balance: bal, outsideBandwidthHours: r2(outside),
      coreHours: `${hm(s.core_start)} to ${hm(s.core_end)}`, bandwidth: `${hm(s.bandwidth_start)} to ${hm(s.bandwidth_end)}`, coreMissed, flexiDaysTaken: flexiDays, flexiDaysAllowed: Number(s.flexi_days_per_period),
      carryOverMax: Number(s.carry_over_max), debitMax: Number(s.debit_max) };
  }

  /** Settles a period for everyone on the scheme. Credit over the carry-over
   *  limit is forfeited; debit beyond the limit is carried at the limit and
   *  the rest reported for the manager. A period is settled once. */
  async settle(council: string, user: string | null, dto: any) {
    if (!dto.schemeId || !D.test(dto.periodEnd || '')) throw new BadRequestException('Choose the scheme and the last day of the period.');
    const emps = await this.tenant.query<any>(council, `SELECT id, employee_number AS num, first_name || ' ' || last_name AS name FROM property.employee WHERE flexi_scheme_id=$1 AND status <> 'terminated'`, [dto.schemeId]);
    const out: any[] = [];
    for (const e of emps) {
      const b = await this.balance(council, e.id, dto.periodEnd);
      if (b.period.end !== dto.periodEnd) throw new BadRequestException(`${dto.periodEnd} is not the end of a settlement period; the period ends ${b.period.end}.`);
      const carried = Math.min(b.carryOverMax, Math.max(-b.debitMax, b.balance));
      const row = { employeeId: e.id, employeeNumber: e.num, name: e.name, opening: b.opening, worked: b.worked, expected: b.expected, closing: b.balance, carried: r2(carried),
        forfeited: r2(Math.max(0, b.balance - b.carryOverMax)), overDebit: r2(Math.max(0, -b.debitMax - b.balance)) };
      await this.tenant.withUser(council, user, async (c) => {
        if ((await c.query(`SELECT 1 FROM property.flexi_settlement WHERE employee_id=$1 AND period_start=$2`, [e.id, b.period.start])).rowCount) throw new BadRequestException(`That period is already settled for ${e.name}.`);
        await c.query(`INSERT INTO property.flexi_settlement (employee_id, scheme_id, period_start, period_end, opening, worked, expected, closing, carried, forfeited, over_debit, settled_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [e.id, dto.schemeId, b.period.start, b.period.end, row.opening, row.worked, row.expected, row.closing, row.carried, row.forfeited, row.overDebit, user]);
      });
      out.push(row);
    }
    return { periodEnd: dto.periodEnd, settled: out };
  }
  settlements(council: string, employeeId: string) {
    return this.tenant.query(council,
      `SELECT period_start::text AS "periodStart", period_end::text AS "periodEnd", opening, worked, expected, closing, carried, forfeited, over_debit AS "overDebit", settled_at AS "settledAt"
         FROM property.flexi_settlement WHERE employee_id=$1 ORDER BY period_start DESC`, [employeeId]);
  }
  /** A flexi day may only be taken within the scheme's allowance for the period. */
  async checkFlexiDay(council: string, employeeId: string, startDate: string) {
    const s = await this.scheme(council, employeeId).catch(() => null);
    if (!s) throw new BadRequestException('A flexi day is for staff on a flexi scheme.');
    const p = this.periodFor(s, startDate);
    const [n] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.leave_request lr JOIN property.leave_type t ON t.id=lr.leave_type_id
       WHERE lr.employee_id=$1 AND t.code='FLEXI' AND lr.status IN ('submitted','approved','taken') AND lr.start_date BETWEEN $2 AND $3`, [employeeId, p.start, p.end]);
    if (n.n >= Number(s.flexi_days_per_period)) throw new BadRequestException(`Only ${s.flexi_days_per_period} flexi day${Number(s.flexi_days_per_period) === 1 ? '' : 's'} may be taken in the period ${p.start} to ${p.end}.`);
  }
}
