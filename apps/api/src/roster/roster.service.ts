import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

import { round2 as r2 } from '../common/money';
/**
 * RosterService — rostering / scheduling. A roster is a week of shifts placed on
 * employees; shifts are drafted then published so staff only see a finalised
 * roster. Weekend / public-holiday shifts are flagged (award premium) and each
 * day rolls up to a coverage summary (headcount + paid hours).
 */
@Injectable()
export class RosterService {
  constructor(private readonly tenant: TenantService) {}

  private mondayOf(dateStr: string): string {
    const d = new Date(String(dateStr) + 'T00:00:00Z');
    const dow = d.getUTCDay();               // 0=Sun..6=Sat
    const diff = dow === 0 ? -6 : 1 - dow;   // back to Monday
    d.setUTCDate(d.getUTCDate() + diff);
    return d.toISOString().slice(0, 10);
  }
  private addDays(iso: string, n: number): string {
    const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
  }
  private shiftHours(s: any): number { return r2(Math.max(0, (s.endMin - s.startMin - (s.breakMin || 0)) / 60)); }

  /** The roster for a week (Mon–Sun), grouped by employee, plus open shifts. */
  async week(council: string, opts: { weekStart?: string; unitId?: string } = {}) {
    const weekStart = this.mondayOf(opts.weekStart || new Date().toISOString().slice(0, 10));
    const weekEnd = this.addDays(weekStart, 6);
    const days = Array.from({ length: 7 }, (_, i) => this.addDays(weekStart, i));

    const params: any[] = [weekStart, weekEnd];
    let unitFilter = '';
    if (opts.unitId) { params.push(opts.unitId); unitFilter = ` AND s.org_unit_id = $${params.length}`; }
    const shifts = await this.tenant.query<any>(council,
      `SELECT s.id, s.employee_id AS "employeeId", s.org_unit_id AS "orgUnitId",
              s.work_date::text AS "workDate", s.start_min AS "startMin", s.end_min AS "endMin", s.break_min AS "breakMin",
              s.role, s.location, s.note, s.status,
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName",
              ou.name AS "unitName"
         FROM property.roster_shift s
         LEFT JOIN property.employee e ON e.id = s.employee_id
         LEFT JOIN property.org_unit ou ON ou.id = s.org_unit_id
        WHERE s.work_date BETWEEN $1 AND $2${unitFilter}
        ORDER BY s.start_min`, params);
    for (const s of shifts) s.hours = this.shiftHours(s);

    // employees who either have a shift this week or sit in the chosen unit
    const empParams: any[] = [];
    let empWhere = `e.status <> 'terminated'`;
    if (opts.unitId) { empParams.push(opts.unitId); empWhere += ` AND p.org_unit_id = $${empParams.length}`; }
    const employees = await this.tenant.query<any>(council,
      `SELECT e.id, e.employee_number AS "employeeNumber",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "name",
              p.title AS "positionTitle", ou.name AS "unitName"
         FROM property.employee e
         LEFT JOIN property.position p ON p.id = e.position_id
         LEFT JOIN property.org_unit ou ON ou.id = p.org_unit_id
        WHERE ${empWhere}
        ORDER BY e.last_name, e.first_name`, empParams);

    const byEmp = new Map<string, any[]>();
    for (const s of shifts) { if (!s.employeeId) continue; if (!byEmp.has(s.employeeId)) byEmp.set(s.employeeId, []); byEmp.get(s.employeeId)!.push(s); }
    // include employees with shifts even if outside the unit list
    const known = new Set(employees.map((e) => e.id));
    for (const s of shifts) {
      if (s.employeeId && !known.has(s.employeeId)) {
        known.add(s.employeeId);
        employees.push({ id: s.employeeId, name: s.employeeName, positionTitle: '', unitName: s.unitName, employeeNumber: '' });
      }
    }
    const rows = employees.map((e) => ({
      ...e,
      shifts: (byEmp.get(e.id) || []),
      totalHours: r2((byEmp.get(e.id) || []).reduce((t, s) => t + s.hours, 0)),
    })).filter((e) => e.shifts.length > 0 || !opts.unitId ? true : true);

    const openShifts = shifts.filter((s) => !s.employeeId);
    const coverage = days.map((d) => {
      const dayShifts = shifts.filter((s) => s.workDate === d && s.employeeId);
      return { date: d, headcount: dayShifts.length, hours: r2(dayShifts.reduce((t, s) => t + s.hours, 0)), open: shifts.filter((s) => s.workDate === d && !s.employeeId).length };
    });
    const totals = {
      shifts: shifts.filter((s) => s.employeeId).length,
      hours: r2(shifts.filter((s) => s.employeeId).reduce((t, s) => t + s.hours, 0)),
      open: openShifts.length,
      published: shifts.every((s) => s.status === 'published') && shifts.length > 0,
      draftCount: shifts.filter((s) => s.status === 'draft').length,
    };
    return { weekStart, weekEnd, days, employees: rows, openShifts, coverage, totals };
  }

