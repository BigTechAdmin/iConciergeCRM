import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { TimeService } from '../time/time.service';
import { PlantService } from '../plant/plant.service';

/* =============================================================================
 * TIME IN THE FIELD (WP12.08, WF-C6, WF-C7; migration 0431)
 *
 * From a phone, a person records their own day without going back to base:
 *   CLOCK ON AND OFF   the start and finish as the device saw them, with the
 *                      location if they allow it to be read. A clock off is
 *                      paired with the clock on before it and becomes a line on
 *                      that week's draft timesheet.
 *   A FIELD ENTRY      a day's hours with the job, the customer request number
 *                      and the plant used, in one call. The week's draft
 *                      timesheet is found or started; the job, request and
 *                      plant are resolved by the numbers on the docket.
 * Both are a single call carrying the key the device made, so a call queued
 * without coverage and sent later is never recorded twice (the Idempotency-Key
 * interceptor). A call that arrives after the week's timesheet was submitted
 * is refused with the reason, and the device keeps it aside for the person.
 *
 * Everything here is the signed-in person's own: no route takes an employee.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const mins = (s: string) => { const m = String(s).match(HM); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const hhmm = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
/** The Sunday a date's week ends on (timesheets run Monday to Sunday). */
export function weekEndingOf(d: string): string {
  const x = new Date(d + 'T00:00:00Z');
  const dow = x.getUTCDay();
  x.setUTCDate(x.getUTCDate() + (dow === 0 ? 0 : 7 - dow));
  return x.toISOString().slice(0, 10);
}
const num = (v: any) => (v == null || v === '' ? null : Number(v));

@Injectable()
export class FieldTimeService {
  constructor(private readonly tenant: TenantService, private readonly time: TimeService, private readonly plant: PlantService) {}

  private async me(council: string, user: string | null) {
    if (!user) throw new ForbiddenException('Sign in first.');
    const [e] = await this.tenant.query<any>(council,
      `SELECT id, employee_number FROM property.employee WHERE app_user_id=$1 AND status <> 'terminated' ORDER BY employee_number LIMIT 1`, [user]);
    if (!e) throw new ForbiddenException('No employee record is linked to your account, so there is no timesheet to record time on.');
    return e;
  }

  private async draftFor(council: string, user: string | null, employeeId: string, workDate: string) {
    const we = weekEndingOf(workDate);
    const [ts] = await this.tenant.query<any>(council, `SELECT id, status FROM property.timesheet WHERE employee_id=$1 AND week_ending=$2::date`, [employeeId, we]);
    if (ts && ts.status !== 'draft') {
      throw new BadRequestException(`Your timesheet for the week ending ${we} has already been ${ts.status === 'submitted' ? 'submitted' : ts.status}, so this was not added to it. Ask your supervisor to return it if the time needs to go on.`);
    }
    if (ts) return { id: ts.id as string, weekEnding: we };
    const r = await this.time.create(council, user, { weekEnding: we, employeeId });
    return { id: r.id as string, weekEnding: we };
  }

  /** What the field screen shows: whether the person is clocked on, today's
   *  lines, and the week's timesheet. */
  async today(council: string, user: string | null, q: any = {}) {
    const e = await this.me(council, user);
    const date = D.test(String(q.date || '')) ? q.date : new Date().toISOString().slice(0, 10);
    const [last] = await this.tenant.query<any>(council,
      `SELECT id, event, local_date::text AS "localDate", local_minute AS "localMinute", latitude IS NOT NULL AS "located"
         FROM property.time_clock_event WHERE employee_id=$1 ORDER BY local_date DESC, local_minute DESC, received_at DESC LIMIT 1`, [e.id]);
    const we = weekEndingOf(date);
    const [ts] = await this.tenant.query<any>(council, `SELECT id, status FROM property.timesheet WHERE employee_id=$1 AND week_ending=$2::date`, [e.id, we]);
    const lines = ts ? await this.tenant.query<any>(council,
      `SELECT te.id, te.work_date::text AS "workDate", te.start_min AS "startMin", te.end_min AS "endMin", te.break_min AS "breakMin", te.note,
              j.job_number AS "jobNumber", te.request_number AS "requestNumber",
              (SELECT string_agg(p.plant_number || ' ' || tc.plant_units, ', ') FROM property.timesheet_cost tc JOIN property.plant p ON p.id=tc.plant_id WHERE tc.timesheet_entry_id=te.id) AS plant
         FROM property.timesheet_entry te LEFT JOIN property.job j ON j.id=te.job_id
        WHERE te.timesheet_id=$1 ORDER BY te.work_date, te.start_min`, [ts.id]) : [];
    return {
      employeeNumber: e.employee_number,
      clockedOn: last?.event === 'on' ? { since: `${last.localDate} ${hhmm(last.localMinute)}`, located: last.located } : null,
      weekEnding: we, timesheetStatus: ts?.status || null,
      lines: lines.map((l) => ({ ...l, start: l.startMin == null ? null : hhmm(l.startMin), finish: l.endMin == null ? null : hhmm(l.endMin) })),
    };
  }

