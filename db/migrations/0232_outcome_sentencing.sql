-- =============================================================================
-- 0232_outcome_sentencing.sql
--
-- THE CLASS FOLLOWS THE OUTCOME, NOT THE TYPE.
--
-- Mapping a record TYPE to a class (0219, 0222, 0225) answers "where does this
-- kind of thing file", and for most registers that is the whole answer. For
-- development applications it is not, and FA450 says so plainly — it classes
-- them by what HAPPENED to them, not by what they were when they arrived:
--
--   450.09.02  Significant applications            required as State archives
--   450.09.03  Other applications                  destroy 10y after Disposal Date
--   450.09.04  Approved subdivision applications   destroy 20y after Completed Date
--   450.09.05  Approved temporary / minor          destroy  7y
--   450.09.06  Refused, withdrawn, cancelled       destroy  7y
--   450.09.07  Lapsed consents                     destroy  5y
--
-- A DA's class is therefore NOT KNOWABLE WHEN IT IS LODGED. The type mapping
-- gives every application of a type the same class, which is right on the day it
-- is lodged and wrong for every subdivision (10 years instead of 20), every
-- refusal, and — the one that matters — every significant application, which
-- must be kept for ever as a State archive and would otherwise be destroyed at
-- ten years by a system that believed it was doing the right thing.
--
-- So: the type mapping is the sentence at LODGEMENT, and an outcome rule
-- re-sentences the record when the outcome is known.
--
-- -----------------------------------------------------------------------------
-- THE THREE SAFETY RULES, AND WHY EACH ONE IS HERE
-- -----------------------------------------------------------------------------
-- 1. A RULE CANNOT MAKE SOMETHING DESTROYABLE TODAY. If applying the outcome
--    class would put the record's due date in the past or within the review
--    window, it is NOT quietly made due — it is sentenced and flagged for a
--    person. Determining a 2009 application in 2026 must never mean that
--    pressing "Determine" hands its file to the next disposal run. This is the
--    rule that makes automatic re-sentencing safe to switch on at all.
--
-- 2. A JUDGEMENT IS NEVER GUESSED. "Significant" is a records decision, not a
--    field on a form: it turns on public interest, precedent and heritage, and
--    getting it wrong destroys a State archive. A rule may therefore ASK
--    (action 'review') as well as decide (action 'sentence'), and the shipped
--    rules ask for significance rather than inferring it from a cost threshold
--    or an approval flag.
--
-- 3. A HAND-MADE SENTENCE IS NEVER OVERWRITTEN. `trg_sentence_keep_manual`
--    (0225) already refuses that for mapping changes; outcome rules run through
--    the same path and inherit it.
--
-- -----------------------------------------------------------------------------
-- WHY FACTS ARE A VOCABULARY AND NOT A QUERY
-- -----------------------------------------------------------------------------
-- The obvious shape for "refused → 450.09.06" is a condition a records officer
-- types. That would be arbitrary SQL evaluated against the register on a screen
-- reachable by anyone who can configure records, which is an injection surface
-- guarding a destruction decision — the two worst properties to combine.
--
-- Instead each mappable register publishes a fixed VOCABULARY of facts about
-- one of its records (`disposal.outcome_fact`), a rule names one of them, and
-- code resolves it. A council writes rules out of the facts the product knows
-- how to answer, and cannot write a rule the product cannot answer honestly.
--
-- Additive and idempotent.
-- =============================================================================

-- --- 1. The facts a register can answer about one of its records -------------
CREATE TABLE IF NOT EXISTS disposal.outcome_fact (
  entity_code text NOT NULL,
  fact_code   text NOT NULL,
  label       text NOT NULL,
  description text,
  /** What kind of value it yields, so the rule editor can offer the right
   *  control and refuse a comparison that cannot mean anything. */
  value_kind  text NOT NULL DEFAULT 'text',
  /** The values it can take, where it is a closed set — so a rule is built by
   *  choosing, not by typing a string that silently matches nothing for ever. */
  allowed_values text[],
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_code, fact_code),
  CONSTRAINT outcome_fact_kind_chk CHECK (value_kind IN ('text','boolean','number','date'))
);

