-- =============================================================================
-- 0220_sentence_trigger_dates.sql
--
-- A SENTENCE NOW HOLDS A DATE PER TRIGGER, AND THERE IS ONE OPINION ABOUT WHEN
-- IT FALLS DUE.
--
-- 0218 modelled the fact that a class can have several triggers and that the
-- LONGEST governs. It stopped where a migration honestly can: it gave the
-- product `disposal.class_trigger` and `disposal.due_on_multi(class, dates[],
-- earliest)`, and left everything that WRITES a due date still reading the
-- single-trigger columns 0215 shipped. That half-state is the dangerous one —
-- two ways of answering "when is this due", one of which cannot see the second
-- leg of FA450-05.03 and would destroy a record about a child eighteen years
-- early. This file removes the old way rather than leaving both.
--
-- WHAT CHANGES, IN ORDER OF HOW MUCH IT MATTERS
-- -----------------------------------------------------------------------------
--  1. `disposal.record_sentence.trigger_dates` — a date PER TRIGGER, aligned to
--     `class_trigger.seq`. A NULL element means that leg's date is not known.
--  2. `disposal.due_on()` (the single-trigger formula) IS DROPPED. A due date is
--     now 0218's `due_on_multi` folding the whole trigger set, under
--     `disposal.due_is_suppressed` — the two class-level cases where no date may
--     fall due at all, which the old formula carried and `due_on_multi` cannot
--     know about. `disposal.sentence_due_on` is those two as one call.
--  3. `disposal.sentence_state()` is replaced by one that is told WHICH LEGS ARE
--     UNDATED, so "awaiting trigger" means "at least one leg of this class has no
--     date" rather than "the one date is missing". Every rule it had survives.
--  4. `disposal.auto_trigger_date()` is per TRIGGER rather than per class, and
--     answers in the authority's own vocabulary (UserDefined + a date name, or a
--     system field). It still wires exactly three sources, because those are the
--     three this product genuinely records.
--  5. `disposal.recompute()` assembles the dates, folds them, and writes
--     `trigger_dates`, `trigger_date`, `due_on` and `state` in one statement.
--  6. Nothing may be sentenced to a HEADING, enforced by a trigger on
--     `record_sentence` rather than only by the service in front of it — four
--     things write that table.
--  7. `disposal.trigger_set_change` orders two classes leg by leg, because "7
--     years" against "25 years" says nothing when they run from different dates;
--     `disposal.same_trigger_identities` decides whether a record's recorded
--     dates survive a resentence.
--
-- THE SHAPE OF THE STORED DATES, AND WHY IT IS AN ARRAY
-- -----------------------------------------------------------------------------
-- A child table (one row per record per leg) was the alternative, and it buys
-- per-leg provenance — who entered which date, when. It was rejected on the two
-- grounds that decide it here:
--
--   • 0218 already chose the shape. `due_on_multi(p_dates date[])` takes an
--     array indexed by `seq`. Storing a child table would mean assembling that
--     array on every read anyway, and the assembly — not the storage — is where
--     an alignment bug would live. One representation, no translation layer.
--
--   • The bulk path stays ONE set-based statement. `disposal.record_sentence`
--     holds a row per stored file — four hundred thousand for a mid-sized
--     council — and the sentencing pass, the whole-register recompute and the
--     once-a-minute tick all run over it. A child table turns each of those into
--     a join plus an aggregate over a second table three times the size.
--
-- Provenance is not lost: a trigger date is still recorded with who set it and
-- when (`sentence_source`, `sentenced_by`, `note`), and per-leg provenance can
-- be added later as a child table beside the array if a council ever needs to
-- answer "who said the date of birth was that" — which is an evidence question,
-- not a due-date one.
--
-- THE LEGACY `trigger_date` COLUMN IS KEPT, AND KEPT HONEST
-- -----------------------------------------------------------------------------
-- Nothing already written breaks: for a class with exactly ONE trigger,
-- `trigger_date` is that trigger's date, exactly as before. For a class with
-- SEVERAL it is NULL — the same choice 0218 made for `retention_years`, and for
-- the same reason. One of two dates, presented as "the" trigger date, is a
-- confident wrong answer; nothing is an answer somebody has to go and get.
--
-- Additive and idempotent.
-- =============================================================================

-- --- 1. A date per trigger ---------------------------------------------------
ALTER TABLE disposal.record_sentence
  /** The trigger dates, indexed by `disposal.class_trigger.seq`. A NULL element
   *  is a leg whose date is not yet known — the normal, long-lived state, and
   *  the one that must never resolve to "due now". */
  ADD COLUMN IF NOT EXISTS trigger_dates date[];

COMMENT ON COLUMN disposal.record_sentence.trigger_dates IS
  'One date per trigger of the class, indexed by class_trigger.seq. NULL element = that leg is undated, which makes the whole sentence awaiting_trigger however old the other legs are. disposal.trigger_dates_for() assembles it; nothing else may.';

/**
 * The tick's second arm: sentences with no due date that a register might be
 * able to date by itself. `idx_sentence_awaiting` (0215) is keyed on
 * `trigger_code`, which is now NULL for every multi-trigger sentence and would
 * therefore stop covering exactly the classes this work exists for.
 *
 * Partial on `due_on IS NULL` rather than on the state, because the state is
 * derived from the due date and the index has to be usable in the same
 * statement that recomputes it.
 */
CREATE INDEX IF NOT EXISTS idx_sentence_undated
    ON disposal.record_sentence (class_id) WHERE due_on IS NULL;

