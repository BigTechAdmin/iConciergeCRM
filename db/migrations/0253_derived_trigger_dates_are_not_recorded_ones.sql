-- =============================================================================
-- 0253_derived_trigger_dates_are_not_recorded_ones.sql
--
-- A REOPENED REQUEST KEPT A DUE DATE IT SHOULD HAVE LOST.
--
-- Finalise a service request, and the attachment sentenced "destroy 7 years
-- after action completed" takes its trigger date from the request's
-- `finalised_date`. Reopen the request, and `finalised_date` goes back to NULL
-- (SrService.changeStatusInner sets it so): the event the retention runs from
-- has not happened, so the record must go back to awaiting its trigger. It did
-- not. The due date stood, and the record could fall due, be proposed and be
-- destroyed on the strength of a completion that had been reversed.
--
-- Reproduced on the shipped seed, before this file:
--
--     AFTER FINALISE   state sentenced   trigger_dates {2026-08-26}   due_on 2033-08-26
--     AFTER REOPEN     state sentenced   trigger_dates {2026-08-26}   due_on 2033-08-26
--                      …with the request's finalised_date now NULL.
--
-- THE MECHANISM, WHICH IS A LOOP AND NOT A MISSING CASE
-- -----------------------------------------------------------------------------
-- `disposal.trigger_dates_for` reads three sources in order: a date somebody
-- entered (`p_stored`, the `trigger_dates` column), the legacy single-date
-- column, then `disposal.auto_trigger_date`. That order is right.
--
-- `disposal.recompute` then writes its answer BACK into `trigger_dates` (and
-- into the legacy `trigger_date`), because every screen reads those columns to
-- show what the record is waiting on. So the FIRST recompute after a finalisation
-- derives the date from the service request and stores it, and the SECOND one
-- reads that stored copy as `p_stored`, as a date somebody entered, and stops
-- there. From then on the automatic source is never consulted again, and it no
-- longer matters what it says. The date outlived its own reason.
--
-- THE SAME SCAR, FOR THE THIRD TIME. Safety rule 1 in migration 0232 failed
-- because a decision made by CLEARING a date did not survive the next recompute
-- deriving it back; the fix, written out at length in
-- apps/api/src/disposal/run/disposal-run.sql.ts, was to record the decision where
-- the recompute READS rather than where it OVERWRITES. Migration 0244 added
-- `trigger_cleared_seqs` for exactly that. This is the mirror image: a value the
-- recompute WROTE is being read back as though a person had put it there.
--
-- WHICH FIX, AND WHY THIS ONE
-- -----------------------------------------------------------------------------
-- The choice was between not storing a derived date at all, clearing the stored
-- date when the source stops yielding one, and recording which dates a person
-- actually entered. The first two are the same idea and both fail the same test.
--
--   • NOT STORING IT would blank `trigger_dates` and `trigger_date` for every
--     automatically-dated record, and those columns are what the sentence
--     screens, the trigger JSON and the due list read to tell a records officer
--     what a record is waiting on. Fixing a due date by emptying the screen that
--     explains it is not a fix.
--   • CLEARING IT WHEN THE SOURCE GOES QUIET cannot be written, because at that
--     moment the source says nothing and the stored date is all there is. There
--     is no way to tell "the derived date whose source has gone" from "the date a
--     records officer typed on a class the product cannot date by itself". Those
--     are the two cases, they look identical, and one of them must be kept.
--
-- So the distinction is recorded rather than guessed at, in the only place it
-- exists: `trigger_recorded_seqs`, the legs whose date is RECORDED ON THE
-- SENTENCE rather than read from the record's own register each time. It is the
-- exact counterpart of `trigger_cleared_seqs` beside it, written by everything
-- that puts a date there deliberately (a records officer through
-- SentencingService.setTriggerDate, a caller sentencing a record with a date in
-- hand, an outcome rule copying a determination date off another register), and
-- read by `disposal.trigger_dates_for`, where a recompute cannot undo it.
--
-- "Recorded" rather than "entered by a person", and the difference is not
-- pedantry: an outcome rule writing a determination date onto a planning file is
-- not a person typing, but it is just as much a fact put there once and never to
-- be re-derived, because the register it came from is not the one
-- `disposal.auto_trigger_date` reads. What the list means is "this stored date
-- is the answer", and what its absence means is "ask the register again".
--
-- A leg on the list answers with the date that was entered. A leg NOT on it is
-- derived, so its source is re-consulted every single time and its stored copy
-- is never believed. Reopen the request and the source says nothing, the leg is
-- undated, and one undated leg keeps the whole record off every disposal run.
-- The stored columns go on holding the effective dates for the screens; what has
-- changed is that they are no longer an input to their own calculation.
--
-- AND IT ONLY APPLIES WHERE IT CAN. A leg this product cannot date for this
-- record is untouched by all of this and its stored date is believed exactly as
-- it always was, because nothing but a person or a migration could have written
-- it and there is nothing to tell apart. That covers the 585 of 1,087 shipped
-- class triggers naming a date no register here holds (a date of birth, a
-- termination date, a date of last reference), and it covers "Completed Date" on
-- a planning document, which names a source that can only answer for a service
-- request's own attachments. `disposal.trigger_auto_applies` in part 2 draws
-- that line. The change reaches only the legs the defect lives on.
--
-- A DATE A PERSON TYPED IS NEVER LOST, which is the constraint that shaped all
-- of this. It is a records officer's recorded decision and 0244 exists to
-- protect it, so:
--
--   • going forward, every writer marks the leg the moment it writes it;
--   • for records this council ALREADY holds, where nothing recorded who put the
--     date there, part 6 below decides by comparison, and only for the legs that
--     need deciding: where the automatic source STILL ANSWERS, a stored date that
--     differs from the answer can only have come from a person, and is marked. A
--     stored date that matches its source exactly is left unmarked and will be
--     re-derived, which produces the same date today and the right answer
--     tomorrow.
--
--     THE COMPARISON ONLY MEANS ANYTHING WHILE THE SOURCE IS ANSWERING, and that
--     qualification is the whole of it. Where the source supplies NOTHING today
--     (the finalised request that was reopened), a stored date differs from it
--     trivially, and the difference proves nothing at all: what is far more
--     likely is that the stored date is the copy an earlier recompute left
--     behind, from an event that has since been reversed. That is the exact
--     population this file exists to repair, so marking it would relabel the
--     stale due date as a records officer's recorded decision and make it
--     permanent, which is the defect with a certificate. A leg whose source is
--     silent is therefore left unmarked, is re-derived, comes back undated, and
--     the record goes to awaiting_trigger.
--
--     The one record that judgement gets wrong is a hand-entered date on a class
--     whose source is silent, or one that happens to equal a live source to the
--     day. It becomes re-derivable, and if the source says nothing the record
--     returns to awaiting its trigger. That is the safe direction and the only
--     direction this file is allowed to be wrong in: nothing is made destroyable
--     that was not already, and a records officer can record the date again.
--
-- FORWARD-ONLY AND SAFE ON A POPULATED DATABASE. The new column defaults to "no
-- leg was entered by hand", and the backfill fills it before anything reads it.
-- The closing recompute is where the fix takes effect on records a council
-- already holds: every due date that still has its source computes to exactly
-- what it did before, and the ones whose source has since been reversed go back
-- to awaiting_trigger, which is the whole point.
-- =============================================================================

