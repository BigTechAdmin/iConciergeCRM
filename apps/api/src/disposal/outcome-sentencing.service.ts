import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ResentenceService } from './resentence.service';
import { FileRegistryService } from '../records/file-registry.service';
import { fileDocumentsCte } from '../records/file-documents.sql';
import { CLASS_COLUMNS, RESENTENCE_EXCLUDED_STATES, classRef, resentenceSetSql } from './disposal.sql';
import { withClassPhrase } from './disposal.vocabulary';
import { OUTCOME_ENTITIES, OutcomeEntity, factSql, outcomeEntity, recordRefSql } from './outcome-facts';
import { OutcomeFactService } from './outcome-fact.service';
import {
  RULE_ACTIONS, RULE_OPERATORS, RuleInput, RuleWrite, unreachableFrom, validateRule,
} from './outcome-rule.vocabulary';
/* WHAT THE OUTCOME FILED THIS RECORD AS, read by every screen that prints the
 * record-level answer rather than only by the two that call this service. See
 * `recorded` below, and disposal/record-headline.ts. */
import { recordedOutcome } from './record-headline';

/* =============================================================================
 * THE CLASS FOLLOWS THE OUTCOME.
 *
 * ============================== THE PROBLEM =================================
 *
 * FA450 classes development applications by WHAT HAPPENED TO THEM:
 *
 *   FA450-09.02  Significant applications            required as State archives
 *   FA450-09.03  Applications - other                destroy 10y
 *   FA450-09.04  Approved applications - subdivisions destroy 20y
 *   FA450-09.06  Refused, withdrawn, cancelled       destroy  7y
 *   FA450-09.07  Lapsed development consents         destroy  5y
 *
 * None of that is knowable when an application is lodged, and the type mapping
 * gives every application of a type the same class. So a subdivision was kept
 * for ten years instead of twenty, and — the one that matters — a SIGNIFICANT
 * application, which must be kept for ever as a State archive, would have been
 * destroyed at ten years by a system that believed it was doing the right thing,
 * silently, with a clean certificate behind it.
 *
 * The type mapping is therefore the sentence at LODGEMENT, and this re-sentences
 * the file when the outcome is known.
 *
 * ======================= THE THREE SAFETY RULES, IN CODE ====================
 *
 * 1. A RULE CANNOT MAKE SOMETHING DESTROYABLE TODAY. `applySafetyRuleOne` below.
 *    The class IS applied — the class is the class, and FA450 says a refused
 *    application is 09.06 — but where the resulting due date is in the past or
 *    inside the review window, the DATE THE PERIOD RUNS FROM IS NOT RECORDED and
 *    `awaiting_outcome_review` is set with the arithmetic written out. That FLAG
 *    is what holds it — it is read by the ONE candidate query the due list and
 *    the disposal run share (base_category 'outcome_review'), so the record is
 *    never due and never proposable however the dates move afterwards. The
 *    withheld date alone was not enough and used to be all there was; see
 *    `applySafetyRuleOne`. It is visible in the review queue with the date being
 *    withheld and the due date it would have produced. Determining a 2009
 *    application in 2026 must never mean that pressing "Determine" hands its
 *    file to the next disposal run.
 *
 *    AND A RELEASE IS FINAL FOR THAT CLASS (0236). Once a person has released
 *    the file, `outcome_review_released_at` is set and the rule never holds it
 *    again. Without that, re-running the same outcome re-decided the hold from
 *    the due date alone and put the file straight back into the queue — safe,
 *    and fatal to the queue, because every release became provisional and the
 *    same files kept returning until nobody read it. The marker is cleared only
 *    where the record moves to a DIFFERENT class, which is a different period
 *    and therefore a question that has to be asked again.
 *
 * 2. A JUDGEMENT IS NEVER GUESSED. A rule may ASK (`action='review'`) instead of
 *    deciding, and the shipped significance rule asks. See outcome-facts.ts for
 *    the facts deliberately NOT published so that a significance rule cannot be
 *    built out of a cost threshold.
 *
 * 3. A HAND-MADE SENTENCE IS NEVER OVERWRITTEN. The move runs through the shared
 *    `resentenceSetSql`, which writes `sentence_source='resentenced'`, so
 *    `trg_sentence_keep_manual` (0225) refuses it for a document a records
 *    officer filed somewhere else on purpose. Inherited, not reimplemented — and
 *    this path deliberately does NOT set `disposal.move_manual`, which is the
 *    licence the authority-replacement path declares for itself. An outcome is a
 *    mapping change, not the law changing.
 *
 * ============ WHY A SHORTENING IS NOT GATED BEHIND A CONFIRMATION ===========
 *
 * Every other path that moves a corpus between classes — replacing a superseded
 * authority, changing a type's mapping, overriding one document — refuses to
 * shorten a retention without an explicit confirmation. This one does not, and
 * the difference is real rather than a convenience:
 *
 *   Those are a COUNCIL CHANGING ITS MIND about where a kind of record files.
 *   Nothing about the records changed, so waiting for a person costs nothing.
 *
 *   This is THE AUTHORITY'S OWN RULE about a record that has changed. FA450 says
 *   a refused application is 09.06. Holding it at the lodgement class until
 *   somebody clicks would leave the file classed as something FA450 says it is
 *   not, for as long as the queue is unattended — and the queue is unattended
 *   for exactly as long as it takes a council to trust it.
 *
 * The protection is not weaker, it is in a different place: safety rule 1 stops
 * the shortening from having a CONSEQUENCE. The direction is computed anyway —
 * by ResentenceService, the one comparison in this product, never a second copy
 * — reported on the response, and written onto the sentence's reason so "this
 * went from ten years to seven because it was refused on 4 September 2026" is on
 * the record rather than in somebody's memory.
 *
 * ===================== WHAT "FIRST MATCH WINS" MEANS HERE ===================
 *
 * Rules are evaluated in `seq` order and the FIRST rule that assigns a class
 * wins and stops the scan. A `review` rule assigns nothing, so it does not stop
 * it: it records its question and evaluation continues, and the record still
 * gets the best class the rules can give WITHOUT a judgement. That matters — a
 * significance rule that blocked would leave every refused application sitting
 * at the lodgement class until a person answered a question about State
 * archives, which is the opposite of safe. When the answer does come, "yes"
 * moves the record to the asking rule's class (for significance, a permanent
 * retention, which can only ever lengthen what the record has) and "no" is
 * recorded so it is never asked again.
 *
 * ======================== NOTHING HERE IS RESIDENT-FACING ===================
 *
 * An application's reference, its status and its documents' titles carry an
 * applicant's name and a property address by design. No portal route reads any
 * of this and none should: "your development application will be destroyed in
 * 2033" is not something the resident portal has any reason to say, and a record
 * title is a new way around the de-identification the portal does everywhere
 * else.
 * ===========================================================================*/

/**
 * HOW CLOSE TO DUE IS TOO CLOSE — safety rule 1's window, in days.
 *
 * A due date in the PAST is the obvious case and not the only one. A file that
 * becomes destroyable in a fortnight is a file that will be swept into the next
 * disposal run before anybody has looked at it, which is the same failure with a
 * short delay in front of it. Ninety days is the same quarter the due list's own
 * "coming up" horizon uses (DISPOSAL_HORIZON_DAYS), so a record held back here
 * is precisely a record that would otherwise have appeared on that screen ready
 * to go.
 */
const OUTCOME_REVIEW_WINDOW_DAYS = 90;

type Op = 'eq' | 'ne' | 'in' | 'not_in' | 'is_true' | 'is_false' | 'is_null' | 'not_null' | 'gte' | 'lte';

export interface RuleRow {
  id: string; seq: number; label: string;
  factCode: string | null; operator: Op | null; value: string | null;
  action: 'sentence' | 'review';
  classId: string | null; classNo: string | null; authority: string | null;
  question: string | null; reason: string | null;
}

export interface TraceEntry {
  ruleId: string; seq: number; label: string; action: string;
  test: string; matched: boolean; why: string;
  /** True for the one rule that actually decided the class. */
  decided: boolean;
  classRef: string | null;
  /** Set where the rule cannot be evaluated at all — a fact this register does
   *  not answer, or a comparison that cannot mean anything. A rule like that is
   *  reported, never quietly treated as "did not match". */
  problem: string | null;
}

@Injectable()
export class OutcomeSentencingService {
  private readonly log = new Logger('OutcomeSentencing');

  constructor(
    private readonly tenant: TenantService,
    /** THE ONE COMPARISON. `comparePairOn` runs on the caller's transaction so
     *  it can see the uncommitted move, and it is the same arithmetic the
     *  resentence screen and the class editor use. A second opinion about what
     *  "shorter" means is how one of the three ends up wrong. */
    private readonly resentencing: ResentenceService,
    /** The containment registry has to be in the database before the walk can
     *  find a record's parts, or the outcome would move the documents attached
     *  to the application row and quietly leave every referral response,
     *  submission and served notice behind on the lodgement class. */
    private readonly fileRegistry: FileRegistryService,
    private readonly factService: OutcomeFactService,
  ) {}

  // =========================================================================
  //  Reading — the vocabulary and the rules
  // =========================================================================
  /** Every register that can be sentenced by outcome, for the rules screen. */
  entities() {
    return OUTCOME_ENTITIES.map((e) => ({
      entityCode: e.entityCode, label: e.label, recordLabel: e.recordLabel,
      recordLabelPlural: e.recordLabelPlural,
      /* WHAT AN EMPTY RULE LIST MEANS FOR THIS REGISTER. Sent with the list so
       * the rules screen can say it in the register's own terms rather than
       * printing one generic "no rules yet" — which for permits would report a
       * correctly-configured council as a misconfigured one. See
       * outcome-facts.ts. */
      noRulesNote: e.noRulesNote,
      screen: e.screen, facts: e.facts.length,
    }));
  }