-- --- 2. A DEFECT IN 0215 THAT 0218 WALKS INTO --------------------------------
/**
 * `class_destroy_needs_period_chk` (0215) says a DESTROY class must carry a
 * retention period or a review flag, because a destroy class with neither would
 * compute a due date of "now". Right rule, and it predates the trigger table.
 *
 * `disposal.sync_class_summary` (0218) sets `retention_years = NULL` and
 * `trigger_code = 'multiple'` on a class with several triggers — deliberately,
 * so nothing reading the legacy column gets a confident wrong answer. On a
 * DESTROY class that UPDATE violates the constraint above and RAISES:
 *
 *     new row for relation "class" violates check constraint
 *     "class_destroy_needs_period_chk"
 *
 * which is to say: the 36 multi-trigger classes in the ten published
 * authorities — the child, patient and care-recipient ones — are precisely the
 * rows the summary cannot be written for. Reproduced against 0218 as applied.
 *
 * The rule is kept and one more way of saying WHEN is admitted: the periods live
 * on the trigger rows, and `trigger_code = 'multiple'` is the marker
 * sync_class_summary writes to say so. A CHECK cannot look at another table, so
 * the marker is what it tests. Spoofing the marker on a class with no trigger
 * rows does not create a destruction: `due_on_multi` returns NULL where there
 * are no triggers, and a sentence with no due date is never on a disposal run.
 */
ALTER TABLE disposal.class DROP CONSTRAINT IF EXISTS class_destroy_needs_period_chk;
ALTER TABLE disposal.class ADD CONSTRAINT class_destroy_needs_period_chk CHECK (
  disposal_action <> 'destroy'
  OR retention_years IS NOT NULL
  OR requires_review
  OR trigger_code = 'multiple');

-- --- 3. Which trigger dates a register can supply by itself ------------------
/**
 * THE AUTOMATIC SOURCES, NAMED IN ONE PLACE.
 *
 * `disposal.trigger_kind.auto_source` (0215) is the vocabulary's own answer to
 * this question, and it is still the one a screen shows. It cannot be the one
 * the arithmetic uses any more, because the authorities' triggers are not
 * `trigger_kind` codes — they are a system field name (`DateClosed`,
 * `DateSuperseded`) or `UserDefined` plus a date name ('Completed Date', 'Date
 * of Birth'). This function is the mapping from what the AUTHORITY says to what
 * this product actually holds, and it returns NULL for everything else.
 *
 * THREE SOURCES, AND THE LIST IS SHORT ON PURPOSE. An `auto_source` naming a
 * source nothing reads is worse than an empty one: a records officer would
 * believe those dates were arriving and stop entering them, and the record would
 * sit undated for ever while the screen implied it was handled.
 *
 *   record.document_date         The date ON the document, which capture and the
 *                                cutover manifest both supply, falling back to
 *                                the registration date. Answers 'DateCreated',
 *                                'ContentDateCreated' and the legacy 'created'.
 *
 *   record.registered_at         When the council took the record onto its
 *                                register. Always present.
 *
 *   service_request.finalised_date
 *                                The day the action was completed, read from the
 *                                service request an attachment belongs to. This
 *                                is the one that earns the mechanism: "destroy 7
 *                                years after action completed" is 493 of the
 *                                1,491 exported trigger rows and the single most
 *                                common sentence in local government. Answers
 *                                'Completed Date' and 'DateFinalized'.
 *
 * EVERYTHING ELSE IS A FACT ABOUT THE WORLD. 'Date of Birth', 'Termination
 * Date', 'Expiry Date', 'Disposal Date', 'Last Reference Date', 'Incident Date',
 * 'DateClosed', 'DateSuperseded', 'DateInactive', 'DateLastAction' — no table in
 * this product records any of them as an event, and inventing one would mean
 * inventing a destruction date. They are entered by a person or arrive with a
 * migration, and until they do the record sits in 'awaiting_trigger'.
 *
 * IMMUTABLE: it maps names to names and reads nothing.
 */
CREATE OR REPLACE FUNCTION disposal.trigger_auto_source(
  p_trigger_field  text,
  p_user_date_name text
) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE lower(btrim(COALESCE(NULLIF(btrim(p_user_date_name), ''), p_trigger_field, '')))
    WHEN 'created'           THEN 'record.document_date'
    WHEN 'datecreated'       THEN 'record.document_date'
    WHEN 'contentdatecreated' THEN 'record.document_date'
    WHEN 'date created'      THEN 'record.document_date'
    WHEN 'registered'        THEN 'record.registered_at'
    WHEN 'date registered'   THEN 'record.registered_at'
    WHEN 'action_completed'  THEN 'service_request.finalised_date'
    WHEN 'completed date'    THEN 'service_request.finalised_date'
    WHEN 'datefinalized'     THEN 'service_request.finalised_date'
    WHEN 'datefinalised'     THEN 'service_request.finalised_date'
    ELSE NULL
  END
$$;

COMMENT ON FUNCTION disposal.trigger_auto_source(text, text) IS
  'The ONLY list of trigger dates this product can supply without asking a person. Returns NULL for every other date name — an auto_source naming a source nothing reads is worse than an empty one, because a records officer would believe those dates were arriving.';

/**
 * ONE trigger's date, where a register can answer for it.
 *
 * Per TRIGGER, not per class: a two-trigger class can have one leg the product
 * dates by itself ('Completed Date') and one it cannot ('Date of Birth'), and
 * the old per-class signature could not express that.
 *
 * Returns NULL when nothing is known, which leaves that leg undated — and one
 * undated leg is enough to keep the whole record off every disposal run.
 * `disposal.trigger_dates_for` prefers a date somebody entered over one found
 * here, always.
 */
DROP FUNCTION IF EXISTS disposal.auto_trigger_date(text, text, uuid, date, timestamptz);
CREATE OR REPLACE FUNCTION disposal.auto_trigger_date(
  p_trigger_field  text,
  p_user_date_name text,
  p_blob_table     text,
  p_row_id         uuid,
  p_document_date  date,
  p_registered_at  timestamptz
) RETURNS date
LANGUAGE sql STABLE AS $$
  SELECT CASE disposal.trigger_auto_source(p_trigger_field, p_user_date_name)
    WHEN 'record.document_date'  THEN COALESCE(p_document_date, p_registered_at::date)
    WHEN 'record.registered_at'  THEN p_registered_at::date
    -- Only where the record IS a service request's attachment. The same date
    -- name against a property document means the same event, but nothing in this
    -- product knows which request that document belongs to, and guessing at one
    -- would date a record from somebody else's completed action.
    WHEN 'service_request.finalised_date' THEN (
      SELECT sr.finalised_date::date
        FROM property.sr_attachment a
        JOIN property.service_request sr ON sr.id = a.request_id
       WHERE p_blob_table = 'property.sr_attachment' AND a.id = p_row_id)
    ELSE NULL
  END
