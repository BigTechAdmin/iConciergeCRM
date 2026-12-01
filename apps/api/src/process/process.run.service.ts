import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RegisterCount } from '../common/register-cap';

/* =============================================================================
 * PROCESS MAPPING - running one.
 *
 * A run is an instance of a PUBLISHED VERSION, and it keeps pointing at that
 * version for its whole life. Republish the map tomorrow and a run started
 * today still shows the steps it was actually put through. This is the same
 * rule a rates notice follows when it records the rate it was levied at instead
 * of looking it up later, and it exists for the same reason: the history of
 * what was done to somebody must not be rewritten by a later decision.
 *
 * ===================== WHAT THIS IS AND IS NOT TRYING TO BE ==================
 *
 * It is a work tracker that follows a map: which step is live, who it is with,
 * when it was due, which way a decision went. Every advance is a deliberate act
 * by a person and is recorded as one.
 *
 * It is NOT a rules engine. It will not evaluate a condition and decide a
 * branch for you. The words on a decision branch are written for a human
 * ("under $50,000", "refused"), and the day this file starts trying to parse
 * them is the day a council's process quietly takes the wrong turn without
 * anybody choosing it. A person picks the branch, and the run records who.
 * ===========================================================================*/

type Row = Record<string, any>;

/* The row ceiling the run register applies, named once so the list read and the
   count endpoint beside it cannot drift apart. */
const RUNS_CAP = 500;

@Injectable()
export class ProcessRunService {
  constructor(private readonly tenant: TenantService) {}

