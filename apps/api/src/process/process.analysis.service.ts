import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RegisterCount } from '../common/register-cap';

/** How many unmapped retention classes the gap list returns. A NSW functional
 *  retention authority runs to several thousand classes, so this cap is genuinely
 *  reached at the start of a mapping exercise - which is the moment the number
 *  matters most. Named once so the list and its count cannot drift apart. */
const ORPHAN_CLASS_CAP = 500;

/* =============================================================================
 * PROCESS MAPPING - the read side.
 *
 * Everything here answers a question somebody asks ABOUT the register rather
 * than about one process, and every one of them is a question a council is
 * already asked and currently answers by hand:
 *
 *   "what does this process cost us, and what would the change save"
 *   "which processes create records under this class"
 *   "what can we not stop doing, and what would stop us"
 *   "who is approving things they do not hold a delegation for"
 *   "which maps have gone stale"
 *
 * The arithmetic lives in process.process_metric, a view, so a report pointed
 * at the database gets the same numbers as the screen. Nothing here recomputes
 * what that view already knows.
 * ===========================================================================*/

type Row = Record<string, any>;

/** A working day, for turning minutes into something a person can picture. */
const MINUTES_PER_DAY = 60 * 7.6;

@Injectable()
export class ProcessAnalysisService {
  constructor(private readonly tenant: TenantService) {}

  /* =========================================================================
   * 1. COMPARING TWO MAPS
   *
   * The service review question. Given a baseline version and a target
   * version, what actually changes.
   *
   * WHY THE SAVING IS COMPUTED AND NOT TYPED. A council reporting a service
   * review to its executive is reporting a number somebody will ask about in
   * twelve months. If that number was typed into a box, nobody can reconstruct
   * it. Here it falls out of the two maps: remove a step, the work minutes
   * drop; remove a lane crossing, the handoff count drops. The number is only
   * as good as the maps, which is the right place for the argument to be.
   * ======================================================================= */
  async compare(council: string, baselineVersionId: string, targetVersionId: string): Promise<Row> {
    const rows = await this.tenant.query(council, `
      SELECT m.*, v.version_no, v.map_kind, v.state, p.code AS process_code, p.name AS process_name,
             p.volume_per_year, v.process_id
        FROM process.process_metric m
        JOIN process.version v ON v.id = m.version_id
        JOIN process.process p ON p.id = v.process_id
       WHERE m.version_id = ANY($1)`, [[baselineVersionId, targetVersionId]]);

    const baseline = rows.find((r: Row) => r.version_id === baselineVersionId);
    const target = rows.find((r: Row) => r.version_id === targetVersionId);
    if (!baseline || !target) throw new NotFoundException('One or both versions were not found.');
    /* Both versions must be of the SAME process. Without this the endpoint
       cheerfully compared two unrelated maps and costed the difference using
       whichever process happened to be the baseline, producing a saving for a
       change nobody is making. The screen only ever offers one process's
       versions, so this guards the API against everything else. */
    if (baseline.process_id !== target.process_id) {
      throw new BadRequestException('Those two maps belong to different processes, so the difference between them is not a saving.');
    }

    const n = (v: any) => Number(v ?? 0);
    const delta = (key: string) => n(target[key]) - n(baseline[key]);

    /* Null means nobody has counted. ZERO means somebody counted and the
       answer was none, which is a different sentence and produces a real
       saving of nothing. Treating them alike was exactly the conflation the
       comment below says this code exists to avoid. */
    const counted = baseline.volume_per_year !== null && baseline.volume_per_year !== undefined;
    const volume = n(baseline.volume_per_year);
    const workSavedPerRun = n(baseline.work_minutes) - n(target.work_minutes);
    const elapsedSavedPerRun = n(baseline.elapsed_minutes) - n(target.elapsed_minutes);

    return {
      baseline, target,
      changes: {
        stepCount: delta('step_count'),
        laneCount: delta('lane_count'),
        handoffCount: delta('handoff_count'),
        decisionCount: delta('decision_count'),
        reworkCount: delta('rework_count'),
        nonValueAddCount: delta('non_value_add_count'),
        workMinutes: delta('work_minutes'),
        elapsedMinutes: delta('elapsed_minutes'),
        nonValueAddMinutes: delta('non_value_add_minutes'),
      },
      /* Per run, and then across a year at the volume the register records.
         The annual figure is null rather than zero when the volume is unknown,
         because a saving of "0 hours a year" and "we have not counted how often
         this happens" are different sentences and only one of them is true. */
      effect: {
        workMinutesSavedPerRun: workSavedPerRun,
        elapsedMinutesSavedPerRun: elapsedSavedPerRun,
        volumePerYear: counted ? volume : null,
        workHoursSavedPerYear: counted ? Math.round((workSavedPerRun * volume) / 60) : null,
        workDaysSavedPerYear: counted ? Math.round((workSavedPerRun * volume) / MINUTES_PER_DAY) : null,
        elapsedDaysSavedPerRun: elapsedSavedPerRun ? Math.round((elapsedSavedPerRun / 1440) * 10) / 10 : 0,
      },
      /* A named list, so a review report can say WHICH steps went rather than
         only how many. */
      stepsRemoved: await this.stepsOnlyIn(council, baselineVersionId, targetVersionId),
      stepsAdded: await this.stepsOnlyIn(council, targetVersionId, baselineVersionId),
    };
  }

