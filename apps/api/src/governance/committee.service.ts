import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ComplianceService } from './compliance.service';
import { Actor } from './staff-authority.service';
import { hasPermission } from '../auth/auth.decorators';
import { retentionPhrase, triggerLines } from '../disposal/disposal.vocabulary';

/* =============================================================================
 * Committees, and who sits on them.
 *
 * WHY THIS IS ITS OWN SERVICE AND NOT THREE MORE METHODS ON MeetingService.
 * A committee is not part of running a meeting. It is the BODY whose meetings
 * those are, and its membership register is the thing that decides who may read
 * a closed session. Keeping it separate is how the next person notices that
 * maintaining it is not an ordinary bit of meeting admin.
 *
 * ---- THE PERMISSION, AND WHY IT IS NARROWER THAN governance.edit ------------
 * The controller is @PermModule('governance'), so a read here derives
 * governance.view and a write derives governance.edit, like everything else in
 * the module. That is enough for the committee's NAME, its code, its kind, its
 * terms of reference and its sort order: none of those grant anybody access to
 * anything.
 *
 * Two kinds of write DO grant access to closed session papers, and both require
 * governance.confidential ON TOP of the derived governance.edit:
 *
 *   * any change to membership (adding somebody, changing their dates, ending
 *     an appointment), because membership IS the entitlement; and
 *   * setting mayor_ex_officio, because turning it on entitles the Mayor to this
 *     committee's closed session without naming her anywhere.
 *
 * The reasoning is simply that you should not be able to hand out a thing you
 * are not allowed to read yourself. governance.confidential is reused rather
 * than a new permission being invented, because a permission that no role has
 * been granted yet is a permission that locks the feature out of every existing
 * install until somebody edits a role.
 *
 * A membership is ENDED, never deleted. The question a council has to answer
 * after the event is "who was entitled to read this on the night", and a deleted
 * row cannot answer it. So there is no DELETE route here at all.
 *
 * ---- AND ONE WRITE THAT IS A RECORDS DECISION, NOT A GOVERNANCE ONE ---------
 *
 * The COMPOSITION of the body (migration 0277) is the fact the retention class of
 * every report to it follows from: FA450-07.01 "Council and sub committees of
 * Council" is required as State archives and its own note limits it to a body
 * "comprised of Council members only", while a body with community members on it
 * falls to GA28-01 COMMITTEES, where the disposition ranges from State archives
 * down to destroy 5 years after the completed date. It grants nobody access to
 * anything, so it does not need governance.confidential, and it is not ordinary
 * meeting admin either: the person who will be asked to prove it at audit is the
 * records officer.
 *
 * So `saveComposition` accepts EITHER governance.edit OR admin.config, which is
 * the permission the Records Mapping screen writes under. The two people who
 * legitimately hold this fact are the governance officer, who has the resolution
 * that constituted the body in front of her, and the records manager, who owns
 * everything else about how a report is sentenced. Requiring both would put the
 * feature out of reach of each of them on their own; requiring governance.edit
 * alone would mean a records manager could see the class that follows and not fix
 * the fact it follows from, which is the situation this whole change exists to
 * end.
 *
 * It is a route of its own rather than three more fields on the committee PATCH,
 * because that PATCH is governance.edit and nothing but, and widening it would
 * hand a records officer the committee's name, code and standing as well.
 * ===========================================================================*/

