import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { hasPermission } from '../auth/auth.decorators';

/* =============================================================================
 * THE REQUEST WORKFLOW ENGINE (build 32, 22 November 2026: CRM compliance pack,
 * items 1 to 6).
 *
 *   1  Automatic branching. A transition may carry conditions on the request's
 *      fields. When a stage finishes, the first transition (in rule order)
 *      whose conditions are met is taken; failing that, the default one; with
 *      neither, the officer chooses. The history records which rule moved it.
 *   2  Allowed transitions are enforced. Every status change goes through
 *      SrService.changeStatus, which asks `checkMove` here. A move the workflow
 *      does not allow is refused with the moves that are allowed; a user with
 *      requests.override_workflow may make it with a reason, which is recorded.
 *      A request with no workflow, or a workflow with no transitions, keeps
 *      today's behaviour.
 *   3  Reopening a finalised request needs requests.reopen and a reason.
 *   4  Parallel branches: entering a stage with branches opens each one with
 *      its own team, officer, service level and checklist; the stage finishes
 *      when all (or any, as the stage says) are done.
 *   5  Versions: editing a published workflow edits its draft; publishing the
 *      draft makes it the version new requests use; running requests stay on
 *      their version unless an administrator moves them.
 *   6  Dependencies: an action cannot be completed until the actions it waits
 *      for are complete.
 * ===========================================================================*/

export const OPERATORS = ['equals', 'not_equals', 'in', 'is_empty', 'is_not_empty', 'greater_than', 'less_than'] as const;
export const CONDITION_FIELDS = ['type', 'category', 'priority', 'hazard', 'claim', 'channel', 'suburb', 'zone'] as const;
const FIELD_LABEL: Record<string, string> = { type: 'Request type', category: 'Category', priority: 'Priority', hazard: 'Hazard', claim: 'Possible claim', channel: 'Channel', suburb: 'Suburb', zone: 'Zone' };
const OP_LABEL: Record<string, string> = { equals: 'is', not_equals: 'is not', in: 'is one of', is_empty: 'is empty', is_not_empty: 'is not empty', greater_than: 'is more than', less_than: 'is less than' };
const PRIORITY_RANK: Record<string, number> = { low: 1, normal: 2, high: 3, urgent: 4 };

export type Condition = { field: string; op: string; value?: any };

/** A condition in words, for the history and the screen. */
export function describeCondition(c: Condition): string {
  const f = c.field?.startsWith('custom:') ? `"${c.field.slice(7)}"` : (FIELD_LABEL[c.field] || c.field);
  const v = Array.isArray(c.value) ? c.value.join(', ') : c.value;
  return ['is_empty', 'is_not_empty'].includes(c.op) ? `${f} ${OP_LABEL[c.op]}` : `${f} ${OP_LABEL[c.op] || c.op} ${v ?? ''}`.trim();
}

/** One condition against the request's facts. Text compares without case. */
export function testCondition(facts: Record<string, any>, c: Condition): boolean {
  const raw = c.field?.startsWith('custom:') ? facts.custom?.[c.field.slice(7)] : facts[c.field];
  const vals = (Array.isArray(raw) ? raw : [raw]).filter((x) => x != null && String(x).trim() !== '').map((x) => String(x).trim().toLowerCase());
  const want = (Array.isArray(c.value) ? c.value : String(c.value ?? '').split(',')).map((x: any) => String(x).trim().toLowerCase()).filter(Boolean);
  const num = (x: any) => (c.field === 'priority' && PRIORITY_RANK[String(x).toLowerCase()] ? PRIORITY_RANK[String(x).toLowerCase()] : Number(x));
  switch (c.op) {
    case 'is_empty': return vals.length === 0;
    case 'is_not_empty': return vals.length > 0;
    case 'equals': return want.length > 0 && vals.some((v) => v === want[0]);
    case 'not_equals': return !(want.length > 0 && vals.some((v) => v === want[0]));
    case 'in': return vals.some((v) => want.includes(v));
    case 'greater_than': return vals.length > 0 && want.length > 0 && vals.some((v) => Number.isFinite(num(v)) && num(v) > num(want[0]));
    case 'less_than': return vals.length > 0 && want.length > 0 && vals.some((v) => Number.isFinite(num(v)) && num(v) < num(want[0]));
    default: return false;
  }
}

