import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * PROCESS MAPPING - the write side.
 *
 * The register, the versions, and the builder that fills a version with lanes,
 * steps and transitions.
 *
 * ======================== THE ONE RULE WORTH KNOWING =========================
 *
 * Lanes, steps, transitions and step records belong to a VERSION. Nothing in
 * this file ever edits a published version's contents. An amendment is made by
 * taking a fresh DRAFT (which deep-copies the published one), editing that, and
 * publishing it. The two partial unique indexes in migration 0256 make "one
 * draft, one published" a database fact rather than a convention, so the worst
 * a concurrent request can do here is fail cleanly.
 *
 * The consequence to keep in mind: a step id is not stable across versions. A
 * caller holding a step id from the published map cannot use it against the
 * draft, and should not try - the draft is a different map that happens to
 * describe the same work.
 * ===========================================================================*/

export type PublishFinding = {
  /** 'error' blocks the publish. 'finding' does not. See validate(). */
  severity: 'error' | 'finding';
  code: string;
  message: string;
  stepRef?: string | null;
};

type Row = Record<string, any>;

@Injectable()
export class ProcessService {
  constructor(private readonly tenant: TenantService) {}

  /* =========================================================================
   * THE REGISTER
   * ======================================================================= */

  async list(council: string, q: {
    search?: string; criticality?: string; status?: string;
    orgUnitId?: string; classification?: string; dueForReview?: boolean;
    includeRetired?: boolean;
  } = {}): Promise<Row[]> {
    const where: string[] = [];
    const params: any[] = [];
    /** Bind one value and give back its placeholder, so the same value can be
     *  referenced more than once in a clause without being bound twice. A
     *  mis-numbered parameter here returns the wrong rows, so the numbering is
     *  done in one place and nowhere else. */
    const bind = (value: any): string => { params.push(value); return `$${params.length}`; };

    if (!q.includeRetired) where.push('p.retired_on IS NULL');
    if (q.search) {
      const s = bind(q.search);
      where.push(`(p.name ILIKE '%' || ${s} || '%' OR p.code ILIKE '%' || ${s} || '%' OR p.purpose ILIKE '%' || ${s} || '%')`);
    }
    if (q.criticality) where.push(`p.criticality = ${bind(q.criticality)}`);
    if (q.status) where.push(`p.status = ${bind(q.status)}`);
    if (q.orgUnitId) where.push(`p.org_unit_id = ${bind(q.orgUnitId)}`);
    /* % and _ are LIKE wildcards. Passed through raw, a filter of "%" matched
       every classified process and "_" matched any single character, so the
       screen quietly answered a different question from the one asked. */
    if (q.classification) where.push(`p.classification_number LIKE ${bind(String(q.classification).replace(/([%_\\])/g, '\\$1'))} || '%' ESCAPE '\\'`);
    if (q.dueForReview) where.push('p.next_review_on IS NOT NULL AND p.next_review_on <= current_date');

    const sql = `
      SELECT p.*,
             ou.name  AS org_unit_name,
             pos.title AS owner_position_title,
             pv.id     AS published_version_id,
             pv.version_no AS published_version_no,
             dv.id     AS draft_version_id,
             (SELECT count(*) FROM process.process c WHERE c.parent_id = p.id AND c.retired_on IS NULL) AS child_count,
             (SELECT count(*) FROM process.dependency d WHERE d.process_id = p.id AND d.is_single_point) AS spof_count,
             (SELECT count(*) FROM process.instance i WHERE i.process_id = p.id AND i.status = 'running') AS running_count
        FROM process.process p
        LEFT JOIN property.org_unit ou ON ou.id = p.org_unit_id
        LEFT JOIN property.position pos ON pos.id = p.owner_position_id
        LEFT JOIN process.version pv ON pv.process_id = p.id AND pv.state = 'published'
        LEFT JOIN process.version dv ON dv.process_id = p.id AND dv.state = 'draft'
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY p.code`;
    return this.tenant.query(council, sql, params);
  }

  async get(council: string, id: string): Promise<Row> {
    const [p] = await this.tenant.query(council, `
      SELECT p.*, ou.name AS org_unit_name, pos.title AS owner_position_title,
             pos.purchase_limit AS owner_purchase_limit,
             parent.code AS parent_code, parent.name AS parent_name
        FROM process.process p
        LEFT JOIN property.org_unit ou ON ou.id = p.org_unit_id
        LEFT JOIN property.position pos ON pos.id = p.owner_position_id
        LEFT JOIN process.process parent ON parent.id = p.parent_id
       WHERE p.id = $1`, [id]);
    if (!p) throw new NotFoundException('Process not found');

    p.versions = await this.tenant.query(council, `
      SELECT v.*, m.step_count, m.lane_count, m.handoff_count, m.decision_count,
             m.approval_count, m.rework_count, m.non_value_add_count,
             m.work_minutes, m.elapsed_minutes, m.non_value_add_minutes
        FROM process.version v
        LEFT JOIN process.process_metric m ON m.version_id = v.id
       WHERE v.process_id = $1
       ORDER BY v.version_no DESC`, [id]);

    p.dependencies = await this.tenant.query(council,
      'SELECT * FROM process.dependency WHERE process_id = $1 ORDER BY is_single_point DESC, kind, name', [id]);
    p.reviews = await this.tenant.query(council,
      `SELECT r.*, pos.title AS lead_position_title
         FROM process.review r
         LEFT JOIN property.position pos ON pos.id = r.lead_position_id
        WHERE r.process_id = $1 ORDER BY r.created_at DESC`, [id]);
    p.links = await this.tenant.query(council,
      'SELECT * FROM process.process_link WHERE process_id = $1 ORDER BY entity_code, type_key NULLS FIRST', [id]);
    p.children = await this.tenant.query(council,
      'SELECT id, code, name, criticality, status FROM process.process WHERE parent_id = $1 AND retired_on IS NULL ORDER BY code', [id]);

    /* Does the classification number still resolve? Reported as a fact rather
       than hidden, because an authority that has been replaced is exactly the
       situation where a process register quietly stops being true. */
    if (p.classification_number) {
      const [cls] = await this.tenant.query(council,
        `SELECT c.number, c.name, a.title AS authority_title
           FROM disposal.classification c
           JOIN disposal.authority a ON a.id = c.authority_id
          WHERE upper(c.number) = upper($1) AND c.is_active
          ORDER BY c.created_at DESC LIMIT 1`, [p.classification_number]);
      p.classification_resolved = cls || null;
    }
    return p;
  }