  /* One predicate for the run register and the count beside it, so the heading can
     never describe a different set from the rows. */
  private listWhere(q: { processId?: string; status?: string; subjectEntity?: string; subjectId?: string }) {
    const params: any[] = [];
    const where: string[] = [];
    const bind = (v: any) => { params.push(v); return `$${params.length}`; };
    if (q.processId) where.push(`i.process_id = ${bind(q.processId)}`);
    if (q.status) where.push(`i.status = ${bind(q.status)}`);
    if (q.subjectEntity) where.push(`i.subject_entity = ${bind(q.subjectEntity)}`);
    if (q.subjectId) where.push(`i.subject_id = ${bind(q.subjectId)}`);
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  /**
   * How many process runs the filters really match, against the 500 the register
   * shows, and how many are still RUNNING.
   *
   * This register passes its cap faster than any other in the product, because a run
   * is created BY the product rather than typed in by an officer: every mapped
   * process that starts against a request, an application or a customer is a row
   * here. On a council of any size that is thousands a year, so the screen was
   * showing roughly the last few weeks of activity and calling itself the register
   * of runs.
   *
   * It is ordered by `started_at DESC`, so the runs that fell off were the finished
   * ones. That sounds harmless and is not, because the question this register exists
   * to answer is whether a process was actually followed, and that question is always
   * asked afterwards: in a complaint, in an audit, or when somebody wants to know why
   * a decision took as long as it did.
   *
   * `running` is counted over the whole set so the live workload is a real number.
   * The list carries four correlated sub-selects per row to summarise each run's
   * steps; none of them can change the row count, so the count reads the instance
   * table and its two joins and nothing else.
   */
  async listCount(council: string, q: { processId?: string; status?: string; subjectEntity?: string; subjectId?: string } = {}): Promise<RegisterCount & { running: number }> {
    const { wsql, params } = this.listWhere(q);
    const [r] = await this.tenant.query<any>(council, `
      SELECT count(*)::int AS n, count(*) FILTER (WHERE i.status = 'running')::int AS running
        FROM process.instance i
        JOIN process.process p ON p.id = i.process_id
        JOIN process.version v ON v.id = i.version_id
       ${wsql}`, params);
    return { total: Number(r?.n || 0), cap: RUNS_CAP, running: Number(r?.running || 0) };
  }

  async list(council: string, q: { processId?: string; status?: string; subjectEntity?: string; subjectId?: string } = {}): Promise<Row[]> {
    const { wsql, params } = this.listWhere(q);
    return this.tenant.query(council, `
      SELECT i.*, p.code AS process_code, p.name AS process_name, v.version_no,
             (SELECT count(*) FROM process.instance_step s WHERE s.instance_id = i.id)::int AS step_count,
             (SELECT count(*) FROM process.instance_step s
               WHERE s.instance_id = i.id AND s.status = 'completed')::int AS completed_count,
             (SELECT string_agg(st.name, ', ' ORDER BY s.seq)
                FROM process.instance_step s JOIN process.step st ON st.id = s.step_id
               WHERE s.instance_id = i.id AND s.status = 'active')   AS active_step_names,
             (SELECT min(s.due_at) FROM process.instance_step s
               WHERE s.instance_id = i.id AND s.status = 'active')   AS next_due_at
        FROM process.instance i
        JOIN process.process p ON p.id = i.process_id
        JOIN process.version v ON v.id = i.version_id
       ${wsql}
       ORDER BY i.started_at DESC
       LIMIT ${RUNS_CAP}`, params);
  }

  async get(council: string, id: string): Promise<Row> {
    const [i] = await this.tenant.query(council, `
      SELECT i.*, p.code AS process_code, p.name AS process_name, p.id AS process_id,
             v.version_no, v.id AS version_id
        FROM process.instance i
        JOIN process.process p ON p.id = i.process_id
        JOIN process.version v ON v.id = i.version_id
       WHERE i.id = $1`, [id]);
    if (!i) throw new NotFoundException('Run not found');

    i.steps = await this.tenant.query(council, `
      SELECT s.*, st.ref, st.name, st.kind, st.description, st.instructions, st.entity_code,
             st.work_minutes, st.elapsed_minutes,
             l.name AS lane_name, l.kind AS lane_kind,
             pos.title AS assigned_position_title
        FROM process.instance_step s
        JOIN process.step st ON st.id = s.step_id
        LEFT JOIN process.lane l ON l.id = st.lane_id
        LEFT JOIN property.position pos ON pos.id = s.assigned_position_id
       WHERE s.instance_id = $1 ORDER BY s.seq`, [id]);

    /* For every active step, the ways out of it. The screen needs these to
       offer the person a choice rather than a free-text box. */
    i.choices = await this.tenant.query(council, `
      SELECT t.id AS transition_id, t.from_step_id, t.to_step_id, t.condition_label, t.is_default,
             ts.ref AS to_ref, ts.name AS to_name, ts.kind AS to_kind
        FROM process.instance_step s
        JOIN process.instance i ON i.id = s.instance_id
        JOIN process.transition t ON t.from_step_id = s.step_id AND t.version_id = i.version_id
        JOIN process.step ts ON ts.id = t.to_step_id
       WHERE s.instance_id = $1 AND s.status = 'active'
       ORDER BY t.sort_order`, [id]);

    return i;
  }

  /**
   * Start a run of a process's published version.
   *
   * Start steps are completed as the run is created. A start step names the
   * event that caused the run ("application lodged"), and asking somebody to
   * tick that the thing which just happened has happened is a step that teaches
   * nothing and gets clicked without reading.
   */
  async start(council: string, userId: string | null, processId: string, body: Row = {}): Promise<Row> {
    return this.tenant.withUser(council, userId, async (c) => {
      const { rows: [v] } = await c.query(
        `SELECT v.id, v.version_no FROM process.version v
          WHERE v.process_id = $1 AND v.state = 'published'`, [processId]);
      if (!v) throw new ConflictException('This process has no published version, so there is nothing to run. Publish the map first.');

      const { rows: [p] } = await c.query(
        `SELECT code, name, retired_on FROM process.process WHERE id = $1`, [processId]);
      if (!p) throw new NotFoundException('Process not found');
      if (p.retired_on) throw new ConflictException('This process has been retired.');

      const { rows: [seq] } = await c.query(`SELECT meta.next_sequence_value('PROCESS_INSTANCE') AS code`);
      const { rows: [inst] } = await c.query(`
        INSERT INTO process.instance
          (process_id, version_id, code, subject_entity, subject_id, subject_label, started_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [processId, v.id, seq.code, body.subjectEntity ?? null, body.subjectId ?? null,
         body.subjectLabel ?? null, userId]);

      /* One row per step up front, so the run shows the whole road ahead and
         not only the bit already travelled. A step that is never reached is
         closed as skipped rather than left pending for ever. */
      await c.query(`
        INSERT INTO process.instance_step (instance_id, step_id, seq, status)
        SELECT $1, s.id, s.seq, 'pending' FROM process.step s WHERE s.version_id = $2`,
        [inst.id, v.id]);

      const { rows: starts } = await c.query(`
        SELECT s.id AS step_id FROM process.step s WHERE s.version_id = $1 AND s.kind = 'start'`, [v.id]);
      for (const s of starts) {
        await c.query(`
          UPDATE process.instance_step
             SET status = 'completed', started_at = now(), completed_at = now(), completed_by = $3
           WHERE instance_id = $1 AND step_id = $2`, [inst.id, s.step_id, userId]);
        await c.query(`
          INSERT INTO process.instance_step_event (instance_step_id, visit, status, completed_by)
          SELECT id, visit_count, 'completed', $3 FROM process.instance_step
           WHERE instance_id = $1 AND step_id = $2
          ON CONFLICT DO NOTHING`, [inst.id, s.step_id, userId]);
        await this.activateSuccessors(c, inst.id, s.step_id);
      }
      /* A map whose start step goes nowhere would leave a run with nothing
         active. That is an error the publish gate refuses, so reaching it here
         means the map was published before that gate existed. Say so rather
         than presenting an empty run. */
      const { rows: [act] } = await c.query(
        `SELECT count(*)::int AS n FROM process.instance_step WHERE instance_id = $1 AND status = 'active'`, [inst.id]);
      if (!act.n) {
        throw new ConflictException('The published map has no step after its start, so there is nothing for this run to do. Take a new draft and give the start step something to lead to.');
      }
      return inst;
    });
  }

  /** Make every step that follows `fromStepId` active, unless it already is or
   *  has already been done. Shared by start() and advance(). */
  /**
   * Make the steps that follow `fromStepId` active.
   *
   * A step whose row is ALREADY completed is reactivated and its visit_count
   * goes up. That is the rework loop: "is it complete?" says no, the
   * application goes back for more information, and step 2 happens again. The
   * first version of this only ever touched rows that were still `pending`, so
   * a run that went round a loop activated nothing and stopped dead at
   * `running` with no active step and no way to move it. A `skipped` row is
   * reactivated for the same reason: a branch closed when the run ended is not
   * closed while the run is still going.
   *
   * The transition is matched on the run's OWN version. Without that clause a
   * transition belonging to any other map, including one an editor is drafting
   * somewhere else in the council, can inject a branch into work already under
   * way, and this service will offer it as a legitimate choice.
   */
  private async activateSuccessors(c: any, instanceId: string, fromStepId: string, onlyToStepId?: string): Promise<void> {
    const params: any[] = [instanceId, fromStepId];
    let filter = '';
    if (onlyToStepId) { params.push(onlyToStepId); filter = `AND t.to_step_id = $${params.length}`; }
    await c.query(`
      UPDATE process.instance_step s
         SET status = 'active',
             started_at = now(),
             completed_at = NULL,
             completed_by = NULL,
             outcome = NULL,
             visit_count = CASE WHEN s.status = 'pending' THEN s.visit_count ELSE s.visit_count + 1 END,
             /* The due time comes from the map's own elapsed estimate. Null
                stays null: an invented deadline is worse than no deadline,
                because somebody will report against it. */
             due_at = CASE WHEN st.elapsed_minutes IS NULL THEN NULL
                           ELSE now() + (st.elapsed_minutes || ' minutes')::interval END,
             assigned_position_id = coalesce(s.assigned_position_id, l.position_id)
        FROM process.instance i, process.step st
        LEFT JOIN process.lane l ON l.id = st.lane_id
       WHERE s.instance_id = $1
         AND i.id = s.instance_id
         AND s.step_id = st.id
         AND s.status IN ('pending', 'completed', 'skipped')
         AND EXISTS (
           SELECT 1 FROM process.transition t
            WHERE t.version_id = i.version_id
              AND t.from_step_id = $2 AND t.to_step_id = st.id ${filter})`, params);
  }

  /**
   * Nothing active means the run is over.
   *
   * Anything still pending at that moment is a branch the run never took, and
   * it is closed as skipped HERE rather than at the decision. Closing it at the
   * decision was wrong twice over: a branch that a later loop would have come
   * back to was shut before the loop got there, and the "is anything still
   * pointing at this" test it used could not see a path that had not been
   * walked yet. Waiting until nothing is active needs no such test.
   */
  private async closeIfFinished(c: any, instanceId: string, userId: string | null): Promise<void> {
    const { rows: [act] } = await c.query(
      `SELECT count(*)::int AS n FROM process.instance_step
        WHERE instance_id = $1 AND status = 'active'`, [instanceId]);
    if (act.n > 0) return;

    const { rows: pending } = await c.query(
      `SELECT id, visit_count FROM process.instance_step
        WHERE instance_id = $1 AND status = 'pending'`, [instanceId]);
    for (const p of pending) {
      await c.query(
        `UPDATE process.instance_step SET status = 'skipped', completed_at = now() WHERE id = $1`, [p.id]);
      await c.query(`
        INSERT INTO process.instance_step_event (instance_step_id, visit, status, completed_by)
        VALUES ($1, $2, 'skipped', $3) ON CONFLICT DO NOTHING`, [p.id, p.visit_count, userId]);
    }
    await c.query(
      `UPDATE process.instance SET status = 'completed', completed_at = now()
        WHERE id = $1 AND status = 'running'`, [instanceId]);
  }

  /**
   * Complete the active step and take one way out of it.
   *
   * transitionId is required whenever the step has more than one way out. The
   * caller chooses; this service never guesses, for the reason in the header.
   */
  async advance(council: string, userId: string | null, instanceId: string, body: Row): Promise<Row> {
    if (!body?.instanceStepId) throw new BadRequestException('Say which step is being completed.');
    await this.tenant.withUser(council, userId, async (c) => {
      /* The instance is locked FIRST, and cancel() does the same, because the
         two used to take their locks in opposite orders: advance held the step
         row and wanted the instance, cancel held the instance and wanted the
         steps. Run them at the same moment and Postgres broke the tie by
         killing one, which surfaced to whoever pressed Cancel as "Something
         went wrong" while the run carried on running. One order, no tie. */
      const { rows: [inst] } = await c.query(
        `SELECT id, status FROM process.instance WHERE id = $1 FOR UPDATE`, [instanceId]);
      if (!inst) throw new NotFoundException('Run not found');
      if (inst.status !== 'running') {
        throw new ConflictException(`This run is ${inst.status}, so nothing on it can be advanced.`);
      }
      const { rows: [s] } = await c.query(`
        SELECT s.*, st.kind, st.name FROM process.instance_step s
        JOIN process.step st ON st.id = s.step_id
       WHERE s.id = $1 AND s.instance_id = $2 FOR UPDATE OF s`, [body.instanceStepId, instanceId]);
      if (!s) throw new NotFoundException('Step not found on this run');
      if (s.status !== 'active') {
        throw new ConflictException(`Step "${s.name}" is ${s.status}, not active, so it cannot be completed now.`);
      }

      /* Scoped to the run's own version. A transition is identified by the two
         steps it joins and nothing else, so without this clause an edge added
         to a completely different map appears here as a way out of this step
         and can be taken. */
      const { rows: outs } = await c.query(`
        SELECT t.* FROM process.transition t
        JOIN process.instance i ON i.id = $2 AND i.version_id = t.version_id
       WHERE t.from_step_id = $1 ORDER BY t.sort_order`, [s.step_id, instanceId]);

      let chosen: Row | null = null;
      if (outs.length === 1) chosen = outs[0];
      else if (outs.length > 1) {
        if (!body.transitionId) {
          throw new BadRequestException({
            message: `Step "${s.name}" has ${outs.length} ways out. Choose one.`,
            choices: outs.map((t: Row) => ({ transitionId: t.id, label: t.condition_label, isDefault: t.is_default })),
          });
        }
        chosen = outs.find((t: Row) => t.id === body.transitionId) || null;
        if (!chosen) throw new BadRequestException('That is not one of the ways out of this step.');
      }

      const outcome = chosen?.condition_label ?? body.outcome ?? null;
      await c.query(`
        UPDATE process.instance_step
           SET status = 'completed', completed_at = now(), completed_by = $2,
               outcome = $3, notes = coalesce($4, notes)
         WHERE id = $1`, [s.id, userId, outcome, body.notes ?? null]);
      /* The history row. The step's own row keeps describing the CURRENT state,
         which is what every screen wants; this is what stops a second pass
         through a step erasing who did it the first time and which way they
         went, which on a records process is the evidence. */
      await c.query(`
        INSERT INTO process.instance_step_event
          (instance_step_id, visit, status, outcome, notes, completed_by)
        VALUES ($1, $2, 'completed', $3, $4, $5)
        ON CONFLICT (instance_step_id, visit) DO UPDATE
          SET outcome = EXCLUDED.outcome, notes = EXCLUDED.notes,
              completed_by = EXCLUDED.completed_by, completed_at = now()`,
        [s.id, s.visit_count ?? 1, outcome, body.notes ?? null, userId]);

      if (chosen) await this.activateSuccessors(c, instanceId, s.step_id, chosen.to_step_id);

      /* Finished when nothing is active any more. Deliberately not "when an end
         step completed": a map can have several ends, and a run that reaches
         one while another branch is still open is not over. */
      await this.closeIfFinished(c, instanceId, userId);
    });
    return this.get(council, instanceId);
  }

  async assign(council: string, userId: string | null, instanceId: string, body: Row): Promise<Row> {
    if (!body?.instanceStepId) throw new BadRequestException('Say which step is being assigned.');
    /* The step is matched on BOTH ids, which is right, and the result was then
       thrown away. So assigning a step that is not on this run changed nothing
       and returned the run, which comes back looking exactly as it would have
       if the assignment had worked. An officer who has just given a piece of
       work to a colleague reads that as done and moves on, and the step sits
       unassigned. `cancel` directly below reads and checks before it writes;
       this is the same thing one method earlier. */
    const n = await this.tenant.withUser(council, userId, async (c) => (await c.query(`
      UPDATE process.instance_step
         SET assigned_position_id = $3, assigned_user_id = $4
       WHERE id = $1 AND instance_id = $2`,
      [body.instanceStepId, instanceId, body.assignedPositionId ?? null, body.assignedUserId ?? null])).rowCount);
    if (!n) throw new NotFoundException('That step is not on this run.');
    return this.get(council, instanceId);
  }

  async cancel(council: string, userId: string | null, instanceId: string, reason: string): Promise<Row> {
    if (!reason) throw new BadRequestException('Say why the run is being cancelled.');
    await this.tenant.withUser(council, userId, async (c) => {
      const { rows: [i] } = await c.query('SELECT status FROM process.instance WHERE id = $1 FOR UPDATE', [instanceId]);
      if (!i) throw new NotFoundException('Run not found');
      if (i.status !== 'running') throw new ConflictException('This run has already finished.');
      await c.query(
        `UPDATE process.instance SET status = 'cancelled', completed_at = now(), cancelled_reason = $2 WHERE id = $1`,
        [instanceId, reason]);
      await c.query(
        `UPDATE process.instance_step SET status = 'skipped', completed_at = now()
          WHERE instance_id = $1 AND status IN ('pending','active')`, [instanceId]);
    });
    return this.get(council, instanceId);
  }

  /** Runs that are late, and runs whose current step is late. The work queue
   *  this module contributes to somebody's morning. */
  async overdue(council: string): Promise<Row[]> {
    return this.tenant.query(council, `
      SELECT i.id, i.code, i.subject_label, i.started_at,
             p.code AS process_code, p.name AS process_name,
             st.ref AS step_ref, st.name AS step_name, s.due_at,
             pos.title AS assigned_position_title,
             round(extract(epoch FROM (now() - s.due_at)) / 3600)::int AS hours_late
        FROM process.instance_step s
        JOIN process.instance i ON i.id = s.instance_id AND i.status = 'running'
        JOIN process.step st ON st.id = s.step_id
        JOIN process.process p ON p.id = i.process_id
        LEFT JOIN property.position pos ON pos.id = s.assigned_position_id
       WHERE s.status = 'active' AND s.due_at IS NOT NULL AND s.due_at < now()
       ORDER BY s.due_at`);
  }
}