  /** The facts this register can answer, as published. */
  async facts(council: string, entityCode: string) {
    const e = this.entity(entityCode);
    await this.factService.ensure(council);
    return this.tenant.query<any>(council,
      `SELECT entity_code AS "entityCode", fact_code AS "factCode", label, description,
              value_kind AS "valueKind", allowed_values AS "allowedValues", is_active AS "isActive"
         FROM disposal.outcome_fact
        WHERE entity_code = $1
        ORDER BY is_active DESC, fact_code`, [e.entityCode]);
  }

  /**
   * The rules, in the order they are evaluated, each with what it would do said
   * in English and each with its problems named.
   *
   * Order is MEANING here — a council that puts "approved" above "approved
   * subdivision" gets the wrong class and no error — so the sequence number is
   * on every row rather than implied by the sort.
   */
  async rules(council: string, entityCode: string) {
    const e = this.entity(entityCode);
    await this.factService.ensure(council);
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.seq, r.label, r.fact_code AS "factCode", r.operator, r.value,
              r.action, r.question, r.reason, r.is_active AS "isActive",
              r.is_shipped AS "isShipped", r.confirmed_at AS "confirmedAt",
              cu.display_name AS "confirmedBy",
              f.label AS "factLabel", f.value_kind AS "factKind",
              (f.fact_code IS NOT NULL AND f.is_active) AS "factAnswerable",
              ${CLASS_COLUMNS}
         FROM disposal.outcome_rule r
         LEFT JOIN disposal.outcome_fact f ON f.entity_code = r.entity_code AND f.fact_code = r.fact_code
         LEFT JOIN disposal.class     c ON c.id = r.class_id
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
         LEFT JOIN platform.app_user cu ON cu.id = r.confirmed_by
        WHERE r.entity_code = $1
        ORDER BY r.seq`, [e.entityCode]);
    /* WHICH RULES CAN NEVER FIRE. Computed over the SET rather than per row,
     * because unreachability is a property of what is above a rule, not of the
     * rule itself: a well-formed, active, class-carrying rule below the
     * catch-all is completely dead and nothing else on the screen would say so.
     * See unreachableFrom in outcome-rule.vocabulary.ts. */
    const dead = unreachableFrom(rows);
    return rows.map((r) => ({
      ...withClassPhrase(r),
      classRef: r.classId ? classRef(r.authority, r.classNo) : null,
      test: describeTest(r),
      problem: ruleProblem(r),
      unreachable: dead.get(String(r.id)) ?? null,
      /** A rule with no condition matches everything. Named on the row so the
       *  screen can say which one it is rather than leaving a reader to work it
       *  out from an empty test column. */
      isCatchAll: !r.factCode,
      /** A shipped rule is switched OFF, never deleted — so what BTC shipped
       *  stays legible beside what this council decided instead. */
      canDelete: !r.isShipped,
      /* A SHIPPED RULE NOBODY HAS LOOKED AT SAYS SO. It still runs — a council
       * that has not reached this screen is far better off with FA450's own
       * classes than with every application filed as "other" — but a rule that
       * decides how long a development file is kept must never be mistaken for a
       * decision this council made. */
      provenance: r.isShipped
        ? (r.confirmedAt
            ? `Shipped with LGERP from FA450 and confirmed for this council${r.confirmedBy ? ` by ${r.confirmedBy}` : ''}`
            : 'Shipped with LGERP from FA450 as a starting point — your records manager has not confirmed it yet')
        : 'Created by this council',
      needsConfirmation: !!r.isShipped && !r.confirmedAt,
    }));
  }

  // =========================================================================
  //  Explaining ONE record
  // =========================================================================
  /**
   * WHY IS THIS FILE KEPT FOR TWENTY YEARS?
   *
   * The question a records officer must be able to ask and get an answer to, and
   * the reason evaluation is ordered and explainable rather than a clever query.
   * Returns the facts as the register answers them TODAY, every rule in order
   * with whether it matched and why, the one that decided, and what is currently
   * recorded against the record — which may differ, because the recorded
   * decision is the one that was made at the time and the facts may have moved.
   */
  async explain(council: string, entityCode: string, recordId: string) {
    const e = this.entity(entityCode);
    await this.factService.ensure(council);
    const snapshot = await this.snapshot(council, e, recordId);
    const rules = await this.activeRules(council, e.entityCode);
    const kinds = await this.factKinds(council, e.entityCode);
    const answered = await this.answeredRuleIds(council, e.entityCode, recordId);
    const verdict = evaluate(rules, snapshot.facts, kinds, answered);
    const recorded = await this.recorded(council, e.entityCode, recordId);

    return {
      entityCode: e.entityCode, entityLabel: e.label, recordId,
      reference: snapshot.reference, summary: snapshot.summary,
      facts: snapshot.facts, outcomeDate: snapshot.outcomeDate,
      trace: verdict.trace,
      wouldSentence: verdict.sentenceRule
        ? { ruleId: verdict.sentenceRule.id, label: verdict.sentenceRule.label,
            classRef: classRef(verdict.sentenceRule.authority, verdict.sentenceRule.classNo),
            reason: verdict.sentenceRule.reason }
        : null,
      wouldAsk: verdict.questions.map((q) => ({ ruleId: q.id, label: q.label, question: q.question })),
      problems: verdict.trace.filter((t) => t.problem).map((t) => ({ ruleId: t.ruleId, label: t.label, problem: t.problem })),
      recorded,
      explanation: verdict.sentenceRule
        ? `${classRef(verdict.sentenceRule.authority, verdict.sentenceRule.classNo)} — matched by rule ${verdict.sentenceRule.seq}, `
          + `"${verdict.sentenceRule.label}". ${verdict.sentenceRule.reason ?? ''}`.trim()
        : 'No rule assigns a class to this record, so it keeps whatever its record type or register is mapped to.',
    };
  }

  // =========================================================================
  //  Applying
  // =========================================================================
  /**
   * THE OUTCOME IS KNOWN — RE-SENTENCE THE FILE.
   *
   * Called when an application is determined, withdrawn or lapses, when a permit
   * reaches a final state, when a question is answered, and by hand from the
   * record. It is IDEMPOTENT: running it twice moves nothing the second time,
   * asks nothing twice, and reports the same decision.
   *
   * `ruleId` forces one rule, and is how answering "yes" to a question applies
   * the class that question was about. Everything else — the comparison, the
   * manual-sentence protection, safety rule 1 — is identical either way, because
   * a class arrived at by answering a question is not a safer class than one a
   * rule chose.
   */
  async apply(
    council: string, userId: string | null, entityCode: string, recordId: string,
    opts: { ruleId?: string | null; note?: string | null } = {},
  ) {
    const e = this.entity(entityCode);
    await this.factService.ensure(council);
    await this.fileRegistry.ensure(council);

    const snapshot = await this.snapshot(council, e, recordId);
    const rules = await this.activeRules(council, e.entityCode);
    const kinds = await this.factKinds(council, e.entityCode);
    const answered = await this.answeredRuleIds(council, e.entityCode, recordId);
    const verdict = evaluate(rules, snapshot.facts, kinds, answered);

    const forced = opts.ruleId ? rules.find((r) => r.id === opts.ruleId) ?? null : null;
    if (opts.ruleId && !forced) throw new BadRequestException('That outcome rule is not active on this register any more.');
    const chosen = forced ?? verdict.sentenceRule;
    if (forced && !forced.classId) {
      throw new BadRequestException(
        `"${forced.label}" names no disposal class, so answering it cannot sentence anything. `
        + `A rule that asks a question must say which class a "yes" means.`);
    }

    const result: any = {
      entityCode: e.entityCode, recordId, reference: snapshot.reference,
      applied: false, requiresConfirmation: false,
      rule: chosen ? { id: chosen.id, seq: chosen.seq, label: chosen.label, classRef: classRef(chosen.authority, chosen.classNo) } : null,
      trace: verdict.trace,
      problems: verdict.trace.filter((t) => t.problem).map((t) => ({ ruleId: t.ruleId, label: t.label, problem: t.problem })),
      documentsMoved: 0, heldForReview: 0, asked: [] as any[],
      retentionChanges: [] as any[],
      outcomeDate: snapshot.outcomeDate,
    };

    await this.tenant.withUser(council, userId, async (c) => {
      /* ---- The questions a rule asked ---------------------------------- */
      for (const q of verdict.questions) {
        const ins = await c.query(
          `INSERT INTO disposal.outcome_question (entity_code, record_id, rule_id, question)
           VALUES ($1,$2,$3,$4)
           -- The partial unique index over the OPEN ones (0233) is what makes a
           -- re-evaluation idempotent: asking again is asking the same question,
           -- not a second copy of it in the queue.
           ON CONFLICT (entity_code, record_id, rule_id) WHERE answered_at IS NULL
           DO NOTHING
           RETURNING id`,
          [e.entityCode, recordId, q.id, q.question]);
        if (ins.rowCount) result.asked.push({ ruleId: q.id, label: q.label, question: q.question });
      }

      if (!chosen?.classId) {
        // Nothing to sentence. The record keeps its type/register mapping, which
        // is the right answer rather than an absence: an application still being
        // assessed IS an application of its type.
        return;
      }

      const reason = this.reasonFor(chosen, snapshot, opts.note ?? null, !!forced);

      /* ---- The decision, on the record ---------------------------------- */
      await c.query(
        `INSERT INTO disposal.record_outcome
           (entity_code, record_id, rule_id, class_id, reason, facts, decided_at, decided_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb, now(), $7, now())
         ON CONFLICT (entity_code, record_id) DO UPDATE
            SET rule_id = EXCLUDED.rule_id, class_id = EXCLUDED.class_id,
                reason = EXCLUDED.reason, facts = EXCLUDED.facts,
                decided_at = now(), decided_by = EXCLUDED.decided_by, updated_at = now()`,
        [e.entityCode, recordId, chosen.id, chosen.classId, reason,
         JSON.stringify(snapshot.facts), forced ? userId : null]);

      /* ---- What the file currently carries, and which way it moves ------ */
      const groups = await this.currentClasses(c, e.entityCode, recordId);
      for (const g of groups) {
        if (!g.classId || g.classId === chosen.classId) continue;
        const cmp = await this.resentencing.comparePairOn(c, g.classId, chosen.classId);
        if (cmp) {
          result.retentionChanges.push({
            fromClassNo: cmp.fromClassNo, toClassNo: cmp.toClassNo,
            documents: g.documents, retentionChange: cmp.retentionChange, reason: cmp.reason,
          });
        }
      }

      /* ---- The move ----------------------------------------------------- */
      const cls = (await c.query(`SELECT authority_id, trigger_code FROM disposal.class WHERE id=$1`, [chosen.classId])).rows[0];
      /* $1 and $2 ARE THE FILE'S — the register and the record id, because the
       * document set is built by records/file-documents.sql.ts, which numbers
       * its own two parameters. Everything this statement adds starts at $3. */
      const moved = await c.query(
        `UPDATE disposal.record_sentence s
            SET ${resentenceSetSql('$3', '$4', '$5')},
                -- What put it here, and the words to show a person. 0232's
                -- columns: a sentence that came from an outcome is a different
                -- fact from one that came from a mapping, and a screen that
                -- could not tell them apart could not answer "why".
                outcome_rule_id = $6::uuid,
                sentence_reason = $7,
                -- A record moved to a DIFFERENT class starts from a clean sheet;
                -- safety rule 1 is re-decided below on the dates that now apply,
                -- not inherited from the last time this ran.
                awaiting_outcome_review = false,
                outcome_review_note = NULL,
                /* AND THE RELEASE IS FORGOTTEN — but ONLY here, where the class
                 * has actually moved (class_id IS DISTINCT FROM $3, below).
                 *
                 * A release is a person agreeing that THIS class's retention,
                 * run from THIS date, may make the file destroyable. Move the
                 * record to a different class and that is a different sentence
                 * about a different period: the question has to be asked again,
                 * so safety rule 1 is allowed to hold it once more.
                 *
                 * Re-running the SAME outcome moves nothing, so this statement
                 * matches no rows and the release stands — which is the whole
                 * point of 0236. Before it, the hold below was re-decided from
                 * the due date alone and put every released file straight back
                 * into the review queue. */
                outcome_review_released_at = NULL,
                outcome_review_released_by = NULL
          WHERE (s.blob_table, s.blob_column, s.row_id) IN (
                  SELECT d.blob_table, d.blob_column, d.row_id FROM (${this.fileSql(e)}) d)
            AND s.class_id IS DISTINCT FROM $3::uuid
            AND s.state NOT IN ${RESENTENCE_EXCLUDED_STATES}
          RETURNING s.blob_table, s.blob_column, s.row_id`,
        [e.entityCode, recordId, chosen.classId, cls?.authority_id ?? null, cls?.trigger_code ?? null,
         chosen.id, reason]);
      result.documentsMoved = moved.rowCount ?? 0;

      /* ---- The date the period runs from -------------------------------- */
      await this.recordOutcomeDate(c, e, recordId, chosen.classId, snapshot.outcomeDate);

      // The one place a due date comes from. Same transaction as the move.
      await c.query(`SELECT disposal.recompute($1::uuid)`, [chosen.classId]);

      /* ---- SAFETY RULE 1 ------------------------------------------------ */
      result.heldForReview = await this.applySafetyRuleOne(c, e, recordId, chosen, snapshot);
      if (result.heldForReview) await c.query(`SELECT disposal.recompute($1::uuid)`, [chosen.classId]);

      await c.query(
        `UPDATE disposal.record_outcome SET documents_moved = $3, updated_at = now()
          WHERE entity_code = $1 AND record_id = $2`,
        [e.entityCode, recordId, result.documentsMoved]);

      result.applied = true;
    });

    result.message = this.applyMessage(result, chosen);
    return result;
  }

  /**
   * WRITE THE DATE THE OUTCOME CLASS'S PERIOD RUNS FROM.
   *
   * Every document on the file that is now on the outcome class and has no date
   * yet — not only the ones this run moved, because a document attached AFTER
   * the determination is sentenced straight onto the outcome class by
   * `disposal.class_for_record` and would otherwise sit undated for ever.
   *
   * ONLY WHERE THE CLASS HAS EXACTLY ONE TRIGGER. A class that runs from two
   * dates has two answers and the register knows one of them; putting the
   * determination date into the wrong leg produces a confident due date years
   * out, which is the failure SentencingService.setTriggerDate refuses in words
   * for the same reason. Left undated, the record is `awaiting_trigger` — never
   * due — and a person records the dates.
   *
   * NOT through `SentencingService.setTriggerDate`, and this is the one place
   * this service does not reuse it: that method stamps `sentence_source='manual'`
   * because a person asserting "the property sold on this date" IS the evidence.
   * Stamping it here would turn every automatically-dated file into a manual
   * override that migration 0225 then protects from every later re-sentence —
   * freezing the whole council's planning records against the next authority
   * replacement. The due date itself still comes from `disposal.recompute`.
   */
  private async recordOutcomeDate(
    c: any, e: OutcomeEntity, recordId: string, classId: string, outcomeDate: string | null,
  ): Promise<number> {
    if (!outcomeDate) return 0;
    const r = await c.query(
      `UPDATE disposal.record_sentence s
          SET trigger_dates = ARRAY[$3::date],
              -- The legacy column kept in step in the same statement:
              -- disposal.trigger_dates_for falls back to it for leg 1 of a
              -- single-trigger class (0220), so leaving it behind would make a
              -- later clearing silently do nothing.
              trigger_date  = $3::date,
              -- AND RECORDED AS A DATE THAT WAS PUT HERE (migration 0253). The
              -- outcome date comes off the APPLICATION (the day it was
              -- determined) and disposal.auto_trigger_date cannot see that
              -- register at all. Without this line the date would look like one
              -- the product had derived, be re-derived from the record's own
              -- register on the next recompute, and be lost. Not a person
              -- typing, but the same kind of fact: put here once, and the answer.
              trigger_recorded_seqs = ARRAY[1],
              updated_at    = now()
        WHERE (s.blob_table, s.blob_column, s.row_id) IN (
                SELECT d.blob_table, d.blob_column, d.row_id FROM (${this.fileSql(e)}) d)
          AND s.class_id = $4::uuid
          AND s.sentence_source <> 'manual'
          AND s.state NOT IN ${RESENTENCE_EXCLUDED_STATES}
          AND disposal.trigger_count(s.class_id) = 1
          AND COALESCE(s.trigger_dates[1], s.trigger_date) IS NULL
        RETURNING 1`,
      [e.entityCode, recordId, outcomeDate, classId]);
    return r.rowCount ?? 0;
  }

  /**
   * SAFETY RULE 1 — A RULE CANNOT MAKE SOMETHING DESTROYABLE TODAY.
   *
   * Run AFTER the due dates have been computed, because the thing being tested
   * is the due date and there is no honest way to predict it without computing
   * it: the class may have several legs, a fold rule, and dates already on the
   * record. So the move happens, `disposal.recompute` says what it produced, and
   * anything that came out due — or nearly — has the DATE taken back off it and
   * a note written saying exactly what was withheld and why.
   *
   * TAKING THE DATE OFF IS NOT, ON ITS OWN, ENOUGH — AND USED TO BE ALL THERE
   * WAS.
   *
   * The original reasoning was that a record with no date for its trigger is
   * already, by the shared candidate query's own rules, `awaiting_trigger` and
   * therefore never proposable, so no new exclusion had to be taught to the
   * query the due list and the run both embed.
   *
   * That reasoning holds only for a class whose trigger has no AUTOMATIC source.
   * `disposal.recompute` rebuilds a sentence's trigger dates through
   * `disposal.trigger_dates_for`, which falls back to
   * `disposal.auto_trigger_date` — "Created", "Date Created", "Completed Date"
   * and their spellings resolve to the document's own date, and 502 of the 1,087
   * shipped class triggers carry one. So the date came back: not eventually, but
   * in the `disposal.recompute` call two lines below this one, inside the same
   * transaction. The file was `due` on the due list and offered by the disposal
   * run preview while the outcome review queue showed it as held — the screen
   * saying protected and the execution saying destroy, which is the single
   * disagreement disposal-run.sql.ts exists to make impossible.
   *
   * So the flag is now READ by that shared query (`base_category =
   * 'outcome_review'`), which is the only place the decision survives a
   * recompute — and reading it there is not a second opinion, it is the one
   * query both paths use. The date is still taken off as well, because for the
   * classes with no automatic source it is the honest state (nobody has recorded
   * when the period runs from) and because two independent reasons to be
   * not-due is the direction this module always fails in.
   *
   * The residual cost, stated plainly: a record held this way reads as
   * `outcome_review` on the due list with the note below as its reason, and the
   * review queue is where it is cleared.
   */
  private async applySafetyRuleOne(
    c: any, e: OutcomeEntity, recordId: string, chosen: RuleRow, snapshot: Snapshot,
  ): Promise<number> {
    const held = await c.query(
      `UPDATE disposal.record_sentence s
          SET trigger_dates = NULL,
              trigger_date  = NULL,
              -- The note of who put those dates there goes with them (migration
              -- 0253): it describes a date that is no longer here.
              trigger_recorded_seqs = '{}'::int[],
              awaiting_outcome_review = true,
              outcome_review_note = $5,
              updated_at = now()
         FROM disposal.class cls
        WHERE cls.id = s.class_id
          -- ONLY A DESTRUCTION CAN BE MADE DESTROYABLE. 'retain_permanently',
          -- 'retain_in_agency' and 'required_as_state_archive' are not
          -- destructions at all — the disposal run's own candidate query
          -- excludes them as 'not_destroy' — so a State archive whose due date
          -- lands on today is not a danger, it is a record that is never
          -- destroyed. Holding one would put a queue item in front of a records
          -- officer for a decision that cannot lose anything, which is how a
          -- queue stops being read.
          AND cls.disposal_action IN ('destroy', 'transfer')
          AND (s.blob_table, s.blob_column, s.row_id) IN (
                SELECT d.blob_table, d.blob_column, d.row_id FROM (${this.fileSql(e)}) d)
          AND s.class_id = $3::uuid
          AND s.sentence_source <> 'manual'
          AND s.state NOT IN ${RESENTENCE_EXCLUDED_STATES}
          /* A RECORD A PERSON HAS ALREADY RELEASED IS NEVER HELD AGAIN (0236).
           *
           * Without this, re-running the same outcome — a rule re-run, a
           * question answered, an operator pressing apply a second time —
           * re-decided the hold from the due date alone and put the record
           * straight back into the review queue. The class had not moved, the
           * dates had not moved, and nothing new had been learned: the only
           * thing that changed was that somebody's decision was thrown away.
           * It fails safe (a re-held record is not destroyed) and it destroys
           * the queue, because every release becomes provisional and the same
           * files keep coming back until nobody reads it any more.
           *
           * The marker is cleared in apply() above when — and only when — the
           * record moves to a DIFFERENT class, because a release is a decision
           * about the dates of the class it was on. */
          AND s.outcome_review_released_at IS NULL
          AND s.due_on IS NOT NULL
          AND s.due_on <= current_date + $4::int
        RETURNING s.due_on`,
      [e.entityCode, recordId, chosen.classId, OUTCOME_REVIEW_WINDOW_DAYS,
       this.heldNote(chosen, snapshot)]);
    return held.rowCount ?? 0;
  }

  private heldNote(chosen: RuleRow, snapshot: Snapshot): string {
    return `${classRef(chosen.authority, chosen.classNo)} applies to this file because ${chosen.label.toLowerCase()}. `
      + `Its retention period runs from ${snapshot.outcomeDate ?? 'the outcome date'}, which would make the file due for destruction `
      + `on or before today. The class is applied; the date the period runs from has NOT been recorded, so nothing here is due `
      + `and nothing can be proposed for destruction, until a records officer confirms it.`;
  }

  // =========================================================================
  //  The review queue
  // =========================================================================
  /**
   * WHAT IS WAITING FOR A PERSON.
   *
   * Two populations, and they are different questions:
   *
   *   asked  a rule ASKED rather than decided (safety rule 2) — "is this a
   *          significant application?" — and until it is answered the record
   *          keeps whatever the sentencing rules gave it.
   *   held   safety rule 1 — the class is right, the file would have become
   *          destroyable immediately, and the date it runs from is being
   *          withheld until somebody looks.
   *
   * Both are grouped by RECORD, because a records officer decides about a file,
   * not about eleven documents on it one at a time.
   */
  async queue(council: string, opts: { limit?: number } = {}) {
    const limit = Math.min(Math.max(Number(opts.limit ?? 200) || 200, 1), 1000);

    const asked = await this.tenant.query<any>(council,
      `SELECT q.id, q.entity_code AS "entityCode", q.record_id AS "recordId",
              q.question, q.asked_at AS "askedAt",
              r.id AS "ruleId", r.seq, r.label AS "ruleLabel", r.reason,
              ${CLASS_COLUMNS}
         FROM disposal.outcome_question q
         JOIN disposal.outcome_rule r ON r.id = q.rule_id
         LEFT JOIN disposal.class     c ON c.id = r.class_id
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
        WHERE q.answered_at IS NULL
        ORDER BY q.asked_at, q.id
        LIMIT $1`, [limit]);

    const held = await this.tenant.query<any>(council,
      `SELECT fr.entity_code AS "entityCode", fr.record_id AS "recordId",
              count(*)::int AS documents,
              min(s.outcome_review_note) AS note,
              min(s.sentence_reason) AS "sentenceReason",
              min(ro.reason) AS "outcomeReason",
              min(s.updated_at) AS "heldSince",
              ${CLASS_COLUMNS}
         FROM disposal.record_sentence s
         CROSS JOIN LATERAL disposal.file_record_of(s.blob_table, s.row_id) fr
         LEFT JOIN disposal.record_outcome ro
                ON ro.entity_code = fr.entity_code AND ro.record_id = fr.record_id
         LEFT JOIN disposal.class     c ON c.id = s.class_id
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
        WHERE s.awaiting_outcome_review
        GROUP BY fr.entity_code, fr.record_id, c.id, a.id
        ORDER BY min(s.updated_at)
        LIMIT $1`, [limit]);

    const refs = await this.references(council, [...asked, ...held]);
    const decorate = (r: any) => ({
      ...withClassPhrase(r),
      classRef: r.classId ? classRef(r.authority, r.classNo) : null,
      ...(refs.get(`${r.entityCode}|${r.recordId}`) ?? { reference: null, summary: null }),
      entityLabel: outcomeEntity(r.entityCode)?.label ?? r.entityCode,
      screen: outcomeEntity(r.entityCode)?.screen ?? null,
    });

    return {
      asked: asked.map(decorate),
      held: held.map(decorate),
      totals: { asked: asked.length, held: held.length },
      reviewWindowDays: OUTCOME_REVIEW_WINDOW_DAYS,
    };
  }

  /**
   * ANSWER A QUESTION.
   *
   * 'yes' applies the asking rule's class through the ordinary apply path — the
   * same comparison, the same manual-sentence protection, the same safety rule 1
   * — because a class arrived at by answering a question is not a safer class
   * than one a rule chose. 'no' records the decision so the question is never
   * asked again and leaves the record on whatever the sentencing rules gave it.
   */
  async answer(council: string, userId: string | null, questionId: string, dto: { answer?: string; note?: string | null }) {
    const answer = String(dto?.answer ?? '').trim().toLowerCase();
    if (answer !== 'yes' && answer !== 'no') {
      throw new BadRequestException('Answer "yes" or "no" — this decides whether the class the rule names is applied.');
    }
    const q = (await this.tenant.query<any>(council,
      `SELECT q.id, q.entity_code AS "entityCode", q.record_id AS "recordId", q.rule_id AS "ruleId",
              q.question, q.answered_at AS "answeredAt", r.class_id AS "classId", r.label AS "ruleLabel"
         FROM disposal.outcome_question q
         JOIN disposal.outcome_rule r ON r.id = q.rule_id
        WHERE q.id = $1`, [questionId]))[0];
    if (!q) throw new NotFoundException('That question is not in the review queue any more.');
    if (q.answeredAt) throw new BadRequestException('That question has already been answered.');

    await this.tenant.withUser(council, userId, async (c) => {
      await c.query(
        `UPDATE disposal.outcome_question
            SET answered_at = now(), answered_by = $2, answer = $3, note = $4
          WHERE id = $1 AND answered_at IS NULL`,
        [questionId, userId, answer, dto?.note ?? null]);
    });

    if (answer === 'no') {
      return {
        applied: false, answer,
        message: `Recorded. This ${outcomeEntity(q.entityCode)?.recordLabel ?? 'record'} keeps the class its outcome already gave it, `
          + `and the question is not asked again.`,
      };
    }
    const applied = await this.apply(council, userId, q.entityCode, q.recordId, {
      ruleId: q.ruleId,
      note: dto?.note ?? null,
    });
    return { ...applied, answer };
  }

  /**
   * RELEASE A FILE HELD BY SAFETY RULE 1.
   *
   * The person has looked. Recording the date the period runs from is what makes
   * the file due, so it is done here, deliberately, by somebody — which is the
   * whole point of the hold. The due date still comes from
   * `disposal.recompute`; nothing about a date is worked out in TypeScript.
   *
   * `confirm` is not decoration: the response to an unconfirmed call says how
   * many files this makes destroyable and on what date, which is the sentence
   * the officer is agreeing to.
   */
  async release(council: string, userId: string | null, entityCode: string, recordId: string, dto: { confirm?: boolean; note?: string | null } = {}) {
    const e = this.entity(entityCode);
    const snapshot = await this.snapshot(council, e, recordId);
    const held = await this.tenant.query<any>(council,
      `SELECT s.blob_table AS "blobTable", s.blob_column AS "blobColumn", s.row_id AS "rowId",
              s.outcome_review_note AS note, ${CLASS_COLUMNS}
         FROM disposal.record_sentence s
         CROSS JOIN LATERAL disposal.file_record_of(s.blob_table, s.row_id) fr
         LEFT JOIN disposal.class     c ON c.id = s.class_id
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
        WHERE s.awaiting_outcome_review AND fr.entity_code = $1 AND fr.record_id = $2`,
      [e.entityCode, recordId]);
    if (!held.length) {
      return { released: 0, message: 'Nothing on this record is being held back for an outcome review.' };
    }
    if (dto?.confirm !== true) {
      return {
        released: 0, requiresConfirmation: true,
        documents: held.length, reference: snapshot.reference,
        outcomeDate: snapshot.outcomeDate,
        note: held[0].note,
        message: `${held.length} document(s) on ${snapshot.reference ?? 'this record'} would be dated from `
          + `${snapshot.outcomeDate ?? 'the outcome date'} and become destroyable. Confirm to record the date.`,
      };
    }

    let released = 0;
    await this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        /* THE DATE IS WRITTEN ONLY WHERE THERE IS A DATE TO WRITE.
         *
         * This used to say `THEN ARRAY[$3::date]` with no test on $3, so a
         * release on a record whose outcome date is NULL stored
         * `ARRAY[NULL::date]` — a one-element array holding nothing.
         *
         * Traced through every reader of `trigger_dates`, `{NULL}` and NULL are
         * the same answer: `disposal.due_on_multi` and
         * `disposal.undated_triggers` both test `p_dates IS NULL OR
         * array_length(...) IS NULL OR t.seq > array_length(...) OR
         * p_dates[t.seq] IS NULL` and take the same branch for either;
         * `disposal.trigger_dates_for` applies the same three tests per leg
         * before falling back to the legacy column and then to
         * `auto_trigger_date`; `disposal.sentence_state` never sees the array at
         * all, only `undated_triggers`'s answer; and `disposal.recompute` rebuilds
         * the array from `trigger_dates_for` regardless. So nothing was
         * mis-computed — but two spellings of one fact is how a later reader
         * that tests `trigger_dates IS NULL` gets a different answer from one
         * that tests the element, and this is a module where that difference is
         * a destruction date.
         *
         * So there is one spelling. A date is written when one exists; with no
         * date NOTHING is written and `disposal.recompute` below — the ONE place
         * a sentence's date array is built — decides the array's shape, exactly
         * as it does for every other undated sentence in the register.
         *
         * (`recompute` does store a one-element `{NULL}` for an undated
         * single-trigger class, because `trigger_dates_for` aggregates one NULL
         * leg. That is the canonical form and it is the database's own; the point
         * here is that application code no longer invents a second one.) */
        `UPDATE disposal.record_sentence s
            SET trigger_dates = CASE WHEN $3::date IS NOT NULL AND disposal.trigger_count(s.class_id) = 1
                                     THEN ARRAY[$3::date] ELSE s.trigger_dates END,
                trigger_date  = CASE WHEN $3::date IS NOT NULL AND disposal.trigger_count(s.class_id) = 1
                                     THEN $3::date ELSE s.trigger_date END,
                -- …and where a date IS written, it is recorded as one that was
                -- put here rather than derived (migration 0253), for the reason
                -- given in recordOutcomeDate: it comes off the application's own
                -- register, which disposal.auto_trigger_date cannot read, so an
                -- unmarked leg would be re-derived on the next recompute and the
                -- release would silently undo itself. Where no date is written
                -- the list is left exactly as it was.
                trigger_recorded_seqs = CASE WHEN $3::date IS NOT NULL AND disposal.trigger_count(s.class_id) = 1
                                             THEN ARRAY[1] ELSE s.trigger_recorded_seqs END,
                awaiting_outcome_review = false,
                outcome_review_note = NULL,
                /* THE RELEASE, RECORDED (0236). Safety rule 1 reads this and
                 * never holds a released record again, so re-running the same
                 * outcome cannot throw the decision away and refill the queue.
                 * Set in the SAME statement that clears the flag, because the
                 * two are one fact and a row carrying both is refused by
                 * sentence_review_release_chk. */
                outcome_review_released_at = now(),
                outcome_review_released_by = $5::uuid,
                note = COALESCE($4, s.note),
                updated_at = now()
          WHERE s.awaiting_outcome_review
            AND (s.blob_table, s.blob_column, s.row_id) IN (
                  SELECT x.blob_table, x.blob_column, x.row_id
                    FROM disposal.record_sentence x
                    CROSS JOIN LATERAL disposal.file_record_of(x.blob_table, x.row_id) fr
                   WHERE fr.entity_code = $1 AND fr.record_id = $2)
          RETURNING 1`,
        [e.entityCode, recordId, snapshot.outcomeDate, dto?.note ?? null, userId ?? null]);
      released = r.rowCount ?? 0;
      for (const h of held) {
        await c.query(`SELECT disposal.recompute(NULL, $1, $2, $3::uuid)`, [h.blobTable, h.blobColumn, h.rowId]);
      }
    });
    return {
      released, reference: snapshot.reference,
      message: `${released} document(s) on ${snapshot.reference ?? 'this record'} now run their retention from `
        + `${snapshot.outcomeDate ?? 'the outcome date'}. They appear on the due list from that point like any other record.`,
    };
  }

  /**
   * REORDER THE RULES.
   *
   * Order is meaning — "approved" above "approved subdivision" is the wrong
   * class and no error — so it has to be changeable, and it has to be data
   * rather than the order somebody happened to insert them in.
   *
   * Written through `renumber` — two passes, because `uq_outcome_rule_seq` is a
   * plain unique index and not deferrable — in ONE transaction, so a council
   * never has half a rule set.
   */
  async reorder(council: string, userId: string | null, entityCode: string, ruleIds: string[]) {
    const e = this.entity(entityCode);
    const ids = (ruleIds ?? []).map(String).filter(Boolean);
    if (!ids.length) throw new BadRequestException('Give the rules in the order they should be evaluated.');
    await this.tenant.withUser(council, userId, async (c) => {
      // Before the set is READ, not just before it is written: the check below
      // and the renumber that follows are one decision about one rule set, and a
      // create landing between them would be renumbered out of the order the
      // administrator just approved. See `lockRuleSet`.
      await this.lockRuleSet(c, e.entityCode);
      const existing = (await c.query(`SELECT id FROM disposal.outcome_rule WHERE entity_code=$1`, [e.entityCode])).rows.map((r: any) => String(r.id));
      const missing = existing.filter((id) => !ids.includes(id));
      if (missing.length) {
        throw new BadRequestException(
          `The order has to name every rule on this register — ${missing.length} would be left without a place in it, `
          + `and a rule with no position is a rule nobody can predict.`);
      }
      await this.renumber(c, e.entityCode, ids);
    });
    return this.rules(council, e.entityCode);
  }

  /**
   * A RECORDS MANAGER HAS LOOKED AT A SHIPPED RULE AND AGREES WITH IT.
   *
   * Changes nothing about what the rule does. The whole value is that the screen
   * can then stop saying "nobody has confirmed this", which is the difference
   * between a council that has adopted FA450's distinctions and one that has
   * merely not noticed them.
   */
  async confirm(council: string, userId: string | null, ruleId: string) {
    const r = await this.tenant.withUser(council, userId, async (c) => c.query(
      `UPDATE disposal.outcome_rule
          SET confirmed_at = now(), confirmed_by = $2, updated_at = now()
        WHERE id = $1 RETURNING entity_code, label`, [ruleId, userId]));
    if (!r.rowCount) throw new NotFoundException('That outcome rule no longer exists.');
    return { confirmed: true, label: r.rows[0].label,
             message: `"${r.rows[0].label}" is confirmed as this council's rule.` };
  }