  async create(council: string, userId: string | null, body: Row): Promise<Row> {
    if (!body?.name) throw new BadRequestException('A process needs a name.');
    return this.tenant.withUser(council, userId, async (c) => {
      const { rows: [seq] } = await c.query(`SELECT meta.next_sequence_value('PROCESS') AS code`);
      const { rows: [p] } = await c.query(`
        INSERT INTO process.process
          (code, name, purpose, description, trigger_text, outcome_text, parent_id, org_unit_id,
           owner_position_id, owner_user_id, classification_number, classification_name,
           review_months, criticality, mtpd_hours, rto_hours, rpo_hours, peak_period,
           minimum_staff, manual_workaround, statutory_basis, volume_per_year, volume_basis, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
                coalesce($13,24),coalesce($14,'medium'),$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
        RETURNING *`, [
        seq.code, body.name, body.purpose ?? null, body.description ?? null,
        body.triggerText ?? null, body.outcomeText ?? null, body.parentId ?? null,
        body.orgUnitId ?? null, body.ownerPositionId ?? null, body.ownerUserId ?? null,
        body.classificationNumber ?? null, body.classificationName ?? null,
        body.reviewMonths ?? null, body.criticality ?? null, body.mtpdHours ?? null,
        body.rtoHours ?? null, body.rpoHours ?? null, body.peakPeriod ?? null,
        body.minimumStaff ?? null, body.manualWorkaround ?? null, body.statutoryBasis ?? null,
        body.volumePerYear ?? null, body.volumeBasis ?? null, userId,
      ]);
      /* A process with no version cannot be drawn, so it is given an empty
         draft immediately. A start and an end step come with it, because every
         map has them and asking a person to add them is a step that teaches
         nothing. */
      const { rows: [v] } = await c.query(
        `INSERT INTO process.version (process_id, version_no, state, map_kind, created_by)
         VALUES ($1, 1, 'draft', 'current', $2) RETURNING id`, [p.id, userId]);
      const { rows: [lane] } = await c.query(
        `INSERT INTO process.lane (version_id, name, kind, sort_order) VALUES ($1,'Council','role',10) RETURNING id`, [v.id]);
      await c.query(
        `INSERT INTO process.step (version_id, lane_id, seq, ref, name, kind) VALUES
           ($1,$2,1,'1','Start','start'), ($1,$2,2,'2','End','end')`, [v.id, lane.id]);
      const { rows: steps } = await c.query(
        `SELECT id, seq FROM process.step WHERE version_id = $1 ORDER BY seq`, [v.id]);
      await c.query(
        `INSERT INTO process.transition (version_id, from_step_id, to_step_id, is_default) VALUES ($1,$2,$3,true)`,
        [v.id, steps[0].id, steps[1].id]);
      return p;
    });
  }

  async update(council: string, userId: string | null, id: string, body: Row): Promise<Row> {
    const fields: Record<string, string> = {
      name: 'name', purpose: 'purpose', description: 'description',
      triggerText: 'trigger_text', outcomeText: 'outcome_text', parentId: 'parent_id',
      orgUnitId: 'org_unit_id', ownerPositionId: 'owner_position_id', ownerUserId: 'owner_user_id',
      classificationNumber: 'classification_number', classificationName: 'classification_name',
      reviewMonths: 'review_months', lastReviewedOn: 'last_reviewed_on', nextReviewOn: 'next_review_on',
      criticality: 'criticality', mtpdHours: 'mtpd_hours', rtoHours: 'rto_hours', rpoHours: 'rpo_hours',
      peakPeriod: 'peak_period', minimumStaff: 'minimum_staff', manualWorkaround: 'manual_workaround',
      statutoryBasis: 'statutory_basis', volumePerYear: 'volume_per_year', volumeBasis: 'volume_basis',
    };
    /* The numeric ones go through the same bound-check the builder uses, so a
       negative recovery target or a volume of minus one cannot be typed into
       the register either. */
    const NUMERIC: Record<string, [string, number]> = {
      reviewMonths: ['The review cycle', 600],
      mtpdHours: ['The tolerable outage', 100000],
      rtoHours: ['The recovery target', 100000],
      rpoHours: ['The data loss tolerance', 100000],
      minimumStaff: ['Minimum staff', 100000],
      volumePerYear: ['The yearly volume', 2000000000],
    };
    const sets: string[] = []; const params: any[] = [];
    for (const [key, col] of Object.entries(fields)) {
      if (body[key] === undefined) continue;
      let value = body[key] === '' ? null : body[key];
      if (NUMERIC[key]) {
        value = ProcessService.number(value, NUMERIC[key][0], NUMERIC[key][1]);
        if (key === 'reviewMonths' && value === 0) throw new BadRequestException('The review cycle must be at least one month.');
      }
      params.push(value); sets.push(`${col} = $${params.length}`);
    }
    if (body.parentId && body.parentId === id) throw new BadRequestException('A process cannot be its own parent.');
    if (!sets.length) return this.get(council, id);
    params.push(id);
    await this.tenant.withUser(council, userId, (c) =>
      c.query(`UPDATE process.process SET ${sets.join(', ')} WHERE id = $${params.length}`, params));
    return this.get(council, id);
  }

  /** Retire rather than delete. A process the council stopped doing, and when,
   *  is itself an answer somebody will need. */
  async retire(council: string, userId: string | null, id: string, reason: string): Promise<Row> {
    if (!reason) throw new BadRequestException('Say why the process is being retired.');
    const [running] = await this.tenant.query(council,
      `SELECT count(*)::int AS n FROM process.instance WHERE process_id = $1 AND status = 'running'`, [id]);
    if (running.n > 0) {
      throw new ConflictException(
        `${running.n} run(s) of this process are still going. Finish or cancel them before retiring it.`);
    }
    await this.tenant.withUser(council, userId, (c) => c.query(
      `UPDATE process.process SET retired_on = current_date, retired_reason = $2, status = 'retired', is_active = false
        WHERE id = $1`, [id, reason]));
    return this.get(council, id);
  }

  /* =========================================================================
   * VERSIONS
   * ======================================================================= */