  /** WF-C7: clock on or off, at the device's local time, with its location. */
  async clock(council: string, user: string | null, dto: any) {
    const e = await this.me(council, user);
    const event = String(dto?.event || '');
    if (!['on', 'off'].includes(event)) throw new BadRequestException('Clock on or clock off.');
    const local = String(dto?.localTime || '').trim();
    const m = local.match(/^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)/);
    if (!m) throw new BadRequestException('The device did not send the time it was done, as a local date and time.');
    const date = m[1]; const minute = Number(m[2]) * 60 + Number(m[3]);
    const lat = num(dto?.latitude); const lng = num(dto?.longitude); const acc = num(dto?.accuracy);
    if ((lat != null && !(lat >= -90 && lat <= 90)) || (lng != null && !(lng >= -180 && lng <= 180))) throw new BadRequestException('That location is not a place on earth.');
    const deviceAt = dto?.deviceAt && !Number.isNaN(Date.parse(dto.deviceAt)) ? new Date(dto.deviceAt).toISOString() : null;
    const [last] = await this.tenant.query<any>(council,
      `SELECT id, event, local_date::text AS d, local_minute AS m FROM property.time_clock_event WHERE employee_id=$1 ORDER BY local_date DESC, local_minute DESC, received_at DESC LIMIT 1`, [e.id]);
    if (event === 'on' && last?.event === 'on') throw new BadRequestException(`You are already clocked on, since ${last.d} ${hhmm(last.m)}. Clock off first.`);
    if (event === 'off' && last?.event !== 'on') throw new BadRequestException('You are not clocked on, so there is nothing to clock off from.');
    if (event === 'off') {
      const startAbs = new Date(last.d + 'T00:00:00Z').getTime() / 60000 + last.m;
      const endAbs = new Date(date + 'T00:00:00Z').getTime() / 60000 + minute;
      if (endAbs <= startAbs) throw new BadRequestException(`A clock off has to be after the clock on at ${last.d} ${hhmm(last.m)}.`);
      if (endAbs - startAbs > 24 * 60) throw new BadRequestException(`The clock on at ${last.d} ${hhmm(last.m)} was more than a day ago. Enter that day on your timesheet instead, and clock on again.`);
    }
    const ins = await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.time_clock_event (employee_id, event, local_date, local_minute, device_at, latitude, longitude, accuracy_m, paired_with, created_by)
       VALUES ($1,$2,$3::date,$4,$5::timestamptz,$6,$7,$8,$9::uuid,$10) RETURNING id`,
      [e.id, event, date, minute, deviceAt, lat, lng, acc, event === 'off' ? last.id : null, user]));
    const id = ins.rows[0].id;
    if (event === 'on') return { id, event, at: `${date} ${hhmm(minute)}`, located: lat != null };
    /* The pair becomes a line on the draft timesheet of the day it started.
       A shift across midnight finishes at 23:59 of that day, which is what a
       single timesheet line can hold; the clock events keep the true finish. */
    const endMin = date === last.d ? minute : 1439;
    const breakMin = Math.max(0, Math.min(240, Number(dto?.breakMin) || 0));
    const ts = await this.draftFor(council, user, e.id, last.d);
    const entry = await this.time.saveEntry(council, user, ts.id, {
      workDate: last.d, startMin: last.m, endMin, breakMin, note: dto?.note ? String(dto.note).slice(0, 400) : 'From clocking on and off',
    });
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.time_clock_event SET timesheet_entry_id=$2 WHERE id = ANY($1::uuid[])`, [[id, last.id], entry.id]));
    const hours = Math.round(((endMin - last.m - breakMin) / 60) * 100) / 100;
    return { id, event, at: `${date} ${hhmm(minute)}`, located: lat != null, timesheetEntryId: entry.id, workDate: last.d, start: hhmm(last.m), finish: hhmm(endMin), hours, weekEnding: ts.weekEnding };
  }

  /** WP12.08: a day's hours with the job, the request and the plant, in one call. */
  async entry(council: string, user: string | null, dto: any) {
    const e = await this.me(council, user);
    const workDate = String(dto?.workDate || '');
    if (!D.test(workDate)) throw new BadRequestException('Give the date the work was done.');
    if (workDate > new Date(Date.now() + 86400000).toISOString().slice(0, 10)) throw new BadRequestException('Time cannot be entered for a day that has not happened yet.');
    const start = mins(dto?.start); const finish = mins(dto?.finish);
    if (start == null || finish == null) throw new BadRequestException('Give the start and finish times, for example 07:00 and 15:30.');
    if (finish <= start) throw new BadRequestException('The finish has to be after the start.');
    const breakMin = Math.max(0, Number(dto?.breakMin) || 0);
    if (breakMin >= finish - start) throw new BadRequestException('The break is as long as the day.');
    let jobId: string | null = null;
    const jobNo = String(dto?.jobNumber || '').trim();
    if (jobNo) {
      const [j] = await this.tenant.query<any>(council, `SELECT id, status FROM property.job WHERE upper(job_number)=upper($1)`, [jobNo]);
      if (!j) throw new BadRequestException(`There is no job ${jobNo}. Check the number on the docket.`);
      if (['closed', 'cancelled'].includes(String(j.status))) throw new BadRequestException(`Job ${jobNo} is ${j.status}, so time cannot be booked to it.`);
      jobId = j.id;
    }
    const plantNo = String(dto?.plantNumber || '').trim();
    const plantUnits = num(dto?.plantHours);
    let plantId: string | null = null;
    if (plantNo || plantUnits != null) {
      if (!plantNo || !(Number(plantUnits) > 0)) throw new BadRequestException('Give both the plant number and the hours it ran (or the kilometres, for plant charged by the kilometre), or neither.');
      const [p] = await this.tenant.query<any>(council, `SELECT id FROM property.plant WHERE upper(plant_number)=upper($1) OR upper(COALESCE(registration,''))=upper($1) LIMIT 1`, [plantNo]);
      if (!p) throw new BadRequestException(`There is no plant ${plantNo}. Check the number on the machine.`);
      if (!jobId) throw new BadRequestException('Plant use is charged to a job. Give the job number as well.');
      plantId = p.id;
    }
    const ts = await this.draftFor(council, user, e.id, workDate);
    const saved = await this.time.saveEntry(council, user, ts.id, {
      workDate, startMin: start, endMin: finish, breakMin, jobId,
      requestNumber: String(dto?.requestNumber || '').trim() || null,
      location: dto?.location ? String(dto.location).slice(0, 120) : null,
      note: dto?.note ? String(dto.note).slice(0, 400) : 'Entered in the field',
    });
    let plantLine: any = null;
    if (plantId) {
      plantLine = await this.plant.saveTimesheetCost(council, user, {
        timesheetEntryId: saved.id, jobId, hours: Math.round(((finish - start - breakMin) / 60) * 100) / 100, plantId, plantUnits, note: 'Entered in the field',
      });
    }
    const [req] = dto?.requestNumber ? await this.tenant.query<any>(council, `SELECT service_request_id IS NOT NULL AS linked FROM property.timesheet_entry WHERE id=$1`, [saved.id]) : [];
    return {
      timesheetEntryId: saved.id, weekEnding: ts.weekEnding, hours: Math.round(((finish - start - breakMin) / 60) * 100) / 100,
      jobLinked: !!jobId, requestLinked: !!req?.linked, plantLineId: plantLine?.id || null,
    };
  }
}
