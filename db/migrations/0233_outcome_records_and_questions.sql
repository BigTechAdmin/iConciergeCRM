-- =============================================================================
-- 0233_outcome_records_and_questions.sql
--
-- WHERE THE OUTCOME DECISION IS KEPT, AND HOW A DOCUMENT FINDS IT.
--
-- 0232 gave the vocabulary (`disposal.outcome_fact`), the rules
-- (`disposal.outcome_rule`) and the four columns that record what an outcome
-- re-sentence did to one stored file. What it deliberately did not answer is the
-- question that makes the feature survive the afternoon it runs:
--
--      A DA is refused today. Its file moves to FA450-09.06. Next Tuesday
--      somebody attaches the refusal letter. WHAT SENTENCES THAT DOCUMENT?
--
-- Without a record of the decision, nothing does — `disposal.class_for_record`
-- would resolve the new file through the TYPE mapping, which is the lodgement
-- class, and the council would end up with a refused application whose file is
-- half at 09.06 and half at 09.03. Half a file sentenced two ways is worse than
-- either answer alone: the destruction run takes the short half and leaves the
-- rest, and the file is neither kept nor destroyed.
--
-- So the outcome decision is stored ON THE BUSINESS RECORD — one row per
-- application, per permit — and `class_for_record` consults it FIRST. The class
-- then follows the outcome for every document on that file, including the ones
-- that do not exist yet. That is the whole sentence this package is named after,
-- expressed as a precedence:
--
--   0. THE OUTCOME of the record this file belongs to     <-- new, and first
--   1. the mapping on the record's own TYPE               (class_for_type)
--   2. the mapping on its REGISTER                        (class_for_register)
--   3. the classification map                             (record_class_map)
--   4. nothing, and the document is COUNTED as unmapped
--
-- 0 beats 1 because 1 is the answer to "what kind of thing is this", which was
-- the right question on the day it was lodged and is the wrong one afterwards.
-- An outcome row only exists where a rule actually matched, so every register
-- with no outcome rules resolves exactly as it did before this migration.
--
-- -----------------------------------------------------------------------------
-- WHY QUESTIONS ARE ROWS AND NOT A FLAG
-- -----------------------------------------------------------------------------
-- Safety rule 2 says a judgement is never guessed: a rule may ASK. An ask has to
-- survive being unanswered for a year, has to say WHICH rule asked it (so the
-- answer applies the right class), has to be answerable "no" without being asked
-- again next week, and has to be capable of being asked more than once about one
-- record by more than one rule. That is a row, with a partial unique index over
-- the OPEN ones so a nightly re-evaluation cannot pile up four copies of
-- "is this application significant?" against one file.
--
-- Additive and idempotent. Nothing here is dropped and `class_for_record` is
-- CREATE OR REPLACE — migrations are forward-only and tracked by filename, so
-- editing 0225's copy would leave every database that already has it running
-- the old function for ever while a fresh install got the new one.
-- =============================================================================

-- --- 1. THE OUTCOME DECISION, ON THE BUSINESS RECORD -------------------------
/**
 * One row per record whose outcome has decided its class.
 *
 * `entity_code` is the REGISTER — 'planning_application', 'permit' — and never a
 * '_type' code. Those two shapes are already spoken for (0225's header: a typed
 * register's entity_code always ends in '_type' and no register code does), and
 * a collision would make one register's outcome silently govern another's files.
 *
 * `class_id` may be NULL, which is a real and useful state: the rules were
 * evaluated, nothing with a class matched, and a question is outstanding. The
 * row is still worth keeping because it carries the facts as they were and the
 * evidence that the evaluation happened at all.
 *
 * `facts` is the fact set AT THE MOMENT OF THE DECISION, stored rather than
 * recomputed. A council asked in 2031 why this file is kept for twenty years
 * needs the answer "because on 4 September 2026 it was an approved subdivision",
 * not today's answer to the same query — the application may have been amended,
 * the type renamed, the status catalogue reworked. Provenance is not derivable.
 */
