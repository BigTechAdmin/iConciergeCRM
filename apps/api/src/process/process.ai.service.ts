import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AiService } from '../ai/ai.service';
import { ProcessService } from './process.service';

/* =============================================================================
 * PROCESS MAPPING, WITH HELP.
 *
 * Four things a council can ask the model to do:
 *
 *   1. DRAFT A MAP from a description of how the work is done.
 *   2. IMPORT AN EXISTING PROCEDURE - the Word document already sitting in the
 *      council's quality system - and turn it into the same map.
 *   3. SUGGEST THE RECORDS each step creates, and the disposal class each one
 *      belongs to.
 *   4. DRAFT THE FUTURE STATE from the findings of a service review.
 *
 * ======================= THE FOUR RULES THIS FILE KEEPS ======================
 *
 * 1. IT ONLY EVER PRODUCES A DRAFT.
 *
 *    The whole module rests on the separation between drawing a map and
 *    deciding that the map is now what the council does: `process.edit` and
 *    `process.publish` are different grants, held by different people, for
 *    good reason. A model that could publish would walk straight through that,
 *    and "the AI changed our documented procedure" is not a sentence anybody
 *    wants to say to an auditor. Every method here writes to a draft version
 *    and stops. A person publishes, or nobody does.
 *
 * 2. IT GOES THROUGH THE SAME DOOR AS A PERSON.
 *
 *    Nothing here INSERTs. Every lane, step, transition and record is written
 *    by ProcessService.saveLane / saveStep / saveTransition / saveStepRecord,
 *    so the model is subject to every rule a staff member is: the lane must be
 *    on this version, a step cannot follow itself, a duration cannot be
 *    negative, a step cannot be its own sub-process. A second write path that
 *    skipped those checks would be a second set of bugs, and they would be the
 *    ones nobody was looking for.
 *
 * 3. IT CANNOT INVENT A RECORDS CLASS.
 *
 *    Classification numbers are the one thing in this module with a legal
 *    consequence: a record filed under the wrong class is destroyed on the
 *    wrong date. A language model asked for a GA/FA number will produce
 *    something that LOOKS like one every single time. So the model is never
 *    asked for a number. It is asked what the record IS, the catalogue is
 *    searched on this install for candidates, and the model may then only
 *    CHOOSE from those candidates - anything it answers that is not on the
 *    shortlist is dropped and reported. A council with no authority loaded gets
 *    record names and no classes, which is honest.
 *
 * 4. IT SAYS WHAT IT DID, AND WHAT IT GUESSED.
 *
 *    Every method returns a `notes` list naming what it could not do: a lane it
 *    could not place, a step it dropped, a class it could not resolve. A
 *    generated map that quietly omits the approval step is worse than no
 *    generated map, because the omission is invisible and the map looks
 *    finished.
 *
 * And the boundary this shares with the rest of the product: AiService.complete
 * NEVER throws and returns null on any problem. So every method here has a
 * clear answer for "the council has no model configured" - it says so, rather
 * than failing in a way a staff member has to interpret.
 * ===========================================================================*/

type Row = Record<string, any>;

/** What one generated pass produced, and what it could not. */
export type AiDraftResult = {
  versionId: string;
  lanes: number;
  steps: number;
  transitions: number;
  notes: string[];
  engine: 'ai';
};

/** Words that carry no signal when matching a record name against a disposal
 *  authority, because every class in the authority contains them. */
const STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'by', 'from',
  'record', 'records', 'recording', 'document', 'documents', 'documentation', 'file', 'files',
  'council', 'councils', 'relating', 'related', 'including', 'this', 'that', 'these', 'those',
  'copy', 'copies', 'form', 'forms', 'report', 'reports', 'information', 'details', 'general',
]);

@Injectable()
export class ProcessAiService {
  constructor(
    private readonly tenant: TenantService,
    private readonly ai: AiService,
    private readonly svc: ProcessService,
  ) {}

  /* =========================================================================
   * SHARED
   * ======================================================================= */

