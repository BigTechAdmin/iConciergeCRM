/* =============================================================================
 * THE FACTS A REGISTER CAN ANSWER ABOUT ONE OF ITS RECORDS.
 *
 * ========================= WHY A VOCABULARY, NOT A QUERY =====================
 *
 * Migration 0232's header says it in full and it is the whole shape of this
 * file: the obvious way to write "refused → FA450-09.06" is a condition a
 * records officer types, and that is arbitrary SQL evaluated against the
 * register on a screen reachable by anybody who can configure records — an
 * injection surface guarding a destruction decision. So each mappable register
 * publishes a FIXED VOCABULARY of facts, a rule names one of them, and code
 * resolves it. A council writes rules out of the facts the product knows how to
 * answer, and cannot write a rule the product cannot answer honestly.
 *
 * ================ THE RULE FOR ADDING A FACT, AND IT IS A HARD ONE ===========
 *
 *      ONLY PUBLISH A FACT THE REGISTER GENUINELY ANSWERS.
 *
 * A fact that is always NULL is WORSE than an absent one. Absent, a council sees
 * that the product cannot answer the question and makes the decision by hand.
 * Published, a council writes a rule on it, the rule matches nothing for ever,
 * the records fall to the catch-all, and every screen shows a configured rule
 * that is doing nothing. Nobody finds that; it looks exactly like a council
 * whose applications are all "other".
 *
 * ==================== WHAT IS DELIBERATELY NOT PUBLISHED =====================
 *
 * SIGNIFICANCE. There is no `is_significant` fact and there must never be one.
 * FA450-09.02 keeps significant applications FOR EVER as State archives, and
 * significance turns on public interest, precedent and heritage — a records
 * judgement, not a field on a form. Safety rule 2. The shipped rule ASKS.
 *
 * ESTIMATED COST. `da_application.estimated_cost` is genuinely held and would be
 * genuinely answerable, and it is left out on purpose: it is the field a
 * significance rule gets built on. "Over five million is significant" is exactly
 * the inference safety rule 2 forbids, it is wrong in both directions — a $40k
 * alteration to a heritage item is significant and a $9m warehouse is not — and
 * the day it is wrong a State archive is destroyed with a confident audit trail
 * behind it. Not publishing the fact is what makes that rule impossible to
 * write, rather than merely discouraged.
 *
 * WHETHER WORKS COMMENCED. It decides whether a consent actually lapses, and
 * LGERP does not hold it. A lapse is therefore something a person records
 * (PlanningService.lapse), never something inferred from `lapse_date` having
 * passed — inferring it would re-sentence every built development in the council
 * from ten years to five.
 *
 * TEMPORARY / MINOR DEVELOPMENT (FA450-09.05). Nothing in the register says a
 * development is temporary or minor. No fact, and therefore no shipped rule: a
 * council that wants 09.05 maps it on the application TYPE, where the decision
 * is knowable at lodgement, which is the right screen for it.
 *
 * ======================== WHY THE LIST IS IN CODE ============================
 *
 * The same reason records/file-parts.ts is: this is where a developer adding a
 * register is already looking, the resolution is SQL that has to be reviewed
 * beside the fact it resolves, and the database copy is a PUBLICATION of it
 * (OutcomeFactService, exactly as FileRegistryService publishes the containment
 * registry). One list, one reader, and a fact cannot exist in the rule editor
 * without code that answers it.
 * ===========================================================================*/

/** What kind of value a fact yields. Mirrors `disposal.outcome_fact.value_kind`
 *  and its CHECK — the rule editor offers a different control for each, and the
 *  evaluator refuses a comparison that cannot mean anything. */
export type FactKind = 'text' | 'boolean' | 'number' | 'date';

export interface OutcomeFact {
  /** The code a rule names. Stable for ever: renaming one silently breaks every
   *  rule a council wrote on it, and a rule that matches nothing is invisible. */
  code: string;
  label: string;
  /** What it MEANS, in the words a records officer would use, including where
   *  the register gets it from. This is printed in the rule editor beside the
   *  fact, because "is_subdivision" is not a definition and a council writing a
   *  twenty-year retention rule is entitled to one. */
  description: string;
  kind: FactKind;
  /**
   * A SQL expression over the record row, which is aliased by the entity's
   * `fromSql` (`r` for the record itself). Interpolated into a SELECT built
   * here, never from anything a user typed — the whole point of the vocabulary.
   */
  expr: string;
  /**
   * A SELECT returning ONE text column: the values this fact can take, where it
   * is a closed set. Read from the council's own catalogue at publication time
   * rather than hard-coded, so a council that renames a status sees the new
   * spelling in the rule editor instead of building a rule on a code that
   * stopped existing. NULL where the set is genuinely open.
   */
  allowedSql?: string | null;
}

