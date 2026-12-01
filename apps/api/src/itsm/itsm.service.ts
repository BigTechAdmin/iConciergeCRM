import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { EmailService } from '../email/email.service';
import { PushService } from '../push/push.service';
import { LowcodeService } from '../lowcode/lowcode.service';
import { SrAssignmentService } from '../servicerequests/sr-assignment.service';
import { hasPermission } from '../auth/auth.decorators';
import { Actor, LEVEL_LABEL, PRIORITY_LABEL, RecordType, RELATIONSHIPS, TYPE_META, UUID, level, recordType, text, uuidOrNull } from './itsm.shared';

/* =============================================================================
 * IT SERVICE MANAGEMENT: the records (build 41; ITSM-01, 02, 03, 05, 06)
 *
 * Incidents, service requests, problems, changes and releases, one table with a
 * record type. What it reuses rather than copies:
 *   - IT teams are rows of the council's team register (sr_action_group, domain
 *     'itsm'), so round robin, fewest open, approved leave and acting cover are
 *     the same rules the council's request teams use (SrAssignmentService).
 *   - Service levels come from the business-hours calendars and sla_due() of the
 *     council's service level engine, with public holidays from its register.
 *   - Breach reasons are the council's one breach reason list, and whether one is
 *     required is the council's one setting for it.
 *   - Catalogue questions are Form Builder screens, validated and stored by the
 *     Form Builder's own submit.
 *   - Knowledge articles are the knowledge base's own, with a type and a link.
 *   - Staff are told through the staff notifications, push and email.
 *
 * WHO MAY SEE WHAT. Anybody signed in may log an incident, order from the
 * catalogue and follow their own records (My Workspace). Agents hold itsm.view
 * (and itsm.edit to work records). Internal notes are never shown to a
 * requester who is not an agent.
 * ===========================================================================*/

const OPEN_PREDICATE = `NOT EXISTS (SELECT 1 FROM property.itsm_status s WHERE s.record_type = r.record_type AND s.code = r.status_code AND (s.is_final OR s.is_resolved))`;

@Injectable()
export class ItsmService implements OnModuleInit {
  private readonly log = new Logger('Itsm');
  constructor(
    private readonly tenant: TenantService,
    private readonly assignment: SrAssignmentService,
    @Optional() private readonly maintenance?: MaintenanceService,
    @Optional() private readonly email?: EmailService,
    @Optional() private readonly push?: PushService,
    @Optional() private readonly lowcode?: LowcodeService,
  ) {}

  onModuleInit() {
    this.maintenance?.onCouncilTick('itsm.sweep', async (council) => { await this.sweep(council); });
  }

  // ===========================================================================
  //  Helpers
  // ===========================================================================
  private can(a: Actor, p: string) { return hasPermission(a?.permissions || [], p); }
  private agent(a: Actor) { return this.can(a, 'itsm.view'); }
  private needEdit(a: Actor) { if (!this.can(a, 'itsm.edit')) throw new ForbiddenException('Working IT records needs the IT Service Management edit permission.'); }

  private async settings(c: PoolClient | null, council?: string) {
    const sql = `SELECT calendar_id, priority_matrix, auto_close_days, cab_rule, provisioning_mode FROM property.itsm_settings WHERE id=1`;
    const row = c ? (await c.query(sql)).rows[0] : (await this.tenant.query<any>(council!, sql))[0];
    return row || { calendar_id: null, priority_matrix: {}, auto_close_days: 5, cab_rule: 'all', provisioning_mode: 'manual' };
  }

  priorityOf(matrix: any, impact: number, urgency: number): number {
    const p = Number(matrix?.[`${impact}-${urgency}`]);
    return [1, 2, 3, 4].includes(p) ? p : Math.min(4, Math.max(1, Math.round((impact + urgency) / 2) + (impact + urgency > 4 ? 1 : 0)));
  }

  private async history(c: PoolClient, recordId: string, kind: string, note: string, user: string | null, detail?: any) {
    await c.query(`INSERT INTO property.itsm_history (record_id, kind, note, detail, created_by) VALUES ($1,$2,$3,$4::jsonb,$5)`,
      [recordId, kind, note.slice(0, 2000), detail ? JSON.stringify(detail) : null, user]);
  }

  /** Staff notification, push and email to one member of staff (requesters are staff too). */
  async tell(council: string, c: PoolClient, userId: string | null, title: string, body: string, recordId: string) {
    if (!userId) return;
    await c.query(`INSERT INTO property.staff_notification (user_id, kind, title, body, link_kind, link_id) VALUES ($1,'itsm',$2,$3,'itsm_record',$4)`,
      [userId, title.slice(0, 200), body.slice(0, 1000), recordId]);
    const u = (await c.query(`SELECT email, display_name FROM platform.app_user WHERE id=$1`, [userId])).rows[0];
    setImmediate(() => {
      void this.push?.sendToUser(council, userId, { v: 1, title, body, url: '/' } as any).catch(() => undefined);
      if (u?.email && /@/.test(u.email)) {
        void this.email?.send(council, { to: u.email, subject: title, html: `<p>${esc(body)}</p><p>Open iConciergeCRM to see the record.</p>`, text: `${body}\n\nOpen iConciergeCRM to see the record.` }, { userId: null })
          .catch(() => undefined);
      }
    });
  }

  private async usersWith(c: PoolClient, permission: string): Promise<string[]> {
    const rows = (await c.query(
      `SELECT u.id, platform.user_permissions(u.id, r.permissions) AS perms FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id
        WHERE COALESCE(u.is_active, true)`)).rows;
    return rows.filter((r: any) => hasPermission(Array.isArray(r.perms) ? r.perms : [], permission)).map((r: any) => r.id);
  }

  private async lineManagerOf(c: PoolClient, userId: string | null): Promise<string | null> {
    if (!userId) return null;
    const r = (await c.query(
      `SELECT boss.app_user_id AS id
         FROM property.employee e
         JOIN property.position p ON p.id = e.position_id
         JOIN property.employee boss ON boss.position_id = p.reports_to_id AND boss.app_user_id IS NOT NULL
              AND COALESCE(boss.status, 'active') NOT IN ('terminated','inactive') AND (boss.termination_date IS NULL OR boss.termination_date >= current_date)
        WHERE e.app_user_id = $1 LIMIT 1`, [userId])).rows[0];
    return r?.id || null;
  }

  /** Who is acting for `userId` today (the Acting details in My Workspace), if anyone. */
  private async actingFor(c: PoolClient, userId: string): Promise<string | null> {
    const r = (await c.query(
      `SELECT a.app_user_id AS id FROM property.employee e JOIN property.employee a ON a.id = e.acting_employee_id
        WHERE e.app_user_id = $1 AND current_date BETWEEN COALESCE(e.acting_from, '-infinity'::date) AND COALESCE(e.acting_to, 'infinity'::date)
          AND a.app_user_id IS NOT NULL LIMIT 1`, [userId])).rows[0];
    return r?.id || null;
  }

  private async slaPolicy(c: PoolClient, type: string, priority: number) {
    return (await c.query(`SELECT * FROM property.itsm_sla_policy WHERE record_type=$1 AND priority=$2 AND is_active`, [type, priority])).rows[0] || null;
  }

  /** Response and resolution due from the council's business-hours calendar (sla_due, 0441). */
  private async targets(c: PoolClient, type: string, priority: number, start: string | Date, cal: string | null) {
    const p = await this.slaPolicy(c, type, priority);
    if (!p) return { response: null, resolution: null };
    const r = (await c.query(
      `SELECT CASE WHEN $2::numeric IS NULL THEN NULL ELSE property.sla_due($1::timestamptz, $2::numeric, $3, $6) END AS response,
              CASE WHEN $4::numeric IS NULL THEN NULL ELSE property.sla_due($1::timestamptz, $4::numeric, $5, $6) END AS resolution`,
      [start, p.response_amount, p.response_unit, p.resolution_amount, p.resolution_unit, cal])).rows[0];
    return { response: r.response, resolution: r.resolution };
  }

  private async status(c: PoolClient, type: string, code: string) {
    return (await c.query(`SELECT * FROM property.itsm_status WHERE record_type=$1 AND code=$2`, [type, code])).rows[0] || null;
  }