-- --- 2. The rules ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS disposal.outcome_rule (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_code  text NOT NULL,
  /** First match wins, so order is meaning. A council that puts "approved" above
   *  "approved subdivision" gets the wrong class and no error, which is why the
   *  editor must show the order and the evaluation must be explainable. */
  seq          int NOT NULL,
  label        text NOT NULL,
  fact_code    text,
  operator     text,
  value        text,
  /**
   * 'sentence' assigns `class_id`. 'review' assigns nothing and puts the record
   * in front of a person with `question`. See safety rule 2: significance is
   * asked, never inferred.
   */
  action       text NOT NULL DEFAULT 'sentence',
  class_id     uuid REFERENCES disposal.class(id) ON DELETE SET NULL,
  question     text,
  /** Shown on the record and written onto the sentence, so "why is this file
   *  kept for twenty years" has an answer that is not archaeology. */
  reason       text,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outcome_rule_action_chk CHECK (action IN ('sentence','review')),
  CONSTRAINT outcome_rule_operator_chk CHECK (
    operator IS NULL OR operator IN ('eq','ne','in','not_in','is_true','is_false','is_null','not_null','gte','lte')),
  -- A 'sentence' rule must name a class; a 'review' rule must ask something.
  -- Either way a rule that does nothing is a rule that reads like a decision.
  CONSTRAINT outcome_rule_complete_chk CHECK (
    (action = 'sentence' AND class_id IS NOT NULL)
    OR (action = 'review' AND question IS NOT NULL AND btrim(question) <> '')),
  -- A rule with no fact is the catch-all and must be last; one with a fact needs
  -- an operator to mean anything.
  CONSTRAINT outcome_rule_fact_chk CHECK (
    (fact_code IS NULL AND operator IS NULL) OR (fact_code IS NOT NULL AND operator IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_outcome_rule_seq ON disposal.outcome_rule (entity_code, seq);
-- TWO PARTIAL UNIQUE INDEXES, not one composite: at most ONE catch-all per
-- entity, and NULL does not collide with itself, so `UNIQUE (entity_code,
-- fact_code)` would happily accept fifteen catch-alls and the winner would be
-- whichever the planner returned first.
CREATE UNIQUE INDEX IF NOT EXISTS uq_outcome_rule_catchall
    ON disposal.outcome_rule (entity_code) WHERE fact_code IS NULL AND is_active;
CREATE INDEX IF NOT EXISTS idx_outcome_rule_entity
    ON disposal.outcome_rule (entity_code, seq) WHERE is_active;

-- --- 3. What an outcome re-sentence did, and why ----------------------------
ALTER TABLE disposal.record_sentence
  /** Which rule put it here, and the words to show a person. NULL for a sentence
   *  that came from a type or register mapping. */
  ADD COLUMN IF NOT EXISTS outcome_rule_id uuid REFERENCES disposal.outcome_rule(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sentence_reason text,
  /**
   * SAFETY RULE 1, MADE VISIBLE. Set when an outcome class would have made this
   * record due immediately. The record IS sentenced correctly — the class is the
   * class — but it is held out of the due list until a person has looked at it,
   * because "we determined a seventeen-year-old application this morning and the
   * file is now destroyable" is a sentence no council should meet by accident.
   */
  ADD COLUMN IF NOT EXISTS awaiting_outcome_review boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS outcome_review_note text;

CREATE INDEX IF NOT EXISTS idx_sentence_outcome_review
    ON disposal.record_sentence (blob_table, row_id) WHERE awaiting_outcome_review;

COMMENT ON TABLE disposal.outcome_rule IS
  'Re-sentences a record when its outcome is known, because FA450 classes development applications by what happened to them, not by what they were when lodged. Ordered, first match wins. A rule may ask rather than decide: significance is a records judgement and destroying a State archive is not recoverable.';
COMMENT ON COLUMN disposal.record_sentence.awaiting_outcome_review IS
  'The outcome class would have made this record due immediately. It is sentenced correctly but held out of the due list until a person looks — determining an old application must never hand its file straight to the next disposal run.';
COMMENT ON TABLE disposal.outcome_fact IS
  'The fixed vocabulary of facts a register can answer about one of its records. Rules are built by choosing from these rather than by typing a condition — an arbitrary query evaluated on a screen that decides destructions is the worst pair of properties available.';
