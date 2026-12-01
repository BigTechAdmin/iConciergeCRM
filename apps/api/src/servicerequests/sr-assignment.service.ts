import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { MaintenanceService } from '../jobs/maintenance.service';
import { TenantService } from '../database/tenant.service';
import { hasPermission } from '../auth/auth.decorators';
import { SrWorkflowEngine, pointInGeometry } from './sr-workflow-engine.service';
import { PushService } from '../push/push.service';
import { EmailService } from '../email/email.service';
import { GisLayersService } from '../gis/gis-layers.service';

/* =============================================================================
 * ASSIGNMENT AND ROUTING (build 32, 22 November 2026: CRM compliance pack,
 * items 7, 8 and 9).
 *
 *   7  Each team chooses how requests reach its members: the queue (as before),
 *      round robin (the next active member in turn) or least open (the member
 *      with the fewest open requests, weighted by priority if the team says).
 *      A member on approved leave, away with a colleague acting for them (the
 *      Acting details they already keep in My Workspace, so there is one place
 *      to say you are away), or without the requests.edit permission is
 *      skipped. Every automatic assignment is in
 *      the history with the method used.
 *   8  An officer rejects a request assigned to them with a reason from the
 *      council's list (and their own words). It goes back to the team queue,
 *      or to the team leader if the team says so, and the leader is told.
 *   9  A routing table per request type sends a request to a team or officer by
 *      suburb, ward or zone. Zones come from a GeoJSON file or an ArcGIS layer
 *      and are matched from the request's point or its property's. No match:
 *      the request type's own team.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WEIGHT: Record<string, number> = { low: 1, normal: 2, high: 3, urgent: 4 };
const METHODS = ['queue', 'round_robin', 'least_open'];
export const METHOD_LABEL: Record<string, string> = { queue: 'the team queue', round_robin: 'round robin', least_open: 'least open requests' };

@Injectable()
export class SrAssignmentService implements OnApplicationBootstrap {
  constructor(private readonly tenant: TenantService, private readonly engine: SrWorkflowEngine,
    @Optional() private readonly push?: PushService, @Optional() private readonly email?: EmailService,
    @Optional() private readonly gis?: GisLayersService, @Optional() private readonly maintenance?: MaintenanceService) {}

  private readonly lastSync = new Map<string, number>();
  onApplicationBootstrap() {
    /* Build 35: teams linked to a structure unit follow its people, every ten minutes. */
    this.maintenance?.onCouncilTick('sr.team-structure-sync', async (council) => {
      if (Date.now() - (this.lastSync.get(council) || 0) < 10 * 60_000) return;
      this.lastSync.set(council, Date.now());
      await this.syncAll(council);
      /* Build 48: request types follow their Responsible Officer through the Org
         Structure (a new position, a restructure), and their open requests with them. */
      await this.tenant.query(council, `SELECT property.sr_refresh_structure_units()`).catch(() => undefined);
    });
  }

  /**
   * THE RESPONSIBLE OFFICER IS TOLD (build 46, Changes v11): every new request
   * of a type with a Responsible Officer (or a responsible email) emails that
   * officer with the details, including the answers to the type's own intake
   * questions. Queued, so it never holds up lodgement; logged, so the screen can
   * show it was sent. With email not set up it is logged as off.
   */
  async notifyResponsibleOfficer(council: string, requestId: string) {
    try {
      const set = (await this.tenant.query<any>(council, `SELECT notify_officer AS n FROM property.sr_structure_setting WHERE id=1`))[0];
      if (set && set.n === false) return { sent: false, reason: 'off' };
      const [r] = await this.tenant.query<any>(council,
        `SELECT sr.reference_number AS ref, sr.description, sr.priority, sr.intake_data AS intake, sr.received_date AS received,
                COALESCE(p.formatted_address, sr.location_text) AS location, t.name AS type,
                (SELECT json_agg(json_build_object('key', f.field_key, 'label', f.label) ORDER BY f.seq) FROM property.sr_type_field f WHERE f.type_id=t.id) AS fields,
                COALESCE(ro.email, t.responsible_email) AS email, ro.display_name AS officer
           FROM property.service_request sr JOIN property.sr_request_type t ON t.id=sr.type_id
           LEFT JOIN platform.app_user ro ON ro.id=t.responsible_officer_user_id
           LEFT JOIN property.property p ON p.id=sr.property_id
          WHERE sr.id=$1`, [requestId]).catch(() => [] as any[]);
      if (!r?.email) return { sent: false, reason: 'no officer' };
      const labels: Record<string, string> = {};
      for (const f of Array.isArray(r.fields) ? r.fields : []) if (f?.key) labels[String(f.key)] = String(f.label || f.key);
      const intake = r.intake && typeof r.intake === 'object' ? Object.entries(r.intake) : [];
      const rows = [['Reference', r.ref], ['Request type', r.type], ['Location', r.location || 'Not given'], ['Priority', r.priority || 'normal'],
        ['Received', r.received ? new Date(r.received).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' }) : ''], ['Description', r.description || '']]
        .concat(intake.map(([k, v]) => [labels[k] || k, Array.isArray(v) ? v.join(', ') : (v && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''))]));
      const subject = `New service request ${r.ref}: ${r.type}`;
      const html = `<p>A new ${esc(r.type)} request has been lodged and you are its Responsible Officer.</p><table cellpadding="4">${rows.map(([k, v]) => `<tr><td><b>${esc(String(k))}</b></td><td>${esc(String(v))}</td></tr>`).join('')}</table>`;
      const canSend = this.email ? await this.email.canSend(council).catch(() => false) : false;
      if (canSend) await this.email!.sendQueued(council, { to: r.email, subject, html }, { logComms: false, dedupeKey: `sr-officer:${requestId}` }).catch(() => undefined);
      await this.tenant.query(council, `INSERT INTO property.sr_officer_notice (request_id, to_email, subject, status) VALUES ($1,$2,$3,$4)`, [requestId, r.email, subject, canSend ? 'queued' : 'off']).catch(() => undefined);
      return { sent: canSend, to: r.email, fields: intake.length };
    } catch { return { sent: false, reason: 'error' }; }
  }

  // ---- 7. Teams: method, members, leader -----------------------------------
  async teamSettings(council: string, groupId: string) {
    if (!UUID.test(String(groupId))) throw new NotFoundException('Team not found');
    const g = (await this.tenant.query<any>(council,
      `SELECT g.id, g.name, g.assignment_method AS "assignmentMethod", g.weight_by_priority AS "weightByPriority", g.rejection_return AS "rejectionReturn",
              g.leader_user_id AS "leaderUserId", u.display_name AS leader,
              g.structure_unit_id AS "structureUnitId", g.structure_sub_units AS "structureSubUnits", g.structure_synced_at AS "structureSyncedAt",
              su.name AS "structureUnitName", st.name AS "structureName"
         FROM property.sr_action_group g LEFT JOIN platform.app_user u ON u.id=g.leader_user_id
         LEFT JOIN property.org_unit su ON su.id=g.structure_unit_id LEFT JOIN property.org_structure st ON st.id=su.structure_id WHERE g.id=$1`, [groupId]))[0];
    if (!g) throw new NotFoundException('Team not found');
    const members = await this.tenant.query<any>(council,
      `SELECT m.user_id AS "userId", u.display_name AS name, m.is_active AS "isActive", m.source,
              (SELECT count(*)::int FROM property.service_request sr WHERE sr.officer_user_id=m.user_id AND sr.finalised_date IS NULL AND sr.deleted_at IS NULL AND NOT sr.is_draft) AS "openRequests",
              EXISTS (SELECT 1 FROM property.employee e WHERE e.app_user_id=m.user_id AND e.acting_employee_id IS NOT NULL AND (e.acting_from IS NOT NULL OR e.acting_to IS NOT NULL)
                       AND current_date BETWEEN COALESCE(e.acting_from, '-infinity'::date) AND COALESCE(e.acting_to, 'infinity'::date)) AS "unavailableNow"
         FROM property.sr_action_group_member m JOIN platform.app_user u ON u.id=m.user_id WHERE m.group_id=$1 ORDER BY u.display_name`, [groupId]);
    return { ...g, members };
  }

  async saveTeamSettings(council: string, user: string | null, groupId: string, dto: any) {
    if (!UUID.test(String(groupId))) throw new NotFoundException('Team not found');
    const method = dto?.assignmentMethod ?? null;
    if (method != null && !METHODS.includes(method)) throw new BadRequestException('Choose the team queue, round robin or least open requests.');
    const ret = dto?.rejectionReturn ?? null;
    if (ret != null && !['queue', 'leader'].includes(ret)) throw new BadRequestException('A rejected request goes back to the team queue or to the team leader.');
    const members: string[] | null = Array.isArray(dto?.members) ? dto.members.filter((x: any) => UUID.test(String(x))) : null;
    await this.tenant.withUser(council, user, async (c) => {
      const g = (await c.query(`SELECT id FROM property.sr_action_group WHERE id=$1`, [groupId])).rows[0];
      if (!g) throw new NotFoundException('Team not found');
      await c.query(
        `UPDATE property.sr_action_group SET assignment_method=COALESCE($2, assignment_method), weight_by_priority=COALESCE($3, weight_by_priority),
                rejection_return=COALESCE($4, rejection_return), leader_user_id=CASE WHEN $5 THEN $6::uuid ELSE leader_user_id END, updated_at=now() WHERE id=$1`,
        [groupId, method, dto?.weightByPriority == null ? null : !!dto.weightByPriority, ret, dto?.leaderUserId !== undefined, dto?.leaderUserId || null]);
      /* Build 35: the team can take its members from a unit of any organisation structure. */
      if (dto?.structureUnitId !== undefined) {
        const su = dto.structureUnitId && UUID.test(String(dto.structureUnitId)) ? dto.structureUnitId : null;
        if (dto.structureUnitId && !su) throw new BadRequestException('Choose a unit from one of the organisation structures.');
        if (su && !(await c.query(`SELECT 1 FROM property.org_unit WHERE id=$1 AND is_active`, [su])).rowCount) throw new BadRequestException('That unit is no longer in the structure.');
        await c.query(`UPDATE property.sr_action_group SET structure_unit_id=$2, structure_sub_units=COALESCE($3, structure_sub_units) WHERE id=$1`,
          [groupId, su, dto.structureSubUnits == null ? null : !!dto.structureSubUnits]);
        if (!su) await c.query(`DELETE FROM property.sr_action_group_member WHERE group_id=$1 AND source='structure'`, [groupId]);
      }
      if (members) {
        await c.query(`UPDATE property.sr_action_group_member SET is_active=false WHERE group_id=$1 AND source='manual' AND NOT (user_id = ANY($2::uuid[]))`, [groupId, members]);
        for (const m of members) await c.query(
          `INSERT INTO property.sr_action_group_member (group_id, user_id, is_active, added_by) VALUES ($1,$2,true,$3) ON CONFLICT (group_id, user_id) DO UPDATE SET is_active=true`, [groupId, m, user]);
      }
    });
    await this.syncFromStructure(council, groupId);
    return this.teamSettings(council, groupId);
  }

  /**
   * The people in the team's structure unit become its members: in the
   * operational structure, whoever holds a position in the unit; in any other
   * structure, whoever is placed in it. Only people with a sign-in can be
   * members. Members added by hand are left alone; members who came from the
   * structure and have left the unit are taken off.
   */
  async syncFromStructure(council: string, groupId: string) {
    const [g] = await this.tenant.query<any>(council,
      `SELECT g.id, g.structure_unit_id, g.structure_sub_units, s.is_operational
         FROM property.sr_action_group g JOIN property.org_unit u ON u.id=g.structure_unit_id JOIN property.org_structure s ON s.id=u.structure_id
        WHERE g.id=$1`, [groupId]);
    if (!g) return { synced: false, members: 0 };
    const units = g.structure_sub_units
      ? `SELECT d.id FROM property.org_unit_descendants($2) d`
      : `SELECT $2::uuid AS id`;
    const people = await this.tenant.query<any>(council,
      g.is_operational
        ? `SELECT DISTINCT e.app_user_id AS user_id FROM property.position p JOIN property.employee e ON e.position_id=p.id AND e.status <> 'terminated'
            JOIN platform.app_user u ON u.id=e.app_user_id AND u.is_active WHERE p.is_active AND p.org_unit_id IN (${units}) AND $1::uuid IS NOT NULL`
        : `SELECT DISTINCT e.app_user_id AS user_id FROM property.org_placement pl JOIN property.employee e ON e.id=pl.employee_id AND e.status <> 'terminated'
            JOIN platform.app_user u ON u.id=e.app_user_id AND u.is_active
           WHERE pl.org_unit_id IN (${units}) AND (pl.end_date IS NULL OR pl.end_date >= current_date) AND pl.start_date <= current_date AND $1::uuid IS NOT NULL`,
      [groupId, g.structure_unit_id]);
    const ids = people.map((p: any) => p.user_id).filter(Boolean);
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(`DELETE FROM property.sr_action_group_member WHERE group_id=$1 AND source='structure' AND NOT (user_id = ANY($2::uuid[]))`, [groupId, ids]);
      for (const uid of ids) await c.query(
        `INSERT INTO property.sr_action_group_member (group_id, user_id, is_active, source) VALUES ($1,$2,true,'structure')
         ON CONFLICT (group_id, user_id) DO UPDATE SET is_active=true`, [groupId, uid]);
      await c.query(`UPDATE property.sr_action_group SET structure_synced_at=now() WHERE id=$1`, [groupId]);
    });
    return { synced: true, members: ids.length };
  }

  /** Every team linked to a structure, kept up to date (the maintenance tick, and after a placement changes). */
  async syncAll(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT id FROM property.sr_action_group WHERE structure_unit_id IS NOT NULL`).catch(() => [] as any[]);
    for (const r of rows) await this.syncFromStructure(council, r.id).catch(() => undefined);
    return { teams: rows.length };
  }



  /** The members a request may go to now, with why the others were skipped. */
  /* Build 41: an IT team's members need the IT permission instead (itsm.edit); the rules for
     leave and acting cover are the same, so there is one place they are written. */
  async eligibleMembers(c: any, groupId: string, exclude: string[] = [], permission = 'requests.edit') {
    const rows = (await c.query(
      `SELECT m.user_id, u.display_name, u.email, platform.user_permissions(u.id, r.permissions) AS perms,
              EXISTS (SELECT 1 FROM property.employee e WHERE e.app_user_id=m.user_id AND e.acting_employee_id IS NOT NULL AND (e.acting_from IS NOT NULL OR e.acting_to IS NOT NULL)
                       AND current_date BETWEEN COALESCE(e.acting_from, '-infinity'::date) AND COALESCE(e.acting_to, 'infinity'::date)) AS unavailable,
              EXISTS (SELECT 1 FROM property.leave_request lr JOIN property.employee e ON e.id=lr.employee_id
                       WHERE e.app_user_id=m.user_id AND lr.status IN ('approved','taken') AND current_date BETWEEN lr.start_date AND lr.end_date) AS on_leave
         FROM property.sr_action_group_member m JOIN platform.app_user u ON u.id=m.user_id LEFT JOIN platform.app_role r ON r.id=u.role_id
        WHERE m.group_id=$1 AND m.is_active AND COALESCE(u.is_active, true) ORDER BY u.display_name, m.user_id`, [groupId])).rows;
    const skipped: string[] = [];
    const ok = rows.filter((r: any) => {
      if (exclude.includes(r.user_id)) { skipped.push(`${r.display_name} (rejected it)`); return false; }
      if (r.on_leave) { skipped.push(`${r.display_name} (on leave)`); return false; }
      if (r.unavailable) { skipped.push(`${r.display_name} (away, with a colleague acting)`); return false; }
      if (!hasPermission(Array.isArray(r.perms) ? r.perms : [], permission)) { skipped.push(`${r.display_name} (${permission === 'requests.edit' ? 'cannot work requests' : 'cannot work IT records'})`); return false; }
      return true;
    });
    return { ok, skipped };
  }

  /**
   * Give a request to a team member by the team's method. Does nothing for the
   * queue method, for a request that already has an officer, or when nobody is
   * available (the request stays in the queue, and the history says why).
   */
  async autoAssign(c: any, requestId: string, groupId: string | null, opts: { exclude?: string[]; force?: boolean } = {}) {
    if (!groupId) return null;
    const g = (await c.query(`SELECT id, name, assignment_method, weight_by_priority, last_assigned_user_id FROM property.sr_action_group WHERE id=$1`, [groupId])).rows[0];
    if (!g || g.assignment_method === 'queue') return null;
    const sr = (await c.query(`SELECT officer_user_id, is_draft, finalised_date FROM property.service_request WHERE id=$1`, [requestId])).rows[0];
    if (!sr || sr.is_draft || sr.finalised_date || (sr.officer_user_id && !opts.force)) return null;
    const { ok, skipped } = await this.eligibleMembers(c, groupId, opts.exclude || []);
    if (!ok.length) {
      await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by, kind, detail) SELECT $1, status_id, status_id, $2, NULL, 'assign', $3::jsonb FROM property.service_request WHERE id=$1`,
        [requestId, `Left in the ${g.name} queue: no member is available${skipped.length ? ` (${skipped.join(', ')})` : ''}`, JSON.stringify({ method: g.assignment_method, skipped })]);
      return null;
    }
    let pick: any;
    if (g.assignment_method === 'round_robin') {
      const i = ok.findIndex((m: any) => m.user_id === g.last_assigned_user_id);
      // The next one in turn after the last assigned; when that person is not eligible now, the order still moves on from where they sit.
      if (i >= 0) pick = ok[(i + 1) % ok.length];
      else {
        const all = (await c.query(`SELECT m.user_id FROM property.sr_action_group_member m JOIN platform.app_user u ON u.id=m.user_id WHERE m.group_id=$1 ORDER BY u.display_name, m.user_id`, [groupId])).rows.map((r: any) => r.user_id);
        const lastAt = all.indexOf(g.last_assigned_user_id);
        pick = ok.find((m: any) => all.indexOf(m.user_id) > lastAt) || ok[0];
      }
    } else {
      const loads = new Map<string, number>((await c.query(
        `SELECT officer_user_id AS u, priority, count(*)::int AS n FROM property.service_request
          WHERE officer_user_id = ANY($1::uuid[]) AND finalised_date IS NULL AND deleted_at IS NULL AND NOT is_draft GROUP BY 1,2`, [ok.map((m: any) => m.user_id)])).rows
        .reduce((acc: Array<[string, number]>, r: any) => { acc.push([r.u + '|' + r.priority, r.n]); return acc; }, []));
      const load = (u: string) => Array.from(loads.entries()).filter(([k]) => k.startsWith(u + '|')).reduce((s, [k, n]) => s + n * (g.weight_by_priority ? (WEIGHT[k.split('|')[1]] || 2) : 1), 0);
      pick = ok.slice().sort((a: any, b: any) => load(a.user_id) - load(b.user_id) || String(a.display_name).localeCompare(String(b.display_name)))[0];
    }
    await c.query(`UPDATE property.service_request SET officer_user_id=$2, officer_name=$3, officer_email=$4, assigned_by_method=$5 WHERE id=$1`,
      [requestId, pick.user_id, pick.display_name, pick.email, g.assignment_method]);
    await c.query(`UPDATE property.sr_action_group SET last_assigned_user_id=$2 WHERE id=$1`, [groupId, pick.user_id]);
    await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by, kind, detail) SELECT $1, status_id, status_id, $2, NULL, 'assign', $3::jsonb FROM property.service_request WHERE id=$1`,
      [requestId, `Assigned to ${pick.display_name} by ${METHOD_LABEL[g.assignment_method]} in ${g.name}${skipped.length ? `, skipping ${skipped.join(', ')}` : ''}`,
        JSON.stringify({ method: g.assignment_method, team: g.name, userId: pick.user_id, skipped })]);
    return { userId: pick.user_id, name: pick.display_name, method: g.assignment_method };
  }

  // ---- 8. Rejecting an assignment ----------------------------------------------
  async rejectionReasons(council: string, all = false) {
    return this.tenant.query(council, `SELECT id, code, label, is_active AS "isActive", sort_order AS "sortOrder" FROM property.sr_rejection_reason ${all ? '' : 'WHERE is_active'} ORDER BY sort_order, label`);
  }
  async saveRejectionReason(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 30);
    const label = String(dto?.label || '').trim().slice(0, 120);
    if (!code || !label) throw new BadRequestException('A reason needs a code and the words staff choose.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.sr_rejection_reason (code, label, is_active, sort_order, updated_by) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (code) DO UPDATE SET label=EXCLUDED.label, is_active=EXCLUDED.is_active, sort_order=EXCLUDED.sort_order, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [code, label, dto?.isActive !== false, Number(dto?.sortOrder) || 100, user]));
    return this.rejectionReasons(council, true);
  }

  async rejectAssignment(council: string, user: string | null, id: string, dto: any) {
    if (!UUID.test(String(id))) throw new NotFoundException('Service request not found');
    const res = await this.tenant.withUser(council, user, async (c) => {
      const sr = (await c.query(`SELECT sr.id, sr.reference_number, sr.officer_user_id, sr.action_group_id, sr.finalised_date, g.name AS team, g.rejection_return, g.leader_user_id
                                   FROM property.service_request sr LEFT JOIN property.sr_action_group g ON g.id=sr.action_group_id WHERE sr.id=$1`, [id])).rows[0];
      if (!sr) throw new NotFoundException('Service request not found');
      if (sr.officer_user_id !== user) throw new BadRequestException('Only the officer a request is assigned to can reject it.');
      if (sr.finalised_date) throw new BadRequestException('A finalised request cannot be rejected.');
      const reason = (await c.query(`SELECT code, label FROM property.sr_rejection_reason WHERE code=$1 AND is_active`, [String(dto?.reasonCode || '')])).rows[0];
      if (!reason) throw new BadRequestException('Choose a reason for rejecting the request.');
      const text = String(dto?.reason || '').trim().slice(0, 1000);
      if (reason.code === 'OTHER' && !text) throw new BadRequestException('Say why, in your own words, when the reason is Other.');
      const toLeader = sr.rejection_return === 'leader' && sr.leader_user_id && sr.leader_user_id !== user;
      let leaderName: string | null = null, leaderEmail: string | null = null;
      if (sr.leader_user_id) { const l = (await c.query(`SELECT display_name, email FROM platform.app_user WHERE id=$1`, [sr.leader_user_id])).rows[0]; leaderName = l?.display_name || null; leaderEmail = l?.email || null; }
      await c.query(`UPDATE property.service_request SET officer_user_id=$2, officer_name=$3, officer_email=$4, assigned_by_method=NULL, updated_by=$5 WHERE id=$1`,
        [id, toLeader ? sr.leader_user_id : null, toLeader ? leaderName : null, toLeader ? leaderEmail : null, user]);
      const me = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0]?.display_name || 'The officer';
      await c.query(`INSERT INTO property.sr_assignment_rejection (request_id, user_id, action_group_id, reason_code, reason_text, returned_to) VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, user, sr.action_group_id, reason.code, text || null, toLeader ? 'leader' : 'queue']);
      await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by, kind, detail) SELECT $1, status_id, status_id, $2, $3, 'reject', $4::jsonb FROM property.service_request WHERE id=$1`,
        [id, `${me} rejected the assignment: ${reason.label}${text ? `. ${text}` : ''}. Returned to ${toLeader ? `the team leader, ${leaderName}` : `the ${sr.team || 'team'} queue`}.`, user,
          JSON.stringify({ reasonCode: reason.code, reason: text || null, returnedTo: toLeader ? 'leader' : 'queue' })]);
      if (sr.leader_user_id) {
        await c.query(`INSERT INTO property.staff_notification (user_id, kind, title, body, link_kind, link_id) VALUES ($1,'assignment_rejected',$2,$3,'service_request',$4)`,
          [sr.leader_user_id, `${sr.reference_number} was rejected by ${me}`, `${reason.label}${text ? `: ${text}` : ''}. ${toLeader ? 'It has been assigned to you.' : `It is back in the ${sr.team || 'team'} queue.`}`, id]);
      }
      return { reference: sr.reference_number, leaderUserId: sr.leader_user_id, leaderEmail, me, reason: reason.label, text, toLeader, team: sr.team };
    });
    // Told outside the transaction: a failed push or email never undoes the rejection.
    if (res.leaderUserId) {
      const title = `${res.reference} was rejected by ${res.me}`;
      const body = `${res.reason}${res.text ? `: ${res.text}` : ''}. ${res.toLeader ? 'It has been assigned to you.' : `It is back in the ${res.team || 'team'} queue.`}`;
      await this.push?.sendToUser(council, res.leaderUserId, { v: 1, title, body, url: `/#/sr/${id}` } as any).catch(() => undefined);
      if (res.leaderEmail) await this.email?.sendQueued(council, { to: res.leaderEmail, subject: title, html: `<p>${esc(body)}</p>` }, { logComms: false, dedupeKey: `sr-reject:${id}:${Date.now()}` }).catch(() => undefined);
    }
    return { ok: true, returnedTo: res.toLeader ? 'leader' : 'queue' };
  }

  async rejectionReport(council: string, opts: { from?: string; to?: string } = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT COALESCE(u.display_name, 'Unknown') AS officer, x.reason_code AS "reasonCode", COALESCE(r.label, x.reason_code) AS reason, count(*)::int AS rejections
         FROM property.sr_assignment_rejection x LEFT JOIN platform.app_user u ON u.id=x.user_id LEFT JOIN property.sr_rejection_reason r ON r.code=x.reason_code
        WHERE ($1::date IS NULL OR x.created_at::date >= $1) AND ($2::date IS NULL OR x.created_at::date <= $2)
        GROUP BY 1,2,3 ORDER BY 4 DESC, 1`, [opts.from || null, opts.to || null]);
    return rows;
  }

  // ---- 9. Zones and routing ----------------------------------------------------------
  async layers(council: string) {
    return this.tenant.query(council, `SELECT id, code, name, kind, source, source_url AS "sourceUrl", name_field AS "nameField", loaded_at AS "loadedAt", feature_count AS "featureCount" FROM property.sr_zone_layer ORDER BY name`);
  }
  async zones(council: string, layerId: string) {
    return this.tenant.query(council, `SELECT id, name FROM property.sr_zone WHERE layer_id=$1 ORDER BY name`, [layerId]);
  }

  /** Load a layer from GeoJSON (a FeatureCollection), or from an ArcGIS layer URL. */
  async loadLayer(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 30);
    const name = String(dto?.name || '').trim().slice(0, 120);
    const kind = dto?.kind === 'ward' ? 'ward' : 'zone';
    const nameField = String(dto?.nameField || 'name').trim();
    if (!code || !name) throw new BadRequestException('A layer needs a code and a name.');
    let fc: any = dto?.geojson;
    let source = 'geojson';
    /* ArcGIS is reached through the council's GIS Layers register (with its
       stored token), not a second connection of its own. */
    if (!fc && dto?.gisLayerKey) {
      if (!this.gis) throw new BadRequestException('The GIS layers are not available on this server.');
      source = 'gis';
      try { fc = { type: 'FeatureCollection', features: (await this.gis.allFeaturesOf(council, String(dto.gisLayerKey))).features }; }
      catch (e: any) { throw new BadRequestException(`The GIS layer could not be read (${String(e?.message || e)}). Check it under GIS Layers, or load the areas as a GeoJSON file.`); }
    }
    if (typeof fc === 'string') { try { fc = JSON.parse(fc); } catch { throw new BadRequestException('That is not a GeoJSON file.'); } }
    const feats: any[] = fc?.type === 'FeatureCollection' ? fc.features || [] : fc?.type === 'Feature' ? [fc] : [];
    const polys = feats.filter((f) => f?.geometry && ['Polygon', 'MultiPolygon'].includes(f.geometry.type));
    if (!polys.length) throw new BadRequestException('The layer has no polygon areas to route by.');
    const bbox = (g: any) => {
      let a = Infinity, b = Infinity, cc = -Infinity, d = -Infinity;
      const walk = (x: any) => { if (typeof x?.[0] === 'number') { a = Math.min(a, x[0]); b = Math.min(b, x[1]); cc = Math.max(cc, x[0]); d = Math.max(d, x[1]); } else (x || []).forEach(walk); };
      walk(g.coordinates); return [a, b, cc, d];
    };
    const layer = await this.tenant.withUser(council, user, async (c) => {
      const l = (await c.query(
        `INSERT INTO property.sr_zone_layer (code, name, kind, source, source_url, name_field, loaded_at, feature_count, updated_by) VALUES ($1,$2,$3,$4,$5,$6,now(),$7,$8)
         ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, kind=EXCLUDED.kind, source=EXCLUDED.source, source_url=EXCLUDED.source_url, name_field=EXCLUDED.name_field,
           loaded_at=now(), feature_count=EXCLUDED.feature_count, updated_by=EXCLUDED.updated_by RETURNING id`,
        [code, name, kind, source, source === 'gis' ? String(dto.gisLayerKey) : null, nameField, polys.length, user])).rows[0];
      await c.query(`DELETE FROM property.sr_zone WHERE layer_id=$1`, [l.id]);
      let i = 0;
      for (const f of polys) {
        i++;
        const zn = String(f.properties?.[nameField] ?? f.properties?.name ?? f.properties?.NAME ?? `Area ${i}`).slice(0, 120);
        const [a, b, cc, d] = bbox(f.geometry);
        await c.query(`INSERT INTO property.sr_zone (layer_id, name, geometry, min_x, min_y, max_x, max_y) VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7)`, [l.id, zn, JSON.stringify(f.geometry), a, b, cc, d]);
      }
      return l.id;
    });
    return { id: layer, code, features: polys.length };
  }

  async rules(council: string, typeId: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.match_kind AS "matchKind", r.layer_id AS "layerId", l.name AS layer, r.match_value AS "matchValue", r.action_group_id AS "actionGroupId", g.name AS team,
              r.officer_user_id AS "officerUserId", u.display_name AS officer, r.rule_order AS "ruleOrder", r.is_active AS "isActive"
         FROM property.sr_routing_rule r LEFT JOIN property.sr_zone_layer l ON l.id=r.layer_id LEFT JOIN property.sr_action_group g ON g.id=r.action_group_id
         LEFT JOIN platform.app_user u ON u.id=r.officer_user_id WHERE r.type_id=$1 ORDER BY r.rule_order, r.match_value`, [typeId]);
  }

  /** Replace a request type's routing table. */
  async saveRules(council: string, user: string | null, typeId: string, list: any[]) {
    if (!UUID.test(String(typeId))) throw new NotFoundException('Request type not found');
    const rows = (Array.isArray(list) ? list : []).map((r, i) => ({
      matchKind: ['suburb', 'ward', 'zone'].includes(r?.matchKind) ? r.matchKind : null, layerId: r?.layerId || null, matchValue: String(r?.matchValue || '').trim(),
      actionGroupId: r?.actionGroupId || null, officerUserId: r?.officerUserId || null, ruleOrder: Number(r?.ruleOrder) || (i + 1) * 10, isActive: r?.isActive !== false }));
    for (const [i, r] of rows.entries()) {
      if (!r.matchKind) throw new BadRequestException(`Row ${i + 1}: match by suburb, ward or zone.`);
      if (!r.matchValue) throw new BadRequestException(`Row ${i + 1}: say which ${r.matchKind} it matches.`);
      if (r.matchKind !== 'suburb' && !r.layerId) throw new BadRequestException(`Row ${i + 1}: choose the layer the ${r.matchKind} comes from.`);
      if (!r.actionGroupId && !r.officerUserId) throw new BadRequestException(`Row ${i + 1}: send it to a team or an officer.`);
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.sr_routing_rule WHERE type_id=$1`, [typeId]);
      for (const r of rows) await c.query(
        `INSERT INTO property.sr_routing_rule (type_id, match_kind, layer_id, match_value, action_group_id, officer_user_id, rule_order, is_active, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [typeId, r.matchKind, r.matchKind === 'suburb' ? null : r.layerId, r.matchValue, r.actionGroupId, r.officerUserId, r.ruleOrder, r.isActive, user]);
    });
    return this.rules(council, typeId);
  }

  /** Item 9: where a request should go, and the reason in words. */
  async routeIn(c: any, requestId: string, typeId?: string | null) {
    const sr = (await c.query(`SELECT sr.type_id, sr.latitude, sr.longitude, sr.property_id, t.action_group_id AS type_team, tg.name AS type_team_name
                                 FROM property.service_request sr LEFT JOIN property.sr_request_type t ON t.id=COALESCE($2::uuid, sr.type_id)
                                 LEFT JOIN property.sr_action_group tg ON tg.id=t.action_group_id WHERE sr.id=$1`, [requestId, typeId || null])).rows[0];
    if (!sr) return null;
    const rules = (await c.query(
      `SELECT r.*, g.name AS team, u.display_name AS officer FROM property.sr_routing_rule r LEFT JOIN property.sr_action_group g ON g.id=r.action_group_id
         LEFT JOIN platform.app_user u ON u.id=r.officer_user_id WHERE r.type_id=$1 AND r.is_active ORDER BY r.rule_order`, [typeId || sr.type_id])).rows;
    if (!rules.length) return null;
    const facts = await this.engine.factsFor(c, requestId);
    const zones = facts.zones as Array<{ name: string; kind: string; layerId: string }>;
    for (const r of rules) {
      const v = String(r.match_value).trim().toLowerCase();
      const hit = r.match_kind === 'suburb' ? String(facts.suburb || '').toLowerCase() === v
        : zones.some((z) => z.layerId === r.layer_id && z.name.toLowerCase() === v);
      if (hit) {
        const where = r.match_kind === 'suburb' ? `the suburb is ${facts.suburb}` : `it is in the ${r.match_kind} ${r.match_value}`;
        return { actionGroupId: r.action_group_id, officerUserId: r.officer_user_id, officer: r.officer, matched: true,
          reason: `Routed to ${r.officer || r.team} because ${where}.` };
      }
    }
    return { actionGroupId: sr.type_team, officerUserId: null, officer: null, matched: false,
      reason: sr.type_team ? `No routing rule matched this location, so it goes to the request type's own team, ${sr.type_team_name}.` : 'No routing rule matched this location, and the request type has no team set.' };
  }

  /** Apply routing to a request that has just been lodged, then the team's assignment method. */
  async applyOnLodge(c: any, requestId: string) {
    const route = await this.routeIn(c, requestId);
    if (route) {
      let officerName: string | null = null, officerEmail: string | null = null;
      if (route.officerUserId) { const u = (await c.query(`SELECT display_name, email FROM platform.app_user WHERE id=$1`, [route.officerUserId])).rows[0]; officerName = u?.display_name || null; officerEmail = u?.email || null; }
      await c.query(
        `UPDATE property.service_request SET action_group_id=COALESCE($2, action_group_id), routing_reason=$3,
                officer_user_id=COALESCE($4, officer_user_id), officer_name=CASE WHEN $4::uuid IS NULL THEN officer_name ELSE $5 END,
                officer_email=CASE WHEN $4::uuid IS NULL THEN officer_email ELSE $6 END WHERE id=$1`,
        [requestId, route.actionGroupId, route.reason, route.officerUserId, officerName, officerEmail]);
      await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by, kind, detail) SELECT $1, status_id, status_id, $2, NULL, 'route', $3::jsonb FROM property.service_request WHERE id=$1`,
        [requestId, route.reason, JSON.stringify({ matched: route.matched })]);
    }
    const g = (await c.query(`SELECT action_group_id FROM property.service_request WHERE id=$1`, [requestId])).rows[0]?.action_group_id;
    await this.autoAssign(c, requestId, g);
    await this.toResponsibleOfficer(c, requestId);
    return route;
  }

  /**
   * Build 48 (Changes v12): a request that nobody has after routing and the
   * team's method goes to its type's Responsible Officer, so it always has an
   * officer and the Officer column says who. The team can still take it from
   * them (Assign to me, Reallocate).
   */
  async toResponsibleOfficer(c: any, requestId: string) {
    const r = (await c.query(
      `SELECT sr.officer_user_id, t.name AS type_name, u.id AS uid, u.display_name, u.email
         FROM property.service_request sr JOIN property.sr_request_type t ON t.id=sr.type_id
         JOIN platform.app_user u ON u.id=t.responsible_officer_user_id AND u.is_active
        WHERE sr.id=$1 AND sr.is_draft=false`, [requestId])).rows[0];
    if (!r || r.officer_user_id) return null;
    await c.query(`UPDATE property.service_request SET officer_user_id=$2, officer_name=$3, officer_email=$4, assigned_by_method='responsible_officer' WHERE id=$1 AND officer_user_id IS NULL`,
      [requestId, r.uid, r.display_name, r.email]);
    await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by, kind, detail) SELECT $1, status_id, status_id, $2, NULL, 'assign', $3::jsonb FROM property.service_request WHERE id=$1`,
      [requestId, `Allocated to ${r.display_name}, the Responsible Officer for ${r.type_name}, because no one in the team had it.`, JSON.stringify({ method: 'responsible_officer', userId: r.uid })]);
    return { userId: r.uid, name: r.display_name };
  }

  /** Point-in-zone, for the triage queue's suggestion. */
  async routeFor(council: string, requestId: string, typeId?: string | null) {
    return this.tenant.withUser(council, null, (c) => this.routeIn(c, requestId, typeId));
  }

  // ---- Staff notifications (the in-app inbox) ---------------------------------------
  async myNotifications(council: string, user: string | null) {
    return this.tenant.query(council,
      `SELECT id, kind, title, body, link_kind AS "linkKind", link_id AS "linkId", created_at AS "createdAt", read_at AS "readAt"
         FROM property.staff_notification WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`, [user]);
  }
  async markRead(council: string, user: string | null, id: string | 'all') {
    await this.tenant.withUser(council, user, (c) => id === 'all'
      ? c.query(`UPDATE property.staff_notification SET read_at=now() WHERE user_id=$1 AND read_at IS NULL`, [user])
      : c.query(`UPDATE property.staff_notification SET read_at=now() WHERE user_id=$1 AND id=$2`, [user, id]));
    return { ok: true };
  }
}

function esc(s: any) { return String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]); }
void pointInGeometry;