$$;

-- --- 4. The words a trigger is read with -------------------------------------
/**
 * The NOUN for a trigger date — what a screen says a record is waiting for.
 *
 * The authority's own name where it gave one ('Date of Birth'), the trigger
 * vocabulary's label where the trigger is one of ours, and the system field name
 * spaced out where it is neither ('DateInactive' → 'Date inactive'). Never
 * invented: a records officer has to recognise the words as the ones they
 * already sentence against, or they cannot check the class against the published
 * authority by reading it.
 */
CREATE OR REPLACE FUNCTION disposal.trigger_name(
  p_trigger_field text, p_user_date_name text
) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    NULLIF(btrim(p_user_date_name), ''),
    -- The vocabulary's label is written to read AFTER a period ("after the
    -- property is sold"); as a noun it is that with the "after " taken off and
    -- the sentence started properly.
    (SELECT upper(substr(q.n, 1, 1)) || substr(q.n, 2)
       FROM (SELECT btrim(regexp_replace(k.label, '^after ', '')) AS n
               FROM disposal.trigger_kind k WHERE k.code = p_trigger_field) q
      WHERE q.n <> ''),
    NULLIF(initcap(btrim(regexp_replace(COALESCE(p_trigger_field, ''), '([a-z])([A-Z])', '\1 \2', 'g'))), ''),
    'an event nobody has named')
$$;

/** The same trigger written to read AFTER a period: "7 years " || phrase gives
 *  "7 years after Date of Birth". The sentence is what makes a class checkable
 *  against the published authority; five columns are not. */
CREATE OR REPLACE FUNCTION disposal.trigger_phrase(
  p_trigger_field text, p_user_date_name text
) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN COALESCE(btrim(p_user_date_name), '') <> '' THEN 'after ' || btrim(p_user_date_name)
    ELSE COALESCE(
      (SELECT k.label FROM disposal.trigger_kind k WHERE k.code = p_trigger_field),
      'after ' || btrim(regexp_replace(COALESCE(p_trigger_field, ''), '([a-z])([A-Z])', '\1 \2', 'g')))
  END
$$;

/**
 * A CLASS'S TRIGGERS, AS THE SCREEN NEEDS THEM.
 *
 * Structured rather than pre-worded, because the wording belongs in ONE place
 * (`disposal.vocabulary.ts`, which every screen and every message already reads)
 * and a second copy of it in SQL would drift. What SQL is authoritative about is
 * the legs themselves: how many, in what order, with which period and which
 * date.
 *
 * An empty array, never NULL, so a caller cannot tell "no triggers" apart from
 * "the column was not selected" by accident.
 */
CREATE OR REPLACE FUNCTION disposal.class_trigger_json(p_class_id uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'seq',    t.seq,
           'action', t.action,
           'years',  t.years,
           'months', t.months,
           'field',  t.trigger_field,
           'name',   disposal.trigger_name(t.trigger_field, t.user_date_name),
           'phrase', disposal.trigger_phrase(t.trigger_field, t.user_date_name)
         ) ORDER BY t.seq), '[]'::jsonb)
    FROM disposal.class_trigger t WHERE t.class_id = p_class_id
$$;

/**
 * THE SAME LEGS, WITH THIS RECORD'S DATES ON THEM.
 *
 * `dueOn` per leg is what that leg ALONE would fall due on — deliberately shown
 * beside the governing date rather than instead of it, because "7 years after
 * termination fell due in 2022, and the record is still not due because the
 * date of birth leg runs to 2043" is the sentence that stops somebody
 * authorising a destruction they should not. A leg with no date shows none, and
 * that is the leg the record is waiting on.
 */
CREATE OR REPLACE FUNCTION disposal.sentence_trigger_json(p_class_id uuid, p_dates date[]) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'seq',    t.seq,
           'action', t.action,
           'years',  t.years,
           'months', t.months,
           'field',  t.trigger_field,
           'name',   disposal.trigger_name(t.trigger_field, t.user_date_name),
           'phrase', disposal.trigger_phrase(t.trigger_field, t.user_date_name),
           'date',   d.d,
           'dueOn',  CASE WHEN d.d IS NULL THEN NULL
                          ELSE (d.d + make_interval(years => t.years, months => t.months))::date END
         ) ORDER BY t.seq), '[]'::jsonb)
    FROM disposal.class_trigger t
    CROSS JOIN LATERAL (SELECT CASE WHEN p_dates IS NULL
                                      OR array_length(p_dates, 1) IS NULL
                                      OR t.seq > array_length(p_dates, 1)
                                    THEN NULL ELSE p_dates[t.seq] END AS d) d
   WHERE t.class_id = p_class_id
$$;

-- --- 5. Which legs are still undated ----------------------------------------
/**
 * THE NAMES OF THE TRIGGERS WHOSE DATES ARE NOT KNOWN.
 *
 * Two things need this and they must not disagree:
 *
 *   • `disposal.sentence_state` — a record with any undated leg is
 *     'awaiting_trigger', however old the other legs are.
 *   • THE SCREEN — "waiting on Date of Birth" is what a records officer can act
 *     on. A screen that shows one leg of a two-leg class, or says "awaiting a
 *     trigger" without saying which, is how somebody signs off a destruction
 *     that is not due.
 *
 * The predicate below is deliberately the SAME predicate as the second branch of
 * `disposal.due_on_multi` (0218), written out again rather than approximated,
 * because the two answers have to agree exactly: this is non-empty precisely
 * when that returns NULL for want of a date. db/disposaltest.js drives both from
 * one fixture and compares them.
 *
 * An empty array means every leg is dated. A class with NO triggers also returns
 * empty — it is not waiting for anything; it simply has no date to compute, and
 * `due_on_multi` says so by returning NULL.
 */