CREATE TABLE IF NOT EXISTS disposal.record_outcome (
  entity_code   text NOT NULL,
  record_id     uuid NOT NULL,
  /** The rule that decided. NULL where a person answered a question directly
   *  and there was no sentencing rule in play. */
  rule_id       uuid REFERENCES disposal.outcome_rule(id) ON DELETE SET NULL,
  class_id      uuid REFERENCES disposal.class(id) ON DELETE SET NULL,
  /** The words shown on the record and written onto every sentence it moved, so
   *  "why is this file kept for twenty years" is answered on the screen rather
   *  than by archaeology through an audit log. */
  reason        text,
  facts         jsonb NOT NULL DEFAULT '{}'::jsonb,
  /** How many stored files this decision actually moved, the last time it ran.
   *  Zero is ordinary — a determined application with no documents yet — and is
   *  not an error; it is the number that makes the panel's sentence honest. */
  documents_moved int NOT NULL DEFAULT 0,
  decided_at    timestamptz NOT NULL DEFAULT now(),
  /** NULL where the rules decided on their own; a user id where a person
   *  answered a question. "The rules did it" and "a records officer decided"
   *  are not the same evidence at audit — the same distinction 0215 draws with
   *  sentence_source. */
  decided_by    uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_code, record_id)
);
CREATE INDEX IF NOT EXISTS idx_record_outcome_rule ON disposal.record_outcome (rule_id);
CREATE INDEX IF NOT EXISTS idx_record_outcome_class ON disposal.record_outcome (class_id);

COMMENT ON TABLE disposal.record_outcome IS
  'What one business record''s OUTCOME sentenced it as, so that a document attached to the file after the determination inherits the outcome class rather than the lodgement class. Half a file sentenced two ways is worse than either answer alone.';

-- --- 2. THE QUESTIONS A RULE ASKED -------------------------------------------
/**
 * SAFETY RULE 2, AS A WORK LIST.
 *
 * "Significant" turns on public interest, precedent and heritage. There is no
 * column for it and there should not be one: a cost threshold or an approval
 * flag standing in for it destroys a State archive on the day it guesses wrong,
 * silently, ten years later. So the rule asks, and the ask lives here until
 * somebody answers.
 *
 * `answer` is 'yes' or 'no' and both are decisions:
 *   yes  applies the asking rule's class (for significance, a permanent
 *        retention — which can only ever lengthen what the record already has);
 *   no   is recorded so the question is not asked again, and the record keeps
 *        whatever the sentencing rules already gave it.
 */
CREATE TABLE IF NOT EXISTS disposal.outcome_question (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_code  text NOT NULL,
  record_id    uuid NOT NULL,
  rule_id      uuid NOT NULL REFERENCES disposal.outcome_rule(id) ON DELETE CASCADE,
  /** Copied from the rule at the moment of asking. A rule reworded next year
   *  must not silently change the question a person already answered. */
  question     text NOT NULL,
  asked_at     timestamptz NOT NULL DEFAULT now(),
  answered_at  timestamptz,
  answered_by  uuid REFERENCES platform.app_user(id) ON DELETE SET NULL,
  answer       text,
  note         text,
  CONSTRAINT outcome_question_answer_chk CHECK (answer IS NULL OR answer IN ('yes','no')),
  -- An answered question has an answer and a time; an open one has neither.
  -- Half-answered is a queue item a person cannot clear and cannot see the
  -- decision behind.
  CONSTRAINT outcome_question_answered_chk CHECK (
    (answered_at IS NULL AND answer IS NULL) OR (answered_at IS NOT NULL AND answer IS NOT NULL))
);
-- TWO PARTIAL UNIQUE INDEXES RATHER THAN ONE COMPOSITE UNIQUE, for the reason
-- 0219 and 0232 give: in PostgreSQL NULL does not collide with itself, so
-- `UNIQUE (entity_code, record_id, rule_id, answered_at)` would accept any
-- number of OPEN questions — every re-evaluation adding another copy of "is this
-- application significant?" to the queue until nobody trusts the queue. The
-- ANSWERED ones are deliberately not unique: a council that reopens a decision
-- keeps both answers, and the history is the evidence.
CREATE UNIQUE INDEX IF NOT EXISTS uq_outcome_question_open
    ON disposal.outcome_question (entity_code, record_id, rule_id) WHERE answered_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_outcome_question_answered
    ON disposal.outcome_question (entity_code, record_id, rule_id, answered_at) WHERE answered_at IS NOT NULL;
-- The review queue's own query: everything still open, oldest first.
CREATE INDEX IF NOT EXISTS idx_outcome_question_queue
    ON disposal.outcome_question (asked_at) WHERE answered_at IS NULL;

COMMENT ON TABLE disposal.outcome_question IS
  'What an outcome rule ASKED rather than decided. Significance is a records judgement — public interest, precedent, heritage — and inferring it from a cost threshold destroys a State archive on the day the guess is wrong. The ask waits here until a person answers it.';