  // =========================================================================
  //  WRITING RULES — the half of this feature that was missing
  // =========================================================================
  /**
   * THE EDITOR'S OWN VOCABULARY: the facts, the tests, the two actions.
   *
   * One call, because the rule editor is a form whose SECOND field depends on
   * the first — which tests are offered depends on what kind of value the fact
   * yields — and a screen that fetched those separately would have a moment
   * where it offered "is that or later" for a text fact. The same list the
   * validation refuses against, so the editor cannot offer a combination the
   * save will reject.
   */
  async editorVocabulary(council: string, entityCode: string) {
    const e = this.entity(entityCode);
    return {
      entityCode: e.entityCode, entityLabel: e.label, recordLabel: e.recordLabel,
      facts: await this.facts(council, e.entityCode),
      operators: RULE_OPERATORS,
      actions: RULE_ACTIONS,
    };
  }

  /**
   * A COUNCIL WRITES ITS OWN RULE.
   *
   * ---- Where a new rule GOES, and why it is not simply last ----------------
   *
   * Order is meaning and the catch-all matches everything, so a rule appended
   * after the catch-all is a rule that can never fire — well-formed, active,
   * drawn on the screen with a class beside it, and completely dead. Appending
   * is therefore the one placement that is almost always wrong, and "we put it
   * last, it is up to you to notice" is not a defensible default on a screen
   * that decides how long a development file is kept.
   *
   * So a conditional rule is inserted immediately ABOVE the active catch-all,
   * which is the only position that is reachable without guessing at a
   * council's intent, and the response says where it went. A catch-all itself
   * goes last, because it has nowhere else it can be. Either way the council
   * moves it afterwards with the same reorder the shipped rules use.
   */
  async createRule(council: string, userId: string | null, entityCode: string, dto: RuleInput) {
    const e = this.entity(entityCode);
    await this.factService.ensure(council);
    const facts = await this.facts(council, e.entityCode);

    const created = await this.tenant.withUser(council, userId, async (c) => {
      // Taken before `checkRule` reads the set, because `checkRule` asks whether
      // there would be a second active catch-all and that answer has to still be
      // true when the INSERT lands. See `lockRuleSet`.
      await this.lockRuleSet(c, e.entityCode);
      const write = await this.checkRule(c, e.entityCode, facts, dto, null);
      /* A FREE SEQUENCE FIRST, THEN THE ORDER. `uq_outcome_rule_seq` is a plain
       * unique index and not deferrable, so a row cannot be inserted into the
       * middle of the sequence directly — it is parked past the end and the
       * whole set is renumbered, exactly as `reorder` does. */
      const max = Number((await c.query(
        `SELECT COALESCE(max(seq), 0) AS n FROM disposal.outcome_rule WHERE entity_code = $1`, [e.entityCode])).rows[0].n);
      const row = (await c.query(
        `INSERT INTO disposal.outcome_rule
           (entity_code, seq, label, fact_code, operator, value, action, class_id, question, reason, is_shipped, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false,true)
         RETURNING id, seq, label`,
        [e.entityCode, max + 1, write.label, write.factCode, write.operator, write.value,
         write.action, write.classId, write.question, write.reason])).rows[0];

      let placed = 'last';
      if (!write.isCatchAll) {
        const order = (await c.query(
          `SELECT id, seq, fact_code, is_active FROM disposal.outcome_rule
            WHERE entity_code = $1 ORDER BY seq`, [e.entityCode])).rows;
        const catchAll = order.find((r: any) => !r.fact_code && r.is_active);
        if (catchAll) {
          const ids = order.filter((r: any) => String(r.id) !== String(row.id)).map((r: any) => String(r.id));
          const at = ids.indexOf(String(catchAll.id));
          ids.splice(at, 0, String(row.id));
          await this.renumber(c, e.entityCode, ids);
          placed = `above the catch-all "${catchAll.label ?? ''}"`.replace(' ""', '');
        }
      }
      return { id: String(row.id), label: write.label, placed, isCatchAll: write.isCatchAll };
    });

    return {
      created: true, id: created.id,
      message: `"${created.label}" was added${created.isCatchAll
        ? ' as the catch-all, last, where it has to be — it matches every record'
        : created.placed === 'last' ? ' at the end of the list'
        : ` ${created.placed}, so it is reached`}. `
        + 'Check its position before it is relied on: first match wins, so the order is the rule.',
      rules: await this.rules(council, e.entityCode),
    };
  }

