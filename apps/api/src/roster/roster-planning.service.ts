import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * RECURRING SHIFT PATTERNS, BREAK RULES AND AVAILABILITY (WP09.01; 0426)
 *
 * Patterns lay a cycle of shifts down onto the roster as drafts, never twice.
 * The checks read every shift in a week against the council's rules (break,
 * longest shift, rest between shifts), the person's availability, their
 * approved leave and their other shifts. Nothing here publishes: the roster
 * shows what the checks find, and the officer decides.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
const addDays = (iso: string, n: number) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mondayOf = (iso: string) => { const d = new Date(iso + 'T00:00:00Z'); const dow = d.getUTCDay(); d.setUTCDate(d.getUTCDate() + (dow === 0 ? -6 : 1 - dow)); return d.toISOString().slice(0, 10); };
const isoDow = (iso: string) => { const g = new Date(iso + 'T00:00:00Z').getUTCDay(); return g === 0 ? 7 : g; };

@Injectable()
export class RosterPlanningService {
  constructor(private readonly tenant: TenantService) {}

  /* ---- patterns ---------------------------------------------------------- */
  async patterns(council: string) {
    const pats = await this.tenant.query<any>(council,
      `SELECT p.id, p.name, p.org_unit_id AS "orgUnitId", ou.name AS "unitName", p.cycle_weeks AS "cycleWeeks", p.is_active AS "isActive"
         FROM property.roster_pattern p LEFT JOIN property.org_unit ou ON ou.id=p.org_unit_id ORDER BY p.is_active DESC, p.name`);
    const shifts = await this.tenant.query<any>(council,
      `SELECT s.id, s.pattern_id AS "patternId", s.week_no AS "weekNo", s.dow, s.start_min AS "startMin", s.end_min AS "endMin", s.break_min AS "breakMin",
              s.employee_id AS "employeeId", NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName", s.role, s.location
         FROM property.roster_pattern_shift s LEFT JOIN property.employee e ON e.id=s.employee_id ORDER BY s.week_no, s.dow, s.start_min`);
    return pats.map((p) => ({ ...p, shifts: shifts.filter((s) => s.patternId === p.id) }));
  }

  async savePattern(council: string, user: string | null, dto: any) {
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('Give the pattern a name, for example "Pool, two week rotation".');
    const cycle = dto.cycleWeeks == null || dto.cycleWeeks === '' ? 1 : Number(dto.cycleWeeks);
    if (!Number.isInteger(cycle) || cycle < 1 || cycle > 8) throw new BadRequestException('A pattern repeats every one to eight weeks.');
    const shifts: any[] = Array.isArray(dto.shifts) ? dto.shifts : [];
    if (!shifts.length) throw new BadRequestException('A pattern needs at least one shift.');
    for (const s of shifts) {
      const w = Number(s.weekNo || 1), d = Number(s.dow), st = Number(s.startMin), en = Number(s.endMin);
      if (!(w >= 1 && w <= cycle)) throw new BadRequestException(`A shift is in week ${w} of a ${cycle} week pattern.`);
      if (!(d >= 1 && d <= 7)) throw new BadRequestException('Days are Monday (1) to Sunday (7).');
      if (!(st >= 0 && en <= 1440 && en > st)) throw new BadRequestException('Each shift needs a start before its finish.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      let id = dto.id;
      if (id) {
        const r = await c.query(`UPDATE property.roster_pattern SET name=$2, org_unit_id=$3, cycle_weeks=$4, is_active=$5, updated_at=now() WHERE id=$1 RETURNING id`, [id, name, dto.orgUnitId || null, cycle, dto.isActive !== false]);
        if (!r.rowCount) throw new NotFoundException('That pattern is not there.');
        await c.query(`DELETE FROM property.roster_pattern_shift WHERE pattern_id=$1`, [id]);
      } else {
        id = (await c.query(`INSERT INTO property.roster_pattern (name, org_unit_id, cycle_weeks, is_active, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [name, dto.orgUnitId || null, cycle, dto.isActive !== false, user])).rows[0].id;
      }
      for (const s of shifts) {
        await c.query(`INSERT INTO property.roster_pattern_shift (pattern_id, week_no, dow, start_min, end_min, break_min, employee_id, role, location) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id, Number(s.weekNo || 1), Number(s.dow), Number(s.startMin), Number(s.endMin), Number(s.breakMin || 0), s.employeeId || null, s.role || null, s.location || null]);
      }
      return { id };
    });
  }

