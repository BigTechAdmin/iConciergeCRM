-- =============================================================================
-- 0234_sentence_at_capture.sql
--
-- A DOCUMENT IS SENTENCED WHEN IT ARRIVES, NOT WHEN SOMEBODY PRESSES A BUTTON.
--
-- -----------------------------------------------------------------------------
-- WHAT WAS WRONG
-- -----------------------------------------------------------------------------
-- 0214 describes a document at the moment it is stored, and the header of
-- records/record-metadata.service.ts says exactly why it cannot wait: a document
-- filed today with nothing but a file name is a document a person has to
-- describe by hand later, and no code written afterwards fixes that.
--
-- The SENTENCE had no such rule. Capture resolved the right class into
-- `platform.record_metadata.disposal_class` — through the same precedence
-- `disposal.class_for_record` uses — and then wrote no `disposal.record_sentence`
-- row at all. Only two things ever wrote one: the single-record path a records
-- officer drives by hand, and the bulk pass in
-- disposal/sentence-backfill.service.ts. And the bulk pass was never queued by
-- anything: MaintenanceService.onCouncilTick registered `disposal.recompute`,
-- which recomputes due dates for sentences that ALREADY EXIST, and nothing
-- enqueued `disposal.sentence`. It ran from an administrator's button.
--
-- So a resident reported a pothole with a photograph, the photograph was
-- described under the right class, and it had NO sentence: on no due list, with
-- no trigger date, and nothing anywhere saying so. New documents accumulated
-- unsentenced indefinitely. Safe — nothing is destroyed early by a missing
-- sentence — and wrong, because the council had no retention on anything it had
-- captured since go-live, and would have discovered that at audit.
--
-- -----------------------------------------------------------------------------
-- WHAT THIS MIGRATION IS FOR
-- -----------------------------------------------------------------------------
-- The sentencing itself is in the services (capture writes the sentence in the
-- same operation that writes the description; the bulk pass is now on the
-- maintenance tick as the catch-up). This file supplies the two things the
-- database has to hold for that to be complete:
--
--   1. `platform.record_metadata.edrms_record_type` — the OTHER half of the
--      requirement. "Classified correctly OR mapped to the correct EDRMS" is one
--      sentence with two branches, and `disposal.type_sentence` has carried
--      `edrms_record_type` beside `edrms_container` since 0219 as "the same
--      decision, asked once". The container reached the document (it becomes
--      `external_container`, with {ref} substituted). The record type did not: it
--      stayed on a configuration screen. A council with Content Manager therefore
--      had half the answer on the document and half somewhere else, and the
--      export walks the document.
--
--   2. `disposal.type_sentence_of_record` — WHICH mapping row governs a stored
--      file, resolved the same way `disposal.class_for_record` resolves its
--      class. Without it the description could not see a REGISTER-LEVEL mapping
--      at all (see below), so the description and the sentence could name two
--      different classes for one document — the exact failure 0225 and the
--      comment on `typeMappingFor` both say must not be possible.
--
-- -----------------------------------------------------------------------------
-- WHY A SECOND RESOLUTION FUNCTION, AND NOT A CHANGE TO 0222'S
-- -----------------------------------------------------------------------------
-- `disposal.type_sentence_for(entity, type)` answers with a row only when
-- `p_type IS NOT NULL` — its WHERE clause says so, deliberately, and 0225
-- explains why: `class_for_type`'s default arm requires a non-null type, and the
-- mapping SCREEN and the sentencing PASS must go on agreeing about which row
-- wins (db/typemappingtest.js asserts it for every mapping there is). A
-- register-level mapping — "everything filed against a rate assessment is
-- 450.30.02", the only shape that fits a register with no record type to
-- enumerate — is reached by `disposal.class_for_register` instead.
--
-- So a register-level mapping SENTENCED a document (class_for_record consults
-- class_for_register) while the DESCRIPTION, which read type_sentence_for and
-- only type_sentence_for, fell through to the classification map. Two classes,
-- one document, two screens. This function mirrors `class_for_record`'s first
-- two arms — the type's own row, then the register's default row — and returns
-- the ROW rather than the class, because the caller needs the EDRMS record type
-- and the container off the same row that decided the class.
--
-- 0222's function is left exactly as it is. Migrations are forward-only and
-- tracked by filename, so redefining one here that a hundred databases already
-- ran under its old body is not a correction, it is two behaviours in the field.
--
-- -----------------------------------------------------------------------------
-- WHERE NULL IS MEANINGFUL, IT IS ALREADY TWO PARTIAL UNIQUE INDEXES
-- -----------------------------------------------------------------------------
-- The one nullable key this file depends on is `disposal.type_sentence.type_key`
-- (NULL = "the default for this whole register"), and 0219 already guards it
-- with `uq_type_sentence_typed` and `uq_type_sentence_default` rather than one
-- composite UNIQUE — in PostgreSQL NULL does not collide with itself, so a
-- composite UNIQUE would accept any number of register defaults and the winner
-- would be whichever the planner returned first. `type_sentence_of_record` reads
-- exactly one of each and is safe only because of those two indexes. This file
-- adds no new key of its own, so it adds no new index of that shape.
--
-- Additive and idempotent. No column is dropped, no default changes, and the new
-- column is nullable — "nobody has told us what Content Manager calls this kind
-- of record" and "it is called Correspondence" are different statements and must
-- stay different.
-- =============================================================================