  /**
   * CHANGE A RULE — including a shipped one.
   *
   * A shipped rule can be edited rather than only switched off, because a
   * council that agrees with FA450's distinction and disagrees with the CLASS it
   * points at (their FA450 is loaded under a different class list, or they have
   * a class of their own for it) should not have to switch off the rule and
   * rebuild it. Editing one drops `confirmed_at`: a confirmation is a records
   * manager saying "this rule, as it stands, is right for this council", and it
   * cannot survive the rule changing underneath it.
   */
  async updateRule(council: string, userId: string | null, ruleId: string, dto: RuleInput) {
    const existing = await this.ruleRow(council, ruleId);
    await this.factService.ensure(council);
    const facts = await this.facts(council, existing.entity_code);

    const label = await this.tenant.withUser(council, userId, async (c) => {
      // `checkRule` decides whether this edit would make a second active
      // catch-all, and `uq_outcome_rule_catchall` is what enforces it. Without
      // the lock two administrators can each pass that check and the second
      // UPDATE dies on the index as a 500 with no sentence in it.
      await this.lockRuleSet(c, existing.entity_code);
      const write = await this.checkRule(c, existing.entity_code, facts, dto, ruleId);
      await c.query(
        `UPDATE disposal.outcome_rule
            SET label = $2, fact_code = $3, operator = $4, value = $5, action = $6,
                class_id = $7, question = $8, reason = $9,
                -- A confirmation is about the rule AS IT STOOD. Changing the rule
                -- retires it rather than carrying it forward onto a decision
                -- nobody made.
                confirmed_at = NULL, confirmed_by = NULL, updated_at = now()
          WHERE id = $1`,
        [ruleId, write.label, write.factCode, write.operator, write.value,
         write.action, write.classId, write.question, write.reason]);
      return write.label;
    });

    return {
      updated: true,
      message: `"${label}" was changed.${existing.is_shipped
        ? ' It is no longer confirmed — a confirmation is about the rule as it stood, so confirm it again once you are happy with it.'
        : ''}`,
      rules: await this.rules(council, existing.entity_code),
    };
  }