const ROLES = new Set(['chair', 'deputy_chair', 'member']);
const KINDS = new Set(['committee', 's355', 'advisory']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/* The two columns migration 0277 added, and the values its CHECK constraints
 * allow. Duplicated here rather than read from the database for the same reason
 * KINDS above is: a bad value should come back as a sentence an officer can read,
 * not as a constraint violation and a line in a log. The body CLASSES these two
 * combine into are NOT listed here — they are rows in property.gov_body_class,
 * read from the database wherever they are needed, because they are joined to in
 * SQL by disposal.record_type_of and a second copy in TypeScript is a second copy
 * that drifts. */
const COMPOSITIONS = new Set(['unrecorded', 'councillors_only', 'includes_non_councillors']);
const BODY_CHARACTERS = new Set([
  'unrecorded', 'advisory_consultative', 'inter_agency_secretariat', 'inter_agency_other',
  'internal_strategic', 'internal_conditions', 'internal_operational',
]);

/** The typed register a report's retention mapping hangs off (0277). Named once. */
const BODY_TYPE_ENTITY = 'gov_report_body_type';

@Injectable()
export class CommitteeService {
  constructor(private readonly tenant: TenantService, private readonly compliance: ComplianceService) {}

  /** Refuse a write that would hand somebody access to a closed session. */
  private requireConfidentialGrant(mayReadConfidential: boolean, what: string): void {
    if (!mayReadConfidential) {
      throw new ForbiddenException(
        `${what} decides who may read this committee's confidential meeting papers, so it needs the governance.confidential permission as well as governance.edit.`);
    }
  }

  // =========================================================================
  //  Committees
  // =========================================================================
  /* ---- WHY EVERY COMMITTEE ROW CARRIES THE EX OFFICIO MAYOR BY NAME --------
   *
   * mayorExOfficio is a setting on the committee. It is NOT the answer to "is
   * somebody entitled to this committee's closed session ex officio", and the
   * staff screen was reading it as though it were: it printed "+ the Mayor"
   * beside the head count, and named her from the elected members register, on
   * the strength of that boolean alone. So it promised an ex officio member in two
   * situations where there is not one. If no councillor is flagged is_mayor (the
   * ordinary state of affairs for the weeks between an election and the mayoral
   * election, and the state of any council that has not filled the register in
   * yet) the switch is on and nobody is entitled by it; db/governancetest.js
   * asserts that property.gov_may_read_pack agrees, refusing everybody ex officio
   * when nobody is flagged. And if the councillor flagged Mayor has stopped
   * serving, by deactivation or by the end of a term, the switch is still on and
   * she is not entitled either, because gov_serving_councillor_id refuses her
   * first.
   *
   * The screen cannot work either of those out from a boolean, so it is not asked
   * to. exOfficioMayorName is the SERVING councillor flagged Mayor, or null, and
   * mayorExOfficioEntitled is the conjunction the screen should actually print:
   * this committee has the setting AND there is somebody it currently entitles.
   * Both are resolved through property.gov_serving_councillor_id, the same
   * function gov_may_read_pack resolves the caller through, so "the screen says
   * the Mayor is entitled" and "the Mayor can open the pack" cannot part company.
   *
   * ORDER BY sort_order, full_name on a register that should hold at most one
   * Mayor: bad data in that register must not change which answer comes back
   * between two reads of the same screen, and the entitlement function tolerates
   * two mayors by entitling both, so this names one of them stably rather than
   * whichever the planner returned first.
   */
  private static readonly EX_OFFICIO_MAYOR = `
    (SELECT cr.full_name FROM property.councillor cr
      WHERE cr.is_mayor AND property.gov_serving_councillor_id(cr.customer_id) IS NOT NULL
      ORDER BY cr.sort_order, cr.full_name LIMIT 1)`;

  /* ---- WHAT "ENTITLED TODAY" COUNTS ---------------------------------------
   * The same two functions the membership register reports per row, for the same
   * reason: a head count on the list screen and the list of heads on the record
   * screen have to be the same people. See the note on members() below.
   */
  private static readonly ENTITLED_MEMBER_COUNT = `
    (SELECT count(*)::int
       FROM property.committee_member cm
       JOIN property.councillor cr ON cr.id = cm.councillor_id
      WHERE cm.committee_id = k.id
        AND property.gov_appointment_is_current(cm.is_current, cm.start_date, cm.end_date)
        AND property.gov_serving_councillor_id(cr.customer_id) IS NOT NULL)`;

  /* ---- THE RETENTION FACTS, ON EVERY COMMITTEE ROW -------------------------
   *
   * `bodyClass` is `property.gov_body_class_of` and nothing else — the SAME
   * function `disposal.record_type_of` resolves a report's documents through, so
   * the committee register cannot say a body is councillor-only while the
   * sentencing pass files its reports somewhere else. NULL is the honest answer
   * and means the council has not recorded enough to say, which is the state
   * every committee is in the day this ships.
   *
   * `bodyClassMappedClassNo` is the AUTHORITY CLASS the council has mapped that
   * body class to, resolved through `disposal.class_for_type` with the same
   * is_active / NOT is_heading test `disposal.class_for_record` applies — so a
   * mapping left pointing at a withdrawn class or at a heading reads as unmapped
   * here exactly as it does to the pass, rather than being named on the screen as
   * though it governed. It is NULL both where the body class is unknown and where
   * the council has not mapped it, and the screen has to tell those two apart,
   * which is why `bodyClass` is reported beside it.
   */
  private static readonly BODY_CLASS = `property.gov_body_class_of(k.id)`;
  private static readonly MAPPED_CLASS = `
    (SELECT c.class_no FROM disposal.class c
      WHERE c.id = disposal.class_for_type('${BODY_TYPE_ENTITY}', property.gov_body_class_of(k.id))
        AND c.is_active AND NOT c.is_heading)`;

  list(council: string, includeInactive = false) {
    return this.tenant.query(council,
      `SELECT k.id::text, k.code, k.name, k.kind, k.mayor_ex_officio AS "mayorExOfficio",
              k.terms_of_reference AS "termsOfReference", k.is_active AS "isActive",
              k.sort_order AS "sortOrder",
              k.composition, k.body_character AS "bodyCharacter",
              ${CommitteeService.BODY_CLASS} AS "bodyClass",
              ${CommitteeService.MAPPED_CLASS} AS "retentionClassNo",
              ${CommitteeService.ENTITLED_MEMBER_COUNT} AS "currentMembers",
              ${CommitteeService.EX_OFFICIO_MAYOR} AS "exOfficioMayorName",
              (k.mayor_ex_officio AND ${CommitteeService.EX_OFFICIO_MAYOR} IS NOT NULL) AS "mayorExOfficioEntitled",
              (SELECT count(*)::int FROM property.gov_meeting m WHERE m.committee_id = k.id) AS "meetings"
         FROM property.committee k
        ${includeInactive ? '' : 'WHERE k.is_active'}
        ORDER BY k.sort_order, k.name`);
  }

  async get(council: string, id: string, permissions: string[] = []) {
    this.compliance.assertId(id, 'committee');
    const [k] = await this.tenant.query<any>(council,
      `SELECT k.id::text, k.code, k.name, k.kind, k.mayor_ex_officio AS "mayorExOfficio",
              k.terms_of_reference AS "termsOfReference", k.is_active AS "isActive",
              k.sort_order AS "sortOrder",
              k.composition, k.body_character AS "bodyCharacter",
              k.composition_basis AS "compositionBasis",
              k.composition_recorded_at AS "compositionRecordedAt",
              u.display_name AS "compositionRecordedBy",
              ${CommitteeService.ENTITLED_MEMBER_COUNT} AS "currentMembers",
              ${CommitteeService.EX_OFFICIO_MAYOR} AS "exOfficioMayorName",
              (k.mayor_ex_officio AND ${CommitteeService.EX_OFFICIO_MAYOR} IS NOT NULL) AS "mayorExOfficioEntitled"
         FROM property.committee k
         LEFT JOIN platform.app_user u ON u.id = k.composition_recorded_by
        WHERE k.id = $1`, [id]);
    if (!k) throw new NotFoundException('That committee could not be found.');
    k.members = await this.members(council, id, true);
    k.retention = await this.retention(council, id);
    /* The SERVER decides whether this officer may record the composition, and the
     * screen draws the controls on the answer. A second copy of the rule in the
     * browser is a screen offering a control the API refuses, or hiding one it
     * would have allowed, and this one is an OR of two permissions from different
     * modules, which is exactly the kind a client-side copy gets wrong. */
    k.mayRecordComposition = CommitteeService.mayRecordComposition(permissions);
    return k;
  }

  // =========================================================================
  //  WHAT A REPORT TO THIS BODY IS SENTENCED UNDER
  // =========================================================================
  /**
   * The retention answer for one committee, in one place, so that an officer can
   * read "this committee is councillor-only, so its reports are required as State
   * archives" without opening a second screen and joining it up themselves.
   *
   * ---- WHY THIS BELONGS ON THE COMMITTEE AND NOT ONLY ON THE MAPPING SCREEN --
   *
   * Because the two halves of the answer live in different places and neither is
   * any use alone. The Records Mapping screen knows that `sub_committee` files at
   * FA450-07.01; it does not know, and has no business knowing, which of this
   * council's eleven committees are sub committees. The committee register knows
   * that. Until now a records officer asked to prove what happens to a report had
   * to hold both screens in their head, and the most common failure of a records
   * system is not a wrong rule, it is a right rule nobody can find.
   *
   * ---- WHAT IT REFUSES TO PRETEND -------------------------------------------
   *
   * `bodyClass` NULL is not dressed up as anything. `outstanding` names WHICH
   * question is unanswered, because the two are fixed by different answers: "is
   * every member a councillor" is read off the resolution that constituted the
   * body, and "which GA28-01 shape is it" is read off its terms of reference. A
   * single "not set" would send an officer looking in the wrong document.
   *
   * `mapped` NULL with a known body class is a DIFFERENT state again, and the
   * screen says so: the fact is recorded, and the council has not yet decided
   * which authority class that body's reports file at. The first is governance
   * work and the second is records work, and conflating them is how each waits
   * for the other.
   *
   * ---- WHAT IT DOES NOT READ ------------------------------------------------
   *
   * Nothing about any individual report. `reports` and `documents` are counts over
   * the meetings of this committee, and no title, reference, author or
   * confidentiality flag is selected, let alone returned. That is deliberate: a
   * records screen must not become a second path to a confidential business paper,
   * which is the hole records/register-record-rules.ts was written to close on the
   * file view and the disposal panel. A COUNT of reports at a committee discloses
   * nothing the register does not already show everybody — migration 0275 records
   * that the report register "returns a confidential report's ROW to everybody
   * while withholding its content" — and there is no route from here to a file
   * name, which is the thing that is actually withheld.
   */
  async retention(council: string, committeeId: string) {
    this.compliance.assertId(committeeId, 'committee');
    const [r] = await this.tenant.query<any>(council,
      /* The CTE reads the committee, so a committee id that names nothing comes
         back as NO ROW and this answers null, rather than as a row with an empty
         body class that a screen would draw as "composition not recorded" about a
         committee that does not exist. */
      `WITH bc AS (
         SELECT property.gov_body_class_of(k.id) AS code, k.composition, k.body_character
           FROM property.committee k WHERE k.id = $1::uuid)
       SELECT bc.code                        AS "bodyClass",
              bc.composition                 AS composition,
              bc.body_character              AS "bodyCharacter",
              b.label                        AS "bodyClassLabel",
              b.description                  AS "bodyClassDescription",
              b.authority_note               AS "authorityNote",
              cl.number                      AS "classificationNumber",
              cl.name                        AS "classificationName",
              c.id::text                     AS "classId",
              c.class_no                     AS "classNo",
              c.title                        AS "className",
              c.disposal_action              AS "disposalAction",
              c.requires_review              AS "requiresReview",
              c.retention_years              AS "retentionYears",
              c.retention_note               AS "retentionNote",
              c.use_earliest                 AS "useEarliest",
              disposal.class_trigger_json(c.id) AS triggers,
              a.number                       AS authority,
              a.status                       AS "authorityStatus",
              (SELECT count(*)::int FROM property.gov_report rep
                 JOIN property.gov_meeting mm ON mm.id = rep.meeting_id
                WHERE mm.committee_id = $1::uuid)               AS reports,
              (SELECT count(*)::int FROM property.attachment at
                 JOIN property.gov_report rep ON rep.id = at.record_id
                 JOIN property.gov_meeting mm ON mm.id = rep.meeting_id
                WHERE disposal.normalise_register(at.entity_code::text) = 'gov_report'
                  AND mm.committee_id = $1::uuid)               AS documents,
              (SELECT count(*)::int FROM property.attachment at
                 JOIN property.gov_report rep ON rep.id = at.record_id
                 JOIN property.gov_meeting mm ON mm.id = rep.meeting_id
                WHERE disposal.normalise_register(at.entity_code::text) = 'gov_report'
                  AND mm.committee_id = $1::uuid
                  AND EXISTS (SELECT 1 FROM disposal.record_sentence s
                               WHERE s.blob_table = 'property.attachment' AND s.row_id = at.id)) AS "documentsSentenced"
         FROM bc
         LEFT JOIN property.gov_body_class b ON b.code = bc.code
         LEFT JOIN disposal.class c
                ON c.id = (SELECT lc.id FROM disposal.class lc
                            WHERE lc.id = disposal.class_for_type($2, bc.code)
                              AND lc.is_active AND NOT lc.is_heading)
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
         LEFT JOIN disposal.type_sentence ts ON ts.id = disposal.type_sentence_for($2, bc.code)
         LEFT JOIN disposal.classification cl ON cl.id = ts.classification_id`,
      [committeeId, BODY_TYPE_ENTITY]);
    if (!r) return null;

    const mapped = r.classId ? {
      authority: r.authority, authorityStatus: r.authorityStatus,
      classNo: r.classNo, className: r.className,
      classificationNumber: r.classificationNumber, classificationName: r.classificationName,
      /* The one sentence a records officer checks against the instrument, composed
       * by `retentionPhrase` — the same renderer the mapping screen, the Records
       * panel and the disposal register use, so the four of them cannot describe
       * one class four ways. */
      phrase: retentionPhrase(r),
      triggers: triggerLines(r),
      retentionNote: r.retentionNote,
    } : null;

    return {
      bodyClass: r.bodyClass ?? null,
      bodyClassLabel: r.bodyClassLabel ?? null,
      bodyClassDescription: r.bodyClassDescription ?? null,
      /** The published class this body class points at, quoted from the authority.
       *  A recommendation with a citation, never a mapping: what the council has
       *  actually decided is `mapped`, and it is null until they decide it. */
      authorityNote: r.authorityNote ?? null,
      mapped,
      /** Which question is still unanswered, named rather than implied. */
      outstanding: CommitteeService.outstanding(r.composition, r.bodyCharacter, r.bodyClass),
      entityCode: BODY_TYPE_ENTITY,
      reports: Number(r.reports || 0),
      documents: Number(r.documents || 0),
      documentsSentenced: Number(r.documentsSentenced || 0),
    };
  }

  /**
   * WHICH OF THE TWO QUESTIONS IS OUTSTANDING.
   *
   * Computed from the body class rather than from the columns, so it cannot
   * disagree with `property.gov_body_class_of`: a body class means both questions
   * are answered, by definition, and there is nothing outstanding whatever the
   * columns look like.
   */
  private static outstanding(
    composition: string | null, bodyCharacter: string | null, bodyClass: string | null,
  ): 'none' | 'composition' | 'character' {
    if (bodyClass) return 'none';
    return composition === 'includes_non_councillors' ? 'character' : 'composition';
  }

  /** governance.edit, or the records manager's admin.config. See the header. */
  private static mayRecordComposition(permissions: string[] = []): boolean {
    const p = permissions || [];
    return p.includes('*') || hasPermission(p, 'governance.edit') || hasPermission(p, 'admin.config');
  }

  /**
   * Record the composition of the body, which is the fact its reports' retention
   * class follows from.
   *
   * WHAT IS REFUSED, AND WHY EACH REFUSAL IS A SENTENCE RATHER THAN A CONSTRAINT
   * VIOLATION. Both columns carry CHECK constraints (migration 0277) and a check
   * violation reaches an officer as a 500 and a line in a log, so the values are
   * tested here first, exactly as `kind` already is on save().
   *
   * THE BASIS IS ASKED FOR AND NOT DEMANDED. A records officer will be asked to
   * prove this at audit and the terms of reference clause is the proof, so the
   * field is there and the screen presses for it. It is not made mandatory: a
   * council part way through recording eleven committees is better off with the
   * composition recorded and the citation to follow than with nothing recorded at
   * all, and refusing the answer because the working is missing would produce
   * exactly that.
   *
   * RECORDED WITH A NAME AND A DATE, every time, because a retention class follows
   * from it. `composition_recorded_at` is set on every write and not only on the
   * first, so what it answers is "when was this last decided", which is the
   * question an auditor asks about a class that changed.
   */
  async saveComposition(council: string, actor: Actor, permissions: string[], id: string, dto: any) {
    this.compliance.assertId(id, 'committee');
    const assignments = this.compositionAssignments(dto, permissions);
    if (!assignments.length) return { id, ok: true };
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const vals: any[] = [id];
      const sets = assignments.map(([col, v]) => { vals.push(v); return `${col}=$${vals.length}`; });
      sets.push('composition_recorded_at=now()');
      vals.push(actor.userId); sets.push(`composition_recorded_by=$${vals.length}`);
      const r = await c.query(
        `UPDATE property.committee SET ${sets.join(', ')} WHERE id=$1 RETURNING id::text`, vals);
      if (!r.rows.length) throw new NotFoundException('That committee could not be found.');
      return { id, ok: true };
    });
  }

  /**
   * THE COMPOSITION COLUMNS, VALIDATED, AS (column, value) PAIRS.
   *
   * ONE IMPLEMENTATION FOR TWO DOORS. The composition can be written from the
   * committee PATCH (which a governance officer's screen already calls) and from
   * the composition route (which a records manager holding admin.config and no
   * governance.edit can call). Two doors into one room is fine; two
   * implementations of what these three fields MEAN is not, because the thing that
   * would drift is whether an unvalidated value reached a CHECK constraint, or
   * whether a change was recorded with a name and a date against it.
   *
   * Both callers append `composition_recorded_at` and `composition_recorded_by`
   * themselves, in their own single UPDATE, so neither has to open a second
   * transaction and nothing nests a `withUser` inside another one.
   *
   * Returns an EMPTY array when none of the three fields is present, which is the
   * ordinary case on the committee PATCH and must not cost a permission check: an
   * officer renaming a committee is not recording a composition and should not be
   * refused as though they were.
   */
  private compositionAssignments(dto: any, permissions: string[]): Array<[string, any]> {
    const touched = dto?.composition !== undefined
      || dto?.bodyCharacter !== undefined
      || dto?.compositionBasis !== undefined;
    if (!touched) return [];
    if (!CommitteeService.mayRecordComposition(permissions)) {
      throw new ForbiddenException(
        'Recording whether a committee is comprised of councillors only decides the retention class of every report '
        + 'to it, so it needs governance.edit or the records manager’s admin.config. It grants nobody access to any '
        + 'papers, which is why it does not need governance.confidential.');
    }
    if (dto.composition !== undefined && !COMPOSITIONS.has(String(dto.composition))) {
      throw new BadRequestException(
        'A body is comprised of councillors only, or it has people on it who are not councillors, or nobody has '
        + 'recorded which. Those are the only three answers, because the first is what FA450-07.01 asks and the third '
        + 'is what stops a guess being written down as a fact.');
    }
    if (dto.bodyCharacter !== undefined && !BODY_CHARACTERS.has(String(dto.bodyCharacter))) {
      throw new BadRequestException(
        'That is not one of the GA28-01 COMMITTEES shapes. A body that is not councillors only is advisory or '
        + 'consultative, inter-agency with or without the council’s secretariat, or internal on significant issues, '
        + 'on staff working conditions, or on operational matters.');
    }
    const out: Array<[string, any]> = [];
    if (dto.composition !== undefined) out.push(['composition', String(dto.composition)]);
    if (dto.bodyCharacter !== undefined) out.push(['body_character', String(dto.bodyCharacter)]);
    if (dto.compositionBasis !== undefined) out.push(['composition_basis', dto.compositionBasis || null]);
    return out;
  }

  async save(council: string, actor: Actor, mayReadConfidential: boolean, dto: any, id?: string,
             permissions: string[] = []) {
    if (dto?.mayorExOfficio !== undefined) {
      this.requireConfidentialGrant(mayReadConfidential, 'Whether the Mayor is an ex officio member');
    }
    const name = String(dto?.name || '').trim();
    const code = String(dto?.code || '').trim().toUpperCase();
    if (dto?.kind !== undefined && !KINDS.has(String(dto.kind))) {
      throw new BadRequestException('A committee is a committee of Council, a section 355 committee, or an advisory committee.');
    }
    /* The composition columns, if this PATCH carries them, validated BEFORE the
       transaction is opened and written in the SAME UPDATE as the name and the
       kind, so a screen that saves both at once cannot half succeed. Refused
       outright on a CREATE: a body's composition is a fact about it recorded
       against a resolution, and the first thing to do with a brand new committee
       is not to assert who sits on it. */
    const compositionSets = this.compositionAssignments(dto, permissions);
    if (compositionSets.length && !id) {
      throw new BadRequestException(
        'Create the committee first, then record whether it is comprised of councillors only. That fact decides the '
        + 'retention class of every report to it, so it is recorded against the resolution or the terms of reference '
        + 'that establish it rather than guessed at on the form that creates the body.');
    }
    return this.tenant.withUser(council, actor.userId, async (c) => {
      if (id) {
        this.compliance.assertId(id, 'committee');
        const sets: string[] = []; const vals: any[] = [id]; let i = 2;
        const put = (col: string, v: any) => { sets.push(`${col}=$${i++}`); vals.push(v); };
        if (dto.code !== undefined) put('code', code);
        if (dto.name !== undefined) put('name', name);
        if (dto.kind !== undefined) put('kind', String(dto.kind));
        if (dto.termsOfReference !== undefined) put('terms_of_reference', dto.termsOfReference || null);
        if (dto.mayorExOfficio !== undefined) put('mayor_ex_officio', !!dto.mayorExOfficio);
        if (dto.isActive !== undefined) put('is_active', !!dto.isActive);
        if (dto.sortOrder !== undefined) put('sort_order', Number(dto.sortOrder || 0));
        for (const [col, v] of compositionSets) put(col, v);
        if (compositionSets.length) {
          sets.push('composition_recorded_at=now()');
          put('composition_recorded_by', actor.userId);
        }
        if (!sets.length) return { id, ok: true };
        const r = await c.query(`UPDATE property.committee SET ${sets.join(', ')} WHERE id=$1 RETURNING id::text`, vals);
        if (!r.rows.length) throw new NotFoundException('That committee could not be found.');
        return { id, ok: true };
      }
      if (!code) throw new BadRequestException('A committee needs a short code.');
      if (!name) throw new BadRequestException('A committee needs a name.');
      const r = await c.query(
        `INSERT INTO property.committee (code, name, kind, terms_of_reference, mayor_ex_officio, sort_order, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id::text`,
        [code, name, String(dto.kind || 'committee'), dto.termsOfReference || null,
         dto.mayorExOfficio === undefined ? true : !!dto.mayorExOfficio,
         Number(dto.sortOrder || 0), actor.userId]);
      return { id: r.rows[0].id, code, ok: true };
    });
  }

  // =========================================================================
  //  Membership
  // =========================================================================
  /**
   * The membership register for one committee.
   *
   * `isEntitledNow` is the answer to the question the councillor's pack route
   * asks, so a staff screen showing "entitled" cannot disagree with what a
   * councillor can actually open. It is reported rather than filtered on, because
   * the history is the point of the register.
   *
   * ==== WHAT THIS COLUMN USED TO SAY, AND WHO IT MISLED =====================
   *
   * It used to test the APPOINTMENT only: is_current, and today inside the date
   * range. That is half of property.gov_may_read_pack. The half it left out is the
   * half that decides whether the holder of the appointment still sits on the
   * council at all, and the comment that stood here claimed the two could not
   * disagree while they already did: with an appointment perfectly current and
   * property.councillor.is_active cleared, the register said entitled and the
   * entitlement function said no. A governance officer counting heads before a
   * closed session got a name on the list who could not open the papers, and
   * apps/web/src/GovernanceWorkspace.tsx groups the register into "entitled today"
   * and "no longer entitled" on this very column, so the wrong count was on the
   * screen as well as in the response. Nothing leaked, because the councillor was
   * refused where it mattered, but a quorum worked out from the wrong list is a
   * meeting held on the wrong basis.
   *
   * ---- WHY IT DOES NOT SIMPLY CALL gov_may_read_pack ----------------------
   *
   * Because that function takes a MEETING and a customer. The entitlement it
   * answers is an entitlement to a particular meeting's papers, and it needs the
   * meeting to find the committee and to check that the agenda is published. This
   * register is not looking at a meeting. It is answering the narrower question
   * "does this appointment entitle this councillor to this committee's closed
   * session today", which is that rule with the meeting half left off.
   *
   * So the answer is composed of the two functions gov_may_read_pack is itself
   * composed of, and of nothing else:
   *
   *   property.gov_appointment_is_current  the appointment half. Migration 0270
   *     took it out of the body of gov_may_read_pack and gave it a name precisely
   *     so that this query could ask for it instead of restating it.
   *   property.gov_serving_councillor_id   the serving half, the one that was
   *     missing. THE definition of serving since migration 0269: active, flagged
   *     on the customer register, and inside both ends of the term.
   *
   * There is no date arithmetic and no is_active test written in this method any
   * more, and none should be added. If the rule changes it changes in one
   * migration, and this screen follows it without being touched.
   */
  async members(council: string, committeeId: string, includeEnded = false) {
    this.compliance.assertId(committeeId, 'committee');
    return this.tenant.query(council,
      `SELECT cm.id::text, cm.committee_id::text AS "committeeId",
              cm.councillor_id::text AS "councillorId", cr.full_name AS "councillorName",
              cr.is_mayor AS "isMayor", cr.is_deputy_mayor AS "isDeputyMayor",
              cm.role, cm.start_date AS "startDate", cm.end_date AS "endDate",
              cm.is_current AS "isCurrent", cm.note,
              (COALESCE(property.gov_appointment_is_current(cm.is_current, cm.start_date, cm.end_date), false)
                 AND property.gov_serving_councillor_id(cr.customer_id) IS NOT NULL) AS "isEntitledNow",
              /* Reported separately so that an officer looking at a row the
                 register calls "no longer entitled" can see WHICH half refused it.
                 An appointment that stands on a councillor who has left the
                 council is a different piece of housekeeping from an appointment
                 that has run out, and the two are fixed in different registers. */
              (property.gov_serving_councillor_id(cr.customer_id) IS NULL) AS "councillorNoLongerServing",
              cm.created_at AS "createdAt", cm.updated_at AS "updatedAt"
         FROM property.committee_member cm
         JOIN property.councillor cr ON cr.id = cm.councillor_id
        WHERE cm.committee_id = $1 ${includeEnded ? '' : 'AND cm.is_current'}
        ORDER BY cm.is_current DESC,
                 CASE cm.role WHEN 'chair' THEN 0 WHEN 'deputy_chair' THEN 1 ELSE 2 END,
                 cr.sort_order, cr.full_name`, [committeeId]);
  }

  async addMember(council: string, actor: Actor, mayReadConfidential: boolean, committeeId: string, dto: any) {
    this.requireConfidentialGrant(mayReadConfidential, 'Appointing a councillor to a committee');
    this.compliance.assertId(committeeId, 'committee');
    const councillorId = this.compliance.assertId(dto?.councillorId, 'councillor');
    const role = String(dto?.role || 'member');
    if (!ROLES.has(role)) throw new BadRequestException('A committee member is the chair, the deputy chair, or a member.');
    const startDate = dto?.startDate ? String(dto.startDate) : null;
    const endDate = dto?.endDate ? String(dto.endDate) : null;
    for (const [d, what] of [[startDate, 'start'], [endDate, 'end']] as const) {
      if (d && !DATE_RE.test(d)) throw new BadRequestException(`The ${what} date has to be YYYY-MM-DD.`);
    }
    if (startDate && endDate && endDate < startDate) {
      throw new BadRequestException('An appointment cannot end before it starts.');
    }
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const k = (await c.query(`SELECT id::text, name FROM property.committee WHERE id=$1`, [committeeId])).rows[0];
      if (!k) throw new NotFoundException('That committee could not be found.');
      const cr = (await c.query(`SELECT id::text, full_name FROM property.councillor WHERE id=$1`, [councillorId])).rows[0];
      if (!cr) throw new NotFoundException('That councillor could not be found.');
      const already = (await c.query(
        `SELECT id::text FROM property.committee_member
          WHERE committee_id=$1 AND councillor_id=$2 AND is_current`, [committeeId, councillorId])).rows[0];
      if (already) {
        throw new BadRequestException(`${cr.full_name} is already a current member of the ${k.name}. Amend that appointment rather than adding a second one.`);
      }
      const r = await c.query(
        `INSERT INTO property.committee_member
           (committee_id, councillor_id, role, start_date, end_date, note, created_by)
         VALUES ($1,$2,$3,COALESCE($4::date, current_date),$5::date,$6,$7) RETURNING id::text`,
        [committeeId, councillorId, role, startDate, endDate, dto?.note || null, actor.userId]);
      return { id: r.rows[0].id, ok: true };
    });
  }

  /**
   * Amend an appointment, which is also how one is ENDED: set endDate to the
   * last day it applies to, and the entitlement lapses the day after, at the
   * next read, because the rule is evaluated against CURRENT_DATE rather than
   * cached anywhere. Setting isCurrent false closes it immediately.
   */
  async updateMember(council: string, actor: Actor, mayReadConfidential: boolean, id: string, dto: any) {
    this.requireConfidentialGrant(mayReadConfidential, 'Changing a committee appointment');
    this.compliance.assertId(id, 'committee membership');
    if (dto?.role !== undefined && !ROLES.has(String(dto.role))) {
      throw new BadRequestException('A committee member is the chair, the deputy chair, or a member.');
    }
    for (const k of ['startDate', 'endDate'] as const) {
      if (dto?.[k] && !DATE_RE.test(String(dto[k]))) throw new BadRequestException(`The ${k === 'startDate' ? 'start' : 'end'} date has to be YYYY-MM-DD.`);
    }
    /* CLEARING THE START DATE. property.committee_member.start_date is NOT NULL,
       because the day an appointment began is how a council answers "who was
       entitled to read this on the night", and an appointment with no beginning
       cannot answer it. A cleared date field in the amendment drawer arrives here
       as '', which was written straight through as null and reached the officer as
       a 500 and a line in a log. It is the same failure the end date below was
       given a sentence for, in the same drawer, on the same form, so it gets the same
       treatment. Ending an appointment is what the officer almost always means by
       emptying a date on this row, and that is the end date or the isCurrent flag,
       never the start. Checked BEFORE the transaction is opened, because it needs
       nothing out of the database. */
    if (dto?.startDate !== undefined && !String(dto.startDate ?? '').trim()) {
      throw new BadRequestException(
        'An appointment has to say when it started, so the start date cannot be cleared: the day it began is how a council answers who was entitled to read a paper on the night. Correct the date, or end the appointment by giving it an end date or by clearing isCurrent.');
    }
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const sets: string[] = []; const vals: any[] = [id]; let i = 2;
      const put = (col: string, v: any) => { sets.push(`${col}=$${i++}`); vals.push(v); };
      const cur = (await c.query(
        `SELECT start_date AS "startDate", end_date AS "endDate" FROM property.committee_member WHERE id=$1`, [id])).rows[0];
      if (!cur) throw new NotFoundException('That committee appointment could not be found.');
      /* An end date before the start date is a CHECK violation on the table, and
         a check violation reaches the officer as a 500 and a line in a log. The
         mistake it usually is, though, is "end this appointment today" typed on a
         row that only started today, so it gets a sentence that says what to do. */
      const nextStart = dto.startDate !== undefined ? (dto.startDate || null) : cur.startDate;
      const nextEnd = dto.endDate !== undefined ? (dto.endDate || null) : cur.endDate;
      if (nextStart && nextEnd && String(nextEnd) < String(nextStart)) {
        throw new BadRequestException(
          `This appointment starts on ${nextStart}, so it cannot end on ${nextEnd}. To close an appointment that has not run yet, clear isCurrent instead of back-dating its end.`);
      }
      if (dto.role !== undefined) put('role', String(dto.role));
      if (dto.startDate !== undefined) put('start_date', dto.startDate || null);
      if (dto.endDate !== undefined) put('end_date', dto.endDate || null);
      if (dto.isCurrent !== undefined) put('is_current', !!dto.isCurrent);
      if (dto.note !== undefined) put('note', dto.note || null);
      if (!sets.length) return { id, ok: true };
      const r = await c.query(
        `UPDATE property.committee_member SET ${sets.join(', ')} WHERE id=$1 RETURNING id::text`, vals);
      if (!r.rows.length) throw new NotFoundException('That committee appointment could not be found.');
      return { id, ok: true };
    });
  }
}