  async saveShift(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.workDate) throw new BadRequestException('A shift date is required.');
      const startMin = Number(dto.startMin), endMin = Number(dto.endMin);
      if (!(endMin > startMin)) throw new BadRequestException('The finish time must be after the start time.');
      const orgUnit = dto.orgUnitId || (dto.employeeId
        ? (await c.query(`SELECT p.org_unit_id FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id WHERE e.id=$1`, [dto.employeeId])).rows[0]?.org_unit_id
        : null);
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.roster_shift SET employee_id=$2, org_unit_id=$3, work_date=$4, start_min=$5, end_min=$6, break_min=$7, role=$8, location=$9, note=$10
            WHERE id=$1 RETURNING id`,
          [dto.id, dto.employeeId || null, orgUnit || null, dto.workDate, startMin, endMin, Number(dto.breakMin || 0), dto.role || null, dto.location || null, dto.note || null]);
        if (!r.rowCount) throw new NotFoundException('Shift not found');
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.roster_shift (employee_id, org_unit_id, work_date, start_min, end_min, break_min, role, location, note, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft',$10) RETURNING id`,
        [dto.employeeId || null, orgUnit || null, dto.workDate, startMin, endMin, Number(dto.breakMin || 0), dto.role || null, dto.location || null, dto.note || null, user]);
      return { id: r.rows[0].id };
    });
  }

  async deleteShift(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.roster_shift WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Shift not found');
      return { ok: true };
    });
  }

  /** Publish every draft shift in a week (optionally a single unit). */
  async publishWeek(council: string, user: string | null, weekStart: string, unitId?: string) {
    const start = this.mondayOf(weekStart || new Date().toISOString().slice(0, 10));
    const end = this.addDays(start, 6);
    return this.tenant.withUser(council, user, async (c) => {
      const params: any[] = [start, end];
      let uf = '';
      if (unitId) { params.push(unitId); uf = ` AND org_unit_id=$${params.length}`; }
      const r = await c.query(`UPDATE property.roster_shift SET status='published' WHERE work_date BETWEEN $1 AND $2 AND status='draft'${uf}`, params);
      return { ok: true, published: r.rowCount };
    });
  }

  /** The acting user's own published upcoming shifts (self-service). */
  async myShifts(council: string, user: string | null, opts: { from?: string; to?: string } = {}) {
    const me = await this.actingEmployeeId(council, user);
    if (!me) return { employeeId: null, shifts: [] };
    const from = opts.from || new Date().toISOString().slice(0, 10);
    const to = opts.to || this.addDays(from, 27);
    const shifts = await this.tenant.query<any>(council,
      `SELECT s.id, s.work_date::text AS "workDate", s.start_min AS "startMin", s.end_min AS "endMin", s.break_min AS "breakMin",
              s.role, s.location, s.note, ou.name AS "unitName"
         FROM property.roster_shift s LEFT JOIN property.org_unit ou ON ou.id=s.org_unit_id
        WHERE s.employee_id=$1 AND s.status='published' AND s.work_date BETWEEN $2 AND $3
        ORDER BY s.work_date, s.start_min`, [me, from, to]);
    for (const s of shifts) s.hours = this.shiftHours(s);
    return { employeeId: me, shifts };
  }

  /** The acting user's own linked employee id, or null. Never falls back to an
   *  arbitrary employee — self-service roster access is strictly self-scoped. */
  private async actingEmployeeId(council: string, user: string | null): Promise<string | null> {
    if (!user) return null;
    const mine = (await this.tenant.query<any>(council,
      `SELECT id FROM property.employee WHERE app_user_id=$1 AND status <> 'terminated' ORDER BY employee_number LIMIT 1`, [user]))[0];
    return mine?.id || null;
  }
}