  /**
   * SWITCH A RULE OFF, OR BACK ON — the remedy for a shipped rule a council
   * disagrees with.
   *
   * DEACTIVATED, NOT DELETED, and for a shipped rule never anything else. What
   * BTC shipped from FA450 stays on the screen, marked off, so a records manager
   * two years from now can see that the distinction was considered and declined
   * rather than that it was never there — which is the difference between a
   * council that made a decision and one that lost a row.
   *
   * The catch-all is the dangerous one to switch off and says so: with no
   * catch-all, an application that matches no rule keeps whatever class its
   * record type is mapped to, which is a defensible answer but not the one the
   * screen implied while the catch-all existed.
   */
  async setRuleActive(council: string, userId: string | null, ruleId: string, active: boolean) {
    const existing = await this.ruleRow(council, ruleId);
    if (!!existing.is_active === !!active) {
      return { changed: false,
        message: `"${existing.label}" is already ${active ? 'on' : 'off'}.`,
        rules: await this.rules(council, existing.entity_code) };
    }

    await this.tenant.withUser(council, userId, async (c) => {
      // Switching a catch-all back on is a check against the rest of the set,
      // and the index behind it is partial on `is_active`, so two of these at
      // once is the same 23505-as-a-500. Same lock as everything else that reads
      // this set and then writes it.
      await this.lockRuleSet(c, existing.entity_code);
      if (active && !existing.fact_code) {
        /* Switching a catch-all back ON can collide with the one that replaced
         * it. `uq_outcome_rule_catchall` is partial on `is_active`, so this is a
         * real unique violation and it needs a sentence rather than an index
         * name — see the note in checkRule. */
        const other = (await c.query(
          `SELECT label, seq FROM disposal.outcome_rule
            WHERE entity_code = $1 AND fact_code IS NULL AND is_active AND id <> $2`,
          [existing.entity_code, ruleId])).rows[0];
        if (other) {
          throw new BadRequestException(
            `"${other.label}" (rule ${other.seq}) is already the catch-all for this register, and there can only be one — `
            + 'it matches every record, so a second one could never be reached and which of the two decided would depend on '
            + `the order alone. Switch "${other.label}" off first if "${existing.label}" is the one you want.`);
        }
      }
      await c.query(
        `UPDATE disposal.outcome_rule SET is_active = $2, updated_at = now() WHERE id = $1`, [ruleId, active]);
    });

    const catchAllNote = !existing.fact_code && !active
      ? ' It was the catch-all, so an application that matches none of the remaining rules now keeps the class its record type is '
        + 'mapped to rather than being filed by outcome.'
      : '';
    return {
      changed: true,
      message: active
        ? `"${existing.label}" is on again and will be evaluated in order with the others.`
        : `"${existing.label}" is switched off. It is kept on this screen rather than deleted, so what it said stays legible.${catchAllNote}`,
      rules: await this.rules(council, existing.entity_code),
    };
  }