  /** Lay the pattern down as draft shifts for `weeks` weeks from the week of
   *  `fromDate`, the first of them being week `startWeekNo` of the cycle. A
   *  shift already on the roster for the same person, day and start is not
   *  laid down again. */
  async applyPattern(council: string, user: string | null, patternId: string, dto: any) {
    if (!D.test(dto?.fromDate || '')) throw new BadRequestException('Give the week to start from.');
    const weeks = Number(dto.weeks || 1);
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 26) throw new BadRequestException('Lay a pattern down for one to twenty six weeks at a time.');
    const [p] = await this.tenant.query<any>(council, `SELECT * FROM property.roster_pattern WHERE id=$1`, [patternId]);
    if (!p) throw new NotFoundException('That pattern is not there.');
    if (!p.is_active) throw new BadRequestException('That pattern is switched off.');
    const startWeek = Number(dto.startWeekNo || 1);
    if (!(startWeek >= 1 && startWeek <= Number(p.cycle_weeks))) throw new BadRequestException(`Start at week 1 to ${p.cycle_weeks} of the pattern.`);
    const shifts = await this.tenant.query<any>(council, `SELECT * FROM property.roster_pattern_shift WHERE pattern_id=$1`, [patternId]);
    const monday = mondayOf(dto.fromDate);
    return this.tenant.withUser(council, user, async (c) => {
      let added = 0, skipped = 0;
      for (let w = 0; w < weeks; w++) {
        const cycleWeek = ((startWeek - 1 + w) % Number(p.cycle_weeks)) + 1;
        for (const s of shifts.filter((x: any) => Number(x.week_no) === cycleWeek)) {
          const date = addDays(monday, w * 7 + Number(s.dow) - 1);
          const dup = (await c.query(`SELECT 1 FROM property.roster_shift WHERE work_date=$1 AND start_min=$2 AND employee_id IS NOT DISTINCT FROM $3 AND COALESCE(role,'') = COALESCE($4,'')`, [date, s.start_min, s.employee_id, s.role])).rowCount;
          if (dup) { skipped++; continue; }
          const unit = p.org_unit_id || (s.employee_id ? (await c.query(`SELECT p.org_unit_id FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id WHERE e.id=$1`, [s.employee_id])).rows[0]?.org_unit_id : null);
          await c.query(`INSERT INTO property.roster_shift (employee_id, org_unit_id, work_date, start_min, end_min, break_min, role, location, note, status, created_by, pattern_id)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft',$10,$11)`,
            [s.employee_id, unit || null, date, s.start_min, s.end_min, s.break_min, s.role, s.location, `From the pattern ${p.name}`, user, p.id]);
          added++;
        }
      }
      return { added, skipped, from: monday, weeks };
    });
  }

  /* ---- availability -------------------------------------------------------- */
  async availability(council: string, q: any = {}) {
    return (await this.tenant.query<any>(council,
      `SELECT a.id, a.employee_id AS "employeeId", NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName", a.kind, a.dow,
              a.from_date::text AS "fromDate", a.to_date::text AS "toDate", a.start_min AS "startMin", a.end_min AS "endMin", a.note
         FROM property.roster_availability a JOIN property.employee e ON e.id=a.employee_id
        WHERE ($1::uuid IS NULL OR a.employee_id=$1::uuid) ORDER BY e.last_name, a.dow NULLS LAST, a.from_date`, [q.employeeId || null]));
  }
  async saveAvailability(council: string, user: string | null, dto: any) {
    if (!dto?.employeeId) throw new BadRequestException('Choose the person.');
    const kind = dto.kind === 'preferred' ? 'preferred' : 'unavailable';
    const dow = dto.dow == null || dto.dow === '' ? null : Number(dto.dow);
    if (dow != null && !(dow >= 1 && dow <= 7)) throw new BadRequestException('Days are Monday (1) to Sunday (7).');
    if (dow == null && !D.test(dto.fromDate || '')) throw new BadRequestException('Say when: a regular day of the week, or a date (and an end date for a run of days).');
    if (dto.toDate && !D.test(dto.toDate)) throw new BadRequestException('The end is a date.');
    const st = dto.startMin == null || dto.startMin === '' ? null : Number(dto.startMin), en = dto.endMin == null || dto.endMin === '' ? null : Number(dto.endMin);
    if ((st == null) !== (en == null) || (st != null && !(en! > st))) throw new BadRequestException('Give both a start and a finish, or neither for the whole day.');
    return this.tenant.withUser(council, user, async (c) => ({
      id: (await c.query(`INSERT INTO property.roster_availability (employee_id, kind, dow, from_date, to_date, start_min, end_min, note, created_by) VALUES ($1,$2,$3,$4::date,$5::date,$6,$7,$8,$9) RETURNING id`,
        [dto.employeeId, kind, dow, dto.fromDate || null, dto.toDate || null, st, en, dto.note || null, user])).rows[0].id,
    }));
  }
  async removeAvailability(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.roster_availability WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('That availability is not there.');
      return { ok: true };
    });
  }

  /* ---- rules ------------------------------------------------------------------- */
  rules(council: string) {
    return this.tenant.query<any>(council, `SELECT code, label, value, is_active AS "isActive" FROM property.roster_rule ORDER BY code`)
      .then((rows) => rows.map((r: any) => ({ ...r, value: Number(r.value) })));
  }
  async saveRule(council: string, user: string | null, code: string, dto: any) {
    const v = dto.value == null || dto.value === '' ? null : Number(dto.value);
    if (v != null && !(v > 0 && v <= 240)) throw new BadRequestException('The figure is a positive number.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.roster_rule SET value=COALESCE($2, value), is_active=COALESCE($3, is_active), updated_by=$4, updated_at=now() WHERE code=$1 RETURNING code`,
        [code, v, dto.isActive == null ? null : !!dto.isActive, user]);
      if (!r.rowCount) throw new NotFoundException('There is no such rule.');
      return { code };
    });
  }

  /* ---- the checks ------------------------------------------------------------------ */
  /** Every shift in the week (and the day either side, for rest) read against
   *  the rules, availability, approved leave and the person's other shifts. */
  async checkWeek(council: string, q: { weekStart?: string; unitId?: string }) {
    const start = mondayOf(D.test(q.weekStart || '') ? q.weekStart! : new Date().toISOString().slice(0, 10));
    const end = addDays(start, 6);
    const rules = new Map((await this.rules(council)).filter((r: any) => r.isActive).map((r: any) => [r.code, r.value]));
    const shifts = await this.tenant.query<any>(council,
      `SELECT s.id, s.employee_id AS "employeeId", NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS name, s.work_date::text AS date, s.start_min AS st, s.end_min AS en, s.break_min AS br, s.org_unit_id AS unit
         FROM property.roster_shift s LEFT JOIN property.employee e ON e.id=s.employee_id
        WHERE s.work_date BETWEEN $1 AND $2 AND s.employee_id IS NOT NULL ORDER BY s.employee_id, s.work_date, s.start_min`, [addDays(start, -1), addDays(end, 1)]);
    const inWeek = (s: any) => s.date >= start && s.date <= end && (!q.unitId || s.unit === q.unitId);
    const emps = [...new Set(shifts.filter(inWeek).map((s: any) => s.employeeId))];
    const avail = emps.length ? await this.tenant.query<any>(council, `SELECT employee_id AS "employeeId", kind, dow, from_date::text AS f, to_date::text AS t, start_min AS st, end_min AS en, note FROM property.roster_availability WHERE employee_id = ANY($1::uuid[])`, [emps]) : [];
    const leave = emps.length ? await this.tenant.query<any>(council, `SELECT employee_id AS "employeeId", start_date::text AS f, end_date::text AS t, reference FROM property.leave_request WHERE employee_id = ANY($1::uuid[]) AND status IN ('approved','taken') AND end_date >= $2::date AND start_date <= $3::date`, [emps, start, end]) : [];
    const issues: any[] = [];
    const add = (s: any, code: string, problem: string) => issues.push({ shiftId: s.id, employeeId: s.employeeId, name: s.name, date: s.date, code, problem });
    const byEmp = new Map<string, any[]>(); for (const s of shifts) { if (!byEmp.has(s.employeeId)) byEmp.set(s.employeeId, []); byEmp.get(s.employeeId)!.push(s); }
    for (const s of shifts.filter(inWeek)) {
      const len = (s.en - s.st) / 60;
      if (rules.has('break_after_hours') && len > Number(rules.get('break_after_hours')) && s.br < Number(rules.get('min_break_minutes') ?? 30))
        add(s, 'break', `${s.date} ${hm(s.st)} to ${hm(s.en)} is ${r2(len)} hours with ${s.br ? `a ${s.br} minute break` : 'no break'}; a shift over ${rules.get('break_after_hours')} hours carries at least ${rules.get('min_break_minutes') ?? 30} minutes.`);
      if (rules.has('max_shift_hours') && len > Number(rules.get('max_shift_hours')))
        add(s, 'max_shift', `${s.date} ${hm(s.st)} to ${hm(s.en)} is ${r2(len)} hours, more than ${rules.get('max_shift_hours')}.`);
      const mine = byEmp.get(s.employeeId) || [];
      for (const o of mine) if (o.id !== s.id && o.date === s.date && o.st < s.en && s.st < o.en && o.id > s.id) add(s, 'overlap', `${s.date}: ${hm(s.st)} to ${hm(s.en)} overlaps another shift ${hm(o.st)} to ${hm(o.en)}.`);
      if (rules.has('min_rest_hours')) {
        const prev = mine.filter((o: any) => o.date === addDays(s.date, -1)).sort((a: any, b: any) => b.en - a.en)[0];
        if (prev) { const rest = (1440 - prev.en + s.st) / 60; if (rest < Number(rules.get('min_rest_hours'))) add(s, 'rest', `${s.date}: ${r2(rest)} hours' rest after finishing at ${hm(prev.en)} the day before, less than ${rules.get('min_rest_hours')}.`); }
      }
      for (const a of avail.filter((x: any) => x.employeeId === s.employeeId && x.kind === 'unavailable')) {
        const dayOk = a.dow ? Number(a.dow) === isoDow(s.date) : (s.date >= a.f && s.date <= (a.t || a.f));
        if (!dayOk) continue;
        const timeHit = a.st == null || (s.st < a.en && a.st < s.en);
        if (timeHit) add(s, 'unavailable', `${s.date}: ${s.name} is not available${a.st != null ? ` ${hm(a.st)} to ${hm(a.en)}` : ''}${a.note ? ` (${a.note})` : ''}.`);
      }
      for (const l of leave.filter((x: any) => x.employeeId === s.employeeId)) if (s.date >= l.f && s.date <= l.t) add(s, 'leave', `${s.date}: ${s.name} is on approved leave (${l.reference}).`);
    }
    return { weekStart: start, weekEnd: end, issues, byCode: issues.reduce((m: any, i: any) => ({ ...m, [i.code]: (m[i.code] || 0) + 1 }), {}) };
  }
}