export interface OutcomeEntity {
  /**
   * The REGISTER code, never a '_type' code. 0225's header: a typed register's
   * entity_code always ends in '_type' and no register code does, so the two
   * live in one column without ever meaning each other. An outcome is a fact
   * about a RECORD, so it is keyed on the register.
   */
  entityCode: string;
  label: string;
  /** What one of them is called, for the review queue's own sentences. */
  recordLabel: string;
  /** Plural, for the rules screen's own sentences ("…for permits"). */
  recordLabelPlural: string;
  /**
   * WHAT AN EMPTY RULE LIST MEANS FOR THIS REGISTER — the sentence the screen
   * prints when a register has no rules at all.
   *
   * It lives here, beside the facts, because the honest answer is different for
   * each register and the difference is a fact about the AUTHORITY, not about
   * the screen. For planning applications an empty list means somebody has
   * deleted the shipped rules and every application is now filed at lodgement.
   * For permits it means nothing is wrong: FA450 does not class permits by
   * outcome, so LGERP ships none.
   *
   * A screen that printed one generic "no rules yet" for both would tell a
   * records manager that their permits are misconfigured when they are not, and
   * that their planning register is fine when it is not.
   */
  noRulesNote: string;
  /** Where a records officer goes to see the record itself. */
  screen: string;
  /** The module view permission that also opens the record's outcome, beside
   *  `disposal.view` — the same shape RecordDisposalController uses. */
  permissionModule: string | null;
  /**
   * FROM + JOINs, with the record aliased `r` and NO predicate — the caller
   * appends it, because two callers need two different ones: one record for an
   * evaluation, and `= ANY(...)` for the review queue, which must not make one
   * round trip per row it draws.
   */
  fromSql: string;
  /** How a person identifies this record — 'DA-2026/0001'. */
  referenceExpr: string;
  /** One line of context under it. Staff-facing only; see the header of
   *  outcome-sentencing.service.ts on why none of this is resident-facing. */
  summaryExpr: string;
  /**
   * THE DATE THE OUTCOME TOOK EFFECT, and the one the outcome class's retention
   * period runs from.
   *
   * This is the fact that makes safety rule 1 necessary rather than theoretical.
   * FA450-09.06 is "destroy 7 years after the Completed Date"; the Completed
   * Date of a refused application is the date it was refused, and the register
   * knows it. Supplying it is what turns a re-sentence into a real retention
   * instead of a record that waits for somebody to type a date it already has.
   * It is also what makes determining a 2009 application in 2026 produce a due
   * date in 2016 — which is the thing safety rule 1 refuses to act on.
   */
  outcomeDateExpr: string;
  facts: OutcomeFact[];
}

/* ---------------------------------------------------------------------------
 * PLANNING APPLICATIONS — the register FA450 classes by outcome, and the reason
 * this package exists.
 *
 * DA, CDC, CC, OC, Subdivision Certificate, s68 and s4.55 modifications are ONE
 * register with one set of outcomes, so complying development is covered by the
 * same facts and the same rules as a development application. That is not a
 * convenience: FA450-09.06 says "refused, withdrawn, cancelled or abandoned
 * applications", not "refused development applications".
 * ------------------------------------------------------------------------- */