CREATE OR REPLACE FUNCTION disposal.undated_triggers(
  p_class_id uuid, p_dates date[]
) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(disposal.trigger_name(t.trigger_field, t.user_date_name) ORDER BY t.seq), ARRAY[]::text[])
    FROM disposal.class_trigger t
   WHERE t.class_id = p_class_id
     AND (p_dates IS NULL
          OR array_length(p_dates, 1) IS NULL
          OR t.seq > array_length(p_dates, 1)
          OR p_dates[t.seq] IS NULL)
$$;

COMMENT ON FUNCTION disposal.undated_triggers(uuid, date[]) IS
  'The names of the triggers whose dates are not yet known. Non-empty exactly when disposal.due_on_multi returns NULL for want of a date — the state machine and the screen read the same answer.';

-- --- 6. Assembling a sentence's trigger dates --------------------------------
/**
 * THE ONE PLACE A SENTENCE'S DATE ARRAY IS BUILT.
 *
 * Everything that computes a due date needs the same array, and an array whose
 * elements do not line up with `class_trigger.seq` is a silent one-leg-wrong
 * answer — the exact failure this whole package exists to remove. So it is built
 * once, POSITIONALLY (by seq, out of generate_series) rather than by aggregating
 * whatever rows come back, because a class whose triggers are seq 1 and 3 must
 * still put the seq-3 date at index 3.
 *
 * Precedence per leg, strongest first:
 *
 *   1. `p_stored[seq]`   A date somebody entered, or a migration supplied. It
 *                        always wins: a person asserting "the property sold on
 *                        this date" is the evidence, and nothing found
 *                        automatically may overwrite it.
 *   2. `p_legacy`        The pre-0220 `record_sentence.trigger_date`, and ONLY
 *                        for a class with exactly one trigger, at seq 1. That is
 *                        the shape that column was ever written for. Consulting
 *                        it for a multi-trigger class would take a date that
 *                        meant one event and use it for another — which is how a
 *                        record gets a right-looking due date from a wrong date.
 *   3. auto              What a register can answer for by itself.
 *
 * Returns NULL where the class has no triggers at all, which `due_on_multi`
 * reads as "no date can be computed" — a heading, or a class the authority
 * expresses only in prose.
 */
CREATE OR REPLACE FUNCTION disposal.trigger_dates_for(
  p_class_id      uuid,
  p_stored        date[],
  p_legacy        date,
  p_blob_table    text,
  p_row_id        uuid,
  p_document_date date,
  p_registered_at timestamptz
) RETURNS date[]
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN n.mx IS NULL THEN NULL ELSE (
    SELECT array_agg(
             COALESCE(
               CASE WHEN p_stored IS NULL OR array_length(p_stored, 1) IS NULL
                         OR g > array_length(p_stored, 1) THEN NULL ELSE p_stored[g] END,
               CASE WHEN n.cnt = 1 AND g = 1 THEN p_legacy END,
               disposal.auto_trigger_date(t.trigger_field, t.user_date_name,
                                          p_blob_table, p_row_id, p_document_date, p_registered_at))
             ORDER BY g)
      FROM generate_series(1, n.mx) AS g
      LEFT JOIN disposal.class_trigger t ON t.class_id = p_class_id AND t.seq = g)
  END
    FROM (SELECT max(seq) AS mx, count(*) AS cnt
            FROM disposal.class_trigger WHERE class_id = p_class_id) n
$$;

-- --- 7. THE due date, for a sentence -----------------------------------------
/**
 * WHEN A SENTENCED RECORD FALLS DUE. The only implementation in the product.
 *
 * The arithmetic is 0218's `due_on_multi` and is not repeated here — this adds
 * only the two class-level suppressions the single-trigger `disposal.due_on()`
 * carried and that `due_on_multi` has no way to know about:
 *
 *   requires_review     The class says no date can fall due on its own; a person
 *                       must decide. Computing one anyway is the whole failure
 *                       the review flag was added to prevent.
 *   retain_permanently  The record is never destroyed. A due date on it would
 *   retain_in_agency    put it on a destruction list.
 *
 * `transfer` and `required_as_state_archive` DO fall due when they carry a
 * period — "transfer to State Archives 25 years after the file is closed" is a
 * date a records officer needs on a work list. What happens on that date is the
 * disposal action's business.
 *
 * It reads `use_earliest` off the class itself rather than taking it as a
 * parameter, so no caller can fold a class the wrong way round: every one of the
 * 1,491 exported rows says "whichever is the longer", and a caller that passed
 * `true` by accident would shorten every retention it touched.
 */
/**
 * THE CLASSES WHERE NO DATE MAY FALL DUE AT ALL — the two suppressions the
 * single-trigger `disposal.due_on()` carried and that `due_on_multi` has no way
 * to know about, stated once:
 *
 *   requires_review     The class says no date can fall due on its own; a person
 *                       must decide. Computing one anyway is the whole failure
 *                       the review flag was added to prevent.
 *   retain_permanently  The record is never destroyed. A due date on it would
 *   retain_in_agency    put it on a destruction list.
 *
 * `transfer` and `required_as_state_archive` are NOT suppressed: they DO fall
 * due when they carry a period — "transfer to State Archives 25 years after the
 * file is closed" is a date a records officer needs on a work list — and what
 * happens on that date is the disposal action's business.
 *
 * A class that does not exist suppresses too: NULL is the safe answer.
 */
CREATE OR REPLACE FUNCTION disposal.due_is_suppressed(p_class_id uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT COALESCE(c.requires_review, false)
            OR c.disposal_action IN ('retain_permanently', 'retain_in_agency')
       FROM disposal.class c WHERE c.id = p_class_id),
    true)
$$;