-- --- 1. The legs whose date is recorded rather than derived -------------------
ALTER TABLE disposal.record_sentence
  ADD COLUMN IF NOT EXISTS trigger_recorded_seqs int[] NOT NULL DEFAULT '{}'::int[];

COMMENT ON COLUMN disposal.record_sentence.trigger_recorded_seqs IS
  'The class_trigger.seq numbers whose date is recorded on this sentence rather than derived from the record''s own register: a records officer entered it, a caller supplied it when sentencing, or an outcome rule copied it from another register. It matters only on a leg where disposal.trigger_auto_applies is true: such a leg is otherwise DERIVED, and disposal.trigger_dates_for re-reads disposal.auto_trigger_date for it every time rather than believing the copy the last recompute left in trigger_dates, so the date disappears when the event it came from is reversed (a finalised service request that is reopened). A leg the product cannot date for this record is believed whether or not it is listed here. The counterpart of trigger_cleared_seqs: recording a date puts the leg on this list, clearing one takes it off and puts it on that one.';

COMMENT ON COLUMN disposal.record_sentence.trigger_dates IS
  'The EFFECTIVE trigger dates of this sentence, one per class_trigger.seq, as the last recompute worked them out. It is what the screens read, and it is the source of truth for every leg EXCEPT one where disposal.trigger_auto_applies is true and the seq is not listed in trigger_recorded_seqs: for those it is a cache of something disposal.auto_trigger_date will be asked again, and is never read back as an input. See migration 0253 for why that distinction has to exist.';