  private async load(c: PoolClient, id: string, lock = false) {
    if (!UUID.test(String(id))) throw new NotFoundException('There is no such IT record.');
    const r = (await c.query(`SELECT * FROM property.itsm_record WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
    if (!r) throw new NotFoundException('There is no such IT record.');
    return r;
  }

  /** May this person see the record? Agents see all; a requester sees their own; an approver (or whoever acts for them) sees what they are asked to approve. */
  private assertSee(a: Actor, r: any) {
    if (this.agent(a)) return;
    if (a?.id && (r.requester_user_id === a.id || r.affected_user_id === a.id)) return;
    throw new NotFoundException('There is no such IT record.');
  }
  private async canSee(c: PoolClient, a: Actor, r: any) {
    if (this.agent(a) || (a?.id && (r.requester_user_id === a.id || r.affected_user_id === a.id))) return;
    if (a?.id) {
      const ok = (await c.query(
        `SELECT 1 FROM property.itsm_approval ap WHERE ap.record_id=$1 AND (ap.approver_user_id=$2 OR ap.approver_user_id IN (
            SELECT e.app_user_id FROM property.employee e JOIN property.employee act ON act.id=e.acting_employee_id
             WHERE act.app_user_id=$2 AND current_date BETWEEN COALESCE(e.acting_from,'-infinity'::date) AND COALESCE(e.acting_to,'infinity'::date))) LIMIT 1`, [r.id, a.id])).rowCount;
      if (ok) return;
    }
    throw new NotFoundException('There is no such IT record.');
  }

  // ===========================================================================
  //  Routing: rules, then the category's team, then the service desk
  // ===========================================================================
  private async route(c: PoolClient, rec: { record_type: string; category_id: string | null; location: string | null; ciIds: string[] }) {
    const ci = rec.ciIds.length ? (await c.query(`SELECT id, class_id FROM property.itsm_ci WHERE id = ANY($1::uuid[])`, [rec.ciIds])).rows : [];
    const rules = (await c.query(`SELECT r.*, g.name AS group_name FROM property.itsm_routing_rule r JOIN property.sr_action_group g ON g.id=r.to_group_id
                                    WHERE r.is_active AND g.is_active ORDER BY r.sort_order, r.id`)).rows;
    for (const ru of rules) {
      if (ru.record_type && ru.record_type !== rec.record_type) continue;
      if (ru.category_id && ru.category_id !== rec.category_id) continue;
      if (ru.ci_id && !ci.some((x: any) => x.id === ru.ci_id)) continue;
      if (ru.ci_class_id && !ci.some((x: any) => x.class_id === ru.ci_class_id)) continue;
      if (ru.location_contains && !String(rec.location || '').toLowerCase().includes(String(ru.location_contains).toLowerCase())) continue;
      return { groupId: ru.to_group_id, priority: ru.set_priority ? Number(ru.set_priority) : null, reason: `Routing rule to ${ru.group_name}` };
    }
    if (rec.category_id) {
      const g = (await c.query(`SELECT g.id, g.name FROM property.itsm_category k JOIN property.sr_action_group g ON g.id=k.group_id WHERE k.id=$1 AND g.is_active`, [rec.category_id])).rows[0];
      if (g) return { groupId: g.id, priority: null, reason: `The category's team, ${g.name}` };
    }
    const d = (await c.query(`SELECT id, name FROM property.sr_action_group WHERE domain='itsm' AND is_active ORDER BY (code='IT_SERVICE_DESK') DESC, sort_order, name LIMIT 1`)).rows[0];
    return { groupId: d?.id || null, priority: null, reason: d ? `The default IT team, ${d.name}` : 'No IT team is set up' };
  }

  /** Give the record to a team member by the team's method (round robin or fewest open), skipping leave and acting cover. */
  private async autoAssign(c: PoolClient, recordId: string, groupId: string | null) {
    if (!groupId) return null;
    const g = (await c.query(`SELECT id, name, assignment_method, weight_by_priority, last_assigned_user_id FROM property.sr_action_group WHERE id=$1`, [groupId])).rows[0];
    if (!g || g.assignment_method === 'queue') return null;
    const { ok, skipped } = await this.assignment.eligibleMembers(c, groupId, [], 'itsm.edit');
    if (!ok.length) {
      await this.history(c, recordId, 'assign', `Left in the ${g.name} queue: no member is available${skipped.length ? ` (${skipped.join(', ')})` : ''}`, null, { method: g.assignment_method, skipped });
      return null;
    }
    let pick: any;
    if (g.assignment_method === 'round_robin') {
      const i = ok.findIndex((m: any) => m.user_id === g.last_assigned_user_id);
      pick = i >= 0 ? ok[(i + 1) % ok.length] : ok[0];
    } else {
      const loads = new Map<string, number>();
      for (const r of (await c.query(
        `SELECT assignee_user_id AS u, priority, count(*)::int AS n FROM property.itsm_record r WHERE assignee_user_id = ANY($1::uuid[]) AND ${OPEN_PREDICATE} GROUP BY 1,2`,
        [ok.map((m: any) => m.user_id)])).rows) {
        const w = g.weight_by_priority ? 5 - Number(r.priority) : 1;
        loads.set(r.u, (loads.get(r.u) || 0) + r.n * w);
      }
      pick = ok.slice().sort((a: any, b: any) => (loads.get(a.user_id) || 0) - (loads.get(b.user_id) || 0) || String(a.display_name).localeCompare(String(b.display_name)))[0];
    }
    await c.query(`UPDATE property.itsm_record SET assignee_user_id=$2, assigned_by_method=$3 WHERE id=$1`, [recordId, pick.user_id, g.assignment_method]);
    await c.query(`UPDATE property.sr_action_group SET last_assigned_user_id=$2 WHERE id=$1`, [groupId, pick.user_id]);
    const label = g.assignment_method === 'round_robin' ? 'round robin' : 'fewest open records';
    await this.history(c, recordId, 'assign', `Assigned to ${pick.display_name} by ${label} in ${g.name}${skipped.length ? `, skipping ${skipped.join(', ')}` : ''}`, null,
      { method: g.assignment_method, userId: pick.user_id, skipped });
    return pick.user_id as string;
  }

  // ===========================================================================
  //  Create
  // ===========================================================================
  async create(council: string, actor: Actor, dto: any, opts: { selfService?: boolean } = {}) {
    const type = recordType(dto?.recordType || 'incident');
    if (opts.selfService && type !== 'incident') throw new BadRequestException('From My Workspace you can log an incident or order from the catalogue.');
    if (!opts.selfService) this.needEdit(actor);
    if ((type === 'change' || type === 'release') && !this.can(actor, 'itsm.change') && !this.can(actor, 'itsm.admin')) {
      throw new ForbiddenException('Raising a change or a release needs the change manager permission.');
    }
    const title = text(dto?.title, 200);
    if (!title) throw new BadRequestException('Give the record a short title.');
    const impact = dto?.impact != null ? level(dto.impact, 'Impact') : 3;
    const urgency = dto?.urgency != null ? level(dto.urgency, 'Urgency') : 3;
    const ciIds: string[] = (Array.isArray(dto?.ciIds) ? dto.ciIds : []).filter((x: any) => UUID.test(String(x))).slice(0, 50);
    const res = await this.tenant.withUser(council, actor.id, async (c) => {
      const s = await this.settings(c);
      const meta = TYPE_META[type];
      const ref = (await c.query(`SELECT meta.next_ref($1, $2, 5) AS r`, [meta.seq, meta.prefix])).rows[0].r;
      const categoryId = uuidOrNull(dto?.categoryId, 'The category');
      const location = text(dto?.location, 300);
      const routed = await this.route(c, { record_type: type, category_id: categoryId, location, ciIds });
      const groupId = !opts.selfService && dto?.groupId ? uuidOrNull(dto.groupId, 'The team') : routed.groupId;
      const priority = routed.priority || this.priorityOf(s.priority_matrix, impact, urgency);
      const due = await this.targets(c, type, priority, new Date(), s.calendar_id);
      const requester = opts.selfService ? actor.id : (uuidOrNull(dto?.requesterUserId, 'The requester') || actor.id);
      const ins = await c.query(
        `INSERT INTO property.itsm_record (reference, record_type, title, description, requester_user_id, affected_user_id, category_id, impact, urgency, priority,
            group_id, status_code, channel, location, response_due, resolution_due, parent_id, is_major, supplier_id, catalogue_item_id, form_submission_id,
            change_type, risk, risk_assessment, implementation_plan, backout_plan, test_plan, window_start, window_end,
            planned_start, planned_end, workaround, root_cause, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34) RETURNING id`,
        [ref, type, title, text(dto?.description, 20000), requester, uuidOrNull(dto?.affectedUserId, 'The affected user') || requester, categoryId, impact, urgency, priority,
          groupId, meta.initial, opts.selfService ? 'self_service' : (['phone', 'email', 'walk_up', 'monitoring', 'staff', 'self_service'].includes(dto?.channel) ? dto.channel : 'staff'),
          location, type === 'change' || type === 'release' ? null : due.response, type === 'change' || type === 'release' ? null : due.resolution,
          uuidOrNull(dto?.parentId, 'The parent record'), dto?.isMajor === true, uuidOrNull(dto?.supplierId, 'The supplier'),
          uuidOrNull(dto?.catalogueItemId, 'The catalogue item'), uuidOrNull(dto?.formSubmissionId, 'The form answers'),
          type === 'change' ? (['standard', 'normal', 'emergency'].includes(dto?.changeType) ? dto.changeType : 'normal') : null,
          type === 'change' ? (['low', 'medium', 'high'].includes(dto?.risk) ? dto.risk : 'medium') : null,
          text(dto?.riskAssessment), text(dto?.implementationPlan), text(dto?.backoutPlan), text(dto?.testPlan),
          dto?.windowStart || null, dto?.windowEnd || null, dto?.plannedStart || null, dto?.plannedEnd || null,
          text(dto?.workaround), text(dto?.rootCause), actor.id]);
      const id = ins.rows[0].id;
      for (const ci of ciIds) await c.query(`INSERT INTO property.itsm_record_ci (record_id, ci_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, ci]);
      await this.history(c, id, 'created', `${meta.label} ${ref} logged${opts.selfService ? ' from My Workspace' : ''}. ${PRIORITY_LABEL[priority]} (impact ${LEVEL_LABEL[impact]}, urgency ${LEVEL_LABEL[urgency]}). ${routed.reason}.`, actor.id,
        { priority, impact, urgency, groupId, routing: routed.reason });
      if (dto?.assigneeUserId && !opts.selfService) {
        await c.query(`UPDATE property.itsm_record SET assignee_user_id=$2, assigned_by_method='manual' WHERE id=$1`, [id, uuidOrNull(dto.assigneeUserId, 'The assignee')]);
      } else if (type === 'incident' || type === 'problem') {
        const who = await this.autoAssign(c, id, groupId);
        // An incident given to somebody straight away is Assigned (a problem stays New until it is investigated).
        if (who && type === 'incident') await c.query(`UPDATE property.itsm_record SET status_code='assigned' WHERE id=$1 AND status_code='new'`, [id]);
      }
      await this.runTriggers(council, c, id, { status_code: [null, meta.initial], priority: [null, priority], group_id: [null, groupId], category_id: [null, categoryId] }, actor.id);
      return { id, reference: ref };
    });
    return this.get(council, actor, res.id);
  }

  // ===========================================================================
  //  Read
  // ===========================================================================
  /** The filters a list and a dashboard tile share, so a tile and its drill-down list always agree. */
  private where(q: any, params: any[]): string {
    const w: string[] = ['true'];
    const add = (sql: string, v: any) => { params.push(v); w.push(sql.replace('$?', `$${params.length}`)); };
    if (q.recordType) add(`r.record_type = $?`, recordType(q.recordType));
    if (q.status) add(`r.status_code = $?`, String(q.status));
    if (q.open === 'true' || q.open === true) w.push(OPEN_PREDICATE);
    if (q.closed === 'true' || q.closed === true) w.push(`NOT (${OPEN_PREDICATE})`);
    if (q.priority) add(`r.priority = $?`, Number(q.priority));
    if (q.groupId) add(`r.group_id = $?`, uuidOrNull(q.groupId, 'The team'));
    if (q.assigneeUserId) add(`r.assignee_user_id = $?`, uuidOrNull(q.assigneeUserId, 'The assignee'));
    if (q.unassigned === 'true') w.push(`r.assignee_user_id IS NULL`);
    if (q.categoryId) add(`r.category_id = $?`, uuidOrNull(q.categoryId, 'The category'));
    if (q.breached === 'true') w.push(`(r.response_breached OR r.resolution_breached)`);
    if (q.breachReason) add(`r.breach_reason_code = $?`, String(q.breachReason));
    if (q.reopened === 'true') w.push(`r.reopen_count > 0`);
    if (q.major === 'true') w.push(`r.is_major`);
    if (q.parentId) add(`r.parent_id = $?`, uuidOrNull(q.parentId, 'The parent'));
    if (q.ciId) add(`EXISTS (SELECT 1 FROM property.itsm_record_ci x WHERE x.record_id = r.id AND x.ci_id = $?)`, uuidOrNull(q.ciId, 'The configuration item'));
    if (q.supplierId) add(`r.supplier_id = $?`, uuidOrNull(q.supplierId, 'The supplier'));
    if (q.createdFrom) add(`r.created_at >= $?::date`, String(q.createdFrom));
    if (q.createdTo) add(`r.created_at < ($?::date + 1)`, String(q.createdTo));
    if (q.ageMin != null && q.ageMin !== '') add(`r.created_at <= now() - make_interval(days => $?::int)`, Number(q.ageMin));
    if (q.ageMax != null && q.ageMax !== '') add(`r.created_at > now() - make_interval(days => $?::int)`, Number(q.ageMax));
    if (q.pirOutcome) add(`r.pir_outcome = $?`, String(q.pirOutcome));
    if (q.risk) add(`r.risk = $?`, String(q.risk));
    if (q.search) {
      params.push(`%${String(q.search).trim().slice(0, 100)}%`);
      w.push(`(r.reference ILIKE $${params.length} OR r.title ILIKE $${params.length} OR r.description ILIKE $${params.length} OR r.resolution_notes ILIKE $${params.length})`);
    }
    return w.join(' AND ');
  }

  private static readonly LIST_COLS = `r.id, r.reference, r.record_type AS "recordType", r.title, r.priority, r.impact, r.urgency, r.status_code AS "status",
      st.label AS "statusLabel", st.is_final AS "isFinal", st.is_resolved AS "isResolved", st.pauses_clock AS "paused",
      r.group_id AS "groupId", g.name AS "group", r.assignee_user_id AS "assigneeUserId", au.display_name AS assignee,
      r.requester_user_id AS "requesterUserId", ru.display_name AS requester, k.name AS category, r.category_id AS "categoryId",
      r.response_due AS "responseDue", r.resolution_due AS "resolutionDue", r.response_breached AS "responseBreached", r.resolution_breached AS "resolutionBreached",
      r.breach_reason_code AS "breachReasonCode", r.reopen_count AS "reopenCount", r.is_major AS "isMajor", r.parent_id AS "parentId",
      r.change_type AS "changeType", r.risk, r.window_start AS "windowStart", r.window_end AS "windowEnd", r.pir_outcome AS "pirOutcome",
      r.planned_start AS "plannedStart", r.planned_end AS "plannedEnd", r.release_id AS "releaseId",
      r.supplier_id AS "supplierId", sup.name AS supplier, r.approval_state AS "approvalState", r.channel,
      r.created_at AS "createdAt", r.updated_at AS "updatedAt", r.resolved_at AS "resolvedAt", r.closed_at AS "closedAt"`;
  private static readonly LIST_FROM = `property.itsm_record r
      LEFT JOIN property.itsm_status st ON st.record_type=r.record_type AND st.code=r.status_code
      LEFT JOIN property.sr_action_group g ON g.id=r.group_id
      LEFT JOIN platform.app_user au ON au.id=r.assignee_user_id
      LEFT JOIN platform.app_user ru ON ru.id=r.requester_user_id
      LEFT JOIN property.itsm_category k ON k.id=r.category_id
      LEFT JOIN property.ap_creditor sup ON sup.id=r.supplier_id`;

  async list(council: string, actor: Actor, q: any = {}) {
    if (!this.agent(actor)) throw new ForbiddenException('IT records need the IT Service Management view permission.');
    const params: any[] = [];
    const where = this.where(q, params);
    const limit = Math.min(Math.max(Number(q.limit) || 500, 1), 5000);
    params.push(limit);
    return this.tenant.query(council,
      `SELECT ${ItsmService.LIST_COLS} FROM ${ItsmService.LIST_FROM} WHERE ${where} ORDER BY r.priority, r.created_at DESC LIMIT $${params.length}`, params);
  }

  async count(council: string, q: any): Promise<number> {
    const params: any[] = [];
    const where = this.where(q, params);
    return Number((await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.itsm_record r WHERE ${where}`, params))[0].n);
  }

  async get(council: string, actor: Actor, id: string) {
    const out = await this.tenant.withUser(council, actor.id, async (c) => {
      const raw = await this.load(c, id);
      await this.canSee(c, actor, raw);
      const isAgent = this.agent(actor);
      const rec = (await c.query(`SELECT ${ItsmService.LIST_COLS}, r.description, r.location, r.resolution_code AS "resolutionCode", r.resolution_notes AS "resolutionNotes",
              r.affected_user_id AS "affectedUserId", af.display_name AS "affectedUser", r.cancelled_reason AS "cancelledReason",
              r.supplier_reference AS "supplierReference", r.supplier_assigned_at AS "supplierAssignedAt", r.supplier_responded_at AS "supplierRespondedAt",
              r.catalogue_item_id AS "catalogueItemId", ci.name AS "catalogueItem", r.form_submission_id AS "formSubmissionId",
              r.responded_at AS "respondedAt", r.paused_at AS "pausedAt", r.paused_minutes AS "pausedMinutes", r.breach_reason_text AS "breachReasonText",
              r.known_error AS "knownError", r.workaround, r.root_cause AS "rootCause", r.risk_assessment AS "riskAssessment",
              r.implementation_plan AS "implementationPlan", r.backout_plan AS "backoutPlan", r.test_plan AS "testPlan", r.pir_notes AS "pirNotes",
              r.actual_start AS "actualStart", r.actual_end AS "actualEnd", r.first_contact AS "firstContact",
              rel.reference AS "releaseReference", par.reference AS "parentReference"
         FROM ${ItsmService.LIST_FROM}
         LEFT JOIN platform.app_user af ON af.id=r.affected_user_id
         LEFT JOIN property.itsm_catalogue_item ci ON ci.id=r.catalogue_item_id
         LEFT JOIN property.itsm_record rel ON rel.id=r.release_id
         LEFT JOIN property.itsm_record par ON par.id=r.parent_id
        WHERE r.id=$1`, [id])).rows[0];
      const q = async (sql: string, p: any[] = [id]) => (await c.query(sql, p)).rows;
      const cis = await q(`SELECT x.id, x.ci_number AS "ciNumber", x.name, k.name AS class, k.kind, x.status FROM property.itsm_record_ci rc
                              JOIN property.itsm_ci x ON x.id=rc.ci_id JOIN property.itsm_ci_class k ON k.id=x.class_id WHERE rc.record_id=$1 ORDER BY x.name`);
      const comments = await q(`SELECT cm.id, cm.body, cm.is_internal AS "isInternal", cm.created_at AS "createdAt", u.display_name AS author, cm.author_user_id AS "authorUserId"
                                  FROM property.itsm_comment cm LEFT JOIN platform.app_user u ON u.id=cm.author_user_id
                                 WHERE cm.record_id=$1 ${isAgent ? '' : 'AND NOT cm.is_internal'} ORDER BY cm.created_at`);
      const tasks = await q(`SELECT t.id, t.title, t.stage, t.status, t.due_date AS "dueDate", t.owner_user_id AS "ownerUserId", u.display_name AS owner,
                                    t.group_id AS "groupId", g.name AS "group", t.completed_at AS "completedAt", cu.display_name AS "completedBy"
                               FROM property.itsm_task t LEFT JOIN platform.app_user u ON u.id=t.owner_user_id LEFT JOIN property.sr_action_group g ON g.id=t.group_id
                               LEFT JOIN platform.app_user cu ON cu.id=t.completed_by WHERE t.record_id=$1 ORDER BY t.stage, t.created_at`);
      const approvals = await q(`SELECT a.id, a.step, a.rule, a.mode, a.status, a.approver_user_id AS "approverUserId", u.display_name AS approver,
                                        a.decided_at AS "decidedAt", du.display_name AS "decidedBy", a.note
                                   FROM property.itsm_approval a LEFT JOIN platform.app_user u ON u.id=a.approver_user_id LEFT JOIN platform.app_user du ON du.id=a.decided_by
                                  WHERE a.record_id=$1 ORDER BY a.step, a.created_at`);
      const st = await this.status(c, raw.record_type, raw.status_code);
      const moves = await q(`SELECT t.to_code AS code, s.label FROM property.itsm_transition t JOIN property.itsm_status s ON s.record_type=t.record_type AND s.code=t.to_code
                               WHERE t.record_type=$1 AND t.from_code=$2 ORDER BY s.sort_order`, [raw.record_type, raw.status_code]);
      const extra = isAgent ? {
        links: await q(`SELECT l.id, l.relationship, (l.record_id=$1) AS outward, o.id AS "otherId", o.reference AS "otherReference", o.title AS "otherTitle",
                               o.record_type AS "otherType", os.label AS "otherStatus"
                          FROM property.itsm_link l JOIN property.itsm_record o ON o.id = CASE WHEN l.record_id=$1 THEN l.other_id ELSE l.record_id END
                          LEFT JOIN property.itsm_status os ON os.record_type=o.record_type AND os.code=o.status_code
                         WHERE (l.record_id=$1 OR l.other_id=$1) AND l.removed_at IS NULL ORDER BY l.created_at`)
          .then((rows: any[]) => rows.map((x) => ({ ...x, label: x.outward ? RELATIONSHIPS[x.relationship]?.label : RELATIONSHIPS[x.relationship]?.reverse }))),
        children: await q(`SELECT r.id, r.reference, r.title, s.label AS status, s.is_final AS "isFinal", ru.display_name AS requester
                             FROM property.itsm_record r LEFT JOIN property.itsm_status s ON s.record_type=r.record_type AND s.code=r.status_code
                             LEFT JOIN platform.app_user ru ON ru.id=r.requester_user_id WHERE r.parent_id=$1 ORDER BY r.created_at`),
        history: await q(`SELECT h.id, h.kind, h.note, h.detail, h.created_at AS "createdAt", u.display_name AS "by" FROM property.itsm_history h
                            LEFT JOIN platform.app_user u ON u.id=h.created_by WHERE h.record_id=$1 ORDER BY h.created_at, h.id`),
        time: await q(`SELECT te.id, te.minutes, te.work_date AS "workDate", te.note, te.task_id AS "taskId", u.display_name AS "by", te.user_id AS "userId"
                         FROM property.itsm_time_entry te LEFT JOIN platform.app_user u ON u.id=te.user_id WHERE te.record_id=$1 ORDER BY te.work_date, te.created_at`),
        knowledge: await q(`SELECT a.id, a.article_number AS "articleNumber", a.title, a.article_type AS "articleType", l.used_as_solution AS "usedAsSolution"
                              FROM property.itsm_kb_link l JOIN property.kb_article a ON a.id=l.article_id WHERE l.record_id=$1 ORDER BY l.created_at`),
        watchers: await q(`SELECT w.user_id AS "userId", u.display_name AS name FROM property.itsm_watcher w JOIN platform.app_user u ON u.id=w.user_id WHERE w.record_id=$1 ORDER BY u.display_name`),
        provisioning: await q(`SELECT p.id, p.target, p.status, p.attempts, p.last_error AS "lastError", p.external_ref AS "externalRef", s.name AS software,
                                      d.name AS device, p.updated_at AS "updatedAt"
                                 FROM property.itsm_provision p JOIN property.itsm_software s ON s.id=p.software_id LEFT JOIN property.itsm_ci d ON d.id=p.device_ci_id
                                WHERE p.record_id=$1 ORDER BY p.created_at`),
      } : { links: [], children: [], history: [], time: [], knowledge: [], watchers: [], provisioning: [] };
      const effortMinutes = (extra.time as any[]).reduce((s, t) => s + Number(t.minutes || 0), 0);
      return { ...rec, cis, comments, tasks, approvals, ...extra, effortMinutes, allowedMoves: moves, statusInfo: st,
        canEdit: this.can(actor, 'itsm.edit'), isRequester: actor.id === raw.requester_user_id,
        canCancel: actor.id === raw.requester_user_id && !st?.is_final && !st?.is_resolved && raw.status_code !== 'in_progress' };
    });
    return out;
  }

  // ===========================================================================
  //  Change the record
  // ===========================================================================
  async update(council: string, actor: Actor, id: string, dto: any) {
    this.needEdit(actor);
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, id, true);
      const s = await this.settings(c);
      const sets: string[] = []; const args: any[] = [id]; const changes: string[] = [];
      const set = (col: string, v: any, label?: string) => { args.push(v); sets.push(`${col}=$${args.length}`); if (label) changes.push(label); };
      if (dto.title !== undefined) { const t = text(dto.title, 200); if (!t) throw new BadRequestException('A record needs a title.'); set('title', t, 'title'); }
      if (dto.description !== undefined) set('description', text(dto.description, 20000), 'description');
      if (dto.categoryId !== undefined) set('category_id', uuidOrNull(dto.categoryId, 'The category'), 'category');
      if (dto.location !== undefined) set('location', text(dto.location, 300), 'location');
      if (dto.affectedUserId !== undefined) set('affected_user_id', uuidOrNull(dto.affectedUserId, 'The affected user'), 'affected user');
      if (dto.supplierId !== undefined) {
        const sid = uuidOrNull(dto.supplierId, 'The supplier');
        set('supplier_id', sid, 'supplier');
        set('supplier_assigned_at', sid ? new Date() : null);
        set('supplier_responded_at', null);
      }
      if (dto.supplierReference !== undefined) set('supplier_reference', text(dto.supplierReference, 100), 'supplier reference');
      if (dto.supplierResponded === true && !r.supplier_responded_at) set('supplier_responded_at', new Date(), 'supplier responded');
      for (const [k, col] of [['riskAssessment', 'risk_assessment'], ['implementationPlan', 'implementation_plan'], ['backoutPlan', 'backout_plan'], ['testPlan', 'test_plan'],
        ['pirNotes', 'pir_notes'], ['workaround', 'workaround'], ['rootCause', 'root_cause'], ['resolutionNotes', 'resolution_notes'], ['resolutionCode', 'resolution_code']] as const) {
        if (dto[k] !== undefined) set(col, text(dto[k], 20000), k.replace(/[A-Z]/g, (m) => ' ' + m.toLowerCase()));
      }
      if (dto.changeType !== undefined) { if (!['standard', 'normal', 'emergency'].includes(dto.changeType)) throw new BadRequestException('A change is standard, normal or emergency.'); set('change_type', dto.changeType, 'change type'); }
      if (dto.risk !== undefined) { if (!['low', 'medium', 'high'].includes(dto.risk)) throw new BadRequestException('Risk is low, medium or high.'); set('risk', dto.risk, 'risk'); }
      if (dto.pirOutcome !== undefined) { if (dto.pirOutcome && !['successful', 'partially_successful', 'failed', 'backed_out'].includes(dto.pirOutcome)) throw new BadRequestException('Choose the outcome of the review.'); set('pir_outcome', dto.pirOutcome || null, 'review outcome'); }
      if (dto.windowStart !== undefined) set('window_start', dto.windowStart || null, 'window');
      if (dto.windowEnd !== undefined) set('window_end', dto.windowEnd || null);
      for (const [k, col] of [['plannedStart', 'planned_start'], ['plannedEnd', 'planned_end'], ['actualStart', 'actual_start'], ['actualEnd', 'actual_end']] as const) {
        if (dto[k] !== undefined) set(col, dto[k] || null, k.replace(/[A-Z]/g, (m) => ' ' + m.toLowerCase()));
      }
      if (dto.releaseId !== undefined) set('release_id', uuidOrNull(dto.releaseId, 'The release'), 'release');
      if (dto.knownError !== undefined) set('known_error', dto.knownError === true, 'known error');
      if (dto.isMajor !== undefined) set('is_major', dto.isMajor === true, 'major incident');
      if (dto.parentId !== undefined) {
        const pid = uuidOrNull(dto.parentId, 'The parent');
        if (pid === id) throw new BadRequestException('A record cannot be its own parent.');
        set('parent_id', pid, 'parent');
      }
      let newPriority: number | null = null;
      if (dto.impact !== undefined || dto.urgency !== undefined) {
        const impact = dto.impact !== undefined ? level(dto.impact, 'Impact') : r.impact;
        const urgency = dto.urgency !== undefined ? level(dto.urgency, 'Urgency') : r.urgency;
        set('impact', impact); set('urgency', urgency);
        newPriority = this.priorityOf(s.priority_matrix, impact, urgency);
      }
      if (dto.priority !== undefined) {
        const p = Number(dto.priority);
        if (![1, 2, 3, 4].includes(p)) throw new BadRequestException('Priority is 1 to 4.');
        if (!text(dto.priorityReason)) throw new BadRequestException('Say why the priority is being set by hand.');
        newPriority = p;
      }
      if (newPriority !== null && newPriority !== r.priority) {
        set('priority', newPriority, `priority ${PRIORITY_LABEL[r.priority]} to ${PRIORITY_LABEL[newPriority]}`);
        if (r.record_type !== 'change' && r.record_type !== 'release') {
          const due = await this.targets(c, r.record_type, newPriority, r.created_at, s.calendar_id);
          if (!r.responded_at) set('response_due', due.response);
          if (!r.resolved_at) set('resolution_due', due.resolution);
        }
      }
      if (Array.isArray(dto.ciIds)) {
        await c.query(`DELETE FROM property.itsm_record_ci WHERE record_id=$1`, [id]);
        for (const ci of dto.ciIds.filter((x: any) => UUID.test(String(x))).slice(0, 50)) await c.query(`INSERT INTO property.itsm_record_ci (record_id, ci_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, ci]);
        changes.push('configuration items');
      }
      if (sets.length) await c.query(`UPDATE property.itsm_record SET ${sets.join(', ')}, updated_at=now() WHERE id=$1`, args);
      if (changes.length) await this.history(c, id, 'updated', `Changed: ${changes.join(', ')}${dto.priorityReason ? `. Reason: ${String(dto.priorityReason).slice(0, 300)}` : ''}.`, actor.id);
      if (newPriority !== null && newPriority !== r.priority) await this.runTriggers(council, c, id, { priority: [r.priority, newPriority] }, actor.id);
    });
    return this.get(council, actor, id);
  }

  /** Reopen a resolved or closed record: back to the working status of its type, with a reason (its own permission). */
  async reopen(council: string, actor: Actor, id: string, reason: string) {
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, id, true);
      const to = r.record_type === 'problem' ? 'investigating' : r.record_type === 'change' ? '' : 'in_progress';
      if (!to) throw new BadRequestException('A closed change is not reopened: raise a new change.');
      await this.move(council, c, actor, r, to, { reason }, false);
    });
    return this.get(council, actor, id);
  }

  async assign(council: string, actor: Actor, id: string, dto: any) {
    this.needEdit(actor);
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, id, true);
      const groupId = dto.groupId !== undefined ? uuidOrNull(dto.groupId, 'The team') : r.group_id;
      let assignee = dto.assigneeUserId !== undefined ? uuidOrNull(dto.assigneeUserId, 'The assignee') : (groupId !== r.group_id ? null : r.assignee_user_id);
      await c.query(`UPDATE property.itsm_record SET group_id=$2, assignee_user_id=$3, assigned_by_method=CASE WHEN $3::uuid IS NULL THEN NULL ELSE 'manual' END, updated_at=now() WHERE id=$1`, [id, groupId, assignee]);
      const names = (await c.query(`SELECT (SELECT name FROM property.sr_action_group WHERE id=$1) AS g, (SELECT display_name FROM platform.app_user WHERE id=$2) AS u`, [groupId, assignee])).rows[0];
      await this.history(c, id, 'assign', `Assigned to ${names.g || 'no team'}${names.u ? `, ${names.u}` : ''}.`, actor.id, { groupId, assignee });
      if (!assignee && dto.auto === true) assignee = await this.autoAssign(c, id, groupId);
      if (r.status_code === 'new' && assignee) await this.move(council, c, actor, r, 'assigned', { note: 'Assigned' }, true);
      if (assignee && assignee !== actor.id) await this.tell(council, c, assignee, `${r.reference} assigned to you`, r.title, id);
      if (groupId !== r.group_id) await this.runTriggers(council, c, id, { group_id: [r.group_id, groupId] }, actor.id);
      if (assignee !== r.assignee_user_id) await this.runTriggers(council, c, id, { assignee_user_id: [r.assignee_user_id, assignee] }, actor.id);
    });
    return this.get(council, actor, id);
  }

  async changeStatus(council: string, actor: Actor, id: string, dto: any) {
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, id, true);
      await this.move(council, c, actor, r, String(dto?.status || ''), dto || {}, false);
    });
    return this.get(council, actor, id);
  }

  /**
   * The one place a record changes status, whatever asked for it. Checks the move
   * is allowed (or an ITSM administrator overrides it with a reason), reopening
   * (its own permission, a reason, the count), the service level clock (paused on
   * a status that pauses it, and the due dates moved on by the time it was paused),
   * the breach reason, the change rules, and closes a major incident's children.
   */
  private async move(council: string, c: PoolClient, actor: Actor, r: any, to: string, dto: any, system: boolean) {
    const type = r.record_type as RecordType;
    const target = await this.status(c, type, to);
    if (!target) throw new BadRequestException(`"${to}" is not a status of a ${TYPE_META[type].label.toLowerCase()}.`);
    if (to === r.status_code) return;
    const from = await this.status(c, type, r.status_code);
    if (!system) this.needEdit(actor);
    const allowed = (await c.query(`SELECT 1 FROM property.itsm_transition WHERE record_type=$1 AND from_code=$2 AND to_code=$3`, [type, r.status_code, to])).rowCount;
    const reopening = (from?.is_final || from?.is_resolved) && !target.is_final && !target.is_resolved;
    let overrideNote = '';
    if (reopening && !system) {
      if (!this.can(actor, 'itsm.reopen')) throw new ForbiddenException('Reopening a resolved or closed record needs the Reopen IT records permission.');
      if (!text(dto.reason || dto.note)) throw new BadRequestException('Say why the record is being reopened.');
      if (type === 'change' && from?.is_final) throw new BadRequestException('A closed change is not reopened: raise a new change.');
    } else if (!allowed && !system) {
      const moves = (await c.query(`SELECT s.label FROM property.itsm_transition t JOIN property.itsm_status s ON s.record_type=t.record_type AND s.code=t.to_code
                                     WHERE t.record_type=$1 AND t.from_code=$2 ORDER BY s.sort_order`, [type, r.status_code])).rows.map((x: any) => x.label);
      if (!(dto.override === true && this.can(actor, 'itsm.admin'))) {
        throw new BadRequestException(`A ${TYPE_META[type].label.toLowerCase()} cannot move from ${from?.label || r.status_code} to ${target.label}. From ${from?.label || r.status_code} it can move to: ${moves.join(', ') || 'nothing'}.`);
      }
      if (!text(dto.overrideReason)) throw new BadRequestException('Say why the record is being moved outside its allowed moves.');
      overrideNote = ` (outside the allowed moves: ${String(dto.overrideReason).slice(0, 300)})`;
    }
    const sets: string[] = ['status_code=$2', 'updated_at=now()']; const args: any[] = [r.id, to];
    const set = (sql: string, v?: any) => { if (v === undefined) { sets.push(sql); return; } args.push(v); sets.push(sql.replace('$?', `$${args.length}`)); };
    const s = await this.settings(c);
    const now = new Date();
    // The response: the first move into real work. Being given to somebody, or waiting for approval, is not a response.
    if (!r.responded_at && !['new', 'draft', 'planned', 'assigned', 'awaiting_approval', 'cancelled'].includes(to)) set('responded_at=now()');
    // Change rules.
    if (type === 'change') {
      if (['scheduled', 'implementing'].includes(to) && !(r.window_start && r.window_end)) throw new BadRequestException('Set the change window (start and end) before scheduling or implementing the change.');
      if (to === 'implementing' && !text(r.backout_plan)) throw new BadRequestException('Write the back-out plan before implementing the change.');
      if (to === 'cab' && r.change_type === 'standard') throw new BadRequestException('A standard change is approved in advance and does not go to the CAB.');
      if (to === 'approved' && r.status_code === 'assessment' && r.change_type !== 'standard' && !system) throw new BadRequestException('A normal or emergency change is approved by the CAB. Send it to the CAB first.');
      if (to === 'closed' && !r.pir_outcome) throw new BadRequestException('Record the outcome of the post-implementation review before closing the change.');
      if (to === 'implementing' && !r.actual_start) set('actual_start=current_date');
      if (to === 'review' && !r.actual_end) set('actual_end=current_date');
    }
    if (type === 'release' && to === 'in_progress' && !r.actual_start) set('actual_start=current_date');
    if (type === 'release' && to === 'released' && !r.actual_end) set('actual_end=current_date');
    if (type === 'problem' && to === 'known_error') set('known_error=true');
    // Resolution.
    if (target.is_resolved && !from?.is_resolved) {
      if (['incident', 'problem', 'service_request'].includes(type)) {
        const notes = text(dto.resolutionNotes) || r.resolution_notes;
        if (!notes && !system) throw new BadRequestException('Write how the record was resolved.');
        if (notes) set('resolution_notes=$?', notes);
        if (dto.resolutionCode !== undefined) set('resolution_code=$?', text(dto.resolutionCode, 60));
      }
      set('resolved_at=now()');
      // First contact: resolved within half an hour of being logged, never reopened, and not as part of a major incident.
      if (type === 'incident' && r.reopen_count === 0 && !r.parent_id && !system && (now.getTime() - new Date(r.created_at).getTime()) < 30 * 60000) set('first_contact=true');
      if (r.resolution_due && new Date(r.resolution_due) < now) set('resolution_breached=true');
      if (r.response_due && !r.responded_at && new Date(r.response_due) < now) set('response_breached=true');
    }
    if (target.is_final) set('closed_at=now()');
    if (to === 'cancelled' || to === 'rejected') set('cancelled_reason=$?', text(dto.reason || dto.note, 1000));
    // Breach reason, from the council's one list and its one setting.
    const breached = r.response_breached || r.resolution_breached || (target.is_resolved && r.resolution_due && new Date(r.resolution_due) < now);
    if ((target.is_resolved || target.is_final) && breached && !r.breach_reason_code && !system && to !== 'cancelled') {
      const mode = (await c.query(`SELECT breach_reason_mode AS m FROM property.sr_sla_settings LIMIT 1`).catch(() => ({ rows: [] as any[] }))).rows[0]?.m || 'optional';
      const code = text(dto.breachReasonCode, 60);
      if (code) {
        const ok = (await c.query(`SELECT 1 FROM property.sr_breach_reason WHERE code=$1 AND is_active`, [code])).rowCount;
        if (!ok) throw new BadRequestException('Choose a breach reason from the list.');
        set('breach_reason_code=$?', code); set('breach_reason_text=$?', text(dto.breachReasonText, 1000));
      } else if (mode === 'required') {
        throw new BadRequestException('This record missed its service level. Choose a breach reason before resolving it.');
      }
    }
    // Reopen.
    if (reopening) { set('reopen_count=reopen_count+1'); set('resolved_at=NULL'); set('closed_at=NULL'); }
    // The clock: pause on a status that pauses it; when it starts again, move the due dates on.
    if (target.pauses_clock && !r.paused_at) set('paused_at=now()');
    if (!target.pauses_clock && r.paused_at) {
      const p = await this.slaPolicy(c, type, r.priority);
      const shift = (await c.query(
        `SELECT property.sla_business_minutes_between($1::timestamptz, now(), $2) AS biz, extract(epoch FROM now() - $1::timestamptz)/60 AS cal`, [r.paused_at, s.calendar_id])).rows[0];
      const mins = (unit: string | null) => (String(unit || '').startsWith('calendar') ? Number(shift.cal) : Number(shift.biz));
      set('paused_at=NULL');
      set('paused_minutes=paused_minutes + $?', Math.round(Number(shift.biz) || 0));
      if (r.response_due && !r.responded_at) set(String(p?.response_unit || '').startsWith('calendar') ? `response_due=response_due + make_interval(mins => $?::int)` : `response_due=property.sla_add_business_minutes(response_due, $?::numeric, ${s.calendar_id ? `'${s.calendar_id}'::uuid` : 'NULL'})`, Math.round(mins(p?.response_unit)));
      if (r.resolution_due && !target.is_resolved) set(String(p?.resolution_unit || '').startsWith('calendar') ? `resolution_due=resolution_due + make_interval(mins => $?::int)` : `resolution_due=property.sla_add_business_minutes(resolution_due, $?::numeric, ${s.calendar_id ? `'${s.calendar_id}'::uuid` : 'NULL'})`, Math.round(mins(p?.resolution_unit)));
    }
    if (to === 'awaiting_supplier' && r.supplier_id && !r.supplier_assigned_at) set('supplier_assigned_at=now()');
    await c.query(`UPDATE property.itsm_record SET ${sets.join(', ')} WHERE id=$1`, args);
    const note = `${from?.label || r.status_code} to ${target.label}${overrideNote}${dto.note || dto.reason ? `: ${String(dto.note || dto.reason).slice(0, 500)}` : ''}`;
    await this.history(c, r.id, reopening ? 'reopened' : 'status', note, system ? null : actor.id, { from: r.status_code, to, override: !!overrideNote });
    // CAB approvals when a change goes to the CAB.
    if (type === 'change' && to === 'cab') await this.raiseCab(council, c, r);
    // The requester hears about the moves that matter to them.
    if (r.requester_user_id && r.requester_user_id !== actor.id && (target.is_resolved || target.is_final || target.pauses_clock || reopening)) {
      await this.tell(council, c, r.requester_user_id, `${r.reference}: ${target.label}`, `${r.title}. ${target.code === 'awaiting_user' ? 'IT needs something from you: open the record and reply.' : `Now ${target.label.toLowerCase()}.`}`, r.id);
    }
    // A major incident's open children close with it, each requester told under their own reference.
    if (r.is_major && target.is_resolved) {
      const kids = (await c.query(`SELECT r.* FROM property.itsm_record r WHERE r.parent_id=$1 AND ${OPEN_PREDICATE}`, [r.id])).rows;
      const notes = text(dto.resolutionNotes) || r.resolution_notes || 'Resolved with the major incident.';
      for (const k of kids) {
        await this.move(council, c, actor, k, target.code === 'closed' ? 'resolved' : target.code, { resolutionNotes: `Resolved with major incident ${r.reference}: ${notes}`, note: `Resolved with ${r.reference}` }, true);
        if (k.requester_user_id) await this.tell(council, c, k.requester_user_id, `${k.reference} resolved`, `Resolved with major incident ${r.reference}: ${notes}`.slice(0, 900), k.id);
      }
    }
    await this.runTriggers(council, c, r.id, { status_code: [r.status_code, to] }, system ? null : actor.id);
  }

  // ===========================================================================
  //  Triggers on field changes
  // ===========================================================================
  private async runTriggers(council: string, c: PoolClient, id: string, changed: Record<string, [any, any]>, user: string | null) {
    const trig = (await c.query(`SELECT * FROM property.itsm_trigger WHERE is_active ORDER BY sort_order, id`)).rows;
    if (!trig.length) return;
    const r = await this.load(c, id);
    for (const t of trig) {
      if (t.record_type && t.record_type !== r.record_type) continue;
      const ch = changed[t.field];
      if (!ch) continue;
      const nv = ch[1] == null ? '' : String(ch[1]);
      const hit = t.op === 'changes' ? String(ch[0] ?? '') !== nv : t.op === 'equals' ? nv === String(t.value ?? '') : nv !== String(t.value ?? '');
      if (!hit) continue;
      if (t.action === 'assign_group' && UUID.test(String(t.action_value))) {
        await c.query(`UPDATE property.itsm_record SET group_id=$2, assignee_user_id=NULL WHERE id=$1`, [id, t.action_value]);
        await this.autoAssign(c, id, t.action_value);
      } else if (t.action === 'set_priority' && ['1', '2', '3', '4'].includes(String(t.action_value))) {
        await c.query(`UPDATE property.itsm_record SET priority=$2 WHERE id=$1`, [id, Number(t.action_value)]);
      } else if (t.action === 'notify_lead') {
        const lead = (await c.query(`SELECT leader_user_id FROM property.sr_action_group WHERE id=$1`, [r.group_id])).rows[0]?.leader_user_id;
        await this.tell(council, c, lead, `${r.reference}: ${t.name}`, r.title, id);
      } else if (t.action === 'notify_watchers') {
        for (const w of (await c.query(`SELECT user_id FROM property.itsm_watcher WHERE record_id=$1`, [id])).rows) await this.tell(council, c, w.user_id, `${r.reference}: ${t.name}`, r.title, id);
      } else if (t.action === 'add_task' && text(t.action_value)) {
        await c.query(`INSERT INTO property.itsm_task (record_id, title, group_id, stage, created_by) VALUES ($1,$2,$3,1,NULL)`, [id, String(t.action_value).slice(0, 200), r.group_id]);
      }
      await this.history(c, id, 'trigger', `Trigger "${t.name}" ran: ${t.action.replace('_', ' ')}`, user, { triggerId: t.id });
    }
  }

  // ===========================================================================
  //  Links, children, watchers, comments, tasks, time, knowledge
  // ===========================================================================
  async link(council: string, actor: Actor, id: string, dto: any) {
    this.needEdit(actor);
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, id);
      const other = await this.load(c, String(dto.otherId || ''));
      const rel = String(dto.relationship || 'related');
      const def = RELATIONSHIPS[rel];
      if (!def) throw new BadRequestException('Choose how the records are related.');
      if (def.from && !def.from.includes(r.record_type)) throw new BadRequestException(`"${def.label}" is linked from ${def.from.map((x) => TYPE_META[x].plural.toLowerCase()).join(' or ')}.`);
      if (def.to && !def.to.includes(other.record_type)) throw new BadRequestException(`"${def.label}" points to a ${def.to.map((x) => TYPE_META[x].label.toLowerCase()).join(' or ')}.`);
      await c.query(`INSERT INTO property.itsm_link (record_id, other_id, relationship, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [id, other.id, rel, actor.id]);
      if (rel === 'released_in') await c.query(`UPDATE property.itsm_record SET release_id=$2 WHERE id=$1`, [id, other.id]);
      await this.history(c, id, 'link', `${def.label} ${other.reference}`, actor.id, { otherId: other.id, relationship: rel });
      await this.history(c, other.id, 'link', `${def.reverse} ${r.reference}`, actor.id, { otherId: id, relationship: rel });
    });
    return this.get(council, actor, id);
  }