const PLANNING: OutcomeEntity = {
  entityCode: 'planning_application',
  label: 'Planning applications',
  recordLabel: 'application',
  recordLabelPlural: 'planning applications',
  noRulesNote:
    'There are no outcome rules for planning applications, so every application keeps the class its record type is '
    + 'mapped to at lodgement — a subdivision for ten years instead of twenty, and a significant application destroyed '
    + 'at ten years rather than kept for ever as a State archive. LGERP ships rules for this register from FA450, so an '
    + 'empty list here means they have been removed.',
  screen: 'Planning → Applications',
  permissionModule: 'planning',
  fromSql: `property.da_application r
              LEFT JOIN property.da_application_type t ON t.id = r.type_id
              LEFT JOIN property.da_status st ON st.id = r.status_id`,
  referenceExpr: `r.application_number`,
  summaryExpr: `COALESCE(NULLIF(t.name, ''), 'Application')
                || COALESCE(' · ' || NULLIF(st.name, ''), '')`,
  // A lapsed consent's period runs from the day the consent ceased, not from the
  // day it was approved. Everything else runs from the determination.
  outcomeDateExpr: `CASE WHEN st.code = 'lapsed' THEN COALESCE(r.lapse_date, r.determination_date)
                         ELSE r.determination_date END`,
  facts: [
    {
      code: 'determination', kind: 'text',
      label: 'Determination',
      description: 'What the application was determined as. Set by the determination and the withdrawal actions; empty until the application is determined.',
      expr: `NULLIF(r.determination, '')`,
      // The four values PlanningService can write. A static list rather than a
      // catalogue read because these are the code's own outcomes, not a table a
      // council edits — offering a council a fifth would be offering a rule that
      // matches nothing.
      allowedSql: `SELECT unnest(ARRAY['approved','refused','deferred','withdrawn'])`,
    },
    {
      code: 'status', kind: 'text',
      label: 'Application status',
      description: 'The status the application is in now, from your council’s own application status catalogue.',
      expr: `st.code`,
      allowedSql: `SELECT code FROM property.da_status WHERE is_active ORDER BY sort_order, code`,
    },
    {
      code: 'is_determined', kind: 'boolean',
      label: 'Has been determined',
      description: 'True once the application has a determination date — approved, refused, deferred or withdrawn. False while it is still being assessed.',
      expr: `(r.determination_date IS NOT NULL)`,
    },
    {
      code: 'is_subdivision', kind: 'boolean',
      label: 'Is a subdivision',
      description:
        'True when the application is for a subdivision: its type is in the subdivision category, or the application itself is categorised as one, '
        + 'or it proposes two or more lots. FA450-09.04 keeps approved subdivision applications for twenty years rather than ten, '
        + 'because the lot layout they created outlives the file.',
      // Three sources because a council uses whichever it has: the SC type, the
      // free-text category on the application, and the lot count that a
      // subdivision DA always carries. A DA proposing lots is a subdivision
      // whatever it was typed as, and typing is what a busy counter gets wrong.
      expr: `(lower(COALESCE(t.category, '')) = 'subdivision'
              OR lower(COALESCE(r.category, '')) = 'subdivision'
              OR COALESCE(r.number_of_lots, 0) >= 2)`,
    },
    {
      code: 'is_lapsed', kind: 'boolean',
      label: 'Consent has lapsed',
      description:
        'True when the consent has been recorded as lapsed. LGERP does not know whether works commenced, so a lapse date that has simply passed is NOT '
        + 'treated as a lapse — a built development would otherwise drop from ten years to five on its fifth birthday.',
      expr: `(st.code = 'lapsed')`,
    },
    {
      code: 'application_type', kind: 'text',
      label: 'Application type',
      description: 'The type the application was lodged as, from your council’s own application type catalogue (DA, CDC, CC, OC, SC, s68, s4.55).',
      expr: `t.code`,
      allowedSql: `SELECT code FROM property.da_application_type WHERE is_active ORDER BY sort_order, code`,
    },
    {
      code: 'application_category', kind: 'text',
      label: 'Application category',
      description: 'The broad category of the application type — development, complying, construction, occupation, subdivision, approval, modification.',
      expr: `COALESCE(NULLIF(r.category, ''), t.category)`,
      allowedSql: `SELECT DISTINCT category FROM property.da_application_type WHERE is_active AND COALESCE(category,'') <> '' ORDER BY 1`,
    },
    {
      code: 'number_of_lots', kind: 'number',
      label: 'Number of lots',
      description: 'The number of lots the application proposes. Empty on an application that is not a subdivision, which is a meaningful absence rather than a zero.',
      expr: `r.number_of_lots`,
    },
    {
      code: 'outcome_date', kind: 'date',
      label: 'Date of the outcome',
      description:
        'The date the outcome took effect — the determination date, or for a lapsed consent the date the consent ceased. '
        + 'This is the date the outcome class’s retention period runs from.',
      expr: `CASE WHEN st.code = 'lapsed' THEN COALESCE(r.lapse_date, r.determination_date)
                  ELSE r.determination_date END`,
    },
  ],
};

/* ---------------------------------------------------------------------------
 * PERMITS AND APPROVALS — the same shape, and no shipped rules.
 *
 * A permit is refused, cancelled, issued or expires, exactly as an application
 * is determined, and a council that classes its permits by outcome has the same
 * problem. The FACTS ship, because the register genuinely answers them; the
 * RULES do not, because FA450 does not class permits by outcome the way it
 * classes development applications and inventing a rule set here would be
 * putting words into a records manager's mouth on a screen that decides
 * destructions. The vocabulary is here the day a council wants it.
 * ------------------------------------------------------------------------- */