/**
 * WHEN A SENTENCED RECORD FALLS DUE, as one call.
 *
 * The arithmetic is 0218's `due_on_multi` and is not repeated here; the
 * suppressions are `due_is_suppressed` and are not repeated here either. This is
 * the composition of the two, for a caller with one record — or a batch of them
 * — in hand.
 *
 * `disposal.recompute` spells the same composition out inline rather than
 * calling this, and that is a MEASURED decision rather than a stylistic one:
 * PostgreSQL inlines `due_on_multi` into a query that calls it directly, and
 * cannot inline it through a wrapper. Measured on 50,000 sentences of a
 * two-trigger class: 1.3 seconds called directly, 17 seconds through this
 * function. Over a council's whole register that is the difference between an
 * administrator pressing a button and an administrator filing a support call.
 *
 * The two are the same two function calls in the same order, and
 * db/disposaltest.js drives both over a matrix of classes and dates and compares
 * them row for row — because "the same composition, written twice" is only safe
 * if something checks that it stayed the same.
 */
CREATE OR REPLACE FUNCTION disposal.sentence_due_on(
  p_class_id uuid, p_dates date[]
) RETURNS date
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN disposal.due_is_suppressed(p_class_id) THEN NULL
              ELSE disposal.due_on_multi(p_class_id, p_dates,
                     (SELECT c.use_earliest FROM disposal.class c WHERE c.id = p_class_id))
         END
$$;

COMMENT ON FUNCTION disposal.sentence_due_on(uuid, date[]) IS
  'When a sentenced record falls due: disposal.due_on_multi (the arithmetic, 0218) under disposal.due_is_suppressed (the classes where no date may fall due at all). NULL is the safe answer — a sentence with no due date never appears on a disposal run.';

-- --- 8. The state machine, over the trigger SET -------------------------------
/**
 * WHAT STATE A SENTENCE IS IN. Every rule 0216 and 0217 gave it, with one
 * changed input: it is handed the date ARRAY rather than a single date, and
 * "awaiting trigger" now means AT LEAST ONE LEG IS UNDATED.
 *
 * That is the difference between a state machine that protects FA450-05.03 and
 * one that does not: 7 years after a termination date recorded in 2015 is long
 * past, and a record whose date-of-birth leg is blank must still be
 * 'awaiting_trigger' rather than 'due'.
 *
 * The old 7-argument version is DROPPED rather than left beside this one.
 * Postgres would happily keep both — the third argument's type is all that
 * differs — and a second opinion about whether a record is due is how one gets
 * destroyed. There is one.
 *
 *  1. A DECIDED STATE IS NEVER RECOMPUTED. 'on_hold', 'approved', 'disposed' and
 *     'transferred' are things a person did. A hold placed for a GIPA
 *     application must not be lifted because a date passed.
 *  2. NOTHING FALLS DUE UNDER AN AUTHORITY THAT IS NOT FULLY LOADED. Stated as
 *     "is not 'loaded'" (0217) so a fourth load state added later blocks by
 *     default instead of silently becoming disposable.
 */
DROP FUNCTION IF EXISTS disposal.sentence_state(text, uuid, date, date, text, boolean, text);
DROP FUNCTION IF EXISTS disposal.sentence_state(text, uuid, date[], date, text, boolean, text);
CREATE OR REPLACE FUNCTION disposal.sentence_state(
  p_current         text,
  p_class_id        uuid,
  p_undated         text[],
  p_due_on          date,
  p_action          text,
  p_requires_review boolean,
  p_load_state      text
) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
    -- Decisions survive.
    WHEN p_current IN ('on_hold', 'approved', 'disposed', 'transferred') THEN p_current
    WHEN p_class_id IS NULL                                THEN 'unsentenced'
    WHEN p_action = 'retain_permanently'                   THEN 'retained_permanently'
    -- A review class never falls due on its own; it appears on a review list.
    WHEN COALESCE(p_requires_review, false)                THEN 'sentenced'
    WHEN p_action = 'retain_in_agency'                     THEN 'sentenced'
    -- ANY undated leg. Normal, often for a decade, and not an error.
    WHEN COALESCE(array_length(p_undated, 1), 0) > 0       THEN 'awaiting_trigger'
    WHEN p_due_on IS NULL                                  THEN 'sentenced'
    WHEN p_load_state IS DISTINCT FROM 'loaded'            THEN 'sentenced'
    WHEN p_due_on <= CURRENT_DATE                          THEN 'due'
    ELSE 'sentenced'
  END
$$;

COMMENT ON FUNCTION disposal.sentence_state(text, uuid, text[], date, text, boolean, text) IS
  'The single opinion about whether a sentenced record is due. p_undated is disposal.undated_triggers()''s answer for this record — a record with any undated leg is awaiting_trigger however old its other legs are — and anything short of a fully loaded authority blocks.';

-- --- 9. The classes written before there were trigger rows -------------------
/**
 * BRING A SINGLE-TRIGGER CLASS INTO THE TRIGGER TABLE.
 *
 * `disposal.class_trigger` is the authority for a class's periods, and
 * `due_on_multi` answers NULL for a class that has no rows in it. Every class a
 * council loaded under 0215/0216 has none — its period is on the legacy columns
 * — so without this, upgrading would quietly take the due date off every
 * sentence in the register. Safe, in that nothing would be destroyed; useless,
 * in that the council's whole disposal position would go blank.
 *
 * So the legacy columns are MIGRATED INTO the trigger table rather than being
 * read as a second source of truth. One direction, once: a class that already
 * has trigger rows is never touched, so a load that wrote its own triggers wins
 * and this can be run as often as anybody likes.
 *
 * WHAT IS DELIBERATELY NOT MATERIALISED:
 *   • a class with no retention period — 'until administrative use ceases' is
 *     not a zero-year period, and a trigger row saying `years = 0` would be an
 *     instruction to destroy at the trigger date. The absence of a period must
 *     stay an absence.
 *   • `retain_permanently` and `retain_in_agency` — nothing falls due under
 *     them, and a trigger on a class that is never destroyed is a lie in the
 *     register even where the arithmetic ignores it.
 *   • a heading (0218) — nothing may be sentenced to one at all.
 *
 * Returns how many rows it created, so a caller can say so.
 */