  /** The draft this is allowed to write to, or a sentence saying why not. */
  private async draft(council: string, versionId: string): Promise<Row> {
    const [v] = await this.tenant.query(council,
      `SELECT v.id, v.state, v.map_kind, p.name AS process_name, p.description AS process_description
         FROM process.version v JOIN process.process p ON p.id = v.process_id
        WHERE v.id = $1`, [versionId]);
    if (!v) throw new NotFoundException('Version not found');
    if (v.state !== 'draft') {
      /* Deliberately the same refusal a person gets. The AI is not a special
         case with its own rules about what it may edit; it is a faster way to
         fill in a draft that somebody already decided to take. */
      throw new ConflictException(
        'This version is published. Take a new draft to change it, so the map people are reading now does not move under them.');
    }
    return v;
  }

  /** No model, no feature - said plainly, once, in one place. */
  private async assertConfigured(council: string): Promise<void> {
    if (!(await this.ai.isConfigured(council))) {
      throw new BadRequestException(
        'No AI service is set up for this council yet. An administrator can add one under '
        + 'Service Requests → AI Intake Settings, and then this will draft the map for you. '
        + 'Everything on this screen still works without it.');
    }
  }

  private static clean(s: any, max = 200): string {
    return String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  }

  /* =========================================================================
   * 1 AND 2. DRAW THE MAP
   * ======================================================================= */

  /**
   * Draft a map from prose - either a description somebody typed, or the text
   * of the council's existing procedure document.
   *
   * They are ONE method because they are one problem. A staff member describing
   * a process in a paragraph and a twelve-page Word procedure differ in length
   * and in nothing else that matters here: both are prose about how work gets
   * done, and both have to come out as lanes, steps and transitions. Two
   * methods would have been two prompts to keep in step and one of them would
   * have fallen behind.
   *
   * `replace` exists because the honest default is to refuse. Generating over
   * the top of a map somebody has spent an afternoon on, because they clicked
   * the wrong button, is not recoverable - the draft is not versioned, that is
   * what publishing is for. So a draft with anything in it is refused unless
   * the caller says, explicitly, that they meant it.
   */
  async draftFromText(
    council: string, userId: string | null, versionId: string,
    body: { text?: string; replace?: boolean; source?: 'description' | 'procedure' },
  ): Promise<AiDraftResult> {
    const v = await this.draft(council, versionId);
    await this.assertConfigured(council);
    const text = String(body?.text ?? '').trim();
    if (text.length < 40) {
      throw new BadRequestException(
        'Describe the process in a few sentences (or paste the procedure) so there is something to work from. '
        + 'Who does what, in what order, and what has to be approved.');
    }

    const existing = await this.tenant.query(council,
      'SELECT count(*)::int AS n FROM process.step WHERE version_id = $1', [versionId]);
    if (existing[0].n > 0 && body?.replace !== true) {
      throw new ConflictException(
        `This draft already has ${existing[0].n} step${existing[0].n === 1 ? '' : 's'} on it. `
        + 'Generating would replace them, and a draft is not versioned, so nothing here confirms that for you.');
    }

    const proposed = await this.propose(council, v, text, body?.source === 'procedure');
    if (!proposed) {
      throw new BadRequestException(
        'The AI service did not answer. Nothing has been changed. Try again, or draw the map by hand - '
        + 'the builder does not need it.');
    }

    /* Clear only once there is something to put back. A map wiped by a request
       that then failed upstream is the worst outcome available here. */
    if (existing[0].n > 0) {
      await this.tenant.withUser(council, userId, async (c) => {
        await c.query('DELETE FROM process.step WHERE version_id = $1', [versionId]);
        await c.query('DELETE FROM process.lane WHERE version_id = $1', [versionId]);
      });
    }

    return this.build(council, userId, versionId, proposed);
  }