-- --- 3. WHICH BUSINESS RECORD A STORED FILE BELONGS TO ------------------------
/**
 * (register, record id) for one blob row — the identity `record_outcome` is
 * keyed on.
 *
 * `disposal.record_type_of` (0227) already answers "which register, and which
 * record TYPE" and throws the record's ID away, because a type mapping does not
 * need it. An outcome decision is about ONE record, so it does.
 *
 * The arms are 0227's arms, in the same order, with the same mutual exclusivity
 * and the same single walk through `records.file_of` for `property.attachment`:
 * a referral response, a submission, an inspection report and a served notice
 * all resolve UP to the development application, so the whole file follows the
 * outcome and not just the documents that happened to be attached to the
 * application row itself. That is the same property 0227 exists for, and writing
 * a second, shorter walk here is how the Records tab and the outcome would come
 * to disagree about what is on a file.
 */
CREATE OR REPLACE FUNCTION disposal.file_record_of(p_blob_table text, p_row_id uuid)
RETURNS TABLE (entity_code text, record_id uuid)
LANGUAGE sql STABLE AS $$
  WITH att AS (
    SELECT f.file_entity, f.file_record_id
      FROM property.attachment a
      CROSS JOIN LATERAL records.file_of(a.entity_code::text, a.record_id) f
     WHERE p_blob_table = 'property.attachment' AND a.id = p_row_id
  )
  SELECT 'service_request'::text, s.id
    FROM property.sr_attachment a
    JOIN property.service_request s ON s.id = a.request_id
   WHERE p_blob_table = 'property.sr_attachment' AND a.id = p_row_id
  UNION ALL
  SELECT att.file_entity, att.file_record_id FROM att
  UNION ALL
  SELECT disposal.normalise_register(h.entity_code::text), h.record_id
    FROM property.hr_document h
   WHERE p_blob_table = 'property.hr_document' AND h.id = p_row_id
  UNION ALL
  SELECT 'waste_booking', wb.id
    FROM property.waste_attachment wa
    JOIN property.waste_booking wb ON wb.id = wa.booking_id
   WHERE p_blob_table = 'property.waste_attachment' AND wa.id = p_row_id
  UNION ALL
  SELECT 'knowledge_base', k.article_id
    FROM property.kb_attachment k
   WHERE p_blob_table = 'property.kb_attachment' AND k.id = p_row_id
  UNION ALL
  SELECT 'venue_booking', v.id
    FROM property.venue_booking v
   WHERE p_blob_table = 'property.venue_booking' AND v.id = p_row_id
  LIMIT 1
$$;

COMMENT ON FUNCTION disposal.file_record_of(text, uuid) IS
  'The business record a stored file belongs to, by id — the same walk disposal.record_type_of makes, keeping the record rather than only its type, so an outcome decision recorded against a development application reaches every document on its file.';

-- --- 4. THE PRECEDENCE, WITH THE OUTCOME AT THE TOP ---------------------------
/**
 * Identical to 0225's function with ONE arm added in front of it, and everything
 * else — including the reasons — left exactly as 0225 wrote them.
 *
 * WHY THE HEADING AND is_active FILTER IS INSIDE EACH ARM AND NOT AFTER THE
 * COALESCE. 429 of the 1,472 loaded classifications resolve to a class that is a
 * HEADING — a function or an activity in the authority's tree, carrying no
 * period and authorising nothing (0220 puts a trigger on record_sentence to
 * refuse one). If the filter came after the COALESCE, a mapping pointed at a
 * heading would resolve to a class id, be refused downstream, and the document
 * would come out UNSENTENCED with a perfectly good fallback sitting unused.
 * Filtered inside the arm, the same document falls through to the next rule and
 * is sentenced under something the council did choose.
 *
 * The new arm obeys the same discipline: an outcome pointed at a withdrawn class
 * falls through to the type mapping rather than leaving the file sentenced by
 * nothing. That is the safe direction — the record keeps a class somebody chose,
 * and the withdrawn class is visible on the Disposal Authorities screen.
 */