-- --- 1. What the council's EDRMS calls this kind of record -------------------
ALTER TABLE platform.record_metadata
  ADD COLUMN IF NOT EXISTS edrms_record_type text;

COMMENT ON COLUMN platform.record_metadata.edrms_record_type IS
  'What the council''s EDRMS calls this kind of record ("Correspondence", "Development Application File"), copied onto the document at capture from the mapping that decided its class. Beside external_container because they are the same decision: a capture adapter needs the record type and the container together, and a council whose record type lived only on a configuration screen would have had to re-derive it for every document at migration time.';

-- The export and the capture queue both ask "which documents can actually be
-- captured into the EDRMS" — the ones that carry a record type. A partial index,
-- because on a council that has not configured one the answer is none and the
-- index is empty.
CREATE INDEX IF NOT EXISTS idx_record_metadata_edrms_type
    ON platform.record_metadata (edrms_record_type)
    WHERE edrms_record_type IS NOT NULL;

-- --- 2. Which mapping row governs one stored file ----------------------------
/**
 * The `disposal.type_sentence` row that decides a stored file: the mapping on
 * the record's own TYPE where the council made one, otherwise the mapping on its
 * REGISTER.
 *
 * The same two arms, in the same order, as `disposal.class_for_record`'s arms 1
 * and 2 — and deliberately NOT the outcome arm in front of them. An outcome rule
 * (0232, 0233) names a schedule class and nothing else: it says how long a
 * refused development application is kept, and says nothing about which EDRMS
 * record type it captures into or which container it files in. Taking those from
 * an outcome would mean inventing a filing place the rule does not state, which
 * is the same refusal 0233 makes about the classification.
 *
 * Returns the ROW ID, not the class. The caller needs three things off one row —
 * the class, the EDRMS record type and the container — and reading them from
 * three separate resolutions is how a document ends up filed in one system's
 * container under another system's class.
 *
 * A row is returned even when its class is a heading or switched off. That is
 * on purpose and is the caller's problem, exactly as it is in `class_for_record`
 * (whose is_active / is_heading filter is INSIDE each arm so a bad mapping falls
 * through to the next rule rather than leaving the document unsentenced): a
 * mapping that names a heading and an EDRMS record type still tells the truth
 * about the EDRMS record type.
 */
CREATE OR REPLACE FUNCTION disposal.type_sentence_of_record(p_blob_table text, p_row_id uuid)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    -- 1. The mapping on the record's own type — the specific decision.
    (SELECT disposal.type_sentence_for(rt.entity_code, rt.type_key)
       FROM disposal.record_type_of(p_blob_table, p_row_id) rt),
    -- 2. The mapping on its register. `record_type_of` names the register of
    --    every blob column (0225), so this is what answers for a property file,
    --    a rate notice, a personnel file, a venue certificate — every register
    --    with no record type to hang a decision off.
    (SELECT ts.id
       FROM disposal.record_type_of(p_blob_table, p_row_id) rt
       JOIN disposal.type_sentence ts
         ON ts.entity_code = disposal.normalise_register(rt.entity_code)
        AND ts.type_key IS NULL))
$$;

COMMENT ON FUNCTION disposal.type_sentence_of_record(text, uuid) IS
  'The records mapping that governs one stored file — the record type''s own row, then its register''s default row. The description and the sentence both read this, so a document cannot be described under one mapping and sentenced under another; disposal.type_sentence_for alone could not see a register-level mapping, and that gap was the one way the two could disagree.';