  /** Ask the model for the map. Returns null on any problem. */
  private async propose(council: string, v: Row, text: string, fromProcedure: boolean): Promise<Row | null> {
    const positions = await this.tenant.query(council,
      `SELECT title FROM property.position WHERE is_active ORDER BY title LIMIT 120`);
    const sys = [
      'You map business processes for an Australian local council.',
      'Return compact JSON only, in this shape:',
      '{"lanes":[{"name":"Customer Service","kind":"role"}],',
      ' "steps":[{"ref":"1","name":"Receive the application","lane":"Customer Service","kind":"task",',
      '           "description":"","workMinutes":10,"elapsedMinutes":10,"isValueAdd":true,"isRework":false,',
      '           "isMandatory":false,"mandatoryBasis":"","approverLane":"","instructions":""}],',
      ' "transitions":[{"from":"1","to":"2","condition":""}]}',
      '',
      'Rules:',
      '- kind is one of: start, task, decision, approval, wait, system, subprocess, end.',
      '- Every map begins with exactly one start step and ends with at least one end step.',
      '- A decision step has MORE THAN ONE outgoing transition and every one of them carries a condition.',
      '- lane names the role or team that does the step. Prefer a name from the list of council positions',
      '  below when one fits; invent one only when none does.',
      '- workMinutes is hands-on effort. elapsedMinutes is how long it takes to come back, including waiting.',
      '  Leave both out rather than guessing wildly; a wait step normally has little work and much elapsed time.',
      '- isMandatory means required by legislation or a council policy. If you set it, say which in',
      '  mandatoryBasis. If you are not sure, leave it false and say nothing.',
      '- isValueAdd is false for checking, chasing, re-keying and waiting: work the resident would not',
      '  pay for if they could see it.',
      '- Use Australian English spelling.',
      '- Do not invent record numbers, classification numbers, dollar limits or legislation you were not given.',
      positions.length ? `\nCouncil positions:\n${positions.map((p: Row) => p.title).join('\n')}` : '',
    ].join('\n');

    const usr = [
      `Process: ${ProcessAiService.clean(v.process_name, 200)}`,
      v.process_description ? `What it is for: ${ProcessAiService.clean(v.process_description, 600)}` : '',
      '',
      fromProcedure
        ? 'The council\'s existing written procedure follows. Map what it actually says, step by step, '
          + 'including the approvals. Where it is vague, make a step and say so in the description rather '
          + 'than inventing detail.'
        : 'A description of how this work is done follows.',
      '',
      text.slice(0, 24000),
    ].join('\n');

    return this.ai.completeJson<Row>(council, sys, usr, { maxTokens: 4096 });
  }