  /**
   * REMOVE A RULE THIS COUNCIL CREATED AND HAS NEVER USED.
   *
   * The narrow case, and deliberately narrow. A shipped rule is never deleted
   * (see `setRuleActive`), and a rule that has already DECIDED something is
   * never deleted either — a sentence carrying `outcome_rule_id` is a record's
   * answer to "why is this file kept for twenty years", and deleting the rule
   * turns that answer into a dangling id. Everything else is switched off.
   *
   * What is left is the real case this exists for: a rule typed wrongly five
   * minutes ago, on a screen whose whole subject is being able to change your
   * mind.
   */
  async deleteRule(council: string, userId: string | null, ruleId: string) {
    const existing = await this.ruleRow(council, ruleId);
    if (existing.is_shipped) {
      throw new BadRequestException(
        `"${existing.label}" came with LGERP from FA450, so it is switched off rather than deleted — what the authority says stays `
        + 'legible beside what your council decided instead. Switch it off and it stops firing immediately.');
    }
    await this.tenant.withUser(council, userId, async (c) => {
      // The delete renumbers the whole set from 1, so it is the same
      // read-modify-write as a create or a reorder and takes the same lock.
      await this.lockRuleSet(c, existing.entity_code);
      const used = Number((await c.query(
        `SELECT (SELECT count(*) FROM disposal.record_sentence WHERE outcome_rule_id = $1)
              + (SELECT count(*) FROM disposal.outcome_question WHERE rule_id = $1) AS n`, [ruleId])).rows[0].n);
      if (used > 0) {
        throw new BadRequestException(
          `"${existing.label}" has already decided ${used} record(s), and their sentences say so — deleting it would leave them `
          + 'unable to answer why they are filed where they are. Switch it off instead: it stops firing immediately and the '
          + 'records it already decided keep their explanation.');
      }
      await c.query(`DELETE FROM disposal.outcome_rule WHERE id = $1`, [ruleId]);
      const ids = (await c.query(
        `SELECT id FROM disposal.outcome_rule WHERE entity_code = $1 ORDER BY seq`, [existing.entity_code]))
        .rows.map((r: any) => String(r.id));
      await this.renumber(c, existing.entity_code, ids);
    });
    return {
      deleted: true,
      message: `"${existing.label}" was removed. It had never decided anything, so nothing lost its explanation.`,
      rules: await this.rules(council, existing.entity_code),
    };
  }