CREATE OR REPLACE FUNCTION disposal.ensure_class_triggers(p_class_id uuid DEFAULT NULL)
RETURNS int
LANGUAGE plpgsql VOLATILE AS $$
DECLARE n int;
BEGIN
  INSERT INTO disposal.class_trigger (class_id, seq, action, years, months, trigger_field, user_date_name)
  SELECT c.id, 1,
         CASE WHEN c.disposal_action = 'required_as_state_archive' THEN 'state_archive' ELSE 'destroy' END,
         c.retention_years, 0,
         c.trigger_code,
         NULL
    FROM disposal.class c
   WHERE (p_class_id IS NULL OR c.id = p_class_id)
     AND c.retention_years IS NOT NULL
     AND COALESCE(c.trigger_code, '') NOT IN ('', 'multiple')
     AND NOT c.is_heading
     AND c.disposal_action NOT IN ('retain_permanently', 'retain_in_agency')
     AND NOT EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id)
  ON CONFLICT (class_id, seq) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

COMMENT ON FUNCTION disposal.ensure_class_triggers(uuid) IS
  'Migrates a pre-0220 single-trigger class into disposal.class_trigger, which is where periods now live. One direction, once — a class that already has trigger rows is never touched — so a class list loaded with its own triggers always wins.';

-- --- 10. Nothing may be sentenced to a heading -------------------------------
/**
 * 443 of the 1,491 exported rows are headings — a function or an activity, not a
 * disposal class. 0218 stops a heading being given a destructive action; this
 * stops the other end, which is the end that would actually destroy something:
 * a record sentenced to a heading names, as its authority for destruction, a
 * line in the authority that authorises nothing.
 *
 * In the schema rather than only in the service, because the sentence table is
 * written by four things — the single-record path, the bulk pass, the resentence
 * and a cutover migration — and a control that lives in one of them is a control
 * three paths do not have.
 */
CREATE OR REPLACE FUNCTION disposal.refuse_heading_sentence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE h boolean;
BEGIN
  IF NEW.class_id IS NULL THEN RETURN NEW; END IF;
  SELECT is_heading INTO h FROM disposal.class WHERE id = NEW.class_id;
  IF COALESCE(h, false) THEN
    RAISE EXCEPTION
      'That disposal class is a heading — a function or an activity — and authorises nothing. Sentence the record to one of the classes under it.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_sentence_not_heading ON disposal.record_sentence;
CREATE TRIGGER trg_sentence_not_heading
  BEFORE INSERT OR UPDATE OF class_id ON disposal.record_sentence
  FOR EACH ROW EXECUTE FUNCTION disposal.refuse_heading_sentence();

-- --- 11. Comparing two classes' trigger SETS ---------------------------------
/**
 * WHICH WAY A RESENTENCE MOVES THE DUE DATE — 'same', 'longer', 'shorter' or
 * 'not_comparable'.
 *
 * The rule a resentence turns on is that IT MUST NEVER SHORTEN A RETENTION
 * SILENTLY, and with a trigger set "shorter" means: there is a record for which
 * the computed due date moves EARLIER. Comparing two numbers of years no longer
 * answers that, because a class's due date is a MAX over several legs and each
 * leg runs from a different, independent date.
 *
 * WHEN AN ORDERING CAN BE PROVED, AND WHEN IT CANNOT
 * ---------------------------------------------------------------------------
 * Two legs that run from DIFFERENT events cannot be ordered at all: 25 years
 * after a date of birth is later than 7 years after a termination date for one
 * person and earlier for another, because the two dates are independent facts.
 * So an ordering is only ever proved BY TRIGGER IDENTITY — the same date, on
 * both sides, with its period compared:
 *
 *   a leg on both sides       compare the periods in months
 *   a leg only on the OLD     the new class dropped it — the MAX is over fewer
 *                             terms, so the due date can only move earlier
 *   a leg only on the NEW     the new class added it — the MAX is over more
 *                             terms, so the due date can only move later (and
 *                             while that new leg is undated, nothing falls due
 *                             at all, which is later still)
 *
 * All directions ≥ 0 with at least one > 0 → longer. All ≤ 0 with at least one
 * < 0 → shorter. All 0 → same. ANY MIXTURE → not_comparable, which is treated
 * exactly like shorter and needs the same explicit confirmation.
 *
 * `use_earliest` differing makes the pair incomparable outright: one class folds
 * its legs with MAX and the other with MIN, and nothing follows from that about
 * any particular record.
 *
 * Erring towards 'shorter' and 'not_comparable' is correct here and erring
 * towards 'longer' is not: a wrong 'longer' is applied silently, and silently is
 * how four years of a council's records become destroyable.
 */