  /**
   * Turn what the model said into a map, through the ordinary builder.
   *
   * Everything here is defensive in one direction: a step the model got wrong
   * is DROPPED and named in `notes`, never written as something else. The
   * temptation with generated content is to repair it - to invent a lane for a
   * step that names one that does not exist, or to point a dangling transition
   * at the nearest step. That produces a map that looks complete and says
   * something nobody decided.
   */
  private async build(council: string, userId: string | null, versionId: string, p: Row): Promise<AiDraftResult> {
    const notes: string[] = [];
    /* The enums, taken from migration 0256 rather than from memory. The first
       draft of this file guessed 'handoff' and 'team', neither of which is in
       the CHECK constraints, and a model that returned one turned a button
       press into a 500. A list in code that mirrors a list in the database has
       to be checked against it. */
    const KINDS = ['start', 'task', 'decision', 'approval', 'wait', 'system', 'subprocess', 'end'];

    /* ---- lanes ---- */
    const laneIds = new Map<string, string>();
    for (const l of (Array.isArray(p.lanes) ? p.lanes : []).slice(0, 20)) {
      const name = ProcessAiService.clean(l?.name, 120);
      if (!name || laneIds.has(name.toLowerCase())) continue;
      const kind = ['role', 'position', 'org_unit', 'system', 'external', 'customer'].includes(String(l?.kind)) ? l.kind : 'role';
      /* Match the lane to a real council position where the title is the same,
         so the delegation screen has something to check against. A near miss is
         left unlinked rather than guessed at: "Manager" matching "Manager
         Development Services" would put a name against an approval nobody gave. */
      const [pos] = await this.tenant.query(council,
        'SELECT id FROM property.position WHERE lower(title) = lower($1) AND is_active LIMIT 1', [name]);
      const saved = await this.svc.saveLane(council, userId, versionId, {
        name, kind, positionId: pos?.id ?? null,
      });
      const row = saved.find((r: Row) => String(r.name).toLowerCase() === name.toLowerCase());
      if (row) laneIds.set(name.toLowerCase(), row.id);
    }

    /* ---- steps ---- */
    const stepIds = new Map<string, string>();
    let dropped = 0;
    for (const s of (Array.isArray(p.steps) ? p.steps : []).slice(0, 120)) {
      const name = ProcessAiService.clean(s?.name, 200);
      if (!name) { dropped++; continue; }
      const laneName = ProcessAiService.clean(s?.lane, 120).toLowerCase();
      const laneId = laneName ? laneIds.get(laneName) ?? null : null;
      if (laneName && !laneId) {
        notes.push(`Step "${name}" named a lane ("${s.lane}") that is not on the map, so it is not in a lane yet.`);
      }
      const kind = KINDS.includes(String(s?.kind)) ? s.kind : 'task';
      let row: Row;
      try {
        row = await this.svc.saveStep(council, userId, versionId, {
          name, laneId, kind,
          ref: ProcessAiService.clean(s?.ref, 20) || null,
          description: ProcessAiService.clean(s?.description, 2000) || null,
          instructions: ProcessAiService.clean(s?.instructions, 2000) || null,
          /* Bounded here as well as in saveStep. saveStep refuses a negative or
             absurd number with a sentence meant for a person who typed it; a
             model that returns one should not produce a 400 on a button press,
             so the value is simply not carried. */
          workMinutes: ProcessAiService.minutes(s?.workMinutes),
          elapsedMinutes: ProcessAiService.minutes(s?.elapsedMinutes),
          isValueAdd: s?.isValueAdd !== false,
          isRework: s?.isRework === true,
          isMandatory: s?.isMandatory === true && !!ProcessAiService.clean(s?.mandatoryBasis, 500),
          mandatoryBasis: ProcessAiService.clean(s?.mandatoryBasis, 500) || null,
        });
      } catch (e: any) {
        dropped++;
        notes.push(`Step "${name}" could not be added: ${e?.message || e}`);
        continue;
      }
      const key = (ProcessAiService.clean(s?.ref, 20) || name).toLowerCase();
      stepIds.set(key, row.id);
      stepIds.set(name.toLowerCase(), row.id);
    }
    if (dropped) notes.push(`${dropped} step${dropped === 1 ? '' : 's'} could not be used and were left out.`);

    /* ---- transitions ---- */
    let made = 0;
    for (const t of (Array.isArray(p.transitions) ? p.transitions : []).slice(0, 300)) {
      const from = stepIds.get(ProcessAiService.clean(t?.from, 200).toLowerCase());
      const to = stepIds.get(ProcessAiService.clean(t?.to, 200).toLowerCase());
      if (!from || !to || from === to) {
        notes.push(`An arrow from "${t?.from}" to "${t?.to}" could not be drawn, because one end is not a step on this map.`);
        continue;
      }
      try {
        await this.svc.saveTransition(council, userId, versionId, {
          fromStepId: from, toStepId: to,
          conditionLabel: ProcessAiService.clean(t?.condition, 200) || null,
        });
        made++;
      } catch (e: any) {
        notes.push(`An arrow from "${t?.from}" to "${t?.to}" was refused: ${e?.message || e}`);
      }
    }

    /* The validator is the honest last word, and it is the SAME validator the
       publish gate uses. A generated map that would not publish should say so
       here, on the screen where somebody can still fix it, rather than at the
       moment they try to make it the council's procedure. */
    const findings = await this.svc.validate(council, versionId);
    for (const f of findings.filter((x) => x.severity === 'error')) {
      notes.push(`Needs fixing before this can be published: ${f.message}`);
    }

    return {
      versionId,
      lanes: laneIds.size,
      steps: stepIds.size ? new Set(stepIds.values()).size : 0,
      transitions: made,
      notes,
      engine: 'ai',
    };
  }