  /** The whole map, as the builder and the diagram both need it. */
  async getVersion(council: string, versionId: string): Promise<Row> {
    const [v] = await this.tenant.query(council, `
      SELECT v.*, p.code AS process_code, p.name AS process_name, p.id AS process_id,
             m.step_count, m.lane_count, m.handoff_count, m.decision_count, m.approval_count,
             m.rework_count, m.non_value_add_count, m.work_minutes, m.elapsed_minutes,
             m.non_value_add_minutes
        FROM process.version v
        JOIN process.process p ON p.id = v.process_id
        LEFT JOIN process.process_metric m ON m.version_id = v.id
       WHERE v.id = $1`, [versionId]);
    if (!v) throw new NotFoundException('Version not found');

    v.lanes = await this.tenant.query(council, `
      SELECT l.*, pos.title AS position_title, ou.name AS org_unit_display
        FROM process.lane l
        LEFT JOIN property.position pos ON pos.id = l.position_id
        LEFT JOIN property.org_unit ou ON ou.id = l.org_unit_id
       WHERE l.version_id = $1 ORDER BY l.sort_order, l.name`, [versionId]);

    v.steps = await this.tenant.query(council, `
      SELECT s.*, pos.title AS approver_position_title, pos.purchase_limit AS approver_purchase_limit,
             sub.code AS subprocess_code, sub.name AS subprocess_name
        FROM process.step s
        LEFT JOIN property.position pos ON pos.id = s.approver_position_id
        LEFT JOIN process.process sub ON sub.id = s.subprocess_id
       WHERE s.version_id = $1 ORDER BY s.seq`, [versionId]);

    v.transitions = await this.tenant.query(council,
      'SELECT * FROM process.transition WHERE version_id = $1 ORDER BY sort_order, id', [versionId]);

    v.records = await this.tenant.query(council, `
      SELECT r.*, s.ref AS step_ref, s.name AS step_name, s.seq AS step_seq
        FROM process.step_record r
        JOIN process.step s ON s.id = r.step_id
       WHERE s.version_id = $1 ORDER BY s.seq, r.record_name`, [versionId]);

    return v;
  }

  /**
   * Start a new draft, deep-copying the version given (or the published one).
   *
   * The copy is done in SQL with an id map carried in a temporary table rather
   * than round-tripping every row through Node, because a map with two hundred
   * steps is a realistic council process and two hundred round trips inside a
   * transaction is how a "save" turns into a timeout.
   */
  async newDraft(council: string, userId: string | null, processId: string, fromVersionId?: string): Promise<Row> {
    return this.tenant.withUser(council, userId, async (c) => {
      const { rows: [existing] } = await c.query(
        `SELECT id FROM process.version WHERE process_id = $1 AND state = 'draft'`, [processId]);
      if (existing) throw new ConflictException('This process already has a draft. Edit or discard it first.');

      /* Two statements rather than one with a spare parameter: Postgres rejects
         a bind that supplies a parameter the statement never references, so the
         "copy the published one" path has to be its own query. */
      const { rows: [src] } = fromVersionId
        ? await c.query(`SELECT * FROM process.version WHERE id = $1 AND process_id = $2`, [fromVersionId, processId])
        : await c.query(`SELECT * FROM process.version WHERE process_id = $1 AND state = 'published'`, [processId]);
      if (fromVersionId && !src) throw new NotFoundException('The version to copy from was not found on this process.');

      /* Two requests reading max(version_no) at the same moment both got the
         same answer and the second insert died on version_unique_no as a 500.
         The row lock on the process serialises them, so the second waits and
         then reads a number that is actually free. */
      await c.query('SELECT id FROM process.process WHERE id = $1 FOR UPDATE', [processId]);
      const { rows: [next] } = await c.query(
        'SELECT coalesce(max(version_no), 0) + 1 AS n FROM process.version WHERE process_id = $1', [processId]);
      const { rows: [draft] } = await c.query(`
        INSERT INTO process.version (process_id, version_no, state, map_kind, created_by)
        VALUES ($1, $2, 'draft', $3, $4) RETURNING *`,
        [processId, next.n, src?.map_kind ?? 'current', userId]);

      if (!src) return draft;   // nothing published yet: an empty draft is correct

      await this.copyInto(c, src.id, draft.id);
      return draft;
    });
  }

  /** Copy every lane, step, transition and step record from one version to
   *  another. Shared by newDraft and by "draw a future state from this". */
  private async copyInto(c: PoolClient, fromVersionId: string, toVersionId: string): Promise<void> {
    await c.query(`
      CREATE TEMP TABLE lane_map (old_id uuid, new_id uuid) ON COMMIT DROP;
      CREATE TEMP TABLE step_map (old_id uuid, new_id uuid) ON COMMIT DROP;`);

    await c.query(`
      WITH ins AS (
        INSERT INTO process.lane (version_id, name, kind, position_id, org_unit_id, system_name, external_party, sort_order)
        SELECT $2, name, kind, position_id, org_unit_id, system_name, external_party, sort_order
          FROM process.lane WHERE version_id = $1
         ORDER BY sort_order, name
        RETURNING id, name, sort_order)
      INSERT INTO lane_map (old_id, new_id)
      SELECT o.id, n.id FROM (
        SELECT id, name, sort_order, row_number() OVER (ORDER BY sort_order, name) rn
          FROM process.lane WHERE version_id = $1) o
      JOIN (
        SELECT id, name, sort_order, row_number() OVER (ORDER BY sort_order, name) rn FROM ins) n
        ON n.rn = o.rn`, [fromVersionId, toVersionId]);

    await c.query(`
      WITH ins AS (
        INSERT INTO process.step
          (version_id, lane_id, seq, ref, name, description, kind, work_minutes, elapsed_minutes,
           is_value_add, is_rework, is_mandatory, mandatory_basis, approver_position_id, approval_limit,
           approval_basis, system_name, subprocess_id, entity_code, instructions, risk_note, control_note, custom_data)
        SELECT $2, lm.new_id, s.seq, s.ref, s.name, s.description, s.kind, s.work_minutes, s.elapsed_minutes,
               s.is_value_add, s.is_rework, s.is_mandatory, s.mandatory_basis, s.approver_position_id, s.approval_limit,
               s.approval_basis, s.system_name, s.subprocess_id, s.entity_code, s.instructions, s.risk_note,
               s.control_note, s.custom_data
          FROM process.step s
          LEFT JOIN lane_map lm ON lm.old_id = s.lane_id
         WHERE s.version_id = $1
         ORDER BY s.seq
        RETURNING id, seq)
      INSERT INTO step_map (old_id, new_id)
      SELECT o.id, n.id
        FROM process.step o
        JOIN ins n ON n.seq = o.seq
       WHERE o.version_id = $1`, [fromVersionId, toVersionId]);

    await c.query(`
      INSERT INTO process.transition (version_id, from_step_id, to_step_id, condition_label, is_default, sort_order)
      SELECT $2, fm.new_id, tm.new_id, t.condition_label, t.is_default, t.sort_order
        FROM process.transition t
        JOIN step_map fm ON fm.old_id = t.from_step_id
        JOIN step_map tm ON tm.old_id = t.to_step_id
       WHERE t.version_id = $1`, [fromVersionId, toVersionId]);

    await c.query(`
      INSERT INTO process.step_record
        (step_id, record_name, action, classification_number, entity_code, system_name, format, is_evidence, notes)
      SELECT sm.new_id, r.record_name, r.action, r.classification_number, r.entity_code, r.system_name,
             r.format, r.is_evidence, r.notes
        FROM process.step_record r
        JOIN process.step s ON s.id = r.step_id
        JOIN step_map sm ON sm.old_id = r.step_id
       WHERE s.version_id = $1`, [fromVersionId]);
  }