CREATE OR REPLACE FUNCTION disposal.class_for_record(
  p_blob_table text, p_row_id uuid, p_register text, p_document_type text)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    -- 0. WHAT HAPPENED TO THE RECORD THIS FILE IS ON. FA450 classes development
    --    applications by their outcome — refused, approved subdivision, lapsed,
    --    significant — and none of those is knowable when the application is
    --    lodged. Where an outcome rule has decided, that decision governs the
    --    whole file, including a document attached long afterwards. Where no
    --    rule has run, this arm returns nothing and the register behaves exactly
    --    as it did before outcome sentencing existed.
    (SELECT c.id
       FROM disposal.file_record_of(p_blob_table, p_row_id) fr
       JOIN disposal.record_outcome ro
         ON ro.entity_code = fr.entity_code AND ro.record_id = fr.record_id
       JOIN disposal.class c ON c.id = ro.class_id
      WHERE c.is_active AND NOT c.is_heading),
    -- 1 and 2. What this council decided about this KIND OF RECORD: the type's
    -- own mapping first, then the mapping on its register.
    (SELECT c.id
       FROM disposal.record_type_of(p_blob_table, p_row_id) rt
       JOIN disposal.class c
         ON c.id = COALESCE(disposal.class_for_type(rt.entity_code, rt.type_key),
                            disposal.class_for_register(rt.entity_code))
      WHERE c.is_active AND NOT c.is_heading),
    -- 2 (again). The register on the document's own description, for a row no
    -- arm of record_type_of recognises.
    (SELECT c.id
       FROM disposal.class c
      WHERE c.id = disposal.class_for_register(p_register)
        AND c.is_active AND NOT c.is_heading),
    -- 3. The classification map: the typed row for this document type, then the
    --    register's default. Identical to the chain the classification itself
    --    uses (record-metadata.service.ts), because a document must not be
    --    DESCRIBED under one mapping and SENTENCED under another.
    (SELECT cm.disposal_class_id
       FROM platform.record_class_map cm
      WHERE cm.is_active
        AND lower(cm.register_code) = lower(p_register)
        AND (cm.document_type IS NULL OR lower(cm.document_type) = lower(p_document_type))
      ORDER BY (cm.document_type IS NOT NULL) DESC
      LIMIT 1))
$$;

COMMENT ON FUNCTION disposal.class_for_record(text, uuid, text, text) IS
  'What one stored file is sentenced under: what HAPPENED to the record it is on, then the mapping on that record''s type, then the mapping on its register, then the register''s classification map, then nothing — and "nothing" is counted as unmapped rather than guessed at.';

-- --- 5. A SHIPPED RULE IS A STARTING POINT, NOT A DECISION -------------------
/**
 * The same posture as the classification map and the register/authority
 * affinity (seed 0099): LGERP ships an opinion so a council is not staring at an
 * empty screen, and the opinion is MARKED as one.
 *
 * This matters more here than anywhere else in the module. A shipped mapping
 * that nobody checked files a document in the wrong place; a shipped OUTCOME
 * rule that nobody checked decides how long a development file is kept and,
 * through the catch-all, what happens to every application the rules above it
 * did not name. A records manager has to be able to see, at a glance, which of
 * these rules their council has actually looked at.
 *
 * `is_shipped` never changes: it says where the rule came from. `confirmed_at`
 * is the council's own act, and stays NULL until somebody with the authority to
 * decide says the rule is right for this council. Nothing is enforced by it —
 * an unconfirmed rule still runs, because a council that has not got to this
 * screen yet is far better off with FA450's own classes than with every
 * application filed as "other" — but the screen says so, and so does the
 * record's own panel.
 */
ALTER TABLE disposal.outcome_rule
  ADD COLUMN IF NOT EXISTS is_shipped   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmed_by uuid REFERENCES platform.app_user(id) ON DELETE SET NULL;

COMMENT ON COLUMN disposal.outcome_rule.is_shipped IS
  'This rule came with LGERP as a starting point drawn from FA450, not from a decision this council made. It runs — an unconfirmed rule is still better than every application filed as "other" — but every screen that shows it says where it came from.';
COMMENT ON COLUMN disposal.outcome_rule.confirmed_at IS
  'When this council''s records manager confirmed the rule is right for this council. NULL means nobody has looked at it yet, which is a fact worth showing beside a rule that decides how long a development file is kept.';

-- --- 6. The index the review queue actually uses ------------------------------
-- "Which sentences are held back by safety rule 1" is asked every time the
-- review queue is opened, and the answer is almost always a handful of rows out
-- of every sentence a council holds. 0232 indexed them by (blob_table, row_id)
-- for the per-record lookup; this is the queue's own ordering.
CREATE INDEX IF NOT EXISTS idx_sentence_outcome_review_rule
    ON disposal.record_sentence (outcome_rule_id) WHERE awaiting_outcome_review;