-- --- 2. Can the product date THIS leg of THIS record by itself? --------------
/**
 * `disposal.trigger_auto_source` says whether a trigger NAMES a source. This
 * says whether that source can actually answer for the record in front of it,
 * which is a different question and the one part 3 has to ask.
 *
 * "Completed Date" names `service_request.finalised_date` on every class that
 * carries it, but `disposal.auto_trigger_date` only reads it where the record IS
 * a service request's attachment. A planning document on the same class is left
 * for a person to date, and that function's own comment says why: nothing in
 * this product knows which request a property document belongs to, and guessing
 * would date a record from somebody else's completed action.
 *
 * The distinction decides whether a stored date may be re-derived. On a leg the
 * product can date, the stored copy might be one the recompute itself wrote and
 * must not be believed. On a leg it cannot date, nothing but a person or a
 * migration could have put a date there, so it is believed exactly as it always
 * was and needs no marker at all.
 *
 * Deliberately a mirror of `disposal.auto_trigger_date`'s own CASE, arm for arm,
 * and it has to be kept in step with it: a source added there and not here would
 * be derived while looking underivable, which is this defect over again.
 */
CREATE OR REPLACE FUNCTION disposal.trigger_auto_applies(
  p_trigger_field  text,
  p_user_date_name text,
  p_blob_table     text
) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE disposal.trigger_auto_source(p_trigger_field, p_user_date_name)
    WHEN 'record.document_date'           THEN true
    WHEN 'record.registered_at'           THEN true
    WHEN 'service_request.finalised_date' THEN p_blob_table = 'property.sr_attachment'
    ELSE false
  END
$$;

COMMENT ON FUNCTION disposal.trigger_auto_applies(text, text, text) IS
  'Whether this product can supply this trigger''s date for a record stored in this table, which is narrower than whether the trigger names a source at all: "Completed Date" is read off the service request for its own attachments and off nothing for anybody else''s documents. A leg where this is false can only have been dated by a person, so its stored date is always believed; a leg where it is true is re-derived unless the date is recorded in trigger_recorded_seqs. Mirrors disposal.auto_trigger_date arm for arm and must be changed with it.';

-- --- 3. The assembler stops believing its own output -------------------------
/**
 * THE DATES OF ONE SENTENCE, PER LEG. 0244's function, with one source gated.
 *
 * The order of the three sources has not changed. What has changed is WHEN the
 * first two are consulted at all, and it is a narrow test: the stored date is
 * skipped only on a leg the product CAN date by itself and that no person has
 * overridden. That leg is derived every time, from `disposal.auto_trigger_date`
 * (which is where its value came from in the first place, and the only thing
 * that knows the event has been undone).
 *
 * ON EVERY OTHER LEG NOTHING HAS CHANGED, and that is deliberate rather than
 * incidental. A date on a leg this product cannot date for this record can only
 * have been put there by a person or by a migration, because there is nothing
 * else that could have written it, so it is believed without needing a marker at
 * all. `disposal.trigger_auto_applies` above is the test, and it is narrower
 * than "does the trigger name a source": 585 of the 1,087 shipped class triggers
 * name a date no register here holds, and "Completed Date" names one that can
 * answer only for a service request's own attachments.
 *
 * The legacy single-date column is gated with them, and it has to be. The
 * recompute keeps `trigger_date` in step with leg 1, so leaving it ungated would
 * have let the derived date come back through the back door on exactly the
 * single-trigger classes this defect is about.
 *
 * `p_entered` carries a default so the callers that legitimately have no
 * sentence row in hand (`sentenceFromMappingSql`, which is INSERTING one) keep
 * working unchanged, and the default is the right answer for them, because a
 * sentence nobody has touched has no hand-entered dates on it.
 *
 * A leg marked entered whose stored date is NULL falls through to the automatic
 * source rather than answering NULL. That is not a loophole: it is the state
 * left behind when a resentence onto a class with different triggers wipes
 * `trigger_dates`, and the marker outliving the date it described must not stop
 * the new class being dated.
 *
 * The eight-argument function is dropped rather than left beside this one, for
 * the reason 0244 gives for dropping the seven: two functions that both answer
 * "when does this record fall due", one of which cannot see the difference
 * between a recorded date and a derived one, is how the two halves of this
 * module come to disagree.
 */