  async discardDraft(council: string, userId: string | null, versionId: string): Promise<void> {
    const [v] = await this.tenant.query(council, 'SELECT state FROM process.version WHERE id = $1', [versionId]);
    if (!v) throw new NotFoundException('Version not found');
    if (v.state !== 'draft') throw new BadRequestException('Only a draft can be discarded.');
    await this.tenant.withUser(council, userId, (c) =>
      c.query('DELETE FROM process.version WHERE id = $1', [versionId]));
  }

  async updateVersion(council: string, userId: string | null, versionId: string, body: Row): Promise<Row> {
    const sets: string[] = []; const params: any[] = [];
    const push = (col: string, val: any) => { params.push(val); sets.push(`${col} = $${params.length}`); };
    if (body.changeNote !== undefined) push('change_note', body.changeNote || null);
    if (body.mapKind !== undefined) push('map_kind', body.mapKind);
    if (body.effectiveFrom !== undefined) push('effective_from', body.effectiveFrom || null);
    if (!sets.length) return this.getVersion(council, versionId);
    params.push(versionId);
    await this.tenant.withUser(council, userId, (c) =>
      c.query(`UPDATE process.version SET ${sets.join(', ')} WHERE id = $${params.length} AND state = 'draft'`, params));
    return this.getVersion(council, versionId);
  }

  /* =========================================================================
   * THE PUBLISH GATE
   *
   * Two kinds of problem, and keeping them apart is the whole point.
   *
   * An ERROR is a map that does not describe a process: no beginning, a step
   * nothing reaches, a dead end, a decision whose branches are unlabelled. The
   * publish is refused, because a published map with a dead end in it will be
   * read by somebody at nine at night trying to work out what to do next.
   *
   * A FINDING is a map that describes the process accurately and reveals
   * something wrong with the PROCESS. An approval step whose approver does not
   * hold the delegation. A records class that no longer resolves. A step with
   * no duration. These do NOT block publishing, and it took one conversation
   * to be sure of that: the whole reason a council maps a process is to find
   * these, and a tool that refuses to record what it found is a tool that
   * teaches people to draw the tidy version instead of the true one.
   * ======================================================================= */

  async validate(council: string, versionId: string): Promise<PublishFinding[]> {
    const v = await this.getVersion(council, versionId);
    const out: PublishFinding[] = [];
    const steps: Row[] = v.steps || [];
    const transitions: Row[] = v.transitions || [];

    const err = (code: string, message: string, stepRef?: string | null) =>
      out.push({ severity: 'error', code, message, stepRef: stepRef ?? null });
    const find = (code: string, message: string, stepRef?: string | null) =>
      out.push({ severity: 'finding', code, message, stepRef: stepRef ?? null });

    if (!steps.length) { err('empty', 'The map has no steps.'); return out; }

    const starts = steps.filter((s) => s.kind === 'start');
    const ends = steps.filter((s) => s.kind === 'end');
    if (starts.length === 0) err('no_start', 'The map has no start step, so there is no way to say where the process begins.');
    if (starts.length > 1) err('many_starts', `The map has ${starts.length} start steps. A process begins in one place.`);
    if (ends.length === 0) err('no_end', 'The map has no end step, so it never says what finishing looks like.');

    const outgoing = new Map<string, Row[]>();
    const incoming = new Map<string, Row[]>();
    for (const t of transitions) {
      if (!outgoing.has(t.from_step_id)) outgoing.set(t.from_step_id, []);
      if (!incoming.has(t.to_step_id)) incoming.set(t.to_step_id, []);
      outgoing.get(t.from_step_id)!.push(t);
      incoming.get(t.to_step_id)!.push(t);
    }

    for (const s of steps) {
      const outs = outgoing.get(s.id) || [];
      if (s.kind !== 'end' && outs.length === 0) {
        err('dead_end', `Step ${s.ref || s.seq} "${s.name}" has nothing after it and is not an end step.`, s.ref);
      }
      if (s.kind === 'end' && outs.length > 0) {
        err('end_continues', `Step ${s.ref || s.seq} "${s.name}" is an end step but something follows it.`, s.ref);
      }
      if (s.kind === 'decision' && outs.length < 2) {
        err('decision_one_way', `Decision ${s.ref || s.seq} "${s.name}" has ${outs.length} way(s) out. A decision with one answer is a task.`, s.ref);
      }
      /* Labels are required wherever there is a CHOICE, not only on a step
         somebody remembered to mark as a decision. This used to check
         `kind === 'decision'` alone, so an approval with two unlabelled ways
         out published cleanly and then stopped a live run dead: the run engine
         asks for a choice on any step with more than one exit, and offered two
         branches with no words on either. The gate and the engine now agree
         about what a choice is. */
      if (outs.length > 1) {
        const unlabelled = outs.filter((t) => !t.condition_label || !String(t.condition_label).trim());
        if (unlabelled.length) {
          err('branch_unlabelled',
            `Step ${s.ref || s.seq} "${s.name}" has ${outs.length} ways out and ${unlabelled.length} of them have no condition written on them, so neither a reader nor somebody running this process can tell which way to go.`, s.ref);
        }
      }
    }

    /* Reachability from the start. Done as a walk rather than a recursive CTE
       because the answer is needed alongside everything else here, and because
       the walk also proves the graph terminates on a cycle instead of hanging,
       which a naive CTE would not. */
    if (starts.length === 1) {
      const seen = new Set<string>([starts[0].id]);
      const queue = [starts[0].id];
      while (queue.length) {
        const id = queue.shift()!;
        for (const t of outgoing.get(id) || []) {
          if (!seen.has(t.to_step_id)) { seen.add(t.to_step_id); queue.push(t.to_step_id); }
        }
      }
      for (const s of steps) {
        if (!seen.has(s.id)) {
          err('unreachable', `Step ${s.ref || s.seq} "${s.name}" cannot be reached from the start.`, s.ref);
        }
      }
    }

    /* The other direction, which is the one that was missing. Reachability FROM
       the start says a step can be arrived at. It says nothing about whether
       anybody can ever leave, and a map where "which way?" leads to two steps
       that only point at each other published perfectly happily. A run that
       entered that pair could never get out of it. So the same walk is done
       backwards from every end step: any step that cannot reach an end is a
       trap, and a trap is a dead end for a reader exactly as much as a step
       with no arrows out of it. */
    if (ends.length) {
      const canFinish = new Set<string>(ends.map((e) => e.id));
      const queue = ends.map((e) => e.id);
      while (queue.length) {
        const id = queue.shift()!;
        for (const t of incoming.get(id) || []) {
          if (!canFinish.has(t.from_step_id)) { canFinish.add(t.from_step_id); queue.push(t.from_step_id); }
        }
      }
      for (const s of steps) {
        if (!canFinish.has(s.id)) {
          err('cannot_finish', `Step ${s.ref || s.seq} "${s.name}" has no route to an end step, so work that reaches it can never leave.`, s.ref);
        }
      }
    }

    /* ---- findings: true things about the map that are wrong with the work -- */

    for (const s of steps) {
      if (s.kind === 'approval' && s.approval_limit != null) {
        if (!s.approver_position_id) {
          find('approval_no_position', `Approval step ${s.ref || s.seq} names an amount but no position, so nobody can say who holds the delegation.`, s.ref);
        } else if (s.approver_purchase_limit != null && Number(s.approver_purchase_limit) < Number(s.approval_limit)) {
          find('delegation_short',
            `Approval step ${s.ref || s.seq} needs ${Number(s.approval_limit).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' })} `
            + `but ${s.approver_position_title} holds ${Number(s.approver_purchase_limit).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' })}. `
            + 'Either the delegation or the map is wrong, and this is the kind of gap an audit finds first.', s.ref);
        }
      }
      if (s.kind === 'subprocess' && !s.subprocess_id) {
        find('subprocess_unlinked', `Step ${s.ref || s.seq} is marked as a sub-process but does not point at one.`, s.ref);
      }
      if (['task', 'approval'].includes(s.kind) && s.work_minutes == null) {
        find('no_duration', `Step ${s.ref || s.seq} "${s.name}" has no work time, so it cannot be counted in a review.`, s.ref);
      }
      if (!s.lane_id) {
        find('no_lane', `Step ${s.ref || s.seq} "${s.name}" is not in a lane, so the map does not say who does it.`, s.ref);
      }
    }

    /* Do the records classes still resolve? A class that does not is a finding
       and never an error: the authority may simply not be loaded on this
       install yet, and refusing to publish for that would be absurd. */
    const numbers = new Set<string>();
    if (v.classification_number) numbers.add(String(v.classification_number));
    for (const r of (v.records || [])) if (r.classification_number) numbers.add(String(r.classification_number));
    if (numbers.size) {
      const rows = await this.tenant.query(council,
        `SELECT upper(number) AS number FROM disposal.classification
          WHERE upper(number) = ANY($1) AND is_active`,
        [[...numbers].map((n) => n.toUpperCase())]);
      const known = new Set(rows.map((r: Row) => r.number));
      for (const n of numbers) {
        if (!known.has(n.toUpperCase())) {
          find('class_unresolved', `Records class ${n} is not in any loaded disposal authority on this system.`);
        }
      }
    }

    const creating = (v.records || []).filter((r: Row) => r.action === 'created');
    if (!creating.length) {
      find('no_records', 'No step on this map creates a record. Almost every council process does, and the ones that genuinely do not are worth saying so out loud.');
    }

    return out;
  }