  /** One rule, or a sentence saying it is gone. */
  private async ruleRow(council: string, ruleId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(String(ruleId ?? ''))) throw new BadRequestException('A rule is identified by its id.');
    const r = (await this.tenant.query<any>(council,
      `SELECT id, entity_code, seq, label, fact_code, is_active, is_shipped
         FROM disposal.outcome_rule WHERE id = $1`, [ruleId]))[0];
    if (!r) throw new NotFoundException('That outcome rule no longer exists.');
    return r;
  }

  /**
   * VALIDATION, INSIDE THE TRANSACTION — the half that needs the other rules.
   *
   * `validateRule` answers everything that can be decided about a rule on its
   * own. Two things cannot be: whether the class it points at exists and is
   * usable, and whether it would be a SECOND active catch-all. Both are read on
   * the caller's client so the answer cannot go stale between the check and the
   * insert, and both produce a sentence rather than the unique-index name a
   * council would otherwise be shown — `duplicate key value violates unique
   * constraint "uq_outcome_rule_catchall"` names an index, not a decision.
   */
  private async checkRule(
    c: any, entityCode: string, facts: any[], dto: RuleInput, excludeId: string | null,
  ): Promise<RuleWrite> {
    const wantedClass = String(dto?.classId ?? '').trim() || null;
    let cls: any = null;
    if (wantedClass) {
      if (!/^[0-9a-f-]{36}$/i.test(wantedClass)) throw new BadRequestException('A disposal class is identified by its id.');
      cls = (await c.query(
        `SELECT c.class_no AS "classNo", a.number AS authority, c.is_heading AS "isHeading", c.is_active AS "isActive"
           FROM disposal.class c LEFT JOIN disposal.authority a ON a.id = c.authority_id
          WHERE c.id = $1`, [wantedClass])).rows[0] ?? null;
    }

    let write: RuleWrite;
    try { write = validateRule(dto, facts, cls); }
    catch (e: any) { throw new BadRequestException(String(e?.message || e)); }

    if (write.isCatchAll) {
      const other = (await c.query(
        `SELECT label, seq FROM disposal.outcome_rule
          WHERE entity_code = $1 AND fact_code IS NULL AND is_active AND ($2::uuid IS NULL OR id <> $2::uuid)`,
        [entityCode, excludeId])).rows[0];
      if (other) {
        throw new BadRequestException(
          `"${other.label}" (rule ${other.seq}) is already the catch-all for this register, and there can only be one. `
          + 'A catch-all matches every record, so a second one could never be reached — and which of the two decided would '
          + `depend on nothing but the order. Give this rule a condition, or switch "${other.label}" off first.`);
      }
    }
    return write;
  }

  /**
   * WRITE A SEQUENCE, IN TWO PASSES.
   *
   * `uq_outcome_rule_seq` is a plain unique index and not deferrable, so
   * everything is moved out of the way to negative sequence numbers first and
   * then written back in the order given. Shared by `reorder`, `createRule` and
   * `deleteRule` so there is one copy of the trick rather than three.
   */
  /**
   * TAKE ONE REGISTER'S RULE SET UNDER LOCK FOR THE REST OF THE TRANSACTION.
   *
   * `seq` is allocated and reallocated by reading the whole set and writing it
   * back: `createRule` takes max(seq)+1, `reorder` and `deleteRule` renumber
   * every row from 1. All three are read-modify-write over the same rows, and
   * none of them held anything.
   *
   * Two administrators adding a rule to development_application at the same
   * moment both read max=7 and both insert seq=8. `uq_outcome_rule_seq` catches
   * the second and rejects it with a bare 23505, which reaches the screen that
   * decides how long a development file is kept as a 500 and the words
   * "Something went wrong". The first administrator's rule is in; the second
   * one's is not; nothing on the screen says which. The same read-modify-write
   * across a create and a concurrent reorder loses the reorder instead, silently,
   * and order is meaning on this screen: first match wins.
   *
   * The lock is ADVISORY rather than `SELECT ... FOR UPDATE` on the rules,
   * because the case that has to be covered is the one where there is nothing to
   * lock. A register whose first two rules are created at the same moment has an
   * empty set, so row locks take nothing and both callers insert seq=1. An
   * advisory key exists whether or not any row does.
   *
   * Two-argument form deliberately: `pg_advisory_xact_lock(classid, objid)` sits
   * in a different lock space from the single-argument bigint form that the
   * maintenance sweep, the watchdog, the holiday recompute and the secret-store
   * migration all use, so this can never wait on one of those by collision.
   * `hashtext` may in principle collide two entity codes onto one key, and the
   * only cost of that is that two different registers take it in turn.
   *
   * Transaction-scoped, so it is released by the COMMIT or the ROLLBACK and
   * there is no unlock to forget. Every caller is already inside `withUser`,
   * which is one transaction on one connection.
   */
  private static readonly RULE_SET_LOCK_CLASS = 0x0c7c_0e41; // "outcome rule set", fixed for ever.
  private async lockRuleSet(c: any, entityCode: string) {
    await c.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)',
      [OutcomeSentencingService.RULE_SET_LOCK_CLASS, entityCode]);
  }

  private async renumber(c: any, entityCode: string, ids: string[]) {
    for (const [i, id] of ids.entries()) {
      await c.query(`UPDATE disposal.outcome_rule SET seq = $2, updated_at = now() WHERE id=$1 AND entity_code=$3`,
        [id, -(i + 1), entityCode]);
    }
    for (const [i, id] of ids.entries()) {
      await c.query(`UPDATE disposal.outcome_rule SET seq = $2, updated_at = now() WHERE id=$1 AND entity_code=$3`,
        [id, i + 1, entityCode]);
    }
  }

  /**
   * What is recorded against ONE record, for every screen that prints the
   * record-level answer.
   *
   * The four statements moved to disposal/record-headline.ts, and this is now
   * the delegate. They had to move: the Documents list is drawn on twelve
   * registers and this service is reachable from two, so a permit's Documents
   * tab printed the lodgement mapping over a file its outcome had already moved
   * somewhere else. One composer, one answer, wherever an officer is standing.
   */
  async recorded(council: string, entityCode: string, recordId: string) {
    return recordedOutcome(this.tenant, council, entityCode, recordId);
  }

  // =========================================================================
  //  Internals
  // =========================================================================
  private entity(entityCode: string): OutcomeEntity {
    const e = outcomeEntity(entityCode);
    if (!e) {
      throw new BadRequestException(
        `"${entityCode}" is not a register that can be sentenced by outcome. `
        + `The list is in disposal/outcome-facts.ts: ${OUTCOME_ENTITIES.map((x) => x.entityCode).join(', ')}.`);
    }
    return e;
  }

  /** The facts as the register answers them right now, plus how a person
   *  identifies the record. */
  private async snapshot(council: string, e: OutcomeEntity, recordId: string): Promise<Snapshot> {
    if (!/^[0-9a-f-]{36}$/i.test(String(recordId ?? ''))) throw new BadRequestException('A record is identified by its id.');
    const row = (await this.tenant.query<any>(council, factSql(e), [recordId]))[0];
    if (!row) throw new NotFoundException(`That ${e.recordLabel} does not exist.`);
    return {
      facts: row.facts ?? {},
      outcomeDate: row.outcome_date ? String(row.outcome_date).slice(0, 10) : null,
      reference: row.reference ?? null,
      summary: row.summary ?? null,
    };
  }

  private async activeRules(council: string, entityCode: string): Promise<RuleRow[]> {
    return this.tenant.query<any>(council,
      `SELECT r.id, r.seq, r.label, r.fact_code AS "factCode", r.operator, r.value,
              r.action, r.class_id AS "classId", r.question, r.reason,
              c.class_no AS "classNo", a.number AS authority
         FROM disposal.outcome_rule r
         LEFT JOIN disposal.class     c ON c.id = r.class_id
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
        WHERE r.entity_code = $1 AND r.is_active
          -- A rule pointed at a class that has been switched off is reported as
          -- a problem by the rules listing, and here it simply cannot decide:
          -- sentencing
          -- a record onto a withdrawn class is refused by 0220's trigger anyway,
          -- so matching it would produce a failure rather than a sentence.
          AND (r.class_id IS NULL OR (c.is_active AND NOT c.is_heading))
        ORDER BY r.seq`, [entityCode]);
  }

  /** The published facts, by code, so a rule naming one that is not answerable
   *  is REPORTED rather than treated as "did not match". */
  private async factKinds(council: string, entityCode: string): Promise<Map<string, string>> {
    const rows = await this.tenant.query<any>(council,
      `SELECT fact_code, value_kind FROM disposal.outcome_fact WHERE entity_code=$1 AND is_active`, [entityCode]);
    return new Map(rows.map((r) => [String(r.fact_code), String(r.value_kind)]));
  }

  /** Rules whose question this record has already answered — asked once, never
   *  asked again. */
  private async answeredRuleIds(council: string, entityCode: string, recordId: string): Promise<Set<string>> {
    const rows = await this.tenant.query<any>(council,
      `SELECT DISTINCT rule_id FROM disposal.outcome_question
        WHERE entity_code=$1 AND record_id=$2 AND answered_at IS NOT NULL`, [entityCode, recordId]);
    return new Set(rows.map((r) => String(r.rule_id)));
  }

  /** `$1` = the register, `$2` = the record id — the FROM of every statement
   *  that touches this file's documents, from the one place both file screens
   *  build it (records/file-documents.sql.ts). */
  private fileSql(e: OutcomeEntity): string {
    const { sql, used } = fileDocumentsCte(e.entityCode);
    if (!used) throw new BadRequestException(`No blob column in LGERP can hold a document for the ${e.label} register.`);
    return `${sql} SELECT d.blob_table, d.blob_column, d.row_id FROM doc d`;
  }

  /** What the file's documents are sentenced under now, grouped by class. */
  private async currentClasses(c: any, entityCode: string, recordId: string) {
    const e = this.entity(entityCode);
    const r = await c.query(
      `WITH f AS (${this.fileSql(e)})
       SELECT s.class_id AS "classId", count(*)::int AS documents
         FROM f
         JOIN disposal.record_sentence s
           ON s.blob_table = f.blob_table AND s.blob_column = f.blob_column AND s.row_id = f.row_id
        WHERE s.state NOT IN ${RESENTENCE_EXCLUDED_STATES}
        GROUP BY s.class_id`, [e.entityCode, recordId]);
    return r.rows;
  }

  /** How a person identifies each record in the queue — one statement per
   *  register, never one per row. */
  private async references(council: string, rows: Array<{ entityCode: string; recordId: string }>) {
    const out = new Map<string, { reference: string | null; summary: string | null }>();
    const byEntity = new Map<string, string[]>();
    for (const r of rows) {
      if (!byEntity.has(r.entityCode)) byEntity.set(r.entityCode, []);
      byEntity.get(r.entityCode)!.push(r.recordId);
    }
    for (const [code, ids] of byEntity) {
      const e = outcomeEntity(code);
      if (!e) continue;
      const found = await this.tenant.query<any>(council, recordRefSql(e), [[...new Set(ids)]]);
      for (const f of found) out.set(`${code}|${f.record_id}`, { reference: f.reference ?? null, summary: f.summary ?? null });
    }
    return out;
  }

  /** The words written onto every sentence the outcome moved. */
  private reasonFor(rule: RuleRow, snapshot: Snapshot, note: string | null, answered: boolean): string {
    const parts = [
      `${classRef(rule.authority, rule.classNo)} — ${rule.label}`,
      rule.reason ?? null,
      answered ? 'Applied because a records officer answered the question this rule asked.' : null,
      snapshot.outcomeDate ? `Outcome date ${snapshot.outcomeDate}.` : null,
      note ?? null,
    ].filter(Boolean);
    return parts.join(' ').slice(0, 1000);
  }

  private applyMessage(result: any, chosen: RuleRow | null): string {
    if (!chosen?.classId) {
      return result.asked.length
        ? `No rule assigns a class yet; ${result.asked.length} question(s) are waiting for a records officer.`
        : 'No outcome rule matched, so this record keeps the class its record type or register is mapped to.';
    }
    const bits = [
      `Filed under ${classRef(chosen.authority, chosen.classNo)} because ${chosen.label.toLowerCase()}`,
      `${result.documentsMoved} document(s) moved`,
    ];
    if (result.heldForReview) {
      bits.push(`${result.heldForReview} held for an outcome review — applying the class would have made them destroyable immediately, `
        + `so the date the period runs from has not been recorded`);
    }
    if (result.asked.length) bits.push(`${result.asked.length} question(s) added to the review queue`);
    return `${bits.join('; ')}.`;
  }
}