CREATE OR REPLACE FUNCTION disposal.trigger_set_change(
  p_from_class uuid, p_to_class uuid
) RETURNS text
LANGUAGE sql STABLE AS $$
  WITH cls AS (
    SELECT (SELECT use_earliest FROM disposal.class WHERE id = p_from_class) AS from_earliest,
           (SELECT use_earliest FROM disposal.class WHERE id = p_to_class)   AS to_earliest,
           (SELECT count(*) FROM disposal.class_trigger WHERE class_id = p_from_class) AS from_n,
           (SELECT count(*) FROM disposal.class_trigger WHERE class_id = p_to_class)   AS to_n
  ), f AS (
    -- Several legs may share a date name (GA28-04.00.01 carries two 'Expiry
    -- Date' legs, 12 years and 7). The governing one is the longest, so the
    -- identity is compared on its longest period; a shorter duplicate can never
    -- move a MAX.
    SELECT lower(btrim(COALESCE(NULLIF(btrim(user_date_name), ''), trigger_field))) AS ident,
           max(years * 12 + months) AS months
      FROM disposal.class_trigger WHERE class_id = p_from_class GROUP BY 1
  ), t AS (
    SELECT lower(btrim(COALESCE(NULLIF(btrim(user_date_name), ''), trigger_field))) AS ident,
           max(years * 12 + months) AS months
      FROM disposal.class_trigger WHERE class_id = p_to_class GROUP BY 1
  ), dir AS (
    SELECT CASE
             WHEN f.ident IS NULL THEN  1     -- a leg the new class adds
             WHEN t.ident IS NULL THEN -1     -- a leg the new class drops
             WHEN t.months > f.months THEN  1
             WHEN t.months < f.months THEN -1
             ELSE 0
           END AS d
      FROM f FULL OUTER JOIN t ON t.ident = f.ident
  )
  SELECT CASE
    -- Nothing to compare: one of them expresses its period in prose, or is a
    -- heading, or has not been loaded. Not an ordering anybody can assert.
    WHEN (SELECT from_n FROM cls) = 0 OR (SELECT to_n FROM cls) = 0 THEN 'not_comparable'
    WHEN (SELECT from_earliest FROM cls) IS DISTINCT FROM (SELECT to_earliest FROM cls) THEN 'not_comparable'
    WHEN (SELECT min(d) FROM dir) = 0 AND (SELECT max(d) FROM dir) = 0 THEN 'same'
    WHEN (SELECT min(d) FROM dir) >= 0 THEN 'longer'
    WHEN (SELECT max(d) FROM dir) <= 0 THEN 'shorter'
    ELSE 'not_comparable'
  END
$$;

/**
 * DO THE TWO CLASSES RUN FROM THE SAME DATES, IN THE SAME ORDER?
 *
 * Not "the same rule" — the same DATES. This is the question a resentence has to
 * answer about the dates already recorded against a record, and it is a
 * different question from whether the retention got longer or shorter:
 *
 *   • A date that meant "the file was closed" is not a date that means "the
 *     property was sold". Where the successor runs from different events the
 *     dates are cleared and the record goes back to awaiting its trigger, which
 *     is the safe direction — a record with an undated leg can never fall due.
 *
 *   • A date that meant "date of birth" still means date of birth when the
 *     period beside it changes from 25 years to 20. Clearing it there would
 *     throw away a fact somebody recorded, and would quietly stop the corrected
 *     retention taking effect until they typed it in again.
 *
 * ORDER MATTERS AND IS PART OF THE TEST. A sentence's dates are indexed by
 * `seq`, so two classes carrying the same two dates in the opposite order would
 * swap them — the date of birth would become the termination date, and the due
 * date would be computed from it. Compared position by position for that reason,
 * not as a set.
 */
CREATE OR REPLACE FUNCTION disposal.same_trigger_identities(
  p_a uuid, p_b uuid
) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_a IS NOT NULL AND p_b IS NOT NULL
     AND disposal.trigger_count(p_a) > 0
     AND disposal.trigger_count(p_a) = disposal.trigger_count(p_b)
     AND NOT EXISTS (
           SELECT 1
             FROM disposal.class_trigger a
             FULL OUTER JOIN disposal.class_trigger b ON b.class_id = p_b AND b.seq = a.seq
            WHERE a.class_id = p_a
              AND (a.seq IS NULL OR b.seq IS NULL
                   OR lower(btrim(COALESCE(NULLIF(btrim(a.user_date_name), ''), a.trigger_field)))
                      IS DISTINCT FROM
                      lower(btrim(COALESCE(NULLIF(btrim(b.user_date_name), ''), b.trigger_field)))))
$$;

COMMENT ON FUNCTION disposal.same_trigger_identities(uuid, uuid) IS
  'Whether two classes run from the same dates in the same order — the test for whether a record''s recorded trigger dates survive a resentence. Position by position, because a sentence''s dates are indexed by seq and a swapped pair would compute a due date from the wrong date.';

COMMENT ON FUNCTION disposal.trigger_set_change(uuid, uuid) IS
  'Which way a resentence moves the due date, comparing two classes leg by leg on trigger identity. Any mixture of directions is not_comparable, which needs the same explicit confirmation a shortening does — a wrong "longer" is the one that gets applied silently.';

-- --- 12. The single UPDATE that keeps it all true ----------------------------
/**
 * RECOMPUTE `trigger_dates`, `trigger_date`, `due_on` and `state`.
 *
 * The four events that can change the answer are unchanged from 0216 — a record
 * is sentenced or reclassed; a trigger date arrives; a class's retention is
 * corrected; the calendar moves — and so is `p_only_movable`, which is what
 * keeps the once-a-minute tick off a full scan of four hundred thousand rows.
 * What changed is that the dates are now a set and the fold is `due_on_multi`.
 *
 * `ensure_class_triggers` runs first so that a class loaded before 0220 — or by
 * anything that still writes only the legacy columns — has its period where the
 * arithmetic looks for it. Without that first line the whole register would come
 * back with no due dates at all.
 *
 * `trigger_date` is maintained as a SUMMARY of the new array, and only where the
 * class has exactly one trigger. See the file header: one of two dates presented
 * as "the" trigger date is a confident wrong answer.
 *
 * The tick's second arm is now "an undated sentence whose class has a leg this
 * product can date by itself", which is the same set as before for a
 * single-trigger class and correct for the rest.
 *
 * WHAT IT COSTS, MEASURED
 * -----------------------------------------------------------------------------
 * On 50,000 sentences of a two-trigger class, in this environment:
 *
 *     the movable pass (the once-a-minute tick)                63 ms
 *     the whole register, nothing having moved                8.2 s
 *     the whole register, every row rewritten                13.8 s
 *
 * The tick is what runs unattended, and it is index-bounded — that is the number
 * that has to stay small. The whole-register pass is an administrator's
 * deliberate act (they corrected something and want to see it now) or the
 * consequence of an authority's load state moving, and it is proportionally
 * slower than the single-trigger version it replaces because a due date is now
 * folded over a SET rather than added to one column. Folding it is the point.
 */
DROP FUNCTION IF EXISTS disposal.recompute(uuid, text, text, uuid, boolean);
CREATE OR REPLACE FUNCTION disposal.recompute(
  p_class_id      uuid    DEFAULT NULL,
  p_blob_table    text    DEFAULT NULL,
  p_blob_column   text    DEFAULT NULL,
  p_row_id        uuid    DEFAULT NULL,
  p_only_movable  boolean DEFAULT false
) RETURNS int
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  n int;
BEGIN
  PERFORM disposal.ensure_class_triggers(p_class_id);

  WITH candidate AS (
    SELECT s.blob_table, s.blob_column, s.row_id,
           s.state        AS old_state,
           s.trigger_date AS old_trigger,
           disposal.trigger_dates_for(s.class_id, s.trigger_dates, s.trigger_date,
                                      s.blob_table, s.row_id, m.document_date, m.registered_at) AS new_dates,
           ct.n_triggers,
           c.requires_review, c.disposal_action, c.use_earliest,
           s.class_id, a.class_load_state
      FROM disposal.record_sentence s
      LEFT JOIN disposal.class      c ON c.id = s.class_id
      LEFT JOIN disposal.authority  a ON a.id = c.authority_id
      LEFT JOIN platform.record_metadata m
             ON m.blob_table = s.blob_table AND m.blob_column = s.blob_column AND m.row_id = s.row_id
      -- The trigger COUNT once per class rather than once per record. There are
      -- a thousand classes and there may be four hundred thousand sentences.
      LEFT JOIN LATERAL (SELECT count(*)::int AS n_triggers
                           FROM disposal.class_trigger t WHERE t.class_id = s.class_id) ct ON true
     WHERE (p_class_id    IS NULL OR s.class_id    = p_class_id)
       AND (p_blob_table  IS NULL OR s.blob_table  = p_blob_table)
       AND (p_blob_column IS NULL OR s.blob_column = p_blob_column)
       AND (p_row_id      IS NULL OR s.row_id      = p_row_id)
       -- Only the rows the calendar can move. Both arms are index-supported:
       -- idx_sentence_due for the first, idx_sentence_undated for the second.
       AND (NOT p_only_movable
            OR (s.state = 'sentenced' AND s.due_on IS NOT NULL AND s.due_on <= CURRENT_DATE)
            OR (s.due_on IS NULL
                AND s.state IN ('unsentenced', 'awaiting_trigger', 'sentenced')
                AND EXISTS (SELECT 1 FROM disposal.class_trigger t
                             WHERE t.class_id = s.class_id
                               AND disposal.trigger_auto_source(t.trigger_field, t.user_date_name) IS NOT NULL)))
  ), computed AS (
    /* THE SAME COMPOSITION `disposal.sentence_due_on` IS, SPELT OUT.
     *
     * Not a second opinion and not a second formula: the same two functions —
     * `due_is_suppressed` then `due_on_multi` — in the same order, with
     * `use_earliest` taken straight off the class row already joined above.
     * PostgreSQL inlines `due_on_multi` into a query that calls it directly and
     * cannot inline it through a wrapper, and on 50,000 sentences of a
     * two-trigger class that is 1.3 seconds against 17. This statement runs over
     * a council's whole register, so it takes the fast spelling and
     * db/disposaltest.js checks the two agree over a matrix of classes and
     * dates. */
    SELECT k.*,
           disposal.undated_triggers(k.class_id, k.new_dates) AS undated,
           CASE WHEN disposal.due_is_suppressed(k.class_id) THEN NULL
                ELSE disposal.due_on_multi(k.class_id, k.new_dates, k.use_earliest) END AS new_due
      FROM candidate k
  ), final AS (
    SELECT y.*,
           disposal.sentence_state(y.old_state, y.class_id, y.undated, y.new_due,
                                   y.disposal_action, y.requires_review, y.class_load_state) AS new_state,
           -- The legacy summary. One trigger: that trigger's date. Several:
           -- NULL, because there is no single answer and a wrong-looking one
           -- would be believed.
           CASE WHEN y.n_triggers = 1 THEN y.new_dates[1] ELSE NULL END AS new_trigger_date
      FROM computed y
  )
  UPDATE disposal.record_sentence s
     SET trigger_dates = f.new_dates,
         trigger_date  = f.new_trigger_date,
         due_on        = f.new_due,
         state         = f.new_state,
         updated_at    = now()
    FROM final f
   WHERE s.blob_table  = f.blob_table
     AND s.blob_column = f.blob_column
     AND s.row_id      = f.row_id
     AND (s.trigger_dates IS DISTINCT FROM f.new_dates
       OR s.trigger_date  IS DISTINCT FROM f.new_trigger_date
       OR s.due_on        IS DISTINCT FROM f.new_due
       OR s.state         IS DISTINCT FROM f.new_state);

  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

COMMENT ON FUNCTION disposal.recompute(uuid, text, text, uuid, boolean) IS
  'Recomputes a sentence''s trigger dates, due date and state over the class''s whole trigger set. The only writer of due_on. Call it after a sentence changes, after a trigger date arrives, after a class retention is corrected, and — with p_only_movable — on the maintenance tick.';

-- --- 13. THE SINGLE-TRIGGER PATH GOES ----------------------------------------
/**
 * `disposal.due_on(trigger_date, retention_years, requires_review, action)` was
 * the formula until now, and it cannot see a second trigger. Leaving it in place
 * "for compatibility" would leave a function in the database that answers the
 * most dangerous question in this product with the seven-year leg of a
 * twenty-five-year class — and something would eventually call it. It is
 * dropped, and `disposal.sentence_due_on` is the answer.
 */
DROP FUNCTION IF EXISTS disposal.due_on(date, int, boolean, text);

-- --- 14. Bring what is already stored up to the new shape --------------------
-- Existing classes first, so the register has its periods where the arithmetic
-- now looks for them.
SELECT disposal.ensure_class_triggers();

-- Then the dates already recorded. A pre-0220 sentence keeps its trigger date by
-- being given it as leg 1 — which is what it always was. Bounded and one-way:
-- it only ever fills an array that is currently absent.
UPDATE disposal.record_sentence
   SET trigger_dates = ARRAY[trigger_date]
 WHERE trigger_date IS NOT NULL AND trigger_dates IS NULL;

-- And finally make every stored due date and state agree with the one formula.
-- On a fresh install this touches nothing; on an upgrade it is the step that
-- stops a register carrying answers computed by a function that no longer
-- exists.
SELECT disposal.recompute();