  async publish(council: string, userId: string | null, versionId: string, changeNote: string): Promise<Row> {
    const findings = await this.validate(council, versionId);
    const errors = findings.filter((f) => f.severity === 'error');
    if (errors.length) {
      throw new BadRequestException({
        message: `This map cannot be published yet: ${errors.length} problem(s) would leave a reader stuck.`,
        findings,
      });
    }
    if (!changeNote || !changeNote.trim()) {
      throw new BadRequestException('Say what changed in this version. A version history with no change notes answers nothing at a review.');
    }

    return this.tenant.withUser(council, userId, async (c) => {
      const { rows: [v] } = await c.query(
        `SELECT * FROM process.version WHERE id = $1 FOR UPDATE`, [versionId]);
      if (!v) throw new NotFoundException('Version not found');
      if (v.state !== 'draft') throw new BadRequestException('Only a draft can be published.');

      /* Archive the outgoing version FIRST. The partial unique index allows one
         published version per process, so doing this the other way round fails
         on the constraint rather than on anything we could word better. */
      await c.query(
        `UPDATE process.version SET state = 'archived', archived_at = now()
          WHERE process_id = $1 AND state = 'published'`, [v.process_id]);
      const { rows: [published] } = await c.query(`
        UPDATE process.version
           SET state = 'published', published_at = now(), published_by = $2, change_note = $3,
               effective_from = coalesce(effective_from, current_date)
         WHERE id = $1 RETURNING *`, [versionId, userId, changeNote.trim()]);

      /* Publishing IS the review. Moving the review date on here means a council
         that keeps its maps current never sees a false overdue, and a council
         that does not cannot hide it by editing a date field. */
      await c.query(`
        UPDATE process.process
           SET status = 'published',
               last_reviewed_on = current_date,
               next_review_on = current_date + (review_months || ' months')::interval
         WHERE id = $1`, [v.process_id]);

      return published;
    });
  }

  /* =========================================================================
   * THE BUILDER: lanes, steps, transitions, records
   *
   * Every one of these refuses to touch a version that is not a draft. That
   * check is repeated in each method rather than factored into a guard,
   * because it is the single rule that keeps a published map trustworthy and
   * it should be visible at the point of the write.
   * ======================================================================= */

  private async assertDraft(council: string, versionId: string): Promise<void> {
    const [v] = await this.tenant.query(council, 'SELECT state FROM process.version WHERE id = $1', [versionId]);
    if (!v) throw new NotFoundException('Version not found');
    if (v.state !== 'draft') {
      throw new ConflictException('This version is published. Take a new draft to change it, so the map people are reading now does not move under them.');
    }
  }

  /* The enums the database enforces. Named here as well so a value outside them
     comes back as a sentence instead of a 500: `lane_kind_chk` and
     `step_kind_chk` in migration 0256 are the authority, and a request that
     reaches them with a bad value has already got past everything that could
     have explained the problem to somebody. */
  private static readonly LANE_KINDS = ['role', 'position', 'org_unit', 'system', 'external', 'customer'];
  private static readonly STEP_KINDS = ['start', 'task', 'decision', 'approval', 'wait', 'system', 'subprocess', 'end'];