DROP FUNCTION IF EXISTS disposal.trigger_dates_for(uuid, date[], date, text, uuid, date, timestamptz, int[]);
CREATE OR REPLACE FUNCTION disposal.trigger_dates_for(
  p_class_id      uuid,
  p_stored        date[],
  p_legacy        date,
  p_blob_table    text,
  p_row_id        uuid,
  p_document_date date,
  p_registered_at timestamptz,
  p_cleared       int[] DEFAULT '{}'::int[],
  p_entered       int[] DEFAULT '{}'::int[]
) RETURNS date[]
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN n.mx IS NULL THEN NULL ELSE (
    SELECT array_agg(
             CASE WHEN g = ANY(COALESCE(p_cleared, '{}'::int[])) THEN NULL
             ELSE COALESCE(
               -- What is stored is read on a leg the product CANNOT date for
               -- this record (nothing else could have put a date there, so it
               -- can only be a person's), and on a leg it can date but where a
               -- date was deliberately recorded. On any other leg the stored
               -- value may be the copy the last recompute left behind, and is
               -- not evidence of anything: the register below is asked again.
               CASE WHEN NOT disposal.trigger_auto_applies(t.trigger_field, t.user_date_name, p_blob_table)
                      OR g = ANY(COALESCE(p_entered, '{}'::int[])) THEN
                 COALESCE(
                   CASE WHEN p_stored IS NULL OR array_length(p_stored, 1) IS NULL
                             OR g > array_length(p_stored, 1) THEN NULL ELSE p_stored[g] END,
                   CASE WHEN n.cnt = 1 AND g = 1 THEN p_legacy END)
               END,
               disposal.auto_trigger_date(t.trigger_field, t.user_date_name,
                                          p_blob_table, p_row_id, p_document_date, p_registered_at))
             END ORDER BY g)
      FROM generate_series(1, n.mx) AS g
      LEFT JOIN disposal.class_trigger t ON t.class_id = p_class_id AND t.seq = g)
  END
    FROM (SELECT max(seq) AS mx, count(*) AS cnt
            FROM disposal.class_trigger WHERE class_id = p_class_id) n
$$;

COMMENT ON FUNCTION disposal.trigger_dates_for(uuid, date[], date, text, uuid, date, timestamptz, int[], int[]) IS
  'The one assembler of a sentence''s trigger dates. A leg somebody deliberately cleared stays NULL; a leg whose date is recorded on the sentence answers with that date; a leg the product can date for this record and that has no recorded date is derived from its source afresh, so it disappears when the event it came from is reversed.';

-- --- 4. Recompute hands it the new fact --------------------------------------
/**
 * 0244's recompute, with one more column read and nothing else changed.
 *
 * Restated in full because a plpgsql body cannot be amended in place, and read
 * in the candidate CTE for the reason 0244 gives: a fact consulted anywhere else
 * is a fact the recompute two lines later would undo.
 *
 * It goes on WRITING the effective dates back into `trigger_dates` and
 * `trigger_date`. That is not the defect and never was. Those columns are what
 * the screens read. The defect was reading them back in, and part 3 above is
 * where that stopped.
 */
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
                                      s.blob_table, s.row_id, m.document_date, m.registered_at,
                                      s.trigger_cleared_seqs, s.trigger_recorded_seqs) AS new_dates,
           -- The recorded review decision, and only while the record is still on
           -- the class it was decided against. See the column comment.
           CASE WHEN s.due_on_override_class_id IS NOT NULL
                 AND s.due_on_override_class_id = s.class_id
                THEN s.due_on_override END AS override_due,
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
       -- Unchanged, deliberately: the reverse journey a source can make (a
       -- finalised request reopened) is an EVENT somebody caused, so part 7
       -- below recomputes it when it happens rather than widening a sweep that
       -- runs every minute over a council's whole register.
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
     * Not a second opinion and not a second formula: the same two functions,
     * `due_is_suppressed` then `due_on_multi`, in the same order, under the
     * same COALESCE the three-argument `sentence_due_on` puts in front of them,
     * with `use_earliest` taken straight off the class row already joined above.
     * PostgreSQL inlines `due_on_multi` into a query that calls it directly and
     * cannot inline it through a wrapper, and on 50,000 sentences of a
     * two-trigger class that is 1.3 seconds against 17. This statement runs over
     * a council's whole register, so it takes the fast spelling and
     * db/disposaltest.js checks the two agree over a matrix of classes and
     * dates. */
    SELECT k.*,
           disposal.undated_triggers(k.class_id, k.new_dates) AS undated,
           COALESCE(k.override_due,
                    CASE WHEN disposal.due_is_suppressed(k.class_id) THEN NULL
                         ELSE disposal.due_on_multi(k.class_id, k.new_dates, k.use_earliest) END) AS new_due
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
  'Recomputes a sentence''s trigger dates, due date and state over the class''s whole trigger set, honouring the decisions only a person can make: a leg they cleared stays cleared, a date they entered stands, a review decision they recorded is the due date. Every other trigger date is derived from its source afresh. The only writer of due_on.';