const PERMIT: OutcomeEntity = {
  entityCode: 'permit',
  label: 'Permits and approvals',
  recordLabel: 'permit',
  recordLabelPlural: 'permits',
  /* THE HONEST STATEMENT, and it is not "nothing is configured yet". FA450 does
     not class permits by outcome the way it classes development applications,
     so LGERP ships no permit rules on purpose — see the block above. A council
     that reads its own authority differently writes its own here. */
  noRulesNote:
    'No rules ship for permits, and that is deliberate rather than unfinished: FA450 does not class permits by their '
    + 'outcome the way it classes development applications, so LGERP has nothing to ship without putting words into a '
    + 'records manager’s mouth on a screen that decides destructions. Every permit therefore keeps the class its permit '
    + 'type is mapped to on Administration → Records Mapping, which is a complete and defensible answer. The facts a '
    + 'permit answers ARE published, so if your council does class permits by outcome you can write the rules here.',
  screen: 'Permits → Permits',
  permissionModule: 'permits',
  fromSql: `property.permit r
              LEFT JOIN property.permit_type t ON t.id = r.permit_type_id`,
  referenceExpr: `r.permit_number`,
  summaryExpr: `COALESCE(NULLIF(t.name, ''), 'Permit') || ' · ' || r.status`,
  outcomeDateExpr: `CASE WHEN r.status = 'expired' THEN COALESCE(r.expiry_date, r.decision_date)
                         ELSE COALESCE(r.decision_date, r.issued_date) END`,
  facts: [
    {
      code: 'status', kind: 'text',
      label: 'Permit status',
      description: 'The status the permit is in now.',
      expr: `r.status`,
      // The states property.permit's own CHECK constraint allows, read from the
      // catalogue rather than retyped, so the list cannot fall behind it.
      allowedSql: `SELECT unnest(ARRAY['draft','lodged','under_review','approved','issued','active','expired','cancelled','refused'])`,
    },
    {
      code: 'permit_type', kind: 'text',
      label: 'Permit type',
      description: 'The type the permit was lodged as, from your council’s own permit type catalogue.',
      expr: `t.code`,
      allowedSql: `SELECT code FROM property.permit_type WHERE is_active ORDER BY sort_order, code`,
    },
    {
      code: 'permit_category', kind: 'text',
      label: 'Permit category',
      description: 'The broad category of the permit type.',
      expr: `t.category`,
      allowedSql: `SELECT DISTINCT category FROM property.permit_type WHERE is_active AND COALESCE(category,'') <> '' ORDER BY 1`,
    },
    {
      code: 'outcome_date', kind: 'date',
      label: 'Date of the outcome',
      description: 'The date the permit was decided, or for an expired permit the date it expired. The date an outcome class’s retention period runs from.',
      expr: `CASE WHEN r.status = 'expired' THEN COALESCE(r.expiry_date, r.decision_date)
                  ELSE COALESCE(r.decision_date, r.issued_date) END`,
    },
  ],
};

/** Every register that can answer facts about its own records. */
export const OUTCOME_ENTITIES: OutcomeEntity[] = [PLANNING, PERMIT];

export function outcomeEntity(entityCode: string): OutcomeEntity | null {
  const code = String(entityCode ?? '').trim().toLowerCase();
  return OUTCOME_ENTITIES.find((e) => e.entityCode === code) ?? null;
}

/**
 * The one SELECT that resolves every fact for one record.
 *
 * Built from the registry above and NOTHING else — no fragment of it comes from
 * a rule, a request body or a column a council typed. That is the property the
 * whole design turns on: a rule names a fact CODE, and the code decides what SQL
 * runs.
 *
 * Returns one row: `facts` (a jsonb object keyed by fact code), the outcome
 * date, and how a person identifies the record. No row at all means the record
 * does not exist, which is different from a record whose facts are all empty.
 */
export function factSql(entity: OutcomeEntity): string {
  const pairs = entity.facts
    .map((f) => `'${f.code}', to_jsonb((${f.expr}))`)
    .join(',\n           ');
  return `
    SELECT r.id AS record_id,
           jsonb_build_object(
           ${pairs}) AS facts,
           (${entity.outcomeDateExpr})::date AS outcome_date,
           (${entity.referenceExpr})::text   AS reference,
           (${entity.summaryExpr})::text     AS summary
      FROM ${entity.fromSql}
     WHERE r.id = $1::uuid`;
}

/**
 * How a person identifies a batch of these records, for the review queue.
 *
 * The same two expressions as `factSql` over `= ANY(...)`, so the queue draws a
 * hundred rows in one statement rather than a hundred. Nothing resident-facing
 * is selected and none of this reaches a portal route — see the header of
 * outcome-sentencing.service.ts.
 */
export function recordRefSql(entity: OutcomeEntity): string {
  return `
    SELECT r.id                             AS record_id,
           (${entity.referenceExpr})::text  AS reference,
           (${entity.summaryExpr})::text    AS summary
      FROM ${entity.fromSql}
     WHERE r.id = ANY($1::uuid[])`;
}