  /** Steps present on one version and absent, by name, from the other. Matched
   *  on name because a step id is not stable across versions and a name is what
   *  a person recognises. */
  private async stepsOnlyIn(council: string, versionId: string, otherVersionId: string): Promise<Row[]> {
    return this.tenant.query(council, `
      SELECT s.ref, s.name, s.kind, s.work_minutes, s.elapsed_minutes, s.is_rework, s.is_value_add
        FROM process.step s
       WHERE s.version_id = $1
         AND NOT EXISTS (
           SELECT 1 FROM process.step o
            WHERE o.version_id = $2 AND lower(trim(o.name)) = lower(trim(s.name)))
       ORDER BY s.seq`, [versionId, otherVersionId]);
  }

  /* =========================================================================
   * 2. THE RECORDS VIEW
   *
   * Asked from the class end rather than the process end. This is the query a
   * records manager wants and cannot get from any BPM product: for a given
   * function or class, which processes create records under it, at which step,
   * and is that record the evidence the step happened.
   * ======================================================================= */
  async recordsByClass(council: string, opts: { classification?: string; publishedOnly?: boolean } = {}): Promise<Row[]> {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.classification) {
      /* Escaped, for the reason given on the register's own filter: % and _
         are LIKE wildcards and a raw "%" answered a different question. */
      params.push(String(opts.classification).replace(/([%_\\])/g, '\\$1'));
      where.push(`r.classification_number LIKE $${params.length} || '%' ESCAPE '\\'`);
    }
    if (opts.publishedOnly !== false) where.push(`r.state = 'published'`);