  async unlink(council: string, actor: Actor, id: string, linkId: string, reason: string) {
    this.needEdit(actor);
    if (!text(reason)) throw new BadRequestException('Say why the link is being removed.');
    await this.tenant.withUser(council, actor.id, async (c) => {
      const l = (await c.query(`SELECT * FROM property.itsm_link WHERE id=$1 AND (record_id=$2 OR other_id=$2) AND removed_at IS NULL`, [linkId, id])).rows[0];
      if (!l) throw new NotFoundException('That link was not found.');
      await c.query(`UPDATE property.itsm_link SET removed_at=now(), removed_by=$2, removed_reason=$3 WHERE id=$1`, [linkId, actor.id, String(reason).slice(0, 500)]);
      if (l.relationship === 'released_in') await c.query(`UPDATE property.itsm_record SET release_id=NULL WHERE id=$1 AND release_id=$2`, [l.record_id, l.other_id]);
      await this.history(c, l.record_id, 'unlink', `Link removed: ${String(reason).slice(0, 300)}`, actor.id, { linkId });
      await this.history(c, l.other_id, 'unlink', `Link removed: ${String(reason).slice(0, 300)}`, actor.id, { linkId });
    });
    return this.get(council, actor, id);
  }

  async watch(council: string, actor: Actor, id: string, on: boolean, userId?: string) {
    const who = userId ? uuidOrNull(userId, 'The watcher') : actor.id;
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, id);
      this.assertSee(actor, r);
      if (userId && userId !== actor.id) this.needEdit(actor);
      if (on) await c.query(`INSERT INTO property.itsm_watcher (record_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, who]);
      else await c.query(`DELETE FROM property.itsm_watcher WHERE record_id=$1 AND user_id=$2`, [id, who]);
    });
    return this.get(council, actor, id);
  }

  /** A comment. Agents write internal notes (with @mentions of staff who can see IT records) or replies the requester sees. */
  async comment(council: string, actor: Actor, id: string, dto: any) {
    const body = text(dto?.body, 10000);
    if (!body) throw new BadRequestException('Write the comment first.');
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, id, true);
      this.assertSee(actor, r);
      const isAgent = this.can(actor, 'itsm.edit');
      const internal = isAgent ? dto?.isInternal !== false : false;
      // Mentions: only staff who may see IT records can be tagged.
      const mentions: string[] = (Array.isArray(dto?.mentions) ? dto.mentions : []).filter((x: any) => UUID.test(String(x))).slice(0, 20);
      const allowed = internal && mentions.length ? (await this.usersWith(c, 'itsm.view')).filter((u) => mentions.includes(u)) : [];
      if (mentions.length && internal && allowed.length !== mentions.length) throw new BadRequestException('Only staff who can see IT records can be mentioned.');
      await c.query(`INSERT INTO property.itsm_comment (record_id, body, is_internal, author_user_id, mentions) VALUES ($1,$2,$3,$4,$5::uuid[])`, [id, body, internal, actor.id, allowed]);
      for (const u of allowed) if (u !== actor.id) await this.tell(council, c, u, `${actor.displayName || 'A colleague'} mentioned you on ${r.reference}`, body.slice(0, 300), id);
      if (isAgent && !internal) {
        if (!r.responded_at) await c.query(`UPDATE property.itsm_record SET responded_at=now() WHERE id=$1`, [id]);
        if (r.requester_user_id && r.requester_user_id !== actor.id) await this.tell(council, c, r.requester_user_id, `IT replied on ${r.reference}`, body.slice(0, 300), id);
      }
      // The requester replies to "Awaiting user": the record goes back to work and the clock starts again.
      if (!isAgent || actor.id === r.requester_user_id) {
        if (r.status_code === 'awaiting_user') await this.move(council, c, actor, r, 'in_progress', { note: 'The requester replied' }, true);
        if (r.assignee_user_id && r.assignee_user_id !== actor.id) await this.tell(council, c, r.assignee_user_id, `Reply on ${r.reference}`, body.slice(0, 300), id);
      }
      for (const w of (await c.query(`SELECT user_id FROM property.itsm_watcher WHERE record_id=$1 AND user_id <> $2`, [id, actor.id])).rows) {
        if (!internal || (await this.usersWith(c, 'itsm.view')).includes(w.user_id)) await this.tell(council, c, w.user_id, `New comment on ${r.reference}`, body.slice(0, 300), id);
      }
    });
    return this.get(council, actor, id);
  }

  async addTask(council: string, actor: Actor, id: string, dto: any) {
    this.needEdit(actor);
    const title = text(dto?.title, 200);
    if (!title) throw new BadRequestException('Give the task a title.');
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, id);
      const owner = uuidOrNull(dto?.ownerUserId, 'The owner');
      await c.query(`INSERT INTO property.itsm_task (record_id, title, owner_user_id, group_id, due_date, stage, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [id, title, owner, uuidOrNull(dto?.groupId, 'The team') || r.group_id, dto?.dueDate || null, Math.max(1, Number(dto?.stage) || 1), actor.id]);
      await this.history(c, id, 'task', `Task added: ${title}`, actor.id);
      if (owner && owner !== actor.id) await this.tell(council, c, owner, `Task on ${r.reference}`, title, id);
    });
    return this.get(council, actor, id);
  }

  async setTask(council: string, actor: Actor, id: string, taskId: string, dto: any) {
    this.needEdit(actor);
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, id, true);
      const t = (await c.query(`SELECT * FROM property.itsm_task WHERE id=$1 AND record_id=$2 FOR UPDATE`, [taskId, id])).rows[0];
      if (!t) throw new NotFoundException('That task was not found.');
      const to = String(dto?.status || '');
      if (!['open', 'done', 'cancelled'].includes(to)) throw new BadRequestException('A task is open, done or cancelled.');
      if (to === 'done' && t.status === 'waiting') throw new BadRequestException('This task is waiting for the tasks before it to be done.');
      await c.query(`UPDATE property.itsm_task SET status=$2, completed_at=CASE WHEN $2 IN ('done','cancelled') THEN now() END, completed_by=CASE WHEN $2 IN ('done','cancelled') THEN $3::uuid END,
                       owner_user_id=COALESCE($4, owner_user_id) WHERE id=$1`, [taskId, to, actor.id, uuidOrNull(dto?.ownerUserId, 'The owner')]);
      await this.history(c, id, 'task', `Task ${to === 'done' ? 'done' : to === 'cancelled' ? 'cancelled' : 'reopened'}: ${t.title}`, actor.id);
      await this.advanceStages(council, c, r, actor);
    });
    return this.get(council, actor, id);
  }

  /** Stages run in order; the tasks of one stage run side by side. When a stage is done the next opens; when all are done a service request is fulfilled. */
  private async advanceStages(council: string, c: PoolClient, r: any, actor: Actor) {
    const tasks = (await c.query(`SELECT id, stage, status, owner_user_id, title FROM property.itsm_task WHERE record_id=$1 ORDER BY stage`, [r.id])).rows;
    if (!tasks.length) return;
    const stages = [...new Set(tasks.map((t: any) => Number(t.stage)))].sort((a, b) => a - b);
    for (const st of stages) {
      const these = tasks.filter((t: any) => Number(t.stage) === st);
      if (these.every((t: any) => ['done', 'cancelled'].includes(t.status))) continue;
      const waiting = these.filter((t: any) => t.status === 'waiting');
      if (waiting.length) {
        await c.query(`UPDATE property.itsm_task SET status='open' WHERE record_id=$1 AND stage=$2 AND status='waiting'`, [r.id, st]);
        await this.history(c, r.id, 'task', `Stage ${st} started (${these.length} task${these.length === 1 ? '' : 's'})`, null);
        for (const t of waiting) if (t.owner_user_id) await this.tell(council, c, t.owner_user_id, `Task on ${r.reference}`, t.title, r.id);
      }
      return;
    }
    // Everything is done.
    const cur = await this.load(c, r.id);
    if (cur.record_type === 'service_request' && ['assigned', 'in_progress'].includes(cur.status_code)) {
      await this.move(council, c, actor, cur, 'fulfilled', { resolutionNotes: cur.resolution_notes || 'Every fulfilment task is done.', note: 'Every fulfilment task is done' }, true);
    }
  }

  async logTime(council: string, actor: Actor, id: string, dto: any) {
    this.needEdit(actor);
    const minutes = Math.round(Number(dto?.minutes));
    if (!(minutes > 0 && minutes <= 1440)) throw new BadRequestException('Time is a number of minutes, up to a day.');
    await this.tenant.withUser(council, actor.id, async (c) => {
      await this.load(c, id);
      await c.query(`INSERT INTO property.itsm_time_entry (record_id, task_id, user_id, work_date, minutes, note) VALUES ($1,$2,$3,COALESCE($4::date, current_date),$5,$6)`,
        [id, uuidOrNull(dto?.taskId, 'The task'), actor.id, dto?.workDate || null, minutes, text(dto?.note, 500)]);
      await this.history(c, id, 'time', `${minutes} minute${minutes === 1 ? '' : 's'} recorded`, actor.id, { minutes });
    });
    return this.get(council, actor, id);
  }

  async linkArticle(council: string, actor: Actor, id: string, dto: any) {
    this.needEdit(actor);
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, id, true);
      const a = (await c.query(`SELECT id, title, article_number, external_body, internal_body, summary FROM property.kb_article WHERE id=$1`, [uuidOrNull(dto?.articleId, 'The article')])).rows[0];
      if (!a) throw new NotFoundException('That article was not found.');
      const asSolution = dto?.asSolution === true;
      await c.query(`INSERT INTO property.itsm_kb_link (record_id, article_id, used_as_solution, created_by) VALUES ($1,$2,$3,$4)
                     ON CONFLICT (record_id, article_id) DO UPDATE SET used_as_solution = itsm_kb_link.used_as_solution OR EXCLUDED.used_as_solution`, [id, a.id, asSolution, actor.id]);
      if (asSolution) {
        await c.query(`UPDATE property.kb_article SET reuse_count = reuse_count + 1 WHERE id=$1`, [a.id]);
        const words = stripHtml(a.summary || a.internal_body || a.external_body || '').slice(0, 4000);
        await c.query(`UPDATE property.itsm_record SET resolution_notes = COALESCE(resolution_notes || E'\\n\\n', '') || $2 WHERE id=$1`, [id, `Solution from ${a.article_number || 'article'} ${a.title}: ${words}`]);
      }
      await this.history(c, id, 'knowledge', `${asSolution ? 'Used as the solution' : 'Linked'}: ${a.article_number || ''} ${a.title}`.trim(), actor.id, { articleId: a.id, asSolution });
      void r;
    });
    return this.get(council, actor, id);
  }

  /** "Use as solution" from a closed incident: its resolution is copied and the reuse recorded. */
  async useIncidentAsSolution(council: string, actor: Actor, id: string, sourceId: string) {
    this.needEdit(actor);
    await this.tenant.withUser(council, actor.id, async (c) => {
      await this.load(c, id, true);
      const src = await this.load(c, sourceId);
      const st = await this.status(c, src.record_type, src.status_code);
      if (!(st?.is_resolved || st?.is_final) || !src.resolution_notes) throw new BadRequestException('Only a resolved or closed record with resolution notes can be used as a solution.');
      await c.query(`INSERT INTO property.itsm_solution_reuse (record_id, source_id, created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, src.id, actor.id]);
      await c.query(`UPDATE property.itsm_record SET resolution_notes = COALESCE(resolution_notes || E'\\n\\n', '') || $2 WHERE id=$1`, [id, `Solution from ${src.reference}: ${src.resolution_notes}`.slice(0, 8000)]);
      await this.history(c, id, 'knowledge', `Used the solution of ${src.reference}`, actor.id, { sourceId: src.id });
    });
    return this.get(council, actor, id);
  }

  /** How many times a closed record's solution has been reused. */
  async reuseCount(council: string, id: string) {
    return Number((await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.itsm_solution_reuse WHERE source_id=$1`, [id]))[0].n);
  }

  // ===========================================================================
  //  Approvals (ITSM-02, ITSM-03)
  // ===========================================================================
  /** Turn an item's approval rules into approver rows. Each rule is a step; a step is any-one or all-must. */
  private async buildApprovals(c: PoolClient, r: any, rules: any[], extra: { softwareOwner?: string | null } = {}) {
    let step = 0; const made: any[] = [];
    for (const rule of rules || []) {
      const kind = String(rule?.rule || '');
      let users: string[] = [];
      if (kind === 'named' && UUID.test(String(rule.userId))) users = [rule.userId];
      else if (kind === 'role' && /^[a-z]+\.[a-z_*]+$/.test(String(rule.permission || ''))) users = await this.usersWith(c, rule.permission);
      else if (kind === 'line_manager') { const m = await this.lineManagerOf(c, r.requester_user_id); if (m) users = [m]; }
      else if (kind === 'ci_owner') users = (await c.query(`SELECT DISTINCT x.owner_user_id FROM property.itsm_record_ci rc JOIN property.itsm_ci x ON x.id=rc.ci_id WHERE rc.record_id=$1 AND x.owner_user_id IS NOT NULL`, [r.id])).rows.map((x: any) => x.owner_user_id);
      else if (kind === 'licence_owner' && extra.softwareOwner) users = [extra.softwareOwner];
      else if (kind === 'cab') users = await this.usersWith(c, 'itsm.cab');
      users = [...new Set(users.filter((u) => u && u !== r.requester_user_id))];
      if (!users.length) {
        await this.history(c, r.id, 'approval', `No approver could be found for the "${kind.replace('_', ' ')}" rule, so that step was skipped.`, null, { rule: kind });
        continue;
      }
      step++;
      for (const u of users) {
        made.push((await c.query(`INSERT INTO property.itsm_approval (record_id, step, rule, mode, approver_user_id, status) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, approver_user_id, status`,
          [r.id, step, kind, rule?.mode === 'all' ? 'all' : 'any', u, step === 1 ? 'pending' : 'waiting'])).rows[0]);
      }
    }
    return made;
  }

  private async raiseCab(council: string, c: PoolClient, r: any) {
    const s = await this.settings(c);
    await c.query(`DELETE FROM property.itsm_approval WHERE record_id=$1 AND status IN ('pending','waiting') AND rule='cab'`, [r.id]);
    const rows = await this.buildApprovals(c, r, [{ rule: 'cab', mode: s.cab_rule }]);
    await c.query(`UPDATE property.itsm_record SET approval_state=$2 WHERE id=$1`, [r.id, rows.length ? 'pending' : null]);
    for (const a of rows) await this.tell(council, c, a.approver_user_id, `CAB approval: ${r.reference}`, r.title, r.id);
    if (!rows.length) await this.history(c, r.id, 'approval', 'Nobody holds the CAB member permission, so the change waits for one to be given.', null);
  }

  async myApprovals(council: string, actor: Actor) {
    return this.tenant.query(council,
      `SELECT a.id, a.step, a.rule, r.id AS "recordId", r.reference, r.title, r.record_type AS "recordType", ru.display_name AS requester, a.created_at AS "createdAt",
              (a.approver_user_id <> $1) AS "actingFor", au.display_name AS "approver"
         FROM property.itsm_approval a JOIN property.itsm_record r ON r.id=a.record_id
         LEFT JOIN platform.app_user ru ON ru.id=r.requester_user_id LEFT JOIN platform.app_user au ON au.id=a.approver_user_id
        WHERE a.status='pending' AND (a.approver_user_id=$1 OR a.approver_user_id IN (
                SELECT e.app_user_id FROM property.employee e JOIN property.employee act ON act.id=e.acting_employee_id
                 WHERE act.app_user_id=$1 AND current_date BETWEEN COALESCE(e.acting_from,'-infinity'::date) AND COALESCE(e.acting_to,'infinity'::date)))
        ORDER BY a.created_at`, [actor.id]);
  }

  /** Approve or reject. The approver, or whoever is acting for them today (Acting details in My Workspace). */
  async decide(council: string, actor: Actor, approvalId: string, decision: string, note?: string) {
    if (!['approved', 'rejected'].includes(decision)) throw new BadRequestException('Approve or reject.');
    if (decision === 'rejected' && !text(note)) throw new BadRequestException('Say why it is being rejected.');
    const recordId = await this.tenant.withUser(council, actor.id, async (c) => {
      const a = (await c.query(`SELECT * FROM property.itsm_approval WHERE id=$1 FOR UPDATE`, [approvalId])).rows[0];
      if (!a) throw new NotFoundException('That approval was not found.');
      if (a.status !== 'pending') throw new BadRequestException('This approval has already been decided, or is not yet due.');
      const acting = a.approver_user_id !== actor.id ? await this.actingFor(c, a.approver_user_id) : null;
      if (a.approver_user_id !== actor.id && acting !== actor.id) throw new ForbiddenException('Only the approver, or the colleague acting for them, can decide this.');
      const r = await this.load(c, a.record_id, true);
      await c.query(`UPDATE property.itsm_approval SET status=$2, decided_by=$3, decided_at=now(), note=$4 WHERE id=$1`, [a.id, decision, actor.id, text(note, 1000)]);
      const who = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [a.approver_user_id])).rows[0]?.display_name || 'the approver';
      await this.history(c, r.id, 'approval', `${decision === 'approved' ? 'Approved' : 'Rejected'} (${a.rule.replace('_', ' ')}) by ${actor.displayName || 'an approver'}${acting ? ` acting for ${who}` : ''}${note ? `: ${String(note).slice(0, 300)}` : ''}`, actor.id,
        { approvalId: a.id, decision, rule: a.rule, actingFor: acting ? a.approver_user_id : null });
      const step = (await c.query(`SELECT status, mode FROM property.itsm_approval WHERE record_id=$1 AND step=$2`, [r.id, a.step])).rows;
      let stepDone = false, rejected = false;
      if (decision === 'rejected') rejected = true;
      else if (a.mode === 'any' || step.every((x: any) => x.status === 'approved')) stepDone = true;
      if (rejected) {
        await c.query(`UPDATE property.itsm_approval SET status='skipped' WHERE record_id=$1 AND status IN ('pending','waiting')`, [r.id]);
        await c.query(`UPDATE property.itsm_record SET approval_state='rejected' WHERE id=$1`, [r.id]);
        const to = r.record_type === 'change' ? 'rejected' : 'rejected';
        if (await this.status(c, r.record_type, to)) await this.move(council, c, actor, r, to, { reason: `Rejected: ${note}` }, true);
        return r.id;
      }
      if (stepDone) {
        await c.query(`UPDATE property.itsm_approval SET status='skipped' WHERE record_id=$1 AND step=$2 AND status='pending'`, [r.id, a.step]);
        const next = (await c.query(`SELECT min(step) AS s FROM property.itsm_approval WHERE record_id=$1 AND status='waiting'`, [r.id])).rows[0]?.s;
        if (next) {
          const opened = (await c.query(`UPDATE property.itsm_approval SET status='pending' WHERE record_id=$1 AND step=$2 RETURNING approver_user_id`, [r.id, next])).rows;
          for (const o of opened) await this.tell(council, c, o.approver_user_id, `Approval needed: ${r.reference}`, r.title, r.id);
        } else {
          await c.query(`UPDATE property.itsm_record SET approval_state='approved' WHERE id=$1`, [r.id]);
          await this.approved(council, c, actor, await this.load(c, r.id, true));
        }
      }
      return r.id;
    });
    return this.get(council, actor, recordId);
  }

  /** Everything is approved: a change is approved; a service request goes to fulfilment (tasks, or provisioning for software). */
  private async approved(council: string, c: PoolClient, actor: Actor, r: any) {
    if (r.record_type === 'change') { await this.move(council, c, actor, r, 'approved', { note: 'Approved by the CAB' }, true); return; }
    if (r.record_type !== 'service_request') return;
    if (r.status_code === 'awaiting_approval') await this.move(council, c, actor, r, 'assigned', { note: 'Approved' }, true);
    await this.startFulfilment(council, c, actor, await this.load(c, r.id, true));
    if (r.requester_user_id) await this.tell(council, c, r.requester_user_id, `${r.reference} approved`, `${r.title} has been approved and is with IT.`, r.id);
  }

  private async startFulfilment(council: string, c: PoolClient, actor: Actor, r: any) {
    const item = r.catalogue_item_id ? (await c.query(`SELECT * FROM property.itsm_catalogue_item WHERE id=$1`, [r.catalogue_item_id])).rows[0] : null;
    if (item?.item_type === 'software') {
      const prov = (await c.query(`SELECT id FROM property.itsm_provision WHERE record_id=$1 AND status='queued'`, [r.id])).rows;
      if (prov.length) {
        const s = await this.settings(c);
        if (s.provisioning_mode === 'manual') {
          await c.query(`UPDATE property.itsm_provision SET status='manual', target='manual', updated_at=now() WHERE record_id=$1 AND status='queued'`, [r.id]);
          await c.query(`INSERT INTO property.itsm_task (record_id, title, group_id, stage, status, created_by) VALUES ($1,$2,$3,1,'open',NULL)`,
            [r.id, 'Install the software on the requester\'s device (automatic installation is switched off)', r.group_id]);
          await this.history(c, r.id, 'provisioning', 'Automatic installation is off, so a manual installation task was raised for IT.', null);
        } else {
          await c.query(`UPDATE property.itsm_provision SET target=$2, next_try_at=now(), updated_at=now() WHERE record_id=$1 AND status='queued'`, [r.id, s.provisioning_mode]);
          await this.history(c, r.id, 'provisioning', `Queued for installation through ${s.provisioning_mode === 'sccm' ? 'Microsoft Configuration Manager (SCCM)' : 'Microsoft Intune'}.`, null);
        }
      }
    }
    const steps: any[] = Array.isArray(item?.fulfilment) ? item.fulfilment : [];
    if (steps.length && !(await c.query(`SELECT 1 FROM property.itsm_task WHERE record_id=$1 LIMIT 1`, [r.id])).rowCount) {
      const first = Math.min(...steps.map((s: any) => Math.max(1, Number(s.stage) || 1)));
      for (const s of steps) {
        const st = Math.max(1, Number(s.stage) || 1);
        await c.query(`INSERT INTO property.itsm_task (record_id, title, group_id, due_date, stage, status, created_by) VALUES ($1,$2,$3, CASE WHEN $4::int IS NULL THEN NULL ELSE current_date + $4::int END, $5, $6, NULL)`,
          [r.id, String(s.title || 'Task').slice(0, 200), UUID.test(String(s.groupId)) ? s.groupId : r.group_id, s.dueDays != null ? Number(s.dueDays) : null, st, st === first ? 'open' : 'waiting']);
      }
      await this.history(c, r.id, 'task', `Fulfilment started: ${steps.length} task${steps.length === 1 ? '' : 's'} in ${new Set(steps.map((s: any) => s.stage)).size} stage(s).`, null);
    }
    if (!r.assignee_user_id) await this.autoAssign(c, r.id, r.group_id);
  }

  // ===========================================================================
  //  Self-service (My Workspace): catalogue, order, cancel, suggestions
  // ===========================================================================
  async catalogue(council: string) {
    const services = await this.tenant.query<any>(council, `SELECT id, code, name, description FROM property.itsm_catalogue_service WHERE is_active ORDER BY sort_order, name`);
    const items = await this.tenant.query<any>(council,
      `SELECT i.id, i.service_id AS "serviceId", i.code, i.name, i.description, i.item_type AS "itemType", i.form_key AS "formKey", i.cost_note AS "costNote",
              jsonb_array_length(i.approval_rules) > 0 AS "needsApproval"
         FROM property.itsm_catalogue_item i WHERE i.is_active ORDER BY i.sort_order, i.name`);
    const software = await this.tenant.query<any>(council,
      `SELECT s.id, s.code, s.name, s.publisher, l.licence_entitlements AS entitlements,
              (SELECT count(*)::int FROM property.itsm_provision p WHERE p.software_id=s.id AND p.status IN ('queued','sent','installing','installed','manual'))
            + (SELECT count(*)::int FROM property.itsm_ci_relation x WHERE l.id IS NOT NULL AND x.to_ci_id=l.id AND x.kind='installed_on') AS "inUse"
         FROM property.itsm_software s LEFT JOIN property.itsm_ci l ON l.id=s.licence_ci_id WHERE s.is_active ORDER BY s.name`);
    return { services, items, software: software.map((s: any) => ({ ...s, available: s.entitlements == null ? null : Math.max(0, Number(s.entitlements) - Number(s.inUse)) })) };
  }

  /** The questions of one catalogue item: only that item's own Form Builder screen, so ordering does not need the Forms permission. */
  async itemForm(council: string, itemId: string) {
    const item = (await this.tenant.query<any>(council, `SELECT form_key FROM property.itsm_catalogue_item WHERE id=$1 AND is_active`, [uuidOrNull(itemId, 'The catalogue item')]))[0];
    if (!item) throw new NotFoundException('That catalogue item is not available.');
    if (!item.form_key) return null;
    if (!this.lowcode) throw new BadRequestException('The questions for this item cannot be read.');
    return this.lowcode.published(council, item.form_key);
  }

  async myDevices(council: string, actor: Actor) {
    return this.tenant.query(council, `SELECT x.id, x.ci_number AS "ciNumber", x.name, k.name AS class FROM property.itsm_ci x JOIN property.itsm_ci_class k ON k.id=x.class_id
                                        WHERE x.assigned_user_id=$1 AND x.status='deployed' AND k.kind='hardware' ORDER BY x.name`, [actor.id]);
  }

  async order(council: string, actor: Actor, dto: any) {
    const item = (await this.tenant.query<any>(council, `SELECT * FROM property.itsm_catalogue_item WHERE id=$1 AND is_active`, [uuidOrNull(dto?.itemId, 'The catalogue item')]))[0];
    if (!item) throw new NotFoundException('That catalogue item is not available.');
    let submissionId: string | null = null;
    if (item.form_key) {
      if (!this.lowcode) throw new BadRequestException('The questions for this item cannot be read.');
      const sub = await this.lowcode.submit(council, item.form_key, dto?.answers || {}, { userId: actor.id });
      submissionId = sub.id;
    }
    let software: any = null; let deviceId: string | null = null;
    if (item.item_type === 'software') {
      software = (await this.tenant.query<any>(council, `SELECT s.*, l.licence_entitlements, l.owner_user_id AS licence_owner FROM property.itsm_software s LEFT JOIN property.itsm_ci l ON l.id=s.licence_ci_id WHERE s.id=$1 AND s.is_active`,
        [uuidOrNull(dto?.softwareId, 'The software')]))[0];
      if (!software) throw new BadRequestException('Choose the software you need from the list.');
      deviceId = uuidOrNull(dto?.deviceCiId, 'The device');
      const mine = await this.myDevices(council, actor);
      if (!deviceId || !mine.some((d: any) => d.id === deviceId)) throw new BadRequestException('Choose which of your devices the software goes on.');
      const cat = await this.catalogue(council);
      const sw = cat.software.find((s: any) => s.id === software.id);
      if (sw && sw.available === 0) throw new BadRequestException(`All ${sw.entitlements} licences for ${software.name} are in use. IT can tell you about buying another.`);
    }
    const title = item.item_type === 'software' ? `${item.name}: ${software.name}` : item.name;
    const created = await this.create(council, { ...actor, permissions: [...(actor.permissions || []), 'itsm.edit'] }, {
      recordType: 'service_request', title, description: text(dto?.note, 4000), categoryId: item.category_id, catalogueItemId: item.id,
      formSubmissionId: submissionId, groupId: item.group_id, impact: 3, urgency: 3, ciIds: deviceId ? [deviceId] : [], channel: 'self_service',
    }, {});
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, created.id, true);
      await c.query(`UPDATE property.itsm_record SET channel='self_service', requester_user_id=$2, affected_user_id=$2 WHERE id=$1`, [r.id, actor.id]);
      r.requester_user_id = actor.id;
      if (software) await c.query(`INSERT INTO property.itsm_provision (record_id, software_id, device_ci_id, target, status) VALUES ($1,$2,$3,'manual','queued')`, [r.id, software.id, deviceId]);
      const rows = await this.buildApprovals(c, r, item.approval_rules || [], { softwareOwner: software?.owner_user_id || software?.licence_owner || null });
      if (rows.length) {
        await c.query(`UPDATE property.itsm_record SET approval_state='pending' WHERE id=$1`, [r.id]);
        await this.move(council, c, actor, r, 'awaiting_approval', { note: 'Waiting for approval' }, true);
        for (const a of rows.filter((x: any) => x.status === 'pending')) await this.tell(council, c, a.approver_user_id, `Approval needed: ${r.reference}`, `${title}, ordered by ${actor.displayName || 'a colleague'}.`, r.id);
      } else {
        await this.move(council, c, actor, r, 'assigned', { note: 'No approval needed' }, true);
        await this.startFulfilment(council, c, actor, await this.load(c, r.id, true));
      }
    });
    return this.get(council, actor, created.id);
  }

  async myRecords(council: string, actor: Actor) {
    return this.tenant.query(council,
      `SELECT ${ItsmService.LIST_COLS} FROM ${ItsmService.LIST_FROM} WHERE (r.requester_user_id=$1 OR r.affected_user_id=$1) ORDER BY r.created_at DESC LIMIT 200`, [actor.id]);
  }

  /** The requester cancels their own record before fulfilment starts. */
  async cancelOwn(council: string, actor: Actor, id: string, reason: string) {
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = await this.load(c, id, true);
      if (r.requester_user_id !== actor.id) throw new NotFoundException('There is no such IT record.');
      const st = await this.status(c, r.record_type, r.status_code);
      if (st?.is_final || st?.is_resolved || r.status_code === 'in_progress' || (await c.query(`SELECT 1 FROM property.itsm_task WHERE record_id=$1 AND status='done'`, [id])).rowCount) {
        throw new BadRequestException('IT has already started on this, so it cannot be cancelled here. Add a comment asking IT to stop.');
      }
      await c.query(`UPDATE property.itsm_task SET status='cancelled' WHERE record_id=$1 AND status IN ('open','waiting')`, [id]);
      await c.query(`UPDATE property.itsm_approval SET status='skipped' WHERE record_id=$1 AND status IN ('pending','waiting')`, [id]);
      await c.query(`UPDATE property.itsm_provision SET status='cancelled' WHERE record_id=$1 AND status IN ('queued','manual')`, [id]);
      await this.move(council, c, actor, r, 'cancelled', { reason: text(reason) || 'Cancelled by the requester' }, true);
      if (r.assignee_user_id) await this.tell(council, c, r.assignee_user_id, `${r.reference} cancelled by the requester`, r.title, id);
    });
    return this.get(council, actor, id);
  }

  /** Knowledge suggestions while somebody types an incident (deflection). Published IT articles only. */
  async suggest(council: string, q: string) {
    const words = String(q || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2).slice(0, 12);
    if (!words.length) return [];
    return this.tenant.query(council,
      `SELECT a.id, a.article_number AS "articleNumber", a.title, a.summary, a.article_type AS "articleType",
              ts_rank(to_tsvector('english', concat_ws(' ', a.title, a.summary, a.tags::text, property.search_strip(a.external_body))), q) AS rank
         FROM property.kb_article a LEFT JOIN property.kb_category k ON k.id=a.category_id, to_tsquery('english', $1) q
        WHERE a.status='published' AND (k.is_it OR a.article_type IN ('solution','how_to','known_error'))
          AND to_tsvector('english', concat_ws(' ', a.title, a.summary, a.tags::text, property.search_strip(a.external_body))) @@ q
        ORDER BY rank DESC LIMIT 5`, [words.map((w) => `${w}:*`).join(' | ')]);
  }

  // ===========================================================================
  //  Service level sweep, auto-close and warranty alerts
  // ===========================================================================
  async sweep(council: string) {
    const out = { warnings: 0, breaches: 0, closed: 0, warranty: 0 };
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.reference, r.title, r.group_id, r.assignee_user_id, r.created_at, r.response_due, r.resolution_due, r.responded_at, r.record_type, r.priority,
              p.warn_pct, g.leader_user_id
         FROM property.itsm_record r LEFT JOIN property.itsm_sla_policy p ON p.record_type=r.record_type AND p.priority=r.priority
         LEFT JOIN property.sr_action_group g ON g.id=r.group_id
        WHERE ${OPEN_PREDICATE} AND r.paused_at IS NULL AND (r.response_due IS NOT NULL OR r.resolution_due IS NOT NULL)`).catch(() => [] as any[]);
    const now = Date.now();
    for (const r of rows) {
      for (const target of ['response', 'resolution'] as const) {
        const due = target === 'response' ? (r.responded_at ? null : r.response_due) : r.resolution_due;
        if (!due) continue;
        const dueMs = new Date(due).getTime(); const start = new Date(r.created_at).getTime();
        const warnAt = start + (dueMs - start) * (Number(r.warn_pct || 75) / 100);
        const kind = now > dueMs ? 'breach' : now > warnAt ? 'warning' : null;
        if (!kind) continue;
        const fired = await this.tenant.withUser(council, null, async (c) => {
          const ins = await c.query(`INSERT INTO property.itsm_sla_event (record_id, target, kind, due_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`, [r.id, target, kind, due]);
          if (!ins.rowCount) return false;
          if (kind === 'breach') {
            await c.query(`UPDATE property.itsm_record SET ${target}_breached=true WHERE id=$1`, [r.id]);
            await this.history(c, r.id, 'sla', `The ${target} target was missed. Escalated to the team lead.`, null, { target });
            await this.tell(council, c, r.leader_user_id, `${r.reference}: ${target} target missed`, r.title, r.id);
          } else {
            await this.history(c, r.id, 'sla', `The ${target} target is close.`, null, { target });
          }
          await this.tell(council, c, r.assignee_user_id, `${r.reference}: ${target} target ${kind === 'breach' ? 'missed' : 'close'}`, r.title, r.id);
          return true;
        }).catch(() => false);
        if (fired) out[kind === 'breach' ? 'breaches' : 'warnings']++;
      }
    }
    // Resolved records close themselves after the council's number of days.
    const s = await this.settings(null, council).catch(() => null);
    if (s && Number(s.auto_close_days) > 0) {
      const old = await this.tenant.query<any>(council,
        `SELECT r.id FROM property.itsm_record r JOIN property.itsm_status st ON st.record_type=r.record_type AND st.code=r.status_code
          WHERE st.is_resolved AND NOT st.is_final AND r.record_type IN ('incident','service_request','problem') AND r.resolved_at < now() - make_interval(days => $1::int) LIMIT 200`,
        [Number(s.auto_close_days)]).catch(() => [] as any[]);
      for (const o of old) {
        await this.tenant.withUser(council, null, async (c) => {
          const r = await this.load(c, o.id, true);
          await this.move(council, c, { id: null, permissions: [] }, r, 'closed', { note: `Closed automatically ${s.auto_close_days} days after it was resolved` }, true);
        }).then(() => out.closed++).catch(() => undefined);
      }
    }
    // Warranties ending within 30 days: told once to everybody who manages IT assets.
    const ending = await this.tenant.query<any>(council,
      `SELECT x.id, x.ci_number, x.name, x.warranty_expires FROM property.itsm_ci x
        WHERE x.warranty_expires BETWEEN current_date AND current_date + 30 AND x.status NOT IN ('retired','disposed')
          AND NOT EXISTS (SELECT 1 FROM property.itsm_ci_event e WHERE e.ci_id=x.id AND e.kind='warranty_alert' AND e.note = x.warranty_expires::text) LIMIT 500`).catch(() => [] as any[]);
    if (ending.length) {
      await this.tenant.withUser(council, null, async (c) => {
        const managers = await this.usersWith(c, 'itsm.assets');
        for (const x of ending) {
          await c.query(`INSERT INTO property.itsm_ci_event (ci_id, kind, note) VALUES ($1,'warranty_alert',$2)`, [x.id, String(x.warranty_expires).slice(0, 10)]);
          for (const m of managers) {
            await c.query(`INSERT INTO property.staff_notification (user_id, kind, title, body, link_kind, link_id) VALUES ($1,'itsm',$2,$3,'itsm_ci',$4)`,
              [m, `Warranty ending: ${x.ci_number}`, `${x.name}: the warranty ends on ${String(x.warranty_expires).slice(0, 10)}.`, x.id]);
          }
          out.warranty++;
        }
      }).catch(() => undefined);
    }
    return out;
  }

  // ===========================================================================
  //  Dashboard (ITSM-06): every tile carries the filter its list uses
  // ===========================================================================
  async dashboard(council: string, actor: Actor) {
    if (!this.agent(actor)) throw new ForbiddenException('The IT dashboard needs the IT Service Management view permission.');
    const Q = <T = any>(sql: string, p: any[] = []) => this.tenant.query<T>(council, sql, p);
    const openInc = { recordType: 'incident', open: 'true' };
    const byPriority = await Promise.all([1, 2, 3, 4].map(async (p) => ({ priority: p, label: PRIORITY_LABEL[p], count: await this.count(council, { ...openInc, priority: p }), filter: { ...openInc, priority: p } })));
    const byGroup = (await Q<any>(`SELECT g.id, g.name, count(r.id)::int AS n FROM property.sr_action_group g LEFT JOIN property.itsm_record r ON r.group_id=g.id AND r.record_type='incident' AND ${OPEN_PREDICATE}
                                    WHERE g.domain='itsm' AND g.is_active GROUP BY g.id, g.name ORDER BY n DESC, g.name`))
      .map((g) => ({ ...g, filter: { ...openInc, groupId: g.id } }));
    const ageing = await Promise.all([[0, 2, 'Under 2 days'], [2, 7, '2 to 7 days'], [7, 30, '7 to 30 days'], [30, null, 'Over 30 days']].map(async ([min, max, label]) => {
      const f: any = { ...openInc, ageMin: min }; if (max != null) f.ageMax = max;
      return { label, count: await this.count(council, f), filter: f };
    }));
    const resolvedFilter = { recordType: 'incident', closed: 'true' };
    const resolved = await this.count(council, resolvedFilter);
    const breachedResolved = await this.count(council, { ...resolvedFilter, breached: 'true' });
    const breaches = (await Q<any>(`SELECT COALESCE(r.breach_reason_code,'') AS code, COALESCE(b.label, CASE WHEN r.breach_reason_code IS NULL THEN 'No reason given' ELSE r.breach_reason_code END) AS label, count(*)::int AS n
                                      FROM property.itsm_record r LEFT JOIN property.sr_breach_reason b ON b.code=r.breach_reason_code
                                     WHERE (r.response_breached OR r.resolution_breached) GROUP BY 1,2 ORDER BY n DESC`))
      .map((b) => ({ ...b, filter: b.code ? { breached: 'true', breachReason: b.code } : { breached: 'true' } }));
    const trend = await Q<any>(`SELECT to_char(w, 'DD/MM') AS label,
            (SELECT count(*)::int FROM property.itsm_record r WHERE r.record_type='incident' AND r.created_at >= w AND r.created_at < w + interval '7 days') AS opened,
            (SELECT count(*)::int FROM property.itsm_record r WHERE r.record_type='incident' AND r.resolved_at >= w AND r.resolved_at < w + interval '7 days') AS resolved
         FROM generate_series(date_trunc('week', now()) - interval '11 weeks', date_trunc('week', now()), interval '7 days') w ORDER BY w`);
    const fcr = (await Q<any>(`SELECT count(*) FILTER (WHERE first_contact)::int AS f, count(*)::int AS n FROM property.itsm_record r WHERE r.record_type='incident' AND r.resolved_at IS NOT NULL`))[0];
    const reopened = await this.count(council, { recordType: 'incident', reopened: 'true' });
    const allInc = await this.count(council, { recordType: 'incident' });
    const topCategories = (await Q<any>(`SELECT k.id, k.name, count(*)::int AS n FROM property.itsm_record r JOIN property.itsm_category k ON k.id=r.category_id
                                           WHERE r.record_type IN ('incident','service_request') AND r.created_at > now() - interval '90 days' GROUP BY k.id, k.name ORDER BY n DESC LIMIT 8`))
      .map((k) => ({ ...k, filter: { categoryId: k.id, createdFrom: new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10) } }));
    const changes = (await Q<any>(`SELECT s.code, s.label, count(r.id)::int AS n FROM property.itsm_status s LEFT JOIN property.itsm_record r ON r.record_type='change' AND r.status_code=s.code
                                     WHERE s.record_type='change' GROUP BY s.code, s.label, s.sort_order ORDER BY s.sort_order`))
      .map((x) => ({ ...x, filter: { recordType: 'change', status: x.code } }));
    const pir = (await Q<any>(`SELECT count(*) FILTER (WHERE pir_outcome='successful')::int AS ok, count(*) FILTER (WHERE pir_outcome IS NOT NULL)::int AS n FROM property.itsm_record WHERE record_type='change'`))[0];
    const problemsOpen = await this.count(council, { recordType: 'problem', open: 'true' });
    const effortGroup = await Q<any>(`SELECT COALESCE(g.name,'No team') AS name, sum(te.minutes)::int AS minutes FROM property.itsm_time_entry te JOIN property.itsm_record r ON r.id=te.record_id
                                        LEFT JOIN property.sr_action_group g ON g.id=r.group_id WHERE te.work_date > current_date - 90 GROUP BY 1 ORDER BY minutes DESC LIMIT 10`);
    const effortPerson = await Q<any>(`SELECT u.display_name AS name, sum(te.minutes)::int AS minutes FROM property.itsm_time_entry te JOIN platform.app_user u ON u.id=te.user_id
                                         WHERE te.work_date > current_date - 90 GROUP BY 1 ORDER BY minutes DESC LIMIT 10`);
    const demand = (await Q<any>(`SELECT g.id, g.name, count(r.id)::int AS open,
            (SELECT count(*)::int FROM property.sr_action_group_member m WHERE m.group_id=g.id AND m.is_active) AS members
         FROM property.sr_action_group g LEFT JOIN property.itsm_record r ON r.group_id=g.id AND ${OPEN_PREDICATE}
        WHERE g.domain='itsm' AND g.is_active GROUP BY g.id, g.name ORDER BY open DESC`)).map((d) => ({ ...d, perMember: d.members ? Math.round((d.open / d.members) * 10) / 10 : null, filter: { open: 'true', groupId: d.id } }));
    const assets = await Q<any>(`SELECT status, count(*)::int AS n, COALESCE(sum(cost),0)::numeric AS cost FROM property.itsm_ci GROUP BY status ORDER BY status`);
    const warranty = (await Q<any>(`SELECT count(*)::int AS n FROM property.itsm_ci WHERE warranty_expires BETWEEN current_date AND current_date + 90 AND status NOT IN ('retired','disposed')`))[0].n;
    const risks = (await Q<any>(`SELECT risk, count(*)::int AS n FROM property.itsm_record r WHERE r.record_type='change' AND risk IS NOT NULL AND ${OPEN_PREDICATE} GROUP BY risk`))
      .map((x) => ({ ...x, filter: { recordType: 'change', open: 'true', risk: x.risk } }));
    const openTotal = await this.count(council, openInc);
    return {
      openIncidents: { count: openTotal, filter: openInc }, byPriority, byGroup, ageing,
      slaCompliance: { resolved, breached: breachedResolved, pct: resolved ? Math.round(((resolved - breachedResolved) / resolved) * 1000) / 10 : null, filter: resolvedFilter, breachedFilter: { ...resolvedFilter, breached: 'true' } },
      breaches, trend, firstContact: { resolved: fcr.n, first: fcr.f, pct: fcr.n ? Math.round((fcr.f / fcr.n) * 1000) / 10 : null },
      reopenRate: { reopened, total: allInc, pct: allInc ? Math.round((reopened / allInc) * 1000) / 10 : null, filter: { recordType: 'incident', reopened: 'true' } },
      topCategories, changes, changeSuccess: { reviewed: pir.n, successful: pir.ok, pct: pir.n ? Math.round((pir.ok / pir.n) * 1000) / 10 : null },
      problemsOpen: { count: problemsOpen, filter: { recordType: 'problem', open: 'true' } },
      effortByGroup: effortGroup, effortByPerson: effortPerson, demand, assets, warrantyExpiring: warranty,
      assetCost: assets.reduce((s: number, a: any) => s + Number(a.cost || 0), 0), changeRisks: risks,
    };
  }

  // ===========================================================================
  //  The change calendar, with clash warnings
  // ===========================================================================
  async changeCalendar(council: string, actor: Actor, from?: string, to?: string) {
    if (!this.agent(actor)) throw new ForbiddenException('The change calendar needs the IT Service Management view permission.');
    const f = /^\d{4}-\d{2}-\d{2}$/.test(String(from)) ? from : new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const t = /^\d{4}-\d{2}-\d{2}$/.test(String(to)) ? to : new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.reference, r.title, r.change_type AS "changeType", r.risk, r.status_code AS status, s.label AS "statusLabel", r.window_start AS "windowStart", r.window_end AS "windowEnd",
              (SELECT array_agg(ci_id) FROM property.itsm_record_ci WHERE record_id=r.id) AS cis
         FROM property.itsm_record r LEFT JOIN property.itsm_status s ON s.record_type=r.record_type AND s.code=r.status_code
        WHERE r.record_type='change' AND r.window_start IS NOT NULL AND r.window_end IS NOT NULL AND r.window_start < ($2::date + 1) AND r.window_end > $1::date
          AND r.status_code NOT IN ('rejected','cancelled') ORDER BY r.window_start`, [f, t]);
    for (const a of rows) {
      a.clashes = rows.filter((b: any) => b.id !== a.id && new Date(b.windowStart) < new Date(a.windowEnd) && new Date(a.windowStart) < new Date(b.windowEnd))
        .map((b: any) => ({ id: b.id, reference: b.reference, sameCi: (a.cis || []).some((x: string) => (b.cis || []).includes(x)) }));
    }
    return { from: f, to: t, changes: rows };
  }

  /** Clashes for one proposed window, so the change form can warn before saving. */
  async clashes(council: string, id: string | null, start: string, end: string) {
    if (!start || !end) return [];
    return this.tenant.query(council,
      `SELECT r.id, r.reference, r.title, r.window_start AS "windowStart", r.window_end AS "windowEnd" FROM property.itsm_record r
        WHERE r.record_type='change' AND r.status_code NOT IN ('rejected','cancelled','closed') AND r.id IS DISTINCT FROM $1::uuid
          AND r.window_start < $3::timestamptz AND r.window_end > $2::timestamptz ORDER BY r.window_start`, [id, start, end]);
  }
}

function esc(s: any): string { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function stripHtml(s: string): string { return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim(); }