-- --- 5. The preview models the same rule -------------------------------------
/**
 * 0244's preview, told about the entered set as well as the cleared one.
 *
 * The preview has to model exactly what the save will do or it is worse than no
 * preview, and the save now changes two lists rather than one: recording a date
 * puts the leg on `trigger_recorded_seqs` and takes it off `trigger_cleared_seqs`,
 * and clearing one does the reverse. Writes nothing.
 */
CREATE OR REPLACE FUNCTION disposal.preview_trigger_date(
  p_blob_table  text,
  p_blob_column text,
  p_row_id      uuid,
  p_seq         int,
  p_date        date
) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  WITH s AS (
    SELECT rs.class_id, rs.due_on, rs.trigger_dates, rs.trigger_date,
           rs.trigger_cleared_seqs, rs.trigger_recorded_seqs,
           CASE WHEN rs.due_on_override_class_id = rs.class_id THEN rs.due_on_override END AS override_due,
           m.document_date, m.registered_at,
           GREATEST(disposal.trigger_count(rs.class_id),
                    COALESCE(array_length(rs.trigger_dates, 1), 0), p_seq) AS mx
      FROM disposal.record_sentence rs
      LEFT JOIN platform.record_metadata m
             ON m.blob_table = rs.blob_table AND m.blob_column = rs.blob_column AND m.row_id = rs.row_id
     WHERE rs.blob_table = p_blob_table AND rs.blob_column = p_blob_column AND rs.row_id = p_row_id
  ), proposed AS (
    SELECT s.*,
           -- The stored array with this one leg replaced, which is the same
           -- expression SentencingService.setTriggerDate writes.
           (SELECT array_agg(CASE WHEN g = p_seq THEN p_date
                                  ELSE (CASE WHEN s.trigger_dates IS NULL
                                               OR array_length(s.trigger_dates, 1) IS NULL
                                               OR g > array_length(s.trigger_dates, 1)
                                             THEN NULL ELSE s.trigger_dates[g] END) END ORDER BY g)
              FROM generate_series(1, s.mx) AS g) AS stored,
           -- …and the two lists as they would be afterwards: recording a date
           -- takes the leg off the cleared list and puts it on the entered one,
           -- clearing one does the reverse.
           CASE WHEN p_date IS NULL
                THEN (SELECT array_agg(DISTINCT x) FROM unnest(s.trigger_cleared_seqs || ARRAY[p_seq]) x)
                ELSE (SELECT COALESCE(array_agg(x), '{}'::int[])
                        FROM unnest(s.trigger_cleared_seqs) x WHERE x <> p_seq) END AS cleared,
           CASE WHEN p_date IS NULL
                THEN (SELECT COALESCE(array_agg(x), '{}'::int[])
                        FROM unnest(s.trigger_recorded_seqs) x WHERE x <> p_seq)
                ELSE (SELECT array_agg(DISTINCT x) FROM unnest(s.trigger_recorded_seqs || ARRAY[p_seq]) x) END AS entered
      FROM s
  ), folded AS (
    SELECT p.*,
           disposal.trigger_dates_for(p.class_id, p.stored,
                                      CASE WHEN p_seq = 1 THEN p_date ELSE p.trigger_date END,
                                      p_blob_table, p_row_id, p.document_date, p.registered_at,
                                      p.cleared, p.entered) AS dates
      FROM proposed p
  )
  SELECT jsonb_build_object(
           'dueOnNow',   f.due_on,
           'dueOn',      disposal.sentence_due_on(f.class_id, f.dates, f.override_due),
           'triggers',   disposal.sentence_trigger_json(f.class_id, f.dates),
           'undated',    to_jsonb(COALESCE(disposal.undated_triggers(f.class_id, f.dates), ARRAY[]::text[])))
    FROM folded f