export function matchRule(facts: Record<string, any>, conditions: Condition[], mode: 'all' | 'any'): boolean {
  if (!conditions.length) return false;
  return mode === 'any' ? conditions.some((c) => testCondition(facts, c)) : conditions.every((c) => testCondition(facts, c));
}

/** A point inside a GeoJSON Polygon or MultiPolygon (ray casting, holes respected). */
export function pointInGeometry(x: number, y: number, g: any): boolean {
  const ring = (r: number[][]) => {
    let inside = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if (((yi > y) !== (yj > y)) && x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi) inside = !inside;
    }
    return inside;
  };
  const poly = (p: number[][][]) => p.length > 0 && ring(p[0]) && !p.slice(1).some((h) => ring(h));
  if (!g) return false;
  if (g.type === 'Polygon') return poly(g.coordinates || []);
  if (g.type === 'MultiPolygon') return (g.coordinates || []).some((p: any) => poly(p));
  if (g.type === 'Feature') return pointInGeometry(x, y, g.geometry);
  return false;
}

@Injectable()
export class SrWorkflowEngine {
  constructor(private readonly tenant: TenantService) {}

  async permsOf(c: any, user: string | null): Promise<string[]> {
    if (!user) return [];
    const r = (await c.query(
      `SELECT platform.user_permissions(u.id, r.permissions) AS p FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [user])).rows[0];
    return Array.isArray(r?.p) ? r.p : [];
  }

  /** Everything a condition can be tested against, read once. */
  async factsFor(c: any, requestId: string) {
    const r = (await c.query(
      `SELECT sr.id, sr.priority, sr.is_possible_hazard AS hazard, sr.is_possible_claim AS claim, sr.channel, sr.intake_data AS custom,
              sr.latitude, sr.longitude, sr.property_id, t.code AS type_code, t.name AS type_name, cat.code AS cat_code, cat.name AS cat_name,
              su.name AS suburb
         FROM property.service_request sr
         LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
         LEFT JOIN property.sr_category cat ON cat.id=COALESCE(sr.category_id, t.category_id)
         LEFT JOIN property.property p ON p.id=sr.property_id
         LEFT JOIN property.street s ON s.id=p.street_id
         LEFT JOIN property.suburb su ON su.id=s.suburb_id
        WHERE sr.id=$1`, [requestId])).rows[0];
    if (!r) throw new NotFoundException('Service request not found');
    const zones = await this.zonesAt(c, r);
    return {
      type: [r.type_code, r.type_name].filter(Boolean), category: [r.cat_code, r.cat_name].filter(Boolean),
      priority: r.priority || 'normal', hazard: r.hazard ? 'yes' : 'no', claim: r.claim ? 'yes' : 'no',
      channel: r.channel || '', suburb: r.suburb || '', zone: zones.map((z) => z.name), ward: zones.filter((z) => z.kind === 'ward').map((z) => z.name),
      zones, custom: r.custom || {},
    } as Record<string, any>;
  }

  /** The zones (and wards) a request's point falls in: its own coordinates, or its property's. */
  async zonesAt(c: any, r: { latitude?: any; longitude?: any; property_id?: string | null }) {
    let x = r.longitude != null ? Number(r.longitude) : NaN, y = r.latitude != null ? Number(r.latitude) : NaN;
    if ((!Number.isFinite(x) || !Number.isFinite(y)) && r.property_id) {
      const g = (await c.query(`SELECT geometry FROM property.property WHERE id=$1`, [r.property_id])).rows[0]?.geometry;
      if (g?.type === 'Point' && Array.isArray(g.coordinates)) { x = Number(g.coordinates[0]); y = Number(g.coordinates[1]); }
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return [] as Array<{ id: string; name: string; kind: string; layerId: string }>;
    const cands = (await c.query(
      `SELECT z.id, z.name, z.geometry, l.kind, l.id AS layer_id FROM property.sr_zone z JOIN property.sr_zone_layer l ON l.id=z.layer_id
        WHERE $1 BETWEEN COALESCE(z.min_x,-1e9) AND COALESCE(z.max_x,1e9) AND $2 BETWEEN COALESCE(z.min_y,-1e9) AND COALESCE(z.max_y,1e9)`, [x, y])).rows;
    return cands.filter((z: any) => pointInGeometry(x, y, z.geometry)).map((z: any) => ({ id: z.id, name: z.name, kind: z.kind, layerId: z.layer_id }));
  }

  private async stepNames(c: any, workflowId: string) {
    const rows = (await c.query(`SELECT ws.seq, COALESCE(ws.name, s.name) AS name FROM property.sr_workflow_step ws JOIN property.sr_status s ON s.id=ws.status_id WHERE ws.workflow_id=$1`, [workflowId])).rows;
    return new Map<number, string>(rows.map((r: any) => [Number(r.seq), r.name]));
  }

  /**
   * Item 2 and 3: may this request move to that status? Returns what to record.
   * Throws a plain-words refusal when it may not.
   */
  async checkMove(c: any, user: string | null, sr: any, target: { id: string; is_final: boolean }, dto: any) {
    const out: { toSeq: number | null; kind: string | null; detail: any; reopen: boolean; note?: string } = { toSeq: null, kind: null, detail: null, reopen: false };
    const cur = (await c.query(`SELECT is_final, name FROM property.sr_status WHERE id=$1`, [sr.status_id])).rows[0];
    // Item 3. Reopening a finalised request.
    if (cur?.is_final === true && target.is_final !== true && sr.is_draft !== true) {
      const perms = await this.permsOf(c, user);
      if (!user || !hasPermission(perms, 'requests.reopen')) throw new ForbiddenException('Reopening a finalised request needs the Reopen finalised requests permission. Ask a team leader or an administrator.');
      const reason = String(dto.reopenReason || dto.reason || dto.comment || '').trim();
      if (!reason) throw new BadRequestException('Say why the request is being reopened. The reason is recorded in its history and can be shared with the customer.');
      out.reopen = true; out.kind = 'reopen'; out.detail = { reason }; out.note = `Reopened: ${reason.slice(0, 400)}`;
    }
    if (!sr.workflow_id) return out;
    /* A workflow carried over from before build 32 lets any move through until
       an administrator ticks "Only allow the moves ticked below". */
    const enforce = (await c.query(`SELECT enforce_transitions FROM property.sr_workflow WHERE id=$1`, [sr.workflow_id])).rows[0]?.enforce_transitions !== false;
    // The step the target status belongs to: the one asked for, else one allowed from here, else the first.
    const steps = (await c.query(`SELECT seq FROM property.sr_workflow_step WHERE workflow_id=$1 AND status_id=$2 ORDER BY seq`, [sr.workflow_id, target.id])).rows.map((r: any) => Number(r.seq));
    const trans = (await c.query(`SELECT from_seq, to_seq FROM property.sr_workflow_transition WHERE workflow_id=$1`, [sr.workflow_id])).rows;
    const curSeq = sr.current_step_seq == null ? null : Number(sr.current_step_seq);
    const allowedTo = new Set<number>(trans.filter((t: any) => Number(t.from_seq) === curSeq).map((t: any) => Number(t.to_seq)));
    let toSeq: number | null = dto.toSeq != null && steps.includes(Number(dto.toSeq)) ? Number(dto.toSeq) : null;
    if (toSeq == null && steps.length) toSeq = steps.find((s: number) => allowedTo.has(s)) ?? steps.find((s: number) => s === curSeq) ?? steps[0];
    out.toSeq = toSeq;
    // Not governed: no transitions configured, no current step, the status is not a stage, or staying put.
    if (!trans.length || curSeq == null || toSeq == null || toSeq === curSeq || out.reopen) return out;
    if (allowedTo.has(toSeq) || !enforce) return out;
    const names = await this.stepNames(c, sr.workflow_id);
    const allowedNames = Array.from(allowedTo).sort((a, b) => a - b).map((s) => names.get(s) || `stage ${s}`);
    if (dto.override === true) {
      const perms = await this.permsOf(c, user);
      if (!user || !hasPermission(perms, 'requests.override_workflow')) throw new ForbiddenException('Moving a request outside its workflow needs the Override the workflow permission.');
      const reason = String(dto.overrideReason || '').trim();
      if (!reason) throw new BadRequestException('Give a reason for moving the request outside its workflow. It is recorded in the history.');
      out.kind = 'override';
      out.detail = { reason, from: names.get(curSeq) || null, to: names.get(toSeq) || null, allowed: allowedNames };
      out.note = `Moved outside the workflow, from "${names.get(curSeq) || curSeq}" to "${names.get(toSeq) || toSeq}": ${reason.slice(0, 400)}`;
      return out;
    }
    const err: any = new BadRequestException(allowedNames.length
      ? `The workflow does not allow a move from "${names.get(curSeq) || curSeq}" to "${names.get(toSeq) || toSeq}". From "${names.get(curSeq) || curSeq}" it can move to: ${allowedNames.join(', ')}.`
      : `The workflow does not allow this request to move on from "${names.get(curSeq) || curSeq}".`);
    throw err;
  }

  /** Item 1: which transition a finished stage takes, and why. */
  async pickTransition(c: any, requestId: string, workflowId: string, fromSeq: number) {
    const trans = (await c.query(
      `SELECT id, to_seq, conditions, match_mode, is_default, rule_order, name FROM property.sr_workflow_transition
        WHERE workflow_id=$1 AND from_seq=$2 ORDER BY rule_order, to_seq`, [workflowId, fromSeq])).rows;
    if (!trans.length) return { kind: 'none' as const, options: [] as number[] };
    const facts = await this.factsFor(c, requestId);
    const names = await this.stepNames(c, workflowId);
    for (const t of trans) {
      const conds: Condition[] = Array.isArray(t.conditions) ? t.conditions : [];
      if (conds.length && matchRule(facts, conds, t.match_mode === 'any' ? 'any' : 'all')) {
        return { kind: 'rule' as const, toSeq: Number(t.to_seq), transitionId: t.id,
          why: `${t.name ? `Rule "${t.name}": ` : ''}${conds.map(describeCondition).join(t.match_mode === 'any' ? ' or ' : ' and ')}, so it moved to "${names.get(Number(t.to_seq)) || t.to_seq}"` };
      }
    }
    const def = trans.find((t: any) => t.is_default);
    if (def) return { kind: 'default' as const, toSeq: Number(def.to_seq), transitionId: def.id, why: `No rule matched, so it took the default move to "${names.get(Number(def.to_seq)) || def.to_seq}"` };
    const unconditional = trans.filter((t: any) => !(Array.isArray(t.conditions) && t.conditions.length));
    if (unconditional.length === 1) return { kind: 'default' as const, toSeq: Number(unconditional[0].to_seq), transitionId: unconditional[0].id, why: `It moved to "${names.get(Number(unconditional[0].to_seq)) || unconditional[0].to_seq}", the only move from this stage` };
    return { kind: 'choose' as const, options: unconditional.map((t: any) => Number(t.to_seq)) };
  }

  /** Item 4 and 6: what entering a stage sets up for the request. */
  async enterStep(c: any, requestId: string, workflowId: string, seq: number) {
    const step = (await c.query(`SELECT id, action_group_id FROM property.sr_workflow_step WHERE workflow_id=$1 AND seq=$2`, [workflowId, seq])).rows[0];
    if (!step) return { actionGroupId: null };
    const actions = (await c.query(`SELECT seq FROM property.sr_workflow_step_action WHERE step_id=$1`, [step.id])).rows;
    for (const a of actions) {
      await c.query(`INSERT INTO property.sr_request_action (request_id, workflow_id, step_seq, action_seq) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [requestId, workflowId, seq, Number(a.seq)]);
    }
    const branches = (await c.query(`SELECT seq, name, action_group_id, officer_user_id, sla_hours, checklist FROM property.sr_workflow_step_branch WHERE step_id=$1 ORDER BY seq`, [step.id])).rows;
    for (const b of branches) {
      const officer = b.officer_user_id ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [b.officer_user_id])).rows[0]?.display_name || null : null;
      const checklist = (Array.isArray(b.checklist) ? b.checklist : []).map((label: any) => ({ label: String(label?.label ?? label), done: false }));
      await c.query(
        `INSERT INTO property.sr_request_branch (request_id, workflow_id, step_seq, branch_seq, name, action_group_id, officer_user_id, officer_name, sla_due_at, checklist, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8, CASE WHEN $9::numeric IS NULL THEN NULL ELSE now() + ($9::numeric || ' hours')::interval END, $10::jsonb, 'open')
         ON CONFLICT (request_id, workflow_id, step_seq, branch_seq) DO UPDATE SET status='open', completed_by=NULL, completed_at=NULL, checklist=EXCLUDED.checklist,
           sla_due_at=EXCLUDED.sla_due_at, action_group_id=EXCLUDED.action_group_id, officer_user_id=EXCLUDED.officer_user_id, officer_name=EXCLUDED.officer_name`,
        [requestId, workflowId, seq, Number(b.seq), b.name, b.action_group_id, b.officer_user_id, officer, b.sla_hours, JSON.stringify(checklist)]);
    }
    return { actionGroupId: step.action_group_id as string | null };
  }

  /** The current stage's checklist for a request, with what each action waits for. */
  async actionsFor(council: string, requestId: string) {
    return this.tenant.withUser(council, null, async (c) => this.actionsIn(c, requestId));
  }
  async actionsIn(c: any, requestId: string) {
    const sr = (await c.query(`SELECT workflow_id, current_step_seq FROM property.service_request WHERE id=$1`, [requestId])).rows[0];
    if (!sr) throw new NotFoundException('Service request not found');
    if (!sr.workflow_id) return { stage: null, actions: [], branches: [], joinRule: 'all' };
    const steps = (await c.query(
      `SELECT ws.id, ws.seq, COALESCE(ws.name, s.name) AS name, ws.join_rule FROM property.sr_workflow_step ws JOIN property.sr_status s ON s.id=ws.status_id
        WHERE ws.workflow_id=$1 ORDER BY ws.seq`, [sr.workflow_id])).rows;
    const cur = steps.find((s: any) => Number(s.seq) === Number(sr.current_step_seq));
    const defs = (await c.query(
      `SELECT ws.seq AS step_seq, a.seq AS action_seq, a.label, a.is_required, a.depends_on FROM property.sr_workflow_step_action a
         JOIN property.sr_workflow_step ws ON ws.id=a.step_id WHERE ws.workflow_id=$1`, [sr.workflow_id])).rows;
    const done = new Map<string, any>((await c.query(
      `SELECT ra.step_seq, ra.action_seq, ra.done, ra.done_at, u.display_name AS done_by FROM property.sr_request_action ra LEFT JOIN platform.app_user u ON u.id=ra.done_by
        WHERE ra.request_id=$1 AND ra.workflow_id=$2`, [requestId, sr.workflow_id])).rows.map((r: any) => [`${r.step_seq}.${r.action_seq}`, r]));
    const label = new Map<string, string>(defs.map((d: any) => [`${d.step_seq}.${d.action_seq}`, d.label]));
    const isDone = (k: string) => done.get(k)?.done === true;
    const actions = defs.filter((d: any) => cur && Number(d.step_seq) <= Number(cur.seq)).sort((a: any, b: any) => a.step_seq - b.step_seq || a.action_seq - b.action_seq).map((d: any) => {
      const key = `${d.step_seq}.${d.action_seq}`;
      const deps: string[] = (Array.isArray(d.depends_on) ? d.depends_on : []).map((x: any) => `${x.stepSeq}.${x.actionSeq}`);
      const waitingFor = deps.filter((k) => !isDone(k)).map((k) => label.get(k) || k);
      return { key, stepSeq: Number(d.step_seq), actionSeq: Number(d.action_seq), label: d.label, isRequired: d.is_required, done: isDone(key),
        doneBy: done.get(key)?.done_by || null, doneAt: done.get(key)?.done_at || null, dependsOn: deps.map((k) => label.get(k) || k), waitingFor,
        currentStage: cur ? Number(d.step_seq) === Number(cur.seq) : false };
    });
    const branches = (await c.query(
      `SELECT b.id, b.branch_seq AS "seq", b.name, b.action_group_id AS "actionGroupId", g.name AS team, b.officer_user_id AS "officerUserId", b.officer_name AS officer,
              b.sla_due_at AS "slaDueAt", b.checklist, b.status, b.completed_at AS "completedAt", u.display_name AS "completedBy"
         FROM property.sr_request_branch b LEFT JOIN property.sr_action_group g ON g.id=b.action_group_id LEFT JOIN platform.app_user u ON u.id=b.completed_by
        WHERE b.request_id=$1 AND b.workflow_id=$2 AND b.step_seq=$3 ORDER BY b.branch_seq`, [requestId, sr.workflow_id, sr.current_step_seq])).rows;
    return { stage: cur ? { seq: Number(cur.seq), name: cur.name } : null, actions, branches, joinRule: cur?.join_rule || 'all' };
  }

  /** Item 6: complete (or reopen) one action, refused while it waits for others. */
  async setActionDone(c: any, user: string | null, requestId: string, key: string, done: boolean) {
    const m = String(key || '').match(/^(\d+)\.(\d+)$/);
    if (!m) throw new BadRequestException('That is not an action on this request.');
    const view = await this.actionsIn(c, requestId);
    const a = view.actions.find((x: any) => x.key === key);
    if (!a) throw new NotFoundException('That action is not on this request\'s workflow up to its current stage.');
    if (done && a.waitingFor.length) throw new BadRequestException(`"${a.label}" is waiting for: ${a.waitingFor.join(', ')}. Complete those first.`);
    if (!done) {
      // Undoing an action others depend on, once they are done, would leave them standing on nothing.
      const dependants = view.actions.filter((x: any) => x.done && x.dependsOn.includes(a.label));
      if (dependants.length) throw new BadRequestException(`"${a.label}" cannot be undone while ${dependants.map((x: any) => `"${x.label}"`).join(', ')} ${dependants.length === 1 ? 'depends' : 'depend'} on it.`);
    }
    const wf = (await c.query(`SELECT workflow_id FROM property.service_request WHERE id=$1`, [requestId])).rows[0].workflow_id;
    await c.query(
      `INSERT INTO property.sr_request_action (request_id, workflow_id, step_seq, action_seq, done, done_by, done_at) VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $5 THEN now() END)
       ON CONFLICT (request_id, workflow_id, step_seq, action_seq) DO UPDATE SET done=EXCLUDED.done, done_by=EXCLUDED.done_by, done_at=EXCLUDED.done_at`,
      [requestId, wf, Number(m[1]), Number(m[2]), done, done ? user : null]);
    await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by, kind, detail) SELECT $1, status_id, status_id, $2, $3, 'action', $4::jsonb FROM property.service_request WHERE id=$1`,
      [requestId, `${done ? 'Completed' : 'Reopened'} the action "${a.label}"`, user, JSON.stringify({ key, done })]);
    return this.actionsIn(c, requestId);
  }

  /** Is the current stage finished: required actions done and branches joined? */
  async stageReady(c: any, requestId: string): Promise<{ ready: boolean; why: string[] }> {
    const v = await this.actionsIn(c, requestId);
    const why: string[] = [];
    const pending = v.actions.filter((a: any) => a.currentStage && a.isRequired && !a.done);
    if (pending.length) why.push(`required actions not done: ${pending.map((a: any) => a.label).join(', ')}`);
    if (v.branches.length) {
      const doneCount = v.branches.filter((b: any) => b.status === 'done').length;
      const joined = v.joinRule === 'any' ? doneCount >= 1 : doneCount === v.branches.length;
      if (!joined) why.push(v.joinRule === 'any' ? 'no branch is complete yet' : `branches still open: ${v.branches.filter((b: any) => b.status !== 'done').map((b: any) => b.name).join(', ')}`);
    }
    return { ready: why.length === 0, why };
  }

  /** Item 6, for work orders and field visits raised from a request: is the action they wait for done? */
  async actionDone(c: any, requestId: string, key: string | null | undefined): Promise<{ done: boolean; label?: string }> {
    if (!key) return { done: true };
    const v = await this.actionsIn(c, requestId);
    const a = v.actions.find((x: any) => x.key === key);
    return { done: !!a?.done, label: a?.label };
  }
}