  private static minutes(v: any): number | null {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 60 * 24 * 365) return null;
    return Math.round(n);
  }

  /* =========================================================================
   * 3. THE RECORDS, AND THE CLASS EACH ONE BELONGS TO
   * ======================================================================= */

  /**
   * Suggest what each step creates, and which disposal class it belongs to.
   *
   * RETURNED, NOT APPLIED. Everything else in this file writes; this one hands
   * back a list. The reason is whose job it is: a step's records class is
   * records work, decided by a records officer, and it is the field on this map
   * with a legal consequence attached. Somebody accepts these one at a time.
   *
   * The class NEVER comes from the model. See rule 3 at the top of this file.
   */
  async suggestRecords(council: string, versionId: string): Promise<Row> {
    const v = await this.draft(council, versionId);
    await this.assertConfigured(council);
    const steps = await this.tenant.query(council,
      `SELECT s.id, s.ref, s.seq, s.name, s.description, s.kind,
              (SELECT count(*)::int FROM process.step_record r WHERE r.step_id = s.id) AS has_records
         FROM process.step s WHERE s.version_id = $1 ORDER BY s.seq`, [versionId]);
    if (!steps.length) throw new BadRequestException('Draw the map first - there are no steps to suggest records for.');

    const sys = [
      'You identify the RECORDS an Australian local council creates as it does its work.',
      'Return compact JSON only: {"records":[{"step":"<step ref>","name":"Development application form",',
      ' "action":"created","what":"development application lodgement assessment","isEvidence":true}]}',
      '',
      'Rules:',
      '- action is one of: created, received, updated, used, destroyed.',
      '- name is what a council officer would call the record, not a category.',
      '- "what" is three to eight plain words describing the SUBJECT of the record, used to search the',
      '  council\'s disposal authority. No numbers.',
      '- isEvidence is true when the record proves a decision was made or an obligation was met.',
      '- DO NOT return classification numbers, GA or FA numbers, or retention periods. You do not have the',
      '  council\'s authority in front of you and a wrong number causes a record to be destroyed on the',
      '  wrong date.',
      '- A step that genuinely creates nothing gets no entry. Most steps create something.',
      '- Use Australian English spelling.',
    ].join('\n');
    const usr = [
      `Process: ${ProcessAiService.clean(v.process_name, 200)}`,
      '',
      'Steps:',
      ...steps.map((s: Row) => `${s.ref || s.seq}. [${s.kind}] ${s.name}${s.description ? ` - ${ProcessAiService.clean(s.description, 300)}` : ''}`),
    ].join('\n');

    const out = await this.ai.completeJson<Row>(council, sys, usr, { maxTokens: 3072 });
    if (!out || !Array.isArray(out.records)) {
      throw new BadRequestException('The AI service did not answer. Nothing has been changed.');
    }

    const byRef = new Map<string, Row>();
    for (const s of steps) { byRef.set(String(s.ref || s.seq).toLowerCase(), s); byRef.set(String(s.name).toLowerCase(), s); }

    const notes: string[] = [];
    const suggestions: Row[] = [];
    const authorityLoaded = (await this.tenant.query(council,
      'SELECT count(*)::int AS n FROM disposal.classification WHERE is_active'))[0].n > 0;
    if (!authorityLoaded) {
      notes.push('No disposal authority is loaded on this system, so these come back with record names and '
        + 'no classes. Load an authority under Records → Disposal Authorities and run this again.');
    }

    for (const r of out.records.slice(0, 200)) {
      const step = byRef.get(ProcessAiService.clean(r?.step, 200).toLowerCase());
      const name = ProcessAiService.clean(r?.name, 200);
      if (!step || !name) continue;
      const candidates = authorityLoaded
        ? await this.classCandidates(council, `${name} ${ProcessAiService.clean(r?.what, 200)}`)
        : [];
      suggestions.push({
        stepId: step.id, stepRef: step.ref || String(step.seq), stepName: step.name,
        recordName: name,
        action: ['created', 'received', 'updated', 'used', 'destroyed'].includes(String(r?.action)) ? r.action : 'created',
        isEvidence: r?.isEvidence === true,
        stepAlreadyHasRecords: step.has_records > 0,
        /* Up to three, in order, each with the retention it carries, so the
           officer accepting one can see what they are signing up to rather than
           accepting a number. */
        classCandidates: candidates,
      });
    }

    /* Let the model CHOOSE among the shortlist, which is the one part of
       classification it can usefully help with: it cannot invent a number,
       because only numbers already on the shortlist are accepted. */
    if (authorityLoaded && suggestions.some((s) => s.classCandidates.length > 1)) {
      await this.chooseClasses(council, suggestions, notes);
    }

    return {
      versionId, suggestions, notes,
      unclassified: suggestions.filter((s) => !s.classCandidates.length).length,
      engine: 'ai',
    };
  }

  /**
   * The shortlist: classes on THIS install whose text overlaps the record.
   *
   * IDF-weighted, so a word that appears in half the authority ("records",
   * "council") counts for almost nothing and a word that appears in three
   * classes ("subdivision") counts for a lot. The same idea as the on-device
   * service request matcher, and for the same reason: it has to work with no AI
   * at all, and it has to not match everything.
   */
  private async classCandidates(council: string, text: string): Promise<Row[]> {
    const words = [...new Set(String(text).toLowerCase().split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !STOP.has(w)))].slice(0, 12);
    if (!words.length) return [];
    /* One query. Scoring in SQL rather than pulling 1472 classes into Node on
       every record of every step. */
    return this.tenant.query(council, `
      WITH q AS (SELECT unnest($1::text[]) AS w),
           total AS (SELECT count(*)::numeric AS n FROM disposal.classification WHERE is_active),
           hit AS (
             SELECT c.id, c.number, c.name, q.w,
                    (SELECT count(*)::numeric FROM disposal.classification c2
                      WHERE c2.is_active AND c2.name ILIKE '%' || q.w || '%') AS df
               FROM disposal.classification c
               CROSS JOIN q
              WHERE c.is_active AND c.class_id IS NOT NULL
                AND (c.name ILIKE '%' || q.w || '%' OR coalesce(c.record_pattern,'') ILIKE '%' || q.w || '%')
           )
      SELECT h.number, h.name,
             cl.retention_years AS "retentionYears", cl.disposal_action AS "disposalAction",
             round(sum(ln(GREATEST((SELECT n FROM total), 2) / GREATEST(h.df, 1)))::numeric, 3) AS score
        FROM hit h
        JOIN disposal.classification c ON c.id = h.id
        LEFT JOIN disposal.class cl ON cl.id = c.class_id
       GROUP BY h.number, h.name, cl.retention_years, cl.disposal_action
       HAVING count(*) >= 2 OR sum(ln(GREATEST((SELECT n FROM total), 2) / GREATEST(h.df, 1))) > 4
       ORDER BY score DESC, h.number
       LIMIT 3`, [words]);
  }

  /** One extra call: given each shortlist, which one. Silent on any problem -
   *  the shortlist is already ordered, so the first candidate stands. */
  private async chooseClasses(council: string, suggestions: Row[], notes: string[]): Promise<void> {
    const asks = suggestions
      .map((s, i) => ({ i, s }))
      .filter(({ s }) => s.classCandidates.length > 1)
      .slice(0, 40);
    if (!asks.length) return;
    const sys = 'You choose the correct records classification for a council record from a SHORTLIST. '
      + 'Reply with compact JSON only: {"picks":[{"i":0,"number":"028.01.00.05"}]}. '
      + 'The number MUST be one of the numbers offered for that item. If none of them fit, leave the item out.';
    const usr = asks.map(({ i, s }) =>
      `${i}. Record: ${s.recordName} (created at step "${s.stepName}")\n`
      + s.classCandidates.map((c: Row) => `   ${c.number}  ${c.name}`).join('\n')).join('\n\n');
    const out = await this.ai.completeJson<Row>(council, sys, usr, { maxTokens: 1024 });
    if (!out || !Array.isArray(out.picks)) return;
    let ignored = 0;
    for (const p of out.picks) {
      const s = suggestions[Number(p?.i)];
      if (!s) continue;
      const hit = s.classCandidates.find((c: Row) => String(c.number) === String(p?.number));
      /* THE GUARD THAT MAKES THIS SAFE. A number that is not on the shortlist
         this item was offered is not a classification, it is a plausible
         string. It is discarded and counted. */
      if (!hit) { ignored++; continue; }
      s.classCandidates = [hit, ...s.classCandidates.filter((c: Row) => c !== hit)];
      s.chosenByAi = true;
    }
    if (ignored) {
      notes.push(`${ignored} suggested classification${ignored === 1 ? ' was' : 's were'} not in the council's `
        + 'authority and were ignored. The shortlist for those records is unchanged.');
    }
  }

  /* =========================================================================
   * 4. THE FUTURE STATE
   * ======================================================================= */

  /**
   * Draft a future state from what a review found.
   *
   * This is the one that earns the module its keep. A service review produces
   * findings in a text box, and what happens next in most councils is nothing,
   * because turning "three handoffs and a two-week wait for an approval nobody
   * reads" into a redrawn map is an afternoon's work that never gets an
   * afternoon. This does the first draft of it.
   *
   * It works from the review's BASELINE version, not from whatever is published
   * now, because a review is about the process as it was when somebody looked
   * at it. And it produces a version whose map_kind is 'future', so the
   * comparison panel can put the two side by side and show what the change is
   * actually worth.
   */
  async futureState(council: string, userId: string | null, processId: string, reviewId: string): Promise<AiDraftResult> {
    await this.assertConfigured(council);
    const [r] = await this.tenant.query(council,
      `SELECT r.*, p.name AS process_name FROM process.review r
         JOIN process.process p ON p.id = r.process_id
        WHERE r.id = $1 AND r.process_id = $2`, [reviewId, processId]);
    if (!r) throw new NotFoundException('That review is not on this process.');
    if (!String(r.findings || '').trim()) {
      throw new BadRequestException(
        'This review has no findings recorded yet. Write down what the review found first - '
        + 'the future state is drawn FROM the findings, and a future state with nothing behind it is a guess.');
    }

    const baselineId = r.baseline_version_id
      || (await this.tenant.query(council,
          `SELECT id FROM process.version WHERE process_id = $1 AND state = 'published'`, [processId]))[0]?.id;
    if (!baselineId) {
      throw new BadRequestException('There is no published map to improve on. Publish the current state first.');
    }
    const baseline = await this.svc.getVersion(council, baselineId);

    /* A fresh draft, copied from the baseline. Copied rather than generated
       from nothing on purpose: a future state is an EDIT of how the work is
       done, and the parts a review did not criticise should come through
       unchanged rather than be rewritten by a model that never saw them. */
    const draft = await this.svc.newDraft(council, userId, processId, baselineId);
    await this.svc.updateVersion(council, userId, draft.id, {
      mapKind: 'future',
      changeNote: `Future state drafted from review ${r.code}. Every change below is a proposal, not a decision.`,
    });

    const sys = [
      'You redesign business processes for an Australian local council.',
      'You are given the CURRENT map and what a service review found wrong with it.',
      'Return the FUTURE state as compact JSON in exactly the shape you were given the current map in:',
      '{"lanes":[{"name":"","kind":"role"}],"steps":[{"ref":"","name":"","lane":"","kind":"task",',
      ' "description":"","workMinutes":0,"elapsedMinutes":0,"isValueAdd":true,"isRework":false}],',
      ' "transitions":[{"from":"","to":"","condition":""}],',
      ' "changes":["Removed the second approval: the review found it is never refused."]}',
      '',
      'Rules:',
      '- Change what the findings call for and NOTHING else. A step the review did not mention comes',
      '  through with the same name, lane, kind and durations it has now.',
      '- Never remove a step whose isMandatory is true. If a finding asks you to, keep the step and say',
      '  so in changes.',
      '- Every entry in "changes" names what changed and which finding it answers. This is what a council',
      '  will read in a committee paper, so it must be true and specific.',
      '- Reducing elapsed time by removing waiting and handoffs is usually worth more than shaving work',
      '  time off a task. Do not simply lower the numbers: a smaller number with the same steps is not a',
      '  redesign, it is a wish.',
      '- Use Australian English spelling.',
    ].join('\n');

    const usr = [
      `Process: ${ProcessAiService.clean(r.process_name, 200)}`,
      '',
      'CURRENT MAP',
      'Lanes: ' + (baseline.lanes || []).map((l: Row) => l.name).join(', '),
      'Steps:',
      ...(baseline.steps || []).map((s: Row) =>
        `${s.ref || s.seq}. [${s.kind}] ${s.name} | lane: ${(baseline.lanes || []).find((l: Row) => l.id === s.lane_id)?.name || '(none)'}`
        + ` | work ${s.work_minutes ?? '?'}m | elapsed ${s.elapsed_minutes ?? '?'}m`
        + `${s.is_mandatory ? ` | MANDATORY (${s.mandatory_basis || 'basis not recorded'})` : ''}`
        + `${s.is_rework ? ' | rework' : ''}${s.is_value_add === false ? ' | not value-add' : ''}`),
      'Arrows:',
      ...(baseline.transitions || []).map((t: Row) => {
        const f = (baseline.steps || []).find((s: Row) => s.id === t.from_step_id);
        const to = (baseline.steps || []).find((s: Row) => s.id === t.to_step_id);
        return `${f?.ref || '?'} -> ${to?.ref || '?'}${t.condition_label ? ` (${t.condition_label})` : ''}`;
      }),
      '',
      `WHAT THE REVIEW "${ProcessAiService.clean(r.title, 200)}" FOUND`,
      ProcessAiService.clean(r.findings, 6000),
      r.scope ? `\nScope of the review: ${ProcessAiService.clean(r.scope, 1000)}` : '',
      r.decisions ? `\nDecisions already taken: ${ProcessAiService.clean(r.decisions, 2000)}` : '',
    ].join('\n');

    const proposed = await this.ai.completeJson<Row>(council, sys, usr, { maxTokens: 4096 });
    if (!proposed) {
      /* The empty draft stays. It is a real draft of the current state, copied
         from the baseline, and throwing it away because the model did not
         answer would take the copy with it. */
      throw new BadRequestException(
        'The AI service did not answer. A draft of the current state has been created for you to edit by hand; '
        + 'nothing was changed on the published map.');
    }

    await this.tenant.withUser(council, userId, async (c) => {
      await c.query('DELETE FROM process.step WHERE version_id = $1', [draft.id]);
      await c.query('DELETE FROM process.lane WHERE version_id = $1', [draft.id]);
    });
    const built = await this.build(council, userId, draft.id, proposed);

    /* The change list is the deliverable, so it is recorded ON the version
       rather than returned and lost. Whoever opens this draft in three weeks
       needs to know what it claims to change and why. */
    const changes = (Array.isArray(proposed.changes) ? proposed.changes : [])
      .map((x: any) => ProcessAiService.clean(x, 400)).filter(Boolean).slice(0, 40);
    if (changes.length) {
      await this.svc.updateVersion(council, userId, draft.id, {
        changeNote: `Future state drafted from review ${r.code}. Proposals, not decisions:\n`
          + changes.map((c) => `• ${c}`).join('\n'),
      });
      built.notes.unshift(...changes.map((c) => `Proposed: ${c}`));
    }
    /* Attach the draft to the review, so the review and the map it produced are
       one thread rather than two records that happen to be about the same work. */
    await this.tenant.withUser(council, userId, (c) =>
      c.query('UPDATE process.review SET target_version_id = $2 WHERE id = $1', [reviewId, draft.id]));

    return built;
  }
}