  async saveLane(council: string, userId: string | null, versionId: string, body: Row): Promise<Row[]> {
    await this.assertDraft(council, versionId);
    if (!body?.name) throw new BadRequestException('A lane needs a name.');
    if (body.kind != null && !ProcessService.LANE_KINDS.includes(String(body.kind))) {
      throw new BadRequestException(`A lane is one of: ${ProcessService.LANE_KINDS.join(', ')}.`);
    }
    await this.tenant.withUser(council, userId, async (c) => {
      if (body.id) {
        await c.query(`
          UPDATE process.lane SET name = $2, kind = $3, position_id = $4, org_unit_id = $5,
                 system_name = $6, external_party = $7, sort_order = $8
           WHERE id = $1 AND version_id = $9`,
          [body.id, body.name, body.kind ?? 'role', body.positionId ?? null, body.orgUnitId ?? null,
           body.systemName ?? null, body.externalParty ?? null, body.sortOrder ?? 100, versionId]);
      } else {
        await c.query(`
          INSERT INTO process.lane (version_id, name, kind, position_id, org_unit_id, system_name, external_party, sort_order)
          VALUES ($1,$2,$3,$4,$5,$6,$7,coalesce($8, (SELECT coalesce(max(sort_order),0)+10 FROM process.lane WHERE version_id=$1)))`,
          [versionId, body.name, body.kind ?? 'role', body.positionId ?? null, body.orgUnitId ?? null,
           body.systemName ?? null, body.externalParty ?? null, body.sortOrder ?? null]);
      }
    });
    return this.tenant.query(council, 'SELECT * FROM process.lane WHERE version_id = $1 ORDER BY sort_order, name', [versionId]);
  }

  async deleteLane(council: string, userId: string | null, versionId: string, laneId: string): Promise<void> {
    await this.assertDraft(council, versionId);
    /* Steps survive, without a lane, and the validator reports them. Deleting
       the work because somebody deleted the column it sat in would be the
       wrong trade every time. */
    const n = await this.tenant.withUser(council, userId, async (c) => (await c.query(
      'DELETE FROM process.lane WHERE id = $1 AND version_id = $2', [laneId, versionId])).rowCount);
    /* A delete that matched nothing said "done". Reporting success for a
       request that did nothing is how a screen comes to show a lane the caller
       believes they removed. */
    if (!n) throw new NotFoundException('That lane is not on this version of the map.');
  }