$$;

COMMENT ON FUNCTION disposal.preview_trigger_date(text, text, uuid, int, date) IS
  'What recording (or clearing) one trigger date would do to a sentence''s due date, through the same assembly the save uses. Writes nothing. Exists so a screen can state the consequence before an officer commits to an act that can make a record destroyable.';

-- --- 6. What this council already holds --------------------------------------
/*
 * WHO PUT THAT DATE THERE, decided by comparison because nothing recorded it.
 *
 * Only the legs the gate above actually reaches need an answer: a leg the
 * product cannot date for this record is believed anyway, so it is left off the
 * list and stays exactly as it was. What is left is a leg the product can date
 * and that has a stored date, and the rule is the conservative one from the header:
 * the date is treated as a person's UNLESS it is exactly what that source says
 * today, in which case it is treated as derived and will be derived again.
 *
 * AND THE SOURCE HAS TO BE SAYING SOMETHING for any of that to be a comparison
 * at all, which is what `derived IS NOT NULL` in the FILTER insists on. Where the
 * source is silent there is nothing to differ FROM: the stored date is either a
 * person's, or the copy an earlier recompute left behind after the event was
 * reversed, and those two look identical. Marking it would make the second one
 * permanent and hand a stale due date to a disposal run, so the leg is left
 * unmarked, re-derived, and comes back undated. A date a person really did type
 * there is asked for again, which is a question; the other way round is a
 * destruction.
 *
 * Written as a whole-array recomputation of the column rather than an append, so
 * re-running the migration on a database that already has it produces the same
 * answer instead of accumulating legs.
 */
WITH leg AS (
  SELECT s.blob_table, s.blob_column, s.row_id, t.seq,
         CASE WHEN s.trigger_dates IS NOT NULL
                   AND array_length(s.trigger_dates, 1) IS NOT NULL
                   AND t.seq <= array_length(s.trigger_dates, 1)
              THEN s.trigger_dates[t.seq] END AS stored,
         CASE WHEN t.seq = 1 AND ct.n_triggers = 1 THEN s.trigger_date END AS legacy,
         disposal.auto_trigger_date(t.trigger_field, t.user_date_name,
                                    s.blob_table, s.row_id, m.document_date, m.registered_at) AS derived
    FROM disposal.record_sentence s
    JOIN disposal.class_trigger t ON t.class_id = s.class_id
                                 AND disposal.trigger_auto_applies(t.trigger_field, t.user_date_name, s.blob_table)
    LEFT JOIN platform.record_metadata m
           ON m.blob_table = s.blob_table AND m.blob_column = s.blob_column AND m.row_id = s.row_id
    LEFT JOIN LATERAL (SELECT count(*)::int AS n_triggers
                         FROM disposal.class_trigger t2 WHERE t2.class_id = s.class_id) ct ON true
), entered AS (
  SELECT blob_table, blob_column, row_id,
         COALESCE(array_agg(seq ORDER BY seq)
                  FILTER (WHERE COALESCE(stored, legacy) IS NOT NULL
                            AND derived IS NOT NULL
                            AND COALESCE(stored, legacy) IS DISTINCT FROM derived),
                  '{}'::int[]) AS seqs
    FROM leg
   GROUP BY blob_table, blob_column, row_id
)
UPDATE disposal.record_sentence s
   SET trigger_recorded_seqs = e.seqs
  FROM entered e
 WHERE s.blob_table = e.blob_table AND s.blob_column = e.blob_column AND s.row_id = e.row_id
   AND s.trigger_recorded_seqs IS DISTINCT FROM e.seqs;