    return this.tenant.query(council, `
      SELECT r.*,
             c.name  AS class_name,
             cls.retention_years, cls.disposal_action, cls.trigger_code,
             a.title AS authority_title
        FROM process.records_by_class r
        LEFT JOIN disposal.classification c
               ON upper(c.number) = upper(r.classification_number) AND c.is_active
        LEFT JOIN disposal.class cls ON cls.id = c.class_id
        LEFT JOIN disposal.authority a ON a.id = c.authority_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY r.classification_number, r.process_code, r.step_ref`, params);
  }

  /* THE PREDICATE, ONCE, for the gap list and the count beside it. A count with its
   * own copy of "which classes no process touches" would let the heading mean
   * something different from the rows, on a list whose whole purpose is that the
   * number is complete. */
  private static readonly ORPHAN_CLASS_FROM = `
      FROM disposal.classification c
      JOIN disposal.authority a ON a.id = c.authority_id
     WHERE c.is_active
       AND c.class_id IS NOT NULL
       %FILTER%
       AND NOT EXISTS (
         SELECT 1 FROM process.records_by_class r
          WHERE upper(r.classification_number) = upper(c.number) AND r.state = 'published')
       AND NOT EXISTS (
         SELECT 1 FROM process.process p
          WHERE upper(p.classification_number) = upper(c.number) AND p.retired_on IS NULL)`;

  /**
   * How many classes no process touches, against the 500 the list shows.
   *
   * This is the one list in the module where the CAP AND THE NUMBER ARE THE POINT.
   * It answers "how much of the council's retention authority is unmapped?", and a
   * records manager reads that answer as a measure of how far the mapping has to
   * go. A council's retention authority runs to far more classes than any list can
   * show: FA450, the current NSW functional retention and disposal authority for
   * local government, carries 122 of them, and the nine general authorities LGERP
   * ships beside it carry the rest, 1,472 classifications in all, of which 1,468
   * resolve to a disposal class. (Those counts are not from memory:
   * db/authorityloadtest.js checks every one of them against the exports State
   * Archives issued.) So on a council at the beginning of this work the list was a
   * wall of 500 rows out of nearly fifteen hundred and the screen said nothing
   * about the other thousand. The gap looked a third of its real size, which is the
   * direction that makes it look finishable.
   *
   * Naming the CURRENT instrument here is deliberate. This comment used to name a
   * general authority that has since been superseded, which is how a reader comes
   * away believing a withdrawn instrument still authorises something. There is one
   * answer to "what may this council destroy", and a comment is one of the places
   * a second one takes root; db/authorityloadtest.js scans this tree for the
   * superseded number for that reason.
   *
   * A bare count over the same predicate. Two NOT EXISTS anti-joins on a catalogue
   * of a few thousand rows.
   */
  async classesWithoutProcessCount(council: string, authorityId?: string): Promise<RegisterCount> {
    const params: any[] = [];
    let filter = '';
    if (authorityId) { params.push(authorityId); filter = `AND c.authority_id = $${params.length}`; }
    const rows = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n ${ProcessAnalysisService.ORPHAN_CLASS_FROM.replace('%FILTER%', filter)}`, params);
    return { total: Number(rows[0]?.n || 0), cap: ORPHAN_CLASS_CAP };
  }

  /** The other direction: a class that no process touches. A gap in the map,
   *  not a gap in the authority, and worth showing as such. */
  async classesWithoutProcess(council: string, authorityId?: string): Promise<Row[]> {
    const params: any[] = [];
    let filter = '';
    if (authorityId) { params.push(authorityId); filter = `AND c.authority_id = $${params.length}`; }
    return this.tenant.query(council, `
      SELECT c.number, c.name, a.title AS authority_title
        ${ProcessAnalysisService.ORPHAN_CLASS_FROM.replace('%FILTER%', filter)}
       ORDER BY c.number
       LIMIT ${ORPHAN_CLASS_CAP}`, params);
  }

  /* =========================================================================
   * 3. CONTINUITY
   *
   * What the council cannot stop doing, and what would stop it. Ordered so the
   * conversation starts where it should: critical processes with a single
   * point of failure and no documented workaround.
   * ======================================================================= */
  async continuity(council: string): Promise<Row> {
    const processes = await this.tenant.query(council, `
      SELECT p.id, p.code, p.name, p.criticality, p.mtpd_hours, p.rto_hours, p.rpo_hours,
             p.manual_workaround, p.minimum_staff, p.peak_period, p.statutory_basis,
             ou.name AS org_unit_name, pos.title AS owner_position_title,
             (SELECT count(*) FROM process.dependency d WHERE d.process_id = p.id) AS dependency_count,
             (SELECT count(*) FROM process.dependency d WHERE d.process_id = p.id AND d.is_single_point) AS spof_count,
             (SELECT min(d.tolerance_hours) FROM process.dependency d
               WHERE d.process_id = p.id AND d.is_single_point) AS tightest_tolerance_hours
        FROM process.process p
        LEFT JOIN property.org_unit ou ON ou.id = p.org_unit_id
        LEFT JOIN property.position pos ON pos.id = p.owner_position_id
       WHERE p.retired_on IS NULL
       ORDER BY CASE p.criticality WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,
                p.code`);

    /* The findings list. Each one is a sentence a council can act on, and each
       is a fact about what has and has not been recorded rather than a score. */
    const findings: Row[] = [];
    for (const p of processes) {
      const critical = ['critical', 'high'].includes(p.criticality);
      if (critical && Number(p.spof_count) > 0 && !p.manual_workaround) {
        findings.push({
          code: 'spof_no_workaround', processId: p.id, processCode: p.code, processName: p.name,
          message: `${p.name} is ${p.criticality} and has ${p.spof_count} single point(s) of failure with no manual workaround recorded.`,
        });
      }
      if (critical && p.mtpd_hours == null) {
        findings.push({
          code: 'no_mtpd', processId: p.id, processCode: p.code, processName: p.name,
          message: `${p.name} is ${p.criticality} and nobody has said how long the council could manage without it.`,
        });
      }
      if (p.mtpd_hours != null && p.rto_hours != null && Number(p.rto_hours) > Number(p.mtpd_hours)) {
        findings.push({
          code: 'rto_exceeds_mtpd', processId: p.id, processCode: p.code, processName: p.name,
          message: `${p.name} plans to be back in ${p.rto_hours} hours but can only tolerate ${p.mtpd_hours}. The recovery plan does not meet the stated need.`,
        });
      }
      if (critical && Number(p.dependency_count) === 0) {
        findings.push({
          code: 'no_dependencies', processId: p.id, processCode: p.code, processName: p.name,
          message: `${p.name} is ${p.criticality} and has no dependencies recorded, which is unlikely to be true.`,
        });
      }
    }

    /* Dependencies shared across processes. The one a continuity plan misses,
       because each process looks survivable on its own page. */
    const shared = await this.tenant.query(council, `
      SELECT lower(trim(d.name)) AS name_key, min(d.name) AS name, d.kind,
             count(DISTINCT d.process_id)::int AS process_count,
             bool_or(d.is_single_point) AS any_single_point,
             count(DISTINCT d.process_id) FILTER (WHERE p.criticality IN ('critical','high'))::int AS critical_count,
             array_agg(DISTINCT p.code ORDER BY p.code) AS process_codes
        FROM process.dependency d
        JOIN process.process p ON p.id = d.process_id AND p.retired_on IS NULL
       GROUP BY lower(trim(d.name)), d.kind
      HAVING count(DISTINCT d.process_id) > 1
       ORDER BY count(DISTINCT p.id) FILTER (WHERE p.criticality IN ('critical','high')) DESC,
                count(DISTINCT d.process_id) DESC`);

    return { processes, findings, sharedDependencies: shared };
  }

  /* =========================================================================
   * 4. DELEGATIONS
   *
   * Every approval step on every PUBLISHED map, checked against the position's
   * purchase limit on the org chart. A shortfall is a finding, never a block:
   * the map is telling the truth about a process that is wrong, which is
   * exactly what it is for.
   * ======================================================================= */
  async delegations(council: string): Promise<Row[]> {
    return this.tenant.query(council, `
      SELECT p.id AS process_id, p.code AS process_code, p.name AS process_name,
             v.version_no, s.ref AS step_ref, s.name AS step_name,
             s.approval_limit, s.approval_basis,
             pos.id AS position_id,
             /* The snapshot first. A position deleted from the org chart nulls
                the link, and the published map then said the step had no
                approver instead of naming one who has gone. */
             coalesce(pos.title, s.approver_position_title) AS position_title,
             (pos.id IS NULL AND s.approver_position_title IS NOT NULL) AS position_gone,
             pos.purchase_limit,
             pos.is_manager, act.title AS acting_delegate_title,
             CASE
               WHEN s.approver_position_id IS NULL AND s.approver_position_title IS NOT NULL THEN 'position_gone'
               WHEN s.approver_position_id IS NULL THEN 'unassigned'
               WHEN s.approval_limit IS NULL THEN 'no_limit_stated'
               WHEN pos.purchase_limit >= s.approval_limit THEN 'ok'
               ELSE 'short'
             END AS verdict
        FROM process.step s
        JOIN process.version v ON v.id = s.version_id AND v.state = 'published'
        JOIN process.process p ON p.id = v.process_id AND p.retired_on IS NULL
        LEFT JOIN property.position pos ON pos.id = s.approver_position_id
        LEFT JOIN property.position act ON act.id = pos.acting_delegate_position_id
       WHERE s.kind = 'approval'
       ORDER BY
         CASE
           WHEN s.approver_position_id IS NULL THEN 1
           WHEN s.approval_limit IS NOT NULL AND pos.purchase_limit < s.approval_limit THEN 0
           ELSE 2 END,
         p.code, s.seq`);
  }

  /* =========================================================================
   * 5. REGISTER HEALTH
   *
   * The dashboard. Written to be uncomfortable rather than reassuring: a
   * process register is only worth having if somebody is told when it has
   * stopped being true.
   * ======================================================================= */
  async health(council: string): Promise<Row> {
    const [counts] = await this.tenant.query(council, `
      SELECT
        count(*)::int                                                            AS total,
        count(*) FILTER (WHERE status = 'published')::int                        AS published,
        count(*) FILTER (WHERE status = 'draft')::int                            AS never_published,
        count(*) FILTER (WHERE status = 'under_review')::int                     AS under_review,
        count(*) FILTER (WHERE criticality = 'critical')::int                    AS critical,
        count(*) FILTER (WHERE next_review_on IS NOT NULL
                           AND next_review_on <= current_date)::int              AS overdue_review,
        count(*) FILTER (WHERE next_review_on IS NOT NULL
                           AND next_review_on > current_date
                           AND next_review_on <= current_date + 60)::int         AS review_due_soon,
        count(*) FILTER (WHERE owner_position_id IS NULL)::int                   AS unowned,
        count(*) FILTER (WHERE classification_number IS NULL)::int               AS unclassified
        FROM process.process WHERE retired_on IS NULL`);

    const overdue = await this.tenant.query(council, `
      SELECT p.id, p.code, p.name, p.criticality, p.next_review_on, p.last_reviewed_on,
             pos.title AS owner_position_title,
             (current_date - p.next_review_on)::int AS days_overdue
        FROM process.process p
        LEFT JOIN property.position pos ON pos.id = p.owner_position_id
       WHERE p.retired_on IS NULL AND p.next_review_on IS NOT NULL AND p.next_review_on <= current_date
       ORDER BY p.next_review_on`);

    const unowned = await this.tenant.query(council, `
      SELECT id, code, name, criticality FROM process.process
       WHERE retired_on IS NULL AND owner_position_id IS NULL ORDER BY code`);

    /* A process whose owning position no longer exists on the org chart, or is
       no longer active. The orphan a register acquires quietly, during a
       restructure, and which nobody notices until the review falls due. */
    const orphaned = await this.tenant.query(council, `
      SELECT p.id, p.code, p.name, p.criticality, pos.title AS owner_position_title
        FROM process.process p
        JOIN property.position pos ON pos.id = p.owner_position_id
       WHERE p.retired_on IS NULL AND pos.is_active = false
       ORDER BY p.code`);

    const byCriticality = await this.tenant.query(council, `
      SELECT criticality, count(*)::int AS n FROM process.process
       WHERE retired_on IS NULL GROUP BY criticality`);

    const byUnit = await this.tenant.query(council, `
      SELECT coalesce(ou.name, 'Not assigned') AS org_unit_name, count(*)::int AS n
        FROM process.process p
        LEFT JOIN property.org_unit ou ON ou.id = p.org_unit_id
       WHERE p.retired_on IS NULL
       GROUP BY coalesce(ou.name, 'Not assigned') ORDER BY n DESC`);

    /* `process_id` is here so the SCREEN can open the review.
       It was left out, and the consequence was a screen called Service Reviews
       that listed them and gave no way to reach one: a review lives on its
       process, and without the process id the row had nothing to open. A list
       of things you cannot open is a report, not a screen, and this one is not
       named like a report. */
    const openReviews = await this.tenant.query(council, `
      SELECT r.id, r.code, r.title, r.status, r.due_on, r.lead_position_id,
             p.id AS process_id, p.code AS process_code, p.name AS process_name,
             (r.due_on < current_date) AS overdue
        FROM process.review r JOIN process.process p ON p.id = r.process_id
       WHERE r.status IN ('planned','in_progress')
       ORDER BY r.due_on NULLS LAST`);

    const delegationIssues = (await this.delegations(council)).filter((d: Row) => d.verdict === 'short' || d.verdict === 'unassigned');

    return { counts, overdue, unowned, orphaned, byCriticality, byUnit, openReviews, delegationIssues };
  }

  /* =========================================================================
   * 6. WHAT GOVERNS THIS RECORD
   *
   * Asked from inside another module: given a register and a type, which
   * published process describes how this work is meant to be done. This is what
   * turns the map from a document into something an officer meets at the moment
   * they need it.
   * ======================================================================= */
  async forEntity(council: string, entityCode: string, typeKey?: string): Promise<Row[]> {
    return this.tenant.query(council, `
      SELECT p.id, p.code, p.name, p.purpose, p.status, l.type_key, l.auto_start,
             v.id AS published_version_id, v.version_no
        FROM process.process_link l
        JOIN process.process p ON p.id = l.process_id AND p.retired_on IS NULL
        LEFT JOIN process.version v ON v.process_id = p.id AND v.state = 'published'
       WHERE l.entity_code = $1
         AND (l.type_key IS NULL OR l.type_key = $2)
       ORDER BY l.type_key NULLS LAST, p.code`, [entityCode, typeKey ?? null]);
  }
}
