import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * WORKS SCHEDULING AND THE FIELD MAP (build 23), in Job Costing.
 *
 * A JOB OR WORK ORDER IS DONE IN VISITS. A supervisor schedules a visit: who
 * goes (an officer, a crew, or both), the day, the start time, how long it
 * should take, the priority and the instructions. The board shows each
 * officer's and crew's days, with the open work that has nothing scheduled
 * beside it, and warns when an officer is booked twice at the same time.
 *
 * WHERE. A visit is at its own point when one is set, otherwise at the job's
 * asset, the service request it came from, or its property, in that order.
 *
 * IN THE FIELD. An officer opens My Jobs on their phone and sees today's
 * visits for them and their crews on a map and in a list, in time order, with
 * directions. They mark each one on the way, on site, paused and completed (or
 * could not be done, with why). Time on site is added up across pauses, and a
 * note written on completion goes on the job's field records beside its
 * photographs. Only the officer, their crew, or a supervisor moves a visit.
 * ===========================================================================*/

const trim = (v: any, max = 2000): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const isUuid = (v: any) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const OPEN = ['scheduled', 'en_route', 'on_site', 'paused'];

/* The point a visit is at, worked out in the database in one place. */
const POINT_LAT = `coalesce(v.latitude, a.latitude, sr.latitude,
  CASE WHEN p.geometry->>'type' = 'Point' THEN (p.geometry->'coordinates'->>1)::numeric
       WHEN p.geometry->>'type' = 'Polygon' THEN (p.geometry->'coordinates'->0->0->>1)::numeric END)`;
const POINT_LNG = `coalesce(v.longitude, a.longitude, sr.longitude,
  CASE WHEN p.geometry->>'type' = 'Point' THEN (p.geometry->'coordinates'->>0)::numeric
       WHEN p.geometry->>'type' = 'Polygon' THEN (p.geometry->'coordinates'->0->0->>0)::numeric END)`;

@Injectable()
export class WorksScheduleService {
  constructor(private readonly tenant: TenantService) {}

  private static cols = `v.id, v.visit_number AS "visitNumber", v.job_id AS "jobId", j.job_number AS "jobNumber", j.name AS "jobName", j.level, j.description AS "jobDescription",
    v.assigned_user_id AS "assignedUserId", u.display_name AS "assignedTo", v.crew_id AS "crewId", c.name AS "crewName",
    v.scheduled_date AS "scheduledDate", to_char(v.start_time, 'HH24:MI') AS "startTime", v.duration_minutes AS "durationMinutes", v.priority, v.instructions,
    v.status, v.en_route_at AS "enRouteAt", v.arrived_at AS "arrivedAt", v.paused_at AS "pausedAt", v.completed_at AS "completedAt", v.minutes_on_site AS "minutesOnSite", v.outcome_note AS "outcomeNote",
    coalesce(p.formatted_address, a.name, sr.location_text) AS "where", ${POINT_LAT} AS lat, ${POINT_LNG} AS lng,
    CASE WHEN v.latitude IS NOT NULL THEN 'visit' WHEN a.latitude IS NOT NULL THEN 'asset' WHEN sr.latitude IS NOT NULL THEN 'request' WHEN p.geometry IS NOT NULL THEN 'property' END AS "pointFrom",
    sr.reference_number AS "requestNumber", a.asset_number AS "assetNumber"`;
  private static from = `property.job_visit v JOIN property.job j ON j.id=v.job_id
    LEFT JOIN platform.app_user u ON u.id=v.assigned_user_id LEFT JOIN property.work_crew c ON c.id=v.crew_id
    LEFT JOIN property.asset a ON a.id=j.asset_id LEFT JOIN property.service_request sr ON sr.id=j.service_request_id LEFT JOIN property.property p ON p.id=j.property_id`;
  private static shape(r: any) {
    return { ...r, scheduledDate: asYmd(r.scheduledDate), lat: r.lat == null ? null : Number(r.lat), lng: r.lng == null ? null : Number(r.lng) };
  }