  /**
   * A number a person typed into a duration or a dollar box.
   *
   * Rejected with a sentence rather than allowed through to fail in Postgres as
   * a 500, and bounded at both ends. A negative duration used to be accepted
   * and flowed straight into the service-review headline: one step at minus a
   * hundred thousand minutes produced a claimed saving of 6.67 million hours a
   * year. A figure a council puts in front of its executive should not be
   * reachable by a typo or a stray minus sign.
   */
  private static number(value: any, label: string, max: number): number | null {
    if (value === undefined || value === null || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n)) throw new BadRequestException(`${label} must be a number.`);
    if (!Number.isInteger(n)) throw new BadRequestException(`${label} must be a whole number.`);
    if (n < 0) throw new BadRequestException(`${label} cannot be negative.`);
    if (n > max) throw new BadRequestException(`${label} is larger than this field can hold.`);
    return n;
  }

  async saveStep(council: string, userId: string | null, versionId: string, body: Row): Promise<Row> {
    await this.assertDraft(council, versionId);
    if (!body.name) throw new BadRequestException('A step needs a name.');
    if (body.kind != null && !ProcessService.STEP_KINDS.includes(String(body.kind))) {
      throw new BadRequestException(`A step is one of: ${ProcessService.STEP_KINDS.join(', ')}.`);
    }
    const workMinutes = ProcessService.number(body.workMinutes, 'Work minutes', 2147483647);
    const elapsedMinutes = ProcessService.number(body.elapsedMinutes, 'Elapsed minutes', 2147483647);
    const approvalLimit = ProcessService.number(body.approvalLimit, 'The approval amount', 999999999999);
    return this.tenant.withUser(council, userId, async (c) => {
      /* The lane has to be on THIS version. It was not checked, and a step
         placed in another version's lane made the map, the metrics and the
         validator disagree with one another: the diagram drew the step in the
         "not in a lane" band, the handoff count counted a crossing that did not
         exist, and the validator raised no finding because `lane_id` was not
         null. */
      if (body.laneId) {
        const { rows: [lane] } = await c.query(
          'SELECT id FROM process.lane WHERE id = $1 AND version_id = $2', [body.laneId, versionId]);
        if (!lane) throw new BadRequestException('That lane is not on this version of the map.');
      }
      if (body.subprocessId && body.subprocessId === body.id) {
        throw new BadRequestException('A step cannot be a sub-process of the process it is in.');
      }
      const cols = [
        ['lane_id', body.laneId ?? null], ['ref', body.ref ?? null], ['name', body.name],
        ['description', body.description ?? null], ['kind', body.kind ?? 'task'],
        ['work_minutes', workMinutes], ['elapsed_minutes', elapsedMinutes],
        ['is_value_add', body.isValueAdd ?? true], ['is_rework', body.isRework ?? false],
        ['is_mandatory', body.isMandatory ?? false], ['mandatory_basis', body.mandatoryBasis ?? null],
        ['approver_position_id', body.approverPositionId ?? null], ['approval_limit', approvalLimit],
        ['approval_basis', body.approvalBasis ?? null], ['system_name', body.systemName ?? null],
        ['subprocess_id', body.subprocessId ?? null], ['entity_code', body.entityCode ?? null],
        ['instructions', body.instructions ?? null], ['risk_note', body.riskNote ?? null],
        ['control_note', body.controlNote ?? null],
        /* The approver's TITLE, snapshotted beside the link. The link is
           ON DELETE SET NULL, which is right for the org chart and wrong for a
           published map: deleting a position silently edited a version nobody
           was allowed to edit, and the delegation screen then said the step had
           no approver rather than naming one who has gone. */
        ['approver_position_title', body.approverPositionId
          ? (await c.query('SELECT title FROM property.position WHERE id = $1', [body.approverPositionId]))
              .rows[0]?.title ?? null
          : null],
      ] as Array<[string, any]>;

      if (body.id) {
        const sets = cols.map(([c2], i) => `${c2} = $${i + 2}`).join(', ');
        const { rows: [s] } = await c.query(
          `UPDATE process.step SET ${sets} WHERE id = $1 AND version_id = $${cols.length + 2} RETURNING *`,
          [body.id, ...cols.map(([, v]) => v), versionId]);
        if (!s) throw new NotFoundException('Step not found on this version');
        return s;
      }
      const { rows: [seq] } = await c.query(
        'SELECT coalesce(max(seq), 0) + 1 AS n FROM process.step WHERE version_id = $1', [versionId]);
      const names = cols.map(([c2]) => c2).join(', ');
      const marks = cols.map((_, i) => `$${i + 3}`).join(', ');
      const { rows: [s] } = await c.query(
        `INSERT INTO process.step (version_id, seq, ${names}) VALUES ($1, $2, ${marks}) RETURNING *`,
        [versionId, seq.n, ...cols.map(([, v]) => v)]);
      /* A ref nobody typed defaults to the sequence number, so the step can be
         quoted in a meeting from the moment it exists. */
      if (!body.ref) await c.query('UPDATE process.step SET ref = $2 WHERE id = $1', [s.id, String(seq.n)]);
      return s;
    });
  }

  async deleteStep(council: string, userId: string | null, versionId: string, stepId: string): Promise<void> {
    await this.assertDraft(council, versionId);
    const n = await this.tenant.withUser(council, userId, async (c) => (await c.query(
      'DELETE FROM process.step WHERE id = $1 AND version_id = $2', [stepId, versionId])).rowCount);
    if (!n) throw new NotFoundException('That step is not on this version of the map.');
  }

  /** Move a step up or down the order. The builder is keyboard-first, so this
   *  is the operation a drag would have been. */
  async moveStep(council: string, userId: string | null, versionId: string, stepId: string, dir: 'up' | 'down'): Promise<Row[]> {
    await this.assertDraft(council, versionId);
    await this.tenant.withUser(council, userId, async (c) => {
      const { rows } = await c.query('SELECT id, seq FROM process.step WHERE version_id = $1 ORDER BY seq', [versionId]);
      const i = rows.findIndex((r: Row) => r.id === stepId);
      if (i < 0) throw new NotFoundException('Step not found');
      const j = dir === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= rows.length) return;
      /* Two updates and a parking value, because (version_id, seq) is unique
         and a straight swap collides half way through.
         The parking value is ABOVE the highest seq in use, not -1. `seq` is
         CHECK (seq > 0), so parking at -1 failed the constraint and every
         reorder returned a 500: both arrow buttons in the builder were dead
         from the day they were written, and only the two no-op cases (first up,
         last down) appeared to work because they return before reaching here. */
      const park = Number(rows[rows.length - 1].seq) + 1;
      await c.query('UPDATE process.step SET seq = $2 WHERE id = $1', [rows[i].id, park]);
      await c.query('UPDATE process.step SET seq = $2 WHERE id = $1', [rows[j].id, rows[i].seq]);
      await c.query('UPDATE process.step SET seq = $2 WHERE id = $1', [rows[i].id, rows[j].seq]);
    });
    return this.tenant.query(council, 'SELECT * FROM process.step WHERE version_id = $1 ORDER BY seq', [versionId]);
  }

  /**
   * Join two steps.
   *
   * BOTH STEPS ARE CHECKED AGAINST THIS VERSION, and the reason is the sharpest
   * defect this module has had. A transition is identified by the pair of steps
   * it joins, so a request that named two steps belonging to somebody else's
   * PUBLISHED map, while pointing at a draft the caller was allowed to edit,
   * went straight through the draft guard and rewrote that published map. The
   * same hole let an edge be injected into a map a run was already following:
   * the run offered the injected branch as a legitimate choice, and taking it
   * marked the real end step skipped and closed the run with an outcome that
   * was on no map anybody had ever approved. process.edit was enough for both.
   */
  async saveTransition(council: string, userId: string | null, versionId: string, body: Row): Promise<Row[]> {
    await this.assertDraft(council, versionId);
    if (!body.fromStepId || !body.toStepId) throw new BadRequestException('A transition needs a step at each end.');
    if (body.fromStepId === body.toStepId) throw new BadRequestException('A step cannot follow itself.');
    await this.tenant.withUser(council, userId, async (c) => {
      const { rows: own } = await c.query(
        /* ::uuid[] is not optional. A bare ANY($2) over a JS array of strings
           leaves Postgres unable to deduce the element type and the whole
           request comes back as a 500 instead of the sentence below. */
        'SELECT id FROM process.step WHERE version_id = $1 AND id = ANY($2::uuid[])',
        [versionId, [body.fromStepId, body.toStepId]]);
      if (own.length !== 2) {
        throw new BadRequestException('Both steps must be on this version of the map.');
      }
      await c.query(`
        INSERT INTO process.transition (version_id, from_step_id, to_step_id, condition_label, is_default, sort_order)
        VALUES ($1,$2,$3,$4,coalesce($5,false),coalesce($6,100))
        ON CONFLICT (from_step_id, to_step_id)
        DO UPDATE SET condition_label = EXCLUDED.condition_label, is_default = EXCLUDED.is_default,
                      sort_order = EXCLUDED.sort_order
              WHERE process.transition.version_id = EXCLUDED.version_id`,
        [versionId, body.fromStepId, body.toStepId, body.conditionLabel ?? null, body.isDefault, body.sortOrder]);
    });
    return this.tenant.query(council, 'SELECT * FROM process.transition WHERE version_id = $1 ORDER BY sort_order', [versionId]);
  }

  async deleteTransition(council: string, userId: string | null, versionId: string, id: string): Promise<void> {
    await this.assertDraft(council, versionId);
    await this.tenant.withUser(council, userId, (c) =>
      c.query('DELETE FROM process.transition WHERE id = $1 AND version_id = $2', [id, versionId]));
  }

  async saveStepRecord(council: string, userId: string | null, versionId: string, body: Row): Promise<Row[]> {
    await this.assertDraft(council, versionId);
    if (!body.stepId || !body.recordName) throw new BadRequestException('A record needs a step and a name.');
    await this.tenant.withUser(council, userId, async (c) => {
      const { rows: [ok] } = await c.query(
        'SELECT 1 FROM process.step WHERE id = $1 AND version_id = $2', [body.stepId, versionId]);
      if (!ok) throw new NotFoundException('Step not found on this version');
      if (body.id) {
        await c.query(`
          UPDATE process.step_record
             SET record_name = $2, action = $3, classification_number = $4, entity_code = $5,
                 system_name = $6, format = $7, is_evidence = $8, notes = $9
           WHERE id = $1`,
          [body.id, body.recordName, body.action ?? 'created', body.classificationNumber ?? null,
           body.entityCode ?? null, body.systemName ?? null, body.format ?? null,
           body.isEvidence ?? false, body.notes ?? null]);
      } else {
        await c.query(`
          INSERT INTO process.step_record
            (step_id, record_name, action, classification_number, entity_code, system_name, format, is_evidence, notes)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [body.stepId, body.recordName, body.action ?? 'created', body.classificationNumber ?? null,
           body.entityCode ?? null, body.systemName ?? null, body.format ?? null,
           body.isEvidence ?? false, body.notes ?? null]);
      }
    });
    return this.tenant.query(council, `
      SELECT r.* FROM process.step_record r JOIN process.step s ON s.id = r.step_id
       WHERE s.version_id = $1 ORDER BY s.seq, r.record_name`, [versionId]);
  }

  /* ---- THE SAME FAULT deleteLane ALREADY WARNS ABOUT --------------------
   * `deleteLane`, a couple of hundred lines above, carries this note: "A
   * delete that matched nothing said 'done'. Reporting success for a request
   * that did nothing is how a screen comes to show a lane the caller believes
   * they removed." It was written when that one was fixed. The three deletes
   * below and `assign` in process.run.service.ts never got the same
   * treatment, which is as clear a case of drift rather than a decision as
   * this product has produced: the reasoning was already written down, in
   * this file, and the siblings missed it anyway.
   * ====================================================================== */
  async deleteStepRecord(council: string, userId: string | null, versionId: string, id: string): Promise<void> {
    await this.assertDraft(council, versionId);
    const n = await this.tenant.withUser(council, userId, async (c) => (await c.query(`
      DELETE FROM process.step_record r USING process.step s
       WHERE r.id = $1 AND s.id = r.step_id AND s.version_id = $2`, [id, versionId])).rowCount);
    if (!n) throw new NotFoundException('That record is not on this version of the map.');
  }

  /* =========================================================================
   * DEPENDENCIES, LINKS AND REVIEWS
   * ======================================================================= */

  async saveDependency(council: string, userId: string | null, processId: string, body: Row): Promise<Row[]> {
    if (!body.name) throw new BadRequestException('A dependency needs a name.');
    await this.tenant.withUser(council, userId, (c) => body.id
      ? c.query(`
          UPDATE process.dependency SET kind = $2, name = $3, provider = $4, is_single_point = $5,
                 alternative = $6, contact = $7, tolerance_hours = $8, notes = $9
           WHERE id = $1 AND process_id = $10`,
        [body.id, body.kind ?? 'system', body.name, body.provider ?? null, body.isSinglePoint ?? false,
         body.alternative ?? null, body.contact ?? null, body.toleranceHours ?? null, body.notes ?? null, processId])
      : c.query(`
          INSERT INTO process.dependency
            (process_id, kind, name, provider, is_single_point, alternative, contact, tolerance_hours, notes)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [processId, body.kind ?? 'system', body.name, body.provider ?? null, body.isSinglePoint ?? false,
         body.alternative ?? null, body.contact ?? null, body.toleranceHours ?? null, body.notes ?? null]));
    return this.tenant.query(council,
      'SELECT * FROM process.dependency WHERE process_id = $1 ORDER BY is_single_point DESC, kind, name', [processId]);
  }

  async deleteDependency(council: string, userId: string | null, processId: string, id: string): Promise<void> {
    const n = await this.tenant.withUser(council, userId, async (c) => (await c.query(
      'DELETE FROM process.dependency WHERE id = $1 AND process_id = $2', [id, processId])).rowCount);
    if (!n) throw new NotFoundException('That dependency is not on this process.');
  }

  async saveLink(council: string, userId: string | null, processId: string, body: Row): Promise<Row[]> {
    if (!body.entityCode) throw new BadRequestException('A link needs a register.');
    /* Uniqueness here is two PARTIAL indexes (typed, and the NULL default), so
       ON CONFLICT has no single constraint to name. Update first, insert if
       nothing was updated, inside one transaction so the pair is atomic. */
    await this.tenant.withUser(council, userId, async (c) => {
      const { rowCount } = await c.query(`
        UPDATE process.process_link SET auto_start = coalesce($4,false), notes = $5
         WHERE process_id = $1 AND entity_code = $2 AND type_key IS NOT DISTINCT FROM $3`,
        [processId, body.entityCode, body.typeKey || null, body.autoStart, body.notes ?? null]);
      if (!rowCount) {
        await c.query(`
          INSERT INTO process.process_link (process_id, entity_code, type_key, auto_start, notes)
          VALUES ($1,$2,$3,coalesce($4,false),$5)`,
          [processId, body.entityCode, body.typeKey || null, body.autoStart, body.notes ?? null]);
      }
    });
    return this.tenant.query(council, 'SELECT * FROM process.process_link WHERE process_id = $1', [processId]);
  }

  async deleteLink(council: string, userId: string | null, processId: string, id: string): Promise<void> {
    const n = await this.tenant.withUser(council, userId, async (c) => (await c.query(
      'DELETE FROM process.process_link WHERE id = $1 AND process_id = $2', [id, processId])).rowCount);
    if (!n) throw new NotFoundException('That link is not on this process.');
  }

  async saveReview(council: string, userId: string | null, processId: string, body: Row): Promise<Row> {
    return this.tenant.withUser(council, userId, async (c) => {
      if (body.id) {
        const { rows: [r] } = await c.query(`
          UPDATE process.review
             SET title = coalesce($2, title), status = coalesce($3, status),
                 baseline_version_id = $4, target_version_id = $5, lead_position_id = $6,
                 started_on = $7, due_on = $8, completed_on = $9,
                 scope = $10, findings = $11, decisions = $12, benefit_note = $13
           WHERE id = $1 AND process_id = $14 RETURNING *`,
          [body.id, body.title ?? null, body.status ?? null, body.baselineVersionId ?? null,
           body.targetVersionId ?? null, body.leadPositionId ?? null, body.startedOn ?? null,
           body.dueOn ?? null, body.completedOn ?? null, body.scope ?? null, body.findings ?? null,
           body.decisions ?? null, body.benefitNote ?? null, processId]);
        if (!r) throw new NotFoundException('Review not found');
        return r;
      }
      if (!body.title) throw new BadRequestException('A review needs a title.');
      const { rows: [seq] } = await c.query(`SELECT meta.next_sequence_value('PROCESS_REVIEW') AS code`);
      const { rows: [r] } = await c.query(`
        INSERT INTO process.review
          (process_id, code, title, status, baseline_version_id, target_version_id, lead_position_id,
           started_on, due_on, scope, created_by)
        VALUES ($1,$2,$3,coalesce($4,'planned'),$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [processId, seq.code, body.title, body.status ?? null, body.baselineVersionId ?? null,
         body.targetVersionId ?? null, body.leadPositionId ?? null, body.startedOn ?? null,
         body.dueOn ?? null, body.scope ?? null, userId]);
      return r;
    });
  }
}