-- --- 7. Reversing a completion is an event, so it recomputes at once ---------
/**
 * WHO NOTICES THAT THE REQUEST WAS REOPENED.
 *
 * Part 3 makes the derived date disappear the next time the record is
 * recomputed. Something has to recompute it, and until now nothing would: the
 * minute-by-minute sweep asks only for rows the CALENDAR can move (a due date
 * that has passed, and a record still waiting on a trigger a register can
 * supply), and a reopened request is neither. It has a due date, in the future,
 * and it would have sat there with it.
 *
 * Widening that sweep was the obvious answer and it is the wrong one. Dropping
 * its `due_on IS NULL` test turns a narrow, index-supported arm into most of the
 * sentence table, joined to three others with a per-row function call, once a
 * minute for ever, which is the load SentenceBackfillService's own comment
 * refuses to take on. And it is not even the right shape: reopening a request is
 * not the calendar moving, it is somebody doing something, and every other input
 * to a due date is handled where the doing happens.
 *
 * So it is handled where the doing happens. IN THE SCHEMA rather than in the one
 * service method that reverses a finalisation today, for the reason migration
 * 0220 gives for putting the "nothing may be sentenced to a heading" rule here
 * instead of in a service: a control that lives in one code path is a control
 * the other paths do not have. A support engineer correcting a wrongly finalised
 * request with an UPDATE has undone the completion just as surely as the status
 * screen has, and the record must stop being due either way.
 *
 * Both directions, because both are the same event seen from opposite sides: the
 * record picks its due date up when the request is finalised and puts it down
 * when the finalisation is reversed, and neither waits for a sweep.
 *
 * The WHEN clause is what keeps it free. A service request is updated constantly
 * (status, officer, comments, priority), and this fires on none of that, only
 * on the one column changing value, which is a handful of times in a request's
 * life. Each firing recomputes only the sentences of that request's own
 * attachments, addressed by their primary key.
 */
CREATE OR REPLACE FUNCTION disposal.sr_finalisation_reversed() RETURNS trigger
LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  PERFORM disposal.recompute(NULL, s.blob_table, s.blob_column, s.row_id)
     FROM disposal.record_sentence s
     JOIN property.sr_attachment a ON a.id = s.row_id
    WHERE s.blob_table = 'property.sr_attachment'
      AND a.request_id = NEW.id;
  RETURN NULL;
END
$$;

COMMENT ON FUNCTION disposal.sr_finalisation_reversed() IS
  'Recomputes the disposal sentences of a service request''s attachments when its finalised_date changes. "Destroy 7 years after action completed" runs from that date, so finalising the request starts the retention and reopening it must stop it, whichever code path did either.';

DROP TRIGGER IF EXISTS trg_sr_finalisation_reversed ON property.service_request;
CREATE TRIGGER trg_sr_finalisation_reversed
  AFTER UPDATE OF finalised_date ON property.service_request
  FOR EACH ROW
  WHEN (OLD.finalised_date IS DISTINCT FROM NEW.finalised_date)
  EXECUTE FUNCTION disposal.sr_finalisation_reversed();

-- --- 8. Make what is stored agree with what is now computed ------------------
-- On a fresh install this touches nothing. On a council's populated database it
-- is where the fix lands: a record whose automatic source still answers computes
-- exactly the date it did before, and a record whose source has been reversed
-- (a finalised request that was reopened) loses its due date and goes back to
-- awaiting its trigger, which is where it should have been all along.
SELECT disposal.recompute();