  // ---- people and crews ------------------------------------------------------------
  async users(council: string) {
    return this.tenant.query<any>(council, `SELECT id, display_name AS name FROM platform.app_user WHERE is_active ORDER BY display_name`);
  }
  async crews(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id, c.code, c.name, c.leader_user_id AS "leaderUserId", lu.display_name AS "leader", c.is_active AS "isActive",
              coalesce(json_agg(json_build_object('id', mu.id, 'name', mu.display_name) ORDER BY mu.display_name) FILTER (WHERE mu.id IS NOT NULL), '[]') AS members
         FROM property.work_crew c LEFT JOIN platform.app_user lu ON lu.id=c.leader_user_id
         LEFT JOIN property.work_crew_member m ON m.crew_id=c.id LEFT JOIN platform.app_user mu ON mu.id=m.user_id
        GROUP BY c.id, lu.display_name ORDER BY c.name`);
    return rows;
  }
  async saveCrew(council: string, user: string | null, dto: any) {
    const name = trim(dto?.name, 120); if (!name) throw new BadRequestException('Give the crew a name.');
    const members: string[] = Array.isArray(dto?.memberIds) ? dto.memberIds.filter(isUuid) : [];
    const leader = isUuid(dto?.leaderUserId) ? dto.leaderUserId : null;
    await this.tenant.withUser(council, user, async (c) => {
      let id = isUuid(dto?.id) ? dto.id : null;
      if (id) { const r = await c.query(`UPDATE property.work_crew SET name=$2, leader_user_id=$3, is_active=$4, updated_at=now() WHERE id=$1`, [id, name, leader, dto?.isActive !== false]); if (!r.rowCount) throw new NotFoundException('Crew not found.'); }
      else id = (await c.query(`INSERT INTO property.work_crew (code, name, leader_user_id) VALUES ($1,$2,$3) RETURNING id`, [name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 30) + '-' + Date.now().toString(36).toUpperCase(), name, leader])).rows[0].id;
      await c.query(`DELETE FROM property.work_crew_member WHERE crew_id=$1`, [id]);
      for (const m of new Set([...members, ...(leader ? [leader] : [])])) await c.query(`INSERT INTO property.work_crew_member (crew_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, m]);
    });
    return this.crews(council);
  }

  // ---- the board ---------------------------------------------------------------------
  async getVisit(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${WorksScheduleService.cols} FROM ${WorksScheduleService.from} WHERE v.id=$1`, [isUuid(id) ? id : null]))[0];
    if (!r) throw new NotFoundException('Visit not found.');
    return WorksScheduleService.shape(r);
  }
  async board(council: string, fromIn?: string, toIn?: string) {
    const from = asYmd(fromIn) || ymd(new Date());
    const to = asYmd(toIn) || ymd(new Date(new Date(`${from}T00:00:00`).getTime() + 6 * 86400000));
    if (to < from) throw new BadRequestException('The end date is on or after the start date.');
    const visits = (await this.tenant.query<any>(council,
      `SELECT ${WorksScheduleService.cols} FROM ${WorksScheduleService.from} WHERE v.scheduled_date BETWEEN $1 AND $2 AND v.status <> 'cancelled'
        ORDER BY v.scheduled_date, v.start_time NULLS LAST, v.visit_number`, [from, to])).map(WorksScheduleService.shape);
    return { from, to, visits, clashes: this.clashes(visits) };
  }
  /** An officer booked for two visits whose times overlap on the same day. */
  private clashes(visits: any[]) {
    const out: Array<{ assignedTo: string; date: string; visits: string[] }> = [];
    const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const byKey = new Map<string, any[]>();
    for (const v of visits) if (v.assignedUserId && v.startTime && OPEN.includes(v.status)) { const k = `${v.assignedUserId}|${v.scheduledDate}`; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k)!.push(v); }
    for (const list of byKey.values()) {
      list.sort((a, b) => mins(a.startTime) - mins(b.startTime));
      for (let i = 1; i < list.length; i++) {
        const prev = list[i - 1], cur = list[i];
        if (mins(cur.startTime) < mins(prev.startTime) + prev.durationMinutes) out.push({ assignedTo: cur.assignedTo, date: cur.scheduledDate, visits: [prev.visitNumber, cur.visitNumber] });
      }
    }
    return out;
  }
  /** Open jobs and work orders with no visit still to happen. */
  async unscheduled(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT j.id, j.job_number AS "jobNumber", j.name, j.level, j.responsible_officer AS "responsibleOfficer", sr.reference_number AS "requestNumber",
              coalesce(p.formatted_address, a.name, sr.location_text) AS "where", j.created_at AS "createdAt",
              (SELECT json_build_object('visitNumber', lv.visit_number, 'status', lv.status, 'date', to_char(lv.scheduled_date, 'YYYY-MM-DD'))
                 FROM property.job_visit lv WHERE lv.job_id=j.id AND lv.status <> 'cancelled' ORDER BY lv.scheduled_date DESC, lv.created_at DESC LIMIT 1) AS "lastVisit"
         FROM property.job j LEFT JOIN property.asset a ON a.id=j.asset_id LEFT JOIN property.service_request sr ON sr.id=j.service_request_id LEFT JOIN property.property p ON p.id=j.property_id
        WHERE j.status='open' AND j.level IN ('job','work_order')
          AND NOT EXISTS (SELECT 1 FROM property.job_visit v WHERE v.job_id=j.id AND v.status IN ('scheduled','en_route','on_site','paused'))
        ORDER BY j.created_at LIMIT 300`);
    return rows;
  }
  private async validateWho(council: string, dto: any) {
    const userId = isUuid(dto?.assignedUserId) ? dto.assignedUserId : null;
    const crewId = isUuid(dto?.crewId) ? dto.crewId : null;
    if (!userId && !crewId) throw new BadRequestException('Choose the officer, the crew, or both.');
    if (userId && !(await this.tenant.query<any>(council, `SELECT 1 FROM platform.app_user WHERE id=$1 AND is_active`, [userId]))[0]) throw new BadRequestException('That officer is not an active user.');
    if (crewId && !(await this.tenant.query<any>(council, `SELECT 1 FROM property.work_crew WHERE id=$1 AND is_active`, [crewId]))[0]) throw new BadRequestException('That crew is not active.');
    return { userId, crewId };
  }
  private when(dto: any, existing?: any) {
    const date = asYmd(dto?.scheduledDate) ?? existing?.scheduledDate ?? null;
    if (!date) throw new BadRequestException('Choose the day.');
    const start = dto?.startTime === '' ? null : dto?.startTime != null ? String(dto.startTime) : existing?.startTime ?? null;
    if (start && !TIME.test(start)) throw new BadRequestException('Give the start time as hh:mm.');
    const dur = dto?.durationMinutes != null && dto.durationMinutes !== '' ? Number(dto.durationMinutes) : existing?.durationMinutes ?? 60;
    if (!Number.isInteger(dur) || dur < 5 || dur > 1440) throw new BadRequestException('How long it takes is between 5 minutes and a day.');
    const priority = dto?.priority ? (PRIORITIES.includes(dto.priority) ? dto.priority : null) : existing?.priority ?? 'normal';
    if (!priority) throw new BadRequestException('Priority is low, normal, high or urgent.');
    const lat = dto?.latitude === '' || dto?.latitude == null ? null : Number(dto.latitude), lng = dto?.longitude === '' || dto?.longitude == null ? null : Number(dto.longitude);
    if ((lat == null) !== (lng == null) || (lat != null && (!(lat >= -90 && lat <= 90) || !(lng! >= -180 && lng! <= 180)))) throw new BadRequestException('Give both a latitude and a longitude, or neither.');
    return { date, start, dur, priority, lat, lng };
  }
  async schedule(council: string, user: string | null, dto: any) {
    const job = (await this.tenant.query<any>(council, `SELECT id, status, level FROM property.job WHERE id=$1`, [isUuid(dto?.jobId) ? dto.jobId : null]))[0];
    if (!job) throw new BadRequestException('Choose the job or work order.');
    if (job.status !== 'open') throw new BadRequestException('Only an open job is scheduled.');
    if (job.level === 'activity') throw new BadRequestException('Schedule the job or work order, not one of its cost activities.');
    const who = await this.validateWho(council, dto);
    const w = this.when(dto);
    if (w.date < ymd(new Date())) throw new BadRequestException('A visit is scheduled for today or later.');
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.job_visit (visit_number, job_id, assigned_user_id, crew_id, scheduled_date, start_time, duration_minutes, priority, instructions, latitude, longitude, created_by)
       VALUES ((SELECT meta.next_sequence_value('JOB_VISIT')),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [job.id, who.userId, who.crewId, w.date, w.start, w.dur, w.priority, trim(dto?.instructions, 2000), w.lat, w.lng, user])).rows[0].id);
    return this.withClashes(council, id);
  }
  private async withClashes(council: string, id: string) {
    const v = await this.getVisit(council, id);
    const day = (await this.board(council, v.scheduledDate, v.scheduledDate));
    return { ...v, clashes: day.clashes.filter((c) => c.visits.includes(v.visitNumber)) };
  }
  async reschedule(council: string, user: string | null, id: string, dto: any) {
    const v = await this.getVisit(council, id);
    if (!['scheduled', 'paused'].includes(v.status)) throw new BadRequestException('Only a visit that has not started, or is paused, is moved.');
    const who = dto?.assignedUserId !== undefined || dto?.crewId !== undefined ? await this.validateWho(council, { assignedUserId: dto.assignedUserId ?? v.assignedUserId, crewId: dto.crewId ?? v.crewId }) : { userId: v.assignedUserId, crewId: v.crewId };
    const w = this.when(dto, v);
    if (w.date < ymd(new Date()) && w.date !== v.scheduledDate) throw new BadRequestException('A visit is moved to today or later.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.job_visit SET assigned_user_id=$2, crew_id=$3, scheduled_date=$4, start_time=$5, duration_minutes=$6, priority=$7, instructions=coalesce($8, instructions),
              latitude=$9, longitude=$10, updated_at=now() WHERE id=$1`,
      [id, who.userId, who.crewId, w.date, w.start, w.dur, w.priority, trim(dto?.instructions, 2000), dto?.latitude !== undefined ? w.lat : v.lat && v.pointFrom === 'visit' ? v.lat : null, dto?.longitude !== undefined ? w.lng : v.lng && v.pointFrom === 'visit' ? v.lng : null]));
    return this.withClashes(council, id);
  }
  async cancel(council: string, user: string | null, id: string, dto: any) {
    const v = await this.getVisit(council, id);
    if (!OPEN.includes(v.status)) throw new BadRequestException('This visit is already finished.');
    const note = trim(dto?.note, 1000); if (!note) throw new BadRequestException('Say why the visit is cancelled.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.job_visit SET status='cancelled', outcome_note=$2, updated_at=now() WHERE id=$1`, [id, note]));
    return this.getVisit(council, id);
  }
  /** Every visit on a day with a point, for the supervisor's map. */
  async dayMap(council: string, dateIn?: string) {
    const date = asYmd(dateIn) || ymd(new Date());
    const visits = (await this.tenant.query<any>(council, `SELECT ${WorksScheduleService.cols} FROM ${WorksScheduleService.from} WHERE v.scheduled_date=$1 AND v.status <> 'cancelled' ORDER BY v.start_time NULLS LAST`, [date])).map(WorksScheduleService.shape);
    return { date, visits, located: visits.filter((v) => v.lat != null).length };
  }

  // ---- in the field --------------------------------------------------------------------
  private async myCrews(council: string, userId: string) {
    return (await this.tenant.query<any>(council, `SELECT crew_id FROM property.work_crew_member WHERE user_id=$1`, [userId])).map((r) => r.crew_id as string);
  }
  async my(council: string, userId: string, dateIn?: string) {
    const date = asYmd(dateIn) || ymd(new Date());
    const crews = await this.myCrews(council, userId);
    const rows = (await this.tenant.query<any>(council,
      `SELECT ${WorksScheduleService.cols} FROM ${WorksScheduleService.from}
        WHERE (v.assigned_user_id=$1 OR v.crew_id = ANY($2::uuid[]))
          AND (v.scheduled_date=$3 OR (v.scheduled_date < $3 AND v.status IN ('scheduled','en_route','on_site','paused')))
          AND v.status <> 'cancelled'
        ORDER BY v.scheduled_date, v.start_time NULLS LAST, v.visit_number`, [userId, crews, date])).map(WorksScheduleService.shape);
    return { date, visits: rows.map((v) => ({ ...v, carriedOver: v.scheduledDate < date })) };
  }
  private async canMove(council: string, userId: string | null, v: any, supervisor: boolean) {
    if (supervisor) return true;
    if (!userId) return false;
    if (v.assignedUserId === userId) return true;
    return !!v.crewId && (await this.myCrews(council, userId)).includes(v.crewId);
  }
  async status(council: string, userId: string | null, id: string, dto: any, supervisor: boolean) {
    const v = await this.getVisit(council, id);
    if (!(await this.canMove(council, userId, v, supervisor))) throw new ForbiddenException('This visit is not yours or your crew’s.');
    const action = String(dto?.action || '');
    const allowed: Record<string, string[]> = { en_route: ['scheduled', 'paused'], arrive: ['scheduled', 'en_route', 'paused'], pause: ['on_site'], complete: ['on_site', 'paused'], unable: ['scheduled', 'en_route', 'on_site', 'paused'] };
    if (!allowed[action]) throw new BadRequestException('Choose on the way, arrived, pause, complete or could not do it.');
    if (!allowed[action].includes(v.status)) throw new BadRequestException(`A visit that is ${v.status.replace('_', ' ')} cannot be marked that way.`);
    /* Build 32 (CRM item 6): a work order raised from a request can wait for
       one of the request's actions. Its visits cannot start or finish until
       that action is complete. */
    if (['en_route', 'arrive', 'complete'].includes(action)) {
      const w = (await this.tenant.query<any>(council,
        `SELECT j.waits_for_action AS k, sr.reference_number AS ref, sr.workflow_id,
                (SELECT ra.done FROM property.sr_request_action ra WHERE ra.request_id=j.service_request_id AND ra.workflow_id=sr.workflow_id
                    AND ra.step_seq = split_part(j.waits_for_action,'.',1)::int AND ra.action_seq = split_part(j.waits_for_action,'.',2)::int) AS done,
                (SELECT a.label FROM property.sr_workflow_step_action a JOIN property.sr_workflow_step ws ON ws.id=a.step_id
                  WHERE ws.workflow_id=sr.workflow_id AND ws.seq = split_part(j.waits_for_action,'.',1)::int AND a.seq = split_part(j.waits_for_action,'.',2)::int) AS label
           FROM property.job j LEFT JOIN property.service_request sr ON sr.id=j.service_request_id
          WHERE j.id=$1 AND j.waits_for_action ~ '^[0-9]+\.[0-9]+$'`, [v.jobId]))[0];
      if (w && w.done !== true) throw new BadRequestException(`This work is waiting for "${w.label || w.k}" on request ${w.ref || ''} to be completed.`.replace(' ""', ''));
    }
    const note = trim(dto?.note, 2000);
    if (action === 'unable' && !note) throw new BadRequestException('Say why the work could not be done.');
    const sets: Record<string, string> = {
      en_route: `status='en_route', en_route_at=now()`,
      arrive: `status='on_site', arrived_at=now()`,
      pause: `status='paused', paused_at=now(), minutes_on_site = minutes_on_site + greatest(0, round(extract(epoch FROM now() - coalesce(arrived_at, now())) / 60))::int`,
      complete: `status='completed', completed_at=now(), outcome_note=$2, minutes_on_site = minutes_on_site + CASE WHEN status='on_site' THEN greatest(0, round(extract(epoch FROM now() - coalesce(arrived_at, now())) / 60))::int ELSE 0 END`,
      unable: `status='unable', completed_at=now(), outcome_note=$2, minutes_on_site = minutes_on_site + CASE WHEN status='on_site' THEN greatest(0, round(extract(epoch FROM now() - coalesce(arrived_at, now())) / 60))::int ELSE 0 END`,
    };
    await this.tenant.withUser(council, userId, async (c) => {
      await c.query(`UPDATE property.job_visit SET ${sets[action]}, updated_at=now() WHERE id=$1`, ['complete', 'unable'].includes(action) ? [id, note] : [id]);
      if (['complete', 'unable'].includes(action) && note) {
        const lat = dto?.latitude == null ? null : Number(dto.latitude), lng = dto?.longitude == null ? null : Number(dto.longitude);
        await c.query(`INSERT INTO property.job_field_record (job_id, kind, caption, latitude, longitude, recorded_by) VALUES ($1,'note',$2,$3,$4,$5)`,
          [v.jobId, `${v.visitNumber} ${action === 'complete' ? 'completed' : 'could not be done'}: ${note}`.slice(0, 2000), Number.isFinite(lat as number) ? lat : null, Number.isFinite(lng as number) ? lng : null, userId]);
      }
    });
    return this.getVisit(council, id);
  }
}