interface Snapshot {
  facts: Record<string, any>;
  outcomeDate: string | null;
  reference: string | null;
  summary: string | null;
}

/* ===========================================================================
 * THE EVALUATION — ordered, first match wins, and explainable.
 *
 * A pure function over the rules and the facts, so the explain endpoint and the
 * apply path cannot reach different answers: the trace the officer reads IS the
 * decision that was made, not a reconstruction of it.
 *
 * A COMPARISON AGAINST AN UNKNOWN IS NOT A MATCH. Where the fact has no value —
 * an application with no determination yet — every operator except `is_null` and
 * `not_null` answers false. That is the safe direction and the honest one: "the
 * register does not know" is not "the register said no".
 * ======================================================================== */
export function evaluate(
  rules: RuleRow[], facts: Record<string, any>, kinds: Map<string, string>, answeredRuleIds: Set<string>,
): { trace: TraceEntry[]; sentenceRule: RuleRow | null; questions: RuleRow[] } {
  const trace: TraceEntry[] = [];
  const questions: RuleRow[] = [];
  let sentenceRule: RuleRow | null = null;

  for (const r of rules) {
    // The scan STOPS at the first rule that assigns a class. Rules below it are
    // not evaluated and are shown as such, because "it never got there" and "it
    // did not match" are different things to a person changing the order.
    if (sentenceRule) {
      trace.push({
        ruleId: r.id, seq: r.seq, label: r.label, action: r.action, test: describeTest(r),
        matched: false, decided: false, classRef: classRef(r.authority, r.classNo) || null,
        why: 'Not reached — an earlier rule already decided the class.', problem: null,
      });
      continue;
    }
    const t = testRule(r, facts, kinds);
    const decided = t.matched && r.action === 'sentence' && !!r.classId;
    if (decided) sentenceRule = r;
    if (t.matched && r.action === 'review' && !answeredRuleIds.has(r.id)) questions.push(r);
    trace.push({
      ruleId: r.id, seq: r.seq, label: r.label, action: r.action, test: describeTest(r),
      matched: t.matched, decided,
      classRef: classRef(r.authority, r.classNo) || null,
      why: t.matched && r.action === 'review' && answeredRuleIds.has(r.id)
        ? `${t.why} — already answered, so it is not asked again.`
        : t.why,
      problem: t.problem,
    });
  }
  return { trace, sentenceRule, questions };
}

/** One rule's condition, in the words the screen prints. */
export function describeTest(r: { factCode?: string | null; operator?: string | null; value?: string | null; factLabel?: string | null }): string {
  if (!r.factCode) return 'Everything else';
  const name = r.factLabel || r.factCode;
  switch (r.operator) {
    case 'is_true': return `${name} is true`;
    case 'is_false': return `${name} is false`;
    case 'is_null': return `${name} is not recorded`;
    case 'not_null': return `${name} is recorded`;
    case 'ne': return `${name} is not ${r.value}`;
    case 'in': return `${name} is one of ${r.value}`;
    case 'not_in': return `${name} is none of ${r.value}`;
    case 'gte': return `${name} is ${r.value} or later/greater`;
    case 'lte': return `${name} is ${r.value} or earlier/less`;
    default: return `${name} is ${r.value}`;
  }
}

/** A rule that cannot do what it says, named on the rules screen. */
function ruleProblem(r: any): string | null {
  if (r.factCode && !r.factAnswerable) {
    return `This rule tests "${r.factCode}", which this register cannot answer. It matches nothing until that is corrected.`;
  }
  if (r.action === 'sentence' && !r.classId) {
    return 'This rule assigns no class, so it sentences nothing.';
  }
  if (r.classId && r.isHeading) {
    return `${r.classNo} is a heading — a function or an activity — and carries no retention period, so nothing can be sentenced to it.`;
  }
  if (r.classId && r.classActive === false) {
    return `${r.classNo} has been switched off, so this rule cannot sentence anything until it is switched back on or the rule is pointed elsewhere.`;
  }
  return null;
}

const listOf = (v: string | null) => String(v ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const text = (v: any) => String(v ?? '').trim().toLowerCase();
const isTrue = (v: any) => v === true || text(v) === 'true' || text(v) === 't' || text(v) === '1';

function testRule(
  r: RuleRow, facts: Record<string, any>, kinds: Map<string, string>,
): { matched: boolean; why: string; problem: string | null } {
  if (!r.factCode) return { matched: true, why: 'The catch-all — nothing above it matched.', problem: null };

  const kind = kinds.get(r.factCode);
  if (!kind) {
    return {
      matched: false, problem: `This register cannot answer "${r.factCode}".`,
      why: `Not evaluated: this register does not answer "${r.factCode}", so the rule matches nothing.`,
    };
  }
  const raw = facts?.[r.factCode];
  const known = raw !== null && raw !== undefined && raw !== '';
  const shown = known ? String(raw) : 'not recorded';

  switch (r.operator) {
    case 'is_null':
      return { matched: !known, why: `${r.factCode} is ${shown}.`, problem: null };
    case 'not_null':
      return { matched: known, why: `${r.factCode} is ${shown}.`, problem: null };
    case 'is_true':
      return { matched: known && isTrue(raw), why: `${r.factCode} is ${shown}.`, problem: null };
    case 'is_false':
      return { matched: known && !isTrue(raw), why: `${r.factCode} is ${shown}.`, problem: null };
    default: break;
  }
  if (!known) {
    return { matched: false, why: `${r.factCode} is not recorded, and an unknown is never a match.`, problem: null };
  }
  switch (r.operator) {
    case 'eq': return { matched: text(raw) === text(r.value), why: `${r.factCode} is ${shown}.`, problem: null };
    case 'ne': return { matched: text(raw) !== text(r.value), why: `${r.factCode} is ${shown}.`, problem: null };
    case 'in': return { matched: listOf(r.value).includes(text(raw)), why: `${r.factCode} is ${shown}.`, problem: null };
    case 'not_in': return { matched: !listOf(r.value).includes(text(raw)), why: `${r.factCode} is ${shown}.`, problem: null };
    case 'gte':
    case 'lte': {
      /* ORDERING IS ONLY MEANINGFUL FOR A NUMBER OR A DATE. "approved" is not
       * greater than "refused", and a rule that pretended it was would decide a
       * retention on alphabetical order. Reported rather than guessed. */
      if (kind === 'number') {
        const a = Number(raw); const b = Number(r.value);
        if (!Number.isFinite(a) || !Number.isFinite(b)) {
          return { matched: false, problem: `"${r.value}" is not a number.`, why: `Not evaluated: "${r.value}" is not a number.` };
        }
        return { matched: r.operator === 'gte' ? a >= b : a <= b, why: `${r.factCode} is ${shown}.`, problem: null };
      }
      if (kind === 'date') {
        const a = String(raw).slice(0, 10); const b = String(r.value ?? '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(b)) {
          return { matched: false, problem: `"${r.value}" is not a calendar date (YYYY-MM-DD).`, why: `Not evaluated: "${r.value}" is not a calendar date.` };
        }
        return { matched: r.operator === 'gte' ? a >= b : a <= b, why: `${r.factCode} is ${shown}.`, problem: null };
      }
      return {
        matched: false,
        problem: `"${r.factCode}" is ${kind}, and ${kind} values have no earlier/later ordering.`,
        why: `Not evaluated: ${r.factCode} is ${kind} and cannot be ordered.`,
      };
    }
    default:
      return { matched: false, problem: `Unknown operator "${r.operator}".`, why: `Not evaluated: LGERP does not know the operator "${r.operator}".` };
  }
}
